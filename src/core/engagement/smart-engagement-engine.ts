import crypto from 'node:crypto';
import type { SocialPlatform } from '../../shared/constants/domain';
import type { FreeIntelligenceService } from '../ai/free-intelligence-service';
import { PlatformAdapterRegistry } from '../social/platform-adapter';

export interface CandidateSocialPost {
  canonicalPostId: string;
  platform: 'instagram' | 'tiktok';
  postUrl: string;
  caption: string;
  description?: string | null;
  publishedAt: string;
  contentCategory?: string | null;
  mediaPreviewUrl?: string | null;
  mediaType?: 'image' | 'video' | 'carousel' | 'reel' | 'unknown';
  likesCount?: number | null;
  commentsCount?: number | null;
}

export interface QualifiedBusinessForEngagement {
  businessId: string;
  leadId: string;
  businessName: string;
  handle: string;
  industry: string;
  city: string | null;
  country: string;
  qualificationScore: number;
  platform: 'instagram' | 'tiktok';
  declinedCommunication?: boolean;
}

export interface SelectedPostResult {
  post: CandidateSocialPost;
  relevanceScore: number;
  selectionReason: string;
  supportingEvidence: string[];
}

export type EngagementExecutionMethod = 'official_api' | 'user_assisted';
export type EngagementVerificationMethod = 'api_verified' | 'user_confirmed' | 'unverified';
export type EngagementQueueStatus =
  | 'draft'
  | 'approved'
  | 'rejected'
  | 'skipped'
  | 'user_completed'
  | 'api_completed';

export interface PreparedEngagementItem {
  id: string;
  businessId: string;
  leadId: string;
  businessName: string;
  businessHandle: string;
  businessLocation: string;
  qualificationScore: number;
  platform: 'instagram' | 'tiktok';
  canonicalPostId: string;
  verifiedPostUrl: string;
  postCaption: string;
  postPreviewUrl: string | null;
  selectionReason: string;
  supportingEvidence: string[];
  draftComment: string;
  approvedComment: string | null;
  status: EngagementQueueStatus;
  executionMethod: EngagementExecutionMethod;
  verificationMethod: EngagementVerificationMethod;
  approvedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  aiTokensUsed: number;
}

export interface InteractionHistoryEntry {
  id: string;
  businessId: string;
  leadId: string;
  platform: SocialPlatform;
  canonicalPostId: string;
  draftComment: string;
  approvedComment: string | null;
  approvalTimestamp: string | null;
  executionMethod: EngagementExecutionMethod;
  executionStatus: EngagementQueueStatus;
  verificationMethod: EngagementVerificationMethod;
  interactionTimestamp: string;
  subsequentBusinessResponse: string | null;
  acquisitionOutcome: 'none' | 'replied' | 'interested' | 'booked' | 'declined';
}

const GENERIC_SPAM_PATTERNS: RegExp[] = [
  /^(nice|great|awesome|amazing|cool|love this|so good|beautiful|fire|wow)[\s!.]*$/i,
  /\bi visited\b|\bwhen i went\b|\bi came here\b|\bmy favorite place to buy\b|\bi tried your\b/i,
  /\bi build websites\b|\bneed a website\b|\bdm me for\b|\bcheck out my portfolio\b|\bweb design services\b|\bfree quote\b/i,
];

const MEANINGFUL_POST_KEYWORDS = [
  'transformation',
  'before',
  'after',
  'booking',
  'appointment',
  'new',
  'launch',
  'menu',
  'treatment',
  'facial',
  'balayage',
  'color',
  'craft',
  'behind the scenes',
  'team',
  'studio',
  'hours',
  'client',
  'tip',
  'routine',
  'technique',
  'service',
  'custom',
  'handmade',
  'seasonal',
];

function isVerifiedSocialPostUrl(platform: 'instagram' | 'tiktok', url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (platform === 'instagram') {
      return host === 'instagram.com' || host.endsWith('.instagram.com');
    }
    return host === 'tiktok.com' || host.endsWith('.tiktok.com');
  } catch {
    return false;
  }
}

function tokenizeNormalized(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);
}

/**
 * Computes combined unigram Jaccard + bigram overlap similarity in [0, 1]
 * to prevent repeated comment templates across posts and businesses.
 */
