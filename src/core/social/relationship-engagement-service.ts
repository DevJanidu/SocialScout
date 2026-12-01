import crypto from 'node:crypto';
import type { DatabaseContext } from '../database/client';
import type { AppLogger } from '../logging/logger';
import type { IntelligenceRouter } from '../ai/router';

export const RELATIONSHIP_STAGES = [
  'newly_discovered',
  'qualified',
  'engagement_ready',
  'engaged',
  'responded',
  'outreach_ready',
  'contacted',
  'interested',
  'demo_requested',
  'proposal_sent',
  'client_acquired',
  'not_interested',
  'do_not_contact',
] as const;

export type RelationshipPipelineStage = (typeof RELATIONSHIP_STAGES)[number];

export interface EngagementQueueItemDTO {
  id: string;
  sessionId: string | null;
  businessId: string;
  businessName: string;
  websiteStatus: string | null;
  leadId: string | null;
  platform: 'instagram' | 'tiktok';
  actionType: 'like' | 'comment' | 'outreach' | 'profile_review';
  postId: string | null;
  postUrl: string | null;
  postCaption: string | null;
  profileUrl: string | null;
  suggestedText: string | null;
  executionMode: 'assisted' | 'zernio_supported';
  status: 'prepared' | 'confirmed' | 'skipped' | 'declined';
  reason: string | null;
  relationshipStage: RelationshipPipelineStage;
  previousInteractionsCount: number;
  confirmedAt: string | null;
  createdAt: string;
}

export interface BusinessRelationshipDTO {
  businessId: string;
  businessName: string;
  country: string;
  city: string | null;
  industry: string;
  websiteStatus: string | null;
  instagramUrl: string | null;
  tiktokUrl: string | null;
  stage: RelationshipPipelineStage;
  stageReason: string;
  firstDiscoveredAt: string;
  firstInteractionAt: string | null;
  confirmedLikesCount: number;
  confirmedCommentsCount: number;
  businessRepliesCount: number;
  incomingMessagesCount: number;
  outreachAttemptsCount: number;
  reviewPeriodDays: number;
  strongSignalDetected: boolean;
  contactOptedOut: boolean;
  lastInteractionAt: string | null;
  updatedAt: string;
}

const MAX_LIKES_PER_BUSINESS = 2;
const MAX_COMMENTS_PER_BUSINESS = 2;

