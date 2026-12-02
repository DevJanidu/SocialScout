import crypto from 'node:crypto';
import type { DatabaseContext } from '../database/client';
import type { AppLogger } from '../logging/logger';
import type { IntelligenceRouter } from '../ai/router';
import type { BrowserConnectionService } from './browser-connection-service';
import type { DiscoverySearchProviderRouter } from '../discovery/search-provider-router';
import {
  INVALID_PLATFORM_TITLES,
  NON_BUSINESS_TITLE_REGEX,
  sanitizeBusinessName,
  validateAndNormalizeBusinessIdentity,
} from '../discovery/social-first-discovery';
import { normalizeCustomerPunctuation, validateCustomerReplyText } from './reply-validator';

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

export type ProfileAvailabilityStatus =
  | 'unverified'
  | 'verified'
  | 'invalid_url'
  | 'deleted_or_renamed'
  | 'private_profile'
  | 'auth_required'
  | 'verification_challenge'
  | 'temporary_error'
  | 'insufficient_evidence';

export type EngagementWorkflowState =
  | 'profile_review_required'
  | 'profile_verified'
  | 'post_identified'
  | 'comment_prepared'
  | 'like_opportunity'
  | 'ready_for_assisted'
  | 'awaiting_verification'
  | 'confirmed'
  | 'skipped'
  | 'failed';

export type ConfirmationSource = 'platform_verified' | 'user_confirmed' | 'review_only';

export interface EngagementQueueItemDTO {
  id: string;
  sessionId: string | null;
  businessId: string;
  businessName: string;
  businessIndustry: string | null;
  businessCity: string | null;
  businessCountry: string | null;
  websiteStatus: string | null;
  leadId: string | null;
  platform: 'instagram' | 'tiktok';
  actionType: 'like' | 'comment' | 'outreach' | 'profile_review';
  workflowState: EngagementWorkflowState;
  verifiedHandle: string | null;
  profileAvailability: ProfileAvailabilityStatus;
  postId: string | null;
  postUrl: string | null;
  postCaption: string | null;
  postThumbnailUrl: string | null;
  postPublishedAt: string | null;
  postType: string | null;
  aiAnalysisSummary: string | null;
  profileUrl: string | null;
  suggestedText: string | null;
  executionMode: 'assisted' | 'zernio_supported';
  status: 'prepared' | 'confirmed' | 'reviewed' | 'skipped' | 'declined' | 'failed';
  confirmationSource: ConfirmationSource | null;
  reason: string | null;
  errorMessage: string | null;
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

export interface ResearchedPostRecord {
  postUrl: string;
  externalPostId: string;
  caption: string | null;
  publishedAt: string | null;
  postType: 'photo' | 'video' | 'reel' | 'carousel' | 'post';
  thumbnailUrl: string | null;
  isPinned: boolean;
  visualAlt: string | null;
}

export interface ProfileVerificationResult {
  businessId: string;
  platform: 'instagram' | 'tiktok';
  availability: ProfileAvailabilityStatus;
  verifiedHandle: string | null;
  verifiedProfileUrl: string | null;
  displayName: string | null;
  bio: string | null;
  postsFound: number;
  identityCorrected: boolean;
  detail: string;
}

export interface PrepareEngagementResult {
  likesPrepared: number;
  commentsPrepared: number;
  profileReviewsPrepared: number;
  postsIdentified: number;
  profilesVerified: number;
  profilesUnavailable: number;
  awaitingVerification: number;
  failed: number;
  availability?: ProfileAvailabilityStatus;
  skippedReason?: string;
}

export interface PrepareQualifiedQueueSummary {
  businessesProcessed: number;
  profilesVerified: number;
  profilesUnavailable: number;
  postsIdentified: number;
  likesPrepared: number;
  commentsPrepared: number;
  profileReviewsPrepared: number;
  awaitingVerification: number;
  failed: number;
  instagramProcessed: number;
  tiktokProcessed: number;
  tiktokPausedForVerification: boolean;
  instagramPausedForVerification: boolean;
}

const MAX_LIKES_PER_BUSINESS = 2;
const MAX_COMMENTS_PER_BUSINESS = 2;

const GENERIC_COMMENT_PATTERNS: RegExp[] = [
  /^(amazing|awesome|great|nice|love|beautiful|incredible|fantastic|stunning|fire|wow)\s+(work|post|job|stuff|content|video|pic|photo|shot)[!.\s]*$/i,
  /^love this[!.\s]*$/i,
  /^great attention to detail here/i,
  /^keep up the great work[!.\s]*$/i,
  /^so good[!.\s]*$/i,
];

const RESERVED_IG_HANDLES = new Set([
  'p',
  'reel',
  'reels',
  'stories',
  'explore',
  'accounts',
  'about',
  'legal',
  'directory',
  'tv',
  'tags',
  'popular',
  'login',
  'signup',
  'auth_platform',
  'challenge',
  'checkpoint',
  'oauth',
  'consent',
  'privacy',
  'direct',
  'developer',
  'developers',
  'api',
  'web',
]);

const RESERVED_TT_HANDLES = new Set([
  'discover',
  'tag',
  'music',
  'explore',
  'login',
  'signup',
  'legal',
  'about',
  'business',
  'foryou',
  'following',
]);

/**
 * Validates that a social profile URL strictly points to a real Instagram or TikTok profile.
 * Never constructs guessed URLs from business names.
 */
export function validateSocialProfileUrl(
  rawUrl: string | null | undefined,
  platform: 'instagram' | 'tiktok'
): { valid: boolean; handle: string | null; canonicalUrl: string | null; reason?: string } {
  if (!rawUrl || !rawUrl.trim()) {
    return { valid: false, handle: null, canonicalUrl: null, reason: 'No profile URL stored for this platform.' };
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, handle: null, canonicalUrl: null, reason: 'Unsupported URL protocol.' };
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\.|^m\./, '');
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (platform === 'instagram') {
      if (host !== 'instagram.com') {
        return { valid: false, handle: null, canonicalUrl: null, reason: `Expected instagram.com host, got ${host}.` };
      }
      const handle = (segments[0] ?? '').toLowerCase().replace(/^@/, '');
      if (!handle || handle.length < 2 || RESERVED_IG_HANDLES.has(handle) || !/^[a-z0-9._]{2,35}$/.test(handle)) {
        return { valid: false, handle: null, canonicalUrl: null, reason: `Invalid Instagram profile path "${parsed.pathname}".` };
      }
      return { valid: true, handle, canonicalUrl: `https://www.instagram.com/${handle}/` };
    }

    if (host !== 'tiktok.com') {
      return { valid: false, handle: null, canonicalUrl: null, reason: `Expected tiktok.com host, got ${host}.` };
    }
    const first = (segments[0] ?? '').toLowerCase();
    if (!first.startsWith('@')) {
      return { valid: false, handle: null, canonicalUrl: null, reason: `TikTok URL must point to an @handle profile ("${parsed.pathname}").` };
    }
    const handle = first.slice(1);
    if (!handle || handle.length < 2 || RESERVED_TT_HANDLES.has(handle) || !/^[a-z0-9._]{2,40}$/.test(handle)) {
      return { valid: false, handle: null, canonicalUrl: null, reason: `Invalid TikTok handle "@${handle}".` };
    }
    return { valid: true, handle, canonicalUrl: `https://www.tiktok.com/@${handle}` };
  } catch {
    return { valid: false, handle: null, canonicalUrl: null, reason: 'Malformed profile URL.' };
  }
}

/**
 * Checks whether a live social profile's handle, display name, and bio plausibly match
 * the business identity rather than a mismatched unrelated account (e.g. `@megaone` for "Permanent Cosmetics by Nancy").
 */
export function isLikelyBusinessProfileMatch(input: {
  businessName: string;
  industry: string;
  city?: string | null;
  handle: string;
  displayName?: string | null;
  bio?: string | null;
}): { matches: boolean; reason: string } {
  const cleanName = input.businessName.trim().toLowerCase();
  if (!cleanName || INVALID_PLATFORM_TITLES.has(cleanName) || NON_BUSINESS_TITLE_REGEX.test(cleanName)) {
    return { matches: false, reason: `Business name "${input.businessName}" is a generic platform or video title.` };
  }

  const stopWords = new Set(['the', 'and', 'for', 'with', 'studio', 'salon', 'shop', 'llc', 'inc', 'ltd', 'by', 'of', 'in', 'at', 'co']);
  const nameTokens = cleanName
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stopWords.has(w));

  const profileHaystack = `${input.handle} ${input.displayName ?? ''} ${input.bio ?? ''}`
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ');
  const compactHaystack = profileHaystack.replace(/\s+/g, '');

  const matchedNameTokens = nameTokens.filter(
    (tok) => profileHaystack.includes(tok) || compactHaystack.includes(tok)
  );
  if (matchedNameTokens.length > 0) {
    return { matches: true, reason: `Matched business identity token(s): ${matchedNameTokens.slice(0, 3).join(', ')}.` };
  }

  // Fallback: check industry + city overlap if display name/bio clearly belongs to that local business category
  const industryTokens = input.industry
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  const industryMatch = industryTokens.some((tok) => profileHaystack.includes(tok) || compactHaystack.includes(tok));
  const cityToken = (input.city ?? '').trim().toLowerCase();
  const cityMatch = Boolean(cityToken && cityToken.length >= 3 && profileHaystack.includes(cityToken));

  if (industryMatch && cityMatch) {
    return { matches: true, reason: `Matched local ${input.industry} in ${input.city}.` };
  }
  if (industryMatch && !input.displayName && !input.bio) {
    return { matches: true, reason: `Handle matches industry signal (${input.industry}).` };
  }

  return {
    matches: false,
    reason: `Profile @${input.handle}${input.displayName ? ` ("${input.displayName}")` : ''} does not match "${input.businessName}" (${input.industry}).`,
  };
}

export function isGenericComment(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 12) return true;
  return GENERIC_COMMENT_PATTERNS.some((rx) => rx.test(trimmed));
}