export function computeCommentSimilarity(a: string, b: string): number {
  const normA = a.trim().toLowerCase().replace(/\s+/g, ' ');
  const normB = b.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const tokensA = tokenizeNormalized(normA);
  const tokensB = tokenizeNormalized(normB);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersect = 0;
  for (const t of setA) {
    if (setB.has(t)) intersect += 1;
  }
  const union = new Set([...setA, ...setB]).size;
  const jaccard = union > 0 ? intersect / union : 0;

  const bigramsA = new Set<string>();
  const bigramsB = new Set<string>();
  for (let i = 0; i < tokensA.length - 1; i++) bigramsA.add(`${tokensA[i]} ${tokensA[i + 1]}`);
  for (let i = 0; i < tokensB.length - 1; i++) bigramsB.add(`${tokensB[i]} ${tokensB[i + 1]}`);

  let biIntersect = 0;
  for (const bg of bigramsA) {
    if (bigramsB.has(bg)) biIntersect += 1;
  }
  const biUnion = new Set([...bigramsA, ...bigramsB]).size;
  const bigramSim = biUnion > 0 ? biIntersect / biUnion : jaccard;

  return Math.round((jaccard * 0.6 + bigramSim * 0.4) * 1000) / 1000;
}

export function validateCommentQuality(
  comment: string,
  existingComments: string[]
): { ok: boolean; reason?: string; maxSimilarity: number } {
  const cleaned = comment.trim();
  if (cleaned.length < 16) {
    return { ok: false, reason: 'Comment is too short or generic.', maxSimilarity: 0 };
  }
  const wordCount = cleaned.split(/\s+/).length;
  if (wordCount > 36) {
    return { ok: false, reason: 'Comment is too long; keep it concise and natural.', maxSimilarity: 0 };
  }
  for (const pattern of GENERIC_SPAM_PATTERNS) {
    if (pattern.test(cleaned)) {
      return {
        ok: false,
        reason: 'Comment matched a generic compliment, fabricated customer claim, or sales pitch pattern.',
        maxSimilarity: 0,
      };
    }
  }
  let maxSim = 0;
  for (const prev of existingComments) {
    const sim = computeCommentSimilarity(cleaned, prev);
    if (sim > maxSim) maxSim = sim;
  }
  if (maxSim >= 0.55) {
    return {
      ok: false,
      reason: `Comment is too similar (${Math.round(maxSim * 100)}%) to an existing draft or sent comment.`,
      maxSimilarity: maxSim,
    };
  }
  return { ok: true, maxSimilarity: maxSim };
}

/**
 * Selects up to TWO meaningful, relevant recent posts per qualified business.
 * Prefers business-relevant content over raw viral engagement counts.
 * Never fabricates posts when 0 or 1 suitable post exists.
 */
