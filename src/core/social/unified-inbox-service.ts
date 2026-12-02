import crypto from 'node:crypto';
import type { DatabaseContext } from '../database/client';
import type { AppLogger } from '../logging/logger';
import type { IntelligenceRouter } from '../ai/router';
import type { ZernioService } from './zernio-service';
import type { MetaInstagramService, MetaWebhookNormalizedEvent } from './meta-instagram-service';
import {
  ZernioApiError,
  fetchSafeAvatarDataUrl,
  verifyZernioWebhookSignature,
  type ZernioInboxResponseMeta,
  type ZernioRateLimitState,
} from './zernio-client';
import {
  analyzeEmojiMessage,
  classifyIncomingComment,
  containsPromptInjection,
  detectMessageLanguage,
  extractParticipantIdentity,
  extractParticipantInfo,
  isDeletedAccountToken,
  isValidPlatformUsername,
  type EmojiIntent,
} from './inbox-classifier';
import {
  extractAndValidateAiReply,
  normalizeCustomerPunctuation,
  validateCustomerReplyText,
} from './reply-validator';

function normIdentity(s: string | null | undefined): string {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

interface ConnectedAccountContext {
  accountId: string;
  username: string;
  displayName: string | null;
  profileId: string | null;
  permissions: string[];
  accountType: 'business' | 'personal' | 'creator' | 'unknown';
  integrationLane: 'business' | 'developer' | 'unknown';
  platformUserId: string | null;
  profileUrl: string | null;
  instagramScopedId: string | null;
  tiktokCommentAuthorId: string | null;
  messagingRestriction: string | null;
  isBusinessAccount: boolean | null;
  connectionHealth: string;
  inboundActivity: {
    firstMessageAt?: string | null;
    lastMessageAt?: string | null;
    firstCommentAt?: string | null;
    lastCommentAt?: string | null;
  } | null;
}

function isOwnAccountIdentity(
  candidates: Array<string | null | undefined>,
  acc: ConnectedAccountContext
): boolean {
  const ownExact = new Set(
    [
      acc.accountId,
      acc.platformUserId,
      acc.instagramScopedId,
      acc.tiktokCommentAuthorId,
    ]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim().toLowerCase())
  );
  const ownNorm = new Set(
    [acc.accountId, acc.username, acc.displayName, acc.platformUserId, acc.instagramScopedId]
      .map(normIdentity)
      .filter((v) => v.length >= 3)
  );
  for (const c of candidates) {
    if (!c) continue;
    const rawLower = c.trim().toLowerCase();
    if (ownExact.has(rawLower)) return true;
    const n = normIdentity(c);
    if (n && ownNorm.has(n)) return true;
  }
  return false;
}

export {
  analyzeEmojiMessage,
  classifyIncomingComment,
  containsPromptInjection,
  detectMessageLanguage,
  extractParticipantIdentity,
  extractParticipantInfo,
  isValidPlatformUsername,
};

export type CommentCategory =
  | 'compliment'
  | 'general_question'
  | 'website_enquiry'
  | 'pricing_question'
  | 'portfolio_request'
  | 'potential_client'
  | 'technical_question'
  | 'constructive_feedback'
  | 'negative_feedback'
  | 'spam'
  | 'needs_personal_attention';

export type CommunicationMode = 'manual' | 'ai_assisted' | 'auto_reply';

export type RelationshipStatus =
  | 'new'
  | 'general'
  | 'potential_client'
  | 'interested'
  | 'demo_requested'
  | 'client'
  | 'do_not_contact';

export type InboxAnswerState =
  | 'awaiting_ai'
  | 'ai_processing'
  | 'reply_queued'
  | 'reply_sent'
  | 'reply_failed'
  | 'needs_attention'
  | 'answered_manually'
  | 'no_reply_needed';

export type AccountCapabilityState =
  | 'available'
  | 'unverified'
  | 'permission_required'
  | 'business_account_required'
  | 'region_unsupported'
  | 'provider_failure'
  | 'reconnection_required';

export interface InboxLiveEvent {
  type:
    | 'message_received'
    | 'reply_sent'
    | 'conversation_updated'
    | 'conversation_deleted'
    | 'sync_completed';
  conversationId?: string;
  platform?: 'instagram' | 'tiktok';
  timestamp: string;
}

export interface BusinessKnowledgeBaseDTO {
  id: string;
  businessName: string;
  portfolioUrl: string;
  contactEmail: string;
  services: string[];
  startingPrices: Array<{ service: string; startingAt: string; note?: string }>;
  paymentTerms: string;
  offers: string[];
  portfolioExamples: Array<{ title: string; url: string; summary: string }>;
  faqs: Array<{ question: string; answer: string }>;
  communicationTone: string;
  supportedLanguages: string[];
  businessHours: string;
  escalationRules: string[];
  updatedAt: string;
}

export interface CommunicationPreferenceDTO {
  platform: 'instagram' | 'tiktok';
  mode: CommunicationMode;
  autoReplyComments: boolean;
  autoReplyDms: boolean;
  autoReplyCategories: CommentCategory[];
  requireApprovalForPricing: boolean;
  requireApprovalForNegotiation: boolean;
  aiFallbackPolicy: 'hold_until_ready' | 'basic_faq';
  inboxMonitoringEnabled: boolean;
  pollingIntervalSec: number;
  lastPolledAt: string | null;
  pausedReason: string | null;
  updatedAt: string;
}

export interface ConversationMemoryDTO {
  customerName?: string | null;
  businessName?: string | null;
  businessType?: string | null;
  businessLocation?: string | null;
  hasExistingWebsite?: boolean | null;
  language?: 'en' | 'si' | 'other';
  interestedServices: string[];
  websiteRequirements: string[];
  questionsAlreadyAnswered: string[];
  voluntaryBudget?: string | null;
  demoOffered: boolean;
  demoRequested: boolean;
  demoDeclined: boolean;
  proposalStatus?: string | null;
  outstandingQuestions: string[];
  contactPreferences?: string | null;
}

export type InboxProcessingStatus =
  | 'idle'
  | 'reading'
  | 'understanding'
  | 'preparing_response'
  | 'sending'
  | 'waiting_for_zernio'
  | 'reply_sent';

export interface InboxConversationDTO {
  id: string;
  externalConversationId: string;
  platform: 'instagram' | 'tiktok';
  accountId: string;
  accountUsername: string;
  kind: 'dm' | 'comment_thread';
  postId: string | null;
  postCaption: string | null;
  postUrl: string | null;
  senderId: string | null;
  senderHandle: string;
  senderUsername: string | null;
  senderName: string | null;
  senderAvatarUrl: string | null;
  senderProfileUrl: string | null;
  conversationUrl: string | null;
  unreadCount: number;
  isRead: boolean;
  readAt: string | null;
  answerState: InboxAnswerState;
  archivedAt: string | null;
  autoReplyPaused: boolean;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  status: 'open' | 'needs_attention' | 'completed' | 'spam';
  relationshipStatus: RelationshipStatus;
  processingStatus: InboxProcessingStatus;
  lastResponseLatencyMs: number | null;
  manualTakeover: boolean;
  doNotContact: boolean;
  latestMessageText: string | null;
  latestMessageAt: string;
  aiDraftText: string | null;
  aiDraftCategory: string | null;
  aiDraftReason: string | null;
  recommendedNextAction: string | null;
  memory: ConversationMemoryDTO;
  updatedAt: string;
}

export interface InboxMessageDTO {
  id: string;
  conversationId: string;
  externalMessageId: string;
  platform: 'instagram' | 'tiktok';
  accountId: string;
  direction: 'inbound' | 'outbound';
  messageType: 'dm' | 'comment' | 'comment_reply';
  senderId: string | null;
  senderHandle: string;
  senderName: string | null;
  senderAvatarUrl: string | null;
  parentCommentId: string | null;
  bodyText: string;
  commentCategory: CommentCategory | null;
  isAiGenerated: boolean;
  deliveryStatus: 'received' | 'draft' | 'sending' | 'accepted' | 'delivered' | 'seen' | 'sent' | 'failed';
  errorMessage: string | null;
  sentAt: string | null;
  createdAt: string;
}

export interface ConnectedInboxAccountDTO {
  platform: 'instagram' | 'tiktok';
  accountId: string;
  username: string;
  displayName: string | null;
  accountType: 'business' | 'personal' | 'creator' | 'unknown';
  integrationLane: 'business' | 'developer' | 'unknown';
  connectionHealth: string;
  canReadComments: boolean;
  canReplyComments: boolean;
  canReadMessages: boolean;
  canReplyMessages: boolean;
  commentsCapability: AccountCapabilityState;
  commentsReason: string | null;
  dmsCapability: AccountCapabilityState;
  dmsReason: string | null;
  dmsRecoveryAction: string | null;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  latestMessageAt: string | null;
  latestCommentAt: string | null;
  lastDmMeta: ZernioInboxResponseMeta | null;
  lastCommentMeta: ZernioInboxResponseMeta | null;
}

export interface CommunicationOverviewStatsDTO {
  unreadInstagramMessages: number;
  unreadTikTokMessages: number;
  newComments: number;
  confirmedCommentReplies: number;
  confirmedMessageReplies: number;
  potentialClientEnquiries: number;
  interestedBusinesses: number;
  demoRequests: number;
  needsAttention: number;
  archivedCount: number;
  awaitingReplyCount: number;
  pendingQueuedReplies: number;
  monitoringStatus: 'active' | 'paused' | 'unavailable';
  webhookConfigured: boolean;
  effectivePollIntervalSec: number;
  averageResponseLatencyMs: number | null;
  aiAvailability: {
    ready: boolean;
    activeProvider: string | null;
    reason: string | null;
  };
  rateLimit: ZernioRateLimitState;
  connectedAccounts: ConnectedInboxAccountDTO[];
  recentEvents: Array<{
    id: string;
    platform: string;
    summary: string;
    createdAt: string;
  }>;
}

export interface ZernioSyncResultDTO {
  syncedAt: string;
  instagram: {
    accountUsername: string | null;
    conversationsChecked: number;
    commentsChecked: number;
    newMessagesImported: number;
    autoRepliesSent: number;
    error: string | null;
    dmMeta?: ZernioInboxResponseMeta | null;
    commentMeta?: ZernioInboxResponseMeta | null;
  };
  tiktok: {
    accountUsername: string | null;
    conversationsChecked: number;
    commentsChecked: number;
    newMessagesImported: number;
    autoRepliesSent: number;
    error: string | null;
    dmMeta?: ZernioInboxResponseMeta | null;
    commentMeta?: ZernioInboxResponseMeta | null;
  };
}

const DEFAULT_KNOWLEDGE: Omit<BusinessKnowledgeBaseDTO, 'updatedAt'> = {
  id: 'default',
  businessName: 'JaniduDev',
  portfolioUrl: 'https://janidudev.com',
  contactEmail: 'hello@janidudev.com',
  services: [
    'Professional website development',
    'Website redesign',
    'Online booking systems',
    'Custom business management systems',
    'Admin dashboards',
    'E-commerce websites',
    'Custom web applications',
  ],
  startingPrices: [
    {
      service: 'Business Website / Redesign',
      startingAt: 'Custom quote based on pages & features',
      note: 'Never promise fixed pricing without scoping',
    },
    {
      service: 'Online Booking & Management System',
      startingAt: 'Custom quote based on workflow needs',
    },
  ],
  paymentTerms: 'Milestone-based payments agreed upon after project scope confirmation.',
  offers: ['Free website concept preview for qualifying businesses'],
  portfolioExamples: [
    {
      title: 'JaniduDev Portfolio',
      url: 'https://janidudev.com',
      summary: 'Selected web development, booking, and custom business web applications.',
    },
  ],
  faqs: [
    {
      question: 'How can we get started?',
      answer:
        'Share a bit about your business and what you want your website to achieve, and we can even put together a quick free concept preview.',
    },
    {
      question: 'Do you build mobile-friendly booking websites?',
      answer:
        'Yes! Every site is built mobile-first with fast load times and integrated booking or WhatsApp enquiries.',
    },
  ],
  communicationTone:
    'Natural, friendly, confident, concise, and approachable, matching JaniduDev brand voice without robotic filler.',
  supportedLanguages: ['English', 'Sinhala'],
  businessHours: 'Mon-Sat, 09:00-20:00 (Asia/Colombo)',
  escalationRules: [
    'Never negotiate discounts or accept contracts automatically',
    'Never commit to fixed delivery dates or payment terms without owner approval',
    'Always escalate negative feedback, refunds, or unusual legal/commercial requests to Janidu',
  ],
};

function emptyMemory(): ConversationMemoryDTO {
  return {
    interestedServices: [],
    websiteRequirements: [],
    questionsAlreadyAnswered: [],
    demoOffered: false,
    demoRequested: false,
    demoDeclined: false,
    outstandingQuestions: [],
  };
}

function evaluateAccountCapabilities(
  platform: 'instagram' | 'tiktok',
  acc: ConnectedAccountContext,
  lastDmMeta: ZernioInboxResponseMeta | null,
  lastCommentMeta: ZernioInboxResponseMeta | null,
  lastSyncError: string | null
): {
  canReadComments: boolean;
  canReplyComments: boolean;
  canReadMessages: boolean;
  canReplyMessages: boolean;
  commentsCapability: AccountCapabilityState;
  commentsReason: string | null;
  dmsCapability: AccountCapabilityState;
  dmsReason: string | null;
  dmsRecoveryAction: string | null;
} {
  const isUnhealthy =
    acc.connectionHealth === 'reconnection_required' ||
    acc.connectionHealth === 'disconnected' ||
    acc.connectionHealth === 'expired';

  if (isUnhealthy) {
    return {
      canReadComments: false,
      canReplyComments: false,
      canReadMessages: false,
      canReplyMessages: false,
      commentsCapability: 'reconnection_required',
      commentsReason: `Reauthorization required for @${acc.username}.`,
      dmsCapability: 'reconnection_required',
      dmsReason: `Reauthorization required for @${acc.username} before messages can sync.`,
      dmsRecoveryAction: 'Reconnect this account in Settings -> Social Accounts without removing history.',
    };
  }

  const dmFailed = (lastDmMeta?.accountsFailed ?? 0) > 0 || (lastDmMeta?.failedAccounts.length ?? 0) > 0;
  const dmSkipped = (lastDmMeta?.accountsSkipped.length ?? 0) > 0;
  const dmErrorText = [
    acc.messagingRestriction ?? '',
    lastSyncError ?? '',
    ...(lastDmMeta?.failedAccounts.map((f) => `${f.code ?? ''} ${f.error ?? ''}`) ?? []),
    ...(lastDmMeta?.accountsSkipped.map((s) => `${s.code ?? ''} ${s.reason ?? ''}`) ?? []),
  ]
    .join(' ')
    .trim();

  const commentFailed =
    (lastCommentMeta?.accountsFailed ?? 0) > 0 || (lastCommentMeta?.failedAccounts.length ?? 0) > 0;

  if (platform === 'instagram') {
    const hasCommentsPerm = acc.permissions.includes('instagram_business_manage_comments');
    const hasMessagesPerm = acc.permissions.includes('instagram_business_manage_messages');

    let commentsCapability: AccountCapabilityState = hasCommentsPerm ? 'available' : 'permission_required';
    let commentsReason: string | null = hasCommentsPerm
      ? null
      : 'Missing instagram_business_manage_comments permission.';
    if (commentFailed) {
      commentsCapability = 'provider_failure';
      commentsReason = 'Zernio reported an error fetching Instagram comments.';
    }

    let dmsCapability: AccountCapabilityState = hasMessagesPerm ? 'available' : 'permission_required';
    let dmsReason: string | null = hasMessagesPerm
      ? null
      : 'Missing instagram_business_manage_messages permission.';
    let dmsRecoveryAction: string | null = hasMessagesPerm
      ? null
      : 'Reauthorize Instagram with messaging permissions in Zernio.';

    if (hasMessagesPerm && (dmFailed || dmSkipped || acc.messagingRestriction)) {
      dmsCapability = /region|eea|uk|europe/i.test(dmErrorText) ? 'region_unsupported' : 'provider_failure';
      dmsReason = dmErrorText || 'Zernio reported a messaging limitation for this Instagram account.';
      dmsRecoveryAction = 'Check Instagram messaging settings and refresh account health.';
    }

    return {
      canReadComments: commentsCapability === 'available',
      canReplyComments: commentsCapability === 'available',
      canReadMessages: dmsCapability === 'available',
      canReplyMessages: dmsCapability === 'available',
      commentsCapability,
      commentsReason,
      dmsCapability,
      dmsReason,
      dmsRecoveryAction,
    };
  }

  // TikTok independent capability verification (comments vs direct messages)
  const hasCommentRead = acc.permissions.includes('comment.list');
  const hasCommentManage = acc.permissions.includes('comment.list.manage');
  const hasMsgRead = acc.permissions.includes('message.list.read');
  const hasMsgSend = acc.permissions.includes('message.list.send');

  let commentsCapability: AccountCapabilityState =
    hasCommentRead && hasCommentManage ? 'available' : 'permission_required';
  let commentsReason: string | null =
    commentsCapability === 'available'
      ? null
      : 'Missing TikTok comment.list or comment.list.manage permissions.';
  if (commentFailed) {
    commentsCapability = 'provider_failure';
    commentsReason = 'Zernio reported an error retrieving TikTok comments.';
  }

  let dmsCapability: AccountCapabilityState;
  let dmsReason: string | null = null;
  let dmsRecoveryAction: string | null = null;

  if (!hasMsgRead || !hasMsgSend) {
    dmsCapability = 'permission_required';
    dmsReason = 'TikTok Direct Message scopes (message.list.read / message.list.send) were not granted.';
    dmsRecoveryAction = 'Reauthorize @' + acc.username + ' via TikTok Business Login in Zernio.';
  } else if (acc.integrationLane === 'developer') {
    dmsCapability = 'reconnection_required';
    dmsReason =
      'Connected through an older TikTok Developer app integration. TikTok Direct Messages require the TikTok Business app integration.';
    dmsRecoveryAction =
      'Reconnect @' + acc.username + ' in Zernio using the current TikTok Business integration (keep account history).';
  } else if (acc.accountType === 'personal' || acc.isBusinessAccount === false) {
    dmsCapability = 'business_account_required';
    dmsReason = `TikTok account @${acc.username} is currently a Personal Account (tiktokAccountType: personal). TikTok Business Messaging API only delivers direct messages for TikTok Business Accounts.`;
    dmsRecoveryAction =
      'In the TikTok mobile app, go to Settings and privacy -> Account -> Switch to Business Account, enable Direct Messages (Everyone / accept Message Requests), then click Refresh in Social Accounts (or reauthorize in Zernio).';
  } else if (/region|eea|switzerland|uk|europe/i.test(dmErrorText)) {
    dmsCapability = 'region_unsupported';
    dmsReason =
      'TikTok Business Messaging is unavailable for accounts registered in the EEA, Switzerland, or the UK.';
    dmsRecoveryAction = 'Verify the TikTok account registration region supports TikTok Business Messaging.';
  } else if (dmFailed || dmSkipped || acc.messagingRestriction) {
    dmsCapability = 'provider_failure';
    dmsReason = dmErrorText || 'Zernio reported a provider error retrieving TikTok direct messages.';
    dmsRecoveryAction = 'Inspect Technical Diagnostics and refresh your TikTok connection health.';
  } else if (acc.accountType === 'business' && acc.integrationLane === 'business') {
    dmsCapability = 'available';
    dmsReason = null;
    dmsRecoveryAction = null;
  } else {
    dmsCapability = 'unverified';
    dmsReason =
      'TikTok Direct Messages have not yet been verified as a TikTok Business Account. Refresh Zernio account details to verify eligibility.';
    dmsRecoveryAction = 'Click Refresh in Settings -> Social Accounts to verify TikTok Business Account status.';
  }

  return {
    canReadComments: commentsCapability === 'available',
    canReplyComments: commentsCapability === 'available',
    canReadMessages: dmsCapability === 'available',
    canReplyMessages: dmsCapability === 'available',
    commentsCapability,
    commentsReason,
    dmsCapability,
    dmsReason,
    dmsRecoveryAction,
  };
}

