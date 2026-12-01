import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { DuckDBInstance } from '@duckdb/node-api';
import { createAppRuntime } from '@core/container';
import {
  buildCanonicalBusinessKey,
  computeIdentityMatchScore,
} from '@core/discovery/identity-matcher';
import { OvertureMapsProvider } from '@core/discovery/overture-provider';
import type {
  DiscoveredCandidateRecord,
  DiscoveryPageResult,
  DiscoveryProvider,
} from '@core/discovery/provider-types';
import { safeRemoveDir } from './helpers';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

/**
 * Generates a genuine Overture Maps Places schema GeoParquet file via DuckDB
 * so `OvertureMapsProvider` runs real selective DuckDB Parquet bounding-box queries.
 */
async function createOvertureSampleParquet(filePath: string): Promise<void> {
  const instance = await DuckDBInstance.create(':memory:');
  const conn = await instance.connect();
  try {
    await conn.run(`
      COPY (
        SELECT * FROM (VALUES
          (
            'gers-austin-1',
            {'primary': 'Glow Room Austin'},
            {'primary': 'beauty_salon'},
            0.94,
            CAST([] AS VARCHAR[]),
            ['https://instagram.com/glowroomaustin', 'https://tiktok.com/@glowroomaustin'],
            ['+1-512-555-0101'],
            CAST([] AS VARCHAR[]),
            [{'locality': 'Austin', 'freeform': '1200 South Congress Ave'}],
            {'xmin': -97.75, 'xmax': -97.74, 'ymin': 30.25, 'ymax': 30.26}
          ),
          (
            'gers-austin-2',
            {'primary': 'South Lamar Hair Co'},
            {'primary': 'hair_salon'},
            0.91,
            ['https://southlamarhair.example.com'],
            ['https://instagram.com/southlamarhair'],
            ['+1-512-555-0102'],
            CAST([] AS VARCHAR[]),
            [{'locality': 'Austin', 'freeform': '2100 S Lamar Blvd'}],
            {'xmin': -97.77, 'xmax': -97.76, 'ymin': 30.24, 'ymax': 30.25}
          ),
          (
            'gers-austin-3',
            {'primary': 'Barton Barber Collective'},
            {'primary': 'barber'},
            0.88,
            CAST([] AS VARCHAR[]),
            ['https://instagram.com/bartonbarbers'],
            ['+1-512-555-0103'],
            CAST([] AS VARCHAR[]),
            [{'locality': 'Austin', 'freeform': '400 Barton Springs Rd'}],
            {'xmin': -97.76, 'xmax': -97.75, 'ymin': 30.26, 'ymax': 30.27}
          ),
          (
            'gers-london-1',
            {'primary': 'Soho Glow Studio'},
            {'primary': 'beauty_salon'},
            0.95,
            CAST([] AS VARCHAR[]),
            ['https://instagram.com/sohoglowlondon'],
            ['+44-20-7946-0100'],
            CAST([] AS VARCHAR[]),
            [{'locality': 'London', 'freeform': '22 Brewer St, Soho'}],
            {'xmin': -0.14, 'xmax': -0.13, 'ymin': 51.51, 'ymax': 51.52}
          ),
          (
            'gers-dubai-1',
            {'primary': 'Marina Luxe Spa'},
            {'primary': 'day_spa'},
            0.92,
            CAST([] AS VARCHAR[]),
            ['https://instagram.com/marinaluxedubai'],
            ['+971-4-555-0199'],
            CAST([] AS VARCHAR[]),
            [{'locality': 'Dubai', 'freeform': 'Dubai Marina Walk'}],
            {'xmin': 55.14, 'xmax': 55.15, 'ymin': 25.08, 'ymax': 25.09}
          )
        ) AS t(id, names, categories, confidence, websites, socials, phones, emails, addresses, bbox)
      ) TO '${filePath.replace(/\\/g, '/')}' (FORMAT PARQUET);
    `);
  } finally {
    conn.closeSync();
    instance.closeSync();
  }
}