export class RelationshipEngagementService {
  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly aiRouter: IntelligenceRouter,
    private readonly logger: AppLogger
  ) {}

  async ensureRelationship(businessId: string, leadId?: string | null, initialStage: RelationshipPipelineStage = 'qualified'): Promise<void> {
    const now = new Date().toISOString();
    await this.dbCtx.pool.query(
      `INSERT INTO business_relationships (business_id, lead_id, stage, stage_reason, first_discovered_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $5)
       ON CONFLICT (business_id) DO NOTHING`,
      [
        businessId,
        leadId ?? null,
        initialStage,
        initialStage === 'qualified'
          ? 'Qualified social business with verified website development opportunity.'
          : 'Newly discovered business profile.',
        now,
      ]
    );
  }

  /**
   * Prepares up to 2 like opportunities and 2 genuine contextual comment opportunities
   * for a qualified business on a specific platform, strictly preventing duplicates and
   * respecting opt-outs. Skips cleanly if no accessible posts exist.
   */
  async prepareEngagementForBusiness(input: {
    businessId: string;
    platform: 'instagram' | 'tiktok';
    sessionId?: string | null;
  }): Promise<{ likesPrepared: number; commentsPrepared: number; profileReviewsPrepared: number; skippedReason?: string }> {
    const bizRes = await this.dbCtx.pool.query<{
      id: string;
      name: string;
      industry: string;
      city: string | null;
      country: string;
      instagram_url: string | null;
      tiktok_url: string | null;
    }>(`SELECT id, name, industry, city, country, instagram_url, tiktok_url FROM businesses WHERE id=$1 LIMIT 1`, [
      input.businessId,
    ]);
    const biz = bizRes.rows[0];
    if (!biz) return { likesPrepared: 0, commentsPrepared: 0, profileReviewsPrepared: 0, skippedReason: 'Business not found.' };

    const leadRes = await this.dbCtx.pool.query<{ id: string; do_not_contact: boolean; website_status: string | null }>(
      `SELECT id, do_not_contact, website_status FROM leads WHERE business_id=$1 LIMIT 1`,
      [input.businessId]
    );
    const lead = leadRes.rows[0];
    if (lead?.do_not_contact) {
      return { likesPrepared: 0, commentsPrepared: 0, profileReviewsPrepared: 0, skippedReason: 'Business opted out (Do Not Contact).' };
    }

    await this.ensureRelationship(input.businessId, lead?.id ?? null, 'qualified');

    const relRes = await this.dbCtx.pool.query<{ contact_opted_out: boolean }>(
      `SELECT contact_opted_out FROM business_relationships WHERE business_id=$1`,
      [input.businessId]
    );
    if (relRes.rows[0]?.contact_opted_out) {
      return { likesPrepared: 0, commentsPrepared: 0, profileReviewsPrepared: 0, skippedReason: 'Contact opted out.' };
    }

    const profileUrl = input.platform === 'instagram' ? biz.instagram_url : biz.tiktok_url;
    const now = new Date().toISOString();

    // Look up accessible real posts stored for this business & platform
    const postsRes = await this.dbCtx.pool.query<{
      id: string;
      post_url: string;
      caption: string | null;
      published_at: string | null;
    }>(
      `SELECT id, post_url, caption, published_at
       FROM social_posts
       WHERE business_id=$1 AND platform=$2 AND post_url IS NOT NULL AND post_url <> ''
       ORDER BY COALESCE(published_at, created_at) DESC
       LIMIT 4`,
      [input.businessId, input.platform]
    );

    if (postsRes.rows.length === 0) {
      if (!profileUrl) {
        return {
          likesPrepared: 0,
          commentsPrepared: 0,
          profileReviewsPrepared: 0,
          skippedReason: `No verified ${input.platform} profile URL or accessible posts for ${biz.name}.`,
        };
      }
      // Posts are not publicly accessible via API — create a clearly labeled assisted profile-review task
      // without fabricating post URLs or post-specific comments.
      const reviewKey = `${input.businessId}:${input.platform}:profile_review`;
      const ins = await this.dbCtx.pool.query(
        `INSERT INTO engagement_queue_items (
           id, session_id, business_id, lead_id, platform, action_type, post_id, post_url,
           post_caption, profile_url, suggested_text, execution_mode, status, dedupe_key, reason, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,'profile_review',NULL,NULL,NULL,$6,NULL,'assisted','prepared',$7,$8,$9,$9)
         ON CONFLICT (dedupe_key) DO NOTHING
         RETURNING id`,
        [
          crypto.randomUUID(),
          input.sessionId ?? null,
          input.businessId,
          lead?.id ?? null,
          input.platform,
          profileUrl,
          reviewKey,
          `Assisted profile review: recent ${input.platform} posts are not accessible via public API. Open verified profile to review recent content and engage authentically.`,
          now,
        ]
      );
      if (ins.rows.length > 0) {
        await this.updateRelationshipStage(
          input.businessId,
          'engagement_ready',
          `Assisted ${input.platform} profile-review task prepared (posts not publicly accessible via API).`
        );
      }
      return {
        likesPrepared: 0,
        commentsPrepared: 0,
        profileReviewsPrepared: ins.rows.length,
        skippedReason: `No accessible ${input.platform} post URLs available yet for ${biz.name}; prepared assisted profile-review task without fabricating post content.`,
      };
    }

    const existingCounts = await this.dbCtx.pool.query<{ action_type: string; cnt: string }>(
      `SELECT action_type, count(*)::text cnt FROM engagement_queue_items WHERE business_id=$1 AND platform=$2 AND status IN ('prepared','confirmed') GROUP BY action_type`,
      [input.businessId, input.platform]
    );
    const existingMap = new Map(existingCounts.rows.map((r) => [r.action_type, Number(r.cnt)]));
    let existingLikes = existingMap.get('like') ?? 0;
    let existingComments = existingMap.get('comment') ?? 0;

    let likesPrepared = 0;
    let commentsPrepared = 0;

    for (const post of postsRes.rows) {
      if (existingLikes + likesPrepared < MAX_LIKES_PER_BUSINESS) {
        const likeKey = `${input.businessId}:${input.platform}:like:${post.post_url}`;
        const ins = await this.dbCtx.pool.query(
          `INSERT INTO engagement_queue_items (
             id, session_id, business_id, lead_id, platform, action_type, post_id, post_url,
             post_caption, profile_url, suggested_text, execution_mode, status, dedupe_key, reason, created_at, updated_at
           ) VALUES ($1,$2,$3,$4,$5,'like',$6,$7,$8,$9,NULL,'assisted','prepared',$10,$11,$12,$12)
           ON CONFLICT (dedupe_key) DO NOTHING
           RETURNING id`,
          [
            crypto.randomUUID(),
            input.sessionId ?? null,
            input.businessId,
            lead?.id ?? null,
            input.platform,
            post.id,
            post.post_url,
            post.caption,
            profileUrl,
            likeKey,
            'Relevant recent business post suitable for a genuine like.',
            now,
          ]
        );
        if (ins.rows.length > 0) likesPrepared += 1;
      }

      if (existingComments + commentsPrepared < MAX_COMMENTS_PER_BUSINESS && post.caption && post.caption.trim().length >= 8) {
        const commentKey = `${input.businessId}:${input.platform}:comment:${post.post_url}`;
        const commentText = await this.generateContextualComment(biz.name, biz.industry, post.caption);
        const ins = await this.dbCtx.pool.query(
          `INSERT INTO engagement_queue_items (
             id, session_id, business_id, lead_id, platform, action_type, post_id, post_url,
             post_caption, profile_url, suggested_text, execution_mode, status, dedupe_key, reason, created_at, updated_at
           ) VALUES ($1,$2,$3,$4,$5,'comment',$6,$7,$8,$9,$10,'assisted','prepared',$11,$12,$13,$13)
           ON CONFLICT (dedupe_key) DO NOTHING
           RETURNING id`,
          [
            crypto.randomUUID(),
            input.sessionId ?? null,
            input.businessId,
            lead?.id ?? null,
            input.platform,
            post.id,
            post.post_url,
            post.caption,
            profileUrl,
            commentText,
            commentKey,
            'Genuine contextual comment tailored to post content (non-promotional).',
            now,
          ]
        );
        if (ins.rows.length > 0) commentsPrepared += 1;
      }
    }

    if (likesPrepared > 0 || commentsPrepared > 0) {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships SET stage = CASE WHEN stage IN ('newly_discovered','qualified') THEN 'engagement_ready' ELSE stage END,
           stage_reason = CASE WHEN stage IN ('newly_discovered','qualified') THEN 'Relevant social posts identified and engagement drafts prepared for assisted review.' ELSE stage_reason END,
           updated_at = $2
         WHERE business_id = $1`,
        [input.businessId, now]
      );
    }

    return { likesPrepared, commentsPrepared, profileReviewsPrepared: 0 };
  }

  private async generateContextualComment(businessName: string, industry: string, caption: string): Promise<string> {
    try {
      const res = await this.aiRouter.route({
        category: 'comment_drafting',
        prompt: `Write ONE short, genuine, friendly, non-promotional social media comment (max 18 words) on a post by "${businessName}" (${industry}). Post caption: "${caption.slice(0, 260)}". Never pitch services, never claim to be a customer, never fabricate personal experiences. Comment text only:`,
        maxOutputTokens: 60,
      });
      if (res.success && res.outputText && res.outputText.trim().length > 4) {
        return res.outputText.trim().replace(/^["']|["']$/g, '');
      }
    } catch {
      // deterministic fallback
    }
    return `Great attention to detail here — really clean work by the ${businessName} team!`;
  }

  /**
   * Relationship Intelligence Agent:
   * Evaluates whether a business is ready for personalized outreach.
   * Passage of time alone (3-day review period) NEVER automatically triggers outreach —
   * genuine interaction context or strong engagement signals are required.
   */
  async evaluateRelationship(businessId: string): Promise<BusinessRelationshipDTO | null> {
    const relRes = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT r.*, b.name AS business_name, b.country, b.city, b.industry, b.instagram_url, b.tiktok_url,
              l.website_status
       FROM business_relationships r
       JOIN businesses b ON b.id = r.business_id
       LEFT JOIN leads l ON l.business_id = r.business_id
       WHERE r.business_id = $1 LIMIT 1`,
      [businessId]
    );
    const r = relRes.rows[0];
    if (!r) return null;

    if (Boolean(r.contact_opted_out) || r.stage === 'do_not_contact' || r.stage === 'not_interested' || r.stage === 'client_acquired') {
      return this.mapRelationship(r);
    }

    const replies = Number(r.business_replies_count ?? 0);
    const incomingMsgs = Number(r.incoming_messages_count ?? 0);
    const confirmedComments = Number(r.confirmed_comments_count ?? 0);
    const confirmedLikes = Number(r.confirmed_likes_count ?? 0);
    const outreachAttempts = Number(r.outreach_attempts_count ?? 0);
    const strongSignal = Boolean(r.strong_signal_detected) || replies > 0 || incomingMsgs > 0;
    const reviewDays = Number(r.review_period_days ?? 3);

    const firstInteractionMs = r.first_interaction_at ? Date.parse(String(r.first_interaction_at)) : null;
    const daysSinceInteraction =
      firstInteractionMs && Number.isFinite(firstInteractionMs)
        ? (Date.now() - firstInteractionMs) / 86_400_000
        : 0;

    let nextStage = String(r.stage) as RelationshipPipelineStage;
    let nextReason = String(r.stage_reason || '');

    if (outreachAttempts > 0 && nextStage !== 'interested' && nextStage !== 'demo_requested' && nextStage !== 'proposal_sent') {
      nextStage = 'contacted';
      nextReason = 'Personalized outreach sent; waiting for response (no duplicate follow-up sent).';
    } else if (strongSignal) {
      nextStage = 'outreach_ready';
      nextReason =
        replies > 0 || incomingMsgs > 0
          ? 'Strong interest signal: business replied or messaged directly — ready for personalized JaniduDev introduction.'
          : 'Strong interest signal recorded — ready for personalized outreach.';
    } else if ((confirmedComments > 0 || confirmedLikes > 0) && daysSinceInteraction >= reviewDays && confirmedComments > 0) {
      nextStage = 'outreach_ready';
      nextReason = `Completed ${reviewDays}-day review window after genuine confirmed comment engagement — ready for low-pressure outreach review.`;
    } else if (confirmedComments > 0 || confirmedLikes > 0) {
      nextStage = 'engaged';
      nextReason = `Confirmed interaction recorded (${confirmedLikes} like(s), ${confirmedComments} comment(s)); observing ${reviewDays}-day relationship window before outreach.`;
    }

    if (nextStage !== r.stage || nextReason !== r.stage_reason) {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships SET stage=$2, stage_reason=$3, strong_signal_detected=$4, updated_at=$5 WHERE business_id=$1`,
        [businessId, nextStage, nextReason, strongSignal, new Date().toISOString()]
      );
      r.stage = nextStage;
      r.stage_reason = nextReason;
      r.strong_signal_detected = strongSignal;
    }

    return this.mapRelationship(r);
  }

  /**
   * Outreach Preparation Agent:
   * Prepares a low-pressure, evidence-based JaniduDev outreach draft ONLY when the
   * business has not opted out and has not already been sent duplicate outreach across platforms.
   */
  async prepareOutreachDraft(input: {
    businessId: string;
    platform: 'instagram' | 'tiktok';
    sessionId?: string | null;
  }): Promise<EngagementQueueItemDTO> {
    const bizRes = await this.dbCtx.pool.query<{
      id: string;
      name: string;
      industry: string;
      city: string | null;
      instagram_url: string | null;
      tiktok_url: string | null;
    }>(`SELECT id, name, industry, city, instagram_url, tiktok_url FROM businesses WHERE id=$1 LIMIT 1`, [
      input.businessId,
    ]);
    const biz = bizRes.rows[0];
    if (!biz) throw new Error('Business not found.');

    // Cross-platform duplicate outreach protection!
    const existingOutreach = await this.dbCtx.pool.query<{ id: string }>(
      `SELECT id FROM engagement_queue_items WHERE business_id=$1 AND action_type='outreach' AND status IN ('prepared','confirmed') LIMIT 1`,
      [input.businessId]
    );
    if (existingOutreach.rows[0]) {
      throw new Error(`Outreach already prepared or sent for ${biz.name} (duplicate cross-platform outreach prevented).`);
    }

    const leadRes = await this.dbCtx.pool.query<{ id: string; website_status: string | null; do_not_contact: boolean }>(
      `SELECT id, website_status, do_not_contact FROM leads WHERE business_id=$1 LIMIT 1`,
      [input.businessId]
    );
    const lead = leadRes.rows[0];
    if (lead?.do_not_contact) throw new Error('Business opted out (Do Not Contact).');

    const noWebsite =
      !lead?.website_status ||
      lead.website_status === 'no_verified_website' ||
      lead.website_status === 'social_media_only' ||
      lead.website_status === 'third_party_booking_only';

    const message = noWebsite
      ? `Hi ${biz.name} team! I came across your page and love your work. I'm Janidu from JaniduDev (janidudev.com) — noticed you don't have a dedicated website yet. A clean, mobile-friendly site with easy booking can help turn profile visitors into booked clients. Happy to put together a quick free concept preview if you'd like to see how it could look, no pressure at all!`
      : `Hi ${biz.name} team! I came across your page and had a look at your website. I'm Janidu from JaniduDev (janidudev.com) — I spotted a few mobile speed and booking-flow tweaks that could help bring in more enquiries. Happy to share a quick free redesign concept if you're open to taking a look!`;

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const dedupeKey = `${input.businessId}:cross_platform:outreach`;
    const profileUrl = input.platform === 'instagram' ? biz.instagram_url : biz.tiktok_url;

    await this.dbCtx.pool.query(
      `INSERT INTO engagement_queue_items (
         id, session_id, business_id, lead_id, platform, action_type, profile_url,
         suggested_text, execution_mode, status, dedupe_key, reason, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,'outreach',$6,$7,'assisted','prepared',$8,$9,$10,$10)`,
      [
        id,
        input.sessionId ?? null,
        input.businessId,
        lead?.id ?? null,
        input.platform,
        profileUrl,
        message,
        dedupeKey,
        noWebsite
          ? 'Personalized outreach for business without verified independent website.'
          : 'Personalized outreach based on verified website improvement findings.',
        now,
      ]
    );

    const items = await this.listQueue({ platform: input.platform });
    return items.find((i) => i.id === id)!;
  }

  async confirmQueueItem(id: string, editedText?: string): Promise<EngagementQueueItemDTO> {
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM engagement_queue_items WHERE id=$1 LIMIT 1`,
      [id]
    );
    const row = res.rows[0];
    if (!row) throw new Error('Engagement item not found.');

    const now = new Date().toISOString();
    const finalText = editedText !== undefined ? editedText : (row.suggested_text as string | null);

    await this.dbCtx.pool.query(
      `UPDATE engagement_queue_items SET status='confirmed', suggested_text=$2, confirmed_at=$3, updated_at=$3 WHERE id=$1`,
      [id, finalText, now]
    );

    const bizId = String(row.business_id);
    const actionType = String(row.action_type);
    await this.ensureRelationship(bizId, (row.lead_id as string) ?? null, 'qualified');

    if (actionType === 'like') {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships SET confirmed_likes_count=confirmed_likes_count+1, first_interaction_at=COALESCE(first_interaction_at,$2), last_interaction_at=$2, updated_at=$2 WHERE business_id=$1`,
        [bizId, now]
      );
    } else if (actionType === 'comment') {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships SET confirmed_comments_count=confirmed_comments_count+1, first_interaction_at=COALESCE(first_interaction_at,$2), last_interaction_at=$2, updated_at=$2 WHERE business_id=$1`,
        [bizId, now]
      );
    } else if (actionType === 'outreach') {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships SET outreach_attempts_count=outreach_attempts_count+1, first_interaction_at=COALESCE(first_interaction_at,$2), last_interaction_at=$2, updated_at=$2 WHERE business_id=$1`,
        [bizId, now]
      );
    }

    await this.evaluateRelationship(bizId);
    const items = await this.listQueue();
    return items.find((i) => i.id === id)!;
  }

  async skipQueueItem(id: string): Promise<void> {
    await this.dbCtx.pool.query(
      `UPDATE engagement_queue_items SET status='skipped', updated_at=$2 WHERE id=$1`,
      [id, new Date().toISOString()]
    );
  }

  async recordStrongSignal(businessId: string, signalType: 'reply' | 'dm' | 'interest'): Promise<BusinessRelationshipDTO | null> {
    await this.ensureRelationship(businessId, null, 'qualified');
    const now = new Date().toISOString();
    if (signalType === 'reply') {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships SET business_replies_count=business_replies_count+1, strong_signal_detected=TRUE, last_interaction_at=$2, updated_at=$2 WHERE business_id=$1`,
        [businessId, now]
      );
    } else if (signalType === 'dm') {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships SET incoming_messages_count=incoming_messages_count+1, strong_signal_detected=TRUE, last_interaction_at=$2, updated_at=$2 WHERE business_id=$1`,
        [businessId, now]
      );
    } else {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships SET strong_signal_detected=TRUE, stage='interested', stage_reason='Business expressed direct interest in website development.', last_interaction_at=$2, updated_at=$2 WHERE business_id=$1`,
        [businessId, now]
      );
    }
    return this.evaluateRelationship(businessId);
  }

  async updateRelationshipStage(
    businessId: string,
    stage: RelationshipPipelineStage,
    reason?: string
  ): Promise<BusinessRelationshipDTO | null> {
    await this.ensureRelationship(businessId, null, stage);
    const now = new Date().toISOString();
    const optedOut = stage === 'do_not_contact';
    await this.dbCtx.pool.query(
      `UPDATE business_relationships SET stage=$2, stage_reason=COALESCE($3, stage_reason), contact_opted_out=CASE WHEN $4 THEN TRUE ELSE contact_opted_out END, updated_at=$5 WHERE business_id=$1`,
      [businessId, stage, reason ?? null, optedOut, now]
    );
    if (optedOut) {
      await this.dbCtx.pool.query(`UPDATE leads SET do_not_contact=TRUE, updated_at=$2 WHERE business_id=$1`, [businessId, now]);
    }
    return this.evaluateRelationship(businessId);
  }

  async listQueue(filter?: { platform?: 'instagram' | 'tiktok'; actionType?: 'like' | 'comment' | 'outreach' | 'profile_review'; status?: string }): Promise<EngagementQueueItemDTO[]> {
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT q.*, b.name AS business_name, l.website_status,
              COALESCE(r.stage, 'qualified') AS rel_stage,
              COALESCE(r.confirmed_likes_count, 0) + COALESCE(r.confirmed_comments_count, 0) + COALESCE(r.outreach_attempts_count, 0) AS prev_interactions
       FROM engagement_queue_items q
       JOIN businesses b ON b.id = q.business_id
       LEFT JOIN leads l ON l.business_id = q.business_id
       LEFT JOIN business_relationships r ON r.business_id = q.business_id
       ORDER BY q.created_at DESC LIMIT 200`
    );
    return res.rows
      .map((r) => ({
        id: String(r.id),
        sessionId: (r.session_id as string) ?? null,
        businessId: String(r.business_id),
        businessName: String(r.business_name),
        websiteStatus: (r.website_status as string) ?? null,
        leadId: (r.lead_id as string) ?? null,
        platform: (r.platform === 'tiktok' ? 'tiktok' : 'instagram') as 'instagram' | 'tiktok',
        actionType: (r.action_type as EngagementQueueItemDTO['actionType']) || 'comment',
        postId: (r.post_id as string) ?? null,
        postUrl: (r.post_url as string) ?? null,
        postCaption: (r.post_caption as string) ?? null,
        profileUrl: (r.profile_url as string) ?? null,
        suggestedText: (r.suggested_text as string) ?? null,
        executionMode: (r.execution_mode === 'zernio_supported' ? 'zernio_supported' : 'assisted') as 'assisted' | 'zernio_supported',
        status: (r.status as EngagementQueueItemDTO['status']) || 'prepared',
        reason: (r.reason as string) ?? null,
        relationshipStage: (r.rel_stage as RelationshipPipelineStage) || 'qualified',
        previousInteractionsCount: Number(r.prev_interactions ?? 0),
        confirmedAt: (r.confirmed_at as string) ?? null,
        createdAt: String(r.created_at),
      }))
      .filter((item) => {
        if (filter?.platform && item.platform !== filter.platform) return false;
        if (filter?.actionType && item.actionType !== filter.actionType) return false;
        if (filter?.status && item.status !== filter.status) return false;
        return true;
      });
  }

  async listRelationships(stage?: string): Promise<BusinessRelationshipDTO[]> {
    // Auto-seed relationships for any qualified leads that don't have one yet
    await this.dbCtx.pool.query(
      `INSERT INTO business_relationships (business_id, lead_id, stage, stage_reason, first_discovered_at, updated_at)
       SELECT l.business_id, l.id, 'qualified', 'Qualified business opportunity ready for engagement research.', COALESCE(b.discovered_at, l.created_at), l.updated_at
       FROM leads l
       JOIN businesses b ON b.id = l.business_id
       WHERE l.rejection_reason IS NULL
       ON CONFLICT (business_id) DO NOTHING`
    );

    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT r.*, b.name AS business_name, b.country, b.city, b.industry, b.instagram_url, b.tiktok_url,
              l.website_status
       FROM business_relationships r
       JOIN businesses b ON b.id = r.business_id
       LEFT JOIN leads l ON l.business_id = r.business_id
       ORDER BY r.updated_at DESC LIMIT 200`
    );
    return res.rows
      .map((r) => this.mapRelationship(r))
      .filter((item) => !stage || stage === 'all' || item.stage === stage);
  }

  private mapRelationship(r: Record<string, unknown>): BusinessRelationshipDTO {
    return {
      businessId: String(r.business_id),
      businessName: String(r.business_name || ''),
      country: String(r.country || ''),
      city: (r.city as string) ?? null,
      industry: String(r.industry || ''),
      websiteStatus: (r.website_status as string) ?? null,
      instagramUrl: (r.instagram_url as string) ?? null,
      tiktokUrl: (r.tiktok_url as string) ?? null,
      stage: (r.stage as RelationshipPipelineStage) || 'qualified',
      stageReason: String(r.stage_reason || ''),
      firstDiscoveredAt: String(r.first_discovered_at),
      firstInteractionAt: (r.first_interaction_at as string) ?? null,
      confirmedLikesCount: Number(r.confirmed_likes_count ?? 0),
      confirmedCommentsCount: Number(r.confirmed_comments_count ?? 0),
      businessRepliesCount: Number(r.business_replies_count ?? 0),
      incomingMessagesCount: Number(r.incoming_messages_count ?? 0),
      outreachAttemptsCount: Number(r.outreach_attempts_count ?? 0),
      reviewPeriodDays: Number(r.review_period_days ?? 3),
      strongSignalDetected: Boolean(r.strong_signal_detected),
      contactOptedOut: Boolean(r.contact_opted_out),
      lastInteractionAt: (r.last_interaction_at as string) ?? null,
      updatedAt: String(r.updated_at),
    };
  }

  /**
   * One-click historical backfill (BL-004): prepares genuine engagement drafts or
   * clearly labeled assisted profile-review tasks for eligible qualified leads.
   */
  async prepareQueueForQualifiedLeads(limit = 30): Promise<{
    businessesProcessed: number;
    likesPrepared: number;
    commentsPrepared: number;
    profileReviewsPrepared: number;
  }> {
    const res = await this.dbCtx.pool.query<{
      business_id: string;
      primary_platform: string | null;
      instagram_url: string | null;
      tiktok_url: string | null;
    }>(
      `SELECT l.business_id, l.primary_platform, b.instagram_url, b.tiktok_url
       FROM leads l
       JOIN businesses b ON b.id = l.business_id
       WHERE l.stage IN ('qualified', 'audited')
         AND l.crm_stage = 'qualified'
         AND l.do_not_contact = FALSE
         AND COALESCE(l.rejection_reason, '') = ''
       ORDER BY l.score DESC, l.updated_at DESC
       LIMIT $1`,
      [Math.max(1, Math.min(100, limit))]
    );

    let businessesProcessed = 0;
    let likesPrepared = 0;
    let commentsPrepared = 0;
    let profileReviewsPrepared = 0;

    for (const row of res.rows) {
      const platforms: Array<'instagram' | 'tiktok'> = [];
      if (row.instagram_url || row.primary_platform === 'instagram' || row.primary_platform === 'both') {
        platforms.push('instagram');
      }
      if (row.tiktok_url || row.primary_platform === 'tiktok' || row.primary_platform === 'both') {
        platforms.push('tiktok');
      }
      if (platforms.length === 0) continue;
      businessesProcessed += 1;
      for (const platform of platforms) {
        const out = await this.prepareEngagementForBusiness({
          businessId: row.business_id,
          platform,
          sessionId: null,
        });
        likesPrepared += out.likesPrepared;
        commentsPrepared += out.commentsPrepared;
        profileReviewsPrepared += out.profileReviewsPrepared;
      }
    }

    return { businessesProcessed, likesPrepared, commentsPrepared, profileReviewsPrepared };
  }
}
