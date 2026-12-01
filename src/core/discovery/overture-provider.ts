import fs from 'node:fs';
import { DuckDBInstance } from '@duckdb/node-api';
import type {
  DiscoveredCandidateRecord,
  DiscoveryPageResult,
  DiscoveryProvider,
  DiscoveryProviderMetadata,
  DiscoveryProviderStatus,
  DiscoveryQuery,
} from './provider-types';
import { extractSocialProfileUrl } from './identity-matcher';

export const OVERTURE_DEFAULT_RELEASE = '2026-11-18.0';
export const OVERTURE_S3_PLACES_GLOB = `s3://overturemaps-us-west-2/release/${OVERTURE_DEFAULT_RELEASE}/theme=places/type=place/*`;

/** Bounding boxes [xmin, ymin, xmax, ymax] for selective Parquet row-group pushdown. */
export const CITY_BOUNDING_BOXES: Record<
  string,
  { country: string; city: string; xmin: number; ymin: number; xmax: number; ymax: number }
> = {
  'US:Austin': { country: 'US', city: 'Austin', xmin: -97.94, ymin: 30.1, xmax: -97.56, ymax: 30.52 },
  'US:Miami': { country: 'US', city: 'Miami', xmin: -80.32, ymin: 25.68, xmax: -80.12, ymax: 25.88 },
  'US:New York': { country: 'US', city: 'New York', xmin: -74.05, ymin: 40.63, xmax: -73.85, ymax: 40.86 },
  'US:Los Angeles': { country: 'US', city: 'Los Angeles', xmin: -118.52, ymin: 33.9, xmax: -118.15, ymax: 34.18 },
  'UK:London': { country: 'UK', city: 'London', xmin: -0.35, ymin: 51.38, xmax: 0.14, ymax: 51.63 },
  'UK:Manchester': { country: 'UK', city: 'Manchester', xmin: -2.35, ymin: 53.38, xmax: -2.14, ymax: 53.55 },
  'AU:Sydney': { country: 'AU', city: 'Sydney', xmin: 150.95, ymin: -34.02, xmax: 151.32, ymax: -33.72 },
  'AU:Melbourne': { country: 'AU', city: 'Melbourne', xmin: 144.82, ymin: -37.95, xmax: 145.15, ymax: -37.7 },
  'CA:Toronto': { country: 'CA', city: 'Toronto', xmin: -79.64, ymin: 43.58, xmax: -79.12, ymax: 43.86 },
  'CA:Vancouver': { country: 'CA', city: 'Vancouver', xmin: -123.27, ymin: 49.19, xmax: -123.02, ymax: 49.31 },
  'AE:Dubai': { country: 'AE', city: 'Dubai', xmin: 55.1, ymin: 25.02, xmax: 55.42, ymax: 25.3 },
};

export const INDUSTRY_TO_OVERTURE_CATEGORIES: Record<string, string[]> = {
  salons: ['beauty_salon', 'hair_salon', 'barber', 'hair_stylist', 'eyebrow_service', 'eyelash_service'],
  'hair salons': ['hair_salon', 'hair_stylist'],
  'beauty salons': ['beauty_salon', 'eyebrow_service', 'eyelash_service'],
  barbershops: ['barber'],
  spas: ['day_spa', 'spa', 'health_spa', 'massage', 'skin_care', 'medical_spa', 'wellness_center'],
  'nail salons': ['nail_salon'],
  restaurants: ['restaurant', 'bistro', 'diner', 'italian_restaurant', 'american_restaurant', 'pizza_restaurant', 'indian_restaurant'],
  cafés: ['cafe', 'coffee_shop', 'tea_room'],
  bakeries: ['bakery', 'pastry_shop'],
  'cleaning companies': ['home_cleaning', 'janitorial_services', 'carpet_cleaning', 'house_cleaning', 'commercial_cleaning'],
  'cleaning businesses': ['home_cleaning', 'janitorial_services', 'carpet_cleaning', 'house_cleaning', 'commercial_cleaning'],
  'auto detailing businesses': ['auto_detailing', 'car_wash'],
  'landscaping companies': ['landscaping', 'lawn_service'],
  'auto detailing': ['auto_detailing', 'car_wash'],
  'auto repair': ['auto_repair', 'mechanic'],
  'fitness studios': ['gym', 'pilates_studio', 'yoga_studio', 'fitness_trainer'],
  photography: ['photographer', 'photography_studio'],
  plumbing: ['plumber', 'plumbing_service'],
  roofing: ['roofing_contractor'],
  'pet grooming': ['pet_groomer', 'pet_spa'],
};