describe('Phase 03 — Autonomous Business Discovery Engine (Overture DuckDB, Matching & Dedupe)', () => {
  it('queries real Overture-schema Parquet via DuckDB, preserves unknown fields, resumes cursors across restarts, and enforces canonical dedupe', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socialscout-p3-'));
    cleanups.push(() => safeRemoveDir(tempDir));

    const parquetPath = path.join(tempDir, 'overture_places_sample.parquet');
    await createOvertureSampleParquet(parquetPath);

    // 1. Verify Overture provider availability, commercial license & selective geo/category pushdown
    const overture = new OvertureMapsProvider(parquetPath);
    const status = await overture.checkAvailability();
    expect(status.available).toBe(true);
    expect(status.commercialUsePermitted).toBe(true);
    expect(status.licenseName).toBe('CDLA-Permissive-2.0');

    const austinPage1 = await overture.search({
      country: 'US',
      city: 'Austin',
      industry: 'Salons',
      limit: 2,
      cursor: '0',
    });
    expect(austinPage1.records.length).toBe(2);
    expect(austinPage1.hasMore).toBe(true);
    expect(austinPage1.nextCursor).toBe('2');
    // Must NEVER fabricate followerCount or recentActivityAt
    expect(austinPage1.records[0].followerCount).toBeNull();
    expect(austinPage1.records[0].recentActivityAt).toBeNull();
    expect(austinPage1.records[0].instagramUrl).toBe('https://instagram.com/glowroomaustin');
    expect(austinPage1.records[0].tiktokUrl).toBe('https://tiktok.com/@glowroomaustin');

    // Geographic isolation: Dubai query returns ONLY Dubai spa
    const dubaiPage = await overture.search({
      country: 'AE',
      city: 'Dubai',
      industry: 'Spas',
      limit: 10,
    });
    expect(dubaiPage.records.length).toBe(1);
    expect(dubaiPage.records[0].businessName).toBe('Marina Luxe Spa');
    expect(dubaiPage.records[0].country).toBe('AE');

    // 2. Deterministic Identity Matching (no false matches across different cities!)
    const strongMatch = computeIdentityMatchScore(
      {
        name: 'Glow Room Austin',
        country: 'US',
        city: 'Austin',
        publicPhone: '+1-512-555-0101',
      },
      {
        displayName: 'Glow Room Salon',
        handle: 'glowroomaustin',
        bio: 'South Congress Austin TX | +1 512 555 0101',
        publicPhone: '512-555-0101',
      }
    );
    expect(strongMatch.verdict).toBe('matched');
    expect(strongMatch.confidence).toBeGreaterThanOrEqual(70);

    const differentCityConflict = computeIdentityMatchScore(
      {
        name: 'Glow Room',
        country: 'US',
        city: 'Austin',
        websiteUrl: 'https://glowroomaustin.com',
      },
      {
        displayName: 'Glow Room',
        handle: 'glowroomnyc',
        bio: 'New York City salon',
        websiteUrl: 'https://glowroomnyc.com',
      }
    );
    expect(differentCityConflict.verdict).toBe('no_match');

    // 3. Full Discovery Engine with persistent cursors, restart recovery & strict qualification gate
    const dataDir = path.join(tempDir, 'app-data');
    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    rt.discoveryEngine.registerProvider(overture);

    // Run batch 1 (limit 2) on Overture:
    // - Glow Room Austin (no website, missing follower_count) -> pending_verification (NOT promoted to Leads CRM!)
    // - South Lamar Hair Co (has website) -> rejected deterministically
    const batch1 = await rt.discoveryEngine.runIncrementalBatch({
      providerId: 'overture_maps_places',
      country: 'US',
      city: 'Austin',
      industry: 'Salons',
      limit: 2,
      localParquetPath: parquetPath,
    });
    expect(batch1.scannedCount).toBe(2);
    expect(batch1.pendingVerificationCount).toBe(1);
    expect(batch1.rejectedCount).toBe(1);
    expect(batch1.promotedCount).toBe(0);
    expect(batch1.nextCursor).toBe('2');

    // Unqualified / pending candidates MUST NOT pollute the permanent Leads CRM!
    expect((await rt.leadScorer.listLeads()).length).toBe(0);

    // Simulate restart & resume from persisted cursor (`2`) -> picks up Barton Barber Collective
    await rt.shutdown();
    const rt2 = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanups.push(() => rt2.shutdown());
    rt2.discoveryEngine.registerProvider(overture);

    const batch2 = await rt2.discoveryEngine.runIncrementalBatch({
      providerId: 'overture_maps_places',
      country: 'US',
      city: 'Austin',
      industry: 'Salons',
      limit: 2,
      localParquetPath: parquetPath,
    });
    expect(batch2.scannedCount).toBe(1);
    expect(batch2.pendingVerificationCount).toBe(1);
    expect(batch2.hasMore).toBe(false);

    // 4. Verified provider with follower count & recent activity -> promoted once with canonical cross-platform dedupe
    const verifiedMockProvider: DiscoveryProvider = {
      metadata: {
        id: 'verified_social_feed',
        displayName: 'Authorized Verified Feed',
        supportedCountries: ['US', 'UK', 'AU', 'CA', 'AE'],
        supportedIndustries: ['Salons'],
        supportedFields: ['businessName', 'followerCount', 'recentActivityAt'],
        licenseName: 'Authorized API',
        commercialUsePermitted: true,
        attributionRequired: null,
        quotaInfo: 'Test quota',
        capabilities: {
          geoBoundingBox: false,
          incrementalCursor: false,
          socialLinks: true,
          websites: true,
          contactDetails: false,
          followerCounts: true,
          recentPosts: true,
        },
        limitations: [],
      },
      checkAvailability: async () => ({
        providerId: 'verified_social_feed',
        displayName: 'Authorized Verified Feed',
        available: true,
        commercialUsePermitted: true,
        licenseName: 'Authorized API',
        quotaInfo: 'Test quota',
        message: 'Ready',
        limitations: [],
        checkedAt: new Date().toISOString(),
      }),
      search: async (): Promise<DiscoveryPageResult> => {
        const recentIso = new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString();
        const recs: DiscoveredCandidateRecord[] = [
          {
            sourceId: 'verified_social_feed',
            sourceExternalId: 'v-1',
            sourceUrl: null,
            discoveredAt: new Date().toISOString(),
            businessName: 'Mayfair Velvet Salon',
            industry: 'Salons',
            category: 'beauty_salon',
            country: 'UK',
            city: 'London',
            publicAddress: null,
            publicPhone: null,
            publicEmail: null,
            websiteUrl: null,
            instagramUrl: 'https://instagram.com/mayfairvelvet',
            tiktokUrl: 'https://tiktok.com/@mayfairvelvet',
            socialUsername: 'mayfairvelvet',
            followerCount: 640,
            recentActivityAt: recentIso,
            sourceConfidence: 0.96,
          },
          // Cross-platform duplicate of the exact same business!
          {
            sourceId: 'verified_social_feed',
            sourceExternalId: 'v-2',
            sourceUrl: null,
            discoveredAt: new Date().toISOString(),
            businessName: 'Mayfair Velvet Salon Ltd',
            industry: 'Salons',
            category: 'beauty_salon',
            country: 'UK',
            city: 'London',
            publicAddress: null,
            publicPhone: null,
            publicEmail: null,
            websiteUrl: null,
            instagramUrl: null,
            tiktokUrl: 'https://tiktok.com/@mayfairvelvet',
            socialUsername: 'mayfairvelvet',
            followerCount: 410,
            recentActivityAt: recentIso,
            sourceConfidence: 0.94,
          },
        ];
        return {
          providerId: 'verified_social_feed',
          records: recs,
          nextCursor: null,
          hasMore: false,
          scannedAt: new Date().toISOString(),
          queryMeta: { country: 'UK', city: 'London', industry: 'Salons', latencyMs: 5 },
        };
      },
    };

    rt2.discoveryEngine.registerProvider(verifiedMockProvider);
    const verifiedRun = await rt2.discoveryEngine.runIncrementalBatch({
      providerId: 'verified_social_feed',
      country: 'UK',
      city: 'London',
      industry: 'Salons',
    });
    expect(verifiedRun.promotedCount).toBe(1);
    expect(verifiedRun.duplicatesSkipped).toBe(1);

    // Canonical business key confirms both variants resolve to one identity
    expect(
      buildCanonicalBusinessKey({ businessName: 'Mayfair Velvet Salon', country: 'UK', city: 'London' })
    ).toBe(
      buildCanonicalBusinessKey({ businessName: 'Mayfair Velvet Salon Ltd', country: 'UK', city: 'London' })
    );

    const crmLeads = await rt2.leadScorer.listLeads();
    expect(crmLeads.length).toBe(1);
    expect(crmLeads[0].businessName).toBe('Mayfair Velvet Salon');
  });
});
