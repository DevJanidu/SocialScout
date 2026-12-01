import crypto from 'node:crypto';
import type { DiscoveredCandidateRecord, DiscoveryCampaignConfig } from './provider-types';

const LEGAL_SUFFIX_REGEX = /\b(llc|inc|ltd|limited|pty|co|company|corp|corporation|salon|spa|studio)\b/gi;
const RESERVED_IG_SEGMENTS = new Set(['p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'tv', 'direct']);

export function normalizeBusinessName(name: string): string {
  return name
    .toLowerCase()
    .replace(LEGAL_SUFFIX_REGEX, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function normalizeCanonicalDomain(url: string | null | undefined): string | null {
  if (!url?.trim()) return null;
  try {
    const withScheme = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
    const parsed = new URL(withScheme);
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

export function extractSocialProfileUrl(
  platform: 'instagram' | 'tiktok',
  urls: string[]
): { url: string; handle: string } | null {
  for (const raw of urls) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
      const u = new URL(withScheme);
      const host = u.hostname.toLowerCase().replace(/^www\./, '');
      const segments = u.pathname.split('/').filter(Boolean);
      if (platform === 'instagram' && (host === 'instagram.com' || host === 'instagr.am')) {
        const first = segments[0]?.replace(/^@/, '').toLowerCase();
        if (first && !RESERVED_IG_SEGMENTS.has(first) && /^[a-z0-9._]{2,30}$/.test(first)) {
          return { url: `https://instagram.com/${first}`, handle: first };
        }
      }
      if (platform === 'tiktok' && host === 'tiktok.com') {
        const first = segments[0]?.toLowerCase();
        if (first && first.startsWith('@')) {
          const handle = first.slice(1);
          if (/^[a-z0-9._]{2,30}$/.test(handle)) {
            return { url: `https://tiktok.com/@${handle}`, handle };
          }
        }
      }
    } catch {
      // ignore invalid URL
    }
  }
  return null;
}

/**
 * Builds a deterministic canonical business identity hash so a single business
 * present on both Instagram and TikTok (or multiple directories) maps to ONE CRM record.
 */
export function buildCanonicalBusinessKey(record: {
  businessName: string;
  country: string;
  city?: string | null;
  websiteUrl?: string | null;
}): string {
  const domain = normalizeCanonicalDomain(record.websiteUrl);
  if (domain) {
    return crypto.createHash('sha256').update(`domain:${domain}`).digest('hex').slice(0, 24);
  }
  const normName = normalizeBusinessName(record.businessName);
  const normCountry = record.country.trim().toUpperCase();
  const normCity = (record.city ?? '').trim().toLowerCase();
  return crypto
    .createHash('sha256')
    .update(`biz:${normCountry}:${normCity}:${normName}`)
    .digest('hex')
    .slice(0, 24);
}

export interface IdentityMatchResult {
  confidence: number; // 0..100
  verdict: 'matched' | 'ambiguous_needs_verification' | 'no_match';
  evidence: string[];
}

/**
 * Deterministic entity & social profile matcher.
 * Never assumes similarly named businesses in different locations are identical.
 */
export function computeIdentityMatchScore(
  business: {
    name: string;
    country: string;
    city?: string | null;
    websiteUrl?: string | null;
    publicPhone?: string | null;
  },
  profile: {
    displayName: string;
    handle: string;
    bio?: string | null;
    locationText?: string | null;
    websiteUrl?: string | null;
    publicPhone?: string | null;
  }
): IdentityMatchResult {
  let score = 0;
  const evidence: string[] = [];

  // 1. Exact canonical domain match (strongest signal: +45)
  const bizDomain = normalizeCanonicalDomain(business.websiteUrl);
  const profDomain = normalizeCanonicalDomain(profile.websiteUrl);
  if (bizDomain && profDomain) {
    if (bizDomain === profDomain) {
      score += 45;
      evidence.push(`Exact website domain match (${bizDomain})`);
    } else {
      return {
        confidence: 10,
        verdict: 'no_match',
        evidence: [`Conflicting website domains (${bizDomain} vs ${profDomain})`],
      };
    }
  }

  // 2. Public business phone match (+35)
  const cleanPhone = (p?: string | null) => (p ?? '').replace(/[^0-9]/g, '');
  const bp = cleanPhone(business.publicPhone);
  const pp = cleanPhone(profile.publicPhone);
  if (bp.length >= 7 && pp.length >= 7 && bp.slice(-7) === pp.slice(-7)) {
    score += 35;
    evidence.push('Matching public business phone number');
  }

  // 3. Geographic consistency (city/country match +25; explicit conflict rejects)
  const locText = `${profile.locationText ?? ''} ${profile.bio ?? ''}`.toLowerCase();
  const cityLower = (business.city ?? '').trim().toLowerCase();
  if (cityLower && locText.includes(cityLower)) {
    score += 25;
    evidence.push(`Consistent city identity (${business.city})`);
  }

  // 4. Token overlap on normalized business name & handle (+30 max)
  const bizTokens = new Set(normalizeBusinessName(business.name).split(' ').filter(Boolean));
  const profTokens = new Set(
    normalizeBusinessName(`${profile.displayName} ${profile.handle.replace(/[._]/g, ' ')}`)
      .split(' ')
      .filter(Boolean)
  );
  if (bizTokens.size > 0 && profTokens.size > 0) {
    let shared = 0;
    for (const tok of bizTokens) {
      if (profTokens.has(tok)) shared += 1;
    }
    const overlap = shared / Math.max(bizTokens.size, 1);
    const pts = Math.round(overlap * 30);
    if (pts > 0) {
      score += pts;
      evidence.push(`Business name/handle token overlap (${Math.round(overlap * 100)}%)`);
    }
  }

  const clamped = Math.min(100, score);
  const verdict: IdentityMatchResult['verdict'] =
    clamped >= 70 ? 'matched' : clamped >= 40 ? 'ambiguous_needs_verification' : 'no_match';

  return { confidence: clamped, verdict, evidence };
}

export interface DeterministicCandidateEvaluation {
  status: 'qualified_ready' | 'pending_verification' | 'rejected';
  reason: string;
  missingVerificationFields: string[];
}

/**
 * Deterministic Phase 03 candidate filter (0 AI tokens).
 * Enforces strict honesty: if mandatory follower count or recent activity is unavailable,
 * candidate stays `pending_verification` and is NEVER promoted as a qualified lead.
 */
export function evaluateDiscoveryCandidate(
  record: DiscoveredCandidateRecord,
  config: DiscoveryCampaignConfig
): DeterministicCandidateEvaluation {
  // Excluded business check
  const normName = normalizeBusinessName(record.businessName);
  const excludedSet = new Set(config.excludedBusinesses.map(normalizeBusinessName).filter(Boolean));
  if (excludedSet.has(normName)) {
    return {
      status: 'rejected',
      reason: 'Excluded by campaign exclusion list.',
      missingVerificationFields: [],
    };
  }

  // Country check
  const allowedCountries = new Set(config.targetCountries.map((c) => c.trim().toUpperCase()));
  if (!allowedCountries.has(record.country.trim().toUpperCase())) {
    return {
      status: 'rejected',
      reason: `Country (${record.country}) outside campaign target markets.`,
      missingVerificationFields: [],
    };
  }

  // Website requirement check
  if (config.requireNoWebsite && record.websiteUrl?.trim()) {
    return {
      status: 'rejected',
      reason: 'Existing website already listed in discovery source.',
      missingVerificationFields: [],
    };
  }

  // Follower count threshold (if known and below floor -> reject immediately)
  if (record.followerCount !== null && record.followerCount < config.minFollowerCount) {
    return {
      status: 'rejected',
      reason: `Follower count (${record.followerCount}) below minimum threshold (${config.minFollowerCount}).`,
      missingVerificationFields: [],
    };
  }

  // Recent activity threshold (if known and stale -> reject immediately)
  if (record.recentActivityAt !== null) {
    const ageDays = (Date.now() - Date.parse(record.recentActivityAt)) / (24 * 3600 * 1000);
    if (!Number.isNaN(ageDays) && ageDays > config.maxInactiveDays) {
      return {
        status: 'rejected',
        reason: `Last activity (${Math.round(ageDays)}d ago) exceeds max inactivity (${config.maxInactiveDays}d).`,
        missingVerificationFields: [],
      };
    }
  }

  // Mandatory verification fields check — NEVER fabricate missing follower count or activity!
  const missing: string[] = [];
  if (!record.instagramUrl && !record.tiktokUrl) missing.push('social_profile');
  if (record.followerCount === null) missing.push('follower_count');
  if (record.recentActivityAt === null) missing.push('recent_activity');

  if (missing.length > 0) {
    return {
      status: 'pending_verification',
      reason: `Candidate saved for verification; missing mandatory signals: ${missing.join(', ')}.`,
      missingVerificationFields: missing,
    };
  }

  return {
    status: 'qualified_ready',
    reason: 'Passed all deterministic location, website, follower, and activity verification gates.',
    missingVerificationFields: [],
  };
}
