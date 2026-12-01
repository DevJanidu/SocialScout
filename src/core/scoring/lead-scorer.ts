import crypto from 'node:crypto';
import { eq, desc } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import { businesses, leads, leadScores, websiteAudits } from '../database/schema';
import type { AppLogger } from '../logging/logger';
import { INITIAL_INDUSTRIES, TARGET_COUNTRIES } from '../../shared/constants/domain';
import type { LeadDTO, LeadScoreReason, WebsiteAuditDTO } from '../../shared/types';

const TARGET_COUNTRY_SET = new Set<string>(TARGET_COUNTRIES.map((c) => c.code));
const EXTRA_TARGET_INDUSTRIES = ['hair salons','beauty salons','barbershops','cafés','cleaning businesses','auto detailing businesses'];
const TARGET_INDUSTRY_SET = new Set<string>([...INITIAL_INDUSTRIES.map((i) => i.toLowerCase()), ...EXTRA_TARGET_INDUSTRIES]);
const BOOKING_INTENSIVE_INDUSTRIES = new Set<string>([
  'salons',
  'hair salons',
  'beauty salons',
  'barbershops',
  'cafés',
  'cleaning businesses',
  'auto detailing businesses',
  'spas',
  'nail salons',
  'restaurants',
  'fitness studios',
  'auto detailing',
  'auto repair',
  'pet grooming',
  'photography',
  'cleaning companies',
]);

export interface DeterministicScoreInput {
  country: string;
  industry: string;
  websiteUrl: string | null;
  publicEmail: string | null;
  publicPhone: string | null;
  instagramUrl: string | null;
  tiktokUrl: string | null;
  latestAudit: Pick<
    WebsiteAuditDTO,
    | 'isReachable'
    | 'hasHttps'
    | 'hasMobileViewport'
    | 'responsiveIndicator'
    | 'brokenInternalLinksCount'
    | 'hasBookingIndicator'
    | 'performanceLoadMs'
    | 'accessibilityScore'
  > | null;
}

export interface DeterministicScoreResult {
  score: number; // Always 0..100
  reasons: LeadScoreReason[];
}

/**
 * Pure, configurable, explainable lead scoring engine (0–100).
 * Never double-counts mutually exclusive website states, distinguishes confirmed vs heuristic
 * signals, and operates completely without AI tokens.
 */
