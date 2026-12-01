import crypto from 'node:crypto';
import type { DatabaseContext } from '../database/client';
import type { SecretStore } from '../security/secret-store';
import type { AppLogger } from '../logging/logger';

export type SearchProviderId = 'exa_lite' | 'tavily_basic';

export interface SearchProviderStatusDTO {
  id: SearchProviderId;
  displayName: string;
  role: 'primary' | 'secondary_fallback';
  websiteUrl: string;
  freeTierSummary: string;
  enabled: boolean;
  priority: number;
  preferredPlatform: 'all' | 'instagram' | 'tiktok';
  configured: boolean;
  apiKeyHint: string | null;
  status: 'not_configured' | 'connected' | 'error' | 'rate_limited' | 'budget_exhausted';
  dailyBudget: number;
  monthlyBudget: number;
  allowPaidUsage: boolean;
  requestsToday: number;
  requestsMonth: number;
  remainingDaily: number;
  remainingMonthly: number;
  successfulResults: number;
  lastSuccessfulAt: string | null;
  lastError: string | null;
  capabilities: {
    platforms: Array<'instagram' | 'tiktok'>;
    domainFiltering: boolean;
    businessVerification: boolean;
    profileEnrichment: boolean;
    searchMode: string;
  };
}

export interface SearchProfileCandidate {
  providerId: SearchProviderId;
  platform: 'instagram' | 'tiktok';
  handle: string;
  profileUrl: string;
  title: string;
  snippet: string;
  publishedDate: string | null;
  evidenceType: 'search_index_evidence';
}

export interface SearchQueryResponse {
  providerId: SearchProviderId | null;
  fromCache: boolean;
  query: string;
  platform: 'instagram' | 'tiktok' | 'web';
  candidates: SearchProfileCandidate[];
  rawResults: Array<{ title: string; url: string; snippet: string }>;
  fallbackUsed: boolean;
  error?: string;
}

const PROVIDER_DEFAULTS: Array<{
  id: SearchProviderId;
  displayName: string;
  role: 'primary' | 'secondary_fallback';
  websiteUrl: string;
  freeTierSummary: string;
  priority: number;
  dailyBudget: number;
  monthlyBudget: number;
  capabilities: SearchProviderStatusDTO['capabilities'];
}> = [
  {
    id: 'exa_lite',
    displayName: 'Exa Lite',
    role: 'primary',
    websiteUrl: 'https://exa.ai/',
    freeTierSummary: 'Starter Plan: $10/month free credits (~2,500 Lite searches/month, no credit card required).',
    priority: 1,
    dailyBudget: 80,
    monthlyBudget: 2500,
    capabilities: {
      platforms: ['instagram', 'tiktok'],
      domainFiltering: true,
      businessVerification: true,
      profileEnrichment: false,
      searchMode: 'type: "lite" with includeDomains',
    },
  },
  {
    id: 'tavily_basic',
    displayName: 'Tavily Basic',
    role: 'secondary_fallback',
    websiteUrl: 'https://www.tavily.com/',
    freeTierSummary: 'Researcher Plan: 1,000 free API credits/month (1 credit per Basic search, no credit card required).',
    priority: 2,
    dailyBudget: 33,
    monthlyBudget: 1000,
    capabilities: {
      platforms: ['instagram', 'tiktok'],
      domainFiltering: true,
      businessVerification: true,
      profileEnrichment: false,
      searchMode: 'search_depth: "basic" with include_domains',
    },
  },
];

const BLOCKED_IG_SEGMENTS = new Set([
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
]);

const BLOCKED_TT_SEGMENTS = new Set(['discover', 'tag', 'music', 'explore', 'login', 'signup', 'legal', 'about', 'business']);

function dateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function monthKey(): string {
  return new Date().toISOString().slice(0, 7);
}

function maskKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 6) return '••••';
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`;
}

export function extractSocialProfileFromSearchUrl(
  rawUrl: string,
  platform: 'instagram' | 'tiktok'
): { handle: string; profileUrl: string } | null {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
    if (platform === 'instagram') {
      if (host !== 'instagram.com') return null;
      const segs = u.pathname.split('/').filter(Boolean);
      const handle = (segs[0] ?? '').toLowerCase().replace(/^@/, '');
      if (!handle || handle.length < 2 || BLOCKED_IG_SEGMENTS.has(handle)) return null;
      if (!/^[a-z0-9._]{2,35}$/.test(handle)) return null;
      return { handle, profileUrl: `https://www.instagram.com/${handle}/` };
    }
    if (host !== 'tiktok.com') return null;
    const segs = u.pathname.split('/').filter(Boolean);
    const first = (segs[0] ?? '').toLowerCase();
    if (!first.startsWith('@')) return null;
    const handle = first.slice(1);
    if (!handle || handle.length < 2 || BLOCKED_TT_SEGMENTS.has(handle)) return null;
    if (!/^[a-z0-9._]{2,40}$/.test(handle)) return null;
    return { handle, profileUrl: `https://www.tiktok.com/@${handle}` };
  } catch {
    return null;
  }
}

export function buildPlatformSearchQuery(params: {
  platform: 'instagram' | 'tiktok';
  industry: string;
  city: string;
  country: string;
}): string {
  const platformName = params.platform === 'instagram' ? 'Instagram business profile' : 'TikTok business account';
  return `Independent ${params.industry} in ${params.city} ${params.country} ${platformName}`;
}

/**
 * Modular Discovery Provider Router supporting ONLY Exa Lite (primary) and Tavily Basic (secondary/fallback).
 * - Stores API keys securely in OS-backed SecretStore (never plaintext in DB or logs).
 * - Enforces daily & monthly free-tier budgets (never silently enables paid usage).
 * - Caches reusable search results in PostgreSQL (`search_provider_cache`) to prevent duplicate API credits.
 * - Automatically falls back from Exa Lite to Tavily Basic on error/rate-limit/budget exhaustion.
 */
