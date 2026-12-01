import type {
  AIConnectionDTO,
  AIModelDTO,
  AIUsageSummaryDTO,
  ActivityLogDTO,
  AgentDTO,
  AppSettingsDTO,
  AuthFlowStatusDTO,
  BusinessDTO,
  CampaignDTO,
  CliDiscoveryResultDTO,
  DashboardSnapshotDTO,
  EngagementDraftDTO,
  LeadDTO,
  ProviderAuthCheckDTO,
  ProviderUsageSnapshotDTO,
  RouterTestResultDTO,
  RuntimeDetectionDTO,
  ScheduledJobDTO,
  SocialAccountDTO,
  SystemDiagnosticsSummaryDTO,
  TaskDTO,
  WebsiteAuditDTO,
  ZernioStatusDTO,
} from './types';
import type {
  CompleteAuthInput,
  CreateAIConnectionInput,
  CreateBusinessInput,
  CreateCampaignInput,
  CreateEngagementDraftInput,
  CreateScheduledJobInput,
  CreateTaskInput,
  ImportCsvBusinessesInput,
  RouterTestInput,
  StartAuthInput,
  UpdateAIConnectionInput,
  UpdateAgentInput,
  UpdateSettingsInput,
  UpsertSocialAccountInput,
} from './schemas';

