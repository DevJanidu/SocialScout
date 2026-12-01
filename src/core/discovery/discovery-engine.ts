import type { BusinessDiscoveryService } from './business-service';
import type { AgentMemoryService } from '../memory/agent-memory';
import type { AppLogger } from '../logging/logger';
import {
  buildCanonicalBusinessKey,
  evaluateDiscoveryCandidate,
} from './identity-matcher';
import { OvertureMapsProvider } from './overture-provider';
import type {
  DiscoveredCandidateRecord,
  DiscoveryCampaignConfig,
  DiscoveryProvider,
  DiscoveryProviderStatus,
} from './provider-types';

export const DEFAULT_DISCOVERY_CAMPAIGN: DiscoveryCampaignConfig = {
  campaignName: 'Salons & Spas Discovery',
  targetCountries: ['US', 'UK', 'AU', 'CA', 'AE'],
  targetCities: ['Austin', 'London', 'Sydney', 'Toronto', 'Dubai'],
  industries: ['Salons', 'Spas', 'Nail salons'],
  minFollowerCount: 100,
  preferredPlatforms: ['instagram', 'tiktok'],
  dailyTargetInstagram: 30,
  dailyTargetTikTok: 30,
  maxInactiveDays: 45,
  requireNoWebsite: true,
  excludedBusinesses: [],
  skipPreviouslyContacted: true,
};

export interface DiscoveryEngineSnapshot {
  status: 'idle' | 'running' | 'paused' | 'error';
  activeCampaign: DiscoveryCampaignConfig;
  providers: DiscoveryProviderStatus[];
  metrics: {
    candidatesFound: number;
    verifiedProfiles: number;
    rejectedCandidates: number;
    pendingVerification: number;
    qualifiedLeads: number;
    uniqueBusinesses: number;
    instagramProfiles: number;
    tiktokProfiles: number;
  };
  pendingCandidates: Array<{
    canonicalKey: string;
    businessName: string;
    country: string;
    city: string | null;
    industry: string;
    instagramUrl: string | null;
    tiktokUrl: string | null;
    missingFields: string[];
    discoveredAt: string;
  }>;
  lastRunAt: string | null;
  lastError: string | null;
}

export interface DiscoveryRunResult {
  providerId: string;
  scannedCount: number;
  promotedCount: number;
  pendingVerificationCount: number;
  rejectedCount: number;
  duplicatesSkipped: number;
  nextCursor: string | null;
  hasMore: boolean;
  error?: string;
}

const AGENT_ID = 'agent_business_discovery';
const STATE_KEY = 'discovery_engine_state_v1';
const CONFIG_KEY = 'discovery_campaign_config_v1';

interface PersistedDiscoveryState {
  cursors: Record<string, string | null>;
  metrics: DiscoveryEngineSnapshot['metrics'];
  pendingCandidates: DiscoveryEngineSnapshot['pendingCandidates'];
  lastRunAt: string | null;
  lastError: string | null;
}

const EMPTY_STATE: PersistedDiscoveryState = {
  cursors: {},
  metrics: {
    candidatesFound: 0,
    verifiedProfiles: 0,
    rejectedCandidates: 0,
    pendingVerification: 0,
    qualifiedLeads: 0,
    uniqueBusinesses: 0,
    instagramProfiles: 0,
    tiktokProfiles: 0,
  },
  pendingCandidates: [],
  lastRunAt: null,
  lastError: null,
};

/**
 * Persistent, incremental, cursor-checkpointed Autonomous Business Discovery Engine.
 * - Uses deterministic filtering (0 AI tokens) and commercially permitted providers (Overture Maps).
 * - Deduplicates across platforms by canonical business identity.
 * - Never promotes candidates with missing mandatory verification data into the qualified Leads CRM.
 */
export class AutonomousDiscoveryEngine {
  private readonly providers = new Map<string, DiscoveryProvider>();
  private runStatus: DiscoveryEngineSnapshot['status'] = 'idle';
  private activeAbortController: AbortController | null = null;

  constructor(
    private readonly businessService: BusinessDiscoveryService,
    private readonly memory: AgentMemoryService,
    private readonly logger: AppLogger,
    initialProviders?: DiscoveryProvider[]
  ) {
    const list = initialProviders ?? [new OvertureMapsProvider()];
    for (const p of list) {
      this.providers.set(p.metadata.id, p);
    }
  }

