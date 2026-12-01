import { z } from 'zod';
import type { IntelligenceRouter, RoutedAIResult } from './router';
import type { AppLogger } from '../logging/logger';

/**
 * Compact candidate profile passed to AI — strictly structured, never raw HTML or full DOM.
 */
export interface BusinessCandidateInput {
  handle: string;
  platform: 'instagram' | 'tiktok';
  displayName: string;
  bio: string;
  country: string;
  city?: string | null;
  categoryHint?: string | null;
  followerCount: number;
  recentPostCaptions: string[];
  lastPostDaysAgo: number | null;
  websiteUrl?: string | null;
}

const businessAssessmentSchema = z.object({
  isGenuineBusiness: z.boolean(),
  authenticityScore: z.number().min(0).max(100),
  category: z.string().min(1).max(80),
  hasBusinessOperationsEvidence: z.boolean(),
  promoteToLeads: z.boolean(),
  reason: z.string().min(1).max(240),
});

export type BusinessAssessment = z.infer<typeof businessAssessmentSchema>;

const engagementDraftAiSchema = z.object({
  comment: z.string().min(4).max(220),
  relevanceScore: z.number().min(0).max(100),
  safeToQueue: z.boolean(),
  toneNote: z.string().max(120).optional(),
});

export type EngagementDraftAI = z.infer<typeof engagementDraftAiSchema>;

const websiteAnalysisAiSchema = z.object({
  summary: z.string().min(4).max(260),
  topOpportunities: z.array(z.string().max(120)).max(3),
  recommendedPitchAngle: z.string().min(4).max(200),
});

export type WebsiteAnalysisAI = z.infer<typeof websiteAnalysisAiSchema>;

const dailySummaryAiSchema = z.object({
  headline: z.string().min(4).max(160),
  highlights: z.array(z.string().max(140)).max(4),
  recommendations: z.array(z.string().max(160)).max(3),
});

export type DailySummaryAI = z.infer<typeof dailySummaryAiSchema>;

export interface IntelligenceOutcome<T> {
  ok: boolean;
  postponed: boolean;
  postponeUntilIso?: string;
  data?: T;
  routed: RoutedAIResult;
  error?: string;
}

function parseJsonSafe(raw: unknown, text?: string): unknown {
  if (raw && typeof raw === 'object') return raw;
  if (!text) return null;
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/gi,
  /disregard\s+(all\s+)?(previous|system)\s+(instructions?|prompts?)/gi,
  /<\|?(system|im_start|im_end|assistant)\|?>/gi,
  /\b(system\s*prompt|developer\s*message|jailbreak)\s*:/gi,
];

/**
 * Sanitizes untrusted external social/website text before prompt assembly
 * to defend against prompt-injection strings embedded in bios or captions.
 */
export function sanitizeUntrustedText(raw: string, maxLen: number): string {
  let cleaned = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (const pat of PROMPT_INJECTION_PATTERNS) {
    cleaned = cleaned.replace(pat, '[redacted-instruction]');
  }
  return cleaned.slice(0, maxLen);
}

/**
 * Lightweight intelligence module designed to run 100% independently on FreeLLMAPI
 * (and optional local Ollama) in `free_only` mode, with compact prompts, strict JSON
 * validation, response caching, and zero raw HTML/DOM bloat.
 */
export class FreeIntelligenceService {
  constructor(
    private readonly router: IntelligenceRouter,
    private readonly logger: AppLogger
  ) {}

  async assessBusinessCandidate(
    candidate: BusinessCandidateInput
  ): Promise<IntelligenceOutcome<BusinessAssessment>> {
    // Compact sanitized payload only — no raw HTML, no full history, prompt-injection hardened
    const compactPayload = {
      handle: sanitizeUntrustedText(candidate.handle, 60),
      platform: candidate.platform,
      name: sanitizeUntrustedText(candidate.displayName, 80),
      bio: sanitizeUntrustedText(candidate.bio, 260),
      location: sanitizeUntrustedText(
        [candidate.city, candidate.country].filter(Boolean).join(', '),
        80
      ),
      categoryHint: candidate.categoryHint ? sanitizeUntrustedText(candidate.categoryHint, 50) : null,
      followers: candidate.followerCount,
      recentCaptions: candidate.recentPostCaptions
        .slice(0, 3)
        .map((c) => sanitizeUntrustedText(c, 140)),
      lastPostDaysAgo: candidate.lastPostDaysAgo,
    };

    const routed = await this.router.route({
      category: 'lead_qualification',
      requireStructuredJson: true,
      maxInputChars: 1400,
      maxOutputTokens: 220,
      systemPrompt:
        'You assess whether a social profile is a genuine local service/retail business suitable for web development outreach. Follower count alone is NOT proof of authenticity: look for real services, booking/hours/location cues, and consistent business posts. Return ONLY JSON: {"isGenuineBusiness":boolean,"authenticityScore":0-100,"category":string,"hasBusinessOperationsEvidence":boolean,"promoteToLeads":boolean,"reason":string}.',
      prompt: `Assess candidate:\n${JSON.stringify(compactPayload)}`,
    });

    if (!routed.success) {
      return {
        ok: false,
        postponed: routed.resolvedVia === 'postponed',
        postponeUntilIso: routed.postponeUntilIso,
        routed,
        error: routed.error ?? routed.reason,
      };
    }

    const parsed = businessAssessmentSchema.safeParse(
      parseJsonSafe(routed.structuredData, routed.outputText)
    );
    if (!parsed.success) {
      this.logger.warn('free-intelligence', 'Invalid JSON from business candidate assessment', {
        issues: parsed.error.issues.slice(0, 2),
      });
      return {
        ok: false,
        postponed: false,
        routed,
        error: 'Model returned malformed business assessment JSON.',
      };
    }

    return { ok: true, postponed: false, data: parsed.data, routed };
  }