export class DiscoverySearchProviderRouter {
  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly secretStore: SecretStore,
    private readonly logger: AppLogger
  ) {}

  async initialize(): Promise<void> {
    const now = new Date().toISOString();
    const dKey = dateKey();
    const mKey = monthKey();
    for (const def of PROVIDER_DEFAULTS) {
      await this.dbCtx.pool.query(
        `INSERT INTO search_providers (
           id, display_name, enabled, priority, preferred_platform, status,
           daily_budget, monthly_budget, allow_paid_usage, requests_today, requests_month,
           successful_results, usage_date_key, usage_month_key, capabilities_json, updated_at
         ) VALUES ($1,$2,TRUE,$3,'all','not_configured',$4,$5,FALSE,0,0,0,$6,$7,$8,$9)
         ON CONFLICT (id) DO NOTHING`,
        [
          def.id,
          def.displayName,
          def.priority,
          def.dailyBudget,
          def.monthlyBudget,
          dKey,
          mKey,
          JSON.stringify(def.capabilities),
          now,
        ]
      );
    }
  }

  private async rolloverUsageIfNeeded(row: Record<string, unknown>): Promise<{ requestsToday: number; requestsMonth: number }> {
    const dKey = dateKey();
    const mKey = monthKey();
    let requestsToday = Number(row.requests_today ?? 0);
    let requestsMonth = Number(row.requests_month ?? 0);
    if (String(row.usage_date_key) !== dKey || String(row.usage_month_key) !== mKey) {
      if (String(row.usage_date_key) !== dKey) requestsToday = 0;
      if (String(row.usage_month_key) !== mKey) requestsMonth = 0;
      await this.dbCtx.pool.query(
        `UPDATE search_providers SET requests_today=$2, requests_month=$3, usage_date_key=$4, usage_month_key=$5 WHERE id=$1`,
        [row.id, requestsToday, requestsMonth, dKey, mKey]
      );
    }
    return { requestsToday, requestsMonth };
  }

  async listProviders(): Promise<SearchProviderStatusDTO[]> {
    await this.initialize();
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM search_providers ORDER BY priority ASC, id ASC`
    );
    const out: SearchProviderStatusDTO[] = [];
    for (const row of res.rows) {
      const id = String(row.id) as SearchProviderId;
      const meta = PROVIDER_DEFAULTS.find((d) => d.id === id);
      if (!meta) continue;
      const { requestsToday, requestsMonth } = await this.rolloverUsageIfNeeded(row);
      const dailyBudget = Number(row.daily_budget ?? meta.dailyBudget);
      const monthlyBudget = Number(row.monthly_budget ?? meta.monthlyBudget);
      const configured = Boolean(row.secret_ref);
      let status = String(row.status) as SearchProviderStatusDTO['status'];
      if (!configured) status = 'not_configured';
      else if (requestsToday >= dailyBudget || requestsMonth >= monthlyBudget) status = 'budget_exhausted';

      out.push({
        id,
        displayName: meta.displayName,
        role: meta.role,
        websiteUrl: meta.websiteUrl,
        freeTierSummary: meta.freeTierSummary,
        enabled: Boolean(row.enabled),
        priority: Number(row.priority ?? meta.priority),
        preferredPlatform: (row.preferred_platform as 'all' | 'instagram' | 'tiktok') ?? 'all',
        configured,
        apiKeyHint: (row.api_key_hint as string | null) ?? null,
        status,
        dailyBudget,
        monthlyBudget,
        allowPaidUsage: Boolean(row.allow_paid_usage),
        requestsToday,
        requestsMonth,
        remainingDaily: Math.max(0, dailyBudget - requestsToday),
        remainingMonthly: Math.max(0, monthlyBudget - requestsMonth),
        successfulResults: Number(row.successful_results ?? 0),
        lastSuccessfulAt: (row.last_successful_at as string | null) ?? null,
        lastError: (row.last_error as string | null) ?? null,
        capabilities: meta.capabilities,
      });
    }
    return out;
  }

  async configureProvider(input: {
    id: SearchProviderId;
    apiKey?: string;
    enabled?: boolean;
    priority?: number;
    preferredPlatform?: 'all' | 'instagram' | 'tiktok';
    dailyBudget?: number;
    monthlyBudget?: number;
  }): Promise<SearchProviderStatusDTO> {
    await this.initialize();
    const now = new Date().toISOString();
    if (input.apiKey !== undefined) {
      const trimmed = input.apiKey.trim();
      const secretRef = `search_provider:${input.id}`;
      if (trimmed.length === 0) {
        await this.secretStore.deleteSecret(secretRef).catch(() => {});
        await this.dbCtx.pool.query(
          `UPDATE search_providers SET secret_ref=NULL, api_key_hint=NULL, status='not_configured', last_error=NULL, updated_at=$2 WHERE id=$1`,
          [input.id, now]
        );
      } else {
        await this.secretStore.setSecret(secretRef, trimmed);
        await this.dbCtx.pool.query(
          `UPDATE search_providers SET secret_ref=$2, api_key_hint=$3, status='connected', last_error=NULL, updated_at=$4 WHERE id=$1`,
          [input.id, secretRef, maskKey(trimmed), now]
        );
      }
    }
    if (input.enabled !== undefined) {
      await this.dbCtx.pool.query(`UPDATE search_providers SET enabled=$2, updated_at=$3 WHERE id=$1`, [
        input.id,
        input.enabled,
        now,
      ]);
    }
    if (input.priority !== undefined) {
      await this.dbCtx.pool.query(`UPDATE search_providers SET priority=$2, updated_at=$3 WHERE id=$1`, [
        input.id,
        Math.max(1, Math.min(10, Math.round(input.priority))),
        now,
      ]);
    }
    if (input.preferredPlatform !== undefined) {
      await this.dbCtx.pool.query(`UPDATE search_providers SET preferred_platform=$2, updated_at=$3 WHERE id=$1`, [
        input.id,
        input.preferredPlatform,
        now,
      ]);
    }
    if (input.dailyBudget !== undefined) {
      await this.dbCtx.pool.query(`UPDATE search_providers SET daily_budget=$2, updated_at=$3 WHERE id=$1`, [
        input.id,
        Math.max(1, Math.min(1000, Math.round(input.dailyBudget))),
        now,
      ]);
    }
    if (input.monthlyBudget !== undefined) {
      await this.dbCtx.pool.query(`UPDATE search_providers SET monthly_budget=$2, updated_at=$3 WHERE id=$1`, [
        input.id,
        Math.max(1, Math.min(10000, Math.round(input.monthlyBudget))),
        now,
      ]);
    }
    const list = await this.listProviders();
    return list.find((p) => p.id === input.id)!;
  }

  async testConnection(id: SearchProviderId): Promise<{ ok: boolean; latencyMs: number; message: string; resultCount?: number }> {
    const start = Date.now();
    const res = await this.executeSingleProvider(id, {
      query: 'independent hair salon Dubai Instagram',
      platform: 'instagram',
      maxResults: 3,
      bypassCache: true,
    });
    const latencyMs = Date.now() - start;
    if (res.error) {
      return { ok: false, latencyMs, message: res.error };
    }
    return {
      ok: true,
      latencyMs,
      message: `${id === 'exa_lite' ? 'Exa Lite' : 'Tavily Basic'} connected (${res.rawResults.length} results, ${res.candidates.length} profile URLs).`,
      resultCount: res.rawResults.length,
    };
  }

  async testSearch(input: {
    id: SearchProviderId;
    query: string;
    platform: 'instagram' | 'tiktok';
    maxResults?: number;
  }): Promise<SearchQueryResponse> {
    return this.executeSingleProvider(input.id, {
      query: input.query,
      platform: input.platform,
      maxResults: input.maxResults ?? 5,
      bypassCache: false,
    });
  }

  /**
   * Routed platform search with caching, budget enforcement, and automatic Exa Lite -> Tavily Basic fallback.
   */
  async searchSocialProfiles(params: {
    platform: 'instagram' | 'tiktok';
    query: string;
    maxResults?: number;
    preferredProviders?: SearchProviderId[];
  }): Promise<SearchQueryResponse> {
    const providers = await this.listProviders();
    const order = (params.preferredProviders ?? ['exa_lite', 'tavily_basic']).filter((id) =>
      providers.some((p) => p.id === id)
    );
    const eligible = order
      .map((id) => providers.find((p) => p.id === id)!)
      .filter(
        (p) =>
          p.enabled &&
          p.configured &&
          (p.preferredPlatform === 'all' || p.preferredPlatform === params.platform) &&
          p.remainingDaily > 0 &&
          p.remainingMonthly > 0
      )
      .sort((a, b) => a.priority - b.priority);

    if (eligible.length === 0) {
      return {
        providerId: null,
        fromCache: false,
        query: params.query,
        platform: params.platform,
        candidates: [],
        rawResults: [],
        fallbackUsed: false,
        error: 'No configured discovery search provider (Exa Lite or Tavily Basic) with remaining free-tier budget.',
      };
    }

    let lastError = '';
    for (let i = 0; i < eligible.length; i++) {
      const prov = eligible[i];
      const res = await this.executeSingleProvider(prov.id, {
        query: params.query,
        platform: params.platform,
        maxResults: params.maxResults ?? 10,
      });
      if (!res.error && (res.candidates.length > 0 || i === eligible.length - 1)) {
        return { ...res, fallbackUsed: i > 0 || prov.role === 'secondary_fallback' };
      }
      lastError = res.error ? `${prov.displayName}: ${res.error}` : `${prov.displayName}: 0 matching profile URLs`;
    }

    return {
      providerId: eligible[eligible.length - 1]?.id ?? null,
      fromCache: false,
      query: params.query,
      platform: params.platform,
      candidates: [],
      rawResults: [],
      fallbackUsed: eligible.length > 1,
      error: lastError || 'All configured search providers failed.',
    };
  }

  /**
   * Uses Tavily Basic (secondary verification provider) to verify business website & location when configured.
   */
  async verifyBusinessWithTavily(businessName: string, city: string, country: string): Promise<{
    verified: boolean;
    websiteUrl: string | null;
    snippet: string | null;
    error?: string;
  }> {
    const providers = await this.listProviders();
    const tavily = providers.find((p) => p.id === 'tavily_basic');
    if (!tavily || !tavily.enabled || !tavily.configured || tavily.remainingDaily <= 0 || tavily.remainingMonthly <= 0) {
      return { verified: false, websiteUrl: null, snippet: null, error: 'Tavily Basic not configured or budget exhausted.' };
    }
    const res = await this.executeSingleProvider('tavily_basic', {
      query: `"${businessName}" ${city} ${country} official website`,
      platform: 'web',
      maxResults: 3,
    });
    if (res.error || res.rawResults.length === 0) {
      return { verified: false, websiteUrl: null, snippet: null, error: res.error };
    }
    const nonSocial = res.rawResults.find(
      (r) => !/(instagram\.com|tiktok\.com|facebook\.com|yelp\.com|tripadvisor\.com)/i.test(r.url)
    );
    return {
      verified: true,
      websiteUrl: nonSocial?.url ?? null,
      snippet: (nonSocial ?? res.rawResults[0])?.snippet ?? null,
    };
  }

  private async executeSingleProvider(
    id: SearchProviderId,
    params: {
      query: string;
      platform: 'instagram' | 'tiktok' | 'web';
      maxResults: number;
      bypassCache?: boolean;
    }
  ): Promise<SearchQueryResponse> {
    await this.initialize();
    const providers = await this.listProviders();
    const prov = providers.find((p) => p.id === id);
    if (!prov || !prov.configured) {
      return {
        providerId: id,
        fromCache: false,
        query: params.query,
        platform: params.platform,
        candidates: [],
        rawResults: [],
        fallbackUsed: false,
        error: `${id === 'exa_lite' ? 'Exa Lite' : 'Tavily Basic'} API key is not configured.`,
      };
    }

    if (prov.remainingDaily <= 0 || prov.remainingMonthly <= 0) {
      return {
        providerId: id,
        fromCache: false,
        query: params.query,
        platform: params.platform,
        candidates: [],
        rawResults: [],
        fallbackUsed: false,
        error: `${prov.displayName} free-tier budget limit reached (${prov.requestsToday}/${prov.dailyBudget} today, ${prov.requestsMonth}/${prov.monthlyBudget} this month). Paid usage is disabled.`,
      };
    }

    const domains =
      params.platform === 'instagram'
        ? ['instagram.com']
        : params.platform === 'tiktok'
          ? ['tiktok.com']
          : [];

    const cacheKey = crypto
      .createHash('sha256')
      .update(`${id}:${params.platform}:${params.query.trim().toLowerCase()}:${domains.join(',')}`)
      .digest('hex');

    if (!params.bypassCache) {
      const cached = await this.dbCtx.pool.query<{ response_json: string; expires_at: string }>(
        `SELECT response_json, expires_at FROM search_provider_cache WHERE cache_key=$1 LIMIT 1`,
        [cacheKey]
      );
      if (cached.rows[0] && Date.parse(cached.rows[0].expires_at) > Date.now()) {
        await this.dbCtx.pool.query(
          `UPDATE search_provider_cache SET hit_count = hit_count + 1 WHERE cache_key=$1`,
          [cacheKey]
        );
        const parsed = JSON.parse(cached.rows[0].response_json) as SearchQueryResponse;
        return { ...parsed, fromCache: true };
      }
    }

    const apiKey = await this.secretStore.getSecret(`search_provider:${id}`);
    if (!apiKey) {
      return {
        providerId: id,
        fromCache: false,
        query: params.query,
        platform: params.platform,
        candidates: [],
        rawResults: [],
        fallbackUsed: false,
        error: 'Stored API key could not be retrieved from secure storage.',
      };
    }

    const now = new Date().toISOString();
    try {
      let rawResults: Array<{ title: string; url: string; snippet: string; publishedDate?: string | null }> = [];

      if (id === 'exa_lite') {
        const body: Record<string, unknown> = {
          query: params.query,
          type: 'lite',
          numResults: Math.min(20, Math.max(1, params.maxResults)),
          contents: { highlights: true },
        };
        if (domains.length > 0) body.includeDomains = domains;

        const resp = await fetch('https://api.exa.ai/search', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(15_000),
        });
        if (!resp.ok) {
          const errText = (await resp.text()).slice(0, 200);
          const statusFlag = resp.status === 429 ? 'rate_limited' : 'error';
          await this.dbCtx.pool.query(
            `UPDATE search_providers SET status=$2, last_error=$3, updated_at=$4 WHERE id=$1`,
            [id, statusFlag, `HTTP ${resp.status}: ${errText}`, now]
          );
          return {
            providerId: id,
            fromCache: false,
            query: params.query,
            platform: params.platform,
            candidates: [],
            rawResults: [],
            fallbackUsed: false,
            error: `Exa Lite HTTP ${resp.status}: ${errText}`,
          };
        }
        const json = (await resp.json()) as {
          results?: Array<{ title?: string; url?: string; highlights?: string[]; text?: string; publishedDate?: string }>;
        };
        rawResults = (json.results ?? []).map((r) => ({
          title: String(r.title ?? ''),
          url: String(r.url ?? ''),
          snippet: (Array.isArray(r.highlights) ? r.highlights.join(' ') : String(r.text ?? '')).slice(0, 400),
          publishedDate: r.publishedDate ?? null,
        }));
      } else {
        const body: Record<string, unknown> = {
          query: params.query,
          search_depth: 'basic',
          max_results: Math.min(20, Math.max(1, params.maxResults)),
        };
        if (domains.length > 0) {
          body.include_domains = domains;
          body.include_domains_mode = 'restrict';
        }

        const resp = await fetch('https://api.tavily.com/search', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(15_000),
        });
        if (!resp.ok) {
          const errText = (await resp.text()).slice(0, 200);
          const statusFlag = resp.status === 429 ? 'rate_limited' : 'error';
          await this.dbCtx.pool.query(
            `UPDATE search_providers SET status=$2, last_error=$3, updated_at=$4 WHERE id=$1`,
            [id, statusFlag, `HTTP ${resp.status}: ${errText}`, now]
          );
          return {
            providerId: id,
            fromCache: false,
            query: params.query,
            platform: params.platform,
            candidates: [],
            rawResults: [],
            fallbackUsed: false,
            error: `Tavily Basic HTTP ${resp.status}: ${errText}`,
          };
        }
        const json = (await resp.json()) as {
          results?: Array<{ title?: string; url?: string; content?: string; published_date?: string }>;
        };
        rawResults = (json.results ?? []).map((r) => ({
          title: String(r.title ?? ''),
          url: String(r.url ?? ''),
          snippet: String(r.content ?? '').slice(0, 400),
          publishedDate: r.published_date ?? null,
        }));
      }

      // Extract deduplicated social profiles (search-index evidence only — never marked verified activity!)
      const seenHandles = new Set<string>();
      const candidates: SearchProfileCandidate[] = [];
      if (params.platform === 'instagram' || params.platform === 'tiktok') {
        for (const r of rawResults) {
          const parsed = extractSocialProfileFromSearchUrl(r.url, params.platform);
          if (!parsed || seenHandles.has(parsed.handle)) continue;
          seenHandles.add(parsed.handle);
          candidates.push({
            providerId: id,
            platform: params.platform,
            handle: parsed.handle,
            profileUrl: parsed.profileUrl,
            title: r.title,
            snippet: r.snippet,
            publishedDate: r.publishedDate ?? null,
            evidenceType: 'search_index_evidence',
          });
        }
      }

      await this.dbCtx.pool.query(
        `UPDATE search_providers
         SET status='connected', requests_today=requests_today+1, requests_month=requests_month+1,
             successful_results=successful_results+$2, last_successful_at=$3, last_error=NULL, updated_at=$3
         WHERE id=$1`,
        [id, candidates.length || rawResults.length, now]
      );

      const responseObj: SearchQueryResponse = {
        providerId: id,
        fromCache: false,
        query: params.query,
        platform: params.platform,
        candidates,
        rawResults: rawResults.map(({ title, url, snippet }) => ({ title, url, snippet })),
        fallbackUsed: false,
      };

      // Cache for 24 hours
      const expiresAt = new Date(Date.now() + 24 * 3600_000).toISOString();
      await this.dbCtx.pool.query(
        `INSERT INTO search_provider_cache (cache_key, provider_id, platform, query_text, response_json, hit_count, expires_at, created_at)
         VALUES ($1,$2,$3,$4,$5,0,$6,$7)
         ON CONFLICT (cache_key) DO UPDATE SET response_json=EXCLUDED.response_json, expires_at=EXCLUDED.expires_at`,
        [cacheKey, id, params.platform, params.query, JSON.stringify(responseObj), expiresAt, now]
      );

      this.logger.info('search-provider', `${prov.displayName} query succeeded (${candidates.length} profiles)`, {
        providerId: id,
        platform: params.platform,
      });

      return responseObj;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.dbCtx.pool.query(
        `UPDATE search_providers SET status='error', last_error=$2, updated_at=$3 WHERE id=$1`,
        [id, msg.slice(0, 200), now]
      );
      return {
        providerId: id,
        fromCache: false,
        query: params.query,
        platform: params.platform,
        candidates: [],
        rawResults: [],
        fallbackUsed: false,
        error: msg,
      };
    }
  }
}