export function calculateDeterministicLeadScore(
  input: DeterministicScoreInput
): DeterministicScoreResult {
  const reasons: LeadScoreReason[] = [];
  const normalizedIndustry = input.industry.trim().toLowerCase();
  const normalizedCountry = input.country.trim().toUpperCase();

  // 1. Website Opportunity (max 35 points — mutually exclusive branches!)
  if (!input.websiteUrl) {
    // Note: Do NOT claim business definitely has no website; mark as heuristic!
    reasons.push({
      factor: 'website_opportunity',
      points: 28,
      maxPoints: 35,
      certainty: 'heuristic',
      reason:
        'No verified website listed in discovery source yet (strong web development opportunity if confirmed).',
    });
  } else if (!input.latestAudit) {
    reasons.push({
      factor: 'website_opportunity',
      points: 10,
      maxPoints: 35,
      certainty: 'heuristic',
      reason: 'Website URL listed but not audited yet; run a website audit to confirm quality.',
    });
  } else if (!input.latestAudit.isReachable) {
    reasons.push({
      factor: 'website_opportunity',
      points: 35,
      maxPoints: 35,
      certainty: 'confirmed',
      reason: 'Listed website is currently unreachable or returning server errors.',
    });
  } else {
    let issuesPoints = 0;
    const issues: string[] = [];
    if (!input.latestAudit.hasHttps) {
      issuesPoints += 12;
      issues.push('missing HTTPS');
    }
    if (input.latestAudit.hasMobileViewport === false) {
      issuesPoints += 12;
      issues.push('no mobile viewport');
    } else if (input.latestAudit.responsiveIndicator === false) {
      issuesPoints += 6;
      issues.push('weak responsive layout signals');
    }
    if (input.latestAudit.brokenInternalLinksCount > 0) {
      issuesPoints += 6;
      issues.push(`${input.latestAudit.brokenInternalLinksCount} broken internal link(s)`);
    }
    if ((input.latestAudit.performanceLoadMs ?? 0) > 3500) {
      issuesPoints += 5;
      issues.push(`slow load (${input.latestAudit.performanceLoadMs}ms)`);
    }
    const capped = Math.min(35, issuesPoints);
    reasons.push({
      factor: 'website_opportunity',
      points: capped,
      maxPoints: 35,
      certainty: 'confirmed',
      reason:
        capped > 0
          ? `Audited website has clear upgrade opportunities: ${issues.join(', ')}.`
          : 'Audited website passed core availability, HTTPS, and mobile checks.',
    });
  }

  // 2. Target Country Match (max 15 points)
  const inTargetCountry = TARGET_COUNTRY_SET.has(normalizedCountry);
  reasons.push({
    factor: 'target_country',
    points: inTargetCountry ? 15 : 0,
    maxPoints: 15,
    certainty: 'confirmed',
    reason: inTargetCountry
      ? `Located in priority target market (${normalizedCountry}).`
      : `Country (${normalizedCountry}) is outside configured target markets.`,
  });

  // 3. Target Industry Relevance (max 15 points)
  const inTargetIndustry = TARGET_INDUSTRY_SET.has(normalizedIndustry);
  reasons.push({
    factor: 'target_industry',
    points: inTargetIndustry ? 15 : 5,
    maxPoints: 15,
    certainty: 'confirmed',
    reason: inTargetIndustry
      ? `High-fit local service industry (${input.industry}).`
      : `Non-primary industry (${input.industry}); partial relevance score assigned.`,
  });

  // 4. Active Social Media Presence (max 15 points)
  const hasIg = Boolean(input.instagramUrl?.trim());
  const hasTt = Boolean(input.tiktokUrl?.trim());
  const socialPts = hasIg && hasTt ? 15 : hasIg || hasTt ? 10 : 0;
  reasons.push({
    factor: 'social_presence',
    points: socialPts,
    maxPoints: 15,
    certainty: hasIg || hasTt ? 'confirmed' : 'heuristic',
    reason:
      hasIg && hasTt
        ? 'Both Instagram and TikTok business profiles linked.'
        : hasIg || hasTt
          ? `${hasIg ? 'Instagram' : 'TikTok'} business profile linked.`
          : 'No social media profiles linked yet.',
  });

  // 5. Public Business Contact Information (max 10 points)
  const hasEmail = Boolean(input.publicEmail?.trim());
  const hasPhone = Boolean(input.publicPhone?.trim());
  const contactPts = hasEmail && hasPhone ? 10 : hasEmail || hasPhone ? 6 : 0;
  reasons.push({
    factor: 'contact_reachability',
    points: contactPts,
    maxPoints: 10,
    certainty: 'confirmed',
    reason:
      hasEmail && hasPhone
        ? 'Both public business email and phone available.'
        : hasEmail || hasPhone
          ? `Public ${hasEmail ? 'email' : 'phone'} available.`
          : 'No public business email or phone recorded yet.',
  });

  // 6. Booking System Opportunity (max 10 points)
  const bookingRelevant = BOOKING_INTENSIVE_INDUSTRIES.has(normalizedIndustry);
  let bookingPts = 0;
  let bookingReason = 'Industry typically does not require online appointment booking.';
  let bookingCertainty: 'confirmed' | 'heuristic' = 'heuristic';

  if (bookingRelevant) {
    if (input.latestAudit && input.latestAudit.isReachable) {
      bookingCertainty = 'heuristic';
      if (!input.latestAudit.hasBookingIndicator) {
        bookingPts = 10;
        bookingReason = `${input.industry} benefits from online booking, and no booking system was detected on site.`;
      } else {
        bookingPts = 2;
        bookingReason = `Booking cues already detected on ${input.industry} website.`;
      }
    } else if (!input.websiteUrl) {
      bookingPts = 8;
      bookingReason = `${input.industry} typically benefits strongly from online booking + website.`;
    } else {
      bookingPts = 5;
      bookingReason = `${input.industry} is booking-intensive; run website audit to check booking setup.`;
    }
  }
  reasons.push({
    factor: 'booking_opportunity',
    points: bookingPts,
    maxPoints: 10,
    certainty: bookingCertainty,
    reason: bookingReason,
  });

  const rawTotal = reasons.reduce((acc, r) => acc + r.points, 0);
  const score = Math.max(0, Math.min(100, Math.round(rawTotal)));

  return { score, reasons };
}

export class LeadScoringService {
  constructor(
    private readonly db: AppDatabase,
    private readonly logger: AppLogger
  ) {}

