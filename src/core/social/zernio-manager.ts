import crypto from 'node:crypto';
import type { SocialPlatform } from '../../shared/constants/domain';
import type { ZernioAccountDTO } from '../../shared/types';
import type { IntelligenceRouter } from '../ai/router';
import {
  PlatformAdapterRegistry,
  type PublishingFormat,
} from './platform-adapter';

export type PublicationStatus =
  | 'draft'
  | 'scheduled'
  | 'publishing'
  | 'published'
  | 'failed'
  | 'pending_reconciliation'
  | 'blocked_permissions';

export interface MediaAssetRef {
  id: string;
  url: string;
  mimeType: string;
  uploadedAt: string;
}

export interface ScheduledPostItem {
  id: string;
  idempotencyKey: string;
  platform: SocialPlatform;
  accountId: string;
  format: PublishingFormat;
  caption: string;
  mediaAssets: MediaAssetRef[];
  platformSettings: {
    instagramShareToFeed?: boolean;
    tiktokPrivacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
    tiktokConsentConfirmed?: boolean;
    tiktokDisableComments?: boolean;
  };
  scheduledForIso: string | null;
  status: PublicationStatus;
  externalPostId: string | null;
  externalPostUrl: string | null;
  lastError: string | null;
  attemptCount: number;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
}

export interface ZernioPublishingTransport {
  uploadMedia?(params: { fileName: string; mimeType: string; baseUrl?: string }): Promise<{ url: string }>;
  submitPost(params: {
    idempotencyKey: string;
    accountId: string;
    platform: SocialPlatform;
    format: PublishingFormat;
    caption: string;
    mediaUrls: string[];
    scheduledForIso: string | null;
    platformSettings: ScheduledPostItem['platformSettings'];
  }): Promise<{
    externalPostId: string;
    externalPostUrl: string | null;
    status: 'published' | 'scheduled';
  }>;
  reconcileByIdempotencyKey(params: {
    accountId: string;
    idempotencyKey: string;
  }): Promise<{
    found: boolean;
    externalPostId?: string;
    externalPostUrl?: string | null;
    status?: 'published' | 'scheduled';
  }>;
}

export class AmbiguousPublishError extends Error {
  readonly ambiguous = true;
  constructor(message: string) {
    super(message);
    this.name = 'AmbiguousPublishError';
  }
}

/**
 * Zernio-backed publishing & content calendar service.
 * Enforces format eligibility, live account permissions, and idempotent reconciliation
 * so ambiguous failures (timeouts / 5xx / network drops) NEVER duplicate live posts.
 */
export class ZernioPublishingService {
  private readonly posts = new Map<string, ScheduledPostItem>();
  private readonly adapterRegistry = new PlatformAdapterRegistry();

  constructor(private readonly transport: ZernioPublishingTransport) {}

  createDraft(params: {
    platform: SocialPlatform;
    accountId: string;
    format: PublishingFormat;
    caption: string;
    mediaUrls: Array<{ url: string; mimeType?: string }>;
    scheduledForIso?: string | null;
    platformSettings?: ScheduledPostItem['platformSettings'];
  }): ScheduledPostItem {
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const idempotencyKey = crypto
      .createHash('sha256')
      .update(`${id}|${params.accountId}|${params.platform}|${params.format}`)
      .digest('hex')
      .slice(0, 32);

    const item: ScheduledPostItem = {
      id,
      idempotencyKey,
      platform: params.platform,
      accountId: params.accountId,
      format: params.format,
      caption: params.caption.trim(),
      mediaAssets: params.mediaUrls.map((m) => ({
        id: crypto.randomUUID(),
        url: m.url,
        mimeType: m.mimeType ?? 'application/octet-stream',
        uploadedAt: now,
      })),
      platformSettings: params.platformSettings ?? {},
      scheduledForIso: params.scheduledForIso ?? null,
      status: 'draft',
      externalPostId: null,
      externalPostUrl: null,
      lastError: null,
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
      publishedAt: null,
    };
    this.posts.set(id, item);
    return item;
  }