export function selectRelevantPostsForBusiness(
  business: QualifiedBusinessForEngagement,
  posts: CandidateSocialPost[],
  processedPostIds: Set<string>,
  nowMs = Date.now()
): { selected: SelectedPostResult[]; skippedReasons: string[] } {
  if (business.declinedCommunication) {
    return {
      selected: [],
      skippedReasons: ['Business previously declined communication; engagement permanently blocked.'],
    };
  }

  const skippedReasons: string[] = [];
  const scored: SelectedPostResult[] = [];
  const seenCanonical = new Set<string>();

  for (const post of posts) {
    const canonical = post.canonicalPostId.trim();
    if (!canonical || seenCanonical.has(canonical)) {
      skippedReasons.push(`Duplicate or missing canonical post ID (${canonical || 'empty'}).`);
      continue;
    }
    seenCanonical.add(canonical);

    if (processedPostIds.has(canonical)) {
      skippedReasons.push(`Post ${canonical} was already processed in interaction history.`);
      continue;
    }
    if (!isVerifiedSocialPostUrl(post.platform, post.postUrl)) {
      skippedReasons.push(`Post ${canonical} lacks a verified ${post.platform} URL.`);
      continue;
    }

    const combinedText = `${post.caption ?? ''} ${post.description ?? ''}`.trim();
    if (combinedText.length < 15) {
      skippedReasons.push(`Post ${canonical} has insufficient caption/description context.`);
      continue;
    }

    const publishedMs = Date.parse(post.publishedAt);
    const ageDays = Number.isFinite(publishedMs)
      ? Math.max(0, (nowMs - publishedMs) / (24 * 60 * 60 * 1000))
      : 90;

    if (ageDays > 120) {
      skippedReasons.push(`Post ${canonical} is older than 120 days (${Math.round(ageDays)}d).`);
      continue;
    }

    const lower = combinedText.toLowerCase();
    const matchedKeywords = MEANINGFUL_POST_KEYWORDS.filter((kw) => lower.includes(kw));
    const industryTokens = tokenizeNormalized(business.industry);
    const industryMatches = industryTokens.filter((tok) => lower.includes(tok));

    // Meaningful relevance weighted heavily over raw likes/views
    let relevanceScore = 30;
    const evidence: string[] = [];

    if (matchedKeywords.length > 0) {
      relevanceScore += Math.min(35, matchedKeywords.length * 12);
      evidence.push(`Business-craft cues: ${matchedKeywords.slice(0, 3).join(', ')}`);
    }
    if (industryMatches.length > 0) {
      relevanceScore += Math.min(18, industryMatches.length * 9);
      evidence.push(`Matches industry (${business.industry})`);
    }
    if (combinedText.length >= 60) {
      relevanceScore += 12;
      evidence.push('Detailed caption context available');
    }
    if (ageDays <= 14) {
      relevanceScore += 15;
      evidence.push(`Recent post (${Math.round(ageDays)}d ago)`);
    } else if (ageDays <= 45) {
      relevanceScore += 8;
      evidence.push(`Active timeframe (${Math.round(ageDays)}d ago)`);
    }
    if (post.contentCategory) {
      relevanceScore += 5;
      evidence.push(`Category: ${post.contentCategory}`);
    }
    // Small tie-breaker only for public engagement metadata so viral memes don't beat meaningful work
    if ((post.commentsCount ?? 0) > 0 && (post.commentsCount ?? 0) <= 200) {
      relevanceScore += 3;
    }

    // Penalize pure repost / giveaway / tag-3-friends posts
    if (/giveaway|tag 3 friends|repost to win|follow \+ like/i.test(lower)) {
      relevanceScore -= 30;
      evidence.push('Deprioritized giveaway/repost format');
    }

    if (relevanceScore < 40) {
      skippedReasons.push(`Post ${canonical} scored low on business relevance (${relevanceScore}).`);
      continue;
    }

    const reason =
      evidence.length > 0
        ? `Selected for high relevance (${relevanceScore}): ${evidence.slice(0, 3).join('; ')}.`
        : `Selected for recent business-relevant caption (${relevanceScore}).`;

    scored.push({
      post,
      relevanceScore,
      selectionReason: reason,
      supportingEvidence: evidence,
    });
  }

  scored.sort((a, b) => b.relevanceScore - a.relevanceScore);
  return {
    selected: scored.slice(0, 2),
    skippedReasons,
  };
}

/**
 * Orchestrates post selection, FreeLLMAPI-only personalized comment drafting,
 * duplicate/similarity blocking, approval workflow, permission-aware execution,
 * and permanent interaction history.
 */
export class SmartEngagementEngine {
  private readonly items = new Map<string, PreparedEngagementItem>();
  private readonly history: InteractionHistoryEntry[] = [];
  private readonly processedPostIds = new Set<string>();
  private readonly declinedBusinessIds = new Set<string>();
  private readonly adapterRegistry = new PlatformAdapterRegistry();

  constructor(private readonly intelligence: FreeIntelligenceService) {}

  markBusinessDeclined(businessId: string): void {
    this.declinedBusinessIds.add(businessId);
  }

  isBusinessDeclined(businessId: string): boolean {
    return this.declinedBusinessIds.has(businessId);
  }

  listItems(): PreparedEngagementItem[] {
    return Array.from(this.items.values());
  }

  listHistory(businessId?: string): InteractionHistoryEntry[] {
    return businessId
      ? this.history.filter((h) => h.businessId === businessId)
      : [...this.history];
  }

  private getExistingCommentCorpus(): string[] {
    const out: string[] = [];
    for (const item of this.items.values()) {
      out.push(item.approvedComment ?? item.draftComment);
    }
    for (const h of this.history) {
      out.push(h.approvedComment ?? h.draftComment);
    }
    return out;
  }

