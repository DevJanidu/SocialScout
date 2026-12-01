import crypto from 'node:crypto';
import { eq, desc, sql, or, gte, ne } from 'drizzle-orm';
import type { AppDatabase, DatabaseContext } from '../database/client';
import { analyticsEvents, businesses, campaigns, leads, socialAccounts } from '../database/schema';
import type { AIProviderRegistry } from '../ai/registry';
import type { AIUsageTracker } from '../ai/usage';
import type { AgentOrchestrator } from '../orchestrator/orchestrator';
import type { PersistentTaskQueue } from '../queue/task-queue';
import type { PersistentScheduler } from '../scheduler/scheduler';
import type { AppLogger } from '../logging/logger';
import type { CampaignAnalyticsDTO, CampaignConfigDTO, CampaignDTO, DashboardSnapshotDTO } from '../../shared/types';
import { createCampaignSchema, type CreateCampaignInput } from '../../shared/schemas';

export class CampaignAndAnalyticsService {
  private readonly startedAtMs = Date.now();

  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly aiRegistry: AIProviderRegistry,
    private readonly aiUsage: AIUsageTracker,
    private readonly orchestrator: AgentOrchestrator,
    private readonly taskQueue: PersistentTaskQueue,
    private readonly scheduler: PersistentScheduler,
    private readonly logger: AppLogger
  ) {}

  private get db(): AppDatabase {
    return this.dbCtx.db;
  }

  async recordEvent(
    eventType: string,
    options: {
      entityType?: string;
      entityId?: string;
      numericValue?: number;
      payload?: Record<string, unknown>;
    } = {}
  ): Promise<void> {
    await this.db.insert(analyticsEvents).values({
      id: crypto.randomUUID(),
      eventType,
      entityType: options.entityType ?? null,
      entityId: options.entityId ?? null,
      numericValue: options.numericValue ?? null,
      payloadJson: options.payload ? JSON.stringify(options.payload) : null,
      createdAt: new Date().toISOString(),
    });
  }

  async getDashboardSnapshot(): Promise<DashboardSnapshotDTO> {
    const [
      dbAlive,
      agentsList,
      aiConns,
      usageSummary,
      taskStats,
      socialCountRes,
      bizCountRes,
      qualifiedLeadsRes,
      recentActivity,
      scheduledJobsList,
    ] = await Promise.all([
      this.dbCtx.ping(),
      this.orchestrator.listAgents(),
      this.aiRegistry.listConnections(),
      this.aiUsage.getSummary(),
      this.taskQueue.getStats(),
      this.db
        .select({ count: sql<number>`count(*)` })
        .from(socialAccounts)
        .where(eq(socialAccounts.status, 'verified')),
      this.db.select({ count: sql<number>`count(*)` }).from(businesses),
      this.db
        .select({ count: sql<number>`count(*)` })
        .from(leads)
        .where(or(gte(leads.score, 60), ne(leads.stage, 'new'))),
      this.logger.listActivityLogs({ limit: 15 }),
      this.scheduler.list(),
    ]);

    const activeAgents = agentsList.filter((a) => a.status === 'running').length;
    const connectedAiEngines = aiConns.filter(
      (c) =>
        c.enabled &&
        c.authState === 'authenticated' &&
        (c.status === 'ready' || c.status === 'quota_exhausted')
    ).length;
    const connectedSocialAccounts = Number(socialCountRes[0]?.count ?? 0);
    const businessesDiscovered = Number(bizCountRes[0]?.count ?? 0);
    const qualifiedLeads = Number(qualifiedLeadsRes[0]?.count ?? 0);
    const memoryRssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));

    return {
      systemStatus: dbAlive ? 'healthy' : 'degraded',
      orchestratorMode: this.orchestrator.getMode(),
      uptimeSeconds: Math.floor((Date.now() - this.startedAtMs) / 1000),
      memoryRssMb,
      databaseHealthy: dbAlive,
      activeAgents,
      totalAgents: agentsList.length,
      connectedAiEngines,
      totalAiEngines: aiConns.length,
      connectedSocialAccounts,
      businessesDiscovered,
      qualifiedLeads,
      pendingTasks: taskStats.pending + taskStats.scheduled,
      runningTasks: taskStats.running,
      completedTasks: taskStats.completed,
      failedTasks: taskStats.failed + taskStats.deadLetter,
      aiTokensToday: usageSummary.todayTokens,
      aiTokensMonth: usageSummary.monthTokens,
      providerAvailability: aiConns.map((c) => ({
        id: c.id,
        name: c.name,
        providerType: c.providerType,
        status: c.status,
        latencyMs: c.health?.latencyMs ?? null,
      })),
      recentActivity,
      scheduledJobs: scheduledJobsList,
    };
  }

  async listCampaigns(): Promise<CampaignDTO[]> {
    const rows = await this.db.select().from(campaigns).orderBy(desc(campaigns.createdAt));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      objective: r.objective ?? null,
      description: r.description,
      instagramEnabled: r.instagramEnabled ?? true,
      tiktokEnabled: r.tiktokEnabled ?? true,
      instagramDailyTarget: r.instagramDailyTarget ?? 30,
      tiktokDailyTarget: r.tiktokDailyTarget ?? 30,
      targetCountries: JSON.parse(r.targetCountriesJson) as string[],
      targetIndustries: JSON.parse(r.targetIndustriesJson) as string[],
      targetCities: JSON.parse(r.targetCitiesJson || '[]') as string[],
      config: JSON.parse(r.configJson || '{}') as CampaignConfigDTO,
      status: r.status as CampaignDTO['status'],
      dailyLeadTarget: r.dailyLeadTarget,
      timezone: r.timezone,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  async createCampaign(rawInput: CreateCampaignInput): Promise<CampaignDTO> {
    const input = createCampaignSchema.parse(rawInput);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await this.db.insert(campaigns).values({
      id,
      name: input.name,
      objective: input.objective ?? null,
      description: input.description ?? null,
      instagramEnabled: input.instagramEnabled ?? true,
      tiktokEnabled: input.tiktokEnabled ?? true,
      instagramDailyTarget: input.instagramDailyTarget ?? 30,
      tiktokDailyTarget: input.tiktokDailyTarget ?? 30,
      targetCountriesJson: JSON.stringify(input.targetCountries),
      targetIndustriesJson: JSON.stringify(input.targetIndustries),
      targetCitiesJson: JSON.stringify(input.targetCities ?? []),
      configJson: JSON.stringify(input.config ?? {}),
      status: 'draft',
      dailyLeadTarget:
        input.dailyLeadTarget ?? (input.instagramDailyTarget ?? 30) + (input.tiktokDailyTarget ?? 30),
      timezone: input.timezone,
      createdAt: now,
      updatedAt: now,
    });
    this.logger.info('campaigns', `Created campaign "${input.name}"`, { campaignId: id });
    const list = await this.listCampaigns();
    return list.find((c) => c.id === id)!;
  }

  /** Updates editable campaign configuration (persisted in PostgreSQL campaigns). */
  async updateCampaign(
    id: string,
    patch: Partial<
      Pick<
        CampaignDTO,
        | 'name'
        | 'objective'
        | 'description'
        | 'instagramEnabled'
        | 'tiktokEnabled'
        | 'instagramDailyTarget'
        | 'tiktokDailyTarget'
        | 'targetCountries'
        | 'targetIndustries'
        | 'targetCities'
        | 'config'
        | 'dailyLeadTarget'
        | 'timezone'
      >
    >
  ): Promise<CampaignDTO> {
    const set: Partial<typeof campaigns.$inferInsert> = { updatedAt: new Date().toISOString() };
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.objective !== undefined) set.objective = patch.objective;
    if (patch.description !== undefined) set.description = patch.description;
    if (patch.instagramEnabled !== undefined) set.instagramEnabled = patch.instagramEnabled;
    if (patch.tiktokEnabled !== undefined) set.tiktokEnabled = patch.tiktokEnabled;
    if (patch.instagramDailyTarget !== undefined) set.instagramDailyTarget = patch.instagramDailyTarget;
    if (patch.tiktokDailyTarget !== undefined) set.tiktokDailyTarget = patch.tiktokDailyTarget;
    if (patch.targetCountries) set.targetCountriesJson = JSON.stringify(patch.targetCountries);
    if (patch.targetIndustries) set.targetIndustriesJson = JSON.stringify(patch.targetIndustries);
    if (patch.targetCities) set.targetCitiesJson = JSON.stringify(patch.targetCities);
    if (patch.config) set.configJson = JSON.stringify(patch.config);
    if (patch.dailyLeadTarget !== undefined) set.dailyLeadTarget = patch.dailyLeadTarget;
    if (patch.timezone) set.timezone = patch.timezone;
    await this.db.update(campaigns).set(set).where(eq(campaigns.id, id));
    const found = (await this.listCampaigns()).find((c) => c.id === id);
    if (!found) throw new Error(`Campaign not found: ${id}`);
    return found;
  }

  async getCampaignAnalytics(campaignId: string): Promise<CampaignAnalyticsDTO> {
    const camp = (await this.listCampaigns()).find((c) => c.id === campaignId);
    const igTarget = camp?.instagramDailyTarget ?? 30;
    const ttTarget = camp?.tiktokDailyTarget ?? 30;

    const queryPlatform = async (platform: 'instagram' | 'tiktok', target: number) => {
      const [profRes, leadRes, auditRes, draftRes, histRes] = await Promise.all([
        this.dbCtx.pool.query<{ total: string; verified: string }>(
          `SELECT count(*)::text AS total,
                  count(*) FILTER (WHERE sp.verification_status = 'verified_business')::text AS verified
           FROM social_profiles sp
           JOIN businesses b ON b.id = sp.business_id
           WHERE sp.platform = $1 AND (b.campaign_id = $2 OR b.campaign_id IS NULL)`,
          [platform, campaignId]
        ),
        this.dbCtx.pool.query<{ qualified: string; rejected: string; opps: string; contacted: string }>(
          `SELECT count(*) FILTER (WHERE l.rejection_reason IS NULL AND l.crm_stage NOT IN ('not_interested','do_not_contact'))::text AS qualified,
                  count(*) FILTER (WHERE l.rejection_reason IS NOT NULL OR l.crm_stage = 'not_interested')::text AS rejected,
                  count(*) FILTER (WHERE l.website_status IN ('no_verified_website','social_media_only','third_party_booking_only','upgrade_opportunity','inaccessible_or_unverified'))::text AS opps,
                  count(*) FILTER (WHERE l.crm_stage IN ('contacted','replied','interested','demo_requested','proposal_sent','client_acquired'))::text AS contacted
           FROM leads l
           JOIN businesses b ON b.id = l.business_id
           WHERE (l.primary_platform = $1 OR l.primary_platform = 'both')
             AND (b.campaign_id = $2 OR b.campaign_id IS NULL)`,
          [platform, campaignId]
        ),
        this.dbCtx.pool.query<{ cnt: string }>(
          `SELECT count(DISTINCT wa.business_id)::text AS cnt
           FROM website_audits wa
           JOIN businesses b ON b.id = wa.business_id
           JOIN social_profiles sp ON sp.business_id = b.id AND sp.platform = $1
           WHERE (b.campaign_id = $2 OR b.campaign_id IS NULL)`,
          [platform, campaignId]
        ),
        this.dbCtx.pool.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM engagement_drafts WHERE platform = $1`,
          [platform]
        ),
        this.dbCtx.pool.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM engagement_history WHERE platform = $1 AND outcome IN ('completed','confirmed','published')`,
          [platform]
        ),
      ]);

      const qualified = Number(leadRes.rows[0]?.qualified ?? 0);
      return {
        dailyTarget: target,
        profilesDiscovered: Number(profRes.rows[0]?.total ?? 0),
        profilesVerified: Number(profRes.rows[0]?.verified ?? 0),
        businessesQualified: qualified,
        businessesRejected: Number(leadRes.rows[0]?.rejected ?? 0),
        websitesInvestigated: Number(auditRes.rows[0]?.cnt ?? 0),
        websiteOpportunities: Number(leadRes.rows[0]?.opps ?? 0),
        engagementDraftsPrepared: Number(draftRes.rows[0]?.cnt ?? 0),
        confirmedEngagement: Number(histRes.rows[0]?.cnt ?? 0),
        contactedCount: Number(leadRes.rows[0]?.contacted ?? 0),
        shortfallNote:
          qualified < target
            ? `${qualified}/${target} qualified so far. Connect Exa Lite & Tavily Basic in Apps & Integrations or run Start Day to discover more ${platform} profiles.`
            : null,
      };
    };

    const [instagram, tiktok, provRows] = await Promise.all([
      queryPlatform('instagram', igTarget),
      queryPlatform('tiktok', ttTarget),
      this.dbCtx.pool
        .query<{ id: string; display_name: string; requests_today: number; requests_month: number; status: string }>(
          `SELECT id, display_name, requests_today, requests_month, status FROM search_providers ORDER BY priority ASC`
        )
        .catch(() => ({ rows: [] })),
    ]);

    return {
      campaignId,
      instagram,
      tiktok,
      providerUsage: provRows.rows.map((p) => ({
        id: p.id,
        displayName: p.display_name,
        requestsToday: Number(p.requests_today ?? 0),
        requestsMonth: Number(p.requests_month ?? 0),
        status: p.status,
      })),
    };
  }

  /** First-run setup: creates one editable default campaign if none exist. Never creates business data. */
  async ensureDefaultCampaign(): Promise<CampaignDTO> {
    const existing = await this.listCampaigns();
    if (existing.length > 0) return existing.find((c) => c.status === 'active') ?? existing[0];
    const id = 'campaign_default';
    const now = new Date().toISOString();
    await this.db
      .insert(campaigns)
      .values({
        id,
        name: 'Local Services Website Opportunities',
        description:
          'Default campaign: salons, barbershops, spas, nail salons, restaurants, cafes, cleaning and auto detailing across US, UK, AU, CA and AE (Dubai first). Review and edit before starting your day.',
        targetCountriesJson: JSON.stringify(['AE', 'US', 'UK', 'AU', 'CA']),
        targetCitiesJson: JSON.stringify(['Dubai', 'Austin', 'London', 'Sydney', 'Toronto']),
        targetIndustriesJson: JSON.stringify([
          'Hair salons',
          'Beauty salons',
          'Barbershops',
          'Spas',
          'Nail salons',
          'Restaurants',
          'Cafés',
          'Cleaning businesses',
          'Auto detailing businesses',
        ]),
        status: 'active',
        dailyLeadTarget: 30,
        timezone: 'Asia/Dubai',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();
    this.logger.info('campaigns', 'Created editable default campaign (first-run setup)');
    return (await this.listCampaigns()).find((c) => c.id === id)!;
  }

  async updateCampaignStatus(id: string, status: CampaignDTO['status']): Promise<CampaignDTO> {
    await this.db
      .update(campaigns)
      .set({ status, updatedAt: new Date().toISOString() })
      .where(eq(campaigns.id, id));
    const list = await this.listCampaigns();
    const found = list.find((c) => c.id === id);
    if (!found) throw new Error(`Campaign not found: ${id}`);
    this.logger.info('campaigns', `Campaign "${found.name}" status changed to ${status}`);
    return found;
  }
}
