import crypto from 'node:crypto';
import { DuckDBInstance } from '@duckdb/node-api';
import type { DatabaseContext } from '../database/client';
import type { BusinessDiscoveryService } from './business-service';
import type { AppLogger } from '../logging/logger';
import {
  CITY_BOUNDING_BOXES,
  INDUSTRY_TO_OVERTURE_CATEGORIES,
  OVERTURE_S3_PLACES_GLOB,
} from './overture-provider';
import { extractSocialProfileUrl } from './identity-matcher';
import { validateOutboundUrl } from '../security/url-guard';
import {
  buildPlatformSearchQuery,
  type DiscoverySearchProviderRouter,
} from './search-provider-router';

export type DiscoveryPlatform = 'instagram' | 'tiktok';

export interface SocialDiscoverySliceInput {
  platform: DiscoveryPlatform;
  country: string;
  city: string;
  industry: string;
  limit: number;
  offset?: number;
  campaignId?: string | null;
  localParquetPath?: string;
  /** Allow scanning public local-business homepages for TikTok/IG links if Overture socials are sparse. */
  allowWebsiteLinkEnrichment?: boolean;
  signal?: AbortSignal;
}

export interface DiscoveredSocialBusinessResult {
  platform: DiscoveryPlatform;
  businessId: string;
  socialProfileId: string;
  businessName: string;
  handle: string;
  profileUrl: string;
  country: string;
  city: string;
  industry: string;
  websiteUrl: string | null;
  discoverySource: string;
  verificationStatus: string;
  activityStatus: string;
  isNewProfile: boolean;
}

export interface SocialDiscoveryBatchResult {
  platform: DiscoveryPlatform;
  outcome: 'completed_with_results' | 'completed_no_matching_results' | 'failed_source_unavailable';
  scanned: number;
  discovered: number;
  duplicatesSkipped: number;
  chainsSkipped: number;
  results: DiscoveredSocialBusinessResult[];
  nextOffset: number;
  explanation: string;
  error?: string;
}

const CHAIN_URL_REGEX = /\/(locations|stores|store-locator|branches|franchise)\//i;
const CHAIN_NAME_BLOCKLIST = new Set([
  "denny's",
  "denny's restaurant",
  "chili's",
  "chili's grill & bar",
  '24 hour fitness',
  'starbucks',
  'mcdonalds',
  "mcdonald's",
  'subway',
  'dunkin',
  'dunkin donuts',
  'great clips',
  'supercuts',
  'sport clips',
  'massage envy',
  'european wax center',
  'planet fitness',
  'orangetheory fitness',
  'chipotle',
  'chipotle mexican grill',
  'panera bread',
  'black rock coffee bar',
  'dutch bros',
  'dutch bros coffee',
  'drybar',
  'blo blow dry bar',
  'floyd\'s 99 barbershop',
]);

function sqlLit(v: string): string {
  return `'${v.replace(/'/g, "''")}'`;
}

function extractStringArray(val: unknown): string[] {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((v) => String(v)).filter(Boolean);
  if (typeof val === 'object' && 'items' in (val as Record<string, unknown>)) {
    const items = (val as { items?: unknown[] }).items;
    if (Array.isArray(items)) return items.map((v) => String(v)).filter(Boolean);
  }
  return [];
}

function isLikelyNationalChain(name: string, websites: string[]): boolean {
  const norm = name.trim().toLowerCase();
  if (CHAIN_NAME_BLOCKLIST.has(norm)) return true;
  if (websites.some((w) => CHAIN_URL_REGEX.test(w))) return true;
  return false;
}

export const INVALID_PLATFORM_TITLES = new Set([
  'tiktok',
  'tiktok - make your day',
  'make your day',
  'instagram',
  'page not found',
  "sorry, this page isn't available.",
  "sorry, this page isn't available",
  "couldn't find this account",
  'log in',
  'login',
  'sign up',
  'signup',
  'explore',
  'discover',
  'for you',
  'reels',
  'stories',
  'home',
  'search',
  'watch',
  'trending',
  'hashtag',
  'posts',
  'videos',
]);

export const NON_BUSINESS_TITLE_REGEX =
  /\b(how to|tips for|managing |mastering the|guide to|tutorial|technique|routine|pov:|day in the life|grwm|get ready with me|why your|top \d+|best \d+|ways to|secret to|things you|before and after|watch this|subscribe|follow me|disrespectful\b|worst experience|experience in\b|storytime|my review of|honest review|reaction to)\b/i;

