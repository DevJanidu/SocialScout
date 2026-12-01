import crypto from 'node:crypto';
import { TARGET_COUNTRIES } from '../../shared/constants/domain';
import type { BusinessDTO } from '../../shared/types';
import type { BusinessDiscoveryService } from '../discovery/business-service';
import type { AgentMemoryService } from '../memory/agent-memory';
import type { AppLogger } from '../logging/logger';
import type {
  BusinessAssessment,
  BusinessCandidateInput,
  FreeIntelligenceService,
} from '../ai/free-intelligence-service';

export interface QualificationPolicy {
  minFollowerCount: number;
  targetCountries: string[];
  maxInactiveDays: number;
  requireNoVerifiedWebsite: boolean;
  minAuthenticityScore: number;
  rejectionCacheTtlSeconds: number;
}

export const DEFAULT_QUALIFICATION_POLICY: QualificationPolicy = {
  minFollowerCount: 100,
  targetCountries: TARGET_COUNTRIES.map((c) => c.code),
  maxInactiveDays: 45,
  requireNoVerifiedWebsite: true,
  minAuthenticityScore: 65,
  rejectionCacheTtlSeconds: 30 * 24 * 3600,
};

export interface CandidateQualificationResult {
  handle: string;
  outcome: 'promoted' | 'rejected_deterministic' | 'rejected_ai' | 'duplicate_skipped' | 'postponed';
  reason: string;
  business?: BusinessDTO;
  assessment?: BusinessAssessment;
  postponeUntilIso?: string;
}

const URL_IN_BIO_REGEX = /(?:https?:\/\/|www\.)[a-z0-9-]+(?:\.[a-z]{2,})+/i;

function computeCandidateHash(platform: string, handle: string): string {
  const normalized = `${platform.trim().toLowerCase()}:${handle.trim().toLowerCase().replace(/^@+/, '')}`;
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 24);
}

/**
 * Autonomous, CSV-free lead qualification pipeline.
 * 1. Deterministic TypeScript pre-gates (0 AI tokens): follower floor, target location,
 *    recent activity, no verified website, and rejected-candidate dedupe cache.
 * 2. FreeLLMAPI authenticity & business classification gate (compact structured JSON).
 * 3. Promotes ONLY verified, authentic businesses into permanent Leads CRM; stores
 *    minimal dedupe hashes for rejected candidates in persistent agent memory.
 */
export class AutonomousLeadQualifier {
  constructor(
    private readonly businesses: BusinessDiscoveryService,
    private readonly intelligence: FreeIntelligenceService,
    private readonly memory: AgentMemoryService,
    private readonly logger: AppLogger
  ) {}