function resolveBoundingBox(country: string, city?: string) {
  const c = country.trim().toUpperCase();
  if (city?.trim()) {
    const exact = Object.values(CITY_BOUNDING_BOXES).find(
      (b) => b.country === c && b.city.toLowerCase() === city.trim().toLowerCase()
    );
    if (exact) return exact;
  }
  return Object.values(CITY_BOUNDING_BOXES).find((b) => b.country === c) ?? CITY_BOUNDING_BOXES['US:Austin'];
}

function sqlStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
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

/**
 * Commercially permitted Overture Maps Places discovery provider (CDLA-Permissive-2.0)
 * using selective DuckDB Parquet bounding-box queries (never downloads global datasets).
 */
export class OvertureMapsProvider implements DiscoveryProvider {
  readonly metadata: DiscoveryProviderMetadata = {
    id: 'overture_maps_places',
    displayName: 'Overture Maps Places (DuckDB)',
    supportedCountries: ['US', 'UK', 'AU', 'CA', 'AE'],
    supportedIndustries: Object.keys(INDUSTRY_TO_OVERTURE_CATEGORIES),
    supportedFields: [
      'businessName',
      'category',
      'country',
      'city',
      'publicAddress',
      'publicPhone',
      'publicEmail',
      'websiteUrl',
      'instagramUrl',
      'tiktokUrl',
      'sourceConfidence',
    ],
    licenseName: 'CDLA-Permissive-2.0',
    commercialUsePermitted: true,
    attributionRequired: 'Overture Maps Foundation (overturemaps.org)',
    quotaInfo: 'No API key required; free public GeoParquet with selective bounding-box reads',
    capabilities: {
      geoBoundingBox: true,
      incrementalCursor: true,
      socialLinks: true,
      websites: true,
      contactDetails: true,
      followerCounts: false,
      recentPosts: false,
    },
    limitations: [
      'Follower counts and recent social posts are not included in Overture Maps and remain unknown until verified by an authorized platform source.',
      'TikTok profile discovery is limited to businesses that publish a TikTok URL in Overture socials; TikTok provides no commercial discovery API.',
    ],
  };

  constructor(private readonly defaultParquetSource = OVERTURE_S3_PLACES_GLOB) {}

  async checkAvailability(): Promise<DiscoveryProviderStatus> {
    try {
      const instance = await DuckDBInstance.create(':memory:');
      const conn = await instance.connect();
      try {
        await conn.run('SELECT 1 AS ok');
      } finally {
        conn.closeSync();
        instance.closeSync();
      }
      return {
        providerId: this.metadata.id,
        displayName: this.metadata.displayName,
        available: true,
        commercialUsePermitted: true,
        licenseName: this.metadata.licenseName,
        quotaInfo: this.metadata.quotaInfo,
        message: 'DuckDB engine ready for selective Overture Maps Places queries.',
        limitations: this.metadata.limitations,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        providerId: this.metadata.id,
        displayName: this.metadata.displayName,
        available: false,
        commercialUsePermitted: true,
        licenseName: this.metadata.licenseName,
        quotaInfo: this.metadata.quotaInfo,
        message: `DuckDB unavailable: ${err instanceof Error ? err.message : String(err)}`,
        limitations: this.metadata.limitations,
        checkedAt: new Date().toISOString(),
      };
    }
  }

