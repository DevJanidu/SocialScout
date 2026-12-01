export interface DiscoveryProviderMetadata {
  id: string;
  displayName: string;
  supportedCountries: string[];
  supportedIndustries: string[];
  supportedFields: string[];
  licenseName: string;
  commercialUsePermitted: boolean;
  attributionRequired: string | null;
  quotaInfo: string;
  capabilities: {
    geoBoundingBox: boolean;
    incrementalCursor: boolean;
    socialLinks: boolean;
    websites: boolean;
    contactDetails: boolean;
    followerCounts: boolean;
    recentPosts: boolean;
  };
  limitations: string[];
}

export interface DiscoveryProviderStatus {
  providerId: string;
  displayName: string;
  available: boolean;
  commercialUsePermitted: boolean;
  licenseName: string;
  quotaInfo: string;
  message: string;
  limitations: string[];
  checkedAt: string;
}

export interface DiscoveryCampaignConfig {
  campaignId?: string;
  campaignName?: string;
  targetCountries: string[];
  targetCities: string[];
  industries: string[];
  minFollowerCount: number;
  preferredPlatforms: Array<'instagram' | 'tiktok'>;
  dailyTargetInstagram: number;
  dailyTargetTikTok: number;
  maxInactiveDays: number;
  requireNoWebsite: boolean;
  excludedBusinesses: string[];
  skipPreviouslyContacted: boolean;
}

export interface DiscoveryQuery {
  country: string;
  city?: string;
  industry: string;
  limit: number;
  cursor?: string | null;
  /** Optional local Parquet path override for deterministic offline testing or cached datasets. */
  localParquetPath?: string;
}

/**
 * Honest candidate record returned by a discovery provider.
 * Missing fields MUST be `null` (unknown) — never invented or estimated.
 */
export interface DiscoveredCandidateRecord {
  sourceId: string;
  sourceExternalId: string;
  sourceUrl: string | null;
  discoveredAt: string;
  businessName: string;
  industry: string;
  category: string | null;
  country: string;
  city: string | null;
  publicAddress: string | null;
  publicPhone: string | null;
  publicEmail: string | null;
  websiteUrl: string | null;
  instagramUrl: string | null;
  tiktokUrl: string | null;
  socialUsername: string | null;
  followerCount: number | null;
  recentActivityAt: string | null;
  sourceConfidence: number | null;
}

export interface DiscoveryPageResult {
  providerId: string;
  records: DiscoveredCandidateRecord[];
  nextCursor: string | null;
  hasMore: boolean;
  scannedAt: string;
  queryMeta: {
    country: string;
    city: string | null;
    industry: string;
    latencyMs: number;
  };
}

export interface DiscoveryProvider {
  readonly metadata: DiscoveryProviderMetadata;
  checkAvailability(): Promise<DiscoveryProviderStatus>;
  search(query: DiscoveryQuery, signal?: AbortSignal): Promise<DiscoveryPageResult>;
}
