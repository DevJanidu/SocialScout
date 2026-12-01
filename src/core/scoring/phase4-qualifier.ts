import { TARGET_COUNTRIES } from '../../shared/constants/domain';
import type {
  WebsiteInvestigationResult,
  WebsiteOpportunityClassification,
} from '../auditing/website-investigator';
import type {
  BusinessCandidateInput,
  FreeIntelligenceService,
} from '../ai/free-intelligence-service';

export interface Phase4ScoreBreakdown {
  businessAuthenticity: number; // max 30
  websiteOpportunity: number; // max 30
  socialActivity: number; // max 15
  campaignRelevance: number; // max 15
  contactability: number; // max 10
  totalScore: number; // 0..100
}

export interface Phase4QualificationPolicy {
  targetCountries: string[];
  targetIndustries: string[];
  minFollowerCount: number;
  maxInactiveDays: number;
  qualificationThreshold: number; // default 80 / 100
  allowRedesignCampaign: boolean;
}

export const DEFAULT_PHASE4_POLICY: Phase4QualificationPolicy = {
  targetCountries: TARGET_COUNTRIES.map((c) => c.code),
  targetIndustries: ['Salons', 'Spas', 'Nail salons'],
  minFollowerCount: 100,
  maxInactiveDays: 45,
  qualificationThreshold: 80,
  allowRedesignCampaign: false,
};

export interface Phase4CandidateInput extends BusinessCandidateInput {
  publicEmail?: string | null;
  publicPhone?: string | null;
  websiteInvestigation: WebsiteInvestigationResult;
  priorContactConflict?: boolean;
}

export interface Phase4QualificationDecision {
  outcome: 'qualified' | 'rejected' | 'pending_verification' | 'postponed_ai_unavailable';
  score: Phase4ScoreBreakdown;
  mandatoryFailures: string[];
  evidenceReasons: string[];
  aiConfidence: number | null;
  tokensUsed: number;
  postponeUntilIso?: string;
}

const ELIGIBLE_WEBSITE_STATES_DEFAULT = new Set<WebsiteOpportunityClassification>([
  'no_independent_website_found',
  'social_media_only',
  'link_in_bio_only',
  'existing_website_unavailable',
]);

/**
 * Deterministic 5-factor Phase 04 scoring model (30 / 30 / 15 / 15 / 10 = 100 pts).
 * AI authenticity score contributes strictly within its 30-point band and can NEVER
 * override mandatory eligibility requirements.
 */
export function calculatePhase4Score(
  input: Phase4CandidateInput,
  aiAuthenticityScore: number,
  policy: Phase4QualificationPolicy
): Phase4ScoreBreakdown {
  // 1. Business Authenticity (30 pts)
  const businessAuthenticity = Math.min(30, Math.max(0, Math.round((aiAuthenticityScore / 100) * 30)));

  // 2. Website Opportunity (30 pts)
  let websiteOpportunity = 0;
  const ws = input.websiteInvestigation.classification;
  if (ws === 'no_independent_website_found' || ws === 'social_media_only') {
    websiteOpportunity = 30;
  } else if (ws === 'link_in_bio_only') {
    websiteOpportunity = 28;
  } else if (ws === 'existing_website_unavailable') {
    websiteOpportunity = 26;
  } else if (ws === 'independent_website_confirmed' && policy.allowRedesignCampaign) {
    let redesignPts = 0;
    if (!input.websiteInvestigation.hasHttps) redesignPts += 10;
    if (input.websiteInvestigation.hasMobileViewport === false) redesignPts += 10;
    if (!input.websiteInvestigation.hasBookingSignals) redesignPts += 8;
    websiteOpportunity = Math.min(28, redesignPts);
  }

  // 3. Social Activity (15 pts)
  let socialActivity = 0;
  if (input.lastPostDaysAgo !== null) {
    if (input.lastPostDaysAgo <= 7) socialActivity += 9;
    else if (input.lastPostDaysAgo <= 21) socialActivity += 6;
    else if (input.lastPostDaysAgo <= policy.maxInactiveDays) socialActivity += 3;
  }
  if (input.followerCount >= 300) socialActivity += 6;
  else if (input.followerCount >= policy.minFollowerCount) socialActivity += 4;
  socialActivity = Math.min(15, socialActivity);

  // 4. Campaign Relevance (15 pts)
  const inCountry = policy.targetCountries
    .map((c) => c.toUpperCase())
    .includes(input.country.trim().toUpperCase());
  const inIndustry = policy.targetIndustries
    .map((i) => i.toLowerCase())
    .includes((input.categoryHint ?? '').trim().toLowerCase());
  const campaignRelevance = (inCountry ? 8 : 0) + (inIndustry ? 7 : 0);

  // 5. Contactability (10 pts)
  let contactability = 0;
  if (input.handle.trim()) contactability += 4; // active social profile
  if (input.publicEmail?.trim()) contactability += 3;
  if (input.publicPhone?.trim()) contactability += 3;
  contactability = Math.min(10, contactability);

  return {
    businessAuthenticity,
    websiteOpportunity,
    socialActivity,
    campaignRelevance,
    contactability,
    totalScore:
      businessAuthenticity +
      websiteOpportunity +
      socialActivity +
      campaignRelevance +
      contactability,
  };
}