  listCalendar(): ScheduledPostItem[] {
    return Array.from(this.posts.values()).sort((a, b) =>
      (a.scheduledForIso ?? a.createdAt).localeCompare(b.scheduledForIso ?? b.createdAt)
    );
  }

  listHistory(): ScheduledPostItem[] {
    return Array.from(this.posts.values()).filter(
      (p) => p.status === 'published' || p.status === 'failed'
    );
  }

  async submitPost(postId: string, account: ZernioAccountDTO | null): Promise<ScheduledPostItem> {
    const item = this.posts.get(postId);
    if (!item) throw new Error(`Scheduled post not found: ${postId}`);

    // Never duplicate an already-published or already-scheduled post
    if (item.status === 'published' || (item.status === 'scheduled' && item.externalPostId)) {
      return item;
    }

    const adapter = this.adapterRegistry.get(item.platform);
    const snapshot = adapter.evaluateAccountStatus(account);
    const check = adapter.validatePublishFormat({
      format: item.format,
      mediaUrls: item.mediaAssets.map((m) => m.url),
      caption: item.caption,
      account: snapshot,
      tiktokConsentConfirmed: item.platformSettings.tiktokConsentConfirmed,
    });

    if (!check.eligible) {
      item.status = 'blocked_permissions';
      item.lastError = check.reason;
      item.updatedAt = new Date().toISOString();
      return item;
    }

    // If a previous attempt ended in an ambiguous failure, reconcile FIRST before retrying!
    if (item.status === 'pending_reconciliation') {
      const recon = await this.transport.reconcileByIdempotencyKey({
        accountId: item.accountId,
        idempotencyKey: item.idempotencyKey,
      });
      if (recon.found && recon.externalPostId) {
        const now = new Date().toISOString();
        item.status = recon.status ?? 'published';
        item.externalPostId = recon.externalPostId;
        item.externalPostUrl = recon.externalPostUrl ?? null;
        item.lastError = null;
        item.updatedAt = now;
        if (item.status === 'published') item.publishedAt = now;
        return item;
      }
    }

    item.status = 'publishing';
    item.attemptCount += 1;
    item.updatedAt = new Date().toISOString();

    try {
      const res = await this.transport.submitPost({
        idempotencyKey: item.idempotencyKey,
        accountId: item.accountId,
        platform: item.platform,
        format: item.format,
        caption: item.caption,
        mediaUrls: item.mediaAssets.map((m) => m.url),
        scheduledForIso: item.scheduledForIso,
        platformSettings: item.platformSettings,
      });
      const now = new Date().toISOString();
      item.status = res.status;
      item.externalPostId = res.externalPostId;
      item.externalPostUrl = res.externalPostUrl;
      item.lastError = null;
      item.updatedAt = now;
      if (res.status === 'published') item.publishedAt = now;
      return item;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAmbiguous =
        err instanceof AmbiguousPublishError ||
        /timeout|timed out|network|econnreset|502|503|504|500/i.test(msg);
      item.status = isAmbiguous ? 'pending_reconciliation' : 'failed';
      item.lastError = msg;
      item.updatedAt = new Date().toISOString();
      return item;
    }
  }
}

export interface IncomingEngagementEvent {
  id: string;
  platform: 'instagram' | 'tiktok';
  kind: 'own_post_comment' | 'direct_message';
  senderHandle: string;
  messageText: string;
  receivedAt: string;
  sourcePostId?: string | null;
  hasUserConsent?: boolean;
}

export interface IncomingAutomationPolicy {
  autoReplyEnabled: boolean;
  requireApproval: boolean;
}

export interface IncomingReplyRecord {
  id: string;
  eventId: string;
  platform: 'instagram' | 'tiktok';
  kind: IncomingEngagementEvent['kind'];
  senderHandle: string;
  incomingText: string;
  draftReply: string | null;
  status:
    | 'pending_approval'
    | 'auto_replied'
    | 'escalated_to_user'
    | 'blocked_permissions'
    | 'postponed_ai_unavailable';
  verificationMethod: 'api_verified' | 'unverified';
  escalationReason: string | null;
  externalReplyId: string | null;
  processedAt: string;
}