export function sanitizeBusinessName(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw
    .replace(/\(@[^)]+\).*$/i, '')
    .replace(/\s*[|•·–—-]\s*(Instagram|TikTok|photos and videos|Make Your Day).*$/i, '')
    .replace(/^\s*(Instagram|TikTok)\s*[-:|•·–—]\s*/i, '')
    .split(/\s*[|•·]\s*/)[0]
    .replace(/\s+[-–—]\s+(best|top|premium|leading|official|book|luxury|award|#1)\b.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length > 70) {
    cleaned = cleaned.split(/\s+[-–—]\s+/)[0].trim();
  }
  const norm = cleaned.toLowerCase();
  if (!cleaned || cleaned.length < 2 || INVALID_PLATFORM_TITLES.has(norm) || NON_BUSINESS_TITLE_REGEX.test(cleaned)) {
    return null;
  }
  return cleaned.slice(0, 80);
}

const BUSINESS_SIGNAL_REGEX =
  /\b(salon|studio|spa|barber|barbershop|hair|nail|nails|beauty|lash|lashes|brow|brows|cafe|café|coffee|bakery|restaurant|bistro|kitchen|detailing|auto|car wash|clinic|aesthetics|medspa|massage|grooming|clean|cleaning|landscaping|fitness|pilates|yoga|photo|photography|plumbing|roofing|florist|boutique|shop|store|llc|ltd|inc|booking|book now|appointments|dm to book|whatsapp|located in|open daily)\b/i;

export function validateAndNormalizeBusinessIdentity(input: {
  rawTitle: string;
  handle: string;
  snippet: string;
  profileUrl: string;
  industry: string;
}): { valid: boolean; businessName: string; reason?: string; confidence: number } {
  const handle = input.handle.trim().toLowerCase();
  if (!handle || handle.length < 2 || INVALID_PLATFORM_TITLES.has(handle)) {
    return { valid: false, businessName: '', reason: 'Invalid or generic platform username', confidence: 0 };
  }
  // Reject non-profile URLs such as search, hashtag, login, explore
  if (/\/(explore|discover|search|tag|hashtag|login|accounts|music|directory)\b/i.test(input.profileUrl)) {
    return { valid: false, businessName: '', reason: 'Non-profile platform page (search/explore/hashtag)', confidence: 0 };
  }

  let candidateName = input.rawTitle
    .replace(/\(@[^)]+\).*$/i, '')
    .replace(/\s*[|•·–—-]\s*(Instagram|TikTok|photos and videos|Make Your Day).*$/i, '')
    .replace(/^\s*(Instagram|TikTok)\s*[-:|•·–—]\s*/i, '')
    .split(/\s*[|•·]\s*/)[0]
    .trim();

  const normTitle = candidateName.toLowerCase();
  const titleWords = candidateName.split(/\s+/).filter(Boolean);
  const titleIsInvalid =
    !candidateName ||
    candidateName.length < 2 ||
    INVALID_PLATFORM_TITLES.has(normTitle) ||
    NON_BUSINESS_TITLE_REGEX.test(candidateName) ||
    titleWords.length > 7;

  const combinedContext = `${candidateName} ${handle} ${input.snippet}`;
  const hasBusinessSignal =
    BUSINESS_SIGNAL_REGEX.test(combinedContext) ||
    combinedContext.toLowerCase().includes(input.industry.toLowerCase().split(' ')[0] ?? '');

  if (titleIsInvalid) {
    // Never use a video/article title as a business name. Only recover from handle if handle itself clearly names a business.
    const handlePretty = handle
      .replace(/[._-]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .trim();
    if (!BUSINESS_SIGNAL_REGEX.test(handlePretty)) {
      return {
        valid: false,
        businessName: '',
        reason: `Rejected non-business page or content title ("${candidateName || input.rawTitle.slice(0, 60)}")`,
        confidence: 0,
      };
    }
    candidateName = handlePretty;
  }

  if (!hasBusinessSignal) {
    return {
      valid: false,
      businessName: '',
      reason: `Rejected personal/creator account without business evidence (@${handle})`,
      confidence: 0,
    };
  }

  return {
    valid: true,
    businessName: candidateName.slice(0, 100),
    confidence: titleIsInvalid ? 62 : 76,
  };
}

