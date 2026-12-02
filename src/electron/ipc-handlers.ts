import { clipboard, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { validateOutboundUrl } from '../core/security/url-guard';
import { buildPlatformCapabilityMatrix } from '../core/social/capability-matrix';
import { CRM_PIPELINE_STAGES } from '../core/scoring/social-lead-qualifier';
import { AI_PROVIDER_TYPES } from '../shared/constants/domain';
import { IPC_CHANNELS } from '../shared/ipc';
import {
  createAIConnectionSchema,
  updateAIConnectionSchema,
  startAuthSchema,
  completeAuthSchema,
  routerTestSchema,
  createTaskSchema,
  createBusinessSchema,
  importCsvBusinessesSchema,
  updateSettingsSchema,
  updateAgentSchema,
  createScheduledJobSchema,
  createCampaignSchema,
  campaignConfigSchema,
  createEngagementDraftSchema,
  upsertSocialAccountSchema,
} from '../shared/schemas';
import type { AppRuntime } from '../core/container';

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const frameUrl = event.senderFrame?.url ?? '';
  if (!frameUrl) return false;
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl && frameUrl.startsWith(devUrl)) return true;
  return frameUrl.startsWith('file://');
}

function handleSafe<TArgs extends unknown[], TResult>(
  channel: string,
  fn: (...args: TArgs) => Promise<TResult> | TResult
) {
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isTrustedSender(event)) {
      throw new Error(`Blocked IPC request from untrusted frame on channel "${channel}"`);
    }
    try {
      return await fn(...(args as TArgs));
    } catch (err) {
      const message =
        err instanceof z.ZodError
          ? err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
          : err instanceof Error
            ? err.message
            : String(err);
      throw new Error(message);
    }
  });
}