  async scoreBusiness(businessId: string): Promise<LeadDTO> {
    const bizRows = await this.db
      .select()
      .from(businesses)
      .where(eq(businesses.id, businessId))
      .limit(1);
    const biz = bizRows[0];
    if (!biz) throw new Error(`Business not found: ${businessId}`);

    const [auditRows, existingLeads] = await Promise.all([
      this.db
        .select()
        .from(websiteAudits)
        .where(eq(websiteAudits.businessId, businessId))
        .orderBy(desc(websiteAudits.auditedAt))
        .limit(1),
      this.db.select().from(leads).where(eq(leads.businessId, businessId)).limit(1),
    ]);

    const latestAudit = auditRows[0] ?? null;
    const calc = calculateDeterministicLeadScore({
      country: biz.country,
      industry: biz.industry,
      websiteUrl: biz.websiteUrl,
      publicEmail: biz.publicEmail,
      publicPhone: biz.publicPhone,
      instagramUrl: biz.instagramUrl,
      tiktokUrl: biz.tiktokUrl,
      latestAudit: latestAudit
        ? {
            isReachable: latestAudit.isReachable,
            hasHttps: latestAudit.hasHttps,
            hasMobileViewport: latestAudit.hasMobileViewport,
            responsiveIndicator: latestAudit.responsiveIndicator,
            brokenInternalLinksCount: latestAudit.brokenInternalLinksCount,
            hasBookingIndicator: latestAudit.hasBookingIndicator,
            performanceLoadMs: latestAudit.performanceLoadMs,
            accessibilityScore: latestAudit.accessibilityScore,
          }
        : null,
    });

    const now = new Date().toISOString();
    let leadId = existingLeads[0]?.id;
    let stage = (existingLeads[0]?.stage ?? 'new') as LeadDTO['stage'];

    if (stage === 'new' && calc.score >= 60) {
      stage = 'qualified';
    }
    if (latestAudit && (stage === 'new' || stage === 'qualified')) {
      stage = 'audited';
    }

    if (!leadId) {
      leadId = crypto.randomUUID();
      await this.db.insert(leads).values({
        id: leadId,
        businessId,
        stage,
        score: calc.score,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      await this.db
        .update(leads)
        .set({ score: calc.score, stage, updatedAt: now })
        .where(eq(leads.id, leadId));
    }

    await this.db.insert(leadScores).values({
      id: crypto.randomUUID(),
      leadId,
      score: calc.score,
      reasonsJson: JSON.stringify(calc.reasons),
      scoringVersion: '1.0.0',
      calculatedBy: 'deterministic',
      calculatedAt: now,
    });

    return {
      id: leadId,
      businessId,
      businessName: biz.name,
      country: biz.country,
      city: biz.city,
      industry: biz.industry,
      websiteUrl: biz.websiteUrl,
      stage,
      score: calc.score,
      reasons: calc.reasons,
      aiSummary: existingLeads[0]?.aiSummary ?? null,
      createdAt: existingLeads[0]?.createdAt ?? now,
      updatedAt: now,
    };
  }

  async recalculateAll(): Promise<{ updated: number }> {
    const all = await this.db.select({ id: businesses.id }).from(businesses);
    for (const row of all) {
      await this.scoreBusiness(row.id);
    }
    this.logger.info('lead-scoring', `Recalculated deterministic lead scores for ${all.length} business(es)`);
    return { updated: all.length };
  }

  async listLeads(): Promise<LeadDTO[]> {
    const [leadRows, bizRows, scoreRows] = await Promise.all([
      this.db.select().from(leads).orderBy(desc(leads.score)),
      this.db.select().from(businesses),
      this.db.select().from(leadScores).orderBy(desc(leadScores.calculatedAt)),
    ]);

    const bizMap = new Map(bizRows.map((b) => [b.id, b]));
    const latestScoreByLead = new Map<string, LeadScoreReason[]>();
    for (const s of scoreRows) {
      if (!latestScoreByLead.has(s.leadId)) {
        latestScoreByLead.set(s.leadId, JSON.parse(s.reasonsJson) as LeadScoreReason[]);
      }
    }

    return leadRows.map((l) => {
      const biz = bizMap.get(l.businessId);
      return {
        id: l.id,
        businessId: l.businessId,
        businessName: biz?.name ?? 'Unknown business',
        country: biz?.country ?? '',
        city: biz?.city ?? null,
        industry: biz?.industry ?? '',
        websiteUrl: biz?.websiteUrl ?? null,
        stage: l.stage as LeadDTO['stage'],
        score: l.score,
        reasons: latestScoreByLead.get(l.id) ?? [],
        aiSummary: l.aiSummary,
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
      };
    });
  }

  async updateStage(leadId: string, stage: LeadDTO['stage']): Promise<LeadDTO> {
    const updated = await this.db
      .update(leads)
      .set({ stage, updatedAt: new Date().toISOString() })
      .where(eq(leads.id, leadId))
      .returning();
    const l = updated[0];
    if (!l) throw new Error(`Lead not found: ${leadId}`);

    const [bizRows, scoreRows] = await Promise.all([
      this.db.select().from(businesses).where(eq(businesses.id, l.businessId)).limit(1),
      this.db
        .select()
        .from(leadScores)
        .where(eq(leadScores.leadId, l.id))
        .orderBy(desc(leadScores.calculatedAt))
        .limit(1),
    ]);
    const biz = bizRows[0];
    return {
      id: l.id,
      businessId: l.businessId,
      businessName: biz?.name ?? 'Unknown business',
      country: biz?.country ?? '',
      city: biz?.city ?? null,
      industry: biz?.industry ?? '',
      websiteUrl: biz?.websiteUrl ?? null,
      stage: l.stage as LeadDTO['stage'],
      score: l.score,
      reasons: scoreRows[0] ? (JSON.parse(scoreRows[0].reasonsJson) as LeadScoreReason[]) : [],
      aiSummary: l.aiSummary,
      createdAt: l.createdAt,
      updatedAt: l.updatedAt,
    };
  }
}