export const IPC_CHANNELS = {
  // Window controls
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_NAVIGATE_HISTORY: 'window:navigate-history',
  WINDOW_MAXIMIZE: 'window:maximize',
  WINDOW_CLOSE: 'window:close',
  WINDOW_QUIT: 'window:quit',
  WINDOW_IS_MAXIMIZED: 'window:isMaximized',
  SHELL_OPEN_EXTERNAL: 'shell:openExternal',

  // Dashboard & System
  DASHBOARD_GET: 'dashboard:get',
  SYSTEM_BACKUP_DB: 'system:backupDb',
  SYSTEM_DB_HEALTH: 'system:dbHealth',
  SYSTEM_DIAGNOSTICS: 'system:diagnostics',

  // Settings
  SETTINGS_GET: 'settings:get',
  SETTINGS_UPDATE: 'settings:update',

  // Orchestrator
  ORCHESTRATOR_START: 'orchestrator:start',
  ORCHESTRATOR_PAUSE: 'orchestrator:pause',
  ORCHESTRATOR_STOP: 'orchestrator:stop',
  ORCHESTRATOR_EMERGENCY_STOP: 'orchestrator:emergencyStop',

  // Agents
  AGENTS_LIST: 'agents:list',
  AGENTS_UPDATE: 'agents:update',
  AGENTS_TRIGGER: 'agents:trigger',

  // AI Connections & Router
  AI_CONNECTIONS_LIST: 'ai:connections:list',
  AI_CONNECTIONS_CREATE: 'ai:connections:create',
  AI_CONNECTIONS_UPDATE: 'ai:connections:update',
  AI_CONNECTIONS_DELETE: 'ai:connections:delete',
  AI_CONNECTIONS_TEST: 'ai:connections:test',
  AI_CONNECTIONS_REFRESH_MODELS: 'ai:connections:refreshModels',
  AI_CLI_DISCOVER: 'ai:cli:discover',
  AI_AUTH_DETECT_RUNTIME: 'ai:auth:detectRuntime',
  AI_AUTH_CHECK: 'ai:auth:check',
  AI_AUTH_START: 'ai:auth:start',
  AI_AUTH_FLOW_STATUS: 'ai:auth:flowStatus',
  AI_AUTH_LIST_ACTIVE_FLOWS: 'ai:auth:listActiveFlows',
  AI_AUTH_COMPLETE: 'ai:auth:complete',
  AI_AUTH_CANCEL: 'ai:auth:cancel',
  AI_AUTH_SWITCH_ACCOUNT: 'ai:auth:switchAccount',
  AI_AUTH_DISCONNECT_ACCOUNT: 'ai:auth:disconnectAccount',
  AI_AUTH_VERIFY_CONNECTION: 'ai:auth:verifyConnection',
  AI_AUTH_ADOPT_EXISTING: 'ai:auth:adoptExisting',
  AI_AUTH_GET_USAGE: 'ai:auth:getUsage',
  AI_AUTH_REFRESH_USAGE: 'ai:auth:refreshUsage',
  AI_ROUTER_TEST: 'ai:router:test',
  AI_ROUTER_CANCEL: 'ai:router:cancel',
  AI_USAGE_SUMMARY: 'ai:usage:summary',

  // Task Queue
  TASKS_LIST: 'tasks:list',
  TASKS_CREATE: 'tasks:create',
  TASKS_CANCEL: 'tasks:cancel',
  TASKS_RETRY: 'tasks:retry',

  // Scheduler
  SCHEDULER_LIST: 'scheduler:list',
  SCHEDULER_CREATE: 'scheduler:create',
  SCHEDULER_TOGGLE: 'scheduler:toggle',
  SCHEDULER_DELETE: 'scheduler:delete',

  // Autonomous Discovery Engine
  DISCOVERY_GET_SNAPSHOT: 'discovery:getSnapshot',
  DISCOVERY_UPDATE_CONFIG: 'discovery:updateConfig',
  DISCOVERY_RUN_BATCH: 'discovery:runBatch',
  DISCOVERY_CANCEL: 'discovery:cancel',

  // Businesses, Audits, Leads
  BUSINESSES_LIST: 'businesses:list',
  BUSINESSES_CREATE: 'businesses:create',
  BUSINESSES_IMPORT_CSV: 'businesses:importCsv',
  BUSINESSES_DELETE: 'businesses:delete',
  AUDITS_LIST: 'audits:list',
  AUDITS_RUN: 'audits:run',
  LEADS_LIST: 'leads:list',
  LEADS_RECALCULATE_ALL: 'leads:recalculateAll',
  LEADS_UPDATE_STAGE: 'leads:updateStage',

  // Campaigns
  CAMPAIGNS_LIST: 'campaigns:list',
  CAMPAIGNS_CREATE: 'campaigns:create',
  CAMPAIGNS_UPDATE_STATUS: 'campaigns:updateStatus',

  // Engagement
  ENGAGEMENT_LIST_DRAFTS: 'engagement:listDrafts',
  ENGAGEMENT_CREATE_DRAFT: 'engagement:createDraft',
  ENGAGEMENT_UPDATE_STATUS: 'engagement:updateStatus',

  // Social Accounts
  SOCIAL_ACCOUNTS_LIST: 'social:list',
  SOCIAL_ACCOUNTS_UPSERT: 'social:upsert',
  SOCIAL_ACCOUNTS_VERIFY: 'social:verify',
  SOCIAL_ACCOUNTS_DISCONNECT: 'social:disconnect',

  // Zernio Social Integration
  ZERNIO_GET_STATUS: 'zernio:getStatus',
  ZERNIO_CONNECT: 'zernio:connect',
  ZERNIO_REFRESH: 'zernio:refresh',
  ZERNIO_START_OAUTH: 'zernio:startOAuth',
  ZERNIO_DISCONNECT: 'zernio:disconnect',

  // Logs
  LOGS_LIST: 'logs:list',

  // Daily work session (one-click workflow)
  SESSION_GET: 'session:get',
  SESSION_START: 'session:start',
  SESSION_PAUSE: 'session:pause',
  SESSION_RESUME: 'session:resume',
  SESSION_BREAK: 'session:break',
  SESSION_END: 'session:end',
  SESSION_EMERGENCY_STOP: 'session:emergencyStop',
  SESSION_ACK_EMERGENCY: 'session:ackEmergency',
  SESSION_NEW: 'session:new',
  SESSION_CONFIG_GET: 'session:configGet',
  SESSION_CONFIG_UPDATE: 'session:configUpdate',
  SESSION_REPORTS_LIST: 'session:reportsList',
  CAMPAIGNS_UPDATE: 'campaigns:update',
  CAMPAIGNS_ANALYTICS: 'campaigns:analytics',
  SEARCH_PROVIDERS_LIST: 'searchProviders:list',
  SEARCH_PROVIDERS_CONFIGURE: 'searchProviders:configure',
  SEARCH_PROVIDERS_TEST_CONN: 'searchProviders:testConnection',
  SEARCH_PROVIDERS_TEST_SEARCH: 'searchProviders:testSearch',
  DB_TEST_CONNECTION: 'system:dbTestConnection',
  SOCIAL_LEADS_LIST: 'socialLeads:list',
  SOCIAL_LEAD_DETAIL: 'socialLeads:detail',
  SOCIAL_CRM_UPDATE_STAGE: 'socialLeads:updateCrmStage',
  SOCIAL_CAPABILITY_MATRIX: 'social:capabilityMatrix',
  WEBSITE_INVESTIGATE: 'website:investigate',
  WORK_HISTORY_LIST: 'workHistory:listBatches',
  WORK_HISTORY_DETAIL: 'workHistory:getSessionDetail',
  WORK_HISTORY_EXPORT: 'workHistory:exportBatch',
  INBOX_OVERVIEW: 'inbox:getOverview',
  INBOX_LIST_CONVS: 'inbox:listConversations',
  INBOX_GET_MESSAGES: 'inbox:getMessages',
  INBOX_SEND_REPLY: 'inbox:sendReply',
  INBOX_UPDATE_CONV: 'inbox:updateConversation',
  INBOX_REGENERATE_DRAFT: 'inbox:regenerateDraft',
  INBOX_SYNC_ZERNIO: 'inbox:syncFromZernio',
  INBOX_GET_PREFS: 'inbox:getPreferences',
  INBOX_UPDATE_PREFS: 'inbox:updatePreferences',
  INBOX_SET_MONITORING: 'inbox:setMonitoring',
  INBOX_GET_KB: 'inbox:getKnowledgeBase',
  INBOX_UPDATE_KB: 'inbox:updateKnowledgeBase',
  BROWSER_CONN_LIST: 'browserConnections:list',
  BROWSER_CONN_CONNECT: 'browserConnections:connect',
  BROWSER_CONN_VERIFY: 'browserConnections:verify',
  BROWSER_CONN_OPEN_URL: 'browserConnections:openAssistedUrl',
  BROWSER_CONN_DISCONNECT: 'browserConnections:disconnect',
  REL_QUEUE_LIST: 'relationships:listQueue',
  REL_QUEUE_CONFIRM: 'relationships:confirmQueueItem',
  REL_QUEUE_SKIP: 'relationships:skipQueueItem',
  REL_PREPARE_OUTREACH: 'relationships:prepareOutreach',
  REL_LIST: 'relationships:list',
  REL_UPDATE_STAGE: 'relationships:updateStage',
  REL_RECORD_SIGNAL: 'relationships:recordSignal',
  REL_BACKFILL_QUEUE: 'relationships:backfillQueue',

  // Data Management & Safe Reset
  DATA_GET_OVERVIEW: 'data:getOverview',
  DATA_CLEAR_CACHES: 'data:clearCaches',
  DATA_DELETE_SELECTIVE: 'data:deleteSelective',
  DATA_CLEAR_WORKSPACE: 'data:clearWorkspace',
  DATA_FACTORY_RESET: 'data:factoryReset',
} as const;

