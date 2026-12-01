import crypto from 'node:crypto';
import fs from 'node:fs';
import type { DatabaseContext } from '../database/client';
import type { AppLogger } from '../logging/logger';
import { TARGET_COUNTRIES } from '../../shared/constants/domain';
import type { WebsiteQualityCategoryScore } from '../auditing/website-quality-engine';

export const CRM_PIPELINE_STAGES = [
  'discovered',
  'verified',
  'qualified',
  'engagement_prepared',
  'engagement_confirmed',
  'outreach_prepared',
  'contacted',
  'replied',
  'interested',
  'demo_requested',
  'proposal_sent',
  'client_acquired',
  'not_interested',
  'do_not_contact',
] as const;

export type CrmStage = (typeof CRM_PIPELINE_STAGES)[number];

export interface SocialLeadSummaryDTO {
  id: string;
  businessId: string;
  businessName: string;
  primaryPlatform: 'instagram' | 'tiktok' | 'both' | null;
  instagramHandle: string | null;
  instagramUrl: string | null;
  tiktokHandle: string | null;
  tiktokUrl: string | null;
  country: string;
  city: string | null;
  industry: string;
  websiteUrl: string | null;
  websiteStatus: string;
  websiteQualityScore: number | null;
  opportunityScore: number;
  verificationStatus: string;
  verificationConfidence: number;
  activityStatus: string;
  recommendedService: string;
  stage: string;
  crmStage: CrmStage;
  engagementStatus: string;
  outreachStatus: string;
  doNotContact: boolean;
  rejectionReason: string | null;
  reasons: Array<{ factor: string; points: number; maxPoints: number; certainty: string; reason: string }>;
  updatedAt: string;
}

export interface BusinessDetailDTO {
  lead: SocialLeadSummaryDTO;
  business: {
    id: string;
    name: string;
    country: string;
    city: string | null;
    address: string | null;
    industry: string;
    websiteUrl: string | null;
    publicEmail: string | null;
    publicPhone: string | null;
    discoverySource: string;
    sourceReference: string | null;
    discoveredAt: string;
  };
  socialProfiles: Array<{
    id: string;
    platform: string;
    handle: string;
    profileUrl: string;
    displayName: string | null;
    category: string | null;
    location: string | null;
    websiteLink: string | null;
    followersCount: number | null;
    postsCount: number | null;
    bioText: string | null;
    lastPostAt: string | null;
    discoverySource: string | null;
    verificationStatus: string;
    activityStatus: string;
    evidence: Record<string, unknown>;
    verifiedAt: string | null;
  }>;
  latestAudit: {
    id: string;
    url: string;
    finalUrl: string | null;
    auditEngine: string;
    status: string;
    websiteClassification: string | null;
    qualityScore: number | null;
    coveragePct: number | null;
    httpStatus: number | null;
    isReachable: boolean;
    hasHttps: boolean;
    hasMobileViewport: boolean | null;
    horizontalOverflowMobile: boolean | null;
    pageTitle: string | null;
    metaDescription: string | null;
    hasContactInfo: boolean;
    hasBookingIndicator: boolean;
    performanceLoadMs: number | null;
    accessibilityScore: number | null;
    categories: WebsiteQualityCategoryScore[];
    desktopScreenshotDataUrl: string | null;
    mobileScreenshotDataUrl: string | null;
    auditedAt: string;
  } | null;
  socialPosts: Array<{
    id: string;
    platform: string;
    postUrl: string;
    caption: string | null;
    publishedAt: string | null;
  }>;
  engagementDrafts: Array<{
    id: string;
    platform: string;
    targetUrl: string | null;
    contentContext: string;
    draftText: string;
    status: string;
    createdAt: string;
  }>;
  outreachHistory: Array<{
    id: string;
    platform: string;
    eventType: string;
    status: string;
    messageText: string | null;
    notes: string | null;
    createdAt: string;
  }>;
}

