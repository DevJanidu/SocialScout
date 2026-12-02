import crypto from 'node:crypto';
import type { DatabaseContext } from '../database/client';
import type { AppLogger } from '../logging/logger';
import {
  MetaGraphApiError,
  type MetaInstagramPermission,
} from './meta-instagram-client';
import type {
  MetaInstagramConnectionDTO,
  MetaInstagramService,
  MetaWebhookNormalizedEvent,
} from './meta-instagram-service';

export type FeatureAvailabilityState =
  | 'ready'
  | 'setup_required'
  | 'connect_required'
  | 'permission_required'
  | 'approval_required';

export interface MetaFeatureStatusDTO {
  state: FeatureAvailabilityState;
  available: boolean;
  reason: string;
  missingPermissions?: string[];
}

export interface MetaAllFeaturesStatusDTO {
  configured: boolean;
  connectedAccount: MetaInstagramConnectionDTO | null;
  features: {
    publishing: MetaFeatureStatusDTO;
    dmInbox: MetaFeatureStatusDTO;
    commentsAndMentions: MetaFeatureStatusDTO;
    commentToDmRules: MetaFeatureStatusDTO;
    analytics: MetaFeatureStatusDTO;
    businessDiscovery: MetaFeatureStatusDTO;
    hashtagSearch: MetaFeatureStatusDTO;
  };
}

export type ScheduledMediaType = 'IMAGE' | 'VIDEO' | 'REELS' | 'CAROUSEL' | 'STORIES';

export interface MetaScheduledPostDTO {
  id: string;
  workspaceId: string;
  instagramAccountId: string;
  mediaType: ScheduledMediaType;
  caption: string | null;
  mediaUrls: string[];
  scheduledFor: string | null;
  status: 'draft' | 'scheduled' | 'processing' | 'published' | 'failed' | 'cancelled';
  idempotencyKey: string;
  containerId: string | null;
  publishedMediaId: string | null;
  permalink: string | null;
  errorMessage: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MetaMentionDTO {
  id: string;
  workspaceId: string;
  instagramAccountId: string;
  mentionType: 'media' | 'comment';
  externalMediaId: string;
  externalCommentId: string;
  authorUsername: string | null;
  text: string | null;
  permalink: string | null;
  mentionedAt: string;
}

export interface MetaCommentDmRuleDTO {
  id: string;
  workspaceId: string;
  instagramAccountId: string;
  name: string;
  mediaId: string | null;
  keyword: string;
  matchMode: 'contains' | 'exact';
  replyMessage: string;
  enabled: boolean;
  triggeredCount: number;
  createdAt: string;
  updatedAt: string;
}

export type AnalyticsMetricValue =
  | { label: string; status: 'available'; value: number }
  | { label: string; status: 'unavailable'; reason: string };

export interface MetaFullAnalyticsDTO {
  accountUsername: string | null;
  instagramAccountId: string;
  period: 'day' | 'week' | 'days_28';
  generatedAt: string;
  accountMetrics: {
    reach: AnalyticsMetricValue;
    views: AnalyticsMetricValue;
    followersCount: AnalyticsMetricValue;
    followerGrowth: AnalyticsMetricValue;
    likes: AnalyticsMetricValue;
    comments: AnalyticsMetricValue;
    shares: AnalyticsMetricValue;
    saves: AnalyticsMetricValue;
  };
  postPerformance: Array<{
    mediaId: string;
    mediaType: string;
    caption: string | null;
    permalink: string | null;
    timestamp: string | null;
    reach: AnalyticsMetricValue;
    views: AnalyticsMetricValue;
    likes: AnalyticsMetricValue;
    comments: AnalyticsMetricValue;
    shares: AnalyticsMetricValue;
    saves: AnalyticsMetricValue;
  }>;
  demographics: {
    status: 'available' | 'unavailable';
    reason?: string;
    breakdown: 'country' | 'city' | 'age' | 'gender';
    entries: Array<{ label: string; value: number }>;
  };
}

export interface MetaBusinessDiscoveryProfileDTO {
  id: string;
  username: string;
  name: string | null;
  biography: string | null;
  website: string | null;
  profilePictureUrl: string | null;
  followersCount: number | null;
  followsCount: number | null;
  mediaCount: number | null;
  media: Array<{
    id: string;
    caption: string | null;
    mediaType: string | null;
    mediaUrl: string | null;
    permalink: string | null;
    timestamp: string | null;
    likeCount: number | null;
    commentsCount: number | null;
  }>;
}

export interface MetaHashtagQuotaDTO {
  usedUnique: number;
  limit: number;
  remaining: number;
  resetWindowDays: number;
  recentTags: string[];
}

export interface MetaHashtagSearchResultDTO {
  hashtag: string;
  hashtagId: string;
  tab: 'recent' | 'top';
  quota: MetaHashtagQuotaDTO;
  posts: Array<{
    id: string;
    caption: string | null;
    mediaType: string | null;
    permalink: string | null;
    timestamp: string | null;
    likeCount: number | null;
    commentsCount: number | null;
  }>;
}

export interface DmReplyEligibilityDTO {
  canReply: boolean;
  windowClosed: boolean;
  awaitingPrivateReplyResponse: boolean;
  windowExpiresAt: string | null;
  reason: string;
}

const META_DM_WINDOW_MS = 24 * 60 * 60 * 1000;
const META_PRIVATE_REPLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const HASHTAG_QUOTA_LIMIT = 30;
const HASHTAG_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Evaluates whether SocialScout can send a DM reply to an Instagram conversation
 * under Meta's 24-hour standard messaging window and Comment-to-DM private-reply rules.
 */
export function evaluateMetaDmReplyEligibility(input: {
  lastInboundAt: string | null;
  awaitingPrivateReplyResponse?: boolean;
  nowMs?: number;
}): DmReplyEligibilityDTO {
  const nowMs = input.nowMs ?? Date.now();
  if (input.awaitingPrivateReplyResponse) {
    return {
      canReply: false,
      windowClosed: false,
      awaitingPrivateReplyResponse: true,
      windowExpiresAt: null,
      reason:
        'A private reply was sent to this commenter. Meta permits follow-up DMs only after the recipient responds.',
    };
  }
  if (!input.lastInboundAt) {
    return {
      canReply: false,
      windowClosed: true,
      awaitingPrivateReplyResponse: false,
      windowExpiresAt: null,
      reason: 'No inbound message timestamp recorded. Meta requires a user-initiated message within 24 hours to reply.',
    };
  }
  const inboundMs = Date.parse(input.lastInboundAt);
  if (!Number.isFinite(inboundMs)) {
    return {
      canReply: false,
      windowClosed: true,
      awaitingPrivateReplyResponse: false,
      windowExpiresAt: null,
      reason: 'Unable to determine messaging window timestamp.',
    };
  }
  const expiresMs = inboundMs + META_DM_WINDOW_MS;
  if (nowMs > expiresMs) {
    return {
      canReply: false,
      windowClosed: true,
      awaitingPrivateReplyResponse: false,
      windowExpiresAt: new Date(expiresMs).toISOString(),
      reason: 'Meta’s 24-hour messaging window has closed. You can reply again if the recipient sends a new message.',
    };
  }
  const hoursLeft = Math.max(1, Math.ceil((expiresMs - nowMs) / 3_600_000));
  return {
    canReply: true,
    windowClosed: false,
    awaitingPrivateReplyResponse: false,
    windowExpiresAt: new Date(expiresMs).toISOString(),
    reason: `Eligible to reply (~${hoursLeft}h remaining in Meta’s 24-hour messaging window).`,
  };
}

/**
 * Validates format requirements before creating or scheduling an Instagram publish job.
 */
export function validateInstagramPublishInput(input: {
  mediaType: ScheduledMediaType;
  mediaUrls: string[];
  caption?: string | null;
}): { valid: boolean; error?: string } {
  const urls = input.mediaUrls.map((u) => u.trim()).filter(Boolean);
  if (urls.length === 0) {
    return { valid: false, error: 'At least one public HTTPS media URL is required.' };
  }
  for (const u of urls) {
    if (!/^https:\/\/.+/i.test(u)) {
      return { valid: false, error: `Media URL must use HTTPS: ${u}` };
    }
  }
  if (input.caption && input.caption.length > 2200) {
    return { valid: false, error: 'Instagram captions cannot exceed 2,200 characters.' };
  }
  if (input.mediaType === 'CAROUSEL') {
    if (urls.length < 2 || urls.length > 10) {
      return { valid: false, error: 'Carousel posts require between 2 and 10 media URLs.' };
    }
  } else if (urls.length !== 1) {
    return { valid: false, error: `${input.mediaType} posts require exactly 1 media URL.` };
  }
  return { valid: true };
}

function matchesKeyword(commentText: string, keyword: string, mode: 'contains' | 'exact'): boolean {
  const text = commentText.trim().toLowerCase();
  const kw = keyword.trim().toLowerCase();
  if (!kw) return false;
  if (mode === 'exact') {
    const words = text.split(/[^a-z0-9_]+/i).filter(Boolean);
    return text === kw || words.includes(kw);
  }
  return text.includes(kw);
}

/**
 * Implements all 7 official Meta Instagram features on top of the shared MetaInstagramService
 * (workspace isolation, encrypted server-side tokens, webhook signature verification, and write reconciliation).
 */
export class MetaInstagramFeaturesService {
  private duePostsTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly metaService: MetaInstagramService,
    private readonly logger: AppLogger
  ) {
    // Wire webhook events automatically for Comment-to-DM rules & follow-up unlocking
    this.metaService.onWebhookEvent(async (ev) => {
      if (ev.eventType === 'comments') {
        await this.evaluateCommentForPrivateReply(ev).catch((err) => {
          this.logger.warn('meta-instagram', `Comment-to-DM rule evaluation warning: ${String(err)}`);
        });
      } else if (ev.eventType === 'messages') {
        await this.markPrivateReplyRecipientResponded(ev.workspaceId, ev.instagramAccountId, ev.senderId).catch(
          () => undefined
        );
      }
    });
  }