export function registerIpcHandlers(
  runtime: AppRuntime,
  getWindow: () => BrowserWindow | null,
  requestQuit: () => void
): void {
  // Window controls
  handleSafe(IPC_CHANNELS.WINDOW_MINIMIZE, () => {
    getWindow()?.minimize();
  });
  handleSafe(IPC_CHANNELS.WINDOW_MAXIMIZE, () => {
    const win = getWindow();
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  handleSafe(IPC_CHANNELS.WINDOW_CLOSE, () => {
    getWindow()?.close();
  });
  handleSafe(IPC_CHANNELS.WINDOW_QUIT, () => {
    requestQuit();
  });
  handleSafe(IPC_CHANNELS.WINDOW_IS_MAXIMIZED, () => {
    return getWindow()?.isMaximized() ?? false;
  });
  handleSafe(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, async (rawUrl: unknown) => {
    const url = z.string().url().parse(rawUrl);
    const check = validateOutboundUrl(url, { allowLocalhost: true });
    if (!check.valid || !check.normalizedUrl) {
      throw new Error(`Blocked unsafe external URL: ${check.reason}`);
    }
    await shell.openExternal(check.normalizedUrl);
  });

  // Dashboard & System
  handleSafe(IPC_CHANNELS.DASHBOARD_GET, () => runtime.analytics.getDashboardSnapshot());
  handleSafe(IPC_CHANNELS.SYSTEM_BACKUP_DB, () => runtime.supervisor.runAutomatedBackup());
  handleSafe(IPC_CHANNELS.SYSTEM_DB_HEALTH, () => runtime.dbCtx.checkHealth());
  handleSafe(IPC_CHANNELS.DB_TEST_CONNECTION, () => runtime.dbCtx.testConnection());

  // Daily work session lifecycle (Start Day / Pause / Break / Resume / End Day)
  handleSafe(IPC_CHANNELS.SESSION_GET, () => runtime.workSession.getSnapshot());
  handleSafe(IPC_CHANNELS.SESSION_START, () => runtime.workSession.start());
  handleSafe(IPC_CHANNELS.SESSION_PAUSE, () => runtime.workSession.pause());
  handleSafe(IPC_CHANNELS.SESSION_RESUME, () => runtime.workSession.resume());
  handleSafe(IPC_CHANNELS.SESSION_BREAK, (minutes?: unknown) =>
    runtime.workSession.takeBreak(z.number().int().min(1).max(240).optional().parse(minutes ?? undefined))
  );
  handleSafe(IPC_CHANNELS.SESSION_END, () => runtime.workSession.endDay());
  handleSafe(IPC_CHANNELS.SESSION_EMERGENCY_STOP, async () => {
    await runtime.supervisor.triggerEmergencyStop();
    return runtime.workSession.emergencyStop();
  });
  handleSafe(IPC_CHANNELS.SESSION_ACK_EMERGENCY, async () => {
    await runtime.orchestrator.stop();
    return runtime.workSession.acknowledgeEmergencyStop();
  });
  handleSafe(IPC_CHANNELS.SESSION_NEW, () => runtime.workSession.startNewSession());
  handleSafe(IPC_CHANNELS.SESSION_CONFIG_GET, () => runtime.workSession.getConfig());
  handleSafe(IPC_CHANNELS.SESSION_CONFIG_UPDATE, (patch: unknown) =>
    runtime.workSession.updateConfig(
      z.record(z.string(), z.union([z.number(), z.boolean()])).parse(patch)
    )
  );
  handleSafe(IPC_CHANNELS.SOCIAL_LEADS_LIST, () => runtime.socialQualifier.listSocialLeads());
  handleSafe(IPC_CHANNELS.SOCIAL_LEAD_DETAIL, (businessId: unknown) =>
    runtime.socialQualifier.getBusinessDetail(z.string().min(1).parse(businessId))
  );
  handleSafe(IPC_CHANNELS.SOCIAL_CRM_UPDATE_STAGE, (leadId: unknown, crmStage: unknown, notes?: unknown) =>
    runtime.socialQualifier.updateCrmStage(
      z.string().min(1).parse(leadId),
      z.enum(CRM_PIPELINE_STAGES).parse(crmStage),
      z.string().max(1000).nullable().optional().parse(notes)
    )
  );
  handleSafe(IPC_CHANNELS.WEBSITE_INVESTIGATE, async (businessId: unknown) => {
    const id = z.string().min(1).parse(businessId);
    const inv = await runtime.websiteQuality.investigateBusiness(id, { captureScreenshots: true });
    await runtime.socialQualifier.qualifyBusiness(id);
    return inv;
  });
  handleSafe(IPC_CHANNELS.SOCIAL_CAPABILITY_MATRIX, async () =>
    buildPlatformCapabilityMatrix(await runtime.socialAccounts.list())
  );
  handleSafe(IPC_CHANNELS.SESSION_REPORTS_LIST, (limit?: unknown) =>
    runtime.workSession.listReports(z.number().int().min(1).max(200).optional().parse(limit ?? undefined))
  );
  handleSafe(IPC_CHANNELS.CAMPAIGNS_UPDATE, (id: unknown, patch: unknown) =>
    runtime.analytics.updateCampaign(
      z.string().min(1).parse(id),
      z
        .object({
          name: z.string().trim().min(1).max(120).optional(),
          objective: z.string().max(300).nullable().optional(),
          description: z.string().max(1000).nullable().optional(),
          instagramEnabled: z.boolean().optional(),
          tiktokEnabled: z.boolean().optional(),
          instagramDailyTarget: z.number().int().min(0).max(200).optional(),
          tiktokDailyTarget: z.number().int().min(0).max(200).optional(),
          targetCountries: z.array(z.string().min(2)).min(1).optional(),
          targetIndustries: z.array(z.string().min(1)).min(1).optional(),
          targetCities: z.array(z.string().min(1)).optional(),
          config: campaignConfigSchema,
          dailyLeadTarget: z.number().int().min(1).max(1000).optional(),
          timezone: z.string().min(1).max(80).optional(),
        })
        .parse(patch)
    )
  );
  handleSafe(IPC_CHANNELS.CAMPAIGNS_ANALYTICS, (campaignId: unknown) =>
    runtime.analytics.getCampaignAnalytics(z.string().min(1).parse(campaignId))
  );
  handleSafe(IPC_CHANNELS.SEARCH_PROVIDERS_LIST, () => runtime.searchProviders.listProviders());
  handleSafe(IPC_CHANNELS.SEARCH_PROVIDERS_CONFIGURE, (input: unknown) =>
    runtime.searchProviders.configureProvider(
      z
        .object({
          id: z.enum(['exa_lite', 'tavily_basic']),
          apiKey: z.string().max(300).optional(),
          enabled: z.boolean().optional(),
          priority: z.number().int().min(1).max(10).optional(),
          preferredPlatform: z.enum(['all', 'instagram', 'tiktok']).optional(),
          dailyBudget: z.number().int().min(1).max(1000).optional(),
          monthlyBudget: z.number().int().min(1).max(10000).optional(),
        })
        .parse(input)
    )
  );
  handleSafe(IPC_CHANNELS.SEARCH_PROVIDERS_TEST_CONN, (id: unknown) =>
    runtime.searchProviders.testConnection(z.enum(['exa_lite', 'tavily_basic']).parse(id))
  );
  handleSafe(IPC_CHANNELS.SEARCH_PROVIDERS_TEST_SEARCH, (input: unknown) =>
    runtime.searchProviders.testSearch(
      z
        .object({
          id: z.enum(['exa_lite', 'tavily_basic']),
          query: z.string().trim().min(2).max(300),
          platform: z.enum(['instagram', 'tiktok']),
          maxResults: z.number().int().min(1).max(20).optional(),
        })
        .parse(input)
    )
  );
  handleSafe(IPC_CHANNELS.SYSTEM_DIAGNOSTICS, () => runtime.supervisor.getDiagnostics());

  // Settings
  handleSafe(IPC_CHANNELS.SETTINGS_GET, () => runtime.settings.getAll());
  handleSafe(IPC_CHANNELS.SETTINGS_UPDATE, (input: unknown) => {
    const parsed = updateSettingsSchema.parse(input);
    return runtime.settings.update(parsed);
  });

  // Orchestrator controls
  handleSafe(IPC_CHANNELS.ORCHESTRATOR_START, () => runtime.orchestrator.start());
  handleSafe(IPC_CHANNELS.ORCHESTRATOR_PAUSE, () => runtime.orchestrator.pause());
  handleSafe(IPC_CHANNELS.ORCHESTRATOR_STOP, () => runtime.orchestrator.stop());
  handleSafe(IPC_CHANNELS.ORCHESTRATOR_EMERGENCY_STOP, async () => {
    await runtime.supervisor.triggerEmergencyStop();
    return { mode: runtime.orchestrator.getMode() };
  });

  // Agents
  handleSafe(IPC_CHANNELS.AGENTS_LIST, () => runtime.orchestrator.listAgents());
  handleSafe(IPC_CHANNELS.AGENTS_UPDATE, (input: unknown) =>
    runtime.orchestrator.updateAgent(updateAgentSchema.parse(input))
  );
  handleSafe(IPC_CHANNELS.AGENTS_TRIGGER, (agentId: unknown) =>
    runtime.orchestrator.triggerAgentNow(z.string().min(1).parse(agentId))
  );

  // AI Connections & Router
  handleSafe(IPC_CHANNELS.AI_CONNECTIONS_LIST, () => runtime.aiRegistry.listConnections());
  handleSafe(IPC_CHANNELS.AI_CONNECTIONS_CREATE, (input: unknown) =>
    runtime.aiRegistry.createConnection(createAIConnectionSchema.parse(input))
  );
  handleSafe(IPC_CHANNELS.AI_CONNECTIONS_UPDATE, (input: unknown) =>
    runtime.aiRegistry.updateConnection(updateAIConnectionSchema.parse(input))
  );
  handleSafe(IPC_CHANNELS.AI_CONNECTIONS_DELETE, (id: unknown) =>
    runtime.aiRegistry.deleteConnection(z.string().min(1).parse(id))
  );
  handleSafe(IPC_CHANNELS.AI_CONNECTIONS_TEST, (id: unknown) =>
    runtime.aiRegistry.testConnection(z.string().min(1).parse(id))
  );
  handleSafe(IPC_CHANNELS.AI_CONNECTIONS_REFRESH_MODELS, (id: unknown) =>
    runtime.aiRegistry.refreshModels(z.string().min(1).parse(id))
  );
  handleSafe(IPC_CHANNELS.AI_CLI_DISCOVER, (providerType: unknown, customPath?: unknown) =>
    runtime.aiRegistry.discoverCli(
      z.enum(AI_PROVIDER_TYPES).parse(providerType),
      z.string().max(500).optional().nullable().parse(customPath)
    )
  );
  handleSafe(IPC_CHANNELS.AI_AUTH_DETECT_RUNTIME, (providerType: unknown, customPath?: unknown) =>
    runtime.aiAuth.detectRuntime(
      z.enum(AI_PROVIDER_TYPES).parse(providerType),
      z.string().max(500).optional().nullable().parse(customPath)
    )
  );
  handleSafe(IPC_CHANNELS.AI_AUTH_CHECK, (providerType: unknown, connectionId?: unknown) =>
    runtime.aiAuth.checkAuthentication(
      z.enum(AI_PROVIDER_TYPES).parse(providerType),
      z.string().min(1).optional().nullable().parse(connectionId)
    )
  );
  handleSafe(IPC_CHANNELS.AI_AUTH_START, (input: unknown) =>
    runtime.aiAuth.startAuthentication(startAuthSchema.parse(input))
  );
  handleSafe(IPC_CHANNELS.AI_AUTH_FLOW_STATUS, (flowId: unknown) =>
    runtime.aiAuth.getAuthFlowStatus(z.string().min(1).parse(flowId))
  );
  handleSafe(IPC_CHANNELS.AI_AUTH_LIST_ACTIVE_FLOWS, () =>
    runtime.aiAuth.listActiveAuthFlows()
  );
  handleSafe(IPC_CHANNELS.AI_AUTH_COMPLETE, (input: unknown) =>
    runtime.aiAuth.completeAuthentication(completeAuthSchema.parse(input))
  );
  handleSafe(IPC_CHANNELS.AI_AUTH_CANCEL, (flowId: unknown) =>
    runtime.aiAuth.cancelAuthentication(z.string().min(1).parse(flowId))
  );
  handleSafe(IPC_CHANNELS.AI_AUTH_SWITCH_ACCOUNT, (connectionId: unknown) =>
    runtime.aiAuth.switchAccount(z.string().min(1).parse(connectionId))
  );
  handleSafe(IPC_CHANNELS.AI_AUTH_DISCONNECT_ACCOUNT, (connectionId: unknown) =>
    runtime.aiAuth.disconnectAccount(z.string().min(1).parse(connectionId))
  );
  handleSafe(IPC_CHANNELS.AI_AUTH_VERIFY_CONNECTION, (connectionId: unknown) =>
    runtime.aiAuth.verifyConnection(z.string().min(1).parse(connectionId))
  );
  handleSafe(IPC_CHANNELS.AI_AUTH_ADOPT_EXISTING, (providerType: unknown) =>
    runtime.aiAuth.adoptExistingSession(z.enum(AI_PROVIDER_TYPES).parse(providerType))
  );
  handleSafe(IPC_CHANNELS.AI_AUTH_GET_USAGE, (connectionId: unknown) =>
    runtime.aiAuth.getProviderUsage(z.string().min(1).parse(connectionId))
  );
  handleSafe(IPC_CHANNELS.AI_AUTH_REFRESH_USAGE, (connectionId: unknown) =>
    runtime.aiAuth.refreshProviderUsage(z.string().min(1).parse(connectionId))
  );
  handleSafe(IPC_CHANNELS.AI_ROUTER_TEST, (input: unknown) => {
    const parsed = routerTestSchema.parse(input);
    return runtime.aiRouter.route({
      category: parsed.category,
      prompt: parsed.prompt,
      systemPrompt: parsed.systemPrompt,
      preferredConnectionId: parsed.preferredConnectionId,
      allowPremium: parsed.allowPremium,
      requireStructuredJson: parsed.requireStructuredJson,
      maxOutputTokens: parsed.maxOutputTokens,
    });
  });
  handleSafe(IPC_CHANNELS.AI_ROUTER_CANCEL, (requestId: unknown) => ({
    cancelled: runtime.aiRouter.cancelActiveRequest(z.string().min(1).parse(requestId)),
  }));
  handleSafe(IPC_CHANNELS.AI_USAGE_SUMMARY, () => runtime.aiUsage.getSummary());

  // Task Queue
  handleSafe(IPC_CHANNELS.TASKS_LIST, (filters?: unknown) => {
    const parsed = z
      .object({
        status: z.string().max(40).optional(),
        limit: z.number().int().min(1).max(500).optional(),
      })
      .optional()
      .parse(filters);
    return runtime.taskQueue.list(parsed);
  });
  handleSafe(IPC_CHANNELS.TASKS_CREATE, async (input: unknown) => {
    const { task } = await runtime.taskQueue.enqueue(createTaskSchema.parse(input));
    if (runtime.orchestrator.getMode() === 'running') {
      void runtime.orchestrator.tick();
    }
    return task;
  });
  handleSafe(IPC_CHANNELS.TASKS_CANCEL, (id: unknown) =>
    runtime.taskQueue.cancelTask(z.string().min(1).parse(id))
  );
  handleSafe(IPC_CHANNELS.TASKS_RETRY, async (id: unknown) => {
    const task = await runtime.taskQueue.retryTaskManually(z.string().min(1).parse(id));
    if (runtime.orchestrator.getMode() === 'running') {
      void runtime.orchestrator.tick();
    }
    return task;
  });

  // Scheduler
  handleSafe(IPC_CHANNELS.SCHEDULER_LIST, () => runtime.scheduler.list());
  handleSafe(IPC_CHANNELS.SCHEDULER_CREATE, (input: unknown) =>
    runtime.scheduler.create(createScheduledJobSchema.parse(input))
  );
  handleSafe(IPC_CHANNELS.SCHEDULER_TOGGLE, (id: unknown, enabled: unknown) =>
    runtime.scheduler.toggle(z.string().min(1).parse(id), z.boolean().parse(enabled))
  );
  handleSafe(IPC_CHANNELS.SCHEDULER_DELETE, (id: unknown) =>
    runtime.scheduler.delete(z.string().min(1).parse(id))
  );

  // Autonomous Discovery Engine
  handleSafe(IPC_CHANNELS.DISCOVERY_GET_SNAPSHOT, () => runtime.discoveryEngine.getSnapshot());
  handleSafe(IPC_CHANNELS.DISCOVERY_UPDATE_CONFIG, (patch: unknown) => {
    const parsed = z
      .object({
        campaignName: z.string().max(120).optional(),
        targetCountries: z.array(z.string().max(10)).optional(),
        targetCities: z.array(z.string().max(80)).optional(),
        industries: z.array(z.string().max(80)).optional(),
        minFollowerCount: z.number().int().min(0).max(1000000).optional(),
        dailyTargetInstagram: z.number().int().min(1).max(500).optional(),
        dailyTargetTikTok: z.number().int().min(1).max(500).optional(),
        maxInactiveDays: z.number().int().min(1).max(365).optional(),
        requireNoWebsite: z.boolean().optional(),
        excludedBusinesses: z.array(z.string().max(120)).optional(),
      })
      .parse(patch);
    return runtime.discoveryEngine.updateCampaignConfig(parsed);
  });
  handleSafe(IPC_CHANNELS.DISCOVERY_RUN_BATCH, (options: unknown) => {
    const parsed = z
      .object({
        country: z.string().max(10).optional(),
        city: z.string().max(80).optional(),
        industry: z.string().max(80).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      })
      .optional()
      .parse(options);
    return runtime.discoveryEngine.runIncrementalBatch(parsed ?? {});
  });
  handleSafe(IPC_CHANNELS.DISCOVERY_CANCEL, () => runtime.discoveryEngine.cancelActiveRun());

  // Businesses, Audits, Leads
  handleSafe(IPC_CHANNELS.BUSINESSES_LIST, (filters?: unknown) => {
    const parsed = z
      .object({
        search: z.string().max(200).optional(),
        country: z.string().max(40).optional(),
        industry: z.string().max(100).optional(),
        limit: z.number().int().min(1).max(2000).optional(),
        offset: z.number().int().min(0).optional(),
      })
      .optional()
      .parse(filters);
    return runtime.businessDiscovery.listBusinesses(parsed);
  });
  handleSafe(IPC_CHANNELS.BUSINESSES_CREATE, (input: unknown) =>
    runtime.businessDiscovery.createBusiness(createBusinessSchema.parse(input))
  );
  handleSafe(IPC_CHANNELS.BUSINESSES_IMPORT_CSV, (input: unknown) =>
    runtime.businessDiscovery.importCsv(importCsvBusinessesSchema.parse(input))
  );
  handleSafe(IPC_CHANNELS.BUSINESSES_DELETE, (id: unknown) =>
    runtime.businessDiscovery.deleteBusiness(z.string().min(1).parse(id))
  );
  handleSafe(IPC_CHANNELS.AUDITS_LIST, () => runtime.websiteAuditor.listAudits());
  handleSafe(IPC_CHANNELS.AUDITS_RUN, async (businessId: unknown, queue?: unknown) => {
    const id = z.string().min(1).parse(businessId);
    const shouldQueue = z.boolean().optional().parse(queue) ?? false;
    if (shouldQueue) {
      const { task } = await runtime.taskQueue.enqueue({
        taskType: 'audit.website',
        assignedAgent: 'website_audit',
        priority: 70,
        payload: { businessId: id },
        maxRetries: 2,
        timeoutMs: 45_000,
      });
      if (runtime.orchestrator.getMode() === 'running') void runtime.orchestrator.tick();
      return task;
    }
    return runtime.websiteAuditor.auditBusinessWebsite(id);
  });
  handleSafe(IPC_CHANNELS.LEADS_LIST, () => runtime.leadScorer.listLeads());
  handleSafe(IPC_CHANNELS.LEADS_RECALCULATE_ALL, () => runtime.leadScorer.recalculateAll());
  handleSafe(IPC_CHANNELS.LEADS_UPDATE_STAGE, (leadId: unknown, stage: unknown) => {
    const parsedStage = z
      .enum(['new', 'qualified', 'audited', 'engaged', 'contacted', 'archived'])
      .parse(stage);
    return runtime.leadScorer.updateStage(z.string().min(1).parse(leadId), parsedStage);
  });

  // Campaigns
  handleSafe(IPC_CHANNELS.CAMPAIGNS_LIST, () => runtime.analytics.listCampaigns());
  handleSafe(IPC_CHANNELS.CAMPAIGNS_CREATE, (input: unknown) =>
    runtime.analytics.createCampaign(createCampaignSchema.parse(input))
  );
  handleSafe(IPC_CHANNELS.CAMPAIGNS_UPDATE_STATUS, (id: unknown, status: unknown) =>
    runtime.analytics.updateCampaignStatus(
      z.string().min(1).parse(id),
      z.enum(['draft', 'active', 'paused', 'completed']).parse(status)
    )
  );

  // Engagement
  handleSafe(IPC_CHANNELS.ENGAGEMENT_LIST_DRAFTS, () => runtime.engagement.listDrafts());
  handleSafe(IPC_CHANNELS.ENGAGEMENT_CREATE_DRAFT, (input: unknown) =>
    runtime.engagement.createDraft(createEngagementDraftSchema.parse(input))
  );
  handleSafe(IPC_CHANNELS.ENGAGEMENT_UPDATE_STATUS, (id: unknown, status: unknown) =>
    runtime.engagement.updateDraftStatus(
      z.string().min(1).parse(id),
      z.enum(['draft', 'approved', 'user_completed', 'rejected']).parse(status)
    )
  );

  // Social Accounts
  handleSafe(IPC_CHANNELS.SOCIAL_ACCOUNTS_LIST, () => runtime.socialAccounts.list());
  handleSafe(IPC_CHANNELS.SOCIAL_ACCOUNTS_UPSERT, (input: unknown) =>
    runtime.socialAccounts.upsert(upsertSocialAccountSchema.parse(input))
  );
  handleSafe(IPC_CHANNELS.SOCIAL_ACCOUNTS_VERIFY, (id: unknown) =>
    runtime.socialAccounts.verify(z.string().min(1).parse(id))
  );
  handleSafe(IPC_CHANNELS.SOCIAL_ACCOUNTS_DISCONNECT, (id: unknown) =>
    runtime.socialAccounts.disconnect(z.string().min(1).parse(id))
  );

  // Zernio Social Integration
  handleSafe(IPC_CHANNELS.ZERNIO_GET_STATUS, () => runtime.zernio.getStatus());
  handleSafe(IPC_CHANNELS.ZERNIO_CONNECT, (apiKey: unknown) =>
    runtime.zernio.connect(z.string().min(1).max(512).parse(apiKey))
  );
  handleSafe(IPC_CHANNELS.ZERNIO_REFRESH, () => runtime.zernio.refresh());
  handleSafe(IPC_CHANNELS.ZERNIO_START_OAUTH, (input: unknown) => {
    const parsed = z
      .object({
        platform: z.enum(['instagram', 'tiktok', 'facebook', 'linkedin']),
        profileId: z.string().min(1).max(128).optional(),
        reconnectAccountId: z.string().min(1).max(128).optional(),
      })
      .parse(input);
    return runtime.zernio.startOAuthConnect(parsed);
  });
  handleSafe(IPC_CHANNELS.ZERNIO_DISCONNECT, () => runtime.zernio.disconnect());

  // Meta Official Instagram API with Unified Login (tokens stay strictly server-side)
  handleSafe(IPC_CHANNELS.META_IG_GET_STATUS, () => runtime.metaInstagram.getStatus());
  handleSafe(IPC_CHANNELS.META_IG_GET_SETTINGS, () => runtime.metaInstagram.getSettingsView());
  handleSafe(IPC_CHANNELS.META_IG_SAVE_SETTINGS, (input: unknown) => {
    const parsed = z
      .object({
        appId: z.string().trim().max(128).optional(),
        appSecret: z
          .string()
          .trim()
          .max(
            256,
            'Meta App Secret cannot exceed 256 characters. Copy the 32-character App Secret from Meta App Dashboard → App Settings → Basic (not an Access Token).'
          )
          .optional(),
        loginConfigId: z.string().trim().max(128).optional(),
        publicHostname: z.string().trim().max(255).optional(),
        redirectUri: z.string().trim().max(512).optional(),
        webhookVerifyToken: z.string().trim().max(256).optional(),
        graphApiVersion: z.string().trim().max(32).optional(),
        localServerPort: z.number().int().min(1024).max(65535).optional(),
      })
      .parse(input);
    return runtime.metaInstagram.saveSettings(parsed);
  });
  handleSafe(IPC_CHANNELS.META_IG_GENERATE_VERIFY_TOKEN, async () => {
    const res = await runtime.metaInstagram.generateWebhookVerifyToken();
    clipboard.writeText(res.verifyToken);
    return { masked: res.masked, copiedToClipboard: true };
  });
  handleSafe(IPC_CHANNELS.META_IG_COPY_VERIFY_TOKEN, async () => {
    const res = await runtime.metaInstagram.getWebhookVerifyTokenForCopy();
    if (!res.verifyToken) return { copied: false };
    clipboard.writeText(res.verifyToken);
    return { copied: true };
  });
  handleSafe(IPC_CHANNELS.META_IG_TEST_LOCAL_SERVER, () => runtime.metaInstagram.testLocalServer());
  handleSafe(IPC_CHANNELS.META_IG_TEST_PUBLIC_CALLBACK, () => runtime.metaInstagram.testPublicCallback());
  handleSafe(IPC_CHANNELS.META_IG_RESUBSCRIBE_WEBHOOKS, (instagramAccountId?: unknown) =>
    runtime.metaInstagram.resubscribeWebhooks({
      instagramAccountId: z.string().min(1).optional().parse(instagramAccountId),
    })
  );
  handleSafe(IPC_CHANNELS.META_IG_INSPECT_UPSTREAM, (instagramAccountId: unknown) =>
    runtime.metaInstagram.inspectUpstreamWebhookState(z.string().min(1).optional().parse(instagramAccountId))
  );
  handleSafe(IPC_CHANNELS.META_IG_START_OAUTH, () => runtime.metaInstagram.startOAuth());
  handleSafe(IPC_CHANNELS.META_IG_SELECT_ACCOUNT, (input: unknown) => {
    const parsed = z
      .object({
        selectionId: z.string().min(1),
        instagramAccountId: z.string().min(1),
      })
      .parse(input);
    return runtime.metaInstagram.completeAccountSelection(parsed);
  });
  handleSafe(IPC_CHANNELS.META_IG_VERIFY, (instagramAccountId: unknown) =>
    runtime.metaInstagram.verifyConnection({
      instagramAccountId: z.string().min(1).parse(instagramAccountId),
    })
  );
  handleSafe(IPC_CHANNELS.META_IG_DISCONNECT, (input: unknown) => {
    const parsed = z
      .object({
        instagramAccountId: z.string().min(1),
        deleteLocalData: z.boolean().optional(),
      })
      .parse(input);
    return runtime.metaInstagram.disconnectAccount(parsed);
  });
  handleSafe(IPC_CHANNELS.META_IG_GET_INSIGHTS, (input?: unknown) => {
    const parsed = z
      .object({
        instagramAccountId: z.string().min(1).optional(),
        period: z.enum(['day', 'week', 'days_28']).optional(),
      })
      .optional()
      .parse(input);
    return runtime.metaInstagram.getAccountInsights(parsed);
  });
  handleSafe(IPC_CHANNELS.META_IG_FEATURES_STATUS, () => runtime.metaInstagramFeatures.getFeatureAvailability());
  handleSafe(IPC_CHANNELS.META_IG_POSTS_LIST, () => runtime.metaInstagramFeatures.listScheduledPosts());
  handleSafe(IPC_CHANNELS.META_IG_POSTS_CREATE, (input: unknown) => {
    const parsed = z
      .object({
        mediaType: z.enum(['IMAGE', 'VIDEO', 'REELS', 'CAROUSEL', 'STORIES']),
        mediaUrls: z.array(z.string().min(1)).min(1).max(10),
        caption: z.string().max(2200).nullable().optional(),
        scheduledFor: z.string().nullable().optional(),
        publishNow: z.boolean().optional(),
      })
      .parse(input);
    return runtime.metaInstagramFeatures.createOrSchedulePost(parsed);
  });
  handleSafe(IPC_CHANNELS.META_IG_POSTS_EXECUTE, (id: unknown) =>
    runtime.metaInstagramFeatures.executeScheduledPost(z.string().min(1).parse(id))
  );
  handleSafe(IPC_CHANNELS.META_IG_POSTS_CANCEL, (id: unknown) =>
    runtime.metaInstagramFeatures.cancelScheduledPost(z.string().min(1).parse(id))
  );
  handleSafe(IPC_CHANNELS.META_IG_COMMENT_HIDE, (input: unknown) => {
    const parsed = z.object({ commentId: z.string().min(1), hide: z.boolean() }).parse(input);
    return runtime.metaInstagramFeatures.setCommentHidden(parsed);
  });
  handleSafe(IPC_CHANNELS.META_IG_COMMENT_DELETE, (commentId: unknown) =>
    runtime.metaInstagramFeatures.deleteComment({ commentId: z.string().min(1).parse(commentId) })
  );
  handleSafe(IPC_CHANNELS.META_IG_MENTIONS_LIST, (refresh?: unknown) =>
    runtime.metaInstagramFeatures.listMentions({ refresh: z.boolean().optional().parse(refresh) })
  );
  handleSafe(IPC_CHANNELS.META_IG_RULES_LIST, () => runtime.metaInstagramFeatures.listCommentDmRules());
  handleSafe(IPC_CHANNELS.META_IG_RULES_CREATE, (input: unknown) => {
    const parsed = z
      .object({
        name: z.string().min(1).max(120),
        mediaId: z.string().max(120).nullable().optional(),
        keyword: z.string().min(1).max(80),
        matchMode: z.enum(['contains', 'exact']).optional(),
        replyMessage: z.string().min(1).max(1000),
      })
      .parse(input);
    return runtime.metaInstagramFeatures.createCommentDmRule(parsed);
  });
  handleSafe(IPC_CHANNELS.META_IG_RULES_TOGGLE, (id: unknown, enabled: unknown) =>
    runtime.metaInstagramFeatures.toggleCommentDmRule(z.string().min(1).parse(id), z.boolean().parse(enabled))
  );
  handleSafe(IPC_CHANNELS.META_IG_RULES_DELETE, (id: unknown) =>
    runtime.metaInstagramFeatures.deleteCommentDmRule(z.string().min(1).parse(id))
  );
  handleSafe(IPC_CHANNELS.META_IG_DM_ELIGIBILITY, (input: unknown) => {
    const parsed = z
      .object({ recipientIgsid: z.string().min(1), lastInboundAt: z.string().nullable() })
      .parse(input);
    return runtime.metaInstagramFeatures.checkDmFollowUpEligibility(parsed);
  });
  handleSafe(IPC_CHANNELS.META_IG_FULL_ANALYTICS, (input?: unknown) => {
    const parsed = z
      .object({
        period: z.enum(['day', 'week', 'days_28']).optional(),
        demographicBreakdown: z.enum(['country', 'city', 'age', 'gender']).optional(),
      })
      .optional()
      .parse(input);
    return runtime.metaInstagramFeatures.getFullAnalytics(parsed);
  });
  handleSafe(IPC_CHANNELS.META_IG_BIZ_DISCOVERY, (username: unknown) =>
    runtime.metaInstagramFeatures.lookupBusinessDiscovery({ username: z.string().min(1).max(60).parse(username) })
  );
  handleSafe(IPC_CHANNELS.META_IG_BIZ_DISCOVERY_SAVE, (input: unknown) => {
    const parsed = z
      .object({
        leadId: z.string().min(1),
        profile: z.any(),
      })
      .parse(input);
    return runtime.metaInstagramFeatures.saveBusinessDiscoveryToLead(parsed);
  });
  handleSafe(IPC_CHANNELS.META_IG_HASHTAG_QUOTA, () => runtime.metaInstagramFeatures.getHashtagQuota());
  handleSafe(IPC_CHANNELS.META_IG_HASHTAG_SEARCH, (input: unknown) => {
    const parsed = z
      .object({ hashtag: z.string().min(1).max(60), tab: z.enum(['recent', 'top']).optional() })
      .parse(input);
    return runtime.metaInstagramFeatures.searchHashtag(parsed);
  });

  // Work History & Batch Exports
  handleSafe(IPC_CHANNELS.WORK_HISTORY_LIST, (limit?: unknown) =>
    runtime.workHistory.listBatches(z.number().int().min(1).max(200).optional().parse(limit))
  );
  handleSafe(IPC_CHANNELS.WORK_HISTORY_DETAIL, (sessionId: unknown) =>
    runtime.workHistory.getSessionDetail(z.string().min(1).parse(sessionId))
  );
  handleSafe(IPC_CHANNELS.WORK_HISTORY_EXPORT, (input: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1),
        format: z.enum(['csv', 'excel', 'json', 'pdf']),
        filter: z.enum(['all', 'instagram', 'tiktok', 'no_website', 'poor_website', 'qualified']).optional(),
      })
      .parse(input);
    return runtime.workHistory.exportBatch(parsed);
  });
  handleSafe(IPC_CHANNELS.WORK_HISTORY_DELETE_SESSION, (sessionId: unknown) =>
    runtime.workHistory.deleteSession(z.string().min(1).parse(sessionId))
  );
  handleSafe(IPC_CHANNELS.WORK_HISTORY_CLEAR_ALL, async () => {
    await runtime.workSession.endDay().catch(() => undefined);
    return runtime.workHistory.clearAllHistory();
  });

  // Unified Inbox, Zernio Communication & Business Knowledge Base
  handleSafe(IPC_CHANNELS.INBOX_OVERVIEW, () => runtime.unifiedInbox.getOverviewStats());
  handleSafe(IPC_CHANNELS.INBOX_LIST_CONVS, (filter?: unknown) => {
    const parsed = z.object({ tab: z.string().max(40).optional(), search: z.string().max(200).optional() }).optional().parse(filter);
    return runtime.unifiedInbox.listConversations(parsed);
  });
  handleSafe(IPC_CHANNELS.INBOX_GET_MESSAGES, (conversationId: unknown) =>
    runtime.unifiedInbox.getConversationMessages(z.string().min(1).parse(conversationId))
  );
  handleSafe(IPC_CHANNELS.INBOX_SEND_REPLY, (input: unknown) => {
    const parsed = z.object({
      conversationId: z.string().min(1),
      replyText: z.string().min(1).max(4000),
      replyToCommentId: z.string().optional(),
      retryMessageId: z.string().optional(),
    }).parse(input);
    return runtime.unifiedInbox.sendReply(parsed);
  });
  handleSafe(IPC_CHANNELS.INBOX_UPDATE_CONV, (id: unknown, patch: unknown) =>
    runtime.unifiedInbox.updateConversation(z.string().min(1).parse(id), z.record(z.string(), z.unknown()).parse(patch) as never)
  );
  handleSafe(IPC_CHANNELS.INBOX_DELETE_CONV, (id: unknown, options?: unknown) => {
    const parsedOpts = z.object({ ignoreFutureMessages: z.boolean().optional() }).optional().parse(options);
    return runtime.unifiedInbox.deleteConversation(z.string().min(1).parse(id), parsedOpts);
  });
  handleSafe(IPC_CHANNELS.INBOX_REFRESH_IDENTITY, (conversationId: unknown) =>
    runtime.unifiedInbox.refreshConversationIdentity(z.string().min(1).parse(conversationId))
  );
  handleSafe(IPC_CHANNELS.INBOX_REGENERATE_DRAFT, (conversationId: unknown) =>
    runtime.unifiedInbox.regenerateDraft(z.string().min(1).parse(conversationId))
  );
  handleSafe(IPC_CHANNELS.INBOX_SYNC_ZERNIO, () => runtime.unifiedInbox.syncFromZernio());
  handleSafe(IPC_CHANNELS.INBOX_GET_PREFS, () => runtime.unifiedInbox.getPreferences());
  handleSafe(IPC_CHANNELS.INBOX_UPDATE_PREFS, (platform: unknown, patch: unknown) =>
    runtime.unifiedInbox.updatePreferences(
      z.enum(['instagram', 'tiktok']).parse(platform),
      z.record(z.string(), z.unknown()).parse(patch) as never
    )
  );
  handleSafe(IPC_CHANNELS.INBOX_SET_MONITORING, (enabled: unknown) =>
    runtime.unifiedInbox.setInboxMonitoring(z.boolean().parse(enabled))
  );
  handleSafe(IPC_CHANNELS.INBOX_GET_KB, () => runtime.unifiedInbox.getKnowledgeBase());
  handleSafe(IPC_CHANNELS.INBOX_UPDATE_KB, (patch: unknown) =>
    runtime.unifiedInbox.updateKnowledgeBase(z.record(z.string(), z.unknown()).parse(patch) as never)
  );

  // Push live inbox events to the renderer so new messages/replies appear immediately without manual refresh
  runtime.unifiedInbox.onEvent((ev) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.INBOX_EVENT, ev);
    }
  });

  // Browser Account Connections (Headed Official Login + Persistent Isolated Profiles)
  handleSafe(IPC_CHANNELS.BROWSER_CONN_LIST, () => runtime.browserConnections.listConnections());
  handleSafe(IPC_CHANNELS.BROWSER_CONN_CONNECT, (platform: unknown) =>
    runtime.browserConnections.connectPlatform(z.enum(['instagram', 'tiktok']).parse(platform))
  );
  handleSafe(IPC_CHANNELS.BROWSER_CONN_VERIFY, (platform: unknown) =>
    runtime.browserConnections.verifyConnection(z.enum(['instagram', 'tiktok']).parse(platform))
  );
  handleSafe(IPC_CHANNELS.BROWSER_CONN_OPEN_URL, (platform: unknown, url: unknown) =>
    runtime.browserConnections.openAssistedUrl(
      z.enum(['instagram', 'tiktok']).parse(platform),
      z.string().url().parse(url)
    )
  );
  handleSafe(IPC_CHANNELS.BROWSER_CONN_DISCONNECT, (platform: unknown) =>
    runtime.browserConnections.disconnectPlatform(z.enum(['instagram', 'tiktok']).parse(platform))
  );
  handleSafe(IPC_CHANNELS.BROWSER_CONN_DETECT, () => runtime.browserManager.detectBrowsers());
  handleSafe(IPC_CHANNELS.BROWSER_CONN_OPEN_VERIFY, (platform: unknown) =>
    runtime.browserConnections.openBrowserForVerification(z.enum(['instagram', 'tiktok']).parse(platform))
  );
  handleSafe(IPC_CHANNELS.BROWSER_CONN_VERIFY_RESUME, (platform: unknown) =>
    runtime.browserConnections.verifyAndResumePlatform(z.enum(['instagram', 'tiktok']).parse(platform))
  );

  // Engagement Queues & Relationship Pipeline
  handleSafe(IPC_CHANNELS.REL_QUEUE_LIST, (filter?: unknown) => {
    const parsed = z
      .object({
        platform: z.enum(['instagram', 'tiktok']).optional(),
        actionType: z.enum(['like', 'comment', 'outreach', 'profile_review']).optional(),
        status: z.string().max(30).optional(),
        workflowState: z.string().max(40).optional(),
      })
      .optional()
      .parse(filter);
    return runtime.relationships.listQueue(parsed);
  });
  handleSafe(IPC_CHANNELS.REL_QUEUE_CONFIRM, (id: unknown, editedText?: unknown, confirmationSource?: unknown) =>
    runtime.relationships.confirmQueueItem(
      z.string().min(1).parse(id),
      z.string().max(4000).optional().parse(editedText),
      z.enum(['platform_verified', 'user_confirmed', 'review_only']).optional().parse(confirmationSource)
    )
  );
  handleSafe(IPC_CHANNELS.REL_QUEUE_SKIP, (id: unknown) =>
    runtime.relationships.skipQueueItem(z.string().min(1).parse(id))
  );
  handleSafe(IPC_CHANNELS.REL_PREPARE_OUTREACH, (input: unknown) => {
    const parsed = z.object({ businessId: z.string().min(1), platform: z.enum(['instagram', 'tiktok']) }).parse(input);
    return runtime.relationships.prepareOutreachDraft(parsed);
  });
  handleSafe(IPC_CHANNELS.REL_LIST, (stage?: unknown) =>
    runtime.relationships.listRelationships(z.string().max(40).optional().parse(stage))
  );
  handleSafe(IPC_CHANNELS.REL_UPDATE_STAGE, (businessId: unknown, stage: unknown, reason?: unknown) =>
    runtime.relationships.updateRelationshipStage(
      z.string().min(1).parse(businessId),
      z.string().min(1).parse(stage) as never,
      z.string().max(500).optional().parse(reason)
    )
  );
  handleSafe(IPC_CHANNELS.REL_RECORD_SIGNAL, (businessId: unknown, signalType: unknown) =>
    runtime.relationships.recordStrongSignal(
      z.string().min(1).parse(businessId),
      z.enum(['reply', 'dm', 'interest']).parse(signalType)
    )
  );
  handleSafe(IPC_CHANNELS.REL_BACKFILL_QUEUE, (limit?: unknown) =>
    runtime.relationships.prepareQueueForQualifiedLeads(
      limit !== undefined ? z.number().int().min(1).max(100).parse(limit) : 20
    )
  );
  handleSafe(IPC_CHANNELS.REL_RESEARCH_BUSINESS, (input: unknown) => {
    const parsed = z
      .object({
        businessId: z.string().min(1),
        platform: z.enum(['instagram', 'tiktok']),
        forceRefresh: z.boolean().optional(),
      })
      .parse(input);
    return runtime.relationships.prepareEngagementForBusiness(parsed);
  });
  handleSafe(IPC_CHANNELS.REL_REGENERATE_COMMENT, (id: unknown) =>
    runtime.relationships.regenerateCommentForItem(z.string().min(1).parse(id))
  );

  // Data Management & Safe Workspace / Factory Reset
  handleSafe(IPC_CHANNELS.DATA_GET_OVERVIEW, () => runtime.dataManagement.getStorageOverview());
  handleSafe(IPC_CHANNELS.DATA_CLEAR_CACHES, () => runtime.dataManagement.clearTemporaryCaches());
  handleSafe(IPC_CHANNELS.DATA_DELETE_SELECTIVE, (categories: unknown, options?: unknown) => {
    const cats = z
      .array(
        z.enum([
          'businesses_and_leads',
          'engagement',
          'inbox',
          'work_history',
          'ai_memory',
          'screenshots_and_caches',
          'logs',
        ])
      )
      .parse(categories);
    const opts = options
      ? z.object({ inboxMode: z.enum(['start_fresh', 'reimport']).optional() }).parse(options)
      : undefined;
    return runtime.dataManagement.deleteSelective(cats, opts);
  });
  handleSafe(IPC_CHANNELS.DATA_CLEAR_WORKSPACE, (options: unknown) => {
    const opts = z.object({ inboxMode: z.enum(['start_fresh', 'reimport']) }).parse(options);
    return runtime.dataManagement.clearWorkspaceData(opts);
  });
  handleSafe(IPC_CHANNELS.DATA_FACTORY_RESET, (phrase: unknown) =>
    runtime.dataManagement.fullFactoryReset(z.string().min(1).parse(phrase))
  );

  // Logs
  handleSafe(IPC_CHANNELS.LOGS_LIST, (filters?: unknown) => {
    const parsed = z
      .object({
        level: z.string().max(20).optional(),
        category: z.string().max(60).optional(),
        limit: z.number().int().min(1).max(500).optional(),
      })
      .optional()
      .parse(filters);
    return runtime.logger.listActivityLogs(parsed);
  });
}
