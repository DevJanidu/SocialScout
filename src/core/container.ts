import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createDatabase, type DatabaseContext } from './database/client';
import { pruneExpiredTemporaryCaches } from './database/retention';
import { DataManagementService } from './database/data-management-service';
import { migrateLegacySqliteToPostgres } from './database/migrate-sqlite-data';
import { WorkSessionService } from './workflow/work-session-service';
import { WorkHistoryService } from './workflow/work-history-service';
import { UnifiedInboxService } from './social/unified-inbox-service';
import { BrowserConnectionService } from './social/browser-connection-service';
import { RelationshipEngagementService } from './social/relationship-engagement-service';
import { SocialFirstDiscoveryService } from './discovery/social-first-discovery';
import { DiscoverySearchProviderRouter } from './discovery/search-provider-router';
import { WebsiteQualityEngine } from './auditing/website-quality-engine';
import { SocialLeadQualifierAndCrmService } from './scoring/social-lead-qualifier';
import { createAppLogger, type AppLogger } from './logging/logger';
import { EncryptedFileSecretStore, type SecretStore } from './security/secret-store';
import { SettingsService } from './settings/settings-service';
import { AIProviderRegistry } from './ai/registry';
import { AIAuthManager } from './ai/auth/auth-manager';
import { AIRequestCache } from './ai/cache';
import { AIUsageTracker } from './ai/usage';
import { IntelligenceRouter } from './ai/router';
import { FreeIntelligenceService } from './ai/free-intelligence-service';
import { PersistentTaskQueue } from './queue/task-queue';
import { AgentOrchestrator } from './orchestrator/orchestrator';
import { PersistentScheduler } from './scheduler/scheduler';
import { BrowserRuntimeManager } from './browser/browser-manager';
import { BusinessDiscoveryService } from './discovery/business-service';
import { AutonomousLeadQualifier } from './discovery/autonomous-qualifier';
import { AutonomousDiscoveryEngine } from './discovery/discovery-engine';
import { WebsiteAuditEngine } from './auditing/website-auditor';
import { LeadScoringService } from './scoring/lead-scorer';
import { SocialAccountService } from './social/social-service';
import { ZernioService } from './social/zernio-service';
import { MetaInstagramService } from './social/meta-instagram-service';
import { MetaInstagramFeaturesService } from './social/meta-instagram-features';
import { EngagementService } from './engagement/engagement-service';
import { CampaignAndAnalyticsService } from './analytics/analytics-service';
import { createInternalApiServer, type InternalApiServer } from './server/internal-api';
import { AgentMemoryService } from './memory/agent-memory';
import { PlatformCapabilityValidator } from './social/platform-capabilities';
import { ResourceMonitor, type ResourceMonitorOptions } from './reliability/resource-monitor';
import { ReliabilityMetricsTracker } from './reliability/metrics';
import { ResilientTaskRunner } from './reliability/pipeline';
import { WatchdogController } from './reliability/watchdog';
import { AI_TASK_CATEGORIES, type AITaskCategory } from '../shared/constants/domain';
import { MasterSupervisor } from './reliability/supervisor';

export interface AppRuntimeOptions {
  dataDir: string;
  /** PostgreSQL connection string. Defaults to DATABASE_URL from environment/.env. Never hardcoded. */
  databaseUrl?: string;
  /** Optional isolated PostgreSQL schema (tests). Defaults to public in production. */
  dbSchema?: string;
  /** Seed one editable default campaign on first run (default true outside tests). */
  seedDefaultCampaign?: boolean;
  /** Import the legacy SQLite file (agent-os.db in dataDir) into PostgreSQL once (default true outside tests). */
  migrateLegacySqlite?: boolean;
  /** Override Overture Parquet source (tests). */
  discoveryParquetPath?: string;
  logDir?: string;
  secretStore?: SecretStore;
  silentLogs?: boolean;
  startInternalApi?: boolean;
  autoStartOrchestrator?: boolean;
  enableWatchdog?: boolean;
  watchdogStallThresholdMs?: number;
  supervisorIntervalMs?: number;
  resourceMonitorOptions?: ResourceMonitorOptions;
  pollIntervalMs?: number;
  schedulerIntervalMs?: number;
  openExternalUrl?: (url: string) => Promise<void>;
  zernioApiBaseUrl?: string;
}