  startSchedulerPoller(intervalMs = 60_000): void {
    if (this.duePostsTimer) return;
    this.duePostsTimer = setInterval(() => {
      void this.processDueScheduledPosts().catch(() => undefined);
    }, intervalMs);
    this.duePostsTimer.unref?.();
  }

  stopSchedulerPoller(): void {
    if (this.duePostsTimer) {
      clearInterval(this.duePostsTimer);
      this.duePostsTimer = null;
    }
  }

  // =========================================================================
  // Independent Per-Feature Availability / Gating Matrix
  // =========================================================================

  async getFeatureAvailability(workspaceId?: string): Promise<MetaAllFeaturesStatusDTO> {
    const cfg = this.metaService.getConfig();
    const status = await this.metaService.getStatus(workspaceId);
    const active = status.connectedAccounts.find((a) => a.status === 'connected') ?? status.connectedAccounts[0] ?? null;

    const evalFeature = (
      requiredPerms: MetaInstagramPermission[],
      opts?: { requiresPublicContentAccess?: boolean }
    ): MetaFeatureStatusDTO => {
      if (!cfg.configured) {
        return {
          state: 'setup_required',
          available: false,
          reason: `Meta setup required (missing: ${cfg.missingKeys.join(', ')}).`,
        };
      }
      if (!active || active.status === 'disconnected' || active.status === 'revoked' || active.status === 'expired') {
        return {
          state: 'connect_required',
          available: false,
          reason: status.legacyZernioCutoverRequired
            ? 'Reconnect with Meta Unified Login in Social Accounts settings.'
            : 'Connect an Instagram Professional account via Meta Unified Login.',
        };
      }
      const granted = new Set(active.grantedPermissions.map((p) => p.toLowerCase()));
      const missing = requiredPerms.filter((p) => !granted.has(p.toLowerCase()));
      if (missing.length > 0) {
        return {
          state: 'permission_required',
          available: false,
          missingPermissions: missing,
          reason: `Missing Meta permission(s): ${missing.join(', ')}. Re-authorize with Meta.`,
        };
      }
      if (opts?.requiresPublicContentAccess && !cfg.publicContentAccessApproved) {
        return {
          state: 'approval_required',
          available: false,
          reason:
            'Requires Meta App Review approval for Instagram Public Content Access (set META_INSTAGRAM_PUBLIC_CONTENT_ACCESS=true once approved).',
        };
      }
      return { state: 'ready', available: true, reason: 'Available via Meta official Instagram API.' };
    };

    return {
      configured: cfg.configured,
      connectedAccount: active,
      features: {
        publishing: evalFeature(['instagram_basic', 'instagram_content_publish']),
        dmInbox: evalFeature(['instagram_basic', 'instagram_manage_messages']),
        commentsAndMentions: evalFeature(['instagram_basic', 'instagram_manage_comments']),
        commentToDmRules: evalFeature(['instagram_basic', 'instagram_manage_comments', 'instagram_manage_messages']),
        analytics: evalFeature(['instagram_basic', 'instagram_manage_insights']),
        businessDiscovery: evalFeature(['instagram_basic']),
        hashtagSearch: evalFeature(['instagram_basic'], { requiresPublicContentAccess: true }),
      },
    };
  }