type WorkSessionSnapshotDTO = import('../core/workflow/work-session-service').WorkSessionSnapshot;
type WorkflowConfigDTO = import('../core/workflow/work-session-service').WorkflowConfig;
type DailyReportRecordDTO = import('../core/workflow/work-session-service').DailyReportRecord;
type DatabaseHealthInfo = import('../core/database/client').DatabaseHealthDTO;
type SocialLeadSummaryDTO = import('../core/scoring/social-lead-qualifier').SocialLeadSummaryDTO;
type BusinessDetailDTO = import('../core/scoring/social-lead-qualifier').BusinessDetailDTO;
type CrmStageType = import('../core/scoring/social-lead-qualifier').CrmStage;
type PlatformCapabilityMatrixDTO = import('../core/social/capability-matrix').PlatformCapabilityMatrixDTO;
type WebsiteInvestigationResultDTO = import('../core/auditing/website-quality-engine').WebsiteInvestigationResult;
type SearchProviderStatusDTO = import('../core/discovery/search-provider-router').SearchProviderStatusDTO;
type SearchQueryResponseDTO = import('../core/discovery/search-provider-router').SearchQueryResponse;
type SearchProviderIdType = import('../core/discovery/search-provider-router').SearchProviderId;
type CampaignAnalyticsDTOType = import('./types').CampaignAnalyticsDTO;
type WorkHistoryDateGroupDTOType = import('../core/workflow/work-history-service').WorkHistoryDateGroupDTO;
type WorkHistorySessionDetailDTOType = import('../core/workflow/work-history-service').WorkHistorySessionDetailDTO;
type BatchExportFormatType = import('../core/workflow/work-history-service').BatchExportFormat;
type BatchExportFilterType = import('../core/workflow/work-history-service').BatchExportFilter;
type BusinessKnowledgeBaseDTOType = import('../core/social/unified-inbox-service').BusinessKnowledgeBaseDTO;
type CommunicationPreferenceDTOType = import('../core/social/unified-inbox-service').CommunicationPreferenceDTO;
type InboxConversationDTOType = import('../core/social/unified-inbox-service').InboxConversationDTO;
type InboxMessageDTOType = import('../core/social/unified-inbox-service').InboxMessageDTO;
type CommunicationOverviewStatsDTOType = import('../core/social/unified-inbox-service').CommunicationOverviewStatsDTO;
type ZernioSyncResultDTOType = import('../core/social/unified-inbox-service').ZernioSyncResultDTO;
type BrowserConnectionDTOType = import('../core/social/browser-connection-service').BrowserConnectionDTO;
type BrowserPlatformType = import('../core/social/browser-connection-service').BrowserPlatform;
type EngagementQueueItemDTOType = import('../core/social/relationship-engagement-service').EngagementQueueItemDTO;
type BusinessRelationshipDTOType = import('../core/social/relationship-engagement-service').BusinessRelationshipDTO;
type RelationshipPipelineStageType = import('../core/social/relationship-engagement-service').RelationshipPipelineStage;