/**
 * Phase 04 End-to-End Qualification Pipeline:
 * 1. Deterministic mandatory eligibility checks (0 AI tokens; AI cannot override!).
 * 2. FreeLLMAPI structured authenticity & evidence check (compact JSON, Zod validated).
 * 3. Deterministic 5-factor 100-point scoring with 80/100 threshold.
 * 4. Preserves candidate as `postponed_ai_unavailable` if all free models are temporarily unavailable.
 */
export async function qualifyLeadPhase4(
  input: Phase4CandidateInput,
  intelligence: FreeIntelligenceService,
  policyOverride?: Partial<Phase4QualificationPolicy>
): Promise<Phase4QualificationDecision> {
  const policy: Phase4QualificationPolicy = { ...DEFAULT_PHASE4_POLICY, ...policyOverride };
  const mandatoryFailures: string[] = [];

  if (input.priorContactConflict) {
    mandatoryFailures.push('Business has a prior-contact or duplicate conflict.');
  }

  const allowedCountries = new Set(policy.targetCountries.map((c) => c.toUpperCase()));
  if (!allowedCountries.has(input.country.trim().toUpperCase())) {
    mandatoryFailures.push(`Country (${input.country}) is outside campaign target markets.`);
  }

  if (input.followerCount < policy.minFollowerCount) {
    mandatoryFailures.push(
      `Follower count (${input.followerCount}) below minimum (${policy.minFollowerCount}).`
    );
  }

  if (input.lastPostDaysAgo === null || input.lastPostDaysAgo > policy.maxInactiveDays) {
    mandatoryFailures.push(
      `No verified recent business activity within ${policy.maxInactiveDays} days.`
    );
  }

  const wsClass = input.websiteInvestigation.classification;
  if (wsClass === 'investigation_incomplete' || wsClass === 'website_ownership_uncertain') {
    const emptyScore = calculatePhase4Score(input, 0, policy);
    return {
      outcome: 'pending_verification',
      score: emptyScore,
      mandatoryFailures: [],
      evidenceReasons: input.websiteInvestigation.evidence,
      aiConfidence: null,
      tokensUsed: 0,
    };
  }

  if (
    wsClass === 'independent_website_confirmed' &&
    !policy.allowRedesignCampaign
  ) {
    mandatoryFailures.push('Confirmed independent website exists (excluded by default campaign).');
  } else if (!ELIGIBLE_WEBSITE_STATES_DEFAULT.has(wsClass) && !policy.allowRedesignCampaign) {
    mandatoryFailures.push(`Website state (${wsClass}) does not match campaign opportunity rules.`);
  }

  // Short-circuit deterministically (0 AI tokens!) when any mandatory check fails
  if (mandatoryFailures.length > 0) {
    return {
      outcome: 'rejected',
      score: calculatePhase4Score(input, 0, policy),
      mandatoryFailures,
      evidenceReasons: [...mandatoryFailures, ...input.websiteInvestigation.evidence],
      aiConfidence: null,
      tokensUsed: 0,
    };
  }

  // Call FreeLLMAPI for compact structured authenticity & evidence assessment
  const aiRes = await intelligence.assessBusinessCandidate(input);

  if (aiRes.postponed) {
    return {
      outcome: 'postponed_ai_unavailable',
      score: calculatePhase4Score(input, 0, policy),
      mandatoryFailures: [],
      evidenceReasons: [
        aiRes.error ?? 'Free AI providers temporarily unavailable; candidate preserved for retry.',
      ],
      aiConfidence: null,
      tokensUsed: 0,
      postponeUntilIso: aiRes.postponeUntilIso,
    };
  }

  if (!aiRes.ok || !aiRes.data) {
    return {
      outcome: 'pending_verification',
      score: calculatePhase4Score(input, 0, policy),
      mandatoryFailures: [],
      evidenceReasons: [aiRes.error ?? 'AI returned invalid structured response; held for review.'],
      aiConfidence: null,
      tokensUsed: aiRes.routed.totalTokens ?? 0,
    };
  }

  const assessment = aiRes.data;
  const score = calculatePhase4Score(input, assessment.authenticityScore, policy);
  const evidenceReasons = [
    assessment.reason,
    ...input.websiteInvestigation.evidence,
  ];

  // Enforce both genuine-business AI evidence AND 80/100 threshold
  if (
    !assessment.isGenuineBusiness ||
    !assessment.hasBusinessOperationsEvidence ||
    !assessment.promoteToLeads
  ) {
    return {
      outcome: 'rejected',
      score,
      mandatoryFailures: ['AI authenticity check found insufficient genuine business evidence.'],
      evidenceReasons,
      aiConfidence: assessment.authenticityScore,
      tokensUsed: aiRes.routed.totalTokens ?? 0,
    };
  }

  if (score.totalScore < policy.qualificationThreshold) {
    return {
      outcome: 'rejected',
      score,
      mandatoryFailures: [
        `Qualification score (${score.totalScore}/100) below threshold (${policy.qualificationThreshold}/100).`,
      ],
      evidenceReasons,
      aiConfidence: assessment.authenticityScore,
      tokensUsed: aiRes.routed.totalTokens ?? 0,
    };
  }

  return {
    outcome: 'qualified',
    score,
    mandatoryFailures: [],
    evidenceReasons,
    aiConfidence: assessment.authenticityScore,
    tokensUsed: aiRes.routed.totalTokens ?? 0,
  };
}