const META_INBOX_BACKGROUND_INTERVAL_MS = 5 * 60_000;

export class UnifiedInboxService {
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private startupSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private pollingActive = false;
  private isPolling = false;
  private initialized = false;
  private nextMetaBackgroundSyncAt = 0;
  private effectivePollIntervalSec = 18;
  private readonly eventListeners = new Set<(ev: InboxLiveEvent) => void>();
  private readonly conversationRevision = new Map<string, number>();

  private lastSyncErrorByPlatform: Record<'instagram' | 'tiktok', string | null> = {
    instagram: null,
    tiktok: null,
  };
  private lastSyncedAtByPlatform: Record<'instagram' | 'tiktok', string | null> = {
    instagram: null,
    tiktok: null,
  };
  private lastDmMetaByPlatform: Record<'instagram' | 'tiktok', ZernioInboxResponseMeta | null> = {
    instagram: null,
    tiktok: null,
  };
  private lastCommentMetaByPlatform: Record<'instagram' | 'tiktok', ZernioInboxResponseMeta | null> = {
    instagram: null,
    tiktok: null,
  };

  private syncInFlight: { promise: Promise<ZernioSyncResultDTO>; background: boolean } | null = null;

  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly zernio: ZernioService,
    private readonly aiRouter: IntelligenceRouter,
    private readonly logger: AppLogger,
    private readonly metaInstagram?: MetaInstagramService
  ) {
    if (this.metaInstagram) {
      this.metaInstagram.onWebhookEvent(async (ev) => {
        await this.ingestMetaWebhookEvent(ev, { isHistoricalSync: false });
      });
    }
  }

  /**
   * Ingests a verified, deduplicated Meta Instagram webhook or historical sync event
   * through the full Unified Inbox pipeline (thread merge by sender_id or conversation_id,
   * explicit unread handling, real-time Electron IPC push, and optional AI reply processing).
   * - Historical sync (`isHistoricalSync: true`) NEVER marks all history unread and NEVER triggers AI auto-replies.
   * - Live webhooks (`isHistoricalSync: false`) mark unread and trigger eligible AI replies if enabled.
   */
  async ingestMetaWebhookEvent(
    ev: MetaWebhookNormalizedEvent,
    options: { isHistoricalSync?: boolean; remoteUnreadCount?: number | null } = {}
  ): Promise<{ imported: boolean; conversationId: string }> {
    await this.initialize();
    const kind = ev.eventType === 'comments' ? 'comment_thread' : 'dm';
    const isHistory = Boolean(options.isHistoricalSync);
    const res = await this.ingestInboundMessage({
      externalConversationId: ev.conversationId,
      externalMessageId: ev.eventId,
      platform: 'instagram',
      accountId: ev.instagramAccountId,
      accountUsername: ev.accountUsername ?? ev.instagramAccountId,
      kind,
      postId: ev.mediaId ?? null,
      senderId: ev.senderId,
      senderHandle: ev.senderUsername ? ev.senderUsername.replace(/^@/, '') : null,
      senderUsername: ev.senderUsername ?? null,
      senderName: ev.senderUsername ?? null,
      parentCommentId: ev.parentCommentId ?? null,
      replyToCommentId: ev.commentId ?? null,
      bodyText: ev.text,
      createdAt: ev.timestampIso,
      allowAutoReply: !isHistory,
    });
    if (isHistory && res.conversationId) {
      if (typeof options.remoteUnreadCount === 'number') {
        await this.dbCtx.pool.query(
          `UPDATE inbox_conversations
           SET unread_count = $2, is_read = ($2 = 0)
           WHERE id = $1`,
          [res.conversationId, Math.max(0, options.remoteUnreadCount)]
        );
      } else if (res.imported) {
        // Historical import without remote unread_count: preserve calm read state instead of marking all old history unread
        await this.dbCtx.pool.query(
          `UPDATE inbox_conversations
           SET unread_count = 0, is_read = TRUE
           WHERE id = $1`,
          [res.conversationId]
        );
      }
    }
    return { imported: res.imported, conversationId: res.conversationId };
  }

  onEvent(listener: (ev: InboxLiveEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  private emitEvent(ev: Omit<InboxLiveEvent, 'timestamp'>): void {
    const full: InboxLiveEvent = { ...ev, timestamp: new Date().toISOString() };
    for (const listener of this.eventListeners) {
      try {
        listener(full);
      } catch {
        // never let UI listener errors break inbox pipeline
      }
    }
  }

  private bumpRevision(conversationId: string): number {
    const next = (this.conversationRevision.get(conversationId) ?? 0) + 1;
    this.conversationRevision.set(conversationId, next);
    return next;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    const now = new Date().toISOString();
    await this.dbCtx.pool.query(
      `INSERT INTO business_knowledge_base (
         id, business_name, portfolio_url, contact_email, services_json, starting_prices_json,
         payment_terms, offers_json, portfolio_examples_json, faqs_json, communication_tone,
         supported_languages_json, business_hours, escalation_rules_json, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (id) DO NOTHING`,
      [
        DEFAULT_KNOWLEDGE.id,
        DEFAULT_KNOWLEDGE.businessName,
        DEFAULT_KNOWLEDGE.portfolioUrl,
        DEFAULT_KNOWLEDGE.contactEmail,
        JSON.stringify(DEFAULT_KNOWLEDGE.services),
        JSON.stringify(DEFAULT_KNOWLEDGE.startingPrices),
        DEFAULT_KNOWLEDGE.paymentTerms,
        JSON.stringify(DEFAULT_KNOWLEDGE.offers),
        JSON.stringify(DEFAULT_KNOWLEDGE.portfolioExamples),
        JSON.stringify(DEFAULT_KNOWLEDGE.faqs),
        DEFAULT_KNOWLEDGE.communicationTone,
        JSON.stringify(DEFAULT_KNOWLEDGE.supportedLanguages),
        DEFAULT_KNOWLEDGE.businessHours,
        JSON.stringify(DEFAULT_KNOWLEDGE.escalationRules),
        now,
      ]
    );

    for (const platform of ['instagram', 'tiktok'] as const) {
      await this.dbCtx.pool.query(
        `INSERT INTO communication_preferences (platform, mode, auto_reply_comments, auto_reply_dms, require_approval_for_pricing, updated_at)
         VALUES ($1, 'ai_assisted', FALSE, FALSE, FALSE, $2)
         ON CONFLICT (platform) DO NOTHING`,
        [platform, now]
      );
    }

    // Hydrate persisted Zernio rate-limit state across restarts and register live persistence listener
    try {
      const rlRes = await this.dbCtx.pool.query<Record<string, unknown>>(
        `SELECT * FROM zernio_rate_limit_state WHERE id='default' LIMIT 1`
      );
      if (rlRes.rows[0]) {
        const r = rlRes.rows[0];
        this.zernio.getClient().hydrateRateLimitState({
          limitPerWindow: Number(r.limit_per_window ?? 60),
          remaining: Number(r.remaining ?? 60),
          resetAt: (r.reset_at as string) ?? null,
          cooldownUntil: (r.cooldown_until as string) ?? null,
          last429At: (r.last_429_at as string) ?? null,
          lastError: (r.last_error as string) ?? null,
          requestsThisSession: Number(r.requests_today ?? 0),
        });
      }
    } catch {
      // Non-fatal if rate limit table not yet populated
    }

    this.zernio.getClient().setRateLimitListener((state) => {
      const todayKey = new Date().toISOString().slice(0, 10);
      void this.dbCtx.pool
        .query(
          `INSERT INTO zernio_rate_limit_state (
             id, limit_per_window, remaining, reset_at, cooldown_until, last_429_at, last_error, requests_today, usage_date_key, updated_at
           ) VALUES ('default',$1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (id) DO UPDATE SET
             limit_per_window=$1, remaining=$2, reset_at=$3, cooldown_until=$4, last_429_at=$5, last_error=$6,
             requests_today=$7, usage_date_key=$8, updated_at=$9`,
          [
            state.limitPerWindow,
            state.remaining,
            state.resetAt,
            state.cooldownUntil,
            state.last429At,
            state.lastError,
            state.requestsThisSession,
            todayKey,
            new Date().toISOString(),
          ]
        )
        .catch(() => undefined);
    });

    // Always keep lightweight Instagram Meta inbox polling active (independent of WorkSession pause state!)
    const prefs = await this.getPreferences();
    const shouldPoll = prefs.some((p) => p.inboxMonitoringEnabled) || Boolean(this.metaInstagram);
    if (shouldPoll && process.env.VITEST !== 'true') {
      this.startBackgroundPoller();
      this.startupSyncTimer = setTimeout(() => {
        this.startupSyncTimer = null;
        void this.flushPendingReplies()
          .then(() => this.syncFromZernio({ background: true }))
          .catch(() => undefined);
      }, 2500);
      this.startupSyncTimer.unref?.();
    }
  }

  async shutdown(): Promise<void> {
    this.stopBackgroundPoller();
    this.initialized = false;
  }

  private computeNextPollDelayMs(): number {
    const rl = this.zernio.getClient().getRateLimitState();
    if (rl.cooldownSecondsRemaining > 0) {
      this.effectivePollIntervalSec = Math.max(15, rl.cooldownSecondsRemaining + 2);
      return this.effectivePollIntervalSec * 1000;
    }
    const webhookConfigured = Boolean(process.env.ZERNIO_WEBHOOK_URL || process.env.ZERNIO_WEBHOOK_SECRET);
    if (webhookConfigured) {
      // When webhooks deliver events live, fallback polling runs calmly every 60s
      this.effectivePollIntervalSec = 60;
      return 60_000;
    }
    // Adaptive polling: fast 18s when plenty of quota remains (only 3-4 reqs/cycle -> ~10-12 req/min out of 60/min),
    // automatically backing off when remaining quota tightens so 429s never occur.
    if (rl.remaining <= 15) {
      this.effectivePollIntervalSec = 45;
      return 45_000;
    }
    if (rl.remaining <= 28) {
      this.effectivePollIntervalSec = 30;
      return 30_000;
    }
    this.effectivePollIntervalSec = 18;
    return 18_000;
  }

  private scheduleNextPoll(): void {
    if (!this.pollingActive) return;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    const delayMs = this.computeNextPollDelayMs();
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (!this.pollingActive) return;
      if (this.isPolling) {
        this.scheduleNextPoll();
        return;
      }
      const rl = this.zernio.getClient().getRateLimitState();
      if (rl.cooldownSecondsRemaining > 0) {
        this.scheduleNextPoll();
        return;
      }
      void this.flushPendingReplies()
        .then(() => this.syncFromZernio({ background: true }))
        .catch(() => undefined)
        .finally(() => {
          this.scheduleNextPoll();
        });
    }, delayMs);
    this.pollTimer.unref?.();
  }

  private startBackgroundPoller(): void {
    if (this.pollingActive) return;
    this.pollingActive = true;
    this.scheduleNextPoll();
  }

  private stopBackgroundPoller(): void {
    this.pollingActive = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.startupSyncTimer) {
      clearTimeout(this.startupSyncTimer);
      this.startupSyncTimer = null;
    }
  }

  async getKnowledgeBase(): Promise<BusinessKnowledgeBaseDTO> {
    await this.initialize();
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM business_knowledge_base WHERE id = 'default' LIMIT 1`
    );
    const r = res.rows[0];
    return {
      id: 'default',
      businessName: String(r.business_name),
      portfolioUrl: String(r.portfolio_url),
      contactEmail: String(r.contact_email),
      services: JSON.parse(String(r.services_json || '[]')) as string[],
      startingPrices: JSON.parse(
        String(r.starting_prices_json || '[]')
      ) as BusinessKnowledgeBaseDTO['startingPrices'],
      paymentTerms: String(r.payment_terms || ''),
      offers: JSON.parse(String(r.offers_json || '[]')) as string[],
      portfolioExamples: JSON.parse(
        String(r.portfolio_examples_json || '[]')
      ) as BusinessKnowledgeBaseDTO['portfolioExamples'],
      faqs: JSON.parse(String(r.faqs_json || '[]')) as BusinessKnowledgeBaseDTO['faqs'],
      communicationTone: String(r.communication_tone || ''),
      supportedLanguages: JSON.parse(String(r.supported_languages_json || '["English","Sinhala"]')) as string[],
      businessHours: String(r.business_hours || ''),
      escalationRules: JSON.parse(String(r.escalation_rules_json || '[]')) as string[],
      updatedAt: String(r.updated_at),
    };
  }

  async updateKnowledgeBase(
    patch: Partial<Omit<BusinessKnowledgeBaseDTO, 'id' | 'updatedAt'>>
  ): Promise<BusinessKnowledgeBaseDTO> {
    const cur = await this.getKnowledgeBase();
    const merged = { ...cur, ...patch, updatedAt: new Date().toISOString() };
    await this.dbCtx.pool.query(
      `UPDATE business_knowledge_base SET
         business_name=$1, portfolio_url=$2, contact_email=$3, services_json=$4, starting_prices_json=$5,
         payment_terms=$6, offers_json=$7, portfolio_examples_json=$8, faqs_json=$9, communication_tone=$10,
         supported_languages_json=$11, business_hours=$12, escalation_rules_json=$13, updated_at=$14
       WHERE id='default'`,
      [
        merged.businessName,
        merged.portfolioUrl,
        merged.contactEmail,
        JSON.stringify(merged.services),
        JSON.stringify(merged.startingPrices),
        merged.paymentTerms,
        JSON.stringify(merged.offers),
        JSON.stringify(merged.portfolioExamples),
        JSON.stringify(merged.faqs),
        merged.communicationTone,
        JSON.stringify(merged.supportedLanguages),
        merged.businessHours,
        JSON.stringify(merged.escalationRules),
        merged.updatedAt,
      ]
    );
    return this.getKnowledgeBase();
  }

  async getPreferences(): Promise<CommunicationPreferenceDTO[]> {
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM communication_preferences ORDER BY platform ASC`
    );
    return res.rows.map((r) => ({
      platform: (r.platform === 'tiktok' ? 'tiktok' : 'instagram') as 'instagram' | 'tiktok',
      mode: (r.mode as CommunicationMode) || 'ai_assisted',
      autoReplyComments: Boolean(r.auto_reply_comments),
      autoReplyDms: Boolean(r.auto_reply_dms),
      autoReplyCategories: JSON.parse(String(r.auto_reply_categories_json || '[]')) as CommentCategory[],
      requireApprovalForPricing: Boolean(r.require_approval_for_pricing),
      requireApprovalForNegotiation: Boolean(r.require_approval_for_negotiation),
      aiFallbackPolicy: (r.ai_fallback_policy === 'basic_faq' ? 'basic_faq' : 'hold_until_ready') as
        | 'hold_until_ready'
        | 'basic_faq',
      inboxMonitoringEnabled: Boolean(r.inbox_monitoring_enabled),
      pollingIntervalSec: Number(r.polling_interval_sec ?? 18),
      lastPolledAt: (r.last_polled_at as string) ?? null,
      pausedReason: (r.paused_reason as string) ?? null,
      updatedAt: String(r.updated_at),
    }));
  }

  async updatePreferences(
    platform: 'instagram' | 'tiktok',
    patch: Partial<Omit<CommunicationPreferenceDTO, 'platform' | 'updatedAt'>>
  ): Promise<CommunicationPreferenceDTO> {
    await this.initialize();
    const list = await this.getPreferences();
    const cur = list.find((p) => p.platform === platform)!;
    const merged = { ...cur, ...patch, updatedAt: new Date().toISOString() };
    await this.dbCtx.pool.query(
      `UPDATE communication_preferences SET
         mode=$2, auto_reply_comments=$3, auto_reply_dms=$4, auto_reply_categories_json=$5,
         require_approval_for_pricing=$6, require_approval_for_negotiation=$7,
         ai_fallback_policy=$8, inbox_monitoring_enabled=$9, polling_interval_sec=$10, paused_reason=$11, updated_at=$12
       WHERE platform=$1`,
      [
        platform,
        merged.mode,
        merged.autoReplyComments,
        merged.autoReplyDms,
        JSON.stringify(merged.autoReplyCategories),
        merged.requireApprovalForPricing,
        merged.requireApprovalForNegotiation,
        merged.aiFallbackPolicy,
        merged.inboxMonitoringEnabled,
        merged.pollingIntervalSec,
        merged.pausedReason,
        merged.updatedAt,
      ]
    );
    const updatedAll = await this.getPreferences();
    if (updatedAll.some((p) => p.inboxMonitoringEnabled)) {
      this.startBackgroundPoller();
    } else {
      this.stopBackgroundPoller();
    }
    this.emitEvent({ type: 'conversation_updated', platform });
    return updatedAll.find((p) => p.platform === platform)!;
  }

  async setInboxMonitoring(enabled: boolean): Promise<CommunicationPreferenceDTO[]> {
    await this.initialize();
    const now = new Date().toISOString();
    await this.dbCtx.pool.query(
      `UPDATE communication_preferences SET inbox_monitoring_enabled=$1, paused_reason=NULL, updated_at=$2`,
      [enabled, now]
    );
    if (enabled) {
      this.startBackgroundPoller();
      this.logger.info('inbox', 'Independent all-day Inbox Monitoring enabled (independent of daily discovery).');
    } else {
      this.stopBackgroundPoller();
      this.logger.info('inbox', 'Inbox Monitoring paused by user.');
    }
    this.emitEvent({ type: 'conversation_updated' });
    return this.getPreferences();
  }

  private async resolveConnectedAccount(platform: 'instagram' | 'tiktok'): Promise<ConnectedAccountContext | null> {
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT account_identifier, username, display_name, external_profile_id, granted_permissions_json,
              account_type, integration_lane, platform_user_id, profile_url, account_metadata_json,
              connection_health, health_details_json
       FROM social_accounts
       WHERE platform=$1 AND external_provider='zernio' AND status='verified' AND account_identifier IS NOT NULL
       LIMIT 1`,
      [platform]
    );
    const row = res.rows[0];
    if (!row || !row.account_identifier) return null;

    let meta: Record<string, unknown> = {};
    try {
      meta = JSON.parse(String(row.account_metadata_json || '{}')) as Record<string, unknown>;
    } catch {
      meta = {};
    }
    let healthDetails: Record<string, unknown> = {};
    try {
      healthDetails = JSON.parse(String(row.health_details_json || '{}')) as Record<string, unknown>;
    } catch {
      healthDetails = {};
    }

    const rawType = String(row.account_type ?? '').toLowerCase();
    const accountType: ConnectedAccountContext['accountType'] =
      rawType === 'business'
        ? 'business'
        : rawType === 'personal'
          ? 'personal'
          : rawType === 'creator'
            ? 'creator'
            : meta.isBusinessAccount === true
              ? 'business'
              : meta.isBusinessAccount === false
                ? 'personal'
                : 'unknown';

    const rawLane = String(row.integration_lane ?? healthDetails.integrationLane ?? '').toLowerCase();
    const integrationLane: ConnectedAccountContext['integrationLane'] =
      rawLane === 'business' ? 'business' : rawLane === 'developer' ? 'developer' : 'unknown';

    return {
      accountId: String(row.account_identifier),
      username: String(row.username || (platform === 'instagram' ? 'janidudevstudio' : 'janidu_dev')),
      displayName: (row.display_name as string) ?? null,
      profileId: (row.external_profile_id as string) ?? null,
      permissions: JSON.parse(String(row.granted_permissions_json || '[]')) as string[],
      accountType,
      integrationLane,
      platformUserId: (row.platform_user_id as string) ?? null,
      profileUrl: (row.profile_url as string) ?? null,
      instagramScopedId: typeof meta.instagramScopedId === 'string' ? meta.instagramScopedId : null,
      tiktokCommentAuthorId: typeof meta.tiktokCommentAuthorId === 'string' ? meta.tiktokCommentAuthorId : null,
      messagingRestriction:
        typeof meta.messagingRestriction === 'string'
          ? meta.messagingRestriction
          : typeof healthDetails.messagingRestriction === 'string'
            ? healthDetails.messagingRestriction
            : null,
      isBusinessAccount: typeof meta.isBusinessAccount === 'boolean' ? meta.isBusinessAccount : null,
      connectionHealth: String(row.connection_health || 'connected'),
      inboundActivity:
        (meta.inboundActivity as ConnectedAccountContext['inboundActivity']) ??
        (healthDetails.inboundActivity as ConnectedAccountContext['inboundActivity']) ??
        null,
    };
  }

  /**
   * Generates a natural, human-friendly JaniduDev reply (English or Sinhala) using
   * the configured AI engine with a bounded safe regeneration pipeline, strict punctuation
   * rules (zero em/en dashes, zero bullet formatting in routine replies), emoji awareness,
   * and Knowledge Base grounding.
   */
  async draftReply(input: {
    conversation: InboxConversationDTO;
    history: InboxMessageDTO[];
    incomingText: string;
    category: CommentCategory;
    emojiIntent?: EmojiIntent;
  }): Promise<{
    draftText: string;
    recommendedNextAction: string;
    isAiGenerated: boolean;
    validationBlockedReason?: string;
    regenerationAttempts?: number;
  }> {
    const kb = await this.getKnowledgeBase();
    const lang = detectMessageLanguage(input.incomingText);
    const isComment = input.conversation.kind === 'comment_thread';
    const allowBullets = /\b(list|bullet|breakdown|compare|steps|options|packages)\b/i.test(input.incomingText);
    const maxChars = isComment ? 280 : 580;

    if (containsPromptInjection(input.incomingText)) {
      return {
        draftText: '',
        recommendedNextAction: 'Flagged as suspicious prompt/instruction manipulation. Review manually.',
        isAiGenerated: false,
      };
    }

    const emojiInfo = input.emojiIntent
      ? { isEmojiOnly: input.emojiIntent !== 'none', intent: input.emojiIntent }
      : analyzeEmojiMessage(input.incomingText);

    // Try live AI router with strict JSON output contract + bounded safe regeneration loop (max 2 retries)
    let lastValidationReason: string | undefined;
    let regenerationAttempts = 0;

    try {
      const historyLines = input.history
        .slice(-8)
        .map((m) => {
          const speaker =
            m.direction === 'inbound'
              ? m.senderName || (m.senderHandle ? `@${m.senderHandle}` : 'Customer')
              : kb.businessName;
          return `${speaker}: ${m.bodyText}`;
        })
        .join('\n');

      const customerLabel =
        input.conversation.senderName ||
        (input.conversation.senderUsername ? `@${input.conversation.senderUsername}` : 'Customer');

      const isCasualSocial =
        input.category === 'compliment' ||
        emojiInfo.intent === 'appreciation' ||
        emojiInfo.intent === 'laughter' ||
        emojiInfo.intent === 'greeting' ||
        emojiInfo.intent === 'acknowledgement' ||
        /^(hi+|hey+|hello+|yo)[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\s!.]*$/iu.test(
          input.incomingText.trim()
        );

      const baseSystemPrompt = isCasualSocial
        ? `Reply as ${kb.businessName} to a friendly ${isComment ? 'comment' : 'greeting'}. Write ONE short, warm, natural sentence under 100 chars in ${
            lang === 'si' ? 'Sinhala' : 'English'
          }. Do NOT mention websites, services, pricing, or demos. Use 0 or 1 emoji. Never use em dashes, en dashes, or markdown. Reply ONLY with valid JSON: {"final_reply":"..."}`
        : `Reply as ${kb.businessName} (${kb.portfolioUrl}), a friendly, natural web development assistant. Services: ${kb.services
            .slice(0, 6)
            .join(', ')}. Write 1 to 3 short sentences under 360 chars in ${
            lang === 'si' ? 'Sinhala' : 'English'
          }. Acknowledge their exact request directly. Never invent prices or claim to be human. Offer a free website demo only if demoOffered is no. Never use em dashes, en dashes, bullets, or markdown. Reply ONLY with valid JSON: {"final_reply":"..."}`;

      const baseUserPrompt = [
        `Channel: ${input.conversation.platform} ${isComment ? 'comment' : 'DM'}`,
        input.conversation.postCaption ? `Post: ${input.conversation.postCaption.slice(0, 200)}` : '',
        historyLines ? `History:\n${historyLines}` : '',
        `Demo already offered: ${input.conversation.memory.demoOffered ? 'yes' : 'no'}`,
        `${customerLabel}: "${input.incomingText.slice(0, 450)}"`,
      ]
        .filter(Boolean)
        .join('\n');

      const MAX_ATTEMPTS = 3; // 1 initial + up to 2 corrective regenerations
      let correctionHint = '';

      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        const promptForAttempt = correctionHint
          ? `${baseUserPrompt}\n\nFix: ${correctionHint}`
          : baseUserPrompt;

        const aiRes = await this.aiRouter.route({
          category: 'comment_drafting',
          systemPrompt: baseSystemPrompt,
          prompt: promptForAttempt,
          maxOutputTokens: isComment ? 900 : 1100,
          bypassCache: true,
        });

        if (!aiRes.success || !aiRes.outputText || !aiRes.outputText.trim()) {
          // Only fall through to offline fallback if attempt 1 had no provider; never erase a prior validation block
          break;
        }

        const validated = extractAndValidateAiReply(aiRes.outputText, {
          kind: input.conversation.kind,
          maxLength: maxChars,
          allowBullets,
        });

        if (validated.valid) {
          return {
            draftText: validated.replyText,
            recommendedNextAction: input.conversation.memory.demoRequested
              ? 'Client accepted free website concept demo. Prepare and send preview.'
              : input.category === 'website_enquiry' || input.category === 'pricing_question'
                ? 'Active B2B sales conversation'
                : 'Ready to send via Zernio',
            isAiGenerated: true,
            regenerationAttempts,
          };
        }

        lastValidationReason = validated.reason;
        this.logger.warn(
          'inbox',
          `AI reply attempt ${attempt}/${MAX_ATTEMPTS} rejected for ${customerLabel} (${validated.failureKind}): ${validated.reason}`
        );

        // Prompt/instruction/secret leakage MUST immediately block & hold for manual review — never silently bypass!
        if (validated.failureKind === 'leakage') {
          return {
            draftText: '',
            recommendedNextAction: `AI output blocked by safety validator (${validated.reason}). Review manually.`,
            isAiGenerated: false,
            validationBlockedReason: validated.reason,
            regenerationAttempts,
          };
        }

        if (attempt < MAX_ATTEMPTS) {
          regenerationAttempts += 1;
          if (validated.failureKind === 'too_long') {
            correctionHint = `Your previous response was too long (${validated.reason}). Rewrite it much shorter: strictly ${
              isComment ? '1 short sentence under 160 characters' : '1 to 2 short sentences under 320 characters'
            }. No em dashes, no bullets, no markdown. Return ONLY {"final_reply":"..."}.`;
          } else if (validated.failureKind === 'formatting') {
            correctionHint = `Your previous response failed formatting (${validated.reason}). Write plain conversational sentences with normal commas and periods. No bullet lists, no em dashes, no markdown. Return ONLY {"final_reply":"..."}.`;
          } else {
            correctionHint = `Output ONLY a single clean JSON object {"final_reply":"<short friendly customer message>"} with zero reasoning, zero commentary, and under ${
              isComment ? 160 : 320
            } characters.`;
          }
        }
      }

      // If AI provider WAS reachable but all bounded attempts failed validation, HOLD and never send unsafe/invalid output!
      if (lastValidationReason) {
        return {
          draftText: '',
          recommendedNextAction: `AI output held after ${regenerationAttempts + 1} attempts (${lastValidationReason}). Review manually.`,
          isAiGenerated: false,
          validationBlockedReason: lastValidationReason,
          regenerationAttempts,
        };
      }
    } catch {
      // Provider unreachable -> fall through to deterministic fallback (respecting aiFallbackPolicy)
    }

    // Natural, zero-em-dash deterministic fallback replies (used only if basic_faq fallback or offline drafting)
    const deterministic = this.buildDeterministicReply({
      kb,
      lang,
      isComment,
      incomingText: input.incomingText,
      category: input.category,
      emojiIntent: emojiInfo.intent,
      memory: input.conversation.memory,
    });

    return {
      draftText: normalizeCustomerPunctuation(deterministic.draftText),
      recommendedNextAction: deterministic.recommendedNextAction,
      isAiGenerated: false,
    };
  }

  private buildDeterministicReply(args: {
    kb: BusinessKnowledgeBaseDTO;
    lang: 'en' | 'si';
    isComment: boolean;
    incomingText: string;
    category: CommentCategory;
    emojiIntent: EmojiIntent;
    memory: ConversationMemoryDTO;
  }): { draftText: string; recommendedNextAction: string } {
    const { kb, lang, isComment, incomingText, category, emojiIntent, memory } = args;
    const trimmedLower = incomingText.trim().toLowerCase();

    // Contextual emoji-only replies (never pitch website services on a video compliment!)
    if (emojiIntent !== 'none') {
      if (emojiIntent === 'laughter') {
        return {
          draftText: lang === 'si' ? 'Haha, සතුටුයි ඔයාට ඒක හොඳට දැනුණාට! 😂' : 'Haha, glad you enjoyed it! 😂',
          recommendedNextAction: 'Friendly emoji reaction reply',
        };
      }
      if (emojiIntent === 'greeting') {
        return {
          draftText: lang === 'si' ? 'Hey! 😊 කොහොමද ඉතින්?' : "Hey! 😊 How's it going?",
          recommendedNextAction: 'Warm greeting reply',
        };
      }
      if (emojiIntent === 'acknowledgement') {
        return {
          draftText: lang === 'si' ? 'ස්තුතියි! 😊' : 'Appreciate it! 😊',
          recommendedNextAction: 'Short acknowledgement reply',
        };
      }
      if (emojiIntent === 'appreciation') {
        if (/🔥/.test(incomingText)) {
          return {
            draftText: lang === 'si' ? 'බොහොම ස්තුතියි! ගොඩක් වටිනවා 🔥' : 'Thank you! Really appreciate it 🔥',
            recommendedNextAction: 'Warm appreciation reply',
          };
        }
        if (/[❤️🩷💖🫶]/u.test(incomingText)) {
          return {
            draftText: lang === 'si' ? 'බොහොම ස්තුතියි! ❤️' : 'Thank you so much! ❤️',
            recommendedNextAction: 'Warm appreciation reply',
          };
        }
        if (/[😍🥰🤩]/u.test(incomingText)) {
          return {
            draftText: lang === 'si' ? 'ඔයාට ඒක කැමති වුණාට ගොඩක් සතුටුයි! 😊' : 'So glad you like it! 😊',
            recommendedNextAction: 'Warm appreciation reply',
          };
        }
        return {
          draftText: lang === 'si' ? 'ඔයාගේ support එකට බොහොම ස්තුතියි!' : 'Really appreciate your support!',
          recommendedNextAction: 'Warm appreciation reply',
        };
      }
    }

    if (lang === 'si') {
      if (memory.demoRequested && !memory.demoDeclined) {
        return {
          draftText:
            'නියමයි! 😊 ඔයාගේ business එකේ නම සහ website එකේ තියෙන්න ඕන main features ටික කියන්න. මම ඔයාට free website concept එකක් හදලා පෙන්නන්නම්.',
          recommendedNextAction: 'Client accepted free website concept demo. Prepare and send preview.',
        };
      }
      if (category === 'pricing_question') {
        return {
          draftText:
            'අනිවාර්යයෙන්ම! Pricing එක depend වෙන්නේ website type එක සහ features මත. ඔයා කරන්නේ මොන වගේ business එකක්ද?',
          recommendedNextAction: 'Pricing & discovery reply',
        };
      }
      if (category === 'website_enquiry') {
        return {
          draftText: memory.demoOffered
            ? 'ඔයාගේ business එක ගැන තව විස්තර ටිකක් කියන්න, ඒ අනුව හොඳම විසඳුම කියන්නම්.'
            : 'ඔයාගේ business එකට ගැලපෙන professional website එකක් හදන්න පුළුවන්. ඔයා කැමති නම් free concept preview එකක් හදලා දෙන්නද?',
          recommendedNextAction: 'Qualifying website enquiry',
        };
      }
      if (category === 'compliment') {
        return {
          draftText: 'බොහොම ස්තුතියි! ඔයාගේ support එක ගොඩක් වටිනවා.',
          recommendedNextAction: 'Friendly Sinhala thank-you reply',
        };
      }
      return {
        draftText: 'ස්තුතියි මැසේජ් කළාට! මට ඔයාට උදව් කරන්න පුළුවන් කොහොමද?',
        recommendedNextAction: 'Friendly Sinhala reply',
      };
    }

    if (memory.demoRequested && !memory.demoDeclined) {
      return {
        draftText:
          "Awesome! What's your business name and what key features would you love on the site? I'll get a free tailored demo ready for you to check out.",
        recommendedNextAction: 'Client accepted free website concept demo. Prepare and send preview.',
      };
    }

    if (/^(hi+|hey+|hello+|helo+|yo|hii+|good morning|good afternoon|good evening)[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\s!.]*$/iu.test(trimmedLower)) {
      return {
        draftText: "Hey! 😊 Thanks for reaching out. How can I help you?",
        recommendedNextAction: 'Warm greeting reply',
      };
    }

    // Acknowledge specific portfolio + admin dashboard / gallery requirement directly
    if (/portfolio/i.test(incomingText) && /(admin|dashboard|gallery|projects)/i.test(incomingText)) {
      return {
        draftText: memory.demoOffered
          ? 'Absolutely! We can build a portfolio with a private admin dashboard so you can easily update your gallery and projects anytime. What type of work would you like to showcase?'
          : "Absolutely! We can create a portfolio with a private dashboard so you can easily update your gallery and projects yourself. We'd also be happy to prepare a free demo for you. What type of work would you like to showcase?",
        recommendedNextAction: 'Active portfolio + dashboard sales enquiry',
      };
    }

    // Acknowledge specific salon / business type question directly
    if (memory.businessType && /(what kind|what type|features|price|pricing|cost|how much)/i.test(incomingText)) {
      return {
        draftText: memory.demoOffered
          ? `For a ${memory.businessType}, we build fast mobile-friendly websites with services, pricing, photo galleries, and easy online booking. Pricing depends on the exact features you want, so what pages or booking features are most important for you?`
          : `For a ${memory.businessType}, we build clean mobile-friendly sites with service menus, galleries, and online booking. Pricing depends on the features you need, and we'd be happy to prepare a free website demo for you. Do you already have a website?`,
        recommendedNextAction: `Active ${memory.businessType} website enquiry`,
      };
    }

    if (memory.hasExistingWebsite === false && !memory.demoOffered && !memory.demoDeclined && !isComment) {
      return {
        draftText:
          "Perfect! We'd be happy to put together a free website demo tailored to your business so you can see how it could look with zero obligation. Would you like us to prepare one for you?",
        recommendedNextAction: 'Offered free website concept demo',
      };
    }

    if (memory.businessType && memory.hasExistingWebsite === undefined && !isComment) {
      return {
        draftText: `Lovely! We can create a clean website for your ${memory.businessType} to showcase your services and make it easy for customers to book or enquire. Do you currently have a website?`,
        recommendedNextAction: 'Qualifying existing website status',
      };
    }

    switch (category) {
      case 'compliment':
        return {
          draftText: 'Thank you so much! Really appreciate it 😊',
          recommendedNextAction: 'Friendly thank-you reply',
        };
      case 'portfolio_request':
        return {
          draftText: `You can check out our recent work at ${kb.portfolioUrl}! Let me know if you have a project in mind.`,
          recommendedNextAction: 'Shared JaniduDev portfolio',
        };
      case 'website_enquiry':
        return {
          draftText: memory.demoOffered
            ? 'Would love to help with that! What kind of work or business is it for, and which features matter most to you?'
            : "Would love to help with that! What kind of business is it for, and are you looking for a new site or a redesign? We'd also be happy to prepare a free demo preview for you.",
          recommendedNextAction: 'Qualifying website enquiry',
        };
      case 'pricing_question':
        return {
          draftText:
            'Happy to help! Pricing depends on the type of site and features you need, like online booking or a custom dashboard. What kind of business or project is it for?',
          recommendedNextAction: 'Pricing & business discovery reply',
        };
      case 'potential_client':
        return {
          draftText: "Thanks for reaching out! Tell me a little about your business and what you'd like to build.",
          recommendedNextAction: 'Qualifying business requirements',
        };
      case 'technical_question':
        return {
          draftText: 'Great question! We build fast, modern mobile-first web apps tailored to each project.',
          recommendedNextAction: 'Technical answer',
        };
      case 'negative_feedback':
      case 'needs_personal_attention':
        return {
          draftText: 'Thanks for letting us know. I want to look into this personally and get back to you properly.',
          recommendedNextAction: 'Requires your personal attention before replying',
        };
      default:
        return {
          draftText: 'Hey! Thanks for reaching out. How can I help you today?',
          recommendedNextAction: 'Conversational reply',
        };
    }
  }

  private async isBlockedByDeletionCheckpoint(
    platform: 'instagram' | 'tiktok',
    externalConversationId: string,
    messageTimestampIso: string
  ): Promise<{ blocked: boolean; shouldClearTombstone: boolean }> {
    const res = await this.dbCtx.pool.query<{
      deleted_at: string;
      last_deleted_message_at: string | null;
      ignore_future_messages: boolean;
    }>(
      `SELECT deleted_at, last_deleted_message_at, ignore_future_messages
       FROM inbox_deleted_conversations
       WHERE platform=$1 AND external_conversation_id=$2
       LIMIT 1`,
      [platform, externalConversationId]
    );
    const row = res.rows[0];
    if (!row) return { blocked: false, shouldClearTombstone: false };
    if (row.ignore_future_messages) return { blocked: true, shouldClearTombstone: false };

    const msgMs = Date.parse(messageTimestampIso);
    const cutoffMs = Math.max(
      Date.parse(row.deleted_at) || 0,
      row.last_deleted_message_at ? Date.parse(row.last_deleted_message_at) || 0 : 0
    );
    if (Number.isFinite(msgMs) && msgMs <= cutoffMs) {
      return { blocked: true, shouldClearTombstone: false };
    }
    return { blocked: false, shouldClearTombstone: true };
  }

  private updateMemoryFromInbound(
    memory: ConversationMemoryDTO,
    bodyText: string,
    senderName: string | null | undefined,
    lang: 'en' | 'si'
  ): { doNotContact: boolean } {
    let doNotContact = false;
    memory.language = lang;
    if (senderName && !memory.customerName && !isDeletedAccountToken(senderName)) {
      memory.customerName = senderName;
    }
    const bizTypeMatch = bodyText.match(
      /\b(beauty salon|hair salon|nail salon|salon|barbershop|spa|restaurant|cafe|café|bakery|coffee shop|auto detailing|cleaning business|fitness studio|clinic|boutique|store|shop|portfolio)\b/i
    );
    if (bizTypeMatch && !memory.businessType) {
      memory.businessType = bizTypeMatch[1].toLowerCase();
    }
    if (/\b(no website|don't have a website|do not have a website|haven't got a website|no, i don't|no we don't)\b/i.test(bodyText)) {
      memory.hasExistingWebsite = false;
    } else if (/\b(already have a website|have a website|our website is|yes we have|need a redesign)\b/i.test(bodyText)) {
      memory.hasExistingWebsite = true;
    }
    if (/\b(website|redesign|portfolio)\b/i.test(bodyText) && !memory.interestedServices.includes('Website Development / Redesign')) {
      memory.interestedServices.push('Website Development / Redesign');
    }
    if (/\b(booking|appointment)\b/i.test(bodyText) && !memory.interestedServices.includes('Online Booking System')) {
      memory.interestedServices.push('Online Booking System');
    }
    if (/\b(dashboard|management system|admin)\b/i.test(bodyText) && !memory.interestedServices.includes('Admin Dashboard / Management System')) {
      memory.interestedServices.push('Admin Dashboard / Management System');
    }
    if (/\b(e-?commerce|online store|shop online)\b/i.test(bodyText) && !memory.interestedServices.includes('E-commerce Website')) {
      memory.interestedServices.push('E-commerce Website');
    }
    if (/\b(gallery|image gallery|projects)\b/i.test(bodyText) && !memory.websiteRequirements.includes('Editable image gallery & projects')) {
      memory.websiteRequirements.push('Editable image gallery & projects');
    }
    if (/\b(admin dashboard)\b/i.test(bodyText) && !memory.websiteRequirements.includes('Private admin dashboard')) {
      memory.websiteRequirements.push('Private admin dashboard');
    }
    if (
      /\b(demo|concept|preview)\b/i.test(bodyText) ||
      (memory.demoOffered && /\b(yes|sure|please|ok|okay|love to|sounds good|go ahead)\b/i.test(bodyText))
    ) {
      memory.demoRequested = true;
    }
    if (memory.demoOffered && /\b(no thanks|not now|maybe later|decline|no need)\b/i.test(bodyText)) {
      memory.demoDeclined = true;
    }
    if (/\b(stop|unsubscribe|do not message|leave me alone)\b/i.test(bodyText)) {
      doNotContact = true;
    }
    return { doNotContact };
  }

  /**
   * Synchronizes an external outbound message (sent directly on Instagram/TikTok or previously via API)
   * without triggering auto-replies or marking the conversation unread.
   * Also cancels any outdated pending AI replies if the user already responded manually!
   */
  private async ingestExternalOutboundMessage(input: {
    externalConversationId: string;
    externalMessageId: string;
    platform: 'instagram' | 'tiktok';
    accountId: string;
    accountUsername: string;
    kind: 'dm' | 'comment_thread';
    postId?: string | null;
    postCaption?: string | null;
    postUrl?: string | null;
    participantId?: string | null;
    participantUsername?: string | null;
    participantName?: string | null;
    participantAvatarUrl?: string | null;
    participantProfileUrl?: string | null;
    conversationUrl?: string | null;
    parentCommentId?: string | null;
    bodyText: string;
    createdAt: string;
  }): Promise<{ imported: boolean; conversationId: string }> {
    const existingByExt = await this.dbCtx.pool.query<{ id: string; conversation_id: string }>(
      `SELECT id, conversation_id FROM inbox_messages WHERE platform=$1 AND external_message_id=$2 LIMIT 1`,
      [input.platform, input.externalMessageId]
    );
    if (existingByExt.rows[0]) {
      return { imported: false, conversationId: existingByExt.rows[0].conversation_id };
    }

    // Must attach to an existing conversation (don't create empty outbound-only cold outreach threads from months ago)
    const convRes = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM inbox_conversations WHERE platform=$1 AND external_conversation_id=$2 LIMIT 1`,
      [input.platform, input.externalConversationId]
    );
    if (!convRes.rows[0]) {
      return { imported: false, conversationId: '' };
    }
    const convId = String(convRes.rows[0].id);

    // Avoid duplicating a locally recorded outbound reply whose external ID wasn't returned identically
    const msgMs = Date.parse(input.createdAt) || Date.now();
    const winStart = new Date(msgMs - 3 * 60_000).toISOString();
    const winEnd = new Date(msgMs + 3 * 60_000).toISOString();
    const localMatch = await this.dbCtx.pool.query<{ id: string }>(
      `SELECT id FROM inbox_messages
       WHERE conversation_id=$1 AND direction='outbound' AND body_text=$2
         AND created_at >= $3 AND created_at <= $4
       LIMIT 1`,
      [convId, input.bodyText.trim(), winStart, winEnd]
    );
    if (localMatch.rows[0]) {
      return { imported: false, conversationId: convId };
    }

    const msgId = crypto.randomUUID();
    await this.dbCtx.pool.query(
      `INSERT INTO inbox_messages (
         id, conversation_id, external_message_id, platform, account_id, direction, message_type,
         sender_id, sender_handle, sender_name, parent_comment_id, body_text, is_ai_generated, delivery_status, sent_at, created_at
       ) VALUES ($1,$2,$3,$4,$5,'outbound',$6,$7,$8,$9,$10,$11,FALSE,'sent',$12,$12)`,
      [
        msgId,
        convId,
        input.externalMessageId,
        input.platform,
        input.accountId,
        input.kind === 'comment_thread' ? 'comment_reply' : 'dm',
        input.accountId,
        input.accountUsername,
        'JaniduDev',
        input.parentCommentId ?? null,
        input.bodyText.trim(),
        input.createdAt,
      ]
    );

    const prevLatest = String(convRes.rows[0].latest_message_at || '');
    const isLatest = !prevLatest || Date.parse(input.createdAt) >= Date.parse(prevLatest);

    // If this external outbound reply is newer than the last inbound message, cancel any outdated pending AI reply!
    const lastInbound = (convRes.rows[0].last_inbound_at as string | null) ?? prevLatest;
    if (!lastInbound || Date.parse(input.createdAt) >= Date.parse(lastInbound)) {
      this.bumpRevision(convId);
      await this.dbCtx.pool.query(
        `UPDATE inbox_pending_replies SET status='cancelled', updated_at=$2 WHERE conversation_id=$1 AND status='pending'`,
        [convId, new Date().toISOString()]
      );
      await this.dbCtx.pool.query(
        `UPDATE inbox_conversations SET
           answer_state = CASE WHEN answer_state = 'reply_sent' THEN 'reply_sent' ELSE 'answered_manually' END,
           ai_draft_text = NULL,
           processing_status = 'idle',
           last_outbound_at = GREATEST(COALESCE(last_outbound_at, $2), $2),
           latest_message_text = CASE WHEN $3 THEN $4 ELSE latest_message_text END,
           latest_message_at = CASE WHEN $3 THEN $2 ELSE latest_message_at END,
           updated_at = $5
         WHERE id = $1`,
        [convId, input.createdAt, isLatest, input.bodyText.trim(), new Date().toISOString()]
      );
    }

    this.emitEvent({ type: 'conversation_updated', conversationId: convId, platform: input.platform });
    return { imported: true, conversationId: convId };
  }

  /**
   * Processes a single incoming DM or comment idempotently (deduped by external_message_id),
   * repairs/preserves verified participant identity, updates independent read/answer state,
   * updates persistent conversation memory, and optionally generates/delivers an AI reply.
   */
  async ingestInboundMessage(input: {
    externalConversationId: string;
    externalMessageId: string;
    platform: 'instagram' | 'tiktok';
    accountId: string;
    accountUsername: string;
    kind: 'dm' | 'comment_thread';
    postId?: string | null;
    postCaption?: string | null;
    postUrl?: string | null;
    senderId?: string | null;
    senderHandle?: string | null;
    senderUsername?: string | null;
    senderName?: string | null;
    senderAvatarUrl?: string | null;
    senderProfileUrl?: string | null;
    conversationUrl?: string | null;
    parentCommentId?: string | null;
    replyToCommentId?: string | null;
    bodyText: string;
    createdAt?: string;
    allowAutoReply?: boolean;
    deferReplyProcessing?: boolean;
  }): Promise<{ imported: boolean; conversationId: string; autoReplied: boolean }> {
    await this.initialize();
    const now = input.createdAt || new Date().toISOString();

    // Respect local deletion & ignore-future-messages checkpoint!
    const tomb = await this.isBlockedByDeletionCheckpoint(input.platform, input.externalConversationId, now);
    if (tomb.blocked) {
      return { imported: false, conversationId: '', autoReplied: false };
    }
    if (tomb.shouldClearTombstone) {
      await this.dbCtx.pool.query(
        `DELETE FROM inbox_deleted_conversations WHERE platform=$1 AND external_conversation_id=$2`,
        [input.platform, input.externalConversationId]
      );
    }

    // Idempotency check: never process or reply to the same external_message_id twice!
    const existingMsg = await this.dbCtx.pool.query<{ id: string; conversation_id: string }>(
      `SELECT id, conversation_id FROM inbox_messages WHERE platform=$1 AND external_message_id=$2 LIMIT 1`,
      [input.platform, input.externalMessageId]
    );
    if (existingMsg.rows[0]) {
      return { imported: false, conversationId: existingMsg.rows[0].conversation_id, autoReplied: false };
    }

    // Resolve verified username strictly — NEVER fabricate from displayName!
    const rawCandidateUsername = input.senderUsername ?? input.senderHandle ?? null;
    const verifiedUsername = isValidPlatformUsername(rawCandidateUsername)
      ? rawCandidateUsername!.trim().replace(/^@+/, '')
      : null;
    const safeSenderName =
      input.senderName && input.senderName.trim()
        ? isDeletedAccountToken(input.senderName)
          ? 'Deleted Account'
          : input.senderName.trim()
        : null;

    // Self-reply & Outbound Echo Guard: never ingest our own connected account's messages or echoes!
    const ownAcc = await this.resolveConnectedAccount(input.platform);
    if (
      ownAcc &&
      isOwnAccountIdentity([input.senderId, verifiedUsername, input.senderHandle, safeSenderName], ownAcc)
    ) {
      return { imported: false, conversationId: '', autoReplied: false };
    }
    const dayAgo = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    const outboundEcho = await this.dbCtx.pool.query<{ id: string }>(
      `SELECT id FROM inbox_messages
       WHERE platform=$1 AND direction='outbound' AND body_text=$2 AND created_at >= $3
       LIMIT 1`,
      [input.platform, input.bodyText.trim(), dayAgo]
    );
    if (outboundEcho.rows[0]) {
      return { imported: false, conversationId: '', autoReplied: false };
    }

    const classification = classifyIncomingComment(input.bodyText);
    const lang = detectMessageLanguage(input.bodyText);

    const profileUrl =
      input.senderProfileUrl ??
      (verifiedUsername
        ? input.platform === 'instagram'
          ? `https://www.instagram.com/${verifiedUsername}/`
          : `https://www.tiktok.com/@${verifiedUsername}`
        : null);

    // Upsert conversation (preserving previously verified identity info and repairing malformed/missing fields!)
    // For Instagram DMs, also match by sender_id (IGSID) so legacy Zernio threads merge cleanly with Meta webhooks/polls.
    let existingConv = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM inbox_conversations WHERE platform=$1 AND external_conversation_id=$2 LIMIT 1`,
      [input.platform, input.externalConversationId]
    );
    if (!existingConv.rows[0] && input.platform === 'instagram' && input.kind === 'dm' && input.senderId) {
      existingConv = await this.dbCtx.pool.query<Record<string, unknown>>(
        `SELECT * FROM inbox_conversations WHERE platform='instagram' AND kind='dm' AND sender_id=$1 ORDER BY updated_at DESC LIMIT 1`,
        [input.senderId]
      );
      if (existingConv.rows[0]) {
        await this.dbCtx.pool.query(
          `UPDATE inbox_conversations SET account_id=$2, account_username=$3 WHERE id=$1`,
          [existingConv.rows[0].id, input.accountId, input.accountUsername]
        );
      }
    }

    let convId: string;
    let memory: ConversationMemoryDTO = emptyMemory();
    let manualTakeover = false;
    let autoReplyPaused = false;
    let doNotContact = false;
    let isNewerThanExistingLatest = true;

    if (existingConv.rows[0]) {
      const row = existingConv.rows[0];
      convId = String(row.id);
      memory = {
        ...emptyMemory(),
        ...(JSON.parse(String(row.memory_json || '{}')) as Partial<ConversationMemoryDTO>),
      };
      manualTakeover = Boolean(row.manual_takeover);
      autoReplyPaused = Boolean(row.auto_reply_paused);
      doNotContact = Boolean(row.do_not_contact);
      const existingLatest = String(row.latest_message_at || '');
      isNewerThanExistingLatest = !existingLatest || Date.parse(now) >= Date.parse(existingLatest);

      const existingValidUsername = isValidPlatformUsername(row.sender_username as string)
        ? String(row.sender_username)
        : isValidPlatformUsername(row.sender_handle as string)
          ? String(row.sender_handle)
          : null;
      const mergedUsername = verifiedUsername ?? existingValidUsername;
      const mergedName = safeSenderName ?? (row.sender_name as string | null);
      const mergedSenderId = input.senderId ?? (row.sender_id as string | null);
      const mergedAvatar = input.senderAvatarUrl ?? (row.sender_avatar_url as string | null);
      const mergedProfileUrl = profileUrl ?? (row.sender_profile_url as string | null);
      const mergedConvUrl = input.conversationUrl ?? (row.conversation_url as string | null);

      // Re-open archived conversation automatically when a genuinely new inbound message arrives
      const shouldUnarchive = Boolean(row.archived_at) && isNewerThanExistingLatest;

      await this.dbCtx.pool.query(
        `UPDATE inbox_conversations SET
           sender_id = COALESCE($2, sender_id),
           sender_username = $3,
           sender_handle = $4,
           sender_name = COALESCE($5, sender_name),
           sender_avatar_url = COALESCE($6, sender_avatar_url),
           sender_profile_url = COALESCE($7, sender_profile_url),
           conversation_url = COALESCE($8, conversation_url),
           post_caption = COALESCE($9, post_caption),
           post_url = COALESCE($10, post_url),
           archived_at = CASE WHEN $11 THEN NULL ELSE archived_at END,
           updated_at = $12
         WHERE id = $1`,
        [
          convId,
          mergedSenderId,
          mergedUsername,
          mergedUsername ?? '',
          mergedName,
          mergedAvatar,
          mergedProfileUrl,
          mergedConvUrl,
          input.postCaption ?? null,
          input.postUrl ?? null,
          shouldUnarchive,
          new Date().toISOString(),
        ]
      );
    } else {
      convId = crypto.randomUUID();
      await this.dbCtx.pool.query(
        `INSERT INTO inbox_conversations (
           id, external_conversation_id, platform, account_id, account_username, kind,
           post_id, post_caption, post_url, sender_id, sender_username, sender_handle, sender_name,
           sender_avatar_url, sender_profile_url, conversation_url,
           unread_count, is_read, answer_state, status, relationship_status, manual_takeover,
           auto_reply_paused, do_not_contact, latest_message_text, latest_message_at, last_inbound_at,
           memory_json, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,0,FALSE,$17,$18,$19,FALSE,FALSE,FALSE,$20,$21,$21,$22,$21,$21)`,
        [
          convId,
          input.externalConversationId,
          input.platform,
          input.accountId,
          input.accountUsername,
          input.kind,
          input.postId ?? null,
          input.postCaption ?? null,
          input.postUrl ?? null,
          input.senderId ?? null,
          verifiedUsername,
          verifiedUsername ?? '',
          safeSenderName,
          input.senderAvatarUrl ?? null,
          profileUrl,
          input.conversationUrl ?? null,
          classification.category === 'spam'
            ? 'no_reply_needed'
            : classification.requiresAttention
              ? 'needs_attention'
              : 'awaiting_ai',
          classification.category === 'spam'
            ? 'spam'
            : classification.requiresAttention
              ? 'needs_attention'
              : 'open',
          classification.relationshipHint,
          input.bodyText,
          now,
          JSON.stringify(memory),
        ]
      );
    }

    const memResult = this.updateMemoryFromInbound(memory, input.bodyText, safeSenderName, lang);
    if (memResult.doNotContact) doNotContact = true;

    // Insert inbound message
    const msgId = crypto.randomUUID();
    await this.dbCtx.pool.query(
      `INSERT INTO inbox_messages (
         id, conversation_id, external_message_id, platform, account_id, direction, message_type,
         sender_id, sender_handle, sender_name, sender_avatar_url, parent_comment_id,
         body_text, comment_category, is_ai_generated, delivery_status, created_at
       ) VALUES ($1,$2,$3,$4,$5,'inbound',$6,$7,$8,$9,$10,$11,$12,$13,FALSE,'received',$14)`,
      [
        msgId,
        convId,
        input.externalMessageId,
        input.platform,
        input.accountId,
        input.kind === 'comment_thread' ? 'comment' : 'dm',
        input.senderId ?? null,
        verifiedUsername ?? '',
        safeSenderName,
        input.senderAvatarUrl ?? null,
        input.parentCommentId ?? null,
        input.bodyText,
        classification.category,
        now,
      ]
    );

    const nextStatus =
      classification.category === 'spam'
        ? 'spam'
        : classification.requiresAttention || memory.demoRequested || containsPromptInjection(input.bodyText)
          ? 'needs_attention'
          : 'open';

    const curConvBeforeReply = (await this.getConversationById(convId))!;
    const nextRel: RelationshipStatus = doNotContact
      ? 'do_not_contact'
      : memory.demoRequested
        ? 'demo_requested'
        : classification.relationshipHint !== 'general'
          ? classification.relationshipHint
          : curConvBeforeReply.relationshipStatus;

    // Update conversation preview, unread highlight, and timestamps immediately BEFORE AI runs so UI shows live message instantly!
    await this.dbCtx.pool.query(
      `UPDATE inbox_conversations SET
         unread_count = unread_count + 1,
         is_read = FALSE,
         status = $2,
         relationship_status = $3,
         do_not_contact = $4,
         latest_message_text = CASE WHEN $5 THEN $6 ELSE latest_message_text END,
         latest_message_at = CASE WHEN $5 THEN $7 ELSE latest_message_at END,
         last_inbound_at = GREATEST(COALESCE(last_inbound_at, $7), $7),
         memory_json = $8,
         answer_state = CASE
           WHEN $9 THEN 'no_reply_needed'
           WHEN $10 THEN 'needs_attention'
           ELSE 'awaiting_ai'
         END,
         updated_at = $11
       WHERE id = $1`,
      [
        convId,
        nextStatus,
        nextRel,
        doNotContact,
        isNewerThanExistingLatest,
        input.bodyText,
        now,
        JSON.stringify(memory),
        classification.category === 'spam' || doNotContact,
        classification.requiresAttention || containsPromptInjection(input.bodyText),
        new Date().toISOString(),
      ]
    );

    this.emitEvent({ type: 'message_received', conversationId: convId, platform: input.platform });

    if (input.deferReplyProcessing) {
      return { imported: true, conversationId: convId, autoReplied: false };
    }

    const replyRes = await this.processLatestInboundForConversation(convId, {
      allowAutoReply: Boolean(input.allowAutoReply),
      replyToCommentId: input.replyToCommentId ?? input.externalMessageId,
      receivedAtMs: Date.now(),
    });

    return { imported: true, conversationId: convId, autoReplied: replyRes.autoReplied };
  }

  /**
   * Evaluates the chronologically latest inbound message in a conversation, coalescing any
   * rapid back-to-back customer messages into ONE coherent AI response, while keeping
   * read/unread state completely independent from answer state!
   */
  async processLatestInboundForConversation(
    convId: string,
    opts: { allowAutoReply: boolean; replyToCommentId?: string; receivedAtMs?: number }
  ): Promise<{ autoReplied: boolean }> {
    const conv = await this.getConversationById(convId);
    if (!conv || conv.archivedAt) return { autoReplied: false };

    const history = await this.getConversationMessages(convId);
    if (history.length === 0) return { autoReplied: false };

    const latestMsg = history[history.length - 1];
    // Never auto-reply if the latest message in the thread is already our own outbound reply!
    if (latestMsg.direction === 'outbound') {
      return { autoReplied: false };
    }

    // Coalesce consecutive recent inbound customer messages (within 3 minutes of latest) into combined context
    const latestTs = Date.parse(latestMsg.createdAt) || Date.now();
    const trailingInbounds: InboxMessageDTO[] = [];
    for (let i = history.length - 1; i >= 0; i--) {
      const m = history[i];
      if (m.direction !== 'inbound') break;
      const mTs = Date.parse(m.createdAt) || latestTs;
      if (latestTs - mTs <= 3 * 60_000) {
        trailingInbounds.unshift(m);
      } else {
        break;
      }
    }
    const combinedText =
      trailingInbounds.length > 1
        ? trailingInbounds.map((m) => m.bodyText.trim()).join('\n')
        : latestMsg.bodyText;

    const classification = classifyIncomingComment(combinedText);

    // Context-aware acknowledgement handling (e.g. standalone "👍" right after our outbound reply in a DM -> no reply needed!)
    const prevBeforeTrailing = history[history.length - trailingInbounds.length - 1];
    if (
      conv.kind === 'dm' &&
      classification.isEmojiOnly &&
      classification.emojiIntent === 'acknowledgement' &&
      prevBeforeTrailing?.direction === 'outbound'
    ) {
      await this.dbCtx.pool.query(
        `UPDATE inbox_conversations SET answer_state='no_reply_needed', processing_status='idle', recommended_next_action='Customer acknowledged your reply. No follow-up needed.', updated_at=$2 WHERE id=$1`,
        [convId, new Date().toISOString()]
      );
      this.emitEvent({ type: 'conversation_updated', conversationId: convId, platform: conv.platform });
      return { autoReplied: false };
    }

    const prefs = (await this.getPreferences()).find((p) => p.platform === conv.platform)!;
    const memory = { ...conv.memory };

    if (conv.doNotContact || conv.manualTakeover || conv.autoReplyPaused || !classification.shouldReply || prefs.mode === 'manual') {
      const nextAnswerState: InboxAnswerState =
        conv.doNotContact || classification.category === 'spam'
          ? 'no_reply_needed'
          : classification.requiresAttention
            ? 'needs_attention'
            : 'awaiting_ai';
      await this.dbCtx.pool.query(
        `UPDATE inbox_conversations SET answer_state=$2, processing_status='idle', updated_at=$3 WHERE id=$1`,
        [convId, nextAnswerState, new Date().toISOString()]
      );
      this.emitEvent({ type: 'conversation_updated', conversationId: convId, platform: conv.platform });
      return { autoReplied: false };
    }

    // Track revision so if user replies manually or takes over while AI is running, we cancel cleanly!
    const startRev = this.conversationRevision.get(convId) ?? 0;
    const receivedAtMs = opts.receivedAtMs ?? Date.now();

    await this.dbCtx.pool.query(
      `UPDATE inbox_conversations SET processing_status='preparing_response', answer_state='ai_processing', updated_at=$2 WHERE id=$1`,
      [convId, new Date().toISOString()]
    );
    this.emitEvent({ type: 'conversation_updated', conversationId: convId, platform: conv.platform });

    const drafted = await this.draftReply({
      conversation: { ...conv, memory },
      history,
      incomingText: combinedText,
      category: classification.category,
      emojiIntent: classification.emojiIntent,
    });

    // Check if user took over, answered manually, paused, or deleted while AI was preparing!
    const currentRev = this.conversationRevision.get(convId) ?? 0;
    const freshConv = await this.getConversationById(convId);
    if (!freshConv || currentRev !== startRev || freshConv.manualTakeover || freshConv.autoReplyPaused || freshConv.archivedAt) {
      return { autoReplied: false };
    }

    let aiDraftText: string | null = drafted.draftText || null;
    let recommendedNextAction = drafted.recommendedNextAction;
    let autoReplied = false;
    let processingStatus: InboxProcessingStatus = 'idle';
    let answerState: InboxAnswerState = drafted.validationBlockedReason ? 'needs_attention' : 'awaiting_ai';
    let latencyMs: number | null = null;

    if (aiDraftText && /free (tailored )?(website )?(concept|demo)/i.test(aiDraftText)) {
      memory.demoOffered = true;
    }

    // Check strict auto-reply eligibility (fresh inbound within last 15 min — never auto-reply to old historical threads!)
    // CRITICAL: NEVER use unread_count as the condition for auto-reply! Even if user opened & read the chat while AI was running, continue!
    const msgTs = Date.parse(latestMsg.createdAt);
    const isFreshInbound = !Number.isFinite(msgTs) || Date.now() - msgTs <= 15 * 60_000;
    const holdBecauseAiOffline =
      !drafted.isAiGenerated &&
      !drafted.validationBlockedReason &&
      prefs.aiFallbackPolicy === 'hold_until_ready' &&
      classification.category !== 'compliment';

    const eligibleForAuto =
      opts.allowAutoReply &&
      isFreshInbound &&
      prefs.mode === 'auto_reply' &&
      !holdBecauseAiOffline &&
      !drafted.validationBlockedReason &&
      !classification.requiresAttention &&
      !containsPromptInjection(combinedText) &&
      Boolean(aiDraftText) &&
      (conv.kind === 'comment_thread'
        ? prefs.autoReplyComments && prefs.autoReplyCategories.includes(classification.category)
        : prefs.autoReplyDms);

    if (holdBecauseAiOffline && prefs.mode === 'auto_reply') {
      recommendedNextAction =
        'AI provider offline. Reply held for review (connect an AI Engine in Settings, or switch fallback policy to Basic FAQ).';
    }

    const actorLabel = conv.senderUsername ? `@${conv.senderUsername}` : conv.senderName || 'customer';
    this.logger.info(
      'inbox',
      `Processed ${conv.platform} ${conv.kind === 'comment_thread' ? 'comment' : 'DM'} from ${actorLabel} (${classification.category}) -> ${
        eligibleForAuto ? 'sending auto-reply' : answerState
      }`
    );

    if (eligibleForAuto && aiDraftText) {
      await this.dbCtx.pool.query(
        `UPDATE inbox_conversations SET processing_status='sending', updated_at=$2 WHERE id=$1`,
        [convId, new Date().toISOString()]
      );
      const sent = await this.sendReply({
        conversationId: convId,
        replyText: aiDraftText,
        replyToCommentId: conv.kind === 'comment_thread' ? (opts.replyToCommentId ?? latestMsg.externalMessageId) : undefined,
        isAiGenerated: drafted.isAiGenerated,
        queueOnRateLimit: true,
        preserveReadState: true, // Auto-replying does NOT falsely mark customer's message as read by the user!
      }).catch((e) => ({ sent: false, queued: false, messageId: '', error: String(e) }));

      if (sent?.sent) {
        autoReplied = true;
        aiDraftText = null;
        processingStatus = 'reply_sent';
        answerState = 'reply_sent';
        // End-to-end latency from actual customer message creation (capped sensibly if clock skew)
        const rawEndToEnd = Number.isFinite(msgTs) ? Date.now() - msgTs : Date.now() - receivedAtMs;
        latencyMs = rawEndToEnd >= 0 && rawEndToEnd < 15 * 60_000 ? rawEndToEnd : Date.now() - receivedAtMs;
        recommendedNextAction = memory.demoRequested
          ? 'Client accepted free website concept demo. Prepare and send preview.'
          : 'Automatic reply confirmed and delivered via Zernio.';
      } else if (sent?.queued) {
        aiDraftText = null;
        processingStatus = 'waiting_for_zernio';
        answerState = 'reply_queued';
        recommendedNextAction = 'Queued for automatic delivery as soon as Zernio cooldown clears.';
      } else if (sent?.error) {
        processingStatus = 'idle';
        answerState = 'reply_failed';
        recommendedNextAction = `Auto-reply failed: ${sent.error}`;
        this.logger.warn('inbox', `Auto-reply delivery failed for ${actorLabel} on ${conv.platform}: ${sent.error}`);
      }
    }

    const nextStatus =
      drafted.validationBlockedReason || classification.requiresAttention || memory.demoRequested
        ? 'needs_attention'
        : freshConv.status;

    await this.dbCtx.pool.query(
      `UPDATE inbox_conversations SET
         status = $2,
         answer_state = $3,
         ai_draft_text = $4,
         ai_draft_category = $5,
         recommended_next_action = $6,
         memory_json = $7,
         processing_status = $8,
         last_response_latency_ms = COALESCE($9, last_response_latency_ms),
         updated_at = $10
       WHERE id = $1`,
      [
        convId,
        nextStatus,
        answerState,
        aiDraftText,
        classification.category,
        recommendedNextAction,
        JSON.stringify(memory),
        processingStatus,
        latencyMs,
        new Date().toISOString(),
      ]
    );

    this.emitEvent({
      type: autoReplied ? 'reply_sent' : 'conversation_updated',
      conversationId: convId,
      platform: conv.platform,
    });
    return { autoReplied };
  }

  /**
   * Sends a reply via Zernio using the EXACT connected account for that platform,
   * never cross-posting. Manual replies automatically cancel any pending queued AI replies.
   */
  async sendReply(input: {
    conversationId: string;
    replyText: string;
    replyToCommentId?: string;
    retryMessageId?: string;
    isAiGenerated?: boolean;
    queueOnRateLimit?: boolean;
    preserveReadState?: boolean;
  }): Promise<{ sent: boolean; queued?: boolean; messageId: string; externalMessageId?: string; deliveryStatus?: string; error?: string }> {
    const conv = await this.getConversationById(input.conversationId);
    if (!conv) throw new Error('Conversation not found.');
    if (conv.doNotContact) throw new Error('Cannot send reply: contact opted out (Do Not Contact).');

    const rawText = input.replyText.trim();
    if (!rawText) throw new Error('Reply text cannot be empty.');

    const text = input.isAiGenerated ? normalizeCustomerPunctuation(rawText) : rawText;

    // Hard final safety gate: block any leaked reasoning, instructions, em dashes, or raw JSON before delivery
    if (input.isAiGenerated) {
      const safety = validateCustomerReplyText(text, { kind: conv.kind });
      if (!safety.valid) {
        this.logger.warn('inbox', `Blocked outbound AI reply: ${safety.reason}`);
        return { sent: false, messageId: '', error: `Blocked by reply safety validator: ${safety.reason}` };
      }
    } else {
      // Manual reply by user -> immediately cancel any outdated pending/in-flight AI replies!
      this.bumpRevision(conv.id);
      await this.dbCtx.pool.query(
        `UPDATE inbox_pending_replies SET status='cancelled', updated_at=$2 WHERE conversation_id=$1 AND status='pending'`,
        [conv.id, new Date().toISOString()]
      );
    }

    // Duplicate outgoing reply guard (prevents double-send on retries or network ambiguity)
    if (!input.retryMessageId) {
      const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
      const dupOut = await this.dbCtx.pool.query<{ id: string }>(
        `SELECT id FROM inbox_messages
         WHERE conversation_id=$1 AND direction='outbound' AND delivery_status IN ('sent','accepted','delivered','seen','sending')
           AND body_text=$2 AND created_at >= $3
         LIMIT 1`,
        [conv.id, text, fiveMinAgo]
      );
      if (dupOut.rows[0]) {
        return { sent: true, messageId: dupOut.rows[0].id };
      }
    }

    const now = new Date().toISOString();
    const outMsgId = input.retryMessageId?.trim() || crypto.randomUUID();

    // Route Instagram replies strictly through Meta's official Instagram Graph API (never Zernio!)
    if (conv.platform === 'instagram') {
      if (!this.metaInstagram) {
        throw new Error('Meta Instagram service is not configured. Reconnect with Meta in Social Accounts settings.');
      }
      const metaStatus = await this.metaInstagram.getStatus();
      if (metaStatus.setupRequired) {
        throw new Error(`Meta setup required before sending Instagram replies (missing: ${metaStatus.missingConfigKeys.join(', ')}).`);
      }
      const activeMeta = metaStatus.connectedAccounts.find((a) => a.status === 'connected');
      if (!activeMeta) {
        throw new Error('Reconnect with Meta in Social Accounts settings before sending Instagram replies.');
      }

      // Resolve effective lastInboundAt (fallback to latest inbound message row for legacy Zernio threads)
      let effectiveLastInboundAt = conv.lastInboundAt;
      if (!effectiveLastInboundAt) {
        const latestIn = await this.dbCtx.pool.query<{ created_at: string }>(
          `SELECT created_at FROM inbox_messages
           WHERE conversation_id=$1 AND direction='inbound'
           ORDER BY created_at DESC LIMIT 1`,
          [conv.id]
        );
        effectiveLastInboundAt = latestIn.rows[0]?.created_at ?? null;
      }

      // 1. Persist 'sending' state immediately before calling Meta API (reusing row on retry to prevent duplicates)
      if (input.retryMessageId) {
        await this.dbCtx.pool.query(
          `UPDATE inbox_messages
           SET delivery_status='sending', error_message=NULL, account_id=$2, sender_id=$2, sender_handle=$3
           WHERE id=$1 AND conversation_id=$4`,
          [outMsgId, activeMeta.instagramAccountId, activeMeta.username ?? activeMeta.instagramAccountId, conv.id]
        );
      } else {
        await this.dbCtx.pool.query(
          `INSERT INTO inbox_messages (
             id, conversation_id, external_message_id, platform, account_id, direction, message_type,
             sender_id, sender_handle, sender_name, body_text, is_ai_generated, delivery_status, error_message, sent_at, created_at
           ) VALUES ($1,$2,$3,'instagram',$4,'outbound',$5,$6,$7,'JaniduDev',$8,$9,'sending',NULL,NULL,$10)`,
          [
            outMsgId,
            conv.id,
            `pending_${outMsgId}`,
            activeMeta.instagramAccountId,
            conv.kind === 'comment_thread' ? 'comment_reply' : 'dm',
            activeMeta.instagramAccountId,
            activeMeta.username ?? activeMeta.instagramAccountId,
            text,
            Boolean(input.isAiGenerated),
            now,
          ]
        );
      }
      this.emitEvent({ type: 'conversation_updated', conversationId: conv.id, platform: 'instagram' });

      // 2. Transmit via official Meta Graph API — ONLY mark 'accepted' when Meta returns a valid message_id!
      try {
        let extId = '';
        if (conv.kind === 'comment_thread') {
          const targetCommentId = input.replyToCommentId || conv.postId;
          if (!targetCommentId) {
            throw new Error('Cannot reply to Instagram comment: missing target comment ID.');
          }
          const res = await this.metaInstagram.replyToComment({
            instagramAccountId: activeMeta.instagramAccountId,
            commentId: targetCommentId,
            message: text,
            idempotencyKey: `inbox_cmt:${outMsgId}`,
          });
          extId = res.replyId;
        } else {
          if (!conv.senderId) {
            throw new Error('Cannot send Instagram DM reply: missing recipient Instagram-Scoped ID (IGSID).');
          }
          const res = await this.metaInstagram.sendDirectMessageReply({
            instagramAccountId: activeMeta.instagramAccountId,
            recipientId: conv.senderId,
            conversationId: conv.externalConversationId,
            message: text,
            lastInboundAt: effectiveLastInboundAt,
            idempotencyKey: `inbox_dm:${outMsgId}`,
          });
          extId = res.messageId;
        }

        if (!extId || extId.startsWith('pending_') || extId.startsWith('out_')) {
          throw new Error('Meta API did not return a valid message ID; delivery cannot be confirmed.');
        }

        const acceptedAt = new Date().toISOString();
        await this.dbCtx.pool.query(
          `UPDATE inbox_messages
           SET external_message_id=$2, delivery_status='accepted', error_message=NULL, sent_at=$3
           WHERE id=$1`,
          [outMsgId, extId, acceptedAt]
        );

        const nextAnswerState: InboxAnswerState = input.isAiGenerated ? 'reply_sent' : 'answered_manually';
        const markReadNow = !input.preserveReadState;
        await this.dbCtx.pool.query(
          `UPDATE inbox_conversations SET
             account_id = $6,
             account_username = $7,
             unread_count = CASE WHEN $2 THEN 0 ELSE unread_count END,
             is_read = CASE WHEN $2 THEN TRUE ELSE is_read END,
             read_at = CASE WHEN $2 THEN $5 ELSE read_at END,
             ai_draft_text = NULL,
             processing_status = 'reply_sent',
             answer_state = $3,
             latest_message_text = $4,
             latest_message_at = $5,
             last_outbound_at = $5,
             updated_at = $5
           WHERE id = $1`,
          [
            conv.id,
            markReadNow,
            nextAnswerState,
            text,
            acceptedAt,
            activeMeta.instagramAccountId,
            activeMeta.username ?? activeMeta.instagramAccountId,
          ]
        );

        this.logger.info(
          'inbox',
          `Meta accepted Instagram ${conv.kind === 'comment_thread' ? 'comment reply' : 'direct message'} (@${activeMeta.username ?? activeMeta.instagramAccountId})`,
          { externalMessageId: extId }
        );
        this.emitEvent({ type: 'reply_sent', conversationId: conv.id, platform: 'instagram' });
        return { sent: true, messageId: outMsgId, externalMessageId: extId, deliveryStatus: 'accepted' };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        await this.dbCtx.pool.query(
          `UPDATE inbox_messages SET delivery_status='failed', error_message=$2 WHERE id=$1`,
          [outMsgId, errMsg]
        );
        await this.dbCtx.pool.query(
          `UPDATE inbox_conversations SET answer_state='reply_failed', processing_status='idle', updated_at=$2 WHERE id=$1`,
          [conv.id, new Date().toISOString()]
        );
        this.logger.warn('inbox', `Instagram reply failed via Meta Graph API: ${errMsg}`);
        this.emitEvent({ type: 'conversation_updated', conversationId: conv.id, platform: 'instagram' });
        return { sent: false, messageId: outMsgId, deliveryStatus: 'failed', error: errMsg };
      }
    }

    // TikTok continues using Zernio unchanged
    const connected = await this.resolveConnectedAccount(conv.platform);
    if (!connected) {
      throw new Error(`No verified Zernio ${conv.platform} account is connected.`);
    }
    if (conv.accountId && conv.accountId !== connected.accountId) {
      throw new Error(
        `Account routing safety check failed: conversation belongs to ${conv.accountId}, not active ${conv.platform} account ${connected.accountId}.`
      );
    }

    const apiKey = await this.zernio.getApiKey();
    if (!apiKey) {
      throw new Error('Zernio API key is not configured.');
    }

    try {
      let extId = `out_${outMsgId}`;
      if (conv.kind === 'comment_thread' && conv.postId) {
        const res = await this.zernio.getClient().replyToPostComment(apiKey, conv.postId, {
          accountId: connected.accountId,
          message: text,
          commentId: input.replyToCommentId,
        });
        if (res.id || res._id) extId = String(res.id ?? res._id);
      } else {
        const res = await this.zernio.getClient().sendConversationMessage(apiKey, conv.externalConversationId, {
          accountId: connected.accountId,
          message: text,
        });
        if (res.id || res._id) extId = String(res.id ?? res._id);
      }

      await this.dbCtx.pool.query(
        `INSERT INTO inbox_messages (
           id, conversation_id, external_message_id, platform, account_id, direction, message_type,
           sender_id, sender_handle, sender_name, body_text, is_ai_generated, delivery_status, sent_at, created_at
         ) VALUES ($1,$2,$3,$4,$5,'outbound',$6,$7,$8,'JaniduDev',$9,$10,'sent',$11,$11)`,
        [
          outMsgId,
          conv.id,
          extId,
          conv.platform,
          connected.accountId,
          conv.kind === 'comment_thread' ? 'comment_reply' : 'dm',
          connected.accountId,
          connected.username,
          text,
          Boolean(input.isAiGenerated),
          now,
        ]
      );

      const nextAnswerState: InboxAnswerState = input.isAiGenerated ? 'reply_sent' : 'answered_manually';
      const markReadNow = !input.preserveReadState;

      await this.dbCtx.pool.query(
        `UPDATE inbox_conversations SET
           unread_count = CASE WHEN $2 THEN 0 ELSE unread_count END,
           is_read = CASE WHEN $2 THEN TRUE ELSE is_read END,
           read_at = CASE WHEN $2 THEN $5 ELSE read_at END,
           ai_draft_text = NULL,
           processing_status = 'reply_sent',
           answer_state = $3,
           latest_message_text = $4,
           latest_message_at = $5,
           last_outbound_at = $5,
           updated_at = $5
         WHERE id = $1`,
        [conv.id, markReadNow, nextAnswerState, text, now]
      );

      this.logger.info(
        'inbox',
        `Sent ${conv.platform} ${conv.kind === 'comment_thread' ? 'comment reply' : 'direct message'} via @${connected.username}`
      );
      this.emitEvent({ type: 'reply_sent', conversationId: conv.id, platform: conv.platform });
      return { sent: true, messageId: outMsgId };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isRateLimited = err instanceof ZernioApiError && err.code === 'RATE_LIMITED';
      if (err instanceof ZernioApiError && err.code === 'AUTH_ERROR') {
        await this.updatePreferences(conv.platform, {
          pausedReason: `Auto-replies paused: ${msg}`,
        }).catch(() => undefined);
      }

      if (isRateLimited && input.queueOnRateLimit) {
        const rl = this.zernio.getClient().getRateLimitState();
        const retryAt = rl.cooldownUntil ?? new Date(Date.now() + 60_000).toISOString();
        const queueId = crypto.randomUUID();
        await this.dbCtx.pool.query(
          `INSERT INTO inbox_pending_replies (
             id, conversation_id, platform, reply_text, reply_to_comment_id, is_ai_generated, priority,
             attempts, status, last_error, next_retry_at, created_at, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,0,'pending',$8,$9,$10,$10)`,
          [
            queueId,
            conv.id,
            conv.platform,
            text,
            input.replyToCommentId ?? null,
            Boolean(input.isAiGenerated),
            1,
            msg,
            retryAt,
            now,
          ]
        );
        await this.dbCtx.pool.query(
          `UPDATE inbox_conversations SET processing_status='waiting_for_zernio', answer_state='reply_queued', updated_at=$2 WHERE id=$1`,
          [conv.id, now]
        );
        this.emitEvent({ type: 'conversation_updated', conversationId: conv.id, platform: conv.platform });
        return { sent: false, queued: true, messageId: outMsgId, error: msg };
      }

      await this.dbCtx.pool.query(
        `INSERT INTO inbox_messages (
           id, conversation_id, external_message_id, platform, account_id, direction, message_type,
           sender_id, sender_handle, sender_name, body_text, is_ai_generated, delivery_status, error_message, created_at
         ) VALUES ($1,$2,$3,$4,$5,'outbound',$6,$7,$8,'JaniduDev',$9,$10,'failed',$11,$12)`,
        [
          outMsgId,
          conv.id,
          `failed_${outMsgId}`,
          conv.platform,
          connected.accountId,
          conv.kind === 'comment_thread' ? 'comment_reply' : 'dm',
          connected.accountId,
          connected.username,
          text,
          Boolean(input.isAiGenerated),
          msg,
          now,
        ]
      );
      await this.dbCtx.pool.query(
        `UPDATE inbox_conversations SET answer_state='reply_failed', processing_status='idle', updated_at=$2 WHERE id=$1`,
        [conv.id, now]
      );
      this.emitEvent({ type: 'conversation_updated', conversationId: conv.id, platform: conv.platform });
      return { sent: false, messageId: outMsgId, error: msg };
    }
  }

  /**
   * Flushes queued replies when Zernio is out of cooldown.
   */
  async flushPendingReplies(): Promise<number> {
    const rl = this.zernio.getClient().getRateLimitState();
    if (rl.cooldownSecondsRemaining > 0) return 0;

    const now = new Date().toISOString();
    const pending = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM inbox_pending_replies
       WHERE status='pending' AND (next_retry_at IS NULL OR next_retry_at <= $1)
       ORDER BY priority ASC, created_at ASC
       LIMIT 5`,
      [now]
    );
    let flushed = 0;
    for (const row of pending.rows) {
      if (this.zernio.getClient().getRateLimitState().cooldownSecondsRemaining > 0) break;
      const id = String(row.id);
      const convId = String(row.conversation_id);
      const replyText = String(row.reply_text);
      const replyToCommentId = row.reply_to_comment_id ? String(row.reply_to_comment_id) : undefined;
      const attempts = Number(row.attempts ?? 0) + 1;
      const maxAttempts = 5;

      // Recheck conversation state before sending queued reply (avoid duplicate or unwanted replies)
      const convCheck = await this.getConversationById(convId);
      if (
        !convCheck ||
        convCheck.manualTakeover ||
        convCheck.autoReplyPaused ||
        convCheck.doNotContact ||
        convCheck.archivedAt ||
        convCheck.status === 'completed'
      ) {
        await this.dbCtx.pool.query(
          `UPDATE inbox_pending_replies SET status='cancelled', updated_at=$2 WHERE id=$1`,
          [id, new Date().toISOString()]
        );
        continue;
      }
      const alreadyAnswered = await this.dbCtx.pool.query<{ id: string }>(
        `SELECT id FROM inbox_messages
         WHERE conversation_id=$1 AND direction='outbound' AND delivery_status='sent' AND created_at > $2
         LIMIT 1`,
        [convId, String(row.created_at)]
      );
      if (alreadyAnswered.rows[0]) {
        await this.dbCtx.pool.query(
          `UPDATE inbox_pending_replies SET status='cancelled', updated_at=$2 WHERE id=$1`,
          [id, new Date().toISOString()]
        );
        continue;
      }

      try {
        const res = await this.sendReply({
          conversationId: convId,
          replyText,
          replyToCommentId,
          isAiGenerated: true,
          queueOnRateLimit: false,
          preserveReadState: true,
        });
        if (res.sent) {
          await this.dbCtx.pool.query(
            `UPDATE inbox_pending_replies SET status='sent', attempts=$2, updated_at=$3 WHERE id=$1`,
            [id, attempts, new Date().toISOString()]
          );
          flushed += 1;
        } else {
          const nextStatus = attempts >= maxAttempts ? 'failed' : 'pending';
          const rlAfter = this.zernio.getClient().getRateLimitState();
          const retryAt = rlAfter.cooldownUntil ?? new Date(Date.now() + 60_000).toISOString();
          await this.dbCtx.pool.query(
            `UPDATE inbox_pending_replies SET status=$2, attempts=$3, last_error=$4, next_retry_at=$5, updated_at=$6 WHERE id=$1`,
            [id, nextStatus, attempts, res.error ?? 'Send failed', retryAt, new Date().toISOString()]
          );
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const nextStatus = attempts >= maxAttempts ? 'failed' : 'pending';
        await this.dbCtx.pool.query(
          `UPDATE inbox_pending_replies SET status=$2, attempts=$3, last_error=$4, next_retry_at=$5, updated_at=$6 WHERE id=$1`,
          [id, nextStatus, attempts, errMsg, new Date(Date.now() + 60_000).toISOString(), new Date().toISOString()]
        );
      }
    }
    return flushed;
  }

  /**
   * Handles incoming Zernio webhooks: validates HMAC-SHA256 signature (if secret configured),
   * persists the event idempotently before ack, and dispatches async processing.
   */
  async handleWebhookEvent(input: {
    eventId: string;
    eventType: string;
    rawBody: string;
    signature?: string;
    secret?: string;
    payload: Record<string, unknown>;
  }): Promise<{ accepted: boolean; duplicate?: boolean; reason?: string }> {
    await this.initialize();
    if (input.secret) {
      const ok = verifyZernioWebhookSignature(input.rawBody, input.signature, input.secret);
      if (!ok) {
        return { accepted: false, reason: 'Invalid Zernio webhook signature.' };
      }
    }

    const eventId = input.eventId.trim() || crypto.randomUUID();
    const now = new Date().toISOString();
    const data = (input.payload.data ?? input.payload) as Record<string, unknown>;
    const platformRaw = String(data.platform ?? input.payload.platform ?? '').toLowerCase();
    const platform = platformRaw === 'tiktok' ? 'tiktok' : platformRaw === 'instagram' ? 'instagram' : null;

    const ins = await this.dbCtx.pool.query(
      `INSERT INTO inbox_webhook_events (id, external_event_id, platform, event_type, payload_json, processed_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (external_event_id) DO NOTHING`,
      [crypto.randomUUID(), eventId, platform ?? 'instagram', input.eventType, JSON.stringify(input.payload), now]
    );
    if ((ins.rowCount ?? 0) === 0) {
      return { accepted: true, duplicate: true };
    }

    void this.processWebhookPayload(eventId, input.eventType, platform, data).catch((err) => {
      this.logger.warn(
        'inbox',
        `Webhook async processing failed (${eventId}): ${err instanceof Error ? err.message : String(err)}`
      );
    });

    return { accepted: true, duplicate: false };
  }

  private async processWebhookPayload(
    eventId: string,
    eventType: string,
    platform: 'instagram' | 'tiktok' | null,
    data: Record<string, unknown>
  ): Promise<void> {
    const typeLower = eventType.toLowerCase();
    if (typeLower === 'message.received' || typeLower === 'comment.received') {
      const resolvedPlatform: 'instagram' | 'tiktok' = platform ?? 'instagram';
      const acc = await this.resolveConnectedAccount(resolvedPlatform);
      if (acc) {
        const isComment = typeLower === 'comment.received';
        const bodyText = String(data.text ?? data.message ?? data.body ?? '').trim();
        let identity = extractParticipantIdentity(
          data,
          {
            username: acc.username,
            displayName: acc.displayName,
            accountId: acc.accountId,
            platformUserId: acc.platformUserId,
            instagramScopedId: acc.instagramScopedId,
            tiktokCommentAuthorId: acc.tiktokCommentAuthorId,
          },
          resolvedPlatform
        );
        const extMsgId = String(data.messageId ?? data.commentId ?? data.id ?? data._id ?? eventId);
        const postId = data.postId ? String(data.postId) : undefined;
        const parentCommentId = data.parentCommentId ? String(data.parentCommentId) : undefined;
        const stableSenderKey = identity.participantId ?? identity.username ?? extMsgId;
        const extConvId = String(
          data.conversationId ?? (isComment && postId ? `comment:${postId}:${stableSenderKey}` : `dm:${stableSenderKey}`)
        );

        // If webhook didn't include username/avatar on a DM, perform one targeted conversation detail lookup
        if (!isComment && !identity.username && data.conversationId) {
          const apiKey = await this.zernio.getApiKey();
          if (apiKey) {
            const detail = await this.zernio
              .getClient()
              .getConversationDetail(apiKey, extConvId, acc.accountId)
              .catch(() => null);
            if (detail) {
              const enriched = extractParticipantIdentity(
                detail,
                {
                  username: acc.username,
                  displayName: acc.displayName,
                  accountId: acc.accountId,
                  platformUserId: acc.platformUserId,
                  instagramScopedId: acc.instagramScopedId,
                  tiktokCommentAuthorId: acc.tiktokCommentAuthorId,
                },
                resolvedPlatform
              );
              identity = {
                participantId: enriched.participantId ?? identity.participantId,
                username: enriched.username ?? identity.username,
                displayName: enriched.displayName ?? identity.displayName,
                avatarUrl: enriched.avatarUrl ?? identity.avatarUrl,
                profileUrl: enriched.profileUrl ?? identity.profileUrl,
                conversationUrl: enriched.conversationUrl ?? identity.conversationUrl,
                isDeletedAccount: enriched.isDeletedAccount || identity.isDeletedAccount,
              };
            }
          }
        }

        const cachedAvatar = identity.avatarUrl
          ? await fetchSafeAvatarDataUrl(identity.avatarUrl).catch(() => null)
          : null;

        if (
          bodyText &&
          !isOwnAccountIdentity([identity.participantId, identity.username, identity.displayName], acc)
        ) {
          await this.ingestInboundMessage({
            externalConversationId: extConvId,
            externalMessageId: extMsgId,
            platform: resolvedPlatform,
            accountId: acc.accountId,
            accountUsername: acc.username,
            kind: isComment ? 'comment_thread' : 'dm',
            postId,
            postCaption: typeof data.postCaption === 'string' ? data.postCaption : null,
            postUrl: typeof data.postUrl === 'string' ? data.postUrl : null,
            senderId: identity.participantId,
            senderUsername: identity.username,
            senderHandle: identity.username ?? '',
            senderName: identity.displayName,
            senderAvatarUrl: cachedAvatar,
            senderProfileUrl: identity.profileUrl,
            conversationUrl: identity.conversationUrl,
            parentCommentId,
            replyToCommentId: parentCommentId ?? extMsgId,
            bodyText,
            createdAt:
              typeof data.receivedAt === 'string'
                ? data.receivedAt
                : typeof data.createdAt === 'string'
                  ? data.createdAt
                  : undefined,
            allowAutoReply: true,
          });
        }
      }
    } else if (typeLower === 'account.disconnected' && platform) {
      await this.updatePreferences(platform, {
        pausedReason: 'Account disconnected event received from Zernio webhook.',
      }).catch(() => undefined);
    }

    await this.dbCtx.pool.query(
      `UPDATE inbox_webhook_events SET processed_at=$2 WHERE external_event_id=$1`,
      [eventId, new Date().toISOString()]
    );
  }

  /**
   * Syncs live incoming conversations and comments from Zernio for both connected accounts
   * independently, preserving & repairing verified identities (username, displayName, avatar,
   * participantId, profileUrl, conversationUrl), importing both inbound & outbound messages,
   * coalescing rapid inbound bursts, and respecting rate limits & deletion checkpoints.
   */
  async syncFromZernio(options: { background?: boolean } = {}): Promise<ZernioSyncResultDTO> {
    const current = this.syncInFlight;
    if (current) {
      if (!options.background && current.background) {
        await current.promise.catch(() => undefined);
        return this.syncFromZernio(options);
      }
      return current.promise;
    }
    const run = { promise: this.runSyncInternal(options), background: options.background === true };
    this.syncInFlight = run;
    try {
      return await run.promise;
    } finally {
      if (this.syncInFlight === run) {
        this.syncInFlight = null;
      }
    }
  }

  private async runSyncInternal(options: { background?: boolean } = {}): Promise<ZernioSyncResultDTO> {
    await this.initialize();
    this.isPolling = true;
    const syncedAt = new Date().toISOString();
    const apiKey = await this.zernio.getApiKey();

    const result: ZernioSyncResultDTO = {
      syncedAt,
      instagram: {
        accountUsername: null,
        conversationsChecked: 0,
        commentsChecked: 0,
        newMessagesImported: 0,
        autoRepliesSent: 0,
        error: null,
        dmMeta: null,
        commentMeta: null,
      },
      tiktok: {
        accountUsername: null,
        conversationsChecked: 0,
        commentsChecked: 0,
        newMessagesImported: 0,
        autoRepliesSent: 0,
        error: null,
        dmMeta: null,
        commentMeta: null,
      },
    };

    try {
      // 1. Instagram sync via official Meta Graph API (never blocks TikTok if Meta setup is missing or paused!)
      if (this.metaInstagram && (!options.background || Date.now() >= this.nextMetaBackgroundSyncAt)) {
        const metaStatus = await this.metaInstagram.getStatus().catch(() => null);
        if (!metaStatus || metaStatus.setupRequired) {
          result.instagram.error = 'Meta setup required. Configure Meta Unified Login in Social Accounts settings.';
        } else {
          const activeMeta = metaStatus.connectedAccounts.find((a) => a.status === 'connected');
          if (!activeMeta) {
            result.instagram.error = metaStatus.legacyZernioCutoverRequired
              ? 'Reconnect with Meta to enable Instagram messaging and comments.'
              : 'No active Meta Instagram account connected.';
          } else {
            result.instagram.accountUsername = activeMeta.username;
            this.nextMetaBackgroundSyncAt = Date.now() + META_INBOX_BACKGROUND_INTERVAL_MS;
            try {
              const snap = await this.metaInstagram.fetchInboxSnapshot({
                instagramAccountId: activeMeta.instagramAccountId,
                background: options.background,
              });
              result.instagram.conversationsChecked = snap.conversations.length;
              result.instagram.commentsChecked = snap.mediaComments.reduce((acc, m) => acc + m.comments.length, 0);
              for (const c of snap.conversations) {
                const otherParticipant = c.participants.find((p) => p.id !== activeMeta.instagramAccountId) ?? c.participants[0];
                for (const m of c.messages) {
                  if (!m.text) continue;
                  if (m.senderId === activeMeta.instagramAccountId) {
                    // Recover messages sent directly from the Instagram mobile app
                    await this.ingestExternalOutboundMessage({
                      externalConversationId: `meta_dm_${activeMeta.instagramAccountId}_${otherParticipant?.id ?? c.id}`,
                      externalMessageId: m.id,
                      platform: 'instagram',
                      accountId: activeMeta.instagramAccountId,
                      accountUsername: activeMeta.username ?? activeMeta.instagramAccountId,
                      kind: 'dm',
                      participantId: otherParticipant?.id ?? null,
                      participantUsername: otherParticipant?.username ?? null,
                      participantName: otherParticipant?.name ?? null,
                      bodyText: m.text,
                      createdAt: m.createdTime ?? syncedAt,
                    });
                    continue;
                  }
                  const ingested = await this.ingestMetaWebhookEvent(
                    {
                      eventId: m.id,
                      workspaceId: activeMeta.workspaceId,
                      instagramAccountId: activeMeta.instagramAccountId,
                      accountUsername: activeMeta.username,
                      eventType: 'messages',
                      conversationId: `meta_dm_${activeMeta.instagramAccountId}_${m.senderId ?? otherParticipant?.id ?? c.id}`,
                      senderId: m.senderId ?? otherParticipant?.id ?? c.id,
                      senderUsername: m.senderUsername ?? otherParticipant?.username ?? null,
                      mediaId: null,
                      commentId: null,
                      parentCommentId: null,
                      text: m.text,
                      timestampIso: m.createdTime ?? syncedAt,
                    },
                    { isHistoricalSync: true, remoteUnreadCount: c.unreadCount }
                  );
                  if (ingested.imported) {
                    result.instagram.newMessagesImported += 1;
                  }
                }
              }
              for (const mc of snap.mediaComments) {
                for (const cm of mc.comments) {
                  if (!cm.text || cm.senderId === activeMeta.instagramAccountId) continue;
                  const ingested = await this.ingestMetaWebhookEvent(
                    {
                      eventId: cm.id,
                      workspaceId: activeMeta.workspaceId,
                      instagramAccountId: activeMeta.instagramAccountId,
                      accountUsername: activeMeta.username,
                      eventType: 'comments',
                      conversationId: `meta_cmt_${activeMeta.instagramAccountId}_${mc.mediaId}`,
                      senderId: cm.senderId ?? cm.id,
                      senderUsername: cm.username,
                      mediaId: mc.mediaId,
                      commentId: cm.id,
                      parentCommentId: null,
                      text: cm.text,
                      timestampIso: cm.timestamp ?? syncedAt,
                    },
                    { isHistoricalSync: true }
                  );
                  if (ingested.imported) {
                    result.instagram.newMessagesImported += 1;
                  }
                }
              }
            } catch (metaErr) {
              const errMsg = metaErr instanceof Error ? metaErr.message : String(metaErr);
              result.instagram.error = errMsg;
              this.logger.warn('inbox', `Meta Instagram inbox sync failed: ${errMsg}`);
            }
          }
        }
      } else if (!this.metaInstagram) {
        result.instagram.error = 'Meta Instagram integration not initialized.';
      }

      // 2. TikTok / Zernio polling is paused for the Instagram-focused milestone
      // (modular Zernio integration and historical TikTok rows remain preserved in PostgreSQL)
      if (!apiKey || process.env.SOCIO_ENABLE_LEGACY_ZERNIO_POLL !== 'true') {
        return result;
      }

      const rl = this.zernio.getClient().getRateLimitState();
      if (rl.cooldownSecondsRemaining > 0) {
        const msg = `Zernio cooldown active (${rl.cooldownSecondsRemaining}s remaining). Sync deferred.`;
        result.tiktok.error = msg;
        return result;
      }

      for (const platform of ['tiktok'] as const) {
        const stats = result[platform];
        const acc = await this.resolveConnectedAccount(platform);
        if (!acc) {
          stats.error = `No verified ${platform} account connected in Zernio.`;
          continue;
        }
        stats.accountUsername = acc.username;

        const ownIds = {
          username: acc.username,
          displayName: acc.displayName,
          accountId: acc.accountId,
          platformUserId: acc.platformUserId,
          instagramScopedId: acc.instagramScopedId,
          tiktokCommentAuthorId: acc.tiktokCommentAuthorId,
        };

        // 1. Sync Direct Messages
        // On background polling, skip TikTok DM polling if we already know it's a Personal Account (saves Zernio quota!)
        // Always still query on manual Sync Zernio so switching to Business Account is picked up immediately.
        const skipBgTikTokDm =
          options.background && platform === 'tiktok' && (acc.accountType === 'personal' || acc.isBusinessAccount === false);

        if (!skipBgTikTokDm) {
          try {
            const convItems = await this.zernio.getClient().listInboxConversations(apiKey, {
              accountId: acc.accountId,
              platform,
              limit: 25,
            });
            const dmMeta = this.zernio.getClient().getLastInboxMeta('conversations', platform);
            stats.conversationsChecked = convItems.length;
            stats.dmMeta = dmMeta;
            this.lastDmMetaByPlatform[platform] = dmMeta;

            if (dmMeta && (dmMeta.accountsFailed > 0 || dmMeta.failedAccounts.length > 0)) {
              const failMsg = dmMeta.failedAccounts
                .map((f) => `${f.code ?? 'ERROR'}: ${f.error ?? 'account query failed'}`)
                .join('; ');
              stats.error = failMsg || 'Zernio reported a DM sync failure for this account.';
            } else if (dmMeta && dmMeta.accountsSkipped.length > 0) {
              const skipMsg = dmMeta.accountsSkipped
                .map((s) => `${s.code ?? 'SKIPPED'}: ${s.reason ?? 'account skipped'}`)
                .join('; ');
              stats.error = skipMsg || 'Zernio skipped this account during DM sync.';
            }

            for (const c of convItems) {
              const extConvId = String(c._id ?? c.id ?? c.conversationId ?? '').trim();
              if (!extConvId) continue;

              const convIdentity = extractParticipantIdentity(c, ownIds, platform);
              const extUpdatedAt = String(c.updatedAt ?? c.updatedTime ?? c.lastMessageAt ?? '').trim();
              const extPreview = String(c.lastMessage ?? c.latestMessage ?? '').trim();

              // Check deletion checkpoint before hitting per-conversation messages endpoint
              if (extUpdatedAt) {
                const tombCheck = await this.isBlockedByDeletionCheckpoint(platform, extConvId, extUpdatedAt);
                if (tombCheck.blocked) {
                  continue;
                }
              }

              const cached = await this.dbCtx.pool.query<{
                id: string;
                external_updated_at: string | null;
                latest_message_text: string | null;
                sender_id: string | null;
                sender_username: string | null;
                sender_handle: string | null;
                sender_avatar_url: string | null;
                conversation_url: string | null;
              }>(
                `SELECT id, external_updated_at, latest_message_text, sender_id, sender_username, sender_handle, sender_avatar_url, conversation_url
                 FROM inbox_conversations WHERE platform=$1 AND external_conversation_id=$2 LIMIT 1`,
                [platform, extConvId]
              );
              const existingRow = cached.rows[0];

              // Always repair/enrich identity fields (username, displayName, participantId, avatar, profileUrl, conversationUrl)
              // on existing conversations even if no new messages arrived!
              let cachedAvatarDataUrl: string | null = existingRow?.sender_avatar_url ?? null;
              if (!cachedAvatarDataUrl && convIdentity.avatarUrl) {
                cachedAvatarDataUrl = await fetchSafeAvatarDataUrl(convIdentity.avatarUrl).catch(() => null);
              }

              if (existingRow) {
                const needsIdentityRepair =
                  (!existingRow.sender_id && Boolean(convIdentity.participantId)) ||
                  (Boolean(convIdentity.username) && existingRow.sender_username !== convIdentity.username) ||
                  (Boolean(convIdentity.username) && existingRow.sender_handle !== convIdentity.username) ||
                  (!existingRow.sender_avatar_url && Boolean(cachedAvatarDataUrl)) ||
                  (!existingRow.conversation_url && Boolean(convIdentity.conversationUrl));

                if (needsIdentityRepair) {
                  await this.dbCtx.pool.query(
                    `UPDATE inbox_conversations SET
                       sender_id = COALESCE($2, sender_id),
                       sender_username = COALESCE($3, sender_username),
                       sender_handle = CASE WHEN $3 IS NOT NULL THEN $3 ELSE sender_handle END,
                       sender_name = COALESCE($4, sender_name),
                       sender_avatar_url = COALESCE($5, sender_avatar_url),
                       sender_profile_url = COALESCE($6, sender_profile_url),
                       conversation_url = COALESCE($7, conversation_url),
                       updated_at = $8
                     WHERE id = $1`,
                    [
                      existingRow.id,
                      convIdentity.participantId,
                      convIdentity.username,
                      convIdentity.displayName,
                      cachedAvatarDataUrl,
                      convIdentity.profileUrl,
                      convIdentity.conversationUrl,
                      new Date().toISOString(),
                    ]
                  );
                  if (convIdentity.username) {
                    await this.dbCtx.pool.query(
                      `UPDATE inbox_messages SET
                         sender_handle = $2,
                         sender_id = COALESCE($3, sender_id)
                       WHERE conversation_id = $1 AND direction = 'inbound'`,
                      [existingRow.id, convIdentity.username, convIdentity.participantId]
                    );
                  }
                  this.emitEvent({ type: 'conversation_updated', conversationId: existingRow.id, platform });
                }

                // Skip fetching messages if unchanged AND identity didn't just get repaired
                if (
                  !needsIdentityRepair &&
                  (!extUpdatedAt || existingRow.external_updated_at === extUpdatedAt) &&
                  (!extPreview || existingRow.latest_message_text === extPreview)
                ) {
                  continue;
                }
              }

              // Skip ancient untouched outbound-only cold outreach threads from months ago unless they already exist locally
              const updatedTimeIso = String(c.updatedTime ?? c.lastMessageAt ?? c.updatedAt ?? '').trim();
              const updatedTimeMs = Date.parse(updatedTimeIso);
              if (!existingRow && Number.isFinite(updatedTimeMs) && Date.now() - updatedTimeMs > 30 * 24 * 60 * 60_000) {
                continue;
              }

              let msgs: Array<Record<string, unknown>> = [];
              try {
                msgs = await this.zernio.getClient().getConversationMessages(apiKey, extConvId, acc.accountId);
              } catch (msgErr) {
                if (msgErr instanceof ZernioApiError && msgErr.code === 'RATE_LIMITED') throw msgErr;
                const m = msgErr instanceof Error ? msgErr.message : String(msgErr);
                stats.error = stats.error ? `${stats.error} | DM messages: ${m}` : `DM messages: ${m}`;
                continue;
              }

              // Sort messages chronologically ascending so conversation history & latest_message_at are always exact
              msgs.sort((a, b) => {
                const ta = Date.parse(String(a.createdAt ?? a.sentAt ?? '')) || 0;
                const tb = Date.parse(String(b.createdAt ?? b.sentAt ?? '')) || 0;
                return ta - tb;
              });

              let importedAnyInboundForConv = false;
              let touchedConvId = existingRow?.id ?? '';

              for (const m of msgs) {
                const extMsgId = String(m._id ?? m.id ?? m.messageId ?? '').trim();
                const bodyText = String(m.text ?? m.message ?? m.body ?? '').trim();
                if (!extMsgId || !bodyText) continue;

                const dirRaw = String(m.direction ?? m.type ?? '').toLowerCase();
                const msgIdentity = extractParticipantIdentity(m, ownIds, platform);
                const rawSenderName = typeof m.senderName === 'string' ? m.senderName : '';
                const rawSenderId = typeof m.senderId === 'string' ? m.senderId : '';

                const isFromMe = Boolean(
                  m.isFromMe ||
                    m.fromSelf ||
                    m.isFromPage ||
                    m.isOwn ||
                    dirRaw === 'outbound' ||
                    dirRaw === 'outgoing' ||
                    dirRaw === 'sent' ||
                    isOwnAccountIdentity([rawSenderId, rawSenderName, msgIdentity.username, msgIdentity.participantId], acc)
                );

                const msgCreatedAt =
                  typeof m.createdAt === 'string'
                    ? m.createdAt
                    : typeof m.sentAt === 'string'
                      ? m.sentAt
                      : new Date().toISOString();

                if (isFromMe) {
                  const outRes = await this.ingestExternalOutboundMessage({
                    externalConversationId: extConvId,
                    externalMessageId: extMsgId,
                    platform,
                    accountId: acc.accountId,
                    accountUsername: acc.username,
                    kind: 'dm',
                    participantId: convIdentity.participantId,
                    participantUsername: convIdentity.username,
                    participantName: convIdentity.displayName,
                    participantAvatarUrl: cachedAvatarDataUrl,
                    participantProfileUrl: convIdentity.profileUrl,
                    conversationUrl: convIdentity.conversationUrl,
                    bodyText,
                    createdAt: msgCreatedAt,
                  });
                  if (outRes.conversationId) touchedConvId = outRes.conversationId;
                  continue;
                }

                // CRITICAL: Always prefer the verified conversation-level `participantUsername` (e.g. "dhakshitha.y")
                // over message-level fields, and NEVER fabricate a handle from displayName!
                const finalUsername = convIdentity.username ?? msgIdentity.username;
                const finalDisplayName = convIdentity.displayName ?? msgIdentity.displayName;
                const finalParticipantId = convIdentity.participantId ?? msgIdentity.participantId;

                const ing = await this.ingestInboundMessage({
                  externalConversationId: extConvId,
                  externalMessageId: extMsgId,
                  platform,
                  accountId: acc.accountId,
                  accountUsername: acc.username,
                  kind: 'dm',
                  senderId: finalParticipantId,
                  senderUsername: finalUsername,
                  senderHandle: finalUsername ?? '',
                  senderName: finalDisplayName,
                  senderAvatarUrl: cachedAvatarDataUrl,
                  senderProfileUrl: convIdentity.profileUrl ?? msgIdentity.profileUrl,
                  conversationUrl: convIdentity.conversationUrl,
                  bodyText,
                  createdAt: msgCreatedAt,
                  allowAutoReply: true,
                  deferReplyProcessing: true, // Coalesce rapid bursts before running AI once!
                });
                if (ing.conversationId) touchedConvId = ing.conversationId;
                if (ing.imported) {
                  stats.newMessagesImported += 1;
                  importedAnyInboundForConv = true;
                }
              }

              if (extUpdatedAt && touchedConvId) {
                await this.dbCtx.pool
                  .query(`UPDATE inbox_conversations SET external_updated_at=$2 WHERE id=$1`, [
                    touchedConvId,
                    extUpdatedAt,
                  ])
                  .catch(() => undefined);
              }

              if (importedAnyInboundForConv && touchedConvId) {
                const replyRes = await this.processLatestInboundForConversation(touchedConvId, {
                  allowAutoReply: true,
                  receivedAtMs: Date.now(),
                });
                if (replyRes.autoReplied) stats.autoRepliesSent += 1;
              }
            }
          } catch (err) {
            stats.error = err instanceof Error ? err.message : String(err);
          }
        }

        // 2. Sync Comments & Nested Replies on own published posts/videos
        try {
          const postItems = await this.zernio.getClient().listInboxCommentedPosts(apiKey, {
            accountId: acc.accountId,
            platform,
            limit: 20,
          });
          const commentMeta = this.zernio.getClient().getLastInboxMeta('comments', platform);
          stats.commentsChecked = postItems.length;
          stats.commentMeta = commentMeta;
          this.lastCommentMetaByPlatform[platform] = commentMeta;

          for (const p of postItems) {
            const postId = String(p.postId ?? p._id ?? p.id ?? p.videoId ?? '').trim();
            if (!postId) continue;
            const caption =
              typeof p.caption === 'string'
                ? p.caption
                : typeof p.content === 'string'
                  ? p.content
                  : typeof p.text === 'string'
                    ? p.text
                    : typeof p.title === 'string'
                      ? p.title
                      : null;
            const postUrl =
              typeof p.permalink === 'string'
                ? p.permalink
                : typeof p.shareUrl === 'string'
                  ? p.shareUrl
                  : typeof p.url === 'string'
                    ? p.url
                    : null;

            let comments: Array<Record<string, unknown>> = [];
            try {
              comments = await this.zernio.getClient().getPostComments(apiKey, postId, acc.accountId);
            } catch (cmErr) {
              if (cmErr instanceof ZernioApiError && cmErr.code === 'RATE_LIMITED') throw cmErr;
              const m = cmErr instanceof Error ? cmErr.message : String(cmErr);
              stats.error = stats.error ? `${stats.error} | Comments: ${m}` : `Comments: ${m}`;
              continue;
            }

            // Flatten top-level comments and nested inline replies while preserving parent relationships
            const flatComments: Array<{ item: Record<string, unknown>; parentId?: string }> = [];
            for (const cm of comments) {
              const topId = String(cm._id ?? cm.id ?? cm.commentId ?? '').trim();
              flatComments.push({ item: cm });
              if (Array.isArray(cm.replies)) {
                for (const rep of cm.replies) {
                  if (rep && typeof rep === 'object') {
                    flatComments.push({ item: rep as Record<string, unknown>, parentId: topId || undefined });
                  }
                }
              }
            }

            // Sort chronologically ascending
            flatComments.sort((a, b) => {
              const ta = Date.parse(String(a.item.createdAt ?? a.item.createdTime ?? '')) || 0;
              const tb = Date.parse(String(b.item.createdAt ?? b.item.createdTime ?? '')) || 0;
              return ta - tb;
            });

            const touchedCommentConvs = new Map<string, string>(); // convId -> latestReplyTargetCommentId

            for (const { item: cm, parentId } of flatComments) {
              const cmId = String(cm._id ?? cm.id ?? cm.commentId ?? '').trim();
              const text = String(cm.text ?? cm.message ?? cm.body ?? '').trim();
              if (!cmId || !text) continue;

              const authorIdentity = extractParticipantIdentity(cm, ownIds, platform);
              const rawAuthorId = String(cm.authorId ?? cm.userId ?? authorIdentity.participantId ?? '');
              const isFromMe = Boolean(
                cm.isFromPage ||
                  cm.isOwn ||
                  cm.isOwner ||
                  cm.isFromMe ||
                  isOwnAccountIdentity(
                    [rawAuthorId, authorIdentity.username, authorIdentity.displayName, String(cm.username ?? '')],
                    acc
                  )
              );

              const createdAt =
                typeof cm.createdAt === 'string'
                  ? cm.createdAt
                  : typeof cm.createdTime === 'string'
                    ? cm.createdTime
                    : new Date().toISOString();

              const stableAuthorKey = authorIdentity.participantId ?? authorIdentity.username ?? cmId;
              const extConvId = parentId
                ? `comment:${postId}:${parentId}`
                : `comment:${postId}:${stableAuthorKey}`;

              if (isFromMe) {
                await this.ingestExternalOutboundMessage({
                  externalConversationId: extConvId,
                  externalMessageId: cmId,
                  platform,
                  accountId: acc.accountId,
                  accountUsername: acc.username,
                  kind: 'comment_thread',
                  postId,
                  postCaption: caption,
                  postUrl,
                  parentCommentId: parentId ?? null,
                  bodyText: text,
                  createdAt,
                });
                continue;
              }

              const cachedAvatar = authorIdentity.avatarUrl
                ? await fetchSafeAvatarDataUrl(authorIdentity.avatarUrl).catch(() => null)
                : null;

              const ing = await this.ingestInboundMessage({
                externalConversationId: extConvId,
                externalMessageId: cmId,
                platform,
                accountId: acc.accountId,
                accountUsername: acc.username,
                kind: 'comment_thread',
                postId,
                postCaption: caption,
                postUrl,
                senderId: authorIdentity.participantId,
                senderUsername: authorIdentity.username,
                senderHandle: authorIdentity.username ?? '',
                senderName: authorIdentity.displayName,
                senderAvatarUrl: cachedAvatar,
                senderProfileUrl: authorIdentity.profileUrl,
                conversationUrl: postUrl,
                parentCommentId: parentId ?? null,
                replyToCommentId: parentId ?? cmId,
                bodyText: text,
                createdAt,
                allowAutoReply: true,
                deferReplyProcessing: true,
              });
              if (ing.imported && ing.conversationId) {
                stats.newMessagesImported += 1;
                touchedCommentConvs.set(ing.conversationId, parentId ?? cmId);
              }
            }

            for (const [convId, replyTargetId] of touchedCommentConvs) {
              const replyRes = await this.processLatestInboundForConversation(convId, {
                allowAutoReply: true,
                replyToCommentId: replyTargetId,
                receivedAtMs: Date.now(),
              });
              if (replyRes.autoReplied) stats.autoRepliesSent += 1;
            }
          }
        } catch (err) {
          const cmErr = err instanceof Error ? err.message : String(err);
          stats.error = stats.error ? `${stats.error} | Comments: ${cmErr}` : cmErr;
        }

        this.lastSyncErrorByPlatform[platform] = stats.error;
        this.lastSyncedAtByPlatform[platform] = syncedAt;

        await this.dbCtx.pool.query(
          `UPDATE communication_preferences SET last_polled_at=$2, updated_at=$2 WHERE platform=$1`,
          [platform, syncedAt]
        );
      }

      this.emitEvent({ type: 'sync_completed' });
      return result;
    } finally {
      this.isPolling = false;
    }
  }

  /**
   * Targeted identity refresh for a single conversation via Zernio's conversation detail endpoint.
   */
  async refreshConversationIdentity(conversationId: string): Promise<InboxConversationDTO> {
    const conv = await this.getConversationById(conversationId);
    if (!conv) throw new Error('Conversation not found.');
    if (conv.kind !== 'dm') return conv;

    const apiKey = await this.zernio.getApiKey();
    const acc = await this.resolveConnectedAccount(conv.platform);
    if (!apiKey || !acc) return conv;

    const detail = await this.zernio
      .getClient()
      .getConversationDetail(apiKey, conv.externalConversationId, acc.accountId)
      .catch(() => null);
    if (!detail) return conv;

    const id = extractParticipantIdentity(
      detail,
      {
        username: acc.username,
        displayName: acc.displayName,
        accountId: acc.accountId,
        platformUserId: acc.platformUserId,
        instagramScopedId: acc.instagramScopedId,
        tiktokCommentAuthorId: acc.tiktokCommentAuthorId,
      },
      conv.platform
    );

    const cachedAvatar = id.avatarUrl
      ? await fetchSafeAvatarDataUrl(id.avatarUrl).catch(() => conv.senderAvatarUrl)
      : conv.senderAvatarUrl;

    await this.dbCtx.pool.query(
      `UPDATE inbox_conversations SET
         sender_id = COALESCE($2, sender_id),
         sender_username = COALESCE($3, sender_username),
         sender_handle = COALESCE($3, sender_handle),
         sender_name = COALESCE($4, sender_name),
         sender_avatar_url = COALESCE($5, sender_avatar_url),
         sender_profile_url = COALESCE($6, sender_profile_url),
         conversation_url = COALESCE($7, conversation_url),
         updated_at = $8
       WHERE id = $1`,
      [
        conv.id,
        id.participantId,
        id.username,
        id.displayName,
        cachedAvatar,
        id.profileUrl,
        id.conversationUrl,
        new Date().toISOString(),
      ]
    );
    if (id.username) {
      await this.dbCtx.pool.query(
        `UPDATE inbox_messages SET sender_handle=$2, sender_id=COALESCE($3, sender_id) WHERE conversation_id=$1 AND direction='inbound'`,
        [conv.id, id.username, id.participantId]
      );
    }
    this.emitEvent({ type: 'conversation_updated', conversationId: conv.id, platform: conv.platform });
    return (await this.getConversationById(conv.id))!;
  }

  async listConversations(filter?: {
    tab?: string;
    search?: string;
  }): Promise<InboxConversationDTO[]> {
    await this.initialize();
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM inbox_conversations ORDER BY latest_message_at DESC LIMIT 250`
    );
    const all = res.rows.map((r) => this.mapConversation(r));
    const q = (filter?.search || '').trim().toLowerCase();
    const tab = filter?.tab || 'all';

    return all.filter((c) => {
      // Archived conversations ONLY show under the 'archived' filter!
      if (tab === 'archived') {
        if (!c.archivedAt) return false;
      } else {
        if (c.archivedAt) return false;
      }

      if (tab === 'instagram' && (c.platform !== 'instagram' || c.kind !== 'dm')) return false;
      if (tab === 'tiktok' && (c.platform !== 'tiktok' || c.kind !== 'dm')) return false;
      if (tab === 'comments' && c.kind !== 'comment_thread') return false;
      if (tab === 'unread' && (c.isRead && c.unreadCount <= 0)) return false;
      if (tab === 'unanswered' && !['awaiting_ai', 'ai_processing', 'reply_queued', 'reply_failed', 'needs_attention'].includes(c.answerState)) return false;
      if (tab === 'potential_clients' && c.relationshipStatus !== 'potential_client') return false;
      if (tab === 'interested' && !['interested', 'demo_requested', 'client'].includes(c.relationshipStatus)) return false;
      if (tab === 'needs_attention' && c.status !== 'needs_attention' && c.answerState !== 'needs_attention' && c.answerState !== 'reply_failed') return false;
      if (tab === 'completed' && c.status !== 'completed') return false;
      if (q) {
        return (
          (c.senderUsername ?? '').toLowerCase().includes(q) ||
          c.senderHandle.toLowerCase().includes(q) ||
          (c.senderName ?? '').toLowerCase().includes(q) ||
          (c.latestMessageText ?? '').toLowerCase().includes(q) ||
          (c.postCaption ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }

  async getConversationById(id: string): Promise<InboxConversationDTO | null> {
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM inbox_conversations WHERE id=$1 LIMIT 1`,
      [id]
    );
    return res.rows[0] ? this.mapConversation(res.rows[0]) : null;
  }

  async getConversationMessages(conversationId: string): Promise<InboxMessageDTO[]> {
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM inbox_messages WHERE conversation_id=$1 ORDER BY created_at ASC LIMIT 250`,
      [conversationId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      conversationId: String(r.conversation_id),
      externalMessageId: String(r.external_message_id),
      platform: (r.platform === 'tiktok' ? 'tiktok' : 'instagram') as 'instagram' | 'tiktok',
      accountId: String(r.account_id),
      direction: (r.direction === 'outbound' ? 'outbound' : 'inbound') as 'inbound' | 'outbound',
      messageType: (r.message_type as InboxMessageDTO['messageType']) || 'dm',
      senderId: (r.sender_id as string) ?? null,
      senderHandle: isValidPlatformUsername(r.sender_handle as string) ? String(r.sender_handle) : '',
      senderName: (r.sender_name as string) ?? null,
      senderAvatarUrl: (r.sender_avatar_url as string) ?? null,
      parentCommentId: (r.parent_comment_id as string) ?? null,
      bodyText: String(r.body_text),
      commentCategory: (r.comment_category as CommentCategory) ?? null,
      isAiGenerated: Boolean(r.is_ai_generated),
      deliveryStatus: (r.delivery_status as InboxMessageDTO['deliveryStatus']) || 'received',
      errorMessage: (r.error_message as string) ?? null,
      sentAt: (r.sent_at as string) ?? null,
      createdAt: String(r.created_at),
    }));
  }

  async updateConversation(
    id: string,
    patch: {
      status?: InboxConversationDTO['status'];
      relationshipStatus?: RelationshipStatus;
      manualTakeover?: boolean;
      autoReplyPaused?: boolean;
      doNotContact?: boolean;
      unreadCount?: number;
      isRead?: boolean;
      archived?: boolean;
      aiDraftText?: string | null;
    }
  ): Promise<InboxConversationDTO> {
    const cur = await this.getConversationById(id);
    if (!cur) throw new Error('Conversation not found.');
    const now = new Date().toISOString();

    if (patch.manualTakeover === true || patch.autoReplyPaused === true) {
      this.bumpRevision(id);
      await this.dbCtx.pool.query(
        `UPDATE inbox_pending_replies SET status='cancelled', updated_at=$2 WHERE conversation_id=$1 AND status='pending'`,
        [id, now]
      );
    }

    const nextIsRead =
      patch.isRead !== undefined
        ? patch.isRead
        : patch.unreadCount !== undefined
          ? patch.unreadCount === 0
          : cur.isRead;
    const nextUnreadCount =
      patch.unreadCount !== undefined
        ? Math.max(0, patch.unreadCount)
        : patch.isRead === true
          ? 0
          : patch.isRead === false
            ? Math.max(1, cur.unreadCount)
            : cur.unreadCount;
    const nextReadAt = nextIsRead ? (cur.readAt ?? now) : null;
    const nextArchivedAt =
      patch.archived === true ? (cur.archivedAt ?? now) : patch.archived === false ? null : cur.archivedAt;

    await this.dbCtx.pool.query(
      `UPDATE inbox_conversations SET
         status=$2, relationship_status=$3, manual_takeover=$4, auto_reply_paused=$5, do_not_contact=$6,
         unread_count=$7, is_read=$8, read_at=$9, archived_at=$10, ai_draft_text=$11, updated_at=$12
       WHERE id=$1`,
      [
        id,
        patch.status ?? cur.status,
        patch.relationshipStatus ?? cur.relationshipStatus,
        patch.manualTakeover !== undefined ? patch.manualTakeover : cur.manualTakeover,
        patch.autoReplyPaused !== undefined ? patch.autoReplyPaused : cur.autoReplyPaused,
        patch.doNotContact !== undefined ? patch.doNotContact : cur.doNotContact,
        nextUnreadCount,
        nextIsRead,
        nextReadAt,
        nextArchivedAt,
        patch.aiDraftText !== undefined ? patch.aiDraftText : cur.aiDraftText,
        now,
      ]
    );
    this.emitEvent({ type: 'conversation_updated', conversationId: id, platform: cur.platform });
    return (await this.getConversationById(id))!;
  }

  /**
   * Locally deletes a conversation from SocialScout, cancels pending automatic replies,
   * and writes a minimal checkpoint so historical messages never reappear on sync
   * (while allowing genuinely new messages later unless `ignoreFutureMessages` is true).
   * Does NOT delete external Instagram/TikTok messages.
   */
  async deleteConversation(
    id: string,
    options: { ignoreFutureMessages?: boolean } = {}
  ): Promise<{ deleted: boolean; ignoreFutureMessages: boolean }> {
    const cur = await this.getConversationById(id);
    if (!cur) return { deleted: false, ignoreFutureMessages: false };

    const now = new Date().toISOString();
    this.bumpRevision(id);

    // Cancel any queued replies first
    await this.dbCtx.pool.query(
      `UPDATE inbox_pending_replies SET status='cancelled', updated_at=$2 WHERE conversation_id=$1 AND status='pending'`,
      [id, now]
    );

    // Record minimal deletion & duplicate-prevention checkpoint
    await this.dbCtx.pool.query(
      `INSERT INTO inbox_deleted_conversations (
         platform, external_conversation_id, sender_id, deleted_at, last_deleted_message_at, ignore_future_messages
       ) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (platform, external_conversation_id) DO UPDATE SET
         sender_id = COALESCE($3, inbox_deleted_conversations.sender_id),
         deleted_at = $4,
         last_deleted_message_at = $5,
         ignore_future_messages = $6`,
      [
        cur.platform,
        cur.externalConversationId,
        cur.senderId,
        now,
        cur.latestMessageAt,
        Boolean(options.ignoreFutureMessages),
      ]
    );

    // Remove local conversation (cascades to inbox_messages & inbox_pending_replies)
    await this.dbCtx.pool.query(`DELETE FROM inbox_conversations WHERE id=$1`, [id]);

    this.logger.info(
      'inbox',
      `Locally deleted ${cur.platform} conversation (${cur.externalConversationId}) from SocialScout${
        options.ignoreFutureMessages ? ' [ignoring future messages]' : ''
      }.`
    );
    this.emitEvent({ type: 'conversation_deleted', conversationId: id, platform: cur.platform });
    return { deleted: true, ignoreFutureMessages: Boolean(options.ignoreFutureMessages) };
  }

  async regenerateDraft(conversationId: string): Promise<InboxConversationDTO> {
    const conv = await this.getConversationById(conversationId);
    if (!conv) throw new Error('Conversation not found.');
    const history = await this.getConversationMessages(conversationId);
    const lastInbound = [...history].reverse().find((m) => m.direction === 'inbound');
    if (!lastInbound) return conv;

    const drafted = await this.draftReply({
      conversation: conv,
      history,
      incomingText: lastInbound.bodyText,
      category: lastInbound.commentCategory ?? 'general_question',
    });

    await this.dbCtx.pool.query(
      `UPDATE inbox_conversations SET
         ai_draft_text = $2,
         recommended_next_action = $3,
         answer_state = CASE WHEN $4 THEN 'needs_attention' ELSE answer_state END,
         updated_at = $5
       WHERE id = $1`,
      [
        conversationId,
        drafted.draftText || null,
        drafted.recommendedNextAction,
        Boolean(drafted.validationBlockedReason),
        new Date().toISOString(),
      ]
    );
    this.emitEvent({ type: 'conversation_updated', conversationId, platform: conv.platform });
    return (await this.getConversationById(conversationId))!;
  }

  async getAiAvailability(): Promise<{ ready: boolean; activeProvider: string | null; reason: string | null }> {
    try {
      const res = await this.dbCtx.pool.query<{
        name: string;
        provider_type: string;
        status: string;
        enabled: boolean;
        last_error: string | null;
      }>(`SELECT name, provider_type, status, enabled, last_error FROM ai_connections ORDER BY enabled DESC, updated_at DESC`);
      const ready = res.rows.find((r) => r.enabled && r.status === 'ready');
      if (ready) {
        return { ready: true, activeProvider: ready.name || ready.provider_type, reason: null };
      }
      if (res.rows.length === 0) {
        return { ready: false, activeProvider: null, reason: 'No AI provider connected yet.' };
      }
      const first = res.rows[0];
      return {
        ready: false,
        activeProvider: null,
        reason: first.last_error || `${first.name || first.provider_type} is currently ${first.status}.`,
      };
    } catch {
      return { ready: false, activeProvider: null, reason: 'Unable to check AI provider status.' };
    }
  }

  async getOverviewStats(): Promise<CommunicationOverviewStatsDTO> {
    await this.initialize();
    const [allConvsRes, msgStats, prefs, igAcc, ttAcc, pendingRes, aiAvailability] = await Promise.all([
      this.dbCtx.pool.query<Record<string, unknown>>(
        `SELECT * FROM inbox_conversations ORDER BY latest_message_at DESC LIMIT 300`
      ),
      this.dbCtx.pool.query<{ message_type: string; cnt: string }>(
        `SELECT message_type, count(*)::text cnt FROM inbox_messages WHERE direction='outbound' AND delivery_status='sent' GROUP BY message_type`
      ),
      this.getPreferences(),
      this.resolveConnectedAccount('instagram'),
      this.resolveConnectedAccount('tiktok'),
      this.dbCtx.pool.query<{ cnt: string }>(
        `SELECT count(*)::text cnt FROM inbox_pending_replies WHERE status='pending'`
      ),
      this.getAiAvailability(),
    ]);

    const allConvs = allConvsRes.rows.map((r) => this.mapConversation(r));
    const activeConvs = allConvs.filter((c) => !c.archivedAt);
    const archivedCount = allConvs.length - activeConvs.length;

    const sentMap = new Map(msgStats.rows.map((r) => [r.message_type, Number(r.cnt)]));
    const anyMon = prefs.some((p) => p.inboxMonitoringEnabled);
    const prefByPlat = new Map(prefs.map((p) => [p.platform, p]));
    const latestDmAt = (plat: 'instagram' | 'tiktok') =>
      activeConvs.find((c) => c.platform === plat && c.kind === 'dm')?.latestMessageAt ?? null;
    const latestCommentAt = (plat: 'instagram' | 'tiktok') =>
      activeConvs.find((c) => c.platform === plat && c.kind === 'comment_thread')?.latestMessageAt ?? null;

    const connectedAccounts: ConnectedInboxAccountDTO[] = [];
    for (const [plat, acc] of [
      ['instagram', igAcc],
      ['tiktok', ttAcc],
    ] as const) {
      if (!acc) continue;
      const cap = evaluateAccountCapabilities(
        plat,
        acc,
        this.lastDmMetaByPlatform[plat],
        this.lastCommentMetaByPlatform[plat],
        this.lastSyncErrorByPlatform[plat]
      );
      connectedAccounts.push({
        platform: plat,
        accountId: acc.accountId,
        username: acc.username,
        displayName: acc.displayName,
        accountType: acc.accountType,
        integrationLane: acc.integrationLane,
        connectionHealth: acc.connectionHealth,
        ...cap,
        lastSyncedAt: this.lastSyncedAtByPlatform[plat] ?? prefByPlat.get(plat)?.lastPolledAt ?? null,
        lastSyncError: this.lastSyncErrorByPlatform[plat],
        latestMessageAt: latestDmAt(plat) ?? acc.inboundActivity?.lastMessageAt ?? null,
        latestCommentAt: latestCommentAt(plat) ?? acc.inboundActivity?.lastCommentAt ?? null,
        lastDmMeta: this.lastDmMetaByPlatform[plat],
        lastCommentMeta: this.lastCommentMetaByPlatform[plat],
      });
    }

    const latencies = activeConvs
      .map((c) => c.lastResponseLatencyMs)
      .filter((n): n is number => typeof n === 'number' && n > 0);
    const averageResponseLatencyMs =
      latencies.length > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null;

    const recentEvents = activeConvs.slice(0, 5).map((c) => {
      const displayActor = c.senderName || (c.senderUsername ? `@${c.senderUsername}` : 'Customer');
      return {
        id: c.id,
        platform: c.platform,
        summary:
          c.status === 'needs_attention'
            ? `Conversation with ${displayActor} requires your attention`
            : c.kind === 'comment_thread'
              ? `New ${c.platform} comment from ${displayActor}`
              : `New ${c.platform} message from ${displayActor}`,
        createdAt: c.latestMessageAt,
      };
    });

    return {
      unreadInstagramMessages: activeConvs
        .filter((c) => c.platform === 'instagram' && c.kind === 'dm' && (!c.isRead || c.unreadCount > 0))
        .reduce((s, c) => s + Math.max(c.unreadCount, c.isRead ? 0 : 1), 0),
      unreadTikTokMessages: activeConvs
        .filter((c) => c.platform === 'tiktok' && c.kind === 'dm' && (!c.isRead || c.unreadCount > 0))
        .reduce((s, c) => s + Math.max(c.unreadCount, c.isRead ? 0 : 1), 0),
      newComments: activeConvs.filter((c) => c.kind === 'comment_thread' && (!c.isRead || c.unreadCount > 0)).length,
      confirmedCommentReplies: sentMap.get('comment_reply') ?? 0,
      confirmedMessageReplies: sentMap.get('dm') ?? 0,
      potentialClientEnquiries: activeConvs.filter((c) => c.relationshipStatus === 'potential_client').length,
      interestedBusinesses: activeConvs.filter((c) => c.relationshipStatus === 'interested').length,
      demoRequests: activeConvs.filter((c) => c.relationshipStatus === 'demo_requested').length,
      needsAttention: activeConvs.filter(
        (c) => c.status === 'needs_attention' || c.answerState === 'needs_attention' || c.answerState === 'reply_failed'
      ).length,
      archivedCount,
      awaitingReplyCount: activeConvs.filter((c) =>
        ['awaiting_ai', 'ai_processing', 'reply_queued', 'reply_failed', 'needs_attention'].includes(c.answerState)
      ).length,
      pendingQueuedReplies: Number(pendingRes.rows[0]?.cnt ?? 0),
      monitoringStatus: connectedAccounts.length === 0 ? 'unavailable' : anyMon ? 'active' : 'paused',
      webhookConfigured: Boolean(process.env.ZERNIO_WEBHOOK_URL || process.env.ZERNIO_WEBHOOK_SECRET),
      effectivePollIntervalSec: this.effectivePollIntervalSec,
      averageResponseLatencyMs,
      aiAvailability,
      rateLimit: this.zernio.getClient().getRateLimitState(),
      connectedAccounts,
      recentEvents,
    };
  }

  private mapConversation(r: Record<string, unknown>): InboxConversationDTO {
    const verifiedUsername = isValidPlatformUsername(r.sender_username as string)
      ? String(r.sender_username)
      : isValidPlatformUsername(r.sender_handle as string)
        ? String(r.sender_handle)
        : null;
    const rawName = (r.sender_name as string) ?? null;
    const senderName = rawName && isDeletedAccountToken(rawName) ? 'Deleted Account' : rawName;
    const unreadCount = Number(r.unread_count ?? 0);
    const isRead = r.is_read !== undefined && r.is_read !== null ? Boolean(r.is_read) : unreadCount === 0;

    return {
      id: String(r.id),
      externalConversationId: String(r.external_conversation_id),
      platform: (r.platform === 'tiktok' ? 'tiktok' : 'instagram') as 'instagram' | 'tiktok',
      accountId: String(r.account_id),
      accountUsername: String(r.account_username),
      kind: (r.kind === 'comment_thread' ? 'comment_thread' : 'dm') as 'dm' | 'comment_thread',
      postId: (r.post_id as string) ?? null,
      postCaption: (r.post_caption as string) ?? null,
      postUrl: (r.post_url as string) ?? null,
      senderId: (r.sender_id as string) ?? null,
      senderHandle: verifiedUsername ?? '',
      senderUsername: verifiedUsername,
      senderName,
      senderAvatarUrl: (r.sender_avatar_url as string) ?? null,
      senderProfileUrl: (r.sender_profile_url as string) ?? null,
      conversationUrl: (r.conversation_url as string) ?? null,
      unreadCount,
      isRead,
      readAt: (r.read_at as string) ?? null,
      answerState: (r.answer_state as InboxAnswerState) || 'awaiting_ai',
      archivedAt: (r.archived_at as string) ?? null,
      autoReplyPaused: Boolean(r.auto_reply_paused),
      lastInboundAt: (r.last_inbound_at as string) ?? null,
      lastOutboundAt: (r.last_outbound_at as string) ?? null,
      status: (r.status as InboxConversationDTO['status']) || 'open',
      relationshipStatus: (r.relationship_status as RelationshipStatus) || 'new',
      manualTakeover: Boolean(r.manual_takeover),
      doNotContact: Boolean(r.do_not_contact),
      latestMessageText: (r.latest_message_text as string) ?? null,
      latestMessageAt: String(r.latest_message_at),
      aiDraftText: (r.ai_draft_text as string) ?? null,
      aiDraftCategory: (r.ai_draft_category as string) ?? null,
      aiDraftReason: (r.ai_draft_reason as string) ?? null,
      recommendedNextAction: (r.recommended_next_action as string) ?? null,
      memory: {
        ...emptyMemory(),
        ...(JSON.parse(String(r.memory_json || '{}')) as Partial<ConversationMemoryDTO>),
      },
      processingStatus: (r.processing_status as InboxProcessingStatus) || 'idle',
      lastResponseLatencyMs:
        r.last_response_latency_ms !== null && r.last_response_latency_ms !== undefined
          ? Number(r.last_response_latency_ms)
          : null,
      updatedAt: String(r.updated_at),
    };
  }
}