export interface AgentOSBridge {
  window: {
    minimize: () => Promise<void>;
    maximize: () => Promise<void>;
    close: () => Promise<void>;
    quit: () => Promise<void>;
    isMaximized: () => Promise<boolean>;
    openExternal: (url: string) => Promise<void>;
    onNavigateHistory?: (callback: (direction: 'back' | 'forward') => void) => () => void;
  };
  dashboard: {
    get: () => Promise<DashboardSnapshotDTO>;
    backupDb: () => Promise<{ backupPath: string; createdAt: string }>;
    dbHealth: () => Promise<DatabaseHealthInfo>;
    dbTestConnection: () => Promise<{ ok: boolean; latencyMs: number; version?: string; error?: string }>;
    getDiagnostics: () => Promise<SystemDiagnosticsSummaryDTO>;
  };
  settings: {
    get: () => Promise<AppSettingsDTO>;
    update: (input: UpdateSettingsInput) => Promise<AppSettingsDTO>;
  };
  orchestrator: {
    start: () => Promise<{ mode: string }>;
    pause: () => Promise<{ mode: string }>;
    stop: () => Promise<{ mode: string }>;
    emergencyStop: () => Promise<{ mode: string }>;
  };
  agents: {
    list: () => Promise<AgentDTO[]>;
    update: (input: UpdateAgentInput) => Promise<AgentDTO>;
    trigger: (agentId: string) => Promise<TaskDTO>;
  };
  ai: {
    listConnections: () => Promise<AIConnectionDTO[]>;
    createConnection: (input: CreateAIConnectionInput) => Promise<AIConnectionDTO>;
    updateConnection: (input: UpdateAIConnectionInput) => Promise<AIConnectionDTO>;
    deleteConnection: (id: string) => Promise<{ deleted: boolean }>;
    testConnection: (id: string) => Promise<{ ok: boolean; status: string; latencyMs: number; message: string }>;
    refreshModels: (id: string) => Promise<{ models: AIModelDTO[]; message: string }>;
    discoverCli: (providerType: string, customPath?: string) => Promise<CliDiscoveryResultDTO>;
    detectRuntime: (providerType: string, customPath?: string | null) => Promise<RuntimeDetectionDTO>;
    checkAuth: (providerType: string, connectionId?: string | null) => Promise<ProviderAuthCheckDTO>;
    startAuth: (input: StartAuthInput) => Promise<AuthFlowStatusDTO>;
    getAuthFlowStatus: (flowId: string) => Promise<AuthFlowStatusDTO | null>;
    listActiveAuthFlows: () => Promise<AuthFlowStatusDTO[]>;
    completeAuth: (input: CompleteAuthInput) => Promise<ProviderAuthCheckDTO>;
    cancelAuth: (flowId: string) => Promise<{ cancelled: boolean }>;
    switchAccount: (connectionId: string) => Promise<AIConnectionDTO>;
    disconnectAccount: (connectionId: string) => Promise<{ disconnected: boolean; connection: AIConnectionDTO | null }>;
    verifyConnection: (connectionId: string) => Promise<ProviderAuthCheckDTO>;
    adoptExistingSession: (providerType: string) => Promise<ProviderAuthCheckDTO>;
    getProviderUsage: (connectionId: string) => Promise<ProviderUsageSnapshotDTO | null>;
    refreshProviderUsage: (connectionId: string) => Promise<ProviderUsageSnapshotDTO | null>;
    testRouter: (input: RouterTestInput) => Promise<RouterTestResultDTO>;
    cancelRequest: (requestId: string) => Promise<{ cancelled: boolean }>;
    getUsageSummary: () => Promise<AIUsageSummaryDTO>;
  };
  tasks: {
    list: (filters?: { status?: string; limit?: number }) => Promise<TaskDTO[]>;
    create: (input: CreateTaskInput) => Promise<TaskDTO>;
    cancel: (id: string) => Promise<{ cancelled: boolean }>;
    retry: (id: string) => Promise<TaskDTO>;
  };
  scheduler: {
    list: () => Promise<ScheduledJobDTO[]>;
    create: (input: CreateScheduledJobInput) => Promise<ScheduledJobDTO>;
    toggle: (id: string, enabled: boolean) => Promise<ScheduledJobDTO>;
    delete: (id: string) => Promise<{ deleted: boolean }>;
  };
  discovery?: {
    getSnapshot: () => Promise<import('../core/discovery/discovery-engine').DiscoveryEngineSnapshot>;
    updateConfig: (
      patch: Partial<import('../core/discovery/provider-types').DiscoveryCampaignConfig>
    ) => Promise<import('../core/discovery/provider-types').DiscoveryCampaignConfig>;
    runBatch: (options?: {
      country?: string;
      city?: string;
      industry?: string;
      limit?: number;
    }) => Promise<import('../core/discovery/discovery-engine').DiscoveryRunResult>;
    cancel: () => Promise<boolean>;
  };
  businesses: {
    list: (filters?: {
      search?: string;
      country?: string;
      industry?: string;
      limit?: number;
      offset?: number;
    }) => Promise<BusinessDTO[]>;
    create: (input: CreateBusinessInput) => Promise<{ business: BusinessDTO; duplicate: boolean }>;
    importCsv: (input: ImportCsvBusinessesInput) => Promise<{
      imported: number;
      duplicates: number;
      invalid: number;
      errors: string[];
    }>;
    delete: (id: string) => Promise<{ deleted: boolean }>;
  };
  audits: {
    list: () => Promise<WebsiteAuditDTO[]>;
    run: (businessId: string, queue?: boolean) => Promise<WebsiteAuditDTO | TaskDTO>;
  };
  leads: {
    list: () => Promise<LeadDTO[]>;
    recalculateAll: () => Promise<{ updated: number }>;
    updateStage: (leadId: string, stage: LeadDTO['stage']) => Promise<LeadDTO>;
  };
  campaigns: {
    list: () => Promise<CampaignDTO[]>;
    create: (input: CreateCampaignInput) => Promise<CampaignDTO>;
    updateStatus: (id: string, status: CampaignDTO['status']) => Promise<CampaignDTO>;
    update: (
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
    ) => Promise<CampaignDTO>;
    getAnalytics: (campaignId: string) => Promise<CampaignAnalyticsDTOType>;
  };
  searchProviders: {
    list: () => Promise<SearchProviderStatusDTO[]>;
    configure: (input: {
      id: SearchProviderIdType;
      apiKey?: string;
      enabled?: boolean;
      priority?: number;
      preferredPlatform?: 'all' | 'instagram' | 'tiktok';
      dailyBudget?: number;
      monthlyBudget?: number;
    }) => Promise<SearchProviderStatusDTO>;
    testConnection: (id: SearchProviderIdType) => Promise<{ ok: boolean; latencyMs: number; message: string; resultCount?: number }>;
    testSearch: (input: {
      id: SearchProviderIdType;
      query: string;
      platform: 'instagram' | 'tiktok';
      maxResults?: number;
    }) => Promise<SearchQueryResponseDTO>;
  };
  engagement: {
    listDrafts: () => Promise<EngagementDraftDTO[]>;
    createDraft: (input: CreateEngagementDraftInput) => Promise<EngagementDraftDTO>;
    updateStatus: (id: string, status: EngagementDraftDTO['status']) => Promise<EngagementDraftDTO>;
  };
  social: {
    list: () => Promise<SocialAccountDTO[]>;
    upsert: (input: UpsertSocialAccountInput) => Promise<SocialAccountDTO>;
    verify: (id: string) => Promise<{ verified: boolean; message: string; account: SocialAccountDTO }>;
    disconnect: (id: string) => Promise<{ disconnected: boolean }>;
  };
  zernio: {
    getStatus: () => Promise<ZernioStatusDTO>;
    connect: (apiKey: string) => Promise<ZernioStatusDTO>;
    refresh: () => Promise<ZernioStatusDTO>;
    startOAuth: (input: {
      platform: string;
      profileId?: string;
      reconnectAccountId?: string;
    }) => Promise<{ authUrl: string; profileId: string }>;
    disconnect: () => Promise<ZernioStatusDTO>;
  };
  workSession: {
    get: () => Promise<WorkSessionSnapshotDTO>;
    start: () => Promise<WorkSessionSnapshotDTO>;
    pause: () => Promise<WorkSessionSnapshotDTO>;
    resume: () => Promise<WorkSessionSnapshotDTO>;
    takeBreak: (minutes?: number) => Promise<WorkSessionSnapshotDTO>;
    endDay: () => Promise<WorkSessionSnapshotDTO>;
    emergencyStop: () => Promise<WorkSessionSnapshotDTO>;
    acknowledgeEmergency: () => Promise<WorkSessionSnapshotDTO>;
    startNew: () => Promise<WorkSessionSnapshotDTO>;
    getConfig: () => Promise<WorkflowConfigDTO>;
    updateConfig: (patch: Partial<WorkflowConfigDTO>) => Promise<WorkflowConfigDTO>;
    listReports: (limit?: number) => Promise<DailyReportRecordDTO[]>;
  };
  socialLeads: {
    list: () => Promise<SocialLeadSummaryDTO[]>;
    detail: (businessId: string) => Promise<BusinessDetailDTO | null>;
    updateCrmStage: (leadId: string, crmStage: CrmStageType, notes?: string | null) => Promise<void>;
    investigateWebsite: (businessId: string) => Promise<WebsiteInvestigationResultDTO>;
    getCapabilityMatrix: () => Promise<PlatformCapabilityMatrixDTO>;
  };
  workHistory: {
    listBatches: (limit?: number) => Promise<WorkHistoryDateGroupDTOType[]>;
    getSessionDetail: (sessionId: string) => Promise<WorkHistorySessionDetailDTOType | null>;
    exportBatch: (input: {
      sessionId: string;
      format: BatchExportFormatType;
      filter?: BatchExportFilterType;
    }) => Promise<{ filePath: string; format: BatchExportFormatType; recordCount: number }>;
  };
  inbox: {
    getOverview: () => Promise<CommunicationOverviewStatsDTOType>;
    listConversations: (filter?: { tab?: string; search?: string }) => Promise<InboxConversationDTOType[]>;
    getMessages: (conversationId: string) => Promise<InboxMessageDTOType[]>;
    sendReply: (input: { conversationId: string; replyText: string; replyToCommentId?: string }) => Promise<{ sent: boolean; messageId: string; error?: string }>;
    updateConversation: (id: string, patch: { status?: InboxConversationDTOType['status']; relationshipStatus?: InboxConversationDTOType['relationshipStatus']; manualTakeover?: boolean; doNotContact?: boolean; unreadCount?: number; aiDraftText?: string | null }) => Promise<InboxConversationDTOType>;
    regenerateDraft: (conversationId: string) => Promise<InboxConversationDTOType>;
    syncFromZernio: () => Promise<ZernioSyncResultDTOType>;
    getPreferences: () => Promise<CommunicationPreferenceDTOType[]>;
    updatePreferences: (platform: 'instagram' | 'tiktok', patch: Partial<Omit<CommunicationPreferenceDTOType, 'platform' | 'updatedAt'>>) => Promise<CommunicationPreferenceDTOType>;
    setMonitoring: (enabled: boolean) => Promise<CommunicationPreferenceDTOType[]>;
    getKnowledgeBase: () => Promise<BusinessKnowledgeBaseDTOType>;
    updateKnowledgeBase: (patch: Partial<Omit<BusinessKnowledgeBaseDTOType, 'id' | 'updatedAt'>>) => Promise<BusinessKnowledgeBaseDTOType>;
  };
  browserConnections: {
    list: () => Promise<BrowserConnectionDTOType[]>;
    connect: (platform: BrowserPlatformType) => Promise<BrowserConnectionDTOType>;
    verify: (platform: BrowserPlatformType) => Promise<BrowserConnectionDTOType>;
    openAssistedUrl: (platform: BrowserPlatformType, url: string) => Promise<{ opened: boolean }>;
    disconnect: (platform: BrowserPlatformType) => Promise<BrowserConnectionDTOType>;
  };
  relationships: {
    listQueue: (filter?: { platform?: 'instagram' | 'tiktok'; actionType?: 'like' | 'comment' | 'outreach'; status?: string }) => Promise<EngagementQueueItemDTOType[]>;
    confirmQueueItem: (id: string, editedText?: string) => Promise<EngagementQueueItemDTOType>;
    skipQueueItem: (id: string) => Promise<void>;
    prepareOutreach: (input: { businessId: string; platform: 'instagram' | 'tiktok' }) => Promise<EngagementQueueItemDTOType>;
    list: (stage?: string) => Promise<BusinessRelationshipDTOType[]>;
    updateStage: (businessId: string, stage: RelationshipPipelineStageType, reason?: string) => Promise<BusinessRelationshipDTOType | null>;
    recordSignal: (businessId: string, signalType: 'reply' | 'dm' | 'interest') => Promise<BusinessRelationshipDTOType | null>;
    backfillQueue: (limit?: number) => Promise<{ businessesProcessed: number; likesPrepared: number; commentsPrepared: number; profileReviewsPrepared: number }>;
  };
  dataManagement: {
    getOverview: () => Promise<import('../core/database/data-management-service').WorkspaceStorageOverviewDTO>;
    clearCaches: () => Promise<{ deletedRows: number; deletedFiles: number }>;
    deleteSelective: (
      categories: import('../core/database/data-management-service').SelectiveDataCategory[],
      options?: { inboxMode?: 'start_fresh' | 'reimport' }
    ) => Promise<{ cleared: import('../core/database/data-management-service').SelectiveDataCategory[]; inboxSyncBoundary: string | null }>;
    clearWorkspace: (options: { inboxMode: 'start_fresh' | 'reimport' }) => Promise<{ ok: true; inboxSyncBoundary: string | null }>;
    factoryReset: (confirmationPhrase: string) => Promise<{ ok: true }>;
  };
  logs: {
    list: (filters?: { level?: string; category?: string; limit?: number }) => Promise<ActivityLogDTO[]>;
  };
}