  registerProvider(provider: DiscoveryProvider): void {
    this.providers.set(provider.metadata.id, provider);
  }

  async getCampaignConfig(): Promise<DiscoveryCampaignConfig> {
    const saved = await this.memory.get<Partial<DiscoveryCampaignConfig>>(AGENT_ID, CONFIG_KEY);
    return { ...DEFAULT_DISCOVERY_CAMPAIGN, ...(saved ?? {}) };
  }

  async updateCampaignConfig(
    patch: Partial<DiscoveryCampaignConfig>
  ): Promise<DiscoveryCampaignConfig> {
    const merged = { ...(await this.getCampaignConfig()), ...patch };
    await this.memory.set(AGENT_ID, CONFIG_KEY, merged);
    return merged;
  }

  private async loadState(): Promise<PersistedDiscoveryState> {
    const saved = await this.memory.get<PersistedDiscoveryState>(AGENT_ID, STATE_KEY);
    if (!saved) return structuredClone(EMPTY_STATE);
    return {
      ...structuredClone(EMPTY_STATE),
      ...saved,
      metrics: { ...EMPTY_STATE.metrics, ...(saved.metrics ?? {}) },
      pendingCandidates: saved.pendingCandidates ?? [],
    };
  }

  private async saveState(state: PersistedDiscoveryState): Promise<void> {
    await this.memory.set(AGENT_ID, STATE_KEY, state);
  }

  async getSnapshot(): Promise<DiscoveryEngineSnapshot> {
    const [config, state, providerStatuses] = await Promise.all([
      this.getCampaignConfig(),
      this.loadState(),
      Promise.all(Array.from(this.providers.values()).map((p) => p.checkAvailability())),
    ]);
    return {
      status: this.runStatus,
      activeCampaign: config,
      providers: providerStatuses,
      metrics: state.metrics,
      pendingCandidates: state.pendingCandidates.slice(0, 50),
      lastRunAt: state.lastRunAt,
      lastError: state.lastError,
    };
  }

  cancelActiveRun(): boolean {
    if (!this.activeAbortController) return false;
    this.activeAbortController.abort();
    this.activeAbortController = null;
    this.runStatus = 'paused';
    return true;
  }