  async qualifyCandidate(
    candidate: BusinessCandidateInput,
    policyOverride?: Partial<QualificationPolicy>
  ): Promise<CandidateQualificationResult> {
    const policy: QualificationPolicy = { ...DEFAULT_QUALIFICATION_POLICY, ...policyOverride };
    const cleanHandle = candidate.handle.trim().replace(/^@+/, '').toLowerCase();
    const candidateHash = computeCandidateHash(candidate.platform, cleanHandle);
    const memoryKey = `rejected_candidate:${candidateHash}`;

    // 1. Check minimal rejected-candidate dedupe cache (0 AI tokens)
    const cachedRejection = await this.memory.get<{ reason: string; rejectedAt: string }>(
      'agent_business_discovery',
      memoryKey
    );
    if (cachedRejection) {
      return {
        handle: cleanHandle,
        outcome: 'duplicate_skipped',
        reason: `Previously rejected (${cachedRejection.reason}); skipped without AI spend.`,
      };
    }

    // 2. Deterministic pre-qualification gates (0 AI tokens)
    const rejectDeterministic = async (reason: string): Promise<CandidateQualificationResult> => {
      await this.memory.set(
        'agent_business_discovery',
        memoryKey,
        { reason, rejectedAt: new Date().toISOString() },
        { ttlSeconds: policy.rejectionCacheTtlSeconds }
      );
      return {
        handle: cleanHandle,
        outcome: 'rejected_deterministic',
        reason,
      };
    };

    if (candidate.followerCount < policy.minFollowerCount) {
      return rejectDeterministic(
        `Follower count (${candidate.followerCount}) below minimum threshold (${policy.minFollowerCount}).`
      );
    }

    const normalizedCountry = candidate.country.trim().toUpperCase();
    const allowedCountries = new Set(policy.targetCountries.map((c) => c.toUpperCase()));
    if (!allowedCountries.has(normalizedCountry)) {
      return rejectDeterministic(
        `Country (${normalizedCountry}) is outside target regions (${Array.from(allowedCountries).join(', ')}).`
      );
    }

    if (
      candidate.lastPostDaysAgo === null ||
      candidate.lastPostDaysAgo > policy.maxInactiveDays
    ) {
      return rejectDeterministic(
        `No recent business activity within the last ${policy.maxInactiveDays} days.`
      );
    }

    const hasWebsite =
      Boolean(candidate.websiteUrl?.trim()) || URL_IN_BIO_REGEX.test(candidate.bio);
    if (policy.requireNoVerifiedWebsite && hasWebsite) {
      return rejectDeterministic('Verified website already present in profile/bio.');
    }

    // 3. FreeLLMAPI business understanding & authenticity assessment
    const aiResult = await this.intelligence.assessBusinessCandidate(candidate);

    if (aiResult.postponed) {
      return {
        handle: cleanHandle,
        outcome: 'postponed',
        reason: aiResult.error ?? 'Free AI providers temporarily unavailable; candidate preserved for retry.',
        postponeUntilIso: aiResult.postponeUntilIso,
      };
    }

    if (!aiResult.ok || !aiResult.data) {
      return {
        handle: cleanHandle,
        outcome: 'postponed',
        reason: aiResult.error ?? 'Unable to verify business authenticity right now.',
      };
    }

    const assessment = aiResult.data;
    const meetsAiBar =
      assessment.isGenuineBusiness &&
      assessment.hasBusinessOperationsEvidence &&
      assessment.promoteToLeads &&
      assessment.authenticityScore >= policy.minAuthenticityScore;

    if (!meetsAiBar) {
      await this.memory.set(
        'agent_business_discovery',
        memoryKey,
        {
          reason: assessment.reason,
          authenticityScore: assessment.authenticityScore,
          rejectedAt: new Date().toISOString(),
        },
        { ttlSeconds: policy.rejectionCacheTtlSeconds }
      );
      this.logger.info(
        'autonomous-qualifier',
        `Rejected candidate @${cleanHandle} (${assessment.authenticityScore}/100): ${assessment.reason}`
      );
      return {
        handle: cleanHandle,
        outcome: 'rejected_ai',
        reason: assessment.reason,
        assessment,
      };
    }

    // 4. Promote ONLY sufficiently verified authentic business into permanent Leads CRM
    const profileUrl =
      candidate.platform === 'instagram'
        ? `https://instagram.com/${cleanHandle}`
        : `https://tiktok.com/@${cleanHandle}`;

    const created = await this.businesses.createBusiness({
      name: candidate.displayName.trim(),
      country: normalizedCountry,
      city: candidate.city ?? null,
      industry: assessment.category || candidate.categoryHint || 'Local Services',
      websiteUrl: null,
      publicEmail: null,
      publicPhone: null,
      instagramUrl: candidate.platform === 'instagram' ? profileUrl : null,
      tiktokUrl: candidate.platform === 'tiktok' ? profileUrl : null,
      discoverySource: `autonomous_${candidate.platform}`,
    });

    if (created.duplicate) {
      return {
        handle: cleanHandle,
        outcome: 'duplicate_skipped',
        reason: 'Business already exists in CRM (duplicate prevented).',
        business: created.business,
        assessment,
      };
    }

    this.logger.info(
      'autonomous-qualifier',
      `Promoted authentic business "${created.business.name}" (@${cleanHandle}) to Leads CRM (authenticity ${assessment.authenticityScore}/100).`
    );

    return {
      handle: cleanHandle,
      outcome: 'promoted',
      reason: assessment.reason,
      business: created.business,
      assessment,
    };
  }
}