  // =========================================================================
  // 1. Publishing & Scheduling
  // =========================================================================

  private mapScheduledPost(r: Record<string, unknown>): MetaScheduledPostDTO {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      instagramAccountId: String(r.instagram_account_id),
      mediaType: String(r.media_type) as ScheduledMediaType,
      caption: (r.caption as string) ?? null,
      mediaUrls: JSON.parse(String(r.media_urls_json || '[]')) as string[],
      scheduledFor: (r.scheduled_for as string) ?? null,
      status: String(r.status) as MetaScheduledPostDTO['status'],
      idempotencyKey: String(r.idempotency_key),
      containerId: (r.container_id as string) ?? null,
      publishedMediaId: (r.published_media_id as string) ?? null,
      permalink: (r.permalink as string) ?? null,
      errorMessage: (r.error_message as string) ?? null,
      publishedAt: (r.published_at as string) ?? null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  async listScheduledPosts(workspaceId?: string): Promise<MetaScheduledPostDTO[]> {
    const wsId = workspaceId ?? this.metaService.getConfig().workspaceId;
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM meta_scheduled_posts WHERE workspace_id = $1 ORDER BY COALESCE(scheduled_for, created_at) DESC LIMIT 100`,
      [wsId]
    );
    return res.rows.map((r) => this.mapScheduledPost(r));
  }

  async createOrSchedulePost(params: {
    workspaceId?: string;
    instagramAccountId?: string;
    mediaType: ScheduledMediaType;
    mediaUrls: string[];
    caption?: string | null;
    scheduledFor?: string | null;
    publishNow?: boolean;
  }): Promise<MetaScheduledPostDTO> {
    const check = validateInstagramPublishInput({
      mediaType: params.mediaType,
      mediaUrls: params.mediaUrls,
      caption: params.caption,
    });
    if (!check.valid) throw new Error(check.error);

    const { conn } = await this.metaService.resolveServerExecutionContext({
      workspaceId: params.workspaceId,
      instagramAccountId: params.instagramAccountId,
    });

    const id = crypto.randomUUID();
    const idempKey = `sched_pub:${conn.workspaceId}:${conn.instagramAccountId}:${id}`;
    const nowIso = new Date().toISOString();
    const initialStatus = params.publishNow ? 'processing' : params.scheduledFor ? 'scheduled' : 'draft';

    await this.dbCtx.pool.query(
      `INSERT INTO meta_scheduled_posts (
         id, workspace_id, instagram_account_id, media_type, caption, media_urls_json,
         scheduled_for, status, idempotency_key, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)`,
      [
        id,
        conn.workspaceId,
        conn.instagramAccountId,
        params.mediaType,
        params.caption?.trim() || null,
        JSON.stringify(params.mediaUrls.map((u) => u.trim())),
        params.scheduledFor ?? null,
        initialStatus,
        idempKey,
        nowIso,
      ]
    );

    if (params.publishNow) {
      return this.executeScheduledPost(id, conn.workspaceId);
    }

    const row = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM meta_scheduled_posts WHERE id = $1 LIMIT 1`,
      [id]
    );
    return this.mapScheduledPost(row.rows[0]);
  }