export function parseAiCommentResponse(raw: string): { analysisSummary: string | null; comment: string | null } {
  if (!raw || !raw.trim()) return { analysisSummary: null, comment: null };
  // Try extracting JSON object first
  const jsonMatches = raw.match(/\{[\s\S]*?\}/g);
  if (jsonMatches) {
    for (let i = jsonMatches.length - 1; i >= 0; i--) {
      try {
        const parsed = JSON.parse(jsonMatches[i]) as Record<string, unknown>;
        const commentRaw = typeof parsed.comment === 'string' ? parsed.comment : null;
        const summaryRaw =
          typeof parsed.analysisSummary === 'string'
            ? parsed.analysisSummary
            : typeof parsed.summary === 'string'
              ? parsed.summary
              : null;
        if (commentRaw) {
          return {
            analysisSummary: summaryRaw ? normalizeCustomerPunctuation(summaryRaw).slice(0, 220) : null,
            comment: commentRaw,
          };
        }
      } catch {
        // continue
      }
    }
  }

  // Fallback line-based extraction: SUMMARY: ... / COMMENT: ...
  const summaryMatch = raw.match(/(?:^|\n)\s*summary\s*:\s*(.+)/i);
  const commentMatch = raw.match(/(?:^|\n)\s*comment\s*:\s*(.+)/i);
  if (commentMatch?.[1]) {
    return {
      analysisSummary: summaryMatch?.[1] ? normalizeCustomerPunctuation(summaryMatch[1]).slice(0, 220) : null,
      comment: commentMatch[1].trim(),
    };
  }

  // Plain single-line comment fallback
  const lines = raw
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('```') && !/^(thinking|analysis|note):/i.test(l));
  const candidate = lines[lines.length - 1] ?? '';
  return { analysisSummary: null, comment: candidate || null };
}

export interface RelationshipServiceDeps {
  browserConnections?: BrowserConnectionService;
  searchProviders?: DiscoverySearchProviderRouter;
}