  async prepareEngagementForBusiness(
    business: QualifiedBusinessForEngagement,
    availablePosts: CandidateSocialPost[]
  ): Promise<{
    prepared: PreparedEngagementItem[];
    skippedReasons: string[];
    postponedAiUnavailable: boolean;
  }> {
    const effectiveBusiness: QualifiedBusinessForEngagement = {
      ...business,
      declinedCommunication:
        business.declinedCommunication || this.declinedBusinessIds.has(business.businessId),
    };

    const { selected, skippedReasons } = selectRelevantPostsForBusiness(
      effectiveBusiness,
      availablePosts,
      this.processedPostIds
    );

    if (selected.length === 0) {
      return { prepared: [], skippedReasons, postponedAiUnavailable: false };
    }

    const prepared: PreparedEngagementItem[] = [];
    const corpus = this.getExistingCommentCorpus();
    let postponedAiUnavailable = false;
    const location = [business.city, business.country].filter(Boolean).join(', ');
    const adapterCaps = this.adapterRegistry.get(business.platform).getCapabilities();

    for (const sel of selected) {
      const postContext = [sel.post.caption, sel.post.description]
        .filter(Boolean)
        .join(' — ')
        .slice(0, 320);

      const aiRes = await this.intelligence.draftGenuineEngagement({
        businessName: business.businessName,
        industry: business.industry,
        location,
        platform: business.platform,
        postContext,
      });

      if (aiRes.postponed) {
        postponedAiUnavailable = true;
        skippedReasons.push(
          `Post ${sel.post.canonicalPostId} postponed because FreeLLMAPI is temporarily unavailable.`
        );
        continue;
      }

      if (!aiRes.ok || !aiRes.data || !aiRes.data.safeToQueue) {
        skippedReasons.push(
          `Post ${sel.post.canonicalPostId} held: ${aiRes.error ?? 'AI marked draft unsafe to queue'}.`
        );
        continue;
      }

      const candidateComment = aiRes.data.comment.trim();
      const quality = validateCommentQuality(candidateComment, corpus);
      if (!quality.ok) {
        skippedReasons.push(
          `Post ${sel.post.canonicalPostId} draft rejected by quality/similarity guard: ${quality.reason}`
        );
        continue;
      }

      corpus.push(candidateComment);
      this.processedPostIds.add(sel.post.canonicalPostId);

      const item: PreparedEngagementItem = {
        id: crypto.randomUUID(),
        businessId: business.businessId,
        leadId: business.leadId,
        businessName: business.businessName,
        businessHandle: business.handle,
        businessLocation: location,
        qualificationScore: business.qualificationScore,
        platform: business.platform,
        canonicalPostId: sel.post.canonicalPostId,
        verifiedPostUrl: sel.post.postUrl,
        postCaption: sel.post.caption,
        postPreviewUrl: sel.post.mediaPreviewUrl ?? null,
        selectionReason: sel.selectionReason,
        supportingEvidence: sel.supportingEvidence,
        draftComment: candidateComment,
        approvedComment: null,
        status: 'draft',
        executionMethod:
          adapterCaps.thirdPartyEngagement.executionMode === 'official_api'
            ? 'official_api'
            : 'user_assisted',
        verificationMethod: 'unverified',
        approvedAt: null,
        completedAt: null,
        createdAt: new Date().toISOString(),
        aiTokensUsed: aiRes.routed.totalTokens ?? 0,
      };

      this.items.set(item.id, item);
      prepared.push(item);
    }

    return { prepared, skippedReasons, postponedAiUnavailable };
  }

  editDraft(id: string, editedComment: string): PreparedEngagementItem {
    const item = this.items.get(id);
    if (!item) throw new Error(`Engagement item not found: ${id}`);
    const otherComments = this.getExistingCommentCorpus().filter((c) => c !== item.draftComment);
    const check = validateCommentQuality(editedComment, otherComments);
    if (!check.ok) {
      throw new Error(check.reason ?? 'Edited comment failed quality check.');
    }
    const updated: PreparedEngagementItem = {
      ...item,
      draftComment: editedComment.trim(),
    };
    this.items.set(id, updated);
    return updated;
  }

  approveDraft(id: string): PreparedEngagementItem {
    const item = this.items.get(id);
    if (!item) throw new Error(`Engagement item not found: ${id}`);
    const now = new Date().toISOString();
    const updated: PreparedEngagementItem = {
      ...item,
      status: 'approved',
      approvedComment: item.draftComment,
      approvedAt: now,
    };
    this.items.set(id, updated);
    return updated;
  }

