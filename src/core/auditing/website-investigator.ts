import { validateOutboundUrl } from '../security/url-guard';
import { normalizeBusinessName } from '../discovery/identity-matcher';

export type WebsiteOpportunityClassification =
  | 'independent_website_confirmed'
  | 'no_independent_website_found'
  | 'social_media_only'
  | 'link_in_bio_only'
  | 'existing_website_unavailable'
  | 'website_ownership_uncertain'
  | 'investigation_incomplete';

export interface WebsiteInvestigationInput {
  businessName: string;
  country: string;
  city?: string | null;
  publicPhone?: string | null;
  listedWebsiteUrl?: string | null;
  bioLinks?: string[];
  listingChecked?: boolean;
  /** Only true in controlled local unit tests using a localhost mock HTTP server. */
  allowLocalhostForTest?: boolean;
  timeoutMs?: number;
}

export interface WebsiteInvestigationResult {
  classification: WebsiteOpportunityClassification;
  resolvedUrl: string | null;
  httpStatus: number | null;
  hasHttps: boolean;
  ownershipConfidence: number; // 0..100
  pageTitle: string | null;
  hasBookingSignals: boolean;
  hasMobileViewport: boolean | null;
  evidence: string[];
  blockedReason: string | null;
  investigatedAt: string;
}

const LINK_IN_BIO_HOSTS = new Set([
  'linktr.ee',
  'beacons.ai',
  'bio.site',
  'campsite.bio',
  'taplink.cc',
  'lnk.bio',
  'carrd.co',
  'stan.store',
  'milkshake.app',
  'solo.to',
  'hoo.be',
  'linkin.bio',
]);

const SOCIAL_ONLY_HOSTS = new Set([
  'instagram.com',
  'instagr.am',
  'tiktok.com',
  'facebook.com',
  'fb.me',
  'm.facebook.com',
  'youtube.com',
  'youtu.be',
  'x.com',
  'twitter.com',
  'linkedin.com',
  'wa.me',
]);

const MAX_HTML_BYTES = 512 * 1024;
const MAX_REDIRECTS = 4;