  /**
   * Executes one incremental, cursor-checkpointed discovery batch using the specified provider.
   * Supports resumable cursors, strict deterministic filtering, canonical dedupe, and cancellation.
   */
  async runIncrementalBatch(options: {
    providerId?: string;
    country?: string;
    city?: string;
    industry?: string;
    limit?: number;
    localParquetPath?: string;
  } = {}): Promise<DiscoveryRunResult> {
    const providerId = options.providerId ?? 'overture_maps_places';
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Discovery provider not found: ${providerId}`);
    }

    const config = await this.getCampaignConfig();
    const state = await this.loadState();
    const country = (options.country ?? config.targetCountries[0] ?? 'US').toUpperCase();
    const city = options.city ?? config.targetCities[0];
    const industry = options.industry ?? config.industries[0] ?? 'Salons';
    const cursorKey = `${providerId}:${country}:${city ?? 'any'}:${industry.toLowerCase()}`;
    const currentCursor = state.cursors[cursorKey] ?? null;

    this.runStatus = 'running';
    this.activeAbortController = new AbortController();

    try {
      const page = await provider.search(
        {
          country,
          city,
          industry,
          limit: options.limit ?? 25,
          cursor: currentCursor,
          localParquetPath: options.localParquetPath,
        },
        this.activeAbortController.signal
      );

      let promotedCount = 0;
      let pendingVerificationCount = 0;
      let rejectedCount = 0;
      let duplicatesSkipped = 0;

      for (const rec of page.records) {
        const res = await this.ingestCandidateRecord(rec, config, state);
        if (res === 'promoted') promotedCount += 1;
        else if (res === 'pending_verification') pendingVerificationCount += 1;
        else if (res === 'rejected') rejectedCount += 1;
        else duplicatesSkipped += 1;
      }

      // Persist cursor checkpoint so interrupted discovery resumes cleanly
      state.cursors[cursorKey] = page.nextCursor;
      state.lastRunAt = page.scannedAt;
      state.lastError = null;
      await this.saveState(state);

      this.runStatus = 'idle';
      this.logger.info(
        'discovery-engine',
        `Discovery batch (${providerId} ${country}/${city ?? 'any'}/${industry}): scanned=${page.records.length}, qualified=${promotedCount}, pending=${pendingVerificationCount}, rejected=${rejectedCount}, dupes=${duplicatesSkipped}`
      );

      return {
        providerId,
        scannedCount: page.records.length,
        promotedCount,
        pendingVerificationCount,
        rejectedCount,
        duplicatesSkipped,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      state.lastError = message;
      await this.saveState(state);
      this.runStatus = message.includes('cancelled') ? 'paused' : 'error';
      return {
        providerId,
        scannedCount: 0,
        promotedCount: 0,
        pendingVerificationCount: 0,
        rejectedCount: 0,
        duplicatesSkipped: 0,
        nextCursor: currentCursor,
        hasMore: false,
        error: message,
      };
    } finally {
      this.activeAbortController = null;
    }
  }

  /**
   * Real workload discovery: pulls genuine records from the licensed provider for one
   * country/city/industry slice and persists every new record as an UNVERIFIED business with its
   * original source reference and discovery timestamp. Verification, audit and qualification are
   * separate downstream stages (no follower/website gating here, so nothing real is silently dropped).
   */
  async discoverIntoBusinesses(options: {
    providerId?: string;
    country: string;
    city?: string;
    industry: string;
    limit: number;
    campaignId?: string | null;
    localParquetPath?: string;
    signal?: AbortSignal;
  }): Promise<{
    outcome: 'completed_with_results' | 'completed_no_matching_results' | 'failed_source_unavailable';
    scanned: number;
    inserted: number;
    duplicates: number;
    insertedBusinessIds: string[];
    nextCursor: string | null;
    hasMore: boolean;
    explanation: string;
    error?: string;
  }> {
    const providerId = options.providerId ?? 'overture_maps_places';
    const provider = this.providers.get(providerId);
    if (!provider) throw new Error(`Discovery provider not found: ${providerId}`);
    const state = await this.loadState();
    const country = options.country.toUpperCase();
    const cursorKey = `wl:${providerId}:${country}:${options.city ?? 'any'}:${options.industry.toLowerCase()}`;
    const startCursor = state.cursors[cursorKey] ?? null;

    let page;
    try {
      page = await provider.search(
        {
          country,
          city: options.city,
          industry: options.industry,
          limit: options.limit,
          cursor: startCursor,
          localParquetPath: options.localParquetPath,
        },
        options.signal
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      state.lastError = message;
      await this.saveState(state);
      return {
        outcome: 'failed_source_unavailable',
        scanned: 0,
        inserted: 0,
        duplicates: 0,
        insertedBusinessIds: [],
        nextCursor: startCursor,
        hasMore: false,
        explanation: `Discovery source query failed: ${message}`,
        error: message,
      };
    }

    let inserted = 0;
    let duplicates = 0;
    const insertedBusinessIds: string[] = [];
    for (const rec of page.records) {
      if (options.signal?.aborted) break;
      const res = await this.businessService.createBusiness(
        {
          name: rec.businessName,
          country: rec.country,
          city: rec.city,
          industry: rec.industry,
          websiteUrl: rec.websiteUrl,
          publicEmail: rec.publicEmail,
          publicPhone: rec.publicPhone,
          instagramUrl: rec.instagramUrl,
          tiktokUrl: rec.tiktokUrl,
          discoverySource: rec.sourceId,
        },
        {
          campaignId: options.campaignId ?? null,
          sourceReference: rec.sourceUrl ?? rec.sourceExternalId,
          address: rec.publicAddress,
          discoveredAt: rec.discoveredAt,
          verificationConfidence:
            rec.sourceConfidence !== null && rec.sourceConfidence !== undefined
              ? Math.round(rec.sourceConfidence * 100)
              : null,
        }
      );
      if (res.duplicate) duplicates += 1;
      else {
        inserted += 1;
        insertedBusinessIds.push(res.business.id);
      }
    }

    state.cursors[cursorKey] = page.nextCursor;
    state.lastRunAt = page.scannedAt;
    state.lastError = null;
    state.metrics.candidatesFound += page.records.length;
    state.metrics.uniqueBusinesses += inserted;
    await this.saveState(state);

    const scanned = page.records.length;
    const outcome = scanned === 0 ? 'completed_no_matching_results' : 'completed_with_results';
    const explanation =
      scanned === 0
        ? `No ${options.industry} records matched in ${options.city ?? country} (${country}) for this source release (or the slice was already exhausted).`
        : `Scanned ${scanned} record(s): ${inserted} new, ${duplicates} already known.`;
    return {
      outcome,
      scanned,
      inserted,
      duplicates,
      insertedBusinessIds,
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
      explanation,
    };
  }

  private async ingestCandidateRecord(
    rec: DiscoveredCandidateRecord,
    config: DiscoveryCampaignConfig,
    state: PersistedDiscoveryState
  ): Promise<'promoted' | 'pending_verification' | 'rejected' | 'duplicate'> {
    const canonicalKey = buildCanonicalBusinessKey({
      businessName: rec.businessName,
      country: rec.country,
      city: rec.city,
      websiteUrl: rec.websiteUrl,
    });

    // 1. Minimal rejected-candidate & canonical promoted dedupe checks (0 AI tokens)
    const rejKey = `rejected_discovery:${canonicalKey}`;
    const promotedKey = `promoted_discovery:${canonicalKey}`;
    const [alreadyRejected, alreadyPromoted] = await Promise.all([
      this.memory.get<{ reason: string }>(AGENT_ID, rejKey),
      this.memory.get<{ businessId: string }>(AGENT_ID, promotedKey),
    ]);
    if (alreadyRejected || alreadyPromoted) {
      return 'duplicate';
    }

    // Check if already tracked in pending verification queue
    if (state.pendingCandidates.some((p) => p.canonicalKey === canonicalKey)) {
      return 'duplicate';
    }

    state.metrics.candidatesFound += 1;

    // 2. Deterministic authenticity & policy evaluation
    const evaluation = evaluateDiscoveryCandidate(rec, config);

    if (evaluation.status === 'rejected') {
      await this.memory.set(
        AGENT_ID,
        rejKey,
        { reason: evaluation.reason, rejectedAt: new Date().toISOString() },
        { ttlSeconds: 30 * 24 * 3600 }
      );
      state.metrics.rejectedCandidates += 1;
      return 'rejected';
    }

    if (evaluation.status === 'pending_verification') {
      state.pendingCandidates.unshift({
        canonicalKey,
        businessName: rec.businessName,
        country: rec.country,
        city: rec.city,
        industry: rec.industry,
        instagramUrl: rec.instagramUrl,
        tiktokUrl: rec.tiktokUrl,
        missingFields: evaluation.missingVerificationFields,
        discoveredAt: rec.discoveredAt,
      });
      state.pendingCandidates = state.pendingCandidates.slice(0, 200);
      state.metrics.pendingVerification = state.pendingCandidates.length;
      return 'pending_verification';
    }

    // 3. Fully verified candidate -> promote to permanent Businesses & Leads CRM
    const created = await this.businessService.createBusiness({
      name: rec.businessName,
      country: rec.country,
      city: rec.city,
      industry: rec.industry,
      websiteUrl: rec.websiteUrl,
      publicEmail: rec.publicEmail,
      publicPhone: rec.publicPhone,
      instagramUrl: rec.instagramUrl,
      tiktokUrl: rec.tiktokUrl,
      discoverySource: rec.sourceId,
    });

    if (created.duplicate) {
      return 'duplicate';
    }

    await this.memory.set(AGENT_ID, promotedKey, {
      businessId: created.business.id,
      promotedAt: new Date().toISOString(),
    });

    state.metrics.verifiedProfiles += 1;
    state.metrics.qualifiedLeads += 1;
    state.metrics.uniqueBusinesses += 1;
    if (rec.instagramUrl) state.metrics.instagramProfiles += 1;
    if (rec.tiktokUrl) state.metrics.tiktokProfiles += 1;
    return 'promoted';
  }
}