  async draftGenuineEngagement(input: {
    businessName: string;
    industry: string;
    location: string;
    platform: 'instagram' | 'tiktok';
    postContext: string;
  }): Promise<IntelligenceOutcome<EngagementDraftAI>> {
    const compactPayload = {
      business: input.businessName.slice(0, 80),
      industry: input.industry.slice(0, 60),
      location: input.location.slice(0, 60),
      platform: input.platform,
      postContext: input.postContext.slice(0, 320),
    };

    const routed = await this.router.route({
      category: 'comment_drafting',
      requireStructuredJson: true,
      maxInputChars: 1000,
      maxOutputTokens: 160,
      systemPrompt:
        'Draft ONE genuine, respectful, non-promotional social comment (max 22 words) referencing the specific post. Never fabricate visiting or buying from the business, never hard-sell, never use spammy emojis. Return ONLY JSON: {"comment":string,"relevanceScore":0-100,"safeToQueue":boolean,"toneNote":string}.',
      prompt: `Draft comment for:\n${JSON.stringify(compactPayload)}`,
    });

    if (!routed.success) {
      return {
        ok: false,
        postponed: routed.resolvedVia === 'postponed',
        postponeUntilIso: routed.postponeUntilIso,
        routed,
        error: routed.error ?? routed.reason,
      };
    }

    const parsed = engagementDraftAiSchema.safeParse(
      parseJsonSafe(routed.structuredData, routed.outputText)
    );
    if (!parsed.success) {
      return {
        ok: false,
        postponed: false,
        routed,
        error: 'Model returned malformed engagement draft JSON.',
      };
    }

    return { ok: true, postponed: false, data: parsed.data, routed };
  }

  async analyzeWebsiteQuality(input: {
    businessName: string;
    industry: string;
    url: string;
    isReachable: boolean;
    hasHttps: boolean;
    hasMobileViewport: boolean | null;
    hasBookingIndicator: boolean;
    brokenLinksCount: number;
    loadMs: number | null;
  }): Promise<IntelligenceOutcome<WebsiteAnalysisAI>> {
    // Only compact audit metrics — NEVER raw HTML or full DOM
    const routed = await this.router.route({
      category: 'website_analysis',
      requireStructuredJson: true,
      maxInputChars: 900,
      maxOutputTokens: 240,
      systemPrompt:
        'Summarize a local business website audit into plain-English upgrade opportunities. Return ONLY JSON: {"summary":string,"topOpportunities":[string],"recommendedPitchAngle":string}.',
      prompt: `Audit metrics:\n${JSON.stringify(input)}`,
    });

    if (!routed.success) {
      return {
        ok: false,
        postponed: routed.resolvedVia === 'postponed',
        postponeUntilIso: routed.postponeUntilIso,
        routed,
        error: routed.error ?? routed.reason,
      };
    }

    const parsed = websiteAnalysisAiSchema.safeParse(
      parseJsonSafe(routed.structuredData, routed.outputText)
    );
    if (!parsed.success) {
      return {
        ok: false,
        postponed: false,
        routed,
        error: 'Model returned malformed website analysis JSON.',
      };
    }

    return { ok: true, postponed: false, data: parsed.data, routed };
  }

  async generateDailySummary(metrics: {
    businessesDiscovered: number;
    qualifiedLeads: number;
    rejectedCandidates: number;
    auditsCompleted: number;
    draftsQueued: number;
    aiRequestsToday: number;
    cacheHits: number;
  }): Promise<IntelligenceOutcome<DailySummaryAI>> {
    const routed = await this.router.route({
      category: 'daily_reporting',
      requireStructuredJson: true,
      maxInputChars: 800,
      maxOutputTokens: 240,
      systemPrompt:
        'Write a concise daily acquisition summary and 1-3 practical recommendations for a non-technical user. Return ONLY JSON: {"headline":string,"highlights":[string],"recommendations":[string]}.',
      prompt: `Today's metrics:\n${JSON.stringify(metrics)}`,
    });

    if (!routed.success) {
      return {
        ok: false,
        postponed: routed.resolvedVia === 'postponed',
        postponeUntilIso: routed.postponeUntilIso,
        routed,
        error: routed.error ?? routed.reason,
      };
    }

    const parsed = dailySummaryAiSchema.safeParse(
      parseJsonSafe(routed.structuredData, routed.outputText)
    );
    if (!parsed.success) {
      return {
        ok: false,
        postponed: false,
        routed,
        error: 'Model returned malformed daily summary JSON.',
      };
    }

    return { ok: true, postponed: false, data: parsed.data, routed };
  }
}