  async search(query: DiscoveryQuery, signal?: AbortSignal): Promise<DiscoveryPageResult> {
    if (signal?.aborted) {
      throw new Error('Discovery query cancelled');
    }

    const start = Date.now();
    const bbox = resolveBoundingBox(query.country, query.city);
    const offset = Math.max(0, Number.parseInt(query.cursor ?? '0', 10) || 0);
    const limit = Math.min(100, Math.max(1, query.limit));
    const normalizedInd = query.industry.trim().toLowerCase();
    const categoryTerms = INDUSTRY_TO_OVERTURE_CATEGORIES[normalizedInd] ?? [
      normalizedInd.replace(/\s+/g, '_'),
    ];
    const catListSql = categoryTerms.map(sqlStringLiteral).join(', ');

    const sourcePath = query.localParquetPath ?? this.defaultParquetSource;
    const isRemoteS3 = sourcePath.startsWith('s3://') || sourcePath.startsWith('https://');
    if (!isRemoteS3 && !fs.existsSync(sourcePath)) {
      throw new Error(`Local Overture Parquet file not found: ${sourcePath}`);
    }

    const instance = await DuckDBInstance.create(':memory:');
    const conn = await instance.connect();

    try {
      if (isRemoteS3) {
        await conn.run('INSTALL httpfs; LOAD httpfs;');
        await conn.run("SET s3_region='us-west-2';");
      }

      if (signal?.aborted) {
        throw new Error('Discovery query cancelled');
      }

      // Detect Overture schema version: 2026-11-18.0+ uses `taxonomy.primary`, older/local files may use `categories.primary`
      const descReader = await conn.runAndReadAll(
        `DESCRIBE SELECT * FROM read_parquet(${sqlStringLiteral(sourcePath)})`
      );
      const colNames = new Set(
        descReader.getRowObjects().map((r) => String(r.column_name ?? '').toLowerCase())
      );
      const categoryExpr = colNames.has('taxonomy')
        ? 'taxonomy.primary'
        : colNames.has('categories')
          ? 'categories.primary'
          : 'basic_category';

      // Selective Parquet bounding-box & category pushdown query
      const sql = `
        SELECT
          id,
          names.primary AS business_name,
          ${categoryExpr} AS primary_category,
          confidence,
          websites,
          socials,
          phones,
          emails,
          addresses
        FROM read_parquet(${sqlStringLiteral(sourcePath)})
        WHERE bbox.xmin BETWEEN ${bbox.xmin} AND ${bbox.xmax}
          AND bbox.ymin BETWEEN ${bbox.ymin} AND ${bbox.ymax}
          AND lower(coalesce(${categoryExpr}, '')) IN (${catListSql})
        ORDER BY confidence DESC NULLS LAST, id ASC
        LIMIT ${limit + 1}
        OFFSET ${offset}
      `;

      const reader = await conn.runAndReadAll(sql);
      const rawRows = reader.getRowObjects();
      const hasMore = rawRows.length > limit;
      const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
      const nowIso = new Date().toISOString();

      const records: DiscoveredCandidateRecord[] = pageRows
        .filter((r) => Boolean(r.business_name))
        .map((r) => {
          const websites = extractStringArray(r.websites);
          const socials = extractStringArray(r.socials);
          const phones = extractStringArray(r.phones);
          const emails = extractStringArray(r.emails);

          const ig = extractSocialProfileUrl('instagram', socials);
          const tt = extractSocialProfileUrl('tiktok', socials);

          // Extract locality & freeform address from Overture addresses struct list if present
          let locality: string | null = bbox.city;
          let freeformAddress: string | null = null;
          const addrRaw = r.addresses as unknown;
          const addrItems =
            addrRaw && typeof addrRaw === 'object' && 'items' in (addrRaw as Record<string, unknown>)
              ? ((addrRaw as { items?: unknown[] }).items ?? [])
              : Array.isArray(addrRaw)
                ? addrRaw
                : [];
          const firstAddrRaw = addrItems[0] as Record<string, unknown> | undefined;
          const firstAddr = (firstAddrRaw && typeof firstAddrRaw.entries === 'object' && firstAddrRaw.entries !== null ? (firstAddrRaw.entries as Record<string, unknown>) : firstAddrRaw);
          if (firstAddr) {

            if (typeof firstAddr.freeform === 'string' && firstAddr.freeform.trim()) {
              freeformAddress = firstAddr.freeform.trim();
            }
          }

          return {
            sourceId: this.metadata.id,
            sourceExternalId: String(r.id),
            sourceUrl: `https://explore.overturemaps.org/#place=${encodeURIComponent(String(r.id))}`,
            discoveredAt: nowIso,
            businessName: String(r.business_name).trim(),
            industry: query.industry,
            category: r.primary_category ? String(r.primary_category) : null,
            country: bbox.country,
            city: locality,
            publicAddress: freeformAddress,
            publicPhone: phones[0] ?? null,
            publicEmail: emails[0] ?? null,
            websiteUrl: websites[0] ?? null,
            instagramUrl: ig?.url ?? null,
            tiktokUrl: tt?.url ?? null,
            socialUsername: ig?.handle ?? tt?.handle ?? null,
            // Honest: Overture does NOT provide follower counts or recent post timestamps
            followerCount: null,
            recentActivityAt: null,
            sourceConfidence:
              typeof r.confidence === 'number' && Number.isFinite(r.confidence)
                ? Number(r.confidence)
                : null,
          };
        });

      return {
        providerId: this.metadata.id,
        records,
        nextCursor: hasMore ? String(offset + limit) : null,
        hasMore,
        scannedAt: nowIso,
        queryMeta: {
          country: bbox.country,
          city: bbox.city,
          industry: query.industry,
          latencyMs: Date.now() - start,
        },
      };
    } finally {
      conn.closeSync();
      instance.closeSync();
    }
  }
}