const TARGET_COUNTRY_SET = new Set<string>(TARGET_COUNTRIES.map((c) => c.code));
const PRIORITY_INDUSTRIES = new Set([
  'salons',
  'hair salons',
  'beauty salons',
  'barbershops',
  'spas',
  'nail salons',
  'restaurants',
  'cafés',
  'cafes',
  'bakeries',
  'cleaning companies',
  'cleaning services',
  'cleaning businesses',
  'landscaping',
  'landscaping companies',
  'auto detailing',
  'auto detailing businesses',
  'auto repair',
  'fitness studios',
  'photography',
  'pet grooming',
]);

function readImageAsDataUrl(filePath: string | null): string | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > 4_000_000) return null; // safety cap 4 MB
    const buf = fs.readFileSync(filePath);
    return `data:image/png;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * Agent 4 (Lead Qualification Agent) + Agent 6 (Client Relationship & Outreach Agent).
 * Keeps Website Quality Score strictly separate from Lead Opportunity Score.
 * Never invents purchasing intent, budget, or fake engagement outcomes.
 */
export class SocialLeadQualifierAndCrmService {
  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly logger: AppLogger
  ) {}

  async qualifyBusiness(
    businessId: string,
    minOpportunityThreshold = 55
  ): Promise<{ qualified: boolean; opportunityScore: number; websiteQualityScore: number | null; rejectionReason: string | null }> {
    const [bizRes, profRes, auditRes, leadRes] = await Promise.all([
      this.dbCtx.pool.query<Record<string, unknown>>(`SELECT * FROM businesses WHERE id=$1 LIMIT 1`, [businessId]),
      this.dbCtx.pool.query<Record<string, unknown>>(`SELECT * FROM social_profiles WHERE business_id=$1`, [businessId]),
      this.dbCtx.pool.query<Record<string, unknown>>(
        `SELECT * FROM website_audits WHERE business_id=$1 ORDER BY audited_at DESC LIMIT 1`,
        [businessId]
      ),
      this.dbCtx.pool.query<Record<string, unknown>>(`SELECT * FROM leads WHERE business_id=$1 LIMIT 1`, [businessId]),
    ]);

    const biz = bizRes.rows[0];
    if (!biz) throw new Error(`Business not found: ${businessId}`);
    const profiles = profRes.rows;
    const audit = auditRes.rows[0] ?? null;
    const existingLead = leadRes.rows[0] ?? null;

    const hasIg = profiles.some((p) => p.platform === 'instagram') || Boolean(biz.instagram_url);
    const hasTt = profiles.some((p) => p.platform === 'tiktok') || Boolean(biz.tiktok_url);
    const primaryPlatform = hasIg && hasTt ? 'both' : hasIg ? 'instagram' : hasTt ? 'tiktok' : null;

    const websiteStatus = String(
      audit?.website_classification ?? (biz.website_url ? 'upgrade_opportunity' : 'no_verified_website')
    );
    const websiteQualityScore =
      typeof audit?.quality_score === 'number' ? Number(audit.quality_score) : null;

    const reasons: Array<{ factor: string; points: number; maxPoints: number; certainty: string; reason: string }> = [];

    // 1. Website Development Need (max 35)
    let webNeedPts = 0;
    let recommendedService = 'Website Consultation';
    if (websiteStatus === 'no_verified_website' || websiteStatus === 'social_media_only') {
      webNeedPts = 35;
      recommendedService = 'New Website + Online Booking';
      reasons.push({
        factor: 'website_need',
        points: 35,
        maxPoints: 35,
        certainty: 'heuristic',
        reason: 'No verified independent website found; strong opportunity for a dedicated business website.',
      });
    } else if (websiteStatus === 'third_party_booking_only') {
      webNeedPts = 32;
      recommendedService = 'Custom Website Replacing Third-Party Booking Page';
      reasons.push({
        factor: 'website_need',
        points: 32,
        maxPoints: 35,
        certainty: 'confirmed',
        reason: 'Business relies only on a third-party booking/link page without its own branded website.',
      });
    } else if (websiteStatus === 'inaccessible_or_unverified') {
      webNeedPts = 30;
      recommendedService = 'Website Recovery & Modernization';
      reasons.push({
        factor: 'website_need',
        points: 30,
        maxPoints: 35,
        certainty: 'confirmed',
        reason: 'Listed website is currently unreachable or returning errors.',
      });
    } else if (websiteStatus === 'upgrade_opportunity') {
      webNeedPts = websiteQualityScore !== null ? Math.max(12, Math.min(34, Math.round((100 - websiteQualityScore) * 0.55 + 12))) : 22;
      recommendedService = 'Website Redesign & Mobile/Booking Optimization';
      reasons.push({
        factor: 'website_need',
        points: webNeedPts,
        maxPoints: 35,
        certainty: 'confirmed',
        reason: `Audited website scored ${websiteQualityScore ?? 'N/A'}/100 with verifiable improvement opportunities.`,
      });
    } else {
      webNeedPts = 5;
      recommendedService = 'Not Priority — Strong Existing Website';
      reasons.push({
        factor: 'website_need',
        points: 5,
        maxPoints: 35,
        certainty: 'confirmed',
        reason: `Existing website scored ${websiteQualityScore ?? 'N/A'}/100 with HTTPS, mobile support, and booking cues.`,
      });
    }

    // 2. Social Media Relevance (max 20) — mandatory for social-first qualification!
    const socialPts = hasIg && hasTt ? 20 : hasIg || hasTt ? 15 : 0;
    reasons.push({
      factor: 'social_media_presence',
      points: socialPts,
      maxPoints: 20,
      certainty: hasIg || hasTt ? 'confirmed' : 'confirmed',
      reason:
        hasIg && hasTt
          ? 'Verified Instagram and TikTok profiles linked to this business.'
          : hasIg
            ? 'Verified Instagram business profile linked.'
            : hasTt
              ? 'Verified TikTok business profile linked.'
              : 'No Instagram or TikTok profile identified (cannot qualify as a social-first lead).',
    });

    // 3. Industry Relevance (max 15)
    const ind = String(biz.industry ?? '').trim().toLowerCase();
    const indPts = PRIORITY_INDUSTRIES.has(ind) ? 15 : 6;
    reasons.push({
      factor: 'industry_relevance',
      points: indPts,
      maxPoints: 15,
      certainty: 'confirmed',
      reason: PRIORITY_INDUSTRIES.has(ind)
        ? `High-fit visual local service industry (${biz.industry}).`
        : `Secondary local industry (${biz.industry}).`,
    });

    // 4. Target Market Relevance (max 15)
    const country = String(biz.country ?? '').toUpperCase();
    const marketPts = TARGET_COUNTRY_SET.has(country) ? 15 : 0;
    reasons.push({
      factor: 'target_market',
      points: marketPts,
      maxPoints: 15,
      certainty: 'confirmed',
      reason: TARGET_COUNTRY_SET.has(country)
        ? `Located in target market (${country}).`
        : `Outside configured target markets (${country}).`,
    });

    // 5. Verification Confidence (max 10)
    const verConf = Number(biz.verification_confidence ?? 75);
    const verPts = verConf >= 80 ? 10 : verConf >= 60 ? 7 : 3;
    reasons.push({
      factor: 'verification_confidence',
      points: verPts,
      maxPoints: 10,
      certainty: 'confirmed',
      reason: `Business identity evidence confidence: ${verConf}%.`,
    });

    // 6. Contact Availability (max 5)
    const hasContact = Boolean(biz.public_email || biz.public_phone);
    const contactPts = hasContact ? 5 : 2;
    reasons.push({
      factor: 'contact_availability',
      points: contactPts,
      maxPoints: 5,
      certainty: 'confirmed',
      reason: hasContact ? 'Public business phone or email available.' : 'Social profile is primary contact channel.',
    });

    const opportunityScore = Math.min(100, reasons.reduce((s, r) => s + r.points, 0));

    // Social-first strict gate: MUST have an IG or TikTok profile, verified identity,
    // genuine website opportunity (no strong existing website, no unverified inaccessible site),
    // and meet score threshold
    let qualified = true;
    let rejectionReason: string | null = null;
    if (!primaryPlatform) {
      qualified = false;
      rejectionReason = 'Directory-only business without an identified Instagram or TikTok profile.';
    } else if (verConf < 45) {
      qualified = false;
      rejectionReason = `Insufficient business identity verification evidence (${verConf}/100).`;
    } else if (websiteStatus === 'inaccessible_or_unverified') {
      qualified = false;
      rejectionReason = 'Website was temporarily inaccessible or unverified — requires re-check before qualifying as a redesign opportunity.';
    } else if (websiteStatus === 'professional_website') {
      qualified = false;
      rejectionReason = `Existing website is already strong (${websiteQualityScore}/100 with HTTPS, mobile, and booking).`;
    } else if (
      websiteStatus === 'upgrade_opportunity' &&
      websiteQualityScore !== null &&
      websiteQualityScore >= 78
    ) {
      qualified = false;
      rejectionReason = `Existing website quality (${websiteQualityScore}/100) is already strong; not a priority redesign opportunity.`;
    } else if (opportunityScore < minOpportunityThreshold) {
      qualified = false;
      rejectionReason = `Opportunity score (${opportunityScore}) below configured threshold (${minOpportunityThreshold}).`;
    }

    const now = new Date().toISOString();
    const leadId = existingLead ? String(existingLead.id) : crypto.randomUUID();
    const prevCrm = (existingLead?.crm_stage as CrmStage | undefined) ?? 'discovered';
    const nextCrm: CrmStage = !qualified
      ? prevCrm === 'discovered' || prevCrm === 'verified' || prevCrm === 'qualified'
        ? 'not_interested'
        : prevCrm
      : prevCrm === 'discovered' || prevCrm === 'verified'
        ? 'qualified'
        : prevCrm;
    const nextStage = qualified ? 'qualified' : 'archived';

    if (!existingLead) {
      await this.dbCtx.pool.query(
        `INSERT INTO leads (
           id, business_id, primary_platform, stage, crm_stage, score, website_status,
           website_quality_score, verification_confidence, recommended_service,
           engagement_status, outreach_status, rejection_reason, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'not_started','not_contacted',$11,$12,$12)`,
        [
          leadId,
          businessId,
          primaryPlatform,
          nextStage,
          nextCrm,
          opportunityScore,
          websiteStatus,
          websiteQualityScore,
          verConf,
          recommendedService,
          rejectionReason,
          now,
        ]
      );
    } else {
      await this.dbCtx.pool.query(
        `UPDATE leads
         SET primary_platform=$2, stage=$3, crm_stage=$4, score=$5, website_status=$6,
             website_quality_score=$7, verification_confidence=$8, recommended_service=$9,
             rejection_reason=$10, updated_at=$11
         WHERE id=$1`,
        [
          leadId,
          primaryPlatform,
          nextStage,
          nextCrm,
          opportunityScore,
          websiteStatus,
          websiteQualityScore,
          verConf,
          recommendedService,
          rejectionReason,
          now,
        ]
      );
    }

    await this.dbCtx.pool.query(
      `INSERT INTO lead_scores (id, lead_id, score, reasons_json, scoring_version, calculated_by, calculated_at)
       VALUES ($1,$2,$3,$4,'2.0.0-social-first','deterministic',$5)`,
      [crypto.randomUUID(), leadId, opportunityScore, JSON.stringify(reasons), now]
    );

    if (qualified && (prevCrm === 'discovered' || prevCrm === 'verified')) {
      await this.dbCtx.pool.query(
        `INSERT INTO outreach_records (id, business_id, lead_id, platform, event_type, status, notes, created_at)
         VALUES ($1,$2,$3,$4,'qualified','recorded',$5,$6)`,
        [
          crypto.randomUUID(),
          businessId,
          leadId,
          primaryPlatform ?? 'instagram',
          `Qualified (${opportunityScore}/100 opportunity, website: ${websiteStatus}${websiteQualityScore !== null ? ` ${websiteQualityScore}/100` : ''}) — ${recommendedService}`,
          now,
        ]
      );
    }

    return { qualified, opportunityScore, websiteQualityScore, rejectionReason };
  }

  async listSocialLeads(): Promise<SocialLeadSummaryDTO[]> {
    const [leadRes, profRes, scoreRes] = await Promise.all([
      this.dbCtx.pool.query<Record<string, unknown>>(
        `SELECT l.*, b.name AS business_name, b.country, b.city, b.industry, b.website_url,
                b.instagram_url, b.tiktok_url, b.verification_status
         FROM leads l
         JOIN businesses b ON b.id = l.business_id
         ORDER BY l.score DESC, l.updated_at DESC`
      ),
      this.dbCtx.pool.query<Record<string, unknown>>(`SELECT * FROM social_profiles`),
      this.dbCtx.pool.query<Record<string, unknown>>(`SELECT * FROM lead_scores ORDER BY calculated_at DESC`),
    ]);

    const profByBiz = new Map<string, Array<Record<string, unknown>>>();
    for (const p of profRes.rows) {
      const bid = String(p.business_id ?? '');
      if (!bid) continue;
      const list = profByBiz.get(bid) ?? [];
      list.push(p);
      profByBiz.set(bid, list);
    }

    const latestReasons = new Map<string, SocialLeadSummaryDTO['reasons']>();
    for (const s of scoreRes.rows) {
      const lid = String(s.lead_id);
      if (!latestReasons.has(lid)) {
        latestReasons.set(lid, JSON.parse(String(s.reasons_json || '[]')));
      }
    }

    return leadRes.rows.map((r) => {
      const bid = String(r.business_id);
      const profs = profByBiz.get(bid) ?? [];
      const ig = profs.find((p) => p.platform === 'instagram');
      const tt = profs.find((p) => p.platform === 'tiktok');
      const inferredPlatform =
        (r.primary_platform as SocialLeadSummaryDTO['primaryPlatform']) ??
        (ig && tt ? 'both' : ig || r.instagram_url ? 'instagram' : tt || r.tiktok_url ? 'tiktok' : null);

      return {
        id: String(r.id),
        businessId: bid,
        businessName: String(r.business_name),
        primaryPlatform: inferredPlatform,
        instagramHandle: ig ? String(ig.handle) : null,
        instagramUrl: ig ? String(ig.profile_url) : (r.instagram_url as string | null) ?? null,
        tiktokHandle: tt ? String(tt.handle) : null,
        tiktokUrl: tt ? String(tt.profile_url) : (r.tiktok_url as string | null) ?? null,
        country: String(r.country),
        city: (r.city as string | null) ?? null,
        industry: String(r.industry),
        websiteUrl: (r.website_url as string | null) ?? null,
        websiteStatus: String(r.website_status ?? (r.website_url ? 'upgrade_opportunity' : 'no_verified_website')),
        websiteQualityScore: typeof r.website_quality_score === 'number' ? Number(r.website_quality_score) : null,
        opportunityScore: Number(r.score ?? 0),
        verificationStatus: String(ig?.verification_status ?? tt?.verification_status ?? r.verification_status ?? 'unverified'),
        verificationConfidence: Number(r.verification_confidence ?? 0),
        activityStatus: String(ig?.activity_status ?? tt?.activity_status ?? 'activity_unavailable'),
        recommendedService: String(r.recommended_service ?? 'Website Consultation'),
        stage: String(r.stage ?? 'new'),
        crmStage: (r.crm_stage as CrmStage) ?? 'discovered',
        engagementStatus: String(r.engagement_status ?? 'not_started'),
        outreachStatus: String(r.outreach_status ?? 'not_contacted'),
        doNotContact: Boolean(r.do_not_contact),
        rejectionReason: (r.rejection_reason as string | null) ?? null,
        reasons: latestReasons.get(String(r.id)) ?? [],
        updatedAt: String(r.updated_at),
      };
    });
  }

  async getBusinessDetail(businessId: string): Promise<BusinessDetailDTO | null> {
    const allLeads = await this.listSocialLeads();
    const lead = allLeads.find((l) => l.businessId === businessId || l.id === businessId);
    if (!lead) return null;

    const [bizRes, profRes, auditRes, postsRes, draftsRes, outreachRes] = await Promise.all([
      this.dbCtx.pool.query<Record<string, unknown>>(`SELECT * FROM businesses WHERE id=$1 LIMIT 1`, [lead.businessId]),
      this.dbCtx.pool.query<Record<string, unknown>>(`SELECT * FROM social_profiles WHERE business_id=$1`, [lead.businessId]),
      this.dbCtx.pool.query<Record<string, unknown>>(
        `SELECT * FROM website_audits WHERE business_id=$1 ORDER BY audited_at DESC LIMIT 1`,
        [lead.businessId]
      ),
      this.dbCtx.pool.query<Record<string, unknown>>(
        `SELECT * FROM social_posts WHERE business_id=$1 ORDER BY fetched_at DESC LIMIT 10`,
        [lead.businessId]
      ),
      this.dbCtx.pool.query<Record<string, unknown>>(
        `SELECT * FROM engagement_drafts WHERE lead_id=$1 ORDER BY created_at DESC LIMIT 20`,
        [lead.id]
      ),
      this.dbCtx.pool.query<Record<string, unknown>>(
        `SELECT * FROM outreach_records WHERE business_id=$1 ORDER BY created_at DESC LIMIT 50`,
        [lead.businessId]
      ),
    ]);

    const biz = bizRes.rows[0];
    if (!biz) return null;
    const audit = auditRes.rows[0] ?? null;

    return {
      lead,
      business: {
        id: String(biz.id),
        name: String(biz.name),
        country: String(biz.country),
        city: (biz.city as string | null) ?? null,
        address: (biz.address as string | null) ?? null,
        industry: String(biz.industry),
        websiteUrl: (biz.website_url as string | null) ?? null,
        publicEmail: (biz.public_email as string | null) ?? null,
        publicPhone: (biz.public_phone as string | null) ?? null,
        discoverySource: String(biz.discovery_source),
        sourceReference: (biz.source_reference as string | null) ?? null,
        discoveredAt: String(biz.discovered_at),
      },
      socialProfiles: profRes.rows.map((p) => ({
        id: String(p.id),
        platform: String(p.platform),
        handle: String(p.handle),
        profileUrl: String(p.profile_url),
        displayName: (p.display_name as string | null) ?? null,
        category: (p.category as string | null) ?? null,
        location: (p.location as string | null) ?? null,
        websiteLink: (p.website_link as string | null) ?? null,
        followersCount: typeof p.followers_count === 'number' ? Number(p.followers_count) : null,
        postsCount: typeof p.posts_count === 'number' ? Number(p.posts_count) : null,
        bioText: (p.bio_text as string | null) ?? null,
        lastPostAt: (p.last_post_at as string | null) ?? null,
        discoverySource: (p.discovery_source as string | null) ?? null,
        verificationStatus: String(p.verification_status ?? 'unverified_business'),
        activityStatus: String(p.activity_status ?? 'activity_unavailable'),
        evidence: JSON.parse(String(p.verification_evidence_json || '{}')),
        verifiedAt: (p.verified_at as string | null) ?? null,
      })),
      latestAudit: audit
        ? {
            id: String(audit.id),
            url: String(audit.url),
            finalUrl: (audit.final_url as string | null) ?? null,
            auditEngine: String(audit.audit_engine),
            status: String(audit.status),
            websiteClassification: (audit.website_classification as string | null) ?? null,
            qualityScore: typeof audit.quality_score === 'number' ? Number(audit.quality_score) : null,
            coveragePct: typeof audit.coverage_pct === 'number' ? Number(audit.coverage_pct) : null,
            httpStatus: typeof audit.http_status === 'number' ? Number(audit.http_status) : null,
            isReachable: Boolean(audit.is_reachable),
            hasHttps: Boolean(audit.has_https),
            hasMobileViewport: typeof audit.has_mobile_viewport === 'boolean' ? audit.has_mobile_viewport : null,
            horizontalOverflowMobile:
              typeof audit.horizontal_overflow_mobile === 'boolean' ? audit.horizontal_overflow_mobile : null,
            pageTitle: (audit.page_title as string | null) ?? null,
            metaDescription: (audit.meta_description as string | null) ?? null,
            hasContactInfo: Boolean(audit.has_contact_info),
            hasBookingIndicator: Boolean(audit.has_booking_indicator),
            performanceLoadMs: typeof audit.performance_load_ms === 'number' ? Number(audit.performance_load_ms) : null,
            accessibilityScore: typeof audit.accessibility_score === 'number' ? Number(audit.accessibility_score) : null,
            categories: JSON.parse(String(audit.category_scores_json || '[]')),
            desktopScreenshotDataUrl: readImageAsDataUrl((audit.desktop_screenshot_path as string | null) ?? null),
            mobileScreenshotDataUrl: readImageAsDataUrl((audit.mobile_screenshot_path as string | null) ?? null),
            auditedAt: String(audit.audited_at),
          }
        : null,
      socialPosts: postsRes.rows.map((p) => ({
        id: String(p.id),
        platform: String(p.platform),
        postUrl: String(p.post_url),
        caption: (p.caption as string | null) ?? null,
        publishedAt: (p.published_at as string | null) ?? null,
      })),
      engagementDrafts: draftsRes.rows.map((d) => ({
        id: String(d.id),
        platform: String(d.platform),
        targetUrl: (d.target_url as string | null) ?? null,
        contentContext: String(d.content_context),
        draftText: String(d.draft_text),
        status: String(d.status),
        createdAt: String(d.created_at),
      })),
      outreachHistory: outreachRes.rows.map((o) => ({
        id: String(o.id),
        platform: String(o.platform),
        eventType: String(o.event_type),
        status: String(o.status),
        messageText: (o.message_text as string | null) ?? null,
        notes: (o.notes as string | null) ?? null,
        createdAt: String(o.created_at),
      })),
    };
  }

  async updateCrmStage(
    leadId: string,
    crmStage: CrmStage,
    notes?: string | null
  ): Promise<void> {
    const res = await this.dbCtx.pool.query<{ business_id: string; primary_platform: string | null }>(
      `SELECT business_id, primary_platform FROM leads WHERE id=$1 LIMIT 1`,
      [leadId]
    );
    const row = res.rows[0];
    if (!row) throw new Error(`Lead not found: ${leadId}`);
    const now = new Date().toISOString();
    const doNotContact = crmStage === 'do_not_contact';
    await this.dbCtx.pool.query(
      `UPDATE leads
       SET crm_stage=$2,
           outreach_status=CASE WHEN $2 IN ('contacted','replied','interested','demo_requested','proposal_sent','client_acquired','not_interested','do_not_contact') THEN $2 ELSE outreach_status END,
           do_not_contact=CASE WHEN $3 THEN TRUE ELSE do_not_contact END,
           updated_at=$4
       WHERE id=$1`,
      [leadId, crmStage, doNotContact, now]
    );
    await this.dbCtx.pool.query(
      `INSERT INTO outreach_records (id, business_id, lead_id, platform, event_type, status, notes, created_at)
       VALUES ($1,$2,$3,$4,$5,'recorded',$6,$7)`,
      [
        crypto.randomUUID(),
        row.business_id,
        leadId,
        row.primary_platform ?? 'instagram',
        crmStage,
        notes ?? `CRM stage updated to ${crmStage}`,
        now,
      ]
    );
    this.logger.info('crm', `Lead ${leadId} moved to CRM stage ${crmStage}`);
  }
}