function parseHost(rawUrl: string): string | null {
  try {
    const withScheme = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`;
    return new URL(withScheme).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

function classifyUrlHost(rawUrl: string): 'link_in_bio' | 'social_only' | 'independent' | 'invalid' {
  const host = parseHost(rawUrl);
  if (!host) return 'invalid';
  if (LINK_IN_BIO_HOSTS.has(host) || Array.from(LINK_IN_BIO_HOSTS).some((h) => host.endsWith(`.${h}`))) {
    return 'link_in_bio';
  }
  if (SOCIAL_ONLY_HOSTS.has(host) || Array.from(SOCIAL_ONLY_HOSTS).some((h) => host.endsWith(`.${h}`))) {
    return 'social_only';
  }
  return 'independent';
}

function computeOwnershipConfidence(
  input: WebsiteInvestigationInput,
  pageTitle: string | null,
  bodyText: string
): { confidence: number; evidence: string[] } {
  const evidence: string[] = [];
  let score = 0;
  const corpus = `${pageTitle ?? ''} ${bodyText}`.toLowerCase();

  const tokens = normalizeBusinessName(input.businessName)
    .split(' ')
    .filter((t) => t.length >= 3);

  if (tokens.length > 0) {
    const matched = tokens.filter((t) => corpus.includes(t));
    const ratio = matched.length / tokens.length;
    if (ratio >= 0.5) {
      const pts = Math.round(ratio * 60);
      score += pts;
      evidence.push(`Website content matches business name tokens (${matched.join(', ')})`);
    }
  }

  if (input.city?.trim() && corpus.includes(input.city.trim().toLowerCase())) {
    score += 25;
    evidence.push(`Website mentions business city (${input.city})`);
  }

  const phoneDigits = (input.publicPhone ?? '').replace(/[^0-9]/g, '');
  if (phoneDigits.length >= 7 && bodyText.replace(/[^0-9]/g, '').includes(phoneDigits.slice(-7))) {
    score += 30;
    evidence.push('Website contains matching public business phone number');
  }

  return { confidence: Math.min(100, score), evidence };
}

/**
 * Multi-stage, SSRF-protected website investigator (Phase 04 Sections 3 & 4).
 * Uses lightweight HTTP checks first with strict private-IP & redirect validation,
 * classifies link-in-bio vs social-only vs independent sites, and verifies ownership confidence.
 */
export async function investigateBusinessWebsite(
  input: WebsiteInvestigationInput
): Promise<WebsiteInvestigationResult> {
  const nowIso = new Date().toISOString();
  const candidates = [
    ...(input.listedWebsiteUrl?.trim() ? [input.listedWebsiteUrl.trim()] : []),
    ...(input.bioLinks ?? []).map((u) => u.trim()).filter(Boolean),
  ];

  // No URLs found anywhere
  if (candidates.length === 0) {
    if (input.listingChecked) {
      return {
        classification: 'no_independent_website_found',
        resolvedUrl: null,
        httpStatus: null,
        hasHttps: false,
        ownershipConfidence: 0,
        pageTitle: null,
        hasBookingSignals: false,
        hasMobileViewport: null,
        evidence: ['Checked business listing and bio links; no independent website URL found.'],
        blockedReason: null,
        investigatedAt: nowIso,
      };
    }
    return {
      classification: 'investigation_incomplete',
      resolvedUrl: null,
      httpStatus: null,
      hasHttps: false,
      ownershipConfidence: 0,
      pageTitle: null,
      hasBookingSignals: false,
      hasMobileViewport: null,
      evidence: ['No website URL provided and listing/bio investigation has not completed yet.'],
      blockedReason: null,
      investigatedAt: nowIso,
    };
  }

  // Separate independent URLs from link-in-bio / social-only links
  let hasLinkInBio = false;
  let hasSocialOnly = false;
  let independentUrl: string | null = null;

  for (const url of candidates) {
    const kind = classifyUrlHost(url);
    if (kind === 'independent' && !independentUrl) {
      independentUrl = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    } else if (kind === 'link_in_bio') {
      hasLinkInBio = true;
    } else if (kind === 'social_only') {
      hasSocialOnly = true;
    }
  }

  if (!independentUrl) {
    if (hasLinkInBio) {
      return {
        classification: 'link_in_bio_only',
        resolvedUrl: candidates[0],
        httpStatus: null,
        hasHttps: true,
        ownershipConfidence: 70,
        pageTitle: null,
        hasBookingSignals: false,
        hasMobileViewport: null,
        evidence: [`Only link-in-bio page found (${parseHost(candidates[0])}).`],
        blockedReason: null,
        investigatedAt: nowIso,
      };
    }
    if (hasSocialOnly) {
      return {
        classification: 'social_media_only',
        resolvedUrl: candidates[0],
        httpStatus: null,
        hasHttps: true,
        ownershipConfidence: 70,
        pageTitle: null,
        hasBookingSignals: false,
        hasMobileViewport: null,
        evidence: [`Only social media profile link found (${parseHost(candidates[0])}).`],
        blockedReason: null,
        investigatedAt: nowIso,
      };
    }
    return {
      classification: 'investigation_incomplete',
      resolvedUrl: null,
      httpStatus: null,
      hasHttps: false,
      ownershipConfidence: 0,
      pageTitle: null,
      hasBookingSignals: false,
      hasMobileViewport: null,
      evidence: ['Provided website link was malformed.'],
      blockedReason: null,
      investigatedAt: nowIso,
    };
  }

  // SSRF validation & safe manual redirect chain
  const timeoutMs = input.timeoutMs ?? 8000;
  let currentUrl = independentUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const guard = validateOutboundUrl(currentUrl, {
      allowLocalhost: Boolean(input.allowLocalhostForTest),
    });
    if (!guard.valid || !guard.normalizedUrl) {
      return {
        classification: 'investigation_incomplete',
        resolvedUrl: currentUrl,
        httpStatus: null,
        hasHttps: false,
        ownershipConfidence: 0,
        pageTitle: null,
        hasBookingSignals: false,
        hasMobileViewport: null,
        evidence: [`Blocked unsafe URL (${guard.reason ?? 'SSRF protection'}).`],
        blockedReason: guard.reason ?? 'Blocked by SSRF guard',
        investigatedAt: nowIso,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(guard.normalizedUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'SocialScoutWebsiteInvestigator/1.0',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) break;
        currentUrl = new URL(loc, guard.normalizedUrl).toString();
        const redirectKind = classifyUrlHost(currentUrl);
        if (redirectKind === 'link_in_bio') {
          return {
            classification: 'link_in_bio_only',
            resolvedUrl: currentUrl,
            httpStatus: res.status,
            hasHttps: currentUrl.startsWith('https://'),
            ownershipConfidence: 70,
            pageTitle: null,
            hasBookingSignals: false,
            hasMobileViewport: null,
            evidence: [`Website link redirected to link-in-bio service (${parseHost(currentUrl)}).`],
            blockedReason: null,
            investigatedAt: nowIso,
          };
        }
        if (redirectKind === 'social_only') {
          return {
            classification: 'social_media_only',
            resolvedUrl: currentUrl,
            httpStatus: res.status,
            hasHttps: currentUrl.startsWith('https://'),
            ownershipConfidence: 70,
            pageTitle: null,
            hasBookingSignals: false,
            hasMobileViewport: null,
            evidence: [`Website link redirected to social media profile (${parseHost(currentUrl)}).`],
            blockedReason: null,
            investigatedAt: nowIso,
          };
        }
        continue;
      }

      if (res.status >= 400) {
        return {
          classification: 'existing_website_unavailable',
          resolvedUrl: guard.normalizedUrl,
          httpStatus: res.status,
          hasHttps: guard.normalizedUrl.startsWith('https://'),
          ownershipConfidence: 0,
          pageTitle: null,
          hasBookingSignals: false,
          hasMobileViewport: null,
          evidence: [`Listed website returned HTTP ${res.status}.`],
          blockedReason: null,
          investigatedAt: nowIso,
        };
      }

      // Read capped HTML body (never unbounded)
      const buf = Buffer.from(await res.arrayBuffer());
      const html = buf.subarray(0, MAX_HTML_BYTES).toString('utf8');
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const pageTitle = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 140) : null;
      const hasMobileViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
      const hasBookingSignals = /\b(book now|book online|appointments?|fresha|vagaro|booksy|mindbody|calendly|square\.site)\b/i.test(
        html
      );

      // Strip scripts/styles for ownership verification
      const textOnly = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .slice(0, 12000);

      const ownership = computeOwnershipConfidence(input, pageTitle, textOnly);

      if (ownership.confidence < 35) {
        return {
          classification: 'website_ownership_uncertain',
          resolvedUrl: guard.normalizedUrl,
          httpStatus: res.status,
          hasHttps: guard.normalizedUrl.startsWith('https://'),
          ownershipConfidence: ownership.confidence,
          pageTitle,
          hasBookingSignals,
          hasMobileViewport,
          evidence: [
            'Website is reachable, but page content did not confirm business name, city, or phone ownership.',
          ],
          blockedReason: null,
          investigatedAt: nowIso,
        };
      }

      return {
        classification: 'independent_website_confirmed',
        resolvedUrl: guard.normalizedUrl,
        httpStatus: res.status,
        hasHttps: guard.normalizedUrl.startsWith('https://'),
        ownershipConfidence: ownership.confidence,
        pageTitle,
        hasBookingSignals,
        hasMobileViewport,
        evidence: ownership.evidence,
        blockedReason: null,
        investigatedAt: nowIso,
      };
    } catch (err) {
      return {
        classification: 'existing_website_unavailable',
        resolvedUrl: guard.normalizedUrl,
        httpStatus: null,
        hasHttps: guard.normalizedUrl.startsWith('https://'),
        ownershipConfidence: 0,
        pageTitle: null,
        hasBookingSignals: false,
        hasMobileViewport: null,
        evidence: [
          `Website unreachable: ${err instanceof Error ? err.message : String(err)}`,
        ],
        blockedReason: null,
        investigatedAt: nowIso,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    classification: 'existing_website_unavailable',
    resolvedUrl: currentUrl,
    httpStatus: null,
    hasHttps: currentUrl.startsWith('https://'),
    ownershipConfidence: 0,
    pageTitle: null,
    hasBookingSignals: false,
    hasMobileViewport: null,
    evidence: ['Website exceeded maximum safe redirect hops.'],
    blockedReason: null,
    investigatedAt: nowIso,
  };
}