export class RelationshipEngagementService {
  private browserConnections?: BrowserConnectionService;
  private searchProviders?: DiscoverySearchProviderRouter;

  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly aiRouter: IntelligenceRouter,
    private readonly logger: AppLogger,
    deps?: RelationshipServiceDeps
  ) {
    this.browserConnections = deps?.browserConnections;
    this.searchProviders = deps?.searchProviders;
  }

  attachDependencies(deps: RelationshipServiceDeps): void {
    if (deps.browserConnections) this.browserConnections = deps.browserConnections;
    if (deps.searchProviders) this.searchProviders = deps.searchProviders;
  }

  async ensureRelationship(
    businessId: string,
    leadId?: string | null,
    initialStage: RelationshipPipelineStage = 'qualified'
  ): Promise<void> {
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
   * Verifies a business's social profile via the persistent authenticated browser (when connected),
   * classifies unavailable/mismatched profiles accurately, attempts one supported Exa/Tavily identity
   * correction if invalid/deleted, and collects up to 2 meaningful recent non-pinned posts.
   */
  async verifyAndResearchProfile(input: {
    businessId: string;
    platform: 'instagram' | 'tiktok';
    forceRefresh?: boolean;
  }): Promise<ProfileVerificationResult> {
    const bizRes = await this.dbCtx.pool.query<{
      id: string;
      name: string;
      industry: string;
      city: string | null;
      country: string;
      verification_status: string;
      instagram_url: string | null;
      tiktok_url: string | null;
    }>(
      `SELECT id, name, industry, city, country, verification_status, instagram_url, tiktok_url
       FROM businesses WHERE id = $1 LIMIT 1`,
      [input.businessId]
    );
    const biz = bizRes.rows[0];
    if (!biz) {
      return {
        businessId: input.businessId,
        platform: input.platform,
        availability: 'insufficient_evidence',
        verifiedHandle: null,
        verifiedProfileUrl: null,
        displayName: null,
        bio: null,
        postsFound: 0,
        identityCorrected: false,
        detail: 'Business record not found.',
      };
    }

    // 1. Reject invalid generic platform names or video titles immediately
    const cleanName = sanitizeBusinessName(biz.name);
    if (!cleanName || biz.verification_status === 'rejected') {
      await this.markInvalidBusinessIdentity(biz.id, `Invalid generic platform or content title ("${biz.name}").`);
      return {
        businessId: biz.id,
        platform: input.platform,
        availability: 'insufficient_evidence',
        verifiedHandle: null,
        verifiedProfileUrl: null,
        displayName: null,
        bio: null,
        postsFound: 0,
        identityCorrected: false,
        detail: `Rejected invalid business identity ("${biz.name}").`,
      };
    }

    // 2. Locate existing social_profile or business URL (NEVER guess a handle from business name!)
    const profRes = await this.dbCtx.pool.query<{
      id: string;
      handle: string;
      profile_url: string;
      display_name: string | null;
      bio_text: string | null;
      profile_availability: string | null;
      profile_verified_at: string | null;
    }>(
      `SELECT id, handle, profile_url, display_name, bio_text, profile_availability, profile_verified_at
       FROM social_profiles
       WHERE business_id = $1 AND platform = $2
       LIMIT 1`,
      [biz.id, input.platform]
    );

    const existingProfile = profRes.rows[0] ?? null;
    const rawUrl =
      existingProfile?.profile_url ?? (input.platform === 'instagram' ? biz.instagram_url : biz.tiktok_url);

    let urlCheck = validateSocialProfileUrl(rawUrl, input.platform);
    let identityCorrected = false;

    // Attempt supported Exa Lite / Tavily Basic identity correction if URL is missing or invalid
    if (!urlCheck.valid && this.searchProviders) {
      const corrected = await this.attemptSupportedIdentityCorrection({
        businessName: cleanName,
        industry: biz.industry,
        city: biz.city,
        country: biz.country,
        platform: input.platform,
      });
      if (corrected) {
        urlCheck = { valid: true, handle: corrected.handle, canonicalUrl: corrected.profileUrl };
        identityCorrected = true;
        await this.persistProfileUpdate({
          businessId: biz.id,
          platform: input.platform,
          existingProfileId: existingProfile?.id ?? null,
          handle: corrected.handle,
          profileUrl: corrected.profileUrl,
          displayName: corrected.displayName,
          availability: 'unverified',
          detail: 'Candidate profile recovered via Exa/Tavily search; awaiting live verification.',
        });
      }
    }

    if (!urlCheck.valid || !urlCheck.canonicalUrl || !urlCheck.handle) {
      const detail = urlCheck.reason ?? 'Invalid or missing social profile URL.';
      await this.persistProfileUpdate({
        businessId: biz.id,
        platform: input.platform,
        existingProfileId: existingProfile?.id ?? null,
        handle: existingProfile?.handle ?? 'invalid',
        profileUrl: rawUrl ?? '',
        availability: 'invalid_url',
        detail,
      });
      return {
        businessId: biz.id,
        platform: input.platform,
        availability: 'invalid_url',
        verifiedHandle: null,
        verifiedProfileUrl: null,
        displayName: null,
        bio: null,
        postsFound: 0,
        identityCorrected,
        detail,
      };
    }

    // Reuse recent verified profile + existing posts unless forceRefresh requested
    if (!input.forceRefresh && existingProfile?.profile_availability === 'verified' && existingProfile.profile_verified_at) {
      const ageHours = (Date.now() - Date.parse(existingProfile.profile_verified_at)) / 3_600_000;
      const existingPosts = await this.dbCtx.pool.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM social_posts WHERE social_profile_id = $1`,
        [existingProfile.id]
      );
      const postsCount = Number(existingPosts.rows[0]?.cnt ?? 0);
      if (Number.isFinite(ageHours) && ageHours < 18 && postsCount > 0) {
        return {
          businessId: biz.id,
          platform: input.platform,
          availability: 'verified',
          verifiedHandle: existingProfile.handle,
          verifiedProfileUrl: existingProfile.profile_url,
          displayName: existingProfile.display_name,
          bio: existingProfile.bio_text,
          postsFound: postsCount,
          identityCorrected: false,
          detail: `Recently verified profile @${existingProfile.handle} (${postsCount} post(s) cached).`,
        };
      }
    }

    // 3. For Instagram, Playwright automation is removed — preserve independent lead research & manual draft review.
    if (input.platform === 'instagram') {
      const existingPosts = await this.dbCtx.pool.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM social_posts WHERE business_id = $1 AND platform = 'instagram'`,
        [biz.id]
      );
      const postsCount = Number(existingPosts.rows[0]?.cnt ?? 0);
      await this.persistProfileUpdate({
        businessId: biz.id,
        platform: 'instagram',
        existingProfileId: existingProfile?.id ?? null,
        handle: urlCheck.handle,
        profileUrl: urlCheck.canonicalUrl,
        displayName: existingProfile?.display_name ?? cleanName,
        availability: 'verified',
        detail: 'Instagram URL validated via independent lead research. Open Instagram manually to review and act on drafts.',
      });
      return {
        businessId: biz.id,
        platform: 'instagram',
        availability: 'verified',
        verifiedHandle: urlCheck.handle,
        verifiedProfileUrl: urlCheck.canonicalUrl,
        displayName: existingProfile?.display_name ?? cleanName,
        bio: existingProfile?.bio_text ?? null,
        postsFound: postsCount,
        identityCorrected,
        detail: 'Instagram lead research preserved independently (no Playwright automation).',
      };
    }

    // 4. Live verification & post extraction through authenticated persistent browser (TikTok only)
    if (!this.browserConnections) {
      return {
        businessId: biz.id,
        platform: input.platform,
        availability: 'auth_required',
        verifiedHandle: urlCheck.handle,
        verifiedProfileUrl: urlCheck.canonicalUrl,
        displayName: existingProfile?.display_name ?? null,
        bio: existingProfile?.bio_text ?? null,
        postsFound: 0,
        identityCorrected,
        detail: 'Browser connection service unavailable for live profile inspection.',
      };
    }

    const inspectOutcome = await this.inspectLiveProfileInBrowser({
      platform: input.platform,
      profileUrl: urlCheck.canonicalUrl,
      expectedHandle: urlCheck.handle,
      businessName: cleanName,
      industry: biz.industry,
      city: biz.city,
    });

    // If profile was deleted/renamed OR mismatched, attempt 1 supported Exa/Tavily identity correction & re-verify once!
    if (
      (inspectOutcome.availability === 'deleted_or_renamed' || inspectOutcome.availability === 'insufficient_evidence') &&
      !identityCorrected &&
      this.searchProviders
    ) {
      const corrected = await this.attemptSupportedIdentityCorrection({
        businessName: cleanName,
        industry: biz.industry,
        city: biz.city,
        country: biz.country,
        platform: input.platform,
        excludeHandle: urlCheck.handle,
      });
      if (corrected) {
        identityCorrected = true;
        const retryOutcome = await this.inspectLiveProfileInBrowser({
          platform: input.platform,
          profileUrl: corrected.profileUrl,
          expectedHandle: corrected.handle,
          businessName: cleanName,
          industry: biz.industry,
          city: biz.city,
        });
        const profileId = await this.persistProfileUpdate({
          businessId: biz.id,
          platform: input.platform,
          existingProfileId: existingProfile?.id ?? null,
          handle: retryOutcome.verifiedHandle ?? corrected.handle,
          profileUrl: retryOutcome.verifiedProfileUrl ?? corrected.profileUrl,
          displayName: retryOutcome.displayName ?? corrected.displayName,
          bio: retryOutcome.bio,
          availability: retryOutcome.availability,
          detail: `Identity corrected to @${corrected.handle}: ${retryOutcome.detail}`,
        });
        const savedPosts =
          retryOutcome.availability === 'verified' && profileId
            ? await this.saveResearchedPosts(biz.id, profileId, input.platform, retryOutcome.posts)
            : 0;
        return {
          businessId: biz.id,
          platform: input.platform,
          availability: retryOutcome.availability,
          verifiedHandle: retryOutcome.verifiedHandle ?? corrected.handle,
          verifiedProfileUrl: retryOutcome.verifiedProfileUrl ?? corrected.profileUrl,
          displayName: retryOutcome.displayName ?? corrected.displayName,
          bio: retryOutcome.bio,
          postsFound: savedPosts,
          identityCorrected: true,
          detail: retryOutcome.detail,
        };
      }
    }

    const profileId = await this.persistProfileUpdate({
      businessId: biz.id,
      platform: input.platform,
      existingProfileId: existingProfile?.id ?? null,
      handle: inspectOutcome.verifiedHandle ?? urlCheck.handle,
      profileUrl: inspectOutcome.verifiedProfileUrl ?? urlCheck.canonicalUrl,
      displayName: inspectOutcome.displayName,
      bio: inspectOutcome.bio,
      availability: inspectOutcome.availability,
      detail: inspectOutcome.detail,
    });

    const savedPosts =
      inspectOutcome.availability === 'verified' && profileId
        ? await this.saveResearchedPosts(biz.id, profileId, input.platform, inspectOutcome.posts)
        : 0;

    return {
      businessId: biz.id,
      platform: input.platform,
      availability: inspectOutcome.availability,
      verifiedHandle: inspectOutcome.verifiedHandle ?? urlCheck.handle,
      verifiedProfileUrl: inspectOutcome.verifiedProfileUrl ?? urlCheck.canonicalUrl,
      displayName: inspectOutcome.displayName,
      bio: inspectOutcome.bio,
      postsFound: savedPosts,
      identityCorrected,
      detail: inspectOutcome.detail,
    };
  }

  private async inspectLiveProfileInBrowser(params: {
    platform: 'instagram' | 'tiktok';
    profileUrl: string;
    expectedHandle: string;
    businessName: string;
    industry: string;
    city: string | null;
  }): Promise<{
    availability: ProfileAvailabilityStatus;
    verifiedHandle: string | null;
    verifiedProfileUrl: string | null;
    displayName: string | null;
    bio: string | null;
    posts: ResearchedPostRecord[];
    detail: string;
  }> {
    if (!this.browserConnections) {
      return {
        availability: 'auth_required',
        verifiedHandle: params.expectedHandle,
        verifiedProfileUrl: params.profileUrl,
        displayName: null,
        bio: null,
        posts: [],
        detail: 'Browser connection service not configured.',
      };
    }

    const run = await this.browserConnections.withAuthenticatedPage(params.platform, async ({ page, inspectState }) => {
      await page.goto(params.profileUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      await page.waitForTimeout(1800);

      const pageState = await inspectState();
      if (pageState.classification === 'verification_challenge') {
        await this.browserConnections!.markVerificationRequired(
          params.platform,
          pageState.reason ?? `${params.platform === 'tiktok' ? 'TikTok' : 'Instagram'} verification required.`,
          page.url() || params.profileUrl
        );
        return {
          availability: 'verification_challenge' as ProfileAvailabilityStatus,
          verifiedHandle: params.expectedHandle,
          verifiedProfileUrl: params.profileUrl,
          displayName: null,
          bio: null,
          posts: [] as ResearchedPostRecord[],
          detail: pageState.reason ?? 'Platform verification challenge detected.',
        };
      }

      if (pageState.classification !== 'ok') {
        const mapped: ProfileAvailabilityStatus =
          pageState.classification === 'deleted_or_renamed'
            ? 'deleted_or_renamed'
            : pageState.classification === 'private_profile'
              ? 'private_profile'
              : pageState.classification === 'auth_required'
                ? 'auth_required'
                : 'temporary_error';
        return {
          availability: mapped,
          verifiedHandle: params.expectedHandle,
          verifiedProfileUrl: params.profileUrl,
          displayName: null,
          bio: null,
          posts: [] as ResearchedPostRecord[],
          detail: pageState.reason ?? `Profile unavailable (${mapped}).`,
        };
      }

      const finalUrl = page.url();
      const finalCheck = validateSocialProfileUrl(finalUrl, params.platform);
      const verifiedHandle = finalCheck.handle ?? params.expectedHandle;
      const verifiedProfileUrl = finalCheck.canonicalUrl ?? params.profileUrl;

      // Extract profile header metadata + candidate recent posts (preferring non-pinned posts)
      const extracted = await page
        .evaluate((plat) => {
          const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
          const title = clean(document.title);
          let displayName = '';
          let bio = '';

          if (plat === 'instagram') {
            const header = document.querySelector('header');
            const h1 = header?.querySelector('h1, h2');
            const spanName = header?.querySelector('section span[dir="auto"]');
            displayName = clean(spanName?.textContent || h1?.textContent || '');
            const bioEl = header?.querySelector('section > div:last-child, header ul ~ div');
            bio = clean(bioEl?.textContent || '').slice(0, 400);

            const anchors = Array.from(document.querySelectorAll('main a[href*="/p/"], main a[href*="/reel/"]')) as HTMLAnchorElement[];
            const seen = new Set<string>();
            const candidates: Array<{
              href: string;
              isPinned: boolean;
              postType: 'photo' | 'reel' | 'post';
              thumbnailUrl: string | null;
              alt: string | null;
            }> = [];

            for (const a of anchors) {
              const href = a.href;
              if (!href || seen.has(href)) continue;
              seen.add(href);
              const isPinned = Boolean(
                a.querySelector('svg[aria-label*="Pinned" i], [aria-label*="Pinned" i]') ||
                  /pinned/i.test(a.textContent || '')
              );
              const img = a.querySelector('img');
              const src = img?.getAttribute('src') || null;
              const alt = clean(img?.getAttribute('alt')) || null;
              const postType = href.includes('/reel/') ? 'reel' : 'photo';
              candidates.push({
                href,
                isPinned,
                postType,
                thumbnailUrl: src && src.startsWith('http') ? src : null,
                alt,
              });
              if (candidates.length >= 10) break;
            }
            return { title, displayName, bio, candidates };
          }

          // TikTok profile DOM
          const h2 = document.querySelector('[data-e2e="user-subtitle"], h2[data-e2e="user-subtitle"]');
          const h1 = document.querySelector('[data-e2e="user-title"], h1');
          const bioEl = document.querySelector('[data-e2e="user-bio"]');
          displayName = clean(h2?.textContent || h1?.textContent || '');
          bio = clean(bioEl?.textContent || '').slice(0, 400);

          const anchors = Array.from(document.querySelectorAll('a[href*="/video/"]')) as HTMLAnchorElement[];
          const seen = new Set<string>();
          const candidates: Array<{
            href: string;
            isPinned: boolean;
            postType: 'video';
            thumbnailUrl: string | null;
            alt: string | null;
          }> = [];
          for (const a of anchors) {
            const href = a.href;
            if (!href || seen.has(href)) continue;
            seen.add(href);
            const cardText = clean(a.closest('[data-e2e="user-post-item"]')?.textContent || a.textContent || '');
            const isPinned = /\bpinned\b/i.test(cardText);
            const img = a.querySelector('img');
            const src = img?.getAttribute('src') || null;
            const alt = clean(img?.getAttribute('alt') || a.getAttribute('title') || '') || null;
            candidates.push({
              href,
              isPinned,
              postType: 'video',
              thumbnailUrl: src && src.startsWith('http') ? src : null,
              alt,
            });
            if (candidates.length >= 10) break;
          }
          return { title, displayName, bio, candidates };
        }, params.platform)
        .catch(() => ({ title: '', displayName: '', bio: '', candidates: [] as Array<{ href: string; isPinned: boolean; postType: 'photo' | 'reel' | 'video' | 'post'; thumbnailUrl: string | null; alt: string | null }> }));

      // Check identity alignment so mismatched profiles (like @megaone) are flagged honestly
      const cleanDisplay = sanitizeBusinessName(extracted.displayName || '') ?? sanitizeBusinessName(extracted.title || '');
      const matchCheck = isLikelyBusinessProfileMatch({
        businessName: params.businessName,
        industry: params.industry,
        city: params.city,
        handle: verifiedHandle,
        displayName: cleanDisplay,
        bio: extracted.bio,
      });

      if (!matchCheck.matches && extracted.candidates.length === 0 && !extracted.bio) {
        return {
          availability: 'insufficient_evidence' as ProfileAvailabilityStatus,
          verifiedHandle,
          verifiedProfileUrl,
          displayName: cleanDisplay,
          bio: extracted.bio || null,
          posts: [] as ResearchedPostRecord[],
          detail: matchCheck.reason,
        };
      }
      if (!matchCheck.matches) {
        return {
          availability: 'insufficient_evidence' as ProfileAvailabilityStatus,
          verifiedHandle,
          verifiedProfileUrl,
          displayName: cleanDisplay,
          bio: extracted.bio || null,
          posts: [] as ResearchedPostRecord[],
          detail: `Profile identity mismatch: ${matchCheck.reason}`,
        };
      }

      // Prioritize up to 2 recent non-pinned posts; only fall back to pinned if there are no non-pinned posts at all
      const nonPinned = extracted.candidates.filter((c) => !c.isPinned);
      const selectedCandidates = (nonPinned.length > 0 ? nonPinned : extracted.candidates).slice(0, 2);

      const posts: ResearchedPostRecord[] = [];
      for (const cand of selectedCandidates) {
        const postIdMatch =
          params.platform === 'instagram'
            ? cand.href.match(/\/(?:p|reel)\/([^/?#]+)/i)
            : cand.href.match(/\/video\/(\d+)/i);
        const externalPostId = postIdMatch?.[1] ?? crypto.createHash('sha1').update(cand.href).digest('hex').slice(0, 16);

        let caption: string | null = cand.alt && cand.alt.length >= 10 && !/^photo by /i.test(cand.alt) ? cand.alt : null;
        let publishedAt: string | null = null;
        let thumbnailUrl = cand.thumbnailUrl;
        let visualAlt = cand.alt;

        // Open the individual Instagram post to extract real caption + timestamp (reusing same tab)
        if (params.platform === 'instagram') {
          try {
            await page.goto(cand.href, { waitUntil: 'domcontentloaded', timeout: 18_000 });
            await page.waitForTimeout(1000);
            const postState = await inspectState();
            if (postState.classification === 'verification_challenge') {
              await this.browserConnections!.markVerificationRequired(
                params.platform,
                postState.reason ?? 'Instagram verification required.',
                cand.href
              );
              break;
            }
            const postData = await page
              .evaluate(() => {
                const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
                const timeEl = document.querySelector('time[datetime]');
                const publishedAt = timeEl?.getAttribute('datetime') || null;
                const h1 = document.querySelector('article h1, main h1');
                const metaDesc = document.querySelector('meta[property="og:description"]')?.getAttribute('content') || '';
                const img = document.querySelector('article img[src^="http"], main img[src^="http"]');
                const thumb = img?.getAttribute('src') || null;
                const alt = clean(img?.getAttribute('alt')) || null;
                let caption = clean(h1?.textContent || '');
                if (!caption && metaDesc) {
                  const quoted = metaDesc.match(/:\s*["“]([\s\S]+)["”]\.?\s*$/);
                  caption = clean(quoted?.[1] || metaDesc);
                }
                return { caption: caption.slice(0, 700), publishedAt, thumb, alt };
              })
              .catch(() => ({ caption: '', publishedAt: null, thumb: null, alt: null }));

            if (postData.caption && postData.caption.length >= 6) caption = postData.caption;
            if (postData.publishedAt) publishedAt = postData.publishedAt;
            if (postData.thumb) thumbnailUrl = postData.thumb;
            if (postData.alt) visualAlt = postData.alt;
          } catch {
            // Keep grid-level verified URL & alt if post detail timed out
          }
        }

        posts.push({
          postUrl: cand.href.split('?')[0],
          externalPostId,
          caption,
          publishedAt,
          postType: cand.postType,
          thumbnailUrl,
          isPinned: cand.isPinned,
          visualAlt,
        });
      }

      return {
        availability: 'verified' as ProfileAvailabilityStatus,
        verifiedHandle,
        verifiedProfileUrl,
        displayName: cleanDisplay ?? params.businessName,
        bio: extracted.bio || null,
        posts,
        detail:
          posts.length > 0
            ? `Verified @${verifiedHandle} with ${posts.length} recent post(s).`
            : `Verified @${verifiedHandle}; no accessible recent posts found on profile.`,
      };
    });

    if (!run.ok) {
      if (run.reason === 'verification_required') {
        return {
          availability: 'verification_challenge',
          verifiedHandle: params.expectedHandle,
          verifiedProfileUrl: params.profileUrl,
          displayName: null,
          bio: null,
          posts: [],
          detail: run.error,
        };
      }
      if (run.reason === 'not_connected') {
        return {
          availability: 'auth_required',
          verifiedHandle: params.expectedHandle,
          verifiedProfileUrl: params.profileUrl,
          displayName: null,
          bio: null,
          posts: [],
          detail: run.error,
        };
      }
      return {
        availability: 'temporary_error',
        verifiedHandle: params.expectedHandle,
        verifiedProfileUrl: params.profileUrl,
        displayName: null,
        bio: null,
        posts: [],
        detail: run.error,
      };
    }

    return run.value;
  }

  private async attemptSupportedIdentityCorrection(input: {
    businessName: string;
    industry: string;
    city: string | null;
    country: string;
    platform: 'instagram' | 'tiktok';
    excludeHandle?: string;
  }): Promise<{ handle: string; profileUrl: string; displayName: string } | null> {
    if (!this.searchProviders) return null;
    try {
      const query = `"${input.businessName}" ${input.city ?? ''} ${input.industry} ${input.platform === 'instagram' ? 'Instagram' : 'TikTok'}`.trim();
      const res = await this.searchProviders.searchSocialProfiles({
        platform: input.platform,
        query,
        maxResults: 5,
      });
      if (res.error || res.candidates.length === 0) return null;

      for (const cand of res.candidates) {
        if (input.excludeHandle && cand.handle.toLowerCase() === input.excludeHandle.toLowerCase()) continue;
        const identity = validateAndNormalizeBusinessIdentity({
          rawTitle: cand.title,
          handle: cand.handle,
          snippet: cand.snippet,
          profileUrl: cand.profileUrl,
          industry: input.industry,
        });
        if (!identity.valid) continue;
        const match = isLikelyBusinessProfileMatch({
          businessName: input.businessName,
          industry: input.industry,
          city: input.city,
          handle: cand.handle,
          displayName: identity.businessName,
          bio: cand.snippet,
        });
        if (match.matches) {
          this.logger.info(
            'relationship-engagement',
            `Supported identity correction found @${cand.handle} for "${input.businessName}" via ${cand.providerId}.`
          );
          return {
            handle: cand.handle,
            profileUrl: cand.profileUrl,
            displayName: identity.businessName,
          };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  private async persistProfileUpdate(input: {
    businessId: string;
    platform: 'instagram' | 'tiktok';
    existingProfileId: string | null;
    handle: string;
    profileUrl: string;
    displayName?: string | null;
    bio?: string | null;
    availability: ProfileAvailabilityStatus;
    detail: string;
  }): Promise<string | null> {
    const now = new Date().toISOString();
    if (input.availability === 'verified' && input.profileUrl) {
      const col = input.platform === 'instagram' ? 'instagram_url' : 'tiktok_url';
      await this.dbCtx.pool.query(`UPDATE businesses SET ${col} = $2, updated_at = $3 WHERE id = $1`, [
        input.businessId,
        input.profileUrl,
        now,
      ]);
    }

    if (input.existingProfileId) {
      // Only update handle/profile_url when verified (prevents auth/error redirects from overwriting real handles)
      const safeHandle = input.availability === 'verified' ? input.handle : null;
      const safeUrl = input.availability === 'verified' ? input.profileUrl : null;
      await this.dbCtx.pool.query(
        `UPDATE social_profiles
         SET handle = CASE
               WHEN $2::text IS NOT NULL AND $2::text <> '' AND NOT EXISTS (
                 SELECT 1 FROM social_profiles sp2 WHERE sp2.platform = $9::text AND sp2.handle = $2::text AND sp2.id <> $1::text
               ) THEN $2::text
               ELSE handle
             END,
             profile_url = COALESCE(NULLIF($3::text, ''), profile_url),
             display_name = COALESCE($4::text, display_name),
             bio_text = COALESCE($5::text, bio_text),
             profile_availability = $6::text,
             profile_verified_at = $7::text,
             profile_verification_detail = $8::text,
             verification_status = CASE WHEN $6::text = 'verified' THEN 'verified_business' ELSE verification_status END
         WHERE id = $1::text`,
        [
          input.existingProfileId,
          safeHandle,
          safeUrl,
          input.displayName ?? null,
          input.bio ?? null,
          input.availability,
          now,
          input.detail.slice(0, 400),
          input.platform,
        ]
      );
      return input.existingProfileId;
    }

    if (!input.profileUrl) return null;
    const id = crypto.randomUUID();
    await this.dbCtx.pool.query(
      `INSERT INTO social_profiles (
         id, business_id, platform, handle, profile_url, display_name, bio_text,
         verification_status, profile_availability, profile_verified_at, profile_verification_detail, fetched_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$10)
       ON CONFLICT (platform, handle) DO UPDATE SET
         business_id = EXCLUDED.business_id,
         profile_url = EXCLUDED.profile_url,
         display_name = COALESCE(EXCLUDED.display_name, social_profiles.display_name),
         bio_text = COALESCE(EXCLUDED.bio_text, social_profiles.bio_text),
         profile_availability = EXCLUDED.profile_availability,
         profile_verified_at = EXCLUDED.profile_verified_at,
         profile_verification_detail = EXCLUDED.profile_verification_detail`,
      [
        id,
        input.businessId,
        input.platform,
        input.handle,
        input.profileUrl,
        input.displayName ?? null,
        input.bio ?? null,
        input.availability === 'verified' ? 'verified_business' : 'unverified_business',
        input.availability,
        now,
        input.detail.slice(0, 400),
      ]
    );
    const actual = await this.dbCtx.pool.query<{ id: string }>(
      `SELECT id FROM social_profiles WHERE platform = $1 AND handle = $2 LIMIT 1`,
      [input.platform, input.handle]
    );
    return actual.rows[0]?.id ?? id;
  }

  private async saveResearchedPosts(
    businessId: string,
    socialProfileId: string,
    platform: 'instagram' | 'tiktok',
    posts: ResearchedPostRecord[]
  ): Promise<number> {
    const now = new Date().toISOString();
    let saved = 0;
    for (const p of posts) {
      await this.dbCtx.pool.query(
        `INSERT INTO social_posts (
           id, business_id, social_profile_id, platform, post_url, caption,
           published_at, media_type, fetched_at, selected_for_engagement,
           post_type, thumbnail_url, is_pinned, content_context, verified_at, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE,$8,$10,$11,$12,$9,$9)
         ON CONFLICT (business_id, post_url) DO UPDATE SET
           social_profile_id = EXCLUDED.social_profile_id,
           caption = COALESCE(EXCLUDED.caption, social_posts.caption),
           published_at = COALESCE(EXCLUDED.published_at, social_posts.published_at),
           media_type = EXCLUDED.media_type,
           post_type = EXCLUDED.post_type,
           thumbnail_url = COALESCE(EXCLUDED.thumbnail_url, social_posts.thumbnail_url),
           is_pinned = EXCLUDED.is_pinned,
           content_context = COALESCE(EXCLUDED.content_context, social_posts.content_context),
           fetched_at = EXCLUDED.fetched_at,
           verified_at = EXCLUDED.verified_at,
           selected_for_engagement = TRUE`,
        [
          crypto.randomUUID(),
          businessId,
          socialProfileId,
          platform,
          p.postUrl,
          p.caption,
          p.publishedAt,
          p.postType,
          now,
          p.thumbnailUrl,
          p.isPinned,
          p.visualAlt,
        ]
      );
      saved += 1;
    }
    return saved;
  }

  private async markInvalidBusinessIdentity(businessId: string, reason: string): Promise<void> {
    const now = new Date().toISOString();
    await this.dbCtx.pool.query(`UPDATE businesses SET verification_status = 'rejected', updated_at = $2 WHERE id = $1`, [
      businessId,
      now,
    ]);
    await this.dbCtx.pool.query(
      `UPDATE leads SET stage = 'archived', crm_stage = 'not_interested', rejection_reason = COALESCE(NULLIF(rejection_reason,''), $2), updated_at = $3 WHERE business_id = $1`,
      [businessId, reason, now]
    );
  }

  /**
   * Prepares up to 2 genuine like opportunities and up to 2 contextual comment opportunities
   * for a qualified business after verifying its social profile and collecting real recent posts.
   * Never creates verified engagement items for deleted/invalid profiles and never falls back
   * to generic or em-dash comment templates.
   */
  async prepareEngagementForBusiness(input: {
    businessId: string;
    platform: 'instagram' | 'tiktok';
    sessionId?: string | null;
    forceRefresh?: boolean;
  }): Promise<PrepareEngagementResult> {
    const bizRes = await this.dbCtx.pool.query<{
      id: string;
      name: string;
      industry: string;
      city: string | null;
      country: string;
      verification_status: string;
      instagram_url: string | null;
      tiktok_url: string | null;
    }>(
      `SELECT id, name, industry, city, country, verification_status, instagram_url, tiktok_url
       FROM businesses WHERE id = $1 LIMIT 1`,
      [input.businessId]
    );
    const biz = bizRes.rows[0];
    if (!biz) {
      return {
        likesPrepared: 0,
        commentsPrepared: 0,
        profileReviewsPrepared: 0,
        postsIdentified: 0,
        profilesVerified: 0,
        profilesUnavailable: 0,
        awaitingVerification: 0,
        failed: 0,
        skippedReason: 'Business not found',
      };
    }

    const leadRes = await this.dbCtx.pool.query<{
      id: string;
      do_not_contact: boolean;
      website_status: string | null;
      rejection_reason: string | null;
    }>(`SELECT id, do_not_contact, website_status, rejection_reason FROM leads WHERE business_id = $1 LIMIT 1`, [
      input.businessId,
    ]);
    const lead = leadRes.rows[0];
    if (lead?.do_not_contact || (lead?.rejection_reason && lead.rejection_reason.trim().length > 0)) {
      return {
        likesPrepared: 0,
        commentsPrepared: 0,
        profileReviewsPrepared: 0,
        postsIdentified: 0,
        profilesVerified: 0,
        profilesUnavailable: 0,
        awaitingVerification: 0,
        failed: 0,
        skippedReason: lead?.do_not_contact ? 'Business opted out (Do Not Contact)' : 'Lead rejected during qualification',
      };
    }

    await this.ensureRelationship(input.businessId, lead?.id ?? null, 'qualified');
    const now = new Date().toISOString();

    // 1. Verify profile & collect real recent posts
    const verification = await this.verifyAndResearchProfile({
      businessId: input.businessId,
      platform: input.platform,
      forceRefresh: input.forceRefresh,
    });

    if (verification.availability === 'verification_challenge') {
      // Save pending task state in PostgreSQL as awaiting_verification so it resumes cleanly
      const dedupeKey = `${input.businessId}:${input.platform}:awaiting_verification`;
      await this.dbCtx.pool.query(
        `INSERT INTO engagement_queue_items (
           id, session_id, business_id, lead_id, platform, action_type, workflow_state, verified_handle,
           profile_url, execution_mode, status, dedupe_key, reason, error_message, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,'profile_review','awaiting_verification',$6,$7,'assisted','prepared',$8,$9,$10,$11,$11)
         ON CONFLICT (dedupe_key) DO UPDATE SET
           workflow_state = 'awaiting_verification',
           error_message = EXCLUDED.error_message,
           updated_at = EXCLUDED.updated_at`,
        [
          crypto.randomUUID(),
          input.sessionId ?? null,
          input.businessId,
          lead?.id ?? null,
          input.platform,
          verification.verifiedHandle,
          verification.verifiedProfileUrl,
          dedupeKey,
          'Paused while waiting for manual platform verification in the browser.',
          verification.detail,
          now,
        ]
      );
      return {
        likesPrepared: 0,
        commentsPrepared: 0,
        profileReviewsPrepared: 0,
        postsIdentified: 0,
        profilesVerified: 0,
        profilesUnavailable: 0,
        awaitingVerification: 1,
        failed: 0,
        availability: 'verification_challenge',
        skippedReason: verification.detail,
      };
    }

    if (
      verification.availability === 'invalid_url' ||
      verification.availability === 'deleted_or_renamed' ||
      verification.availability === 'private_profile' ||
      verification.availability === 'insufficient_evidence'
    ) {
      return {
        likesPrepared: 0,
        commentsPrepared: 0,
        profileReviewsPrepared: 0,
        postsIdentified: 0,
        profilesVerified: 0,
        profilesUnavailable: 1,
        awaitingVerification: 0,
        failed: 0,
        availability: verification.availability,
        skippedReason: verification.detail,
      };
    }

    const profileUrl =
      verification.verifiedProfileUrl ?? (input.platform === 'instagram' ? biz.instagram_url : biz.tiktok_url);
    const verifiedHandle = verification.verifiedHandle;

    // Count existing active items so we respect per-business caps
    const existingCounts = await this.dbCtx.pool.query<{ action_type: string; cnt: string }>(
      `SELECT action_type, count(*)::text AS cnt
       FROM engagement_queue_items
       WHERE business_id = $1 AND platform = $2 AND status IN ('prepared', 'confirmed')
       GROUP BY action_type`,
      [input.businessId, input.platform]
    );
    const existingLikes = Number(existingCounts.rows.find((r) => r.action_type === 'like')?.cnt ?? 0);
    const existingComments = Number(existingCounts.rows.find((r) => r.action_type === 'comment')?.cnt ?? 0);

    // Fetch up to 2 recent non-pinned verified posts first
    const postsRes = await this.dbCtx.pool.query<{
      id: string;
      post_url: string;
      caption: string | null;
      published_at: string | null;
      post_type: string | null;
      thumbnail_url: string | null;
      content_context: string | null;
      ai_analysis_summary: string | null;
    }>(
      `SELECT sp.id, sp.post_url, sp.caption, sp.published_at, sp.post_type, sp.thumbnail_url,
              sp.content_context, sp.ai_analysis_summary
       FROM social_posts sp
       WHERE sp.business_id = $1 AND sp.platform = $2
       ORDER BY sp.is_pinned ASC, sp.published_at DESC NULLS LAST, sp.created_at DESC
       LIMIT 2`,
      [input.businessId, input.platform]
    );

    // If profile is verified available (or browser auth is needed) yet no accessible posts exist,
    // create ONE clearly labeled Assisted Profile Review task (never an empty comment box!)
    if (postsRes.rows.length === 0) {
      if (!profileUrl) {
        return {
          likesPrepared: 0,
          commentsPrepared: 0,
          profileReviewsPrepared: 0,
          postsIdentified: 0,
          profilesVerified: verification.availability === 'verified' ? 1 : 0,
          profilesUnavailable: 0,
          awaitingVerification: 0,
          failed: 0,
          availability: verification.availability,
          skippedReason: 'No verified profile URL or accessible posts found.',
        };
      }

      const reviewKey = `${input.businessId}:${input.platform}:profile_review:${profileUrl}`;
      const reviewReason =
        verification.availability === 'auth_required'
          ? `Connect your ${input.platform === 'instagram' ? 'Instagram' : 'TikTok'} browser session to verify recent posts, or open the profile to review manually.`
          : verification.availability === 'temporary_error'
            ? `${input.platform === 'instagram' ? 'Instagram' : 'TikTok'} returned a temporary loading error while checking recent posts. Retry research or open the profile to inspect manually.`
            : `Verified @${verifiedHandle ?? biz.name} is accessible, but no recent public posts could be extracted automatically. Open the profile to review manually.`;

      const ins = await this.dbCtx.pool.query(
        `INSERT INTO engagement_queue_items (
           id, session_id, business_id, lead_id, platform, action_type, workflow_state, verified_handle,
           profile_url, execution_mode, status, dedupe_key, reason, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,'profile_review','profile_review_required',$6,$7,'assisted','prepared',$8,$9,$10,$10)
         ON CONFLICT (dedupe_key) DO NOTHING
         RETURNING id`,
        [
          crypto.randomUUID(),
          input.sessionId ?? null,
          input.businessId,
          lead?.id ?? null,
          input.platform,
          verifiedHandle,
          profileUrl,
          reviewKey,
          reviewReason,
          now,
        ]
      );
      const profileReviewsPrepared = ins.rows.length > 0 ? 1 : 0;
      return {
        likesPrepared: 0,
        commentsPrepared: 0,
        profileReviewsPrepared,
        postsIdentified: 0,
        profilesVerified: verification.availability === 'verified' ? 1 : 0,
        profilesUnavailable: 0,
        awaitingVerification: 0,
        failed: 0,
        availability: verification.availability,
      };
    }

    // Real posts were found! Skip any stale unconfirmed profile_review item for this business+platform
    await this.dbCtx.pool.query(
      `UPDATE engagement_queue_items
       SET status = 'skipped', workflow_state = 'skipped',
           reason = 'Replaced by verified recent post engagement opportunities.',
           updated_at = $3
       WHERE business_id = $1 AND platform = $2 AND action_type = 'profile_review' AND status = 'prepared'`,
      [input.businessId, input.platform, now]
    );

    let likesPrepared = 0;
    let commentsPrepared = 0;

    for (const post of postsRes.rows) {
      // 1. Like opportunity
      if (existingLikes + likesPrepared < MAX_LIKES_PER_BUSINESS) {
        const likeKey = `${input.businessId}:${input.platform}:like:${post.post_url}`;
        const ins = await this.dbCtx.pool.query(
          `INSERT INTO engagement_queue_items (
             id, session_id, business_id, lead_id, platform, action_type, workflow_state, verified_handle,
             post_id, post_url, post_caption, post_thumbnail_url, post_published_at, post_type,
             ai_analysis_summary, profile_url, execution_mode, status, dedupe_key, reason, created_at, updated_at
           ) VALUES ($1,$2,$3,$4,$5,'like','like_opportunity',$6,$7,$8,$9,$10,$11,$12,$13,$14,'assisted','prepared',$15,$16,$17,$17)
           ON CONFLICT (dedupe_key) DO NOTHING
           RETURNING id`,
          [
            crypto.randomUUID(),
            input.sessionId ?? null,
            input.businessId,
            lead?.id ?? null,
            input.platform,
            verifiedHandle,
            post.id,
            post.post_url,
            post.caption,
            post.thumbnail_url,
            post.published_at,
            post.post_type ?? 'post',
            post.ai_analysis_summary,
            profileUrl,
            likeKey,
            'Recent verified business post suitable for a genuine appreciation like.',
            now,
          ]
        );
        if (ins.rows.length > 0) likesPrepared += 1;
      }

      // 2. Genuine AI-analyzed contextual comment opportunity
      const contextText = (post.caption || post.content_context || '').trim();
      if (existingComments + commentsPrepared < MAX_COMMENTS_PER_BUSINESS) {
        const commentKey = `${input.businessId}:${input.platform}:comment:${post.post_url}`;
        const existingCommentRow = await this.dbCtx.pool.query<{ id: string }>(
          `SELECT id FROM engagement_queue_items WHERE dedupe_key = $1 LIMIT 1`,
          [commentKey]
        );
        if (!existingCommentRow.rows[0]) {
          const drafted = await this.analyzeAndDraftComment({
            businessName: biz.name,
            industry: biz.industry,
            city: biz.city,
            handle: verifiedHandle,
            bio: verification.bio,
            platform: input.platform,
            postType: post.post_type ?? 'post',
            caption: post.caption,
            visualAlt: post.content_context,
          });

          if (drafted.analysisSummary) {
            await this.dbCtx.pool
              .query(`UPDATE social_posts SET ai_analysis_summary = $2 WHERE id = $1`, [post.id, drafted.analysisSummary])
              .catch(() => undefined);
          }

          const workflowState: EngagementWorkflowState = drafted.comment ? 'comment_prepared' : 'post_identified';
          const reason = drafted.comment
            ? 'AI-analyzed contextual comment tailored to this specific post (non-promotional).'
            : drafted.holdReason ?? 'Post identified; waiting for AI availability or richer post context before drafting a comment.';

          const ins = await this.dbCtx.pool.query(
            `INSERT INTO engagement_queue_items (
               id, session_id, business_id, lead_id, platform, action_type, workflow_state, verified_handle,
               post_id, post_url, post_caption, post_thumbnail_url, post_published_at, post_type,
               ai_analysis_summary, profile_url, suggested_text, execution_mode, status, dedupe_key, reason, created_at, updated_at
             ) VALUES ($1,$2,$3,$4,$5,'comment',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'assisted','prepared',$17,$18,$19,$19)
             ON CONFLICT (dedupe_key) DO NOTHING
             RETURNING id`,
            [
              crypto.randomUUID(),
              input.sessionId ?? null,
              input.businessId,
              lead?.id ?? null,
              input.platform,
              workflowState,
              verifiedHandle,
              post.id,
              post.post_url,
              post.caption ?? (contextText ? contextText : null),
              post.thumbnail_url,
              post.published_at,
              post.post_type ?? 'post',
              drafted.analysisSummary,
              profileUrl,
              drafted.comment,
              commentKey,
              reason,
              now,
            ]
          );
          if (ins.rows.length > 0) commentsPrepared += 1;
        }
      }
    }

    if (likesPrepared > 0 || commentsPrepared > 0) {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships
         SET stage = CASE WHEN stage IN ('newly_discovered','qualified') THEN 'engagement_ready' ELSE stage END,
             stage_reason = CASE WHEN stage IN ('newly_discovered','qualified')
               THEN 'Verified recent social posts identified and contextual engagement opportunities prepared.'
               ELSE stage_reason END,
             updated_at = $2
         WHERE business_id = $1`,
        [input.businessId, now]
      );
    }

    return {
      likesPrepared,
      commentsPrepared,
      profileReviewsPrepared: 0,
      postsIdentified: postsRes.rows.length,
      profilesVerified: verification.availability === 'verified' ? 1 : 0,
      profilesUnavailable: 0,
      awaitingVerification: 0,
      failed: 0,
      availability: verification.availability,
    };
  }

  /**
   * Uses configured AI providers (respecting Free-Only / Economy rules) to understand the post
   * and draft a short, natural, specific, non-promotional comment.
   * Strictly rejects em dashes, en dashes, robotic filler, or repeated generic praise.
   * Never silently substitutes a fake generic comment when AI is unavailable or context is missing.
   */
  async analyzeAndDraftComment(input: {
    businessName: string;
    industry: string;
    city: string | null;
    handle: string | null;
    bio: string | null;
    platform: 'instagram' | 'tiktok';
    postType: string;
    caption: string | null;
    visualAlt: string | null;
  }): Promise<{ analysisSummary: string | null; comment: string | null; holdReason?: string }> {
    const caption = (input.caption ?? '').trim();
    const visualAlt = (input.visualAlt ?? '').trim();
    const hasMeaningfulContext = caption.length >= 10 || visualAlt.length >= 12;

    if (!hasMeaningfulContext) {
      return {
        analysisSummary: `Recent ${input.postType} by ${input.businessName} (${input.industry}) without readable caption text.`,
        comment: null,
        holdReason: 'Post has no readable caption or accessible description yet. Open the post to inspect before commenting.',
      };
    }

    try {
      const prompt = [
        `Business: ${input.businessName} (${input.industry}${input.city ? `, ${input.city}` : ''})${input.handle ? ` @${input.handle}` : ''}`,
        input.bio ? `Bio: ${input.bio.slice(0, 180)}` : '',
        `Platform: ${input.platform} (${input.postType})`,
        caption ? `Post caption: "${caption.slice(0, 380)}"` : '',
        visualAlt && visualAlt !== caption ? `Accessible image description: "${visualAlt.slice(0, 240)}"` : '',
        '',
        'Return compact JSON with two keys: {"analysisSummary": "...", "comment": "..."}.',
        'Rules:',
        '1. analysisSummary: 1 short sentence describing what the post actually shows or highlights based strictly on the provided caption/description.',
        '2. comment: ONE short, natural, warm, specific human comment (8 to 20 words) that references a real detail from this post.',
        '3. Never use em dashes or en dashes. Use simple commas or periods only.',
        '4. Never pitch websites or services, never use hashtags, never write generic praise like "Amazing work!" or "Love this!", and never pretend to be a past customer.',
      ]
        .filter(Boolean)
        .join('\n');

      const res = await this.aiRouter.route({
        category: 'comment_drafting',
        systemPrompt:
          'You analyze verified local business social posts and write brief, authentic, human-sounding community comments. Never use em dashes or en dashes. Never fabricate visual details not given in the input.',
        prompt,
        maxOutputTokens: 320,
      });

      if (!res.success || !res.outputText) {
        return {
          analysisSummary: null,
          comment: null,
          holdReason: res.reason ?? 'AI provider is temporarily unavailable. Draft held until AI recovers.',
        };
      }

      const parsed = parseAiCommentResponse(res.outputText);
      if (!parsed.comment) {
        return {
          analysisSummary: parsed.analysisSummary,
          comment: null,
          holdReason: 'AI returned no usable comment text. Held for manual review or regeneration.',
        };
      }

      const validated = validateCustomerReplyText(parsed.comment, {
        kind: 'comment_thread',
        maxLength: 220,
      });

      if (!validated.valid || isGenericComment(validated.replyText)) {
        return {
          analysisSummary: parsed.analysisSummary,
          comment: null,
          holdReason: !validated.valid
            ? `Draft held by quality guard: ${validated.reason}`
            : 'Draft held because generated text was too generic.',
        };
      }

      return {
        analysisSummary: parsed.analysisSummary,
        comment: validated.replyText,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn('relationship-engagement', `AI comment drafting paused for ${input.businessName}: ${msg}`);
      return {
        analysisSummary: null,
        comment: null,
        holdReason: 'AI temporarily unavailable. Post is saved and draft can be generated once AI is ready.',
      };
    }
  }

  /**
   * Regenerates an AI comment draft for a specific existing queue item when the user clicks Regenerate
   * or after AI recovers from a temporary outage.
   */
  async regenerateCommentForItem(id: string): Promise<EngagementQueueItemDTO> {
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT q.*, b.name AS business_name, b.industry, b.city, sp.bio_text, p.content_context
       FROM engagement_queue_items q
       JOIN businesses b ON b.id = q.business_id
       LEFT JOIN social_profiles sp ON sp.business_id = q.business_id AND sp.platform = q.platform
       LEFT JOIN social_posts p ON p.id = q.post_id
       WHERE q.id = $1 LIMIT 1`,
      [id]
    );
    const row = res.rows[0];
    if (!row) throw new Error('Engagement item not found.');

    const drafted = await this.analyzeAndDraftComment({
      businessName: String(row.business_name),
      industry: String(row.industry || 'local business'),
      city: (row.city as string) ?? null,
      handle: (row.verified_handle as string) ?? null,
      bio: (row.bio_text as string) ?? null,
      platform: row.platform === 'tiktok' ? 'tiktok' : 'instagram',
      postType: String(row.post_type || 'post'),
      caption: (row.post_caption as string) ?? null,
      visualAlt: (row.content_context as string) ?? null,
    });

    const now = new Date().toISOString();
    await this.dbCtx.pool.query(
      `UPDATE engagement_queue_items
       SET suggested_text = COALESCE($2, suggested_text),
           ai_analysis_summary = COALESCE($3, ai_analysis_summary),
           workflow_state = CASE WHEN $2 IS NOT NULL THEN 'comment_prepared' ELSE workflow_state END,
           reason = COALESCE($4, reason),
           updated_at = $5
       WHERE id = $1`,
      [
        id,
        drafted.comment,
        drafted.analysisSummary,
        drafted.comment ? 'AI-analyzed contextual comment tailored to this post.' : drafted.holdReason ?? null,
        now,
      ]
    );

    const items = await this.listQueue();
    return items.find((i) => i.id === id)!;
  }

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

    if (
      Boolean(r.contact_opted_out) ||
      r.stage === 'do_not_contact' ||
      r.stage === 'not_interested' ||
      r.stage === 'client_acquired'
    ) {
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
      firstInteractionMs && Number.isFinite(firstInteractionMs) ? (Date.now() - firstInteractionMs) / 86_400_000 : 0;

    let nextStage = String(r.stage) as RelationshipPipelineStage;
    let nextReason = String(r.stage_reason || '');

    if (
      outreachAttempts > 0 &&
      nextStage !== 'interested' &&
      nextStage !== 'demo_requested' &&
      nextStage !== 'proposal_sent'
    ) {
      nextStage = 'contacted';
      nextReason = 'Personalized outreach sent; waiting for response (no duplicate follow-up sent).';
    } else if (strongSignal) {
      nextStage = 'outreach_ready';
      nextReason =
        replies > 0 || incomingMsgs > 0
          ? 'Strong interest signal: business replied or messaged directly. Ready for personalized JaniduDev introduction.'
          : 'Strong interest signal recorded. Ready for personalized outreach.';
    } else if (confirmedComments > 0 && daysSinceInteraction >= reviewDays) {
      nextStage = 'outreach_ready';
      nextReason = `Completed ${reviewDays}-day review window after genuine confirmed comment engagement. Ready for low-pressure outreach review.`;
    } else if (confirmedComments > 0 || confirmedLikes > 0) {
      nextStage = 'engaged';
      nextReason = `Confirmed interaction recorded (${confirmedLikes} like(s), ${confirmedComments} comment(s)); observing ${reviewDays}-day relationship window before outreach.`;
    }

    if (nextStage !== r.stage || nextReason !== r.stage_reason) {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships SET stage = $2, stage_reason = $3, strong_signal_detected = $4, updated_at = $5 WHERE business_id = $1`,
        [businessId, nextStage, nextReason, strongSignal, new Date().toISOString()]
      );
      r.stage = nextStage;
      r.stage_reason = nextReason;
      r.strong_signal_detected = strongSignal;
    }

    return this.mapRelationship(r);
  }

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
    }>(`SELECT id, name, industry, city, instagram_url, tiktok_url FROM businesses WHERE id = $1 LIMIT 1`, [
      input.businessId,
    ]);
    const biz = bizRes.rows[0];
    if (!biz) throw new Error('Business not found.');

    const existingOutreach = await this.dbCtx.pool.query<{ id: string }>(
      `SELECT id FROM engagement_queue_items WHERE business_id = $1 AND action_type = 'outreach' AND status IN ('prepared','confirmed') LIMIT 1`,
      [input.businessId]
    );
    if (existingOutreach.rows[0]) {
      throw new Error(`Outreach already prepared or sent for ${biz.name} (duplicate cross-platform outreach prevented).`);
    }

    const leadRes = await this.dbCtx.pool.query<{ id: string; website_status: string | null; do_not_contact: boolean }>(
      `SELECT id, website_status, do_not_contact FROM leads WHERE business_id = $1 LIMIT 1`,
      [input.businessId]
    );
    const lead = leadRes.rows[0];
    if (lead?.do_not_contact) throw new Error('Business opted out (Do Not Contact).');

    const noWebsite =
      !lead?.website_status ||
      lead.website_status === 'no_verified_website' ||
      lead.website_status === 'social_media_only' ||
      lead.website_status === 'third_party_booking_only';

    const message = normalizeCustomerPunctuation(
      noWebsite
        ? `Hi ${biz.name} team! I came across your page and really enjoy your work. I'm Janidu from JaniduDev (janidudev.com), and I noticed you do not have a dedicated website yet. A clean, mobile-friendly site with easy booking can help turn profile visitors into booked clients. Happy to put together a quick free concept preview if you'd like to see how it could look, no pressure at all.`
        : `Hi ${biz.name} team! I came across your page and took a look at your website. I'm Janidu from JaniduDev (janidudev.com), and I spotted a few mobile speed and booking flow improvements that could help bring in more enquiries. Happy to share a quick free redesign concept if you're open to taking a look.`
    );

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const dedupeKey = `${input.businessId}:cross_platform:outreach`;
    const profileUrl = input.platform === 'instagram' ? biz.instagram_url : biz.tiktok_url;
    const urlCheck = validateSocialProfileUrl(profileUrl, input.platform);

    await this.dbCtx.pool.query(
      `INSERT INTO engagement_queue_items (
         id, session_id, business_id, lead_id, platform, action_type, workflow_state, verified_handle,
         profile_url, suggested_text, execution_mode, status, dedupe_key, reason, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,'outreach','ready_for_assisted',$6,$7,$8,'assisted','prepared',$9,$10,$11,$11)`,
      [
        id,
        input.sessionId ?? null,
        input.businessId,
        lead?.id ?? null,
        input.platform,
        urlCheck.handle,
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

  /**
   * Confirms a completed interaction honestly:
   * - `profile_review` marks status = 'reviewed' with confirmation_source = 'review_only' and
   *   NEVER increments confirmed likes/comments/outreach counters or displays as a confirmed interaction.
   * - `like`, `comment`, and `outreach` mark status = 'confirmed', workflow_state = 'confirmed',
   *   record confirmation_source ('user_confirmed' or 'platform_verified'), and update relationship history.
   */
  async confirmQueueItem(
    id: string,
    editedText?: string,
    confirmationSource: ConfirmationSource = 'user_confirmed'
  ): Promise<EngagementQueueItemDTO> {
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM engagement_queue_items WHERE id = $1 LIMIT 1`,
      [id]
    );
    const row = res.rows[0];
    if (!row) throw new Error('Engagement item not found.');

    const now = new Date().toISOString();
    const actionType = String(row.action_type);
    const bizId = String(row.business_id);

    if (actionType === 'profile_review') {
      await this.dbCtx.pool.query(
        `UPDATE engagement_queue_items
         SET status = 'reviewed',
             workflow_state = 'profile_review_required',
             confirmation_source = 'review_only',
             confirmed_at = $2,
             updated_at = $2
         WHERE id = $1`,
        [id, now]
      );
      const items = await this.listQueue();
      return items.find((i) => i.id === id)!;
    }

    const rawFinalText = editedText !== undefined ? editedText : (row.suggested_text as string | null);
    const finalText = rawFinalText ? normalizeCustomerPunctuation(rawFinalText) : null;
    const effectiveSource: ConfirmationSource =
      confirmationSource === 'platform_verified' ? 'platform_verified' : 'user_confirmed';

    await this.dbCtx.pool.query(
      `UPDATE engagement_queue_items
       SET status = 'confirmed',
           workflow_state = 'confirmed',
           confirmation_source = $2,
           suggested_text = $3,
           confirmed_at = $4,
           updated_at = $4
       WHERE id = $1`,
      [id, effectiveSource, finalText, now]
    );

    await this.ensureRelationship(bizId, (row.lead_id as string) ?? null, 'qualified');

    if (actionType === 'like') {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships
         SET confirmed_likes_count = confirmed_likes_count + 1,
             first_interaction_at = COALESCE(first_interaction_at, $2),
             last_interaction_at = $2,
             updated_at = $2
         WHERE business_id = $1`,
        [bizId, now]
      );
    } else if (actionType === 'comment') {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships
         SET confirmed_comments_count = confirmed_comments_count + 1,
             first_interaction_at = COALESCE(first_interaction_at, $2),
             last_interaction_at = $2,
             updated_at = $2
         WHERE business_id = $1`,
        [bizId, now]
      );
    } else if (actionType === 'outreach') {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships
         SET outreach_attempts_count = outreach_attempts_count + 1,
             first_interaction_at = COALESCE(first_interaction_at, $2),
             last_interaction_at = $2,
             updated_at = $2
         WHERE business_id = $1`,
        [bizId, now]
      );
    }

    // Record into engagement_history for persistent relationship audit trail (only for real interactions with a lead)
    if (row.lead_id) {
      await this.dbCtx.pool
        .query(
          `INSERT INTO engagement_history (
             id, lead_id, platform, action_type, execution_mode, target_url, content_text, outcome, executed_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            crypto.randomUUID(),
            String(row.lead_id),
            String(row.platform),
            actionType,
            effectiveSource === 'platform_verified' ? 'platform_verified' : 'user_assisted',
            (row.post_url as string) ?? (row.profile_url as string) ?? null,
            finalText,
            'confirmed',
            now,
          ]
        )
        .catch(() => undefined);
    }

    await this.evaluateRelationship(bizId);
    const items = await this.listQueue();
    return items.find((i) => i.id === id)!;
  }

  async skipQueueItem(id: string): Promise<void> {
    await this.dbCtx.pool.query(
      `UPDATE engagement_queue_items
       SET status = 'skipped', workflow_state = 'skipped', updated_at = $2
       WHERE id = $1`,
      [id, new Date().toISOString()]
    );
  }

  async recordStrongSignal(
    businessId: string,
    signalType: 'reply' | 'dm' | 'interest'
  ): Promise<BusinessRelationshipDTO | null> {
    await this.ensureRelationship(businessId, null, 'qualified');
    const now = new Date().toISOString();
    if (signalType === 'reply') {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships
         SET business_replies_count = business_replies_count + 1,
             strong_signal_detected = TRUE,
             last_interaction_at = $2,
             updated_at = $2
         WHERE business_id = $1`,
        [businessId, now]
      );
    } else if (signalType === 'dm') {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships
         SET incoming_messages_count = incoming_messages_count + 1,
             strong_signal_detected = TRUE,
             last_interaction_at = $2,
             updated_at = $2
         WHERE business_id = $1`,
        [businessId, now]
      );
    } else {
      await this.dbCtx.pool.query(
        `UPDATE business_relationships
         SET strong_signal_detected = TRUE,
             stage = 'interested',
             stage_reason = 'Business expressed direct interest in website development.',
             last_interaction_at = $2,
             updated_at = $2
         WHERE business_id = $1`,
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
      `UPDATE business_relationships
       SET stage = $2,
           stage_reason = COALESCE($3, stage_reason),
           contact_opted_out = CASE WHEN $4 THEN TRUE ELSE contact_opted_out END,
           updated_at = $5
       WHERE business_id = $1`,
      [businessId, stage, reason ?? null, optedOut, now]
    );
    if (optedOut) {
      await this.dbCtx.pool.query(`UPDATE leads SET do_not_contact = TRUE, updated_at = $2 WHERE business_id = $1`, [
        businessId,
        now,
      ]);
    }
    return this.evaluateRelationship(businessId);
  }

  async listQueue(filter?: {
    platform?: 'instagram' | 'tiktok';
    actionType?: 'like' | 'comment' | 'outreach' | 'profile_review';
    status?: string;
    workflowState?: string;
  }): Promise<EngagementQueueItemDTO[]> {
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT q.*,
              b.name AS business_name,
              b.industry AS business_industry,
              b.city AS business_city,
              b.country AS business_country,
              l.website_status,
              sp.handle AS sp_handle,
              COALESCE(sp.profile_availability, 'unverified') AS profile_availability,
              COALESCE(r.stage, 'qualified') AS rel_stage,
              COALESCE(r.confirmed_likes_count, 0) + COALESCE(r.confirmed_comments_count, 0) + COALESCE(r.outreach_attempts_count, 0) AS prev_interactions
       FROM engagement_queue_items q
       JOIN businesses b ON b.id = q.business_id
       LEFT JOIN leads l ON l.business_id = q.business_id
       LEFT JOIN social_profiles sp ON sp.business_id = q.business_id AND sp.platform = q.platform
       LEFT JOIN business_relationships r ON r.business_id = q.business_id
       ORDER BY
         CASE q.workflow_state
           WHEN 'comment_prepared' THEN 1
           WHEN 'like_opportunity' THEN 2
           WHEN 'ready_for_assisted' THEN 3
           WHEN 'post_identified' THEN 4
           WHEN 'awaiting_verification' THEN 5
           WHEN 'profile_review_required' THEN 6
           WHEN 'confirmed' THEN 7
           WHEN 'failed' THEN 8
           ELSE 9
         END ASC,
         q.updated_at DESC
       LIMIT 250`
    );

    return res.rows
      .map((r) => {
        const actionType = (r.action_type as EngagementQueueItemDTO['actionType']) || 'comment';
        const status = (r.status as EngagementQueueItemDTO['status']) || 'prepared';
        const workflowState = ((r.workflow_state as EngagementWorkflowState) ||
          (status === 'confirmed' && actionType !== 'profile_review'
            ? 'confirmed'
            : status === 'skipped'
              ? 'skipped'
              : status === 'failed'
                ? 'failed'
                : actionType === 'profile_review'
                  ? 'profile_review_required'
                  : actionType === 'like'
                    ? 'like_opportunity'
                    : 'comment_prepared')) as EngagementWorkflowState;

        const profileUrl = (r.profile_url as string) ?? null;
        const platform = (r.platform === 'tiktok' ? 'tiktok' : 'instagram') as 'instagram' | 'tiktok';
        const extractedHandle =
          (r.verified_handle as string) ??
          (r.sp_handle as string) ??
          validateSocialProfileUrl(profileUrl, platform).handle;

        return {
          id: String(r.id),
          sessionId: (r.session_id as string) ?? null,
          businessId: String(r.business_id),
          businessName: String(r.business_name),
          businessIndustry: (r.business_industry as string) ?? null,
          businessCity: (r.business_city as string) ?? null,
          businessCountry: (r.business_country as string) ?? null,
          websiteStatus: (r.website_status as string) ?? null,
          leadId: (r.lead_id as string) ?? null,
          platform,
          actionType,
          workflowState,
          verifiedHandle: extractedHandle ?? null,
          profileAvailability: ((r.profile_availability as ProfileAvailabilityStatus) || 'unverified') as ProfileAvailabilityStatus,
          postId: (r.post_id as string) ?? null,
          postUrl: (r.post_url as string) ?? null,
          postCaption: (r.post_caption as string) ?? null,
          postThumbnailUrl: (r.post_thumbnail_url as string) ?? null,
          postPublishedAt: (r.post_published_at as string) ?? null,
          postType: (r.post_type as string) ?? null,
          aiAnalysisSummary: (r.ai_analysis_summary as string) ?? null,
          profileUrl,
          suggestedText: (r.suggested_text as string) ?? null,
          executionMode: (r.execution_mode === 'zernio_supported' ? 'zernio_supported' : 'assisted') as
            | 'assisted'
            | 'zernio_supported',
          status,
          confirmationSource: (r.confirmation_source as ConfirmationSource) ?? null,
          reason: (r.reason as string) ?? null,
          errorMessage: (r.error_message as string) ?? null,
          relationshipStage: (r.rel_stage as RelationshipPipelineStage) || 'qualified',
          previousInteractionsCount: Number(r.prev_interactions ?? 0),
          confirmedAt: (r.confirmed_at as string) ?? null,
          createdAt: String(r.created_at),
        };
      })
      .filter((item) => {
        if (filter?.platform && item.platform !== filter.platform) return false;
        if (filter?.actionType && item.actionType !== filter.actionType) return false;
        if (filter?.status && item.status !== filter.status) return false;
        if (filter?.workflowState && item.workflowState !== filter.workflowState) return false;
        return true;
      });
  }

  async listRelationships(stage?: string): Promise<BusinessRelationshipDTO[]> {
    await this.dbCtx.pool.query(
      `INSERT INTO business_relationships (business_id, lead_id, stage, stage_reason, first_discovered_at, updated_at)
       SELECT l.business_id, l.id, 'qualified', 'Qualified business opportunity ready for engagement research.', COALESCE(b.discovered_at, l.created_at), l.updated_at
       FROM leads l
       JOIN businesses b ON b.id = l.business_id
       WHERE COALESCE(l.rejection_reason, '') = ''
         AND b.verification_status <> 'rejected'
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
   * Prepares verified engagement opportunities for qualified leads, running Instagram and TikTok
   * in parallel and completely independently so a TikTok verification challenge never blocks Instagram.
   */
  async prepareQueueForQualifiedLeads(limit = 20): Promise<PrepareQualifiedQueueSummary> {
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
         AND b.verification_status <> 'rejected'
       ORDER BY l.score DESC, l.updated_at DESC
       LIMIT $1`,
      [Math.max(1, Math.min(60, limit))]
    );

    const igIds: string[] = [];
    const ttIds: string[] = [];
    const uniqueBizIds = new Set<string>();

    for (const row of res.rows) {
      if (row.instagram_url || row.primary_platform === 'instagram' || row.primary_platform === 'both') {
        igIds.push(row.business_id);
        uniqueBizIds.add(row.business_id);
      }
      if (row.tiktok_url || row.primary_platform === 'tiktok' || row.primary_platform === 'both') {
        ttIds.push(row.business_id);
        uniqueBizIds.add(row.business_id);
      }
    }

    const summary: PrepareQualifiedQueueSummary = {
      businessesProcessed: uniqueBizIds.size,
      profilesVerified: 0,
      profilesUnavailable: 0,
      postsIdentified: 0,
      likesPrepared: 0,
      commentsPrepared: 0,
      profileReviewsPrepared: 0,
      awaitingVerification: 0,
      failed: 0,
      instagramProcessed: 0,
      tiktokProcessed: 0,
      tiktokPausedForVerification: false,
      instagramPausedForVerification: false,
    };

    const runPlatformLane = async (platform: 'instagram' | 'tiktok', bizIds: string[]) => {
      for (const businessId of bizIds) {
        if (this.browserConnections && (await this.browserConnections.isVerificationRequired(platform))) {
          if (platform === 'tiktok') summary.tiktokPausedForVerification = true;
          else summary.instagramPausedForVerification = true;
          // Stop further browser navigation on the paused platform immediately
          break;
        }
        const out = await this.prepareEngagementForBusiness({
          businessId,
          platform,
          sessionId: null,
        });
        if (platform === 'instagram') summary.instagramProcessed += 1;
        else summary.tiktokProcessed += 1;

        summary.profilesVerified += out.profilesVerified;
        summary.profilesUnavailable += out.profilesUnavailable;
        summary.postsIdentified += out.postsIdentified;
        summary.likesPrepared += out.likesPrepared;
        summary.commentsPrepared += out.commentsPrepared;
        summary.profileReviewsPrepared += out.profileReviewsPrepared;
        summary.awaitingVerification += out.awaitingVerification;
        summary.failed += out.failed;

        if (out.availability === 'verification_challenge') {
          if (platform === 'tiktok') summary.tiktokPausedForVerification = true;
          else summary.instagramPausedForVerification = true;
          break;
        }
      }
    };

    // Parallel, strictly independent platform lanes (IG continues even if TikTok pauses on verification)
    await Promise.all([runPlatformLane('instagram', igIds), runPlatformLane('tiktok', ttIds)]);

    return summary;
  }
}
