import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { createAppRuntime, type AppRuntime } from '@core/container';
import { buildPlatformSearchQuery } from '@core/discovery/search-provider-router';

describe('Exa Lite & Tavily Basic Discovery Router + Rich Campaigns (PostgreSQL)', () => {
  const schema = `test_search_camp_${Date.now()}`;
  const tmpDir = path.join(os.tmpdir(), `socialscout-${schema}`);
  let rt: AppRuntime;

  beforeAll(async () => {
    fs.mkdirSync(tmpDir, { recursive: true });
    rt = await createAppRuntime({
      dataDir: tmpDir,
      dbSchema: schema,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      seedDefaultCampaign: false,
      migrateLegacySqlite: false,
    });
  });

  afterAll(async () => {
    await rt.dbCtx.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
    await rt.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('registers ONLY Exa Lite and Tavily Basic (no Brave or IGramAPI)', async () => {
    const providers = await rt.searchProviders.listProviders();
    expect(providers.map((p) => p.id)).toEqual(['exa_lite', 'tavily_basic']);
    expect(providers.every((p) => p.allowPaidUsage === false)).toBe(true);
    expect(providers.every((p) => p.configured === false)).toBe(true);
  });

  it('stores API keys securely in SecretStore (never plaintext in PostgreSQL) and masks hints', async () => {
    const updated = await rt.searchProviders.configureProvider({
      id: 'exa_lite',
      apiKey: 'exa-secret-key-9876543210',
      dailyBudget: 50,
      monthlyBudget: 2500,
    });
    expect(updated.configured).toBe(true);
    expect(updated.apiKeyHint).toBeTruthy();
    expect(updated.apiKeyHint).not.toContain('9876543210');

    const dbRow = await rt.dbCtx.pool.query<{ api_key_hint: string }>(
      `SELECT api_key_hint FROM search_providers WHERE id = 'exa_lite'`
    );
    expect(dbRow.rows[0]?.api_key_hint).toBe(updated.apiKeyHint);
    expect(JSON.stringify(dbRow.rows)).not.toContain('9876543210');
  });

  it('executes Exa Lite Instagram profile search, filters non-profile URLs, and caches results in PostgreSQL', async () => {
    let callCount = 0;
    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      callCount += 1;
      expect(url).toBe('https://api.exa.ai/search');
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers['x-api-key']).toBe('exa-secret-key-9876543210');
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      expect(body.type).toBe('lite');
      expect(body.includeDomains).toEqual(['instagram.com']);

      return new Response(
        JSON.stringify({
          results: [
            {
              url: 'https://www.instagram.com/luxe_hair_dubai/',
              title: 'Luxe Hair Salon Dubai (@luxe_hair_dubai)',
              text: 'Luxury hair salon in Dubai Marina. Book via DM.',
            },
            {
              url: 'https://www.instagram.com/p/C9xyz123/',
              title: 'A single post URL that must be filtered out',
              text: 'Post',
            },
            {
              url: 'https://www.instagram.com/reel/C9abc456/',
              title: 'A reel URL that must be filtered out',
              text: 'Reel',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', mockFetch);

    try {
      const query = buildPlatformSearchQuery({
        platform: 'instagram',
        industry: 'hair salon',
        city: 'Dubai',
        country: 'AE',
      });
      const first = await rt.searchProviders.searchSocialProfiles({
        platform: 'instagram',
        query,
        maxResults: 5,
      });
      expect(first.providerId).toBe('exa_lite');
      expect(first.fromCache).toBe(false);
      expect(first.candidates).toHaveLength(1);
      expect(first.candidates[0]?.handle).toBe('luxe_hair_dubai');
      expect(first.candidates[0]?.evidenceType).toBe('search_index_evidence');
      expect(callCount).toBe(1);

      // Second identical query must be served from PostgreSQL cache (0 extra HTTP calls)
      const second = await rt.searchProviders.searchSocialProfiles({
        platform: 'instagram',
        query,
        maxResults: 5,
      });
      expect(second.fromCache).toBe(true);
      expect(second.candidates).toHaveLength(1);
      expect(callCount).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('automatically falls back from Exa Lite to Tavily Basic when Exa Lite hits daily budget', async () => {
    await rt.searchProviders.configureProvider({ id: 'exa_lite', dailyBudget: 1 });
    await rt.searchProviders.configureProvider({
      id: 'tavily_basic',
      apiKey: 'tvly-secret-token-55551234',
      dailyBudget: 30,
      monthlyBudget: 1000,
    });

    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://api.tavily.com/search');
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer tvly-secret-token-55551234');
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      expect(body.search_depth).toBe('basic');
      expect(body.include_domains).toEqual(['tiktok.com']);

      return new Response(
        JSON.stringify({
          results: [
            {
              url: 'https://www.tiktok.com/@shoreditchcuts',
              title: 'Shoreditch Cuts Barbershop (@shoreditchcuts) | TikTok',
              content: 'Independent barbershop in London.',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', mockFetch);

    try {
      const query = buildPlatformSearchQuery({
        platform: 'tiktok',
        industry: 'barbershop',
        city: 'London',
        country: 'GB',
      });
      const res = await rt.searchProviders.searchSocialProfiles({
        platform: 'tiktok',
        query,
        maxResults: 5,
      });
      expect(res.providerId).toBe('tavily_basic');
      expect(res.fallbackUsed).toBe(true);
      expect(res.candidates).toHaveLength(1);
      expect(res.candidates[0]?.handle).toBe('shoreditchcuts');
      expect(res.candidates[0]?.providerId).toBe('tavily_basic');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('creates, updates, and reports independent IG/TikTok analytics for rich campaigns in PostgreSQL', async () => {
    const created = await rt.analytics.createCampaign({
      name: 'Dubai Salons Dual-Platform',
      objective: 'Acquire salons needing modern booking websites',
      description: 'Focus on Marina & Downtown',
      instagramEnabled: true,
      tiktokEnabled: true,
      instagramDailyTarget: 30,
      tiktokDailyTarget: 30,
      targetCountries: ['AE', 'GB'],
      targetCities: ['Dubai', 'London'],
      targetIndustries: ['hair salon', 'beauty studio'],
      dailyLeadTarget: 60,
      timezone: 'Asia/Dubai',
      config: {
        recentActivityDays: 30,
        requireWebsiteOpportunity: true,
        minQualificationScore: 60,
        preferredDiscoveryProviders: ['exa_lite', 'tavily_basic'],
        aiDailyTokenBudget: 120000,
        maxEngagementOpportunitiesPerBusiness: 2,
      },
    });

    expect(created.instagramEnabled).toBe(true);
    expect(created.tiktokEnabled).toBe(true);
    expect(created.instagramDailyTarget).toBe(30);
    expect(created.tiktokDailyTarget).toBe(30);
    expect(created.config?.minQualificationScore).toBe(60);

    const updated = await rt.analytics.updateCampaign(created.id, {
      tiktokEnabled: false,
      instagramDailyTarget: 40,
      tiktokDailyTarget: 0,
      config: {
        minQualificationScore: 65,
        preferredDiscoveryProviders: ['exa_lite', 'tavily_basic'],
      },
    });
    expect(updated.tiktokEnabled).toBe(false);
    expect(updated.instagramDailyTarget).toBe(40);
    expect(updated.config?.minQualificationScore).toBe(65);

    const report = await rt.analytics.getCampaignAnalytics(created.id);
    expect(report.campaignId).toBe(created.id);
    expect(report.instagram.dailyTarget).toBe(40);
    expect(report.tiktok.dailyTarget).toBe(0);
    expect(report.providerUsage.map((p) => p.id)).toEqual(['exa_lite', 'tavily_basic']);
  });
});