  async executeScheduledPost(id: string, workspaceId?: string): Promise<MetaScheduledPostDTO> {
    const wsId = workspaceId ?? this.metaService.getConfig().workspaceId;
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM meta_scheduled_posts WHERE id = $1 AND workspace_id = $2 LIMIT 1`,
      [id, wsId]
    );
    const row = res.rows[0];
    if (!row) throw new Error('Scheduled Instagram post not found in this workspace.');
    const post = this.mapScheduledPost(row);
    if (post.status === 'published' && post.publishedMediaId) return post;

    const nowIso = new Date().toISOString();
    await this.dbCtx.pool.query(
      `UPDATE meta_scheduled_posts SET status = 'processing', error_message = NULL, updated_at = $2 WHERE id = $1`,
      [id, nowIso]
    );

    const { conn, accessToken, client } = await this.metaService.resolveServerExecutionContext({
      workspaceId: wsId,
      instagramAccountId: post.instagramAccountId,
    });

    try {
      // Check existing container or recent media before retrying an uncertain outcome
      if (post.containerId) {
        const st = await client.getContainerStatus(post.containerId, accessToken).catch(() => null);
        if (st?.status_code === 'PUBLISHED') {
          const recent = await client.listRecentMedia(conn.instagramAccountId, accessToken, 10).catch(() => []);
          const found = post.caption ? recent.find((m) => (m.caption ?? '').trim() === post.caption!.trim()) : recent[0];
          await this.dbCtx.pool.query(
            `UPDATE meta_scheduled_posts SET status='published', published_media_id=$2, permalink=$3, published_at=$4, updated_at=$4 WHERE id=$1`,
            [id, found?.id ?? post.containerId, found?.permalink ?? null, new Date().toISOString()]
          );
          const updated = await this.dbCtx.pool.query<Record<string, unknown>>(
            `SELECT * FROM meta_scheduled_posts WHERE id = $1 LIMIT 1`,
            [id]
          );
          return this.mapScheduledPost(updated.rows[0]);
        }
      }

      let children: string[] | undefined;
      if (post.mediaType === 'CAROUSEL') {
        children = [];
        for (const url of post.mediaUrls) {
          const isVideo = /\.(mp4|mov)(\?|$)/i.test(url);
          const child = await client.createMediaContainer({
            instagramAccountId: conn.instagramAccountId,
            accessToken,
            mediaType: isVideo ? 'VIDEO' : 'IMAGE',
            imageUrl: isVideo ? undefined : url,
            videoUrl: isVideo ? url : undefined,
            isCarouselItem: true,
          });
          children.push(child.id);
        }
      }

      const container = await client.createMediaContainer({
        instagramAccountId: conn.instagramAccountId,
        accessToken,
        mediaType: post.mediaType,
        imageUrl: post.mediaType === 'IMAGE' || post.mediaType === 'STORIES' ? post.mediaUrls[0] : undefined,
        videoUrl: post.mediaType === 'VIDEO' || post.mediaType === 'REELS' ? post.mediaUrls[0] : undefined,
        caption: post.caption ?? undefined,
        children,
      });

      await this.dbCtx.pool.query(
        `UPDATE meta_scheduled_posts SET container_id = $2, updated_at = $3 WHERE id = $1`,
        [id, container.id, new Date().toISOString()]
      );

      // For VIDEO/REELS, verify container processing status before publishing
      if (post.mediaType === 'VIDEO' || post.mediaType === 'REELS') {
        const containerStatus = await client.getContainerStatus(container.id, accessToken).catch(() => null);
        if (containerStatus?.status_code === 'ERROR') {
          throw new Error(`Meta media processing failed: ${containerStatus.status ?? 'container error'}`);
        }
      }

      const published = await client.publishMediaContainer({
        instagramAccountId: conn.instagramAccountId,
        accessToken,
        creationId: container.id,
      });

      const pubTime = new Date().toISOString();
      await this.dbCtx.pool.query(
        `UPDATE meta_scheduled_posts SET status='published', published_media_id=$2, published_at=$3, error_message=NULL, updated_at=$3 WHERE id=$1`,
        [id, published.id, pubTime]
      );
    } catch (err) {
      await this.metaService.handleServerAuthError(conn.workspaceId, conn.instagramAccountId, err);

      // Timeout reconciliation: check recent media before marking failed!
      if (err instanceof MetaGraphApiError && err.isTimeout && post.caption) {
        const recent = await client.listRecentMedia(conn.instagramAccountId, accessToken, 10).catch(() => []);
        const match = recent.find((m) => (m.caption ?? '').trim() === post.caption!.trim());
        if (match) {
          const pubTime = new Date().toISOString();
          await this.dbCtx.pool.query(
            `UPDATE meta_scheduled_posts SET status='published', published_media_id=$2, permalink=$3, published_at=$4, error_message=NULL, updated_at=$4 WHERE id=$1`,
            [id, match.id, match.permalink ?? null, pubTime]
          );
          const updated = await this.dbCtx.pool.query<Record<string, unknown>>(
            `SELECT * FROM meta_scheduled_posts WHERE id = $1 LIMIT 1`,
            [id]
          );
          return this.mapScheduledPost(updated.rows[0]);
        }
      }

      const msg = err instanceof Error ? err.message : String(err);
      await this.dbCtx.pool.query(
        `UPDATE meta_scheduled_posts SET status='failed', error_message=$2, updated_at=$3 WHERE id=$1`,
        [id, msg.slice(0, 400), new Date().toISOString()]
      );
    }

    const finalRes = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM meta_scheduled_posts WHERE id = $1 LIMIT 1`,
      [id]
    );
    return this.mapScheduledPost(finalRes.rows[0]);
  }

  async processDueScheduledPosts(workspaceId?: string): Promise<{ processed: number; published: number; failed: number }> {
    const cfg = this.metaService.getConfig();
    if (!cfg.configured) return { processed: 0, published: 0, failed: 0 };
    const wsId = workspaceId ?? cfg.workspaceId;
    const nowIso = new Date().toISOString();

    const due = await this.dbCtx.pool.query<{ id: string }>(
      `SELECT id FROM meta_scheduled_posts
       WHERE workspace_id = $1 AND status = 'scheduled' AND scheduled_for IS NOT NULL AND scheduled_for <= $2
       ORDER BY scheduled_for ASC LIMIT 10`,
      [wsId, nowIso]
    );

    let published = 0;
    let failed = 0;
    for (const row of due.rows) {
      const out = await this.executeScheduledPost(row.id, wsId);
      if (out.status === 'published') published += 1;
      else if (out.status === 'failed') failed += 1;
    }
    return { processed: due.rows.length, published, failed };
  }

  async cancelScheduledPost(id: string, workspaceId?: string): Promise<void> {
    const wsId = workspaceId ?? this.metaService.getConfig().workspaceId;
    await this.dbCtx.pool.query(
      `UPDATE meta_scheduled_posts SET status='cancelled', updated_at=$3 WHERE id=$1 AND workspace_id=$2 AND status IN ('draft','scheduled','failed')`,
      [id, wsId, new Date().toISOString()]
    );
  }

  // =========================================================================
  // 3. Comment Management (Hide / Unhide / Delete) & @Mentions
  // =========================================================================

  async setCommentHidden(params: {
    workspaceId?: string;
    instagramAccountId?: string;
    commentId: string;
    hide: boolean;
  }): Promise<{ success: boolean; hidden: boolean }> {
    const { conn, accessToken, client } = await this.metaService.resolveServerExecutionContext(params);
    try {
      const res = await client.setCommentHidden({
        commentId: params.commentId,
        accessToken,
        hide: params.hide,
      });
      return { success: res.success, hidden: params.hide };
    } catch (err) {
      await this.metaService.handleServerAuthError(conn.workspaceId, conn.instagramAccountId, err);
      throw err;
    }
  }

  async deleteComment(params: {
    workspaceId?: string;
    instagramAccountId?: string;
    commentId: string;
  }): Promise<{ deleted: boolean }> {
    const { conn, accessToken, client } = await this.metaService.resolveServerExecutionContext(params);
    try {
      const res = await client.deleteComment({ commentId: params.commentId, accessToken });
      return { deleted: res.success };
    } catch (err) {
      await this.metaService.handleServerAuthError(conn.workspaceId, conn.instagramAccountId, err);
      throw err;
    }
  }

  async listMentions(params: {
    workspaceId?: string;
    instagramAccountId?: string;
    refresh?: boolean;
  } = {}): Promise<MetaMentionDTO[]> {
    const wsId = params.workspaceId ?? this.metaService.getConfig().workspaceId;
    const nowIso = new Date().toISOString();

    if (params.refresh) {
      const { conn, accessToken, client } = await this.metaService.resolveServerExecutionContext({
        workspaceId: wsId,
        instagramAccountId: params.instagramAccountId,
      });
      try {
        const tagged = await client.listTaggedMedia(conn.instagramAccountId, accessToken, 20);
        for (const t of tagged) {
          await this.dbCtx.pool.query(
            `INSERT INTO meta_instagram_mentions (
               id, workspace_id, instagram_account_id, mention_type, external_media_id, external_comment_id,
               author_username, text, permalink, mentioned_at, created_at
             ) VALUES ($1,$2,$3,'media',$4,'',$5,$6,$7,$8,$9)
             ON CONFLICT (workspace_id, instagram_account_id, external_media_id, external_comment_id) DO UPDATE SET
               text = COALESCE(EXCLUDED.text, meta_instagram_mentions.text),
               permalink = COALESCE(EXCLUDED.permalink, meta_instagram_mentions.permalink)`,
            [
              crypto.randomUUID(),
              conn.workspaceId,
              conn.instagramAccountId,
              t.id,
              t.username ?? null,
              t.caption ?? null,
              t.permalink ?? null,
              t.timestamp ?? nowIso,
              nowIso,
            ]
          );
        }
      } catch (err) {
        await this.metaService.handleServerAuthError(conn.workspaceId, conn.instagramAccountId, err);
        throw err;
      }
    }

    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM meta_instagram_mentions WHERE workspace_id = $1 ORDER BY mentioned_at DESC LIMIT 50`,
      [wsId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      instagramAccountId: String(r.instagram_account_id),
      mentionType: (r.mention_type === 'comment' ? 'comment' : 'media') as 'media' | 'comment',
      externalMediaId: String(r.external_media_id || ''),
      externalCommentId: String(r.external_comment_id || ''),
      authorUsername: (r.author_username as string) ?? null,
      text: (r.text as string) ?? null,
      permalink: (r.permalink as string) ?? null,
      mentionedAt: String(r.mentioned_at),
    }));
  }

  // =========================================================================
  // 4. Comment-to-DM Rules (Private Replies)
  // =========================================================================

  private mapRule(r: Record<string, unknown>): MetaCommentDmRuleDTO {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      instagramAccountId: String(r.instagram_account_id),
      name: String(r.name),
      mediaId: (r.media_id as string) ?? null,
      keyword: String(r.keyword),
      matchMode: (r.match_mode === 'exact' ? 'exact' : 'contains') as 'contains' | 'exact',
      replyMessage: String(r.reply_message),
      enabled: Boolean(r.enabled),
      triggeredCount: Number(r.triggered_count ?? 0),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  async listCommentDmRules(workspaceId?: string): Promise<MetaCommentDmRuleDTO[]> {
    const wsId = workspaceId ?? this.metaService.getConfig().workspaceId;
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM meta_comment_dm_rules WHERE workspace_id = $1 ORDER BY created_at DESC`,
      [wsId]
    );
    return res.rows.map((r) => this.mapRule(r));
  }

  async createCommentDmRule(params: {
    workspaceId?: string;
    instagramAccountId?: string;
    name: string;
    mediaId?: string | null;
    keyword: string;
    matchMode?: 'contains' | 'exact';
    replyMessage: string;
  }): Promise<MetaCommentDmRuleDTO> {
    const wsId = params.workspaceId ?? this.metaService.getConfig().workspaceId;
    const status = await this.metaService.getStatus(wsId);
    const igId = params.instagramAccountId ?? status.connectedAccounts[0]?.instagramAccountId ?? 'pending_meta_connect';
    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    await this.dbCtx.pool.query(
      `INSERT INTO meta_comment_dm_rules (
         id, workspace_id, instagram_account_id, name, media_id, keyword, match_mode, reply_message, enabled, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,$9,$9)`,
      [
        id,
        wsId,
        igId,
        params.name.trim(),
        params.mediaId?.trim() || null,
        params.keyword.trim(),
        params.matchMode ?? 'contains',
        params.replyMessage.trim(),
        nowIso,
      ]
    );
    const row = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM meta_comment_dm_rules WHERE id = $1 LIMIT 1`,
      [id]
    );
    return this.mapRule(row.rows[0]);
  }

  async toggleCommentDmRule(id: string, enabled: boolean, workspaceId?: string): Promise<void> {
    const wsId = workspaceId ?? this.metaService.getConfig().workspaceId;
    await this.dbCtx.pool.query(
      `UPDATE meta_comment_dm_rules SET enabled = $3, updated_at = $4 WHERE id = $1 AND workspace_id = $2`,
      [id, wsId, enabled, new Date().toISOString()]
    );
  }

  async deleteCommentDmRule(id: string, workspaceId?: string): Promise<void> {
    const wsId = workspaceId ?? this.metaService.getConfig().workspaceId;
    await this.dbCtx.pool.query(`DELETE FROM meta_comment_dm_rules WHERE id = $1 AND workspace_id = $2`, [id, wsId]);
  }

  /**
   * Evaluates an incoming Instagram comment webhook against enabled Comment-to-DM rules.
   * - Enforces Meta's 7-day private reply window.
   * - Enforces Meta's 1-private-reply-per-comment limit and webhook retry deduplication via `meta_private_reply_ledger`.
   */
  async evaluateCommentForPrivateReply(
    ev: MetaWebhookNormalizedEvent
  ): Promise<{ triggered: boolean; ruleId?: string; messageId?: string; skippedReason?: string }> {
    if (ev.eventType !== 'comments' || !ev.commentId) {
      return { triggered: false, skippedReason: 'Not a comment event' };
    }

    const commentTs = Date.parse(ev.timestampIso);
    if (Number.isFinite(commentTs) && Date.now() - commentTs > META_PRIVATE_REPLY_WINDOW_MS) {
      return { triggered: false, skippedReason: 'Comment exceeds Meta 7-day private reply window.' };
    }

    const rulesRes = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM meta_comment_dm_rules
       WHERE workspace_id = $1 AND enabled = TRUE
         AND (instagram_account_id = $2 OR instagram_account_id = 'pending_meta_connect')
         AND (media_id IS NULL OR media_id = $3)
       ORDER BY media_id IS NULL ASC, created_at ASC`,
      [ev.workspaceId, ev.instagramAccountId, ev.mediaId ?? '']
    );

    const matched = rulesRes.rows
      .map((r) => this.mapRule(r))
      .find((rule) => matchesKeyword(ev.text, rule.keyword, rule.matchMode));

    if (!matched) {
      return { triggered: false, skippedReason: 'No matching Comment-to-DM rule.' };
    }

    const nowIso = new Date().toISOString();
    // Atomic single-reply-per-comment & webhook-retry deduplication!
    const claim = await this.dbCtx.pool.query(
      `INSERT INTO meta_private_reply_ledger (
         comment_id, workspace_id, instagram_account_id, rule_id, reply_text, recipient_replied, status, sent_at
       ) VALUES ($1,$2,$3,$4,$5,FALSE,'submitted',$6)
       ON CONFLICT (comment_id) DO NOTHING
       RETURNING comment_id`,
      [ev.commentId, ev.workspaceId, ev.instagramAccountId, matched.id, matched.replyMessage, nowIso]
    );
    if (claim.rows.length === 0) {
      return { triggered: false, skippedReason: 'Private reply already sent for this comment (duplicate prevented).' };
    }

    const { conn, accessToken, client } = await this.metaService.resolveServerExecutionContext({
      workspaceId: ev.workspaceId,
      instagramAccountId: ev.instagramAccountId,
    });

    try {
      const sent = await client.sendPrivateReply({
        instagramAccountId: conn.instagramAccountId,
        accessToken,
        commentId: ev.commentId,
        message: matched.replyMessage,
      });
      const msgId = String(sent.message_id ?? sent.id ?? `priv_${crypto.randomUUID().slice(0, 10)}`);
      await this.dbCtx.pool.query(
        `UPDATE meta_private_reply_ledger
         SET status = 'sent', recipient_igsid = $2, message_id = $3
         WHERE comment_id = $1`,
        [ev.commentId, sent.recipient_id ?? ev.senderId, msgId]
      );
      await this.dbCtx.pool.query(
        `UPDATE meta_comment_dm_rules SET triggered_count = triggered_count + 1, updated_at = $2 WHERE id = $1`,
        [matched.id, nowIso]
      );
      return { triggered: true, ruleId: matched.id, messageId: msgId };
    } catch (err) {
      await this.metaService.handleServerAuthError(conn.workspaceId, conn.instagramAccountId, err);
      await this.dbCtx.pool.query(
        `UPDATE meta_private_reply_ledger SET status = 'failed', error_message = $2 WHERE comment_id = $1`,
        [ev.commentId, err instanceof Error ? err.message : String(err)]
      );
      throw err;
    }
  }

  async markPrivateReplyRecipientResponded(
    workspaceId: string,
    instagramAccountId: string,
    recipientIgsid: string
  ): Promise<void> {
    await this.dbCtx.pool.query(
      `UPDATE meta_private_reply_ledger
       SET recipient_replied = TRUE, recipient_replied_at = $4
       WHERE workspace_id = $1 AND instagram_account_id = $2 AND recipient_igsid = $3 AND recipient_replied = FALSE`,
      [workspaceId, instagramAccountId, recipientIgsid, new Date().toISOString()]
    );
  }

  async checkDmFollowUpEligibility(params: {
    workspaceId?: string;
    instagramAccountId?: string;
    recipientIgsid: string;
    lastInboundAt: string | null;
  }): Promise<DmReplyEligibilityDTO> {
    const wsId = params.workspaceId ?? this.metaService.getConfig().workspaceId;
    const privRes = await this.dbCtx.pool.query<{ recipient_replied: boolean }>(
      `SELECT recipient_replied FROM meta_private_reply_ledger
       WHERE workspace_id = $1 AND recipient_igsid = $2 AND status = 'sent'
       ORDER BY sent_at DESC LIMIT 1`,
      [wsId, params.recipientIgsid]
    );
    const awaitingResponse = Boolean(privRes.rows[0] && !privRes.rows[0].recipient_replied);
    return evaluateMetaDmReplyEligibility({
      lastInboundAt: params.lastInboundAt,
      awaitingPrivateReplyResponse: awaitingResponse,
    });
  }

  // =========================================================================
  // 5. Analytics (Account, Post, Demographics with explicit Unavailable states)
  // =========================================================================

  async getFullAnalytics(params: {
    workspaceId?: string;
    instagramAccountId?: string;
    period?: 'day' | 'week' | 'days_28';
    demographicBreakdown?: 'country' | 'city' | 'age' | 'gender';
  } = {}): Promise<MetaFullAnalyticsDTO> {
    const { conn, accessToken, client } = await this.metaService.resolveServerExecutionContext(params);
    const period = params.period ?? 'days_28';
    const breakdown = params.demographicBreakdown ?? 'country';

    try {
      const [profile, accountIns, mediaList, demoIns] = await Promise.all([
        client.getAccountProfileSummary(conn.instagramAccountId, accessToken).catch(() => null),
        client.getAccountInsights({ instagramAccountId: conn.instagramAccountId, accessToken, period }).catch(() => []),
        client.listRecentMedia(conn.instagramAccountId, accessToken, 8).catch(() => []),
        client.getAudienceDemographics(conn.instagramAccountId, accessToken, breakdown).catch(() => null),
      ]);

      const extractAccMetric = (metricKey: string, label: string, unavailableReason: string): AnalyticsMetricValue => {
        const found = accountIns.find((m) => m.name === metricKey);
        if (!found) return { label, status: 'unavailable', reason: unavailableReason };
        const val =
          typeof found.total_value?.value === 'number'
            ? found.total_value.value
            : Array.isArray(found.values) && found.values.length > 0
              ? found.values.reduce((acc, v) => acc + (Number(v.value) || 0), 0)
              : null;
        if (val === null) return { label, status: 'unavailable', reason: unavailableReason };
        return { label, status: 'available', value: val };
      };

      const postPerformance = [];
      for (const m of mediaList) {
        const mIns = await client.getMediaInsights(m.id, accessToken).catch(() => []);
        const getM = (key: string, label: string, fallback?: number): AnalyticsMetricValue => {
          const hit = mIns.find((x) => x.name === key);
          const v = hit?.values?.[0]?.value;
          if (typeof v === 'number') return { label, status: 'available', value: v };
          if (typeof fallback === 'number') return { label, status: 'available', value: fallback };
          return { label, status: 'unavailable', reason: `Metric "${key}" unavailable for this media format or age.` };
        };
        postPerformance.push({
          mediaId: m.id,
          mediaType: m.media_type ?? 'POST',
          caption: m.caption ?? null,
          permalink: m.permalink ?? null,
          timestamp: m.timestamp ?? null,
          reach: getM('reach', 'Reach'),
          views: getM('views', 'Views'),
          likes: getM('likes', 'Likes', m.like_count),
          comments: getM('comments', 'Comments', m.comments_count),
          shares: getM('shares', 'Shares'),
          saves: getM('saved', 'Saves'),
        });
      }

      const rawResults = demoIns?.[0]?.total_value?.breakdowns?.[0]?.results ?? [];
      const demographics: MetaFullAnalyticsDTO['demographics'] =
        rawResults.length > 0
          ? {
              status: 'available',
              breakdown,
              entries: rawResults
                .map((r) => ({ label: r.dimension_values.join(' · '), value: Number(r.value ?? 0) }))
                .sort((a, b) => b.value - a.value)
                .slice(0, 10),
            }
          : {
              status: 'unavailable',
              breakdown,
              entries: [],
              reason:
                'Audience demographics unavailable (Meta requires at least 100 followers and instagram_manage_insights permission).',
            };

      return {
        accountUsername: profile?.username ?? conn.username,
        instagramAccountId: conn.instagramAccountId,
        period,
        generatedAt: new Date().toISOString(),
        accountMetrics: {
          reach: extractAccMetric('reach', 'Reach', 'Reach unavailable for the selected period.'),
          views: extractAccMetric('views', 'Views', 'Views unavailable for this account or date range.'),
          followersCount:
            typeof profile?.followers_count === 'number'
              ? { label: 'Followers', status: 'available', value: profile.followers_count }
              : { label: 'Followers', status: 'unavailable', reason: 'Follower count not returned by Meta.' },
          followerGrowth: extractAccMetric(
            'follower_count',
            'Follower Growth',
            'Follower growth requires >= 100 followers and valid rolling date range.'
          ),
          likes: extractAccMetric('likes', 'Likes', 'Account likes metric unavailable for this period.'),
          comments: extractAccMetric('comments', 'Comments', 'Account comments metric unavailable for this period.'),
          shares: extractAccMetric('shares', 'Shares', 'Account shares metric unavailable for this period.'),
          saves: extractAccMetric('saves', 'Saves', 'Account saves metric unavailable for this period.'),
        },
        postPerformance,
        demographics,
      };
    } catch (err) {
      await this.metaService.handleServerAuthError(conn.workspaceId, conn.instagramAccountId, err);
      throw err;
    }
  }

  // =========================================================================
  // 6. Business Discovery (Known Public Professional Handle Lookup)
  // =========================================================================

  async lookupBusinessDiscovery(params: {
    workspaceId?: string;
    instagramAccountId?: string;
    username: string;
  }): Promise<MetaBusinessDiscoveryProfileDTO> {
    const { conn, accessToken, client } = await this.metaService.resolveServerExecutionContext(params);
    try {
      const bd = await client.lookupBusinessDiscovery({
        instagramAccountId: conn.instagramAccountId,
        accessToken,
        targetUsername: params.username,
      });
      if (!bd) {
        throw new Error(
          `No public Instagram Business or Creator account found for "@${params.username.replace(/^@/, '')}". Personal accounts are not returned by Meta Business Discovery.`
        );
      }
      return {
        id: bd.id,
        username: bd.username,
        name: bd.name ?? null,
        biography: bd.biography ?? null,
        website: bd.website ?? null,
        profilePictureUrl: bd.profile_picture_url ?? null,
        followersCount: typeof bd.followers_count === 'number' ? bd.followers_count : null,
        followsCount: typeof bd.follows_count === 'number' ? bd.follows_count : null,
        mediaCount: typeof bd.media_count === 'number' ? bd.media_count : null,
        media: (bd.media?.data ?? []).map((m) => ({
          id: m.id,
          caption: m.caption ?? null,
          mediaType: m.media_type ?? null,
          mediaUrl: m.media_url ?? null,
          permalink: m.permalink ?? null,
          timestamp: m.timestamp ?? null,
          likeCount: typeof m.like_count === 'number' ? m.like_count : null,
          commentsCount: typeof m.comments_count === 'number' ? m.comments_count : null,
        })),
      };
    } catch (err) {
      await this.metaService.handleServerAuthError(conn.workspaceId, conn.instagramAccountId, err);
      throw err;
    }
  }

  async saveBusinessDiscoveryToLead(params: {
    leadId: string;
    profile: MetaBusinessDiscoveryProfileDTO;
  }): Promise<{ saved: boolean; businessId: string; postsSaved: number }> {
    const leadRes = await this.dbCtx.pool.query<{ business_id: string }>(
      `SELECT business_id FROM leads WHERE id = $1 LIMIT 1`,
      [params.leadId]
    );
    const bizId = leadRes.rows[0]?.business_id;
    if (!bizId) throw new Error('Lead not found.');

    const nowIso = new Date().toISOString();
    const profileUrl = `https://www.instagram.com/${encodeURIComponent(params.profile.username)}/`;

    await this.dbCtx.pool.query(
      `UPDATE businesses
       SET instagram_url = $2,
           website_url = COALESCE(NULLIF(website_url, ''), $3),
           updated_at = $4
       WHERE id = $1`,
      [bizId, profileUrl, params.profile.website, nowIso]
    );

    const profId = crypto.randomUUID();
    await this.dbCtx.pool.query(
      `INSERT INTO social_profiles (
         id, business_id, platform, handle, profile_url, display_name, bio_text,
         followers_count, posts_count, profile_image_url, website_link,
         verification_status, profile_availability, profile_verified_at, profile_verification_detail, fetched_at
       ) VALUES ($1,$2,'instagram',$3,$4,$5,$6,$7,$8,$9,$10,'verified_business','verified',$11,'Verified via Meta Business Discovery API',$11)
       ON CONFLICT (platform, handle) DO UPDATE SET
         business_id = EXCLUDED.business_id,
         profile_url = EXCLUDED.profile_url,
         display_name = COALESCE(EXCLUDED.display_name, social_profiles.display_name),
         bio_text = COALESCE(EXCLUDED.bio_text, social_profiles.bio_text),
         followers_count = EXCLUDED.followers_count,
         posts_count = EXCLUDED.posts_count,
         profile_image_url = COALESCE(EXCLUDED.profile_image_url, social_profiles.profile_image_url),
         website_link = COALESCE(EXCLUDED.website_link, social_profiles.website_link),
         verification_status = 'verified_business',
         profile_availability = 'verified',
         profile_verified_at = EXCLUDED.profile_verified_at,
         profile_verification_detail = EXCLUDED.profile_verification_detail,
         fetched_at = EXCLUDED.fetched_at`,
      [
        profId,
        bizId,
        params.profile.username.toLowerCase(),
        profileUrl,
        params.profile.name,
        params.profile.biography,
        params.profile.followersCount,
        params.profile.mediaCount,
        params.profile.profilePictureUrl,
        params.profile.website,
        nowIso,
      ]
    );

    let postsSaved = 0;
    for (const m of params.profile.media) {
      if (!m.permalink) continue;
      await this.dbCtx.pool.query(
        `INSERT INTO social_posts (
           id, business_id, platform, post_url, caption, published_at, media_type,
           post_type, fetched_at, verified_at, created_at
         ) VALUES ($1,$2,'instagram',$3,$4,$5,$6,$6,$7,$7,$7)
         ON CONFLICT (business_id, post_url) DO UPDATE SET
           caption = COALESCE(EXCLUDED.caption, social_posts.caption),
           published_at = COALESCE(EXCLUDED.published_at, social_posts.published_at),
           verified_at = EXCLUDED.verified_at`,
        [crypto.randomUUID(), bizId, m.permalink, m.caption, m.timestamp, m.mediaType ?? 'post', nowIso]
      );
      postsSaved += 1;
    }

    return { saved: true, businessId: bizId, postsSaved };
  }

  // =========================================================================
  // 7. Hashtag Search (Gated on Public Content Access + 30/7d Quota)
  // =========================================================================

  async getHashtagQuota(params: { workspaceId?: string; instagramAccountId?: string } = {}): Promise<MetaHashtagQuotaDTO> {
    const wsId = params.workspaceId ?? this.metaService.getConfig().workspaceId;
    const status = await this.metaService.getStatus(wsId);
    const igId = params.instagramAccountId ?? status.connectedAccounts[0]?.instagramAccountId ?? '';
    const windowStartIso = new Date(Date.now() - HASHTAG_WINDOW_MS).toISOString();

    if (!igId) {
      return { usedUnique: 0, limit: HASHTAG_QUOTA_LIMIT, remaining: HASHTAG_QUOTA_LIMIT, resetWindowDays: 7, recentTags: [] };
    }

    const res = await this.dbCtx.pool.query<{ hashtag_normalized: string }>(
      `SELECT hashtag_normalized FROM meta_hashtag_usage
       WHERE workspace_id = $1 AND instagram_account_id = $2 AND first_queried_at >= $3
       ORDER BY last_queried_at DESC`,
      [wsId, igId, windowStartIso]
    );
    const tags = res.rows.map((r) => r.hashtag_normalized);
    return {
      usedUnique: tags.length,
      limit: HASHTAG_QUOTA_LIMIT,
      remaining: Math.max(0, HASHTAG_QUOTA_LIMIT - tags.length),
      resetWindowDays: 7,
      recentTags: tags,
    };
  }

  async searchHashtag(params: {
    workspaceId?: string;
    instagramAccountId?: string;
    hashtag: string;
    tab?: 'recent' | 'top';
  }): Promise<MetaHashtagSearchResultDTO> {
    const { conn, accessToken, cfg, client } = await this.metaService.resolveServerExecutionContext(params);
    if (!cfg.publicContentAccessApproved) {
      throw new Error(
        'Hashtag Search requires Meta App Review approval for Instagram Public Content Access (set META_INSTAGRAM_PUBLIC_CONTENT_ACCESS=true once approved).'
      );
    }

    const normalized = params.hashtag.trim().replace(/^#/, '').toLowerCase();
    if (!/^[a-z0-9_]{1,50}$/.test(normalized)) {
      throw new Error(`Invalid hashtag "${params.hashtag}". Use letters, numbers, and underscores only.`);
    }

    const windowStartIso = new Date(Date.now() - HASHTAG_WINDOW_MS).toISOString();
    const existingRes = await this.dbCtx.pool.query<{ id: string; hashtag_id: string | null; first_queried_at: string }>(
      `SELECT id, hashtag_id, first_queried_at FROM meta_hashtag_usage
       WHERE workspace_id = $1 AND instagram_account_id = $2 AND hashtag_normalized = $3
       LIMIT 1`,
      [conn.workspaceId, conn.instagramAccountId, normalized]
    );
    const existingInWindow =
      existingRes.rows[0] && existingRes.rows[0].first_queried_at >= windowStartIso ? existingRes.rows[0] : null;

    const currentQuota = await this.getHashtagQuota({
      workspaceId: conn.workspaceId,
      instagramAccountId: conn.instagramAccountId,
    });

    if (!existingInWindow && currentQuota.usedUnique >= HASHTAG_QUOTA_LIMIT) {
      throw new Error(
        `Meta Hashtag Search limit reached: ${currentQuota.usedUnique}/${HASHTAG_QUOTA_LIMIT} unique hashtags used in the rolling 7-day window for @${conn.username ?? conn.instagramAccountId}.`
      );
    }

    const nowIso = new Date().toISOString();
    const tab = params.tab ?? 'recent';
    const edge = tab === 'top' ? 'top_media' : 'recent_media';

    try {
      const hashtagId =
        existingInWindow?.hashtag_id ??
        (await client.searchHashtagId({
          instagramAccountId: conn.instagramAccountId,
          accessToken,
          hashtag: normalized,
        }));
      if (!hashtagId) {
        throw new Error(`No Instagram hashtag ID found for #${normalized}.`);
      }

      const rawPosts = await client.getHashtagMedia({
        hashtagId,
        instagramAccountId: conn.instagramAccountId,
        accessToken,
        edge,
        limit: 15,
      });

      // Record/update rolling 7-day usage (does NOT reset first_queried_at if already within window!)
      if (existingInWindow) {
        await this.dbCtx.pool.query(
          `UPDATE meta_hashtag_usage SET hashtag_id = $2, last_queried_at = $3, query_count = query_count + 1 WHERE id = $1`,
          [existingInWindow.id, hashtagId, nowIso]
        );
      } else {
        await this.dbCtx.pool.query(
          `INSERT INTO meta_hashtag_usage (
             id, workspace_id, instagram_account_id, hashtag_normalized, hashtag_id, first_queried_at, last_queried_at, query_count
           ) VALUES ($1,$2,$3,$4,$5,$6,$6,1)
           ON CONFLICT (workspace_id, instagram_account_id, hashtag_normalized) DO UPDATE SET
             hashtag_id = EXCLUDED.hashtag_id,
             first_queried_at = EXCLUDED.first_queried_at,
             last_queried_at = EXCLUDED.last_queried_at,
             query_count = 1`,
          [crypto.randomUUID(), conn.workspaceId, conn.instagramAccountId, normalized, hashtagId, nowIso]
        );
      }

      const updatedQuota = await this.getHashtagQuota({
        workspaceId: conn.workspaceId,
        instagramAccountId: conn.instagramAccountId,
      });

      return {
        hashtag: normalized,
        hashtagId,
        tab,
        quota: updatedQuota,
        posts: rawPosts.map((p) => ({
          id: p.id,
          caption: p.caption ?? null,
          mediaType: p.media_type ?? null,
          permalink: p.permalink ?? null,
          timestamp: p.timestamp ?? null,
          likeCount: typeof p.like_count === 'number' ? p.like_count : null,
          commentsCount: typeof p.comments_count === 'number' ? p.comments_count : null,
        })),
      };
    } catch (err) {
      await this.metaService.handleServerAuthError(conn.workspaceId, conn.instagramAccountId, err);
      throw err;
    }
  }
}