export interface AppRuntime {
  dataDir: string;
  backupDir: string;
  dbCtx: DatabaseContext;
  logger: AppLogger;
  secretStore: SecretStore;
  settings: SettingsService;
  aiRegistry: AIProviderRegistry;
  aiAuth: AIAuthManager;
  aiCache: AIRequestCache;
  aiUsage: AIUsageTracker;
  aiRouter: IntelligenceRouter;
  freeIntelligence: FreeIntelligenceService;
  autonomousQualifier: AutonomousLeadQualifier;
  discoveryEngine: AutonomousDiscoveryEngine;
  taskQueue: PersistentTaskQueue;
  orchestrator: AgentOrchestrator;
  scheduler: PersistentScheduler;
  browserManager: BrowserRuntimeManager;
  businessDiscovery: BusinessDiscoveryService;
  websiteAuditor: WebsiteAuditEngine;
  leadScorer: LeadScoringService;
  socialAccounts: SocialAccountService;
  zernio: ZernioService;
  metaInstagram: MetaInstagramService;
  metaInstagramFeatures: MetaInstagramFeaturesService;
  engagement: EngagementService;
  analytics: CampaignAndAnalyticsService;
  agentMemory: AgentMemoryService;
  platformCapabilities: PlatformCapabilityValidator;
  resourceMonitor: ResourceMonitor;
  reliabilityMetrics: ReliabilityMetricsTracker;
  taskPipeline: ResilientTaskRunner;
  watchdog: WatchdogController;
  supervisor: MasterSupervisor;
  workSession: WorkSessionService;
  workHistory: WorkHistoryService;
  unifiedInbox: UnifiedInboxService;
  browserConnections: BrowserConnectionService;
  relationships: RelationshipEngagementService;
  dataManagement: DataManagementService;
  socialDiscovery: SocialFirstDiscoveryService;
  searchProviders: DiscoverySearchProviderRouter;
  websiteQuality: WebsiteQualityEngine;
  socialQualifier: SocialLeadQualifierAndCrmService;
  internalApi: InternalApiServer;
  shutdown: () => Promise<void>;
}