function extractFirstAddress(addrRaw: unknown, fallbackCity: string): { city: string; freeform: string | null } {
  const items =
    addrRaw && typeof addrRaw === 'object' && 'items' in (addrRaw as Record<string, unknown>)
      ? ((addrRaw as { items?: unknown[] }).items ?? [])
      : Array.isArray(addrRaw)
        ? addrRaw
        : [];
  const firstRaw = items[0] as Record<string, unknown> | undefined;
  const first =
    firstRaw && typeof firstRaw.entries === 'object' && firstRaw.entries !== null
      ? (firstRaw.entries as Record<string, unknown>)
      : firstRaw;
  const freeform =
    first && typeof first.freeform === 'string' && first.freeform.trim() ? first.freeform.trim() : null;
  return { city: fallbackCity, freeform };
}

/**
 * Safely fetches a business's public homepage (SSRF-guarded, 256 KB cap, no login bypass)
 * to extract genuine published Instagram or TikTok links when Overture socials lack them.
 */
async function extractPublicHomepageSocialLink(
  websiteUrl: string,
  platform: DiscoveryPlatform,
  signal?: AbortSignal
): Promise<{ handle: string; url: string } | null> {
  const check = validateOutboundUrl(websiteUrl);
  if (!check.valid || !check.normalizedUrl) return null;
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 6000);
    if (signal) signal.addEventListener('abort', () => ac.abort(), { once: true });
    try {
      const res = await fetch(check.normalizedUrl, {
        method: 'GET',
        redirect: 'follow',
        signal: ac.signal,
        headers: { 'User-Agent': 'SocialScout-PublicBot/1.0 (+https://socialscout.local)' },
      });
      if (!res.ok) return null;
      const ct = res.headers.get('content-type') ?? '';
      if (!ct.includes('text/html') && !ct.includes('application/xhtml')) return null;
      const html = (await res.text()).slice(0, 256_000);
      const regex =
        platform === 'tiktok'
          ? /https?:\/\/(?:www\.|m\.)?tiktok\.com\/@([a-zA-Z0-9._]{2,40})/gi
          : /https?:\/\/(?:www\.)?instagram\.com\/([a-zA-Z0-9._]{2,35})(?:\/|["'?#\s<])/gi;
      const blocked = new Set(['p', 'reel', 'reels', 'stories', 'explore', 'accounts', 'share', 'sharer', 'discover', 'tag', 'music']);
      for (const m of html.matchAll(regex)) {
        const handle = (m[1] ?? '').trim().toLowerCase().replace(/\/+$/, '');
        if (!handle || blocked.has(handle)) continue;
        const canonicalUrl =
          platform === 'tiktok'
            ? `https://www.tiktok.com/@${handle}`
            : `https://www.instagram.com/${handle}/`;
        return { handle, url: canonicalUrl };
      }
      return null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

/**
 * Social-Media-First Discovery Service powering:
 * - Agent 1: Instagram Discovery Agent
 * - Agent 2: TikTok Discovery Agent
 *
 * Strictly requires a genuine Instagram or TikTok profile URL before counting any business
 * toward platform targets. Never fabricates usernames, follower counts, bios, or post dates.
 */
export class SocialFirstDiscoveryService {
  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly businessService: BusinessDiscoveryService,
    private readonly logger: AppLogger,
    private readonly defaultParquetSource = OVERTURE_S3_PLACES_GLOB,
    private readonly searchRouter?: DiscoverySearchProviderRouter
  ) {}

  async discoverForPlatform(input: SocialDiscoverySliceInput): Promise<SocialDiscoveryBatchResult> {
    const country = input.country.trim().toUpperCase();
    const bbox =
      Object.values(CITY_BOUNDING_BOXES).find(
        (b) => b.country === country && b.city.toLowerCase() === input.city.trim().toLowerCase()
      ) ??
      Object.values(CITY_BOUNDING_BOXES).find((b) => b.country === country) ??
      CITY_BOUNDING_BOXES['US:Austin'];

    const normInd = input.industry.trim().toLowerCase();
    const cats = INDUSTRY_TO_OVERTURE_CATEGORIES[normInd] ?? [normInd.replace(/\s+/g, '_')];
    const catSql = cats.map(sqlLit).join(', ');
    const sourcePath = input.localParquetPath ?? this.defaultParquetSource;
    const isRemote = sourcePath.startsWith('s3://') || sourcePath.startsWith('https://');
    const offset = Math.max(0, input.offset ?? 0);
    const fetchLimit = Math.min(80, Math.max(input.limit * 4, 20));
    const domainPattern = input.platform === 'instagram' ? '%instagram.com/%' : '%tiktok.com/%';

    const instance = await DuckDBInstance.create(':memory:');
    const conn = await instance.connect();
    let scanned = 0;
    let duplicatesSkipped = 0;
    let chainsSkipped = 0;
    const results: DiscoveredSocialBusinessResult[] = [];

    // 0. Primary external search provider discovery (Exa Lite primary -> Tavily Basic secondary/verification)
    if (this.searchRouter && results.length < input.limit) {
      const searchQuery = buildPlatformSearchQuery({
        platform: input.platform,
        industry: input.industry,
        city: bbox.city,
        country: bbox.country,
      });
      const searchRes = await this.searchRouter.searchSocialProfiles({
        platform: input.platform,
        query: searchQuery,
        maxResults: Math.min(10, input.limit),
      });
      if (!searchRes.error && searchRes.candidates.length > 0) {
        scanned += searchRes.rawResults.length;
        for (const cand of searchRes.candidates) {
          if (input.signal?.aborted || results.length >= input.limit) break;

          const identity = validateAndNormalizeBusinessIdentity({
            rawTitle: cand.title,
            handle: cand.handle,
            snippet: cand.snippet,
            profileUrl: cand.profileUrl,
            industry: input.industry,
          });
          if (!identity.valid) {
            this.logger.debug('discovery', identity.reason ?? 'Rejected invalid search candidate', {
              platform: input.platform,
              handle: cand.handle,
              rawTitle: cand.title,
            });
            continue;
          }
          const cleanName = identity.businessName;
          if (isLikelyNationalChain(cleanName, [])) {
            chainsSkipped += 1;
            continue;
          }

          // Verify whether this business actually has an independent website via Tavily Basic before assuming No Website
          let verifiedWebsite: string | null = null;
          if (this.searchRouter) {
            const ver = await this.searchRouter.verifyBusinessWithTavily(cleanName, bbox.city, bbox.country);
            if (ver.verified && ver.websiteUrl) verifiedWebsite = ver.websiteUrl;
          }

          const saved = await this.persistSocialBusiness({
            platform: input.platform,
            handle: cand.handle,
            profileUrl: cand.profileUrl,
            businessName: cleanName,
            country: bbox.country,
            city: bbox.city,
            address: null,
            industry: input.industry,
            category: input.industry,
            websiteUrl: verifiedWebsite,
            publicPhone: null,
            publicEmail: null,
            otherInstagramUrl: input.platform === 'instagram' ? cand.profileUrl : null,
            otherTiktokUrl: input.platform === 'tiktok' ? cand.profileUrl : null,
            sourceReference: cand.profileUrl,
            discoverySource: `${cand.providerId}:search_index`,
            sourceConfidence: verifiedWebsite ? Math.max(80, identity.confidence) : identity.confidence,
            campaignId: input.campaignId ?? null,
          });
          if (!saved.isNewProfile) duplicatesSkipped += 1;
          else results.push(saved);
        }
      }
    }

    if (results.length >= input.limit) {
      conn.closeSync();
      instance.closeSync();
      return {
        platform: input.platform,
        outcome: 'completed_with_results',
        scanned,
        discovered: results.length,
        duplicatesSkipped,
        chainsSkipped,
        results,
        nextOffset: offset,
        explanation: `Discovered ${results.length} ${input.platform} business profile(s) via external search provider (Exa Lite / Tavily Basic).`,
      };
    }

    try {
      if (isRemote) {
        await conn.run("INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2';");
      }

      // Inspect columns once so both Overture 2026-11-18.0 (`taxonomy.primary`) and legacy Parquet (`categories.primary`) work
      const desc = await conn.runAndReadAll(`DESCRIBE SELECT * FROM read_parquet(${sqlLit(sourcePath)})`);
      const cols = new Set(desc.getRowObjects().map((r) => String(r.column_name ?? '').toLowerCase()));
      const catExpr = cols.has('taxonomy')
        ? 'taxonomy.primary'
        : cols.has('categories')
          ? 'categories.primary'
          : 'basic_category';
      const brandFilter = cols.has('brand') ? 'AND brand IS NULL' : '';

      // 1. Primary query: genuine local businesses that publish an IG or TikTok URL in Overture `socials`,
      // strictly prioritizing businesses WITHOUT an independent website first (BL-001)
      const sql = `
        SELECT id, names.primary AS business_name, ${catExpr} AS primary_category,
               confidence, websites, socials, phones, emails, addresses
        FROM read_parquet(${sqlLit(sourcePath)})
        WHERE bbox.xmin BETWEEN ${bbox.xmin} AND ${bbox.xmax}
          AND bbox.ymin BETWEEN ${bbox.ymin} AND ${bbox.ymax}
          AND lower(coalesce(${catExpr}, '')) IN (${catSql})
          ${brandFilter}
          AND len(list_filter(coalesce(socials, []), lambda x: lower(x) LIKE ${sqlLit(domainPattern)})) > 0
        ORDER BY CASE WHEN websites IS NULL OR len(websites) = 0 THEN 0 ELSE 1 END ASC, confidence DESC NULLS LAST, id ASC
        LIMIT ${fetchLimit}
        OFFSET ${offset}
      `;
      const reader = await conn.runAndReadAll(sql);
      const rows = reader.getRowObjects();
      scanned += rows.length;

      for (const r of rows) {
        if (input.signal?.aborted) break;
        if (results.length >= input.limit) break;
        const name = sanitizeBusinessName(String(r.business_name ?? ''));
        if (!name) continue;
        const websites = extractStringArray(r.websites);
        if (isLikelyNationalChain(name, websites)) {
          chainsSkipped += 1;
          continue;
        }
        const socials = extractStringArray(r.socials);
        const extracted = extractSocialProfileUrl(input.platform, socials);
        if (!extracted) continue;

        const saved = await this.persistSocialBusiness({
          platform: input.platform,
          handle: extracted.handle,
          profileUrl: extracted.url,
          businessName: name,
          country: bbox.country,
          city: bbox.city,
          address: extractFirstAddress(r.addresses, bbox.city).freeform,
          industry: input.industry,
          category: r.primary_category ? String(r.primary_category) : input.industry,
          websiteUrl: websites[0] ?? null,
          publicPhone: extractStringArray(r.phones)[0] ?? null,
          publicEmail: extractStringArray(r.emails)[0] ?? null,
          otherInstagramUrl: extractSocialProfileUrl('instagram', socials)?.url ?? null,
          otherTiktokUrl: extractSocialProfileUrl('tiktok', socials)?.url ?? null,
          sourceReference: `https://explore.overturemaps.org/#place=${encodeURIComponent(String(r.id))}`,
          discoverySource: `overture_social_link:${input.platform}`,
          sourceConfidence: typeof r.confidence === 'number' ? Math.round(r.confidence * 100) : null,
          campaignId: input.campaignId ?? null,
        });

        if (!saved.isNewProfile) {
          duplicatesSkipped += 1;
        } else {
          results.push(saved);
        }
      }

      // 2. Supplementary public-homepage link discovery (especially valuable for TikTok where Overture `socials` is sparse)
      if (results.length < input.limit && (input.allowWebsiteLinkEnrichment ?? true)) {
        const webSql = `
          SELECT id, names.primary AS business_name, ${catExpr} AS primary_category,
                 confidence, websites, socials, phones, emails, addresses
          FROM read_parquet(${sqlLit(sourcePath)})
          WHERE bbox.xmin BETWEEN ${bbox.xmin} AND ${bbox.xmax}
            AND bbox.ymin BETWEEN ${bbox.ymin} AND ${bbox.ymax}
            AND lower(coalesce(${catExpr}, '')) IN (${catSql})
            ${brandFilter}
            AND len(coalesce(websites, [])) > 0
          ORDER BY confidence DESC NULLS LAST, id ASC
          LIMIT 6
          OFFSET ${offset}
        `;
        const webReader = await conn.runAndReadAll(webSql);
        const webRows = webReader.getRowObjects();

        for (const r of webRows) {
          if (input.signal?.aborted) break;
          if (results.length >= Math.min(input.limit, 2)) break;
          const name = sanitizeBusinessName(String(r.business_name ?? ''));
          const websites = extractStringArray(r.websites);
          if (!name || websites.length === 0 || isLikelyNationalChain(name, websites)) continue;
          scanned += 1;

          const found = await extractPublicHomepageSocialLink(websites[0], input.platform, input.signal);
          if (!found) continue;

          const socials = extractStringArray(r.socials);
          const saved = await this.persistSocialBusiness({
            platform: input.platform,
            handle: found.handle,
            profileUrl: found.url,
            businessName: name,
            country: bbox.country,
            city: bbox.city,
            address: extractFirstAddress(r.addresses, bbox.city).freeform,
            industry: input.industry,
            category: r.primary_category ? String(r.primary_category) : input.industry,
            websiteUrl: websites[0],
            publicPhone: extractStringArray(r.phones)[0] ?? null,
            publicEmail: extractStringArray(r.emails)[0] ?? null,
            otherInstagramUrl:
              input.platform === 'instagram'
                ? found.url
                : (extractSocialProfileUrl('instagram', socials)?.url ?? null),
            otherTiktokUrl:
              input.platform === 'tiktok'
                ? found.url
                : (extractSocialProfileUrl('tiktok', socials)?.url ?? null),
            sourceReference: websites[0],
            discoverySource: `public_website_social_link:${input.platform}`,
            sourceConfidence: typeof r.confidence === 'number' ? Math.round(r.confidence * 100) : 80,
            campaignId: input.campaignId ?? null,
          });

          if (!saved.isNewProfile) {
            duplicatesSkipped += 1;
          } else {
            results.push(saved);
          }
        }
      }

      const outcome =
        results.length > 0 ? 'completed_with_results' : 'completed_no_matching_results';
      const explanation =
        results.length > 0
          ? `Discovered ${results.length} genuine ${input.platform} business profile(s) in ${bbox.city}, ${bbox.country} (${scanned} scanned, ${duplicatesSkipped} duplicates, ${chainsSkipped} chains excluded).`
          : `No new independent ${input.platform} business profiles found for ${input.industry} in ${bbox.city}, ${bbox.country} (${scanned} scanned, ${duplicatesSkipped} duplicates, ${chainsSkipped} chains excluded).`;

      this.logger.info('social-discovery', explanation, {
        platform: input.platform,
        country: bbox.country,
        city: bbox.city,
        industry: input.industry,
        discovered: results.length,
      });

      return {
        platform: input.platform,
        outcome,
        scanned,
        discovered: results.length,
        duplicatesSkipped,
        chainsSkipped,
        results,
        nextOffset: offset + fetchLimit,
        explanation,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        platform: input.platform,
        outcome: 'failed_source_unavailable',
        scanned,
        discovered: results.length,
        duplicatesSkipped,
        chainsSkipped,
        results,
        nextOffset: offset,
        explanation: `${input.platform} discovery source error: ${message}`,
        error: message,
      };
    } finally {
      conn.closeSync();
      instance.closeSync();
    }
  }

  private async persistSocialBusiness(params: {
    platform: DiscoveryPlatform;
    handle: string;
    profileUrl: string;
    businessName: string;
    country: string;
    city: string;
    address: string | null;
    industry: string;
    category: string;
    websiteUrl: string | null;
    publicPhone: string | null;
    publicEmail: string | null;
    otherInstagramUrl: string | null;
    otherTiktokUrl: string | null;
    sourceReference: string;
    discoverySource: string;
    sourceConfidence: number | null;
    campaignId: string | null;
  }): Promise<DiscoveredSocialBusinessResult> {
    const now = new Date().toISOString();

    // 1. Check platform-level handle deduplication first
    const existingProfile = await this.dbCtx.pool.query<{ id: string; business_id: string | null }>(
      `SELECT id, business_id FROM social_profiles WHERE platform = $1 AND handle = $2 LIMIT 1`,
      [params.platform, params.handle]
    );
    if (existingProfile.rows[0]) {
      return {
        platform: params.platform,
        businessId: existingProfile.rows[0].business_id ?? '',
        socialProfileId: existingProfile.rows[0].id,
        businessName: params.businessName,
        handle: params.handle,
        profileUrl: params.profileUrl,
        country: params.country,
        city: params.city,
        industry: params.industry,
        websiteUrl: params.websiteUrl,
        discoverySource: params.discoverySource,
        verificationStatus: 'duplicate_profile',
        activityStatus: 'activity_unavailable',
        isNewProfile: false,
      };
    }

    // 2. Link to ONE canonical business record (dedupes across IG & TikTok for the same business!)
    const created = await this.businessService.createBusiness(
      {
        name: params.businessName,
        country: params.country,
        city: params.city,
        industry: params.industry,
        websiteUrl: params.websiteUrl,
        publicEmail: params.publicEmail,
        publicPhone: params.publicPhone,
        instagramUrl: params.platform === 'instagram' ? params.profileUrl : params.otherInstagramUrl,
        tiktokUrl: params.platform === 'tiktok' ? params.profileUrl : params.otherTiktokUrl,
        discoverySource: params.discoverySource,
      },
      {
        campaignId: params.campaignId,
        sourceReference: params.sourceReference,
        address: params.address,
        discoveredAt: now,
        verificationConfidence: params.sourceConfidence,
      }
    );

    // Ensure canonical business has the newly discovered platform URL even if it already existed from the other platform
    if (created.duplicate) {
      const col = params.platform === 'instagram' ? 'instagram_url' : 'tiktok_url';
      await this.dbCtx.pool.query(
        `UPDATE businesses SET ${col} = COALESCE(${col}, $2), updated_at = $3 WHERE id = $1`,
        [created.business.id, params.profileUrl, now]
      );
    }

    // 3. Persist platform-specific social profile with honest verification & activity evidence
    const hasLocation = Boolean(params.city && params.country);
    const hasEvidence = Boolean(params.address || params.publicPhone || params.websiteUrl);
    const verificationStatus =
      hasLocation && hasEvidence ? 'verified_business' : 'unverified_business';
    const activityStatus = 'activity_unavailable'; // Honest: Overture/website links do not expose latest post timestamp without platform API
    const evidence = {
      source: params.discoverySource,
      sourceReference: params.sourceReference,
      address: params.address,
      publicPhone: params.publicPhone,
      publicEmail: params.publicEmail,
      sourceConfidence: params.sourceConfidence,
      activityNote:
        params.platform === 'tiktok'
          ? 'TikTok provides no commercial third-party video activity API; post recency requires user verification.'
          : 'Instagram Business Discovery API permission is required to read live follower/post counts; never fabricated.',
    };

    const socialProfileId = crypto.randomUUID();
    await this.dbCtx.pool.query(
      `INSERT INTO social_profiles (
         id, business_id, platform, handle, profile_url, display_name, category, location, website_link,
         discovery_source, verification_status, activity_status, verification_evidence_json, verified_at, fetched_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14)
       ON CONFLICT (platform, handle) DO NOTHING`,
      [
        socialProfileId,
        created.business.id,
        params.platform,
        params.handle,
        params.profileUrl,
        params.businessName,
        params.category,
        `${params.city}, ${params.country}`,
        params.websiteUrl,
        params.discoverySource,
        verificationStatus,
        activityStatus,
        JSON.stringify(evidence),
        now,
      ]
    );

    // Update canonical business verification status & lead primary platform
    await this.dbCtx.pool.query(
      `UPDATE businesses SET verification_status = $2, updated_at = $3 WHERE id = $1`,
      [created.business.id, verificationStatus === 'verified_business' ? 'verified' : 'needs_review', now]
    );
    await this.dbCtx.pool.query(
      `UPDATE leads
       SET primary_platform = CASE
             WHEN primary_platform IS NULL THEN $2
             WHEN primary_platform = $2 THEN $2
             ELSE 'both'
           END,
           crm_stage = CASE WHEN crm_stage = 'discovered' AND $3 = 'verified_business' THEN 'verified' ELSE crm_stage END,
           updated_at = $4
       WHERE business_id = $1`,
      [created.business.id, params.platform, verificationStatus, now]
    );

    // Record CRM discovery event
    await this.dbCtx.pool.query(
      `INSERT INTO outreach_records (id, business_id, platform, event_type, status, notes, created_at)
       VALUES ($1,$2,$3,'discovered','recorded',$4,$5)`,
      [
        crypto.randomUUID(),
        created.business.id,
        params.platform,
        `Discovered @${params.handle} via ${params.discoverySource}`,
        now,
      ]
    );

    return {
      platform: params.platform,
      businessId: created.business.id,
      socialProfileId,
      businessName: params.businessName,
      handle: params.handle,
      profileUrl: params.profileUrl,
      country: params.country,
      city: params.city,
      industry: params.industry,
      websiteUrl: params.websiteUrl,
      discoverySource: params.discoverySource,
      verificationStatus,
      activityStatus,
      isNewProfile: true,
    };
  }
}