  rejectOrSkipDraft(id: string, decision: 'rejected' | 'skipped'): PreparedEngagementItem {
    const item = this.items.get(id);
    if (!item) throw new Error(`Engagement item not found: ${id}`);
    const now = new Date().toISOString();
    const updated: PreparedEngagementItem = {
      ...item,
      status: decision,
    };
    this.items.set(id, updated);
    this.history.push({
      id: crypto.randomUUID(),
      businessId: item.businessId,
      leadId: item.leadId,
      platform: item.platform,
      canonicalPostId: item.canonicalPostId,
      draftComment: item.draftComment,
      approvedComment: item.approvedComment,
      approvalTimestamp: item.approvedAt,
      executionMethod: item.executionMethod,
      executionStatus: decision,
      verificationMethod: 'user_confirmed',
      interactionTimestamp: now,
      subsequentBusinessResponse: null,
      acquisitionOutcome: 'none',
    });
    return updated;
  }

  /**
   * Permission-aware execution layer:
   * Approval NEVER authorizes unsupported third-party commenting/liking/following.
   * For Instagram/TikTok third-party posts, returns a user-assisted instruction payload.
   */
  requestExecution(id: string): {
    executedViaApi: boolean;
    requiresUserAssisted: boolean;
    openPostUrl: string;
    copyCommentText: string;
    reason: string;
  } {
    const item = this.items.get(id);
    if (!item) throw new Error(`Engagement item not found: ${id}`);
    if (item.status !== 'approved') {
      throw new Error('Engagement item must be approved before execution.');
    }
    const caps = this.adapterRegistry.get(item.platform).getCapabilities();
    if (!caps.thirdPartyEngagement.supported) {
      return {
        executedViaApi: false,
        requiresUserAssisted: true,
        openPostUrl: item.verifiedPostUrl,
        copyCommentText: item.approvedComment ?? item.draftComment,
        reason: caps.thirdPartyEngagement.reason,
      };
    }
    return {
      executedViaApi: true,
      requiresUserAssisted: false,
      openPostUrl: item.verifiedPostUrl,
      copyCommentText: item.approvedComment ?? item.draftComment,
      reason: 'Authorized official API execution.',
    };
  }

  /**
   * Records explicit user-confirmed completion after the user opens the post,
   * pastes the approved comment, and completes the interaction natively.
   */
  markUserCompleted(id: string): { item: PreparedEngagementItem; historyEntry: InteractionHistoryEntry } {
    const item = this.items.get(id);
    if (!item) throw new Error(`Engagement item not found: ${id}`);
    const now = new Date().toISOString();
    const updated: PreparedEngagementItem = {
      ...item,
      status: 'user_completed',
      approvedComment: item.approvedComment ?? item.draftComment,
      approvedAt: item.approvedAt ?? now,
      executionMethod: 'user_assisted',
      verificationMethod: 'user_confirmed',
      completedAt: now,
    };
    this.items.set(id, updated);

    const historyEntry: InteractionHistoryEntry = {
      id: crypto.randomUUID(),
      businessId: item.businessId,
      leadId: item.leadId,
      platform: item.platform,
      canonicalPostId: item.canonicalPostId,
      draftComment: item.draftComment,
      approvedComment: updated.approvedComment,
      approvalTimestamp: updated.approvedAt,
      executionMethod: 'user_assisted',
      executionStatus: 'user_completed',
      verificationMethod: 'user_confirmed',
      interactionTimestamp: now,
      subsequentBusinessResponse: null,
      acquisitionOutcome: 'none',
    };
    this.history.push(historyEntry);
    return { item: updated, historyEntry };
  }

  recordBusinessOutcome(
    historyId: string,
    update: {
      subsequentBusinessResponse?: string | null;
      acquisitionOutcome: InteractionHistoryEntry['acquisitionOutcome'];
    }
  ): InteractionHistoryEntry {
    const entry = this.history.find((h) => h.id === historyId);
    if (!entry) throw new Error(`Interaction history entry not found: ${historyId}`);
    entry.subsequentBusinessResponse = update.subsequentBusinessResponse ?? entry.subsequentBusinessResponse;
    entry.acquisitionOutcome = update.acquisitionOutcome;
    if (update.acquisitionOutcome === 'declined') {
      this.declinedBusinessIds.add(entry.businessId);
    }
    return entry;
  }
}