export async function createAppRuntime(options: AppRuntimeOptions): Promise<AppRuntime> {
  fs.mkdirSync(options.dataDir, { recursive: true });
  const isTest = process.env.VITEST === 'true';
  const logDir = options.logDir ?? path.join(options.dataDir, 'logs');
  const backupDir = path.join(options.dataDir, 'backups');

  const testSchema =
    options.dbSchema ??
    (isTest
      ? `test_${crypto.createHash('sha1').update(path.resolve(options.dataDir)).digest('hex').slice(0, 12)}`
      : undefined);
  const dbCtx = await createDatabase({
    databaseUrl: options.databaseUrl,
    schemaName: testSchema,
    dropSchemaOnClose: false,
  });
  await dbCtx.runMigrations();
  void pruneExpiredTemporaryCaches(dbCtx).catch(() => undefined);
  const legacySqlitePath = path.join(options.dataDir, 'agent-os.db');
  let legacyMigration: Awaited<ReturnType<typeof migrateLegacySqliteToPostgres>> | null = null;
  if ((options.migrateLegacySqlite ?? !isTest) && fs.existsSync(legacySqlitePath)) {
    legacyMigration = await migrateLegacySqliteToPostgres({
      sqlitePath: legacySqlitePath,
      backupDir: backupDir,
      dbCtx,
    });
  }
  await dbCtx.pool.query(
    `UPDATE scheduled_jobs SET name='Daily PostgreSQL Database Backup' WHERE id='sys_daily_db_backup'`
  );

  const logger = createAppLogger({
    logDir: options.silentLogs ? undefined : logDir,
    db: dbCtx.db,
    silent: options.silentLogs,
  });

  const secretStore = options.secretStore ?? new EncryptedFileSecretStore(options.dataDir);
  const settings = new SettingsService(dbCtx.db);
  const aiRegistry = new AIProviderRegistry(dbCtx.db, secretStore, logger);
  const aiAuth = new AIAuthManager(dbCtx.db, aiRegistry, secretStore, logger, {
    dataDir: options.dataDir,
    openExternalUrl: options.openExternalUrl,
  });
  const aiCache = new AIRequestCache(dbCtx.db);
  const aiUsage = new AIUsageTracker(dbCtx.db);
  const aiRouter = new IntelligenceRouter(aiRegistry, aiCache, aiUsage, logger, settings);
  const freeIntelligence = new FreeIntelligenceService(aiRouter, logger);
  const taskQueue = new PersistentTaskQueue(dbCtx.db, logger);
  const orchestrator = new AgentOrchestrator(
    dbCtx.db,
    taskQueue,
    settings,
    logger,
    options.pollIntervalMs ?? 2500
  );
  const scheduler = new PersistentScheduler(
    dbCtx.db,
    taskQueue,
    logger,
    options.schedulerIntervalMs ?? 15_000
  );
  const browserManager = new BrowserRuntimeManager(options.dataDir, logger, 600_000, settings);
  const businessDiscovery = new BusinessDiscoveryService(dbCtx.db, logger);
  const websiteAuditor = new WebsiteAuditEngine(dbCtx.db, browserManager, settings, logger);
  const leadScorer = new LeadScoringService(dbCtx.db, logger);
  const socialAccounts = new SocialAccountService(dbCtx.db, logger);
  const zernio = new ZernioService(dbCtx.db, secretStore, logger, {
    apiBaseUrl: options.zernioApiBaseUrl,
    openExternalUrl: options.openExternalUrl,
  });
  const metaInstagram = new MetaInstagramService(dbCtx, logger, {
    openExternalUrl: options.openExternalUrl,
    settings,
    secretStore,
  });
  await metaInstagram.loadStoredConfiguration();
  const metaInstagramFeatures = new MetaInstagramFeaturesService(dbCtx, metaInstagram, logger);
  if (!isTest) {
    metaInstagramFeatures.startSchedulerPoller(60_000);
  }
  const engagement = new EngagementService(dbCtx.db, aiRouter, logger);
  const agentMemory = new AgentMemoryService(dbCtx.db);
  const autonomousQualifier = new AutonomousLeadQualifier(
    businessDiscovery,
    freeIntelligence,
    agentMemory,
    logger
  );
  const discoveryEngine = new AutonomousDiscoveryEngine(businessDiscovery, agentMemory, logger);
  const platformCapabilities = new PlatformCapabilityValidator(dbCtx.db);
  const resourceMonitor = new ResourceMonitor(options.resourceMonitorOptions);
  const reliabilityMetrics = new ReliabilityMetricsTracker(dbCtx.db);
  const taskPipeline = new ResilientTaskRunner(
    taskQueue,
    platformCapabilities,
    resourceMonitor,
    reliabilityMetrics,
    logger
  );
  const watchdog = new WatchdogController(
    options.dataDir,
    logger,
    options.watchdogStallThresholdMs ?? 30_000
  );
  const supervisor = new MasterSupervisor(
    {
      dbCtx,
      backupDir,
      aiRegistry,
      orchestrator,
      taskQueue,
      scheduler,
      browserManager,
      agentMemory,
      resources: resourceMonitor,
      metrics: reliabilityMetrics,
      logger,
    },
    options.supervisorIntervalMs ?? 20_000
  );
  supervisor.attachWatchdog(watchdog);
  const analytics = new CampaignAndAnalyticsService(
    dbCtx,
    aiRegistry,
    aiUsage,
    orchestrator,
    taskQueue,
    scheduler,
    logger
  );

  // Wire cross-module hooks
  businessDiscovery.setOnBusinessCreated(async (businessId) => {
    await leadScorer.scoreBusiness(businessId);
  });
  websiteAuditor.setOnAuditSaved(async (businessId) => {
    await leadScorer.scoreBusiness(businessId);
  });

  // Register discrete, structured task handlers with the orchestrator
  orchestrator.registerTaskHandler('system.health_check', async () => {
    const health = await dbCtx.checkHealth();
    const connections = await aiRegistry.listConnections();
    const results: Array<{ id: string; ok: boolean; status: string }> = [];
    for (const conn of connections) {
      if (!conn.enabled || conn.authMethod === 'official_cli') continue;
      const res = await aiRegistry.testConnection(conn.id).catch(() => ({
        ok: false,
        status: 'offline',
      }));
      results.push({ id: conn.id, ok: res.ok, status: res.status });
    }
    const pruned = await aiCache.pruneExpired();
    return {
      status: 'completed',
      result: { dbHealthy: health.ok, checkedProviders: results.length, prunedCacheEntries: pruned },
    };
  });

  orchestrator.registerTaskHandler('system.daily_reset', async () => {
    await orchestrator.resetDailyCounters();
    const prunedCache = await aiCache.pruneExpired();
    const prunedLogs = await logger.pruneOldLogs({ maxRows: 5000, maxAgeDays: 30 });
    const prunedQueue = await taskQueue.pruneHistory({ maxAgeDays: 30 });
    await agentMemory.pruneExpired();
    return {
      status: 'completed',
      result: {
        reset: true,
        prunedCacheEntries: prunedCache,
        prunedActivityLogs: prunedLogs,
        prunedTasks: prunedQueue.prunedTasks,
        prunedAttempts: prunedQueue.prunedAttempts,
      },
    };
  });

  orchestrator.registerTaskHandler('system.db_backup', async () => {
    const backup = await dbCtx.createBackup(backupDir);
    return { status: 'completed', result: backup };
  });

  orchestrator.registerTaskHandler('leads.recalculate_all', async () => {
    const res = await leadScorer.recalculateAll();
    return { status: 'completed', result: res };
  });

  orchestrator.registerTaskHandler('audit.website', async (ctx) => {
    return taskPipeline.executePlannedTask(ctx);
  });

  // Register structured checkpointed execution plans on the 4-stage pipeline
  taskPipeline.planner.registerPlan('audit.website', (ctx) => {
    const businessId = String(ctx.task.payload.businessId ?? '');
    if (!businessId) throw new Error('audit.website task requires payload.businessId');
    const allowLocalhost = Boolean(ctx.task.payload.allowLocalhost);
    return {
      planId: `audit:${businessId}`,
      taskType: 'audit.website',
      requiresNetwork: !allowLocalhost,
      platformCheck: { platform: 'public_web', operation: 'public_website_audit' },
      steps: [
        {
          name: 'execute_website_audit',
          requiresNetwork: !allowLocalhost,
          execute: async () => {
            const audit = await websiteAuditor.auditBusinessWebsite(businessId, {
              allowLocalhost,
            });
            return {
              auditId: audit.id,
              status: audit.status,
              hasHttps: audit.hasHttps,
              hasMobileViewport: audit.hasMobileViewport,
            };
          },
          verify: (out) => ({
            valid: typeof out.auditId === 'string' && out.auditId.length > 0,
            reason: 'Audit record ID missing after execution',
          }),
        },
        {
          name: 'refresh_lead_score',
          execute: async () => {
            const lead = await leadScorer.scoreBusiness(businessId);
            return { leadScore: lead.score, leadStage: lead.stage };
          },
          verify: (out) => ({
            valid: typeof out.leadScore === 'number' && out.leadScore >= 0 && out.leadScore <= 100,
            reason: 'Lead score out of valid 0-100 range',
          }),
        },
      ],
    };
  });

  // Social action pipeline handler demonstrating explicit capability validation & auth checks
  orchestrator.registerTaskHandler('social.execute_action', async (ctx) => {
    return taskPipeline.executePlannedTask(ctx);
  });

  taskPipeline.planner.registerPlan('social.execute_action', (ctx) => {
    const platform = String(ctx.task.payload.platform ?? 'instagram') as
      | 'instagram'
      | 'tiktok'
      | 'facebook'
      | 'linkedin';
    const operation = String(ctx.task.payload.operation ?? 'publish_own_post') as
      | 'publish_own_post'
      | 'read_own_insights'
      | 'auto_follow'
      | 'automated_third_party_comment'
      | 'automated_third_party_like'
      | 'draft_comment_user_assisted';
    const actionKey = ctx.task.payload.actionDedupeKey
      ? String(ctx.task.payload.actionDedupeKey)
      : undefined;

    return {
      planId: `social:${platform}:${operation}`,
      taskType: 'social.execute_action',
      requiresNetwork: operation !== 'draft_comment_user_assisted',
      actionDedupeKey: actionKey,
      actionType: `social.${operation}`,
      platformCheck: { platform, operation },
      steps: [
        {
          name: 'perform_verified_social_step',
          execute: async () => ({
            platform,
            operation,
            executed: true,
          }),
        },
      ],
    };
  });

  orchestrator.registerTaskHandler('audit.batch_pending', async ({ signal }) => {
    const allBiz = await businessDiscovery.listBusinesses();
    const unaudited = allBiz.filter((b) => b.websiteUrl && !b.latestAudit).slice(0, 5);
    let audited = 0;
    for (const biz of unaudited) {
      if (signal.aborted) break;
      await websiteAuditor.auditBusinessWebsite(biz.id).catch((err) => {
        logger.warn('website-audit', `Batch audit failed for ${biz.name}: ${String(err)}`);
      });
      audited += 1;
    }
    return { status: 'completed', result: { audited, candidates: unaudited.length } };
  });

  orchestrator.registerTaskHandler('ai.router_prompt', async ({ task, assignedConnectionId }) => {
    const prompt = String(task.payload.prompt ?? '').trim();
    if (!prompt) throw new Error('ai.router_prompt requires payload.prompt');
    const rawCat = String(task.payload.category ?? 'general_agent_tasks');
    const category: AITaskCategory = (AI_TASK_CATEGORIES as readonly string[]).includes(rawCat)
      ? (rawCat as AITaskCategory)
      : 'general_agent_tasks';
    const routed = await aiRouter.route({
      category,
      prompt,
      systemPrompt: task.payload.systemPrompt ? String(task.payload.systemPrompt) : undefined,
      preferredConnectionId:
        (task.payload.preferredConnectionId as string | undefined) ??
        assignedConnectionId ??
        undefined,
      taskId: task.id,
    });
    if (!routed.success && routed.resolvedVia === 'postponed') {
      return {
        status: 'postponed',
        postponeUntilIso: routed.postponeUntilIso,
        reason: routed.reason,
      };
    }
    if (!routed.success) {
      throw new Error(routed.error ?? 'AI router failed');
    }
    return {
      status: 'completed',
      tokensUsed: routed.totalTokens ?? 0,
      result: {
        resolvedVia: routed.resolvedVia,
        modelId: routed.modelId,
        outputText: routed.outputText,
      },
    };
  });

  // Real discovery (diagnostics / scheduled): runs one genuine Overture slice from the active campaign.
  orchestrator.registerTaskHandler('discovery.sync', async ({ signal }) => {
    const camp = (await analytics.listCampaigns()).find((c) => c.status === 'active');
    if (!camp) {
      return {
        status: 'postponed',
        postponeUntilIso: new Date(Date.now() + 3600_000).toISOString(),
        reason: 'Skipped: no active campaign configured (open Campaigns and activate one).',
      };
    }
    const country = camp.targetCountries[0];
    const city = camp.targetCities[0];
    const industry = camp.targetIndustries[0];
    const r = await discoveryEngine.discoverIntoBusinesses({
      country,
      city,
      industry,
      limit: 10,
      campaignId: camp.id,
      localParquetPath: options.discoveryParquetPath,
      signal,
    });
    if (r.outcome === 'failed_source_unavailable') throw new Error(r.explanation);
    return { status: 'completed', result: { ...r } };
  });

  orchestrator.registerTaskHandler('engagement.refresh_queue', async () => {
    const drafts = await engagement.listDrafts();
    return { status: 'completed', result: { totalDrafts: drafts.length } };
  });

  orchestrator.registerTaskHandler('content.daily_brief', async ({ assignedConnectionId }) => {
    const snapshot = await analytics.getDashboardSnapshot();
    const routed = await aiRouter.route({
      category: 'daily_reporting',
      preferredConnectionId: assignedConnectionId ?? undefined,
      prompt: `Summarize today's freelance client acquisition metrics in 2 concise sentences: ${snapshot.businessesDiscovered} businesses, ${snapshot.qualifiedLeads} qualified leads, ${snapshot.completedTasks} completed tasks.`,
      deterministicHandler: () =>
        `Pipeline snapshot: ${snapshot.businessesDiscovered} businesses discovered, ${snapshot.qualifiedLeads} qualified leads, and ${snapshot.completedTasks} background tasks completed.`,
    });
    return {
      status: 'completed',
      tokensUsed: routed.totalTokens ?? 0,
      result: { brief: routed.outputText, resolvedVia: routed.resolvedVia },
    };
  });

  orchestrator.registerTaskHandler('discovery.qualify_candidate', async (ctx) => {
    const candidate = ctx.task.payload.candidate as
      | import('./ai/free-intelligence-service').BusinessCandidateInput
      | undefined;
    if (!candidate) {
      throw new Error('discovery.qualify_candidate requires payload.candidate');
    }
    const res = await autonomousQualifier.qualifyCandidate(candidate);
    if (res.outcome === 'postponed') {
      return {
        status: 'postponed',
        postponeUntilIso: res.postponeUntilIso,
        reason: res.reason,
        result: { handle: res.handle, outcome: res.outcome },
      };
    }
    return {
      status: 'completed',
      result: {
        handle: res.handle,
        outcome: res.outcome,
        reason: res.reason,
        businessId: res.business?.id ?? null,
      },
    };
  });

  orchestrator.registerTaskHandler('analytics.daily_summary', async () => {
    const snapshot = await analytics.getDashboardSnapshot();
    await analytics.recordEvent('daily_summary', {
      numericValue: snapshot.qualifiedLeads,
      payload: {
        businessesDiscovered: snapshot.businessesDiscovered,
        qualifiedLeads: snapshot.qualifiedLeads,
        completedTasks: snapshot.completedTasks,
        aiTokensToday: snapshot.aiTokensToday,
      },
    });
    return {
      status: 'completed',
      result: {
        businesses: snapshot.businessesDiscovered,
        qualifiedLeads: snapshot.qualifiedLeads,
        aiTokensToday: snapshot.aiTokensToday,
      },
    };
  });

  const searchProviders = new DiscoverySearchProviderRouter(dbCtx, secretStore, logger);
  const socialDiscovery = new SocialFirstDiscoveryService(dbCtx, businessDiscovery, logger, undefined, searchProviders);
  const websiteQuality = new WebsiteQualityEngine(
    dbCtx,
    browserManager,
    logger,
    path.join(options.dataDir, 'screenshots')
  );
  const socialQualifier = new SocialLeadQualifierAndCrmService(dbCtx, logger);
  const browserConnections = new BrowserConnectionService(dbCtx, options.dataDir, logger, settings);
  const relationships = new RelationshipEngagementService(dbCtx, aiRouter, logger, {
    browserConnections,
    searchProviders,
  });

  const workSession = new WorkSessionService({
    dbCtx,
    logger,
    discoveryEngine,
    socialDiscovery,
    businessService: businessDiscovery,
    websiteAuditor,
    websiteQuality,
    leadScorer,
    socialQualifier,
    relationships,
    aiRegistry,
    aiRouter,
    resourceMonitor,
    analytics,
    localParquetPath: options.discoveryParquetPath,
  });

  await aiAuth.reconcileOnStartup();
  aiAuth.startUsageMonitor();
  await searchProviders.initialize();
  // Recover interrupted sessions BEFORE orchestrator recovery so session tasks are not requeued blindly.
  await workSession.recoverOnStartup();
  await orchestrator.initialize();
  if (options.seedDefaultCampaign ?? !isTest) {
    await analytics.ensureDefaultCampaign();
  }
  await scheduler.initialize();
  await socialAccounts.initialize();

  const unifiedInbox = new UnifiedInboxService(dbCtx, zernio, aiRouter, logger, metaInstagram);
  const dataManagement = new DataManagementService(dbCtx, options.dataDir, backupDir, logger, {
    stopActiveWork: async () => {
      await workSession.endDay().catch(() => undefined);
      await orchestrator.stop().catch(() => undefined);
    },
    closeBrowsers: async () => {
      await browserManager.shutdown().catch(() => undefined);
      await browserConnections.shutdown().catch(() => undefined);
    },
    pauseInboxPoller: () => {
      void unifiedInbox.shutdown();
    },
    reinitializeDefaults: async () => {
      await searchProviders.initialize();
      await socialAccounts.initialize();
      await unifiedInbox.initialize();
    },
  });

  const runtime: AppRuntime = {
    dataDir: options.dataDir,
    backupDir,
    dbCtx,
    logger,
    secretStore,
    settings,
    aiRegistry,
    aiAuth,
    aiCache,
    aiUsage,
    aiRouter,
    freeIntelligence,
    autonomousQualifier,
    discoveryEngine,
    taskQueue,
    orchestrator,
    scheduler,
    browserManager,
    businessDiscovery,
    websiteAuditor,
    leadScorer,
    socialAccounts,
    zernio,
    metaInstagram,
    metaInstagramFeatures,
    engagement,
    analytics,
    agentMemory,
    platformCapabilities,
    resourceMonitor,
    reliabilityMetrics,
    taskPipeline,
    watchdog,
    supervisor,
    workSession,
    workHistory: new WorkHistoryService(dbCtx, options.dataDir),
    unifiedInbox,
    browserConnections,
    relationships,
    dataManagement,
    socialDiscovery,
    searchProviders,
    websiteQuality,
    socialQualifier,
    internalApi: null as unknown as InternalApiServer,
    shutdown: async () => {
      logger.info('system', 'Graceful shutdown initiated');
      supervisor.stop();
      scheduler.stop();
      await workSession.shutdown();
      metaInstagramFeatures.stopSchedulerPoller();
      await runtime.unifiedInbox.shutdown();
      await runtime.browserConnections.shutdown();
      await orchestrator.stop();
      await aiAuth.shutdown();
      await runtime.internalApi.stop();
      await browserManager.shutdown();
      await watchdog.stop();
      await logger.flush();
      await dbCtx.close();
    },
  };

  runtime.internalApi = createInternalApiServer(runtime);
  metaInstagram.setLocalServerControls({
    getLocalServerStatus: () => ({
      running: Boolean(runtime.internalApi.address),
      port: runtime.internalApi.port,
      address: runtime.internalApi.address,
    }),
    restartLocalServer: (newPort: number) => runtime.internalApi.restart(newPort),
  });

  const currentSettings = await settings.getAll();
  if ((options.startInternalApi ?? true) && currentSettings.internalApiEnabled) {
    await runtime.internalApi.start(currentSettings.internalApiPort);
  }

  if (options.enableWatchdog ?? false) {
    watchdog.start();
  }
  supervisor.start();
  await runtime.unifiedInbox.initialize().catch(() => undefined);
  // Operational work is NEVER started on launch. The maintenance orchestrator/scheduler only run
  // when explicitly enabled (diagnostics) or when a test requests it.
  if (options.autoStartOrchestrator ?? false) {
    scheduler.start();
    await orchestrator.start();
  }

  logger.info('system', 'Workspace ready. PostgreSQL database and encrypted storage active. No work running until Start Day.', {
    database: dbCtx.dbPath,
    legacySqliteImport: legacyMigration ? (legacyMigration.skipped ? 'already_imported' : 'imported') : 'none',
    secretBackend: secretStore.backendName,
  });

  return runtime;
}