export interface ZernioIncomingReplyTransport {
  sendReply(params: {
    accountId: string;
    platform: 'instagram' | 'tiktok';
    kind: IncomingEngagementEvent['kind'];
    eventId: string;
    replyText: string;
  }): Promise<{ externalReplyId: string }>;
}

const SENSITIVE_ESCALATION_PATTERNS: RegExp[] = [
  /\brefund\b|\bchargeback\b|\blawyer\b|\blegal\b|\bscam\b|\bterrible\b|\bcomplaint\b|\bdispute\b|\bpolice\b|\breport you\b/i,
  /\bcontract\b|\binvoice\b|\bpricing dispute\b|\bpersonal data\b|\bdelete my data\b/i,
];

/**
 * Authorized incoming comment & DM manager using FreeLLMAPI (`free_only`).
 * Enforces account permissions, 24h messaging windows, consent rules,
 * configurable approval, and automatic escalation of sensitive/uncertain messages.
 */
export class IncomingEngagementService {
  private readonly records = new Map<string, IncomingReplyRecord>();
  private readonly adapterRegistry = new PlatformAdapterRegistry();

  constructor(
    private readonly router: IntelligenceRouter,
    private readonly transport: ZernioIncomingReplyTransport
  ) {}

  listRecords(): IncomingReplyRecord[] {
    return Array.from(this.records.values());
  }

  async handleIncomingEvent(
    event: IncomingEngagementEvent,
    account: ZernioAccountDTO | null,
    policy: IncomingAutomationPolicy,
    nowMs = Date.now()
  ): Promise<IncomingReplyRecord> {
    const nowIso = new Date(nowMs).toISOString();
    const adapter = this.adapterRegistry.get(event.platform);
    const caps = adapter.getCapabilities();
    const snapshot = adapter.evaluateAccountStatus(account);

    // 1. Sensitive or uncertain conversation escalation (ALWAYS escalate to user)
    for (const pattern of SENSITIVE_ESCALATION_PATTERNS) {
      if (pattern.test(event.messageText)) {
        const rec: IncomingReplyRecord = {
          id: crypto.randomUUID(),
          eventId: event.id,
          platform: event.platform,
          kind: event.kind,
          senderHandle: event.senderHandle,
          incomingText: event.messageText,
          draftReply: null,
          status: 'escalated_to_user',
          verificationMethod: 'unverified',
          escalationReason: 'Sensitive or dispute-related conversation escalated to human review.',
          externalReplyId: null,
          processedAt: nowIso,
        };
        this.records.set(rec.id, rec);
        return rec;
      }
    }

    // 2. Permission, consent, and messaging-window verification
    if (event.kind === 'own_post_comment' && !snapshot.canReplyOwnComments) {
      const rec: IncomingReplyRecord = {
        id: crypto.randomUUID(),
        eventId: event.id,
        platform: event.platform,
        kind: event.kind,
        senderHandle: event.senderHandle,
        incomingText: event.messageText,
        draftReply: null,
        status: 'blocked_permissions',
        verificationMethod: 'unverified',
        escalationReason: `${event.platform} account lacks verified own-post comment reply permission.`,
        externalReplyId: null,
        processedAt: nowIso,
      };
      this.records.set(rec.id, rec);
      return rec;
    }

    if (event.kind === 'direct_message') {
      if (!snapshot.canReplyDirectMessages) {
        const rec: IncomingReplyRecord = {
          id: crypto.randomUUID(),
          eventId: event.id,
          platform: event.platform,
          kind: event.kind,
          senderHandle: event.senderHandle,
          incomingText: event.messageText,
          draftReply: null,
          status: 'blocked_permissions',
          verificationMethod: 'unverified',
          escalationReason: `${event.platform} account lacks verified direct message reply permission.`,
          externalReplyId: null,
          processedAt: nowIso,
        };
        this.records.set(rec.id, rec);
        return rec;
      }
      if (event.hasUserConsent === false) {
        const rec: IncomingReplyRecord = {
          id: crypto.randomUUID(),
          eventId: event.id,
          platform: event.platform,
          kind: event.kind,
          senderHandle: event.senderHandle,
          incomingText: event.messageText,
          draftReply: null,
          status: 'escalated_to_user',
          verificationMethod: 'unverified',
          escalationReason: 'Messaging consent not granted; escalated to user.',
          externalReplyId: null,
          processedAt: nowIso,
        };
        this.records.set(rec.id, rec);
        return rec;
      }
      const dmWindowHours = caps.incomingEngagement.dmWindowHours;
      if (dmWindowHours !== null) {
        const ageHours = (nowMs - Date.parse(event.receivedAt)) / (60 * 60 * 1000);
        if (Number.isFinite(ageHours) && ageHours > dmWindowHours) {
          const rec: IncomingReplyRecord = {
            id: crypto.randomUUID(),
            eventId: event.id,
            platform: event.platform,
            kind: event.kind,
            senderHandle: event.senderHandle,
            incomingText: event.messageText,
            draftReply: null,
            status: 'escalated_to_user',
            verificationMethod: 'unverified',
            escalationReason: `Message is outside the ${dmWindowHours}-hour platform messaging window.`,
            externalReplyId: null,
            processedAt: nowIso,
          };
          this.records.set(rec.id, rec);
          return rec;
        }
      }
    }

    // 3. Draft context-aware reply using FreeLLMAPI (`free_only`)
    const routed = await this.router.route({
      category: 'comment_drafting',
      intelligenceMode: 'free_only',
      maxInputChars: 900,
      maxOutputTokens: 120,
      systemPrompt:
        'Draft a concise, helpful, respectful reply (max 25 words) to an incoming social comment or message. Never make promises about pricing or legal terms.',
      prompt: `Platform: ${event.platform}. Kind: ${event.kind}. From @${event.senderHandle}: "${event.messageText.slice(0, 260)}"`,
    });

    if (!routed.success || !routed.outputText?.trim()) {
      const rec: IncomingReplyRecord = {
        id: crypto.randomUUID(),
        eventId: event.id,
        platform: event.platform,
        kind: event.kind,
        senderHandle: event.senderHandle,
        incomingText: event.messageText,
        draftReply: null,
        status: 'postponed_ai_unavailable',
        verificationMethod: 'unverified',
        escalationReason: routed.error ?? 'FreeLLMAPI unavailable for reply drafting.',
        externalReplyId: null,
        processedAt: nowIso,
      };
      this.records.set(rec.id, rec);
      return rec;
    }

    const draftReply = routed.outputText.trim().replace(/^["']|["']$/g, '');

    // 4. Respect user auto-reply toggle & approval requirement
    if (!policy.autoReplyEnabled || policy.requireApproval) {
      const rec: IncomingReplyRecord = {
        id: crypto.randomUUID(),
        eventId: event.id,
        platform: event.platform,
        kind: event.kind,
        senderHandle: event.senderHandle,
        incomingText: event.messageText,
        draftReply,
        status: 'pending_approval',
        verificationMethod: 'unverified',
        escalationReason: null,
        externalReplyId: null,
        processedAt: nowIso,
      };
      this.records.set(rec.id, rec);
      return rec;
    }

    // 5. Execute authorized API reply
    const sent = await this.transport.sendReply({
      accountId: snapshot.accountId!,
      platform: event.platform,
      kind: event.kind,
      eventId: event.id,
      replyText: draftReply,
    });

    const rec: IncomingReplyRecord = {
      id: crypto.randomUUID(),
      eventId: event.id,
      platform: event.platform,
      kind: event.kind,
      senderHandle: event.senderHandle,
      incomingText: event.messageText,
      draftReply,
      status: 'auto_replied',
      verificationMethod: 'api_verified',
      escalationReason: null,
      externalReplyId: sent.externalReplyId,
      processedAt: nowIso,
    };
    this.records.set(rec.id, rec);
    return rec;
  }
}
