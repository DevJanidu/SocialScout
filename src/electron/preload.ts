import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS, type AgentOSBridge } from '../shared/ipc';

const bridge: AgentOSBridge = {
  window: {
    minimize: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_MINIMIZE),
    maximize: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_MAXIMIZE),
    close: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CLOSE),
    quit: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_QUIT),
    isMaximized: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_IS_MAXIMIZED),
    openExternal: (url: string) => ipcRenderer.invoke(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, url),
    onNavigateHistory: (callback: (direction: 'back' | 'forward') => void) => {
      const listener = (_event: Electron.IpcRendererEvent, direction: 'back' | 'forward') => {
        callback(direction);
      };
      ipcRenderer.on(IPC_CHANNELS.WINDOW_NAVIGATE_HISTORY, listener);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.WINDOW_NAVIGATE_HISTORY, listener);
      };
    },
  },
  dashboard: {
    get: () => ipcRenderer.invoke(IPC_CHANNELS.DASHBOARD_GET),
    backupDb: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_BACKUP_DB),
    dbHealth: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_DB_HEALTH),
    dbTestConnection: () => ipcRenderer.invoke(IPC_CHANNELS.DB_TEST_CONNECTION),
    getDiagnostics: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_DIAGNOSTICS),
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
    update: (input) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_UPDATE, input),
  },
  orchestrator: {
    start: () => ipcRenderer.invoke(IPC_CHANNELS.ORCHESTRATOR_START),
    pause: () => ipcRenderer.invoke(IPC_CHANNELS.ORCHESTRATOR_PAUSE),
    stop: () => ipcRenderer.invoke(IPC_CHANNELS.ORCHESTRATOR_STOP),
    emergencyStop: () => ipcRenderer.invoke(IPC_CHANNELS.ORCHESTRATOR_EMERGENCY_STOP),
  },
  agents: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.AGENTS_LIST),
    update: (input) => ipcRenderer.invoke(IPC_CHANNELS.AGENTS_UPDATE, input),
    trigger: (agentId) => ipcRenderer.invoke(IPC_CHANNELS.AGENTS_TRIGGER, agentId),
  },
  ai: {
    listConnections: () => ipcRenderer.invoke(IPC_CHANNELS.AI_CONNECTIONS_LIST),
    createConnection: (input) => ipcRenderer.invoke(IPC_CHANNELS.AI_CONNECTIONS_CREATE, input),
    updateConnection: (input) => ipcRenderer.invoke(IPC_CHANNELS.AI_CONNECTIONS_UPDATE, input),
    deleteConnection: (id) => ipcRenderer.invoke(IPC_CHANNELS.AI_CONNECTIONS_DELETE, id),
    testConnection: (id) => ipcRenderer.invoke(IPC_CHANNELS.AI_CONNECTIONS_TEST, id),
    refreshModels: (id) => ipcRenderer.invoke(IPC_CHANNELS.AI_CONNECTIONS_REFRESH_MODELS, id),
    discoverCli: (providerType, customPath) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_CLI_DISCOVER, providerType, customPath),
    detectRuntime: (providerType, customPath) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_AUTH_DETECT_RUNTIME, providerType, customPath),
    checkAuth: (providerType, connectionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_AUTH_CHECK, providerType, connectionId),
    startAuth: (input) => ipcRenderer.invoke(IPC_CHANNELS.AI_AUTH_START, input),
    getAuthFlowStatus: (flowId) => ipcRenderer.invoke(IPC_CHANNELS.AI_AUTH_FLOW_STATUS, flowId),
    listActiveAuthFlows: () => ipcRenderer.invoke(IPC_CHANNELS.AI_AUTH_LIST_ACTIVE_FLOWS),
    completeAuth: (input) => ipcRenderer.invoke(IPC_CHANNELS.AI_AUTH_COMPLETE, input),
    cancelAuth: (flowId) => ipcRenderer.invoke(IPC_CHANNELS.AI_AUTH_CANCEL, flowId),
    switchAccount: (connectionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_AUTH_SWITCH_ACCOUNT, connectionId),
    disconnectAccount: (connectionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_AUTH_DISCONNECT_ACCOUNT, connectionId),
    verifyConnection: (connectionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_AUTH_VERIFY_CONNECTION, connectionId),
    adoptExistingSession: (providerType) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_AUTH_ADOPT_EXISTING, providerType),
    getProviderUsage: (connectionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_AUTH_GET_USAGE, connectionId),
    refreshProviderUsage: (connectionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.AI_AUTH_REFRESH_USAGE, connectionId),
    testRouter: (input) => ipcRenderer.invoke(IPC_CHANNELS.AI_ROUTER_TEST, input),
    cancelRequest: (requestId) => ipcRenderer.invoke(IPC_CHANNELS.AI_ROUTER_CANCEL, requestId),
    getUsageSummary: () => ipcRenderer.invoke(IPC_CHANNELS.AI_USAGE_SUMMARY),
  },
  tasks: {
    list: (filters) => ipcRenderer.invoke(IPC_CHANNELS.TASKS_LIST, filters),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.TASKS_CREATE, input),
    cancel: (id) => ipcRenderer.invoke(IPC_CHANNELS.TASKS_CANCEL, id),
    retry: (id) => ipcRenderer.invoke(IPC_CHANNELS.TASKS_RETRY, id),
  },
  scheduler: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_LIST),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_CREATE, input),
    toggle: (id, enabled) => ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_TOGGLE, id, enabled),
    delete: (id) => ipcRenderer.invoke(IPC_CHANNELS.SCHEDULER_DELETE, id),
  },
  discovery: {
    getSnapshot: () => ipcRenderer.invoke(IPC_CHANNELS.DISCOVERY_GET_SNAPSHOT),
    updateConfig: (patch) => ipcRenderer.invoke(IPC_CHANNELS.DISCOVERY_UPDATE_CONFIG, patch),
    runBatch: (options) => ipcRenderer.invoke(IPC_CHANNELS.DISCOVERY_RUN_BATCH, options),
    cancel: () => ipcRenderer.invoke(IPC_CHANNELS.DISCOVERY_CANCEL),
  },
  businesses: {
    list: (filters) => ipcRenderer.invoke(IPC_CHANNELS.BUSINESSES_LIST, filters),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.BUSINESSES_CREATE, input),
    importCsv: (input) => ipcRenderer.invoke(IPC_CHANNELS.BUSINESSES_IMPORT_CSV, input),
    delete: (id) => ipcRenderer.invoke(IPC_CHANNELS.BUSINESSES_DELETE, id),
  },
  audits: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.AUDITS_LIST),
    run: (businessId, queue) => ipcRenderer.invoke(IPC_CHANNELS.AUDITS_RUN, businessId, queue),
  },
  leads: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.LEADS_LIST),
    recalculateAll: () => ipcRenderer.invoke(IPC_CHANNELS.LEADS_RECALCULATE_ALL),
    updateStage: (leadId, stage) => ipcRenderer.invoke(IPC_CHANNELS.LEADS_UPDATE_STAGE, leadId, stage),
  },
  workSession: {
    get: () => ipcRenderer.invoke(IPC_CHANNELS.SESSION_GET),
    start: () => ipcRenderer.invoke(IPC_CHANNELS.SESSION_START),
    pause: () => ipcRenderer.invoke(IPC_CHANNELS.SESSION_PAUSE),
    resume: () => ipcRenderer.invoke(IPC_CHANNELS.SESSION_RESUME),
    takeBreak: (minutes) => ipcRenderer.invoke(IPC_CHANNELS.SESSION_BREAK, minutes),
    endDay: () => ipcRenderer.invoke(IPC_CHANNELS.SESSION_END),
    emergencyStop: () => ipcRenderer.invoke(IPC_CHANNELS.SESSION_EMERGENCY_STOP),
    acknowledgeEmergency: () => ipcRenderer.invoke(IPC_CHANNELS.SESSION_ACK_EMERGENCY),
    startNew: () => ipcRenderer.invoke(IPC_CHANNELS.SESSION_NEW),
    getConfig: () => ipcRenderer.invoke(IPC_CHANNELS.SESSION_CONFIG_GET),
    updateConfig: (patch) => ipcRenderer.invoke(IPC_CHANNELS.SESSION_CONFIG_UPDATE, patch),
    listReports: (limit) => ipcRenderer.invoke(IPC_CHANNELS.SESSION_REPORTS_LIST, limit),
  },
  campaigns: {
    update: (id, patch) => ipcRenderer.invoke(IPC_CHANNELS.CAMPAIGNS_UPDATE, id, patch),
    getAnalytics: (campaignId) => ipcRenderer.invoke(IPC_CHANNELS.CAMPAIGNS_ANALYTICS, campaignId),
    list: () => ipcRenderer.invoke(IPC_CHANNELS.CAMPAIGNS_LIST),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.CAMPAIGNS_CREATE, input),
    updateStatus: (id, status) => ipcRenderer.invoke(IPC_CHANNELS.CAMPAIGNS_UPDATE_STATUS, id, status),
  },
  searchProviders: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.SEARCH_PROVIDERS_LIST),
    configure: (input) => ipcRenderer.invoke(IPC_CHANNELS.SEARCH_PROVIDERS_CONFIGURE, input),
    testConnection: (id) => ipcRenderer.invoke(IPC_CHANNELS.SEARCH_PROVIDERS_TEST_CONN, id),
    testSearch: (input) => ipcRenderer.invoke(IPC_CHANNELS.SEARCH_PROVIDERS_TEST_SEARCH, input),
  },
  engagement: {
    listDrafts: () => ipcRenderer.invoke(IPC_CHANNELS.ENGAGEMENT_LIST_DRAFTS),
    createDraft: (input) => ipcRenderer.invoke(IPC_CHANNELS.ENGAGEMENT_CREATE_DRAFT, input),
    updateStatus: (id, status) => ipcRenderer.invoke(IPC_CHANNELS.ENGAGEMENT_UPDATE_STATUS, id, status),
  },
  social: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.SOCIAL_ACCOUNTS_LIST),
    upsert: (input) => ipcRenderer.invoke(IPC_CHANNELS.SOCIAL_ACCOUNTS_UPSERT, input),
    verify: (id) => ipcRenderer.invoke(IPC_CHANNELS.SOCIAL_ACCOUNTS_VERIFY, id),
    disconnect: (id) => ipcRenderer.invoke(IPC_CHANNELS.SOCIAL_ACCOUNTS_DISCONNECT, id),
  },
  zernio: {
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.ZERNIO_GET_STATUS),
    connect: (apiKey) => ipcRenderer.invoke(IPC_CHANNELS.ZERNIO_CONNECT, apiKey),
    refresh: () => ipcRenderer.invoke(IPC_CHANNELS.ZERNIO_REFRESH),
    startOAuth: (input) => ipcRenderer.invoke(IPC_CHANNELS.ZERNIO_START_OAUTH, input),
    disconnect: () => ipcRenderer.invoke(IPC_CHANNELS.ZERNIO_DISCONNECT),
  },
  metaInstagram: {
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.META_IG_GET_STATUS),
    getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.META_IG_GET_SETTINGS),
    saveSettings: (input) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_SAVE_SETTINGS, input),
    generateWebhookVerifyToken: () => ipcRenderer.invoke(IPC_CHANNELS.META_IG_GENERATE_VERIFY_TOKEN),
    copyWebhookVerifyToken: () => ipcRenderer.invoke(IPC_CHANNELS.META_IG_COPY_VERIFY_TOKEN),
    testLocalServer: () => ipcRenderer.invoke(IPC_CHANNELS.META_IG_TEST_LOCAL_SERVER),
    testPublicCallback: () => ipcRenderer.invoke(IPC_CHANNELS.META_IG_TEST_PUBLIC_CALLBACK),
    resubscribeWebhooks: (instagramAccountId) =>
      ipcRenderer.invoke(IPC_CHANNELS.META_IG_RESUBSCRIBE_WEBHOOKS, instagramAccountId),
    inspectUpstream: (instagramAccountId) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_INSPECT_UPSTREAM, instagramAccountId),
    startOAuth: () => ipcRenderer.invoke(IPC_CHANNELS.META_IG_START_OAUTH),
    completeAccountSelection: (input) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_SELECT_ACCOUNT, input),
    verifyConnection: (instagramAccountId) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_VERIFY, instagramAccountId),
    disconnectAccount: (input) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_DISCONNECT, input),
    getInsights: (input) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_GET_INSIGHTS, input),
    getFeatureAvailability: () => ipcRenderer.invoke(IPC_CHANNELS.META_IG_FEATURES_STATUS),
    listScheduledPosts: () => ipcRenderer.invoke(IPC_CHANNELS.META_IG_POSTS_LIST),
    createOrSchedulePost: (input) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_POSTS_CREATE, input),
    executeScheduledPost: (id) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_POSTS_EXECUTE, id),
    cancelScheduledPost: (id) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_POSTS_CANCEL, id),
    setCommentHidden: (input) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_COMMENT_HIDE, input),
    deleteComment: (commentId) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_COMMENT_DELETE, commentId),
    listMentions: (refresh) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_MENTIONS_LIST, refresh),
    listCommentDmRules: () => ipcRenderer.invoke(IPC_CHANNELS.META_IG_RULES_LIST),
    createCommentDmRule: (input) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_RULES_CREATE, input),
    toggleCommentDmRule: (id, enabled) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_RULES_TOGGLE, id, enabled),
    deleteCommentDmRule: (id) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_RULES_DELETE, id),
    checkDmEligibility: (input) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_DM_ELIGIBILITY, input),
    getFullAnalytics: (input) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_FULL_ANALYTICS, input),
    lookupBusinessDiscovery: (username) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_BIZ_DISCOVERY, username),
    saveBusinessDiscoveryToLead: (input) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_BIZ_DISCOVERY_SAVE, input),
    getHashtagQuota: () => ipcRenderer.invoke(IPC_CHANNELS.META_IG_HASHTAG_QUOTA),
    searchHashtag: (input) => ipcRenderer.invoke(IPC_CHANNELS.META_IG_HASHTAG_SEARCH, input),
  },
  socialLeads: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.SOCIAL_LEADS_LIST),
    detail: (businessId) => ipcRenderer.invoke(IPC_CHANNELS.SOCIAL_LEAD_DETAIL, businessId),
    updateCrmStage: (leadId, crmStage, notes) =>
      ipcRenderer.invoke(IPC_CHANNELS.SOCIAL_CRM_UPDATE_STAGE, leadId, crmStage, notes),
    investigateWebsite: (businessId) =>
      ipcRenderer.invoke(IPC_CHANNELS.WEBSITE_INVESTIGATE, businessId),
    getCapabilityMatrix: () => ipcRenderer.invoke(IPC_CHANNELS.SOCIAL_CAPABILITY_MATRIX),
  },
  workHistory: {
    listBatches: (limit) => ipcRenderer.invoke(IPC_CHANNELS.WORK_HISTORY_LIST, limit),
    getSessionDetail: (sessionId) => ipcRenderer.invoke(IPC_CHANNELS.WORK_HISTORY_DETAIL, sessionId),
    exportBatch: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORK_HISTORY_EXPORT, input),
    deleteSession: (sessionId) => ipcRenderer.invoke(IPC_CHANNELS.WORK_HISTORY_DELETE_SESSION, sessionId),
    clearAll: () => ipcRenderer.invoke(IPC_CHANNELS.WORK_HISTORY_CLEAR_ALL),
  },
  inbox: {
    getOverview: () => ipcRenderer.invoke(IPC_CHANNELS.INBOX_OVERVIEW),
    listConversations: (filter) => ipcRenderer.invoke(IPC_CHANNELS.INBOX_LIST_CONVS, filter),
    getMessages: (conversationId) => ipcRenderer.invoke(IPC_CHANNELS.INBOX_GET_MESSAGES, conversationId),
    sendReply: (input) => ipcRenderer.invoke(IPC_CHANNELS.INBOX_SEND_REPLY, input),
    updateConversation: (id, patch) => ipcRenderer.invoke(IPC_CHANNELS.INBOX_UPDATE_CONV, id, patch),
    deleteConversation: (id, options) => ipcRenderer.invoke(IPC_CHANNELS.INBOX_DELETE_CONV, id, options),
    refreshIdentity: (conversationId) => ipcRenderer.invoke(IPC_CHANNELS.INBOX_REFRESH_IDENTITY, conversationId),
    regenerateDraft: (conversationId) => ipcRenderer.invoke(IPC_CHANNELS.INBOX_REGENERATE_DRAFT, conversationId),
    syncFromZernio: () => ipcRenderer.invoke(IPC_CHANNELS.INBOX_SYNC_ZERNIO),
    getPreferences: () => ipcRenderer.invoke(IPC_CHANNELS.INBOX_GET_PREFS),
    updatePreferences: (platform, patch) => ipcRenderer.invoke(IPC_CHANNELS.INBOX_UPDATE_PREFS, platform, patch),
    setMonitoring: (enabled) => ipcRenderer.invoke(IPC_CHANNELS.INBOX_SET_MONITORING, enabled),
    getKnowledgeBase: () => ipcRenderer.invoke(IPC_CHANNELS.INBOX_GET_KB),
    updateKnowledgeBase: (patch) => ipcRenderer.invoke(IPC_CHANNELS.INBOX_UPDATE_KB, patch),
    onEvent: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => {
        callback(payload);
      };
      ipcRenderer.on(IPC_CHANNELS.INBOX_EVENT, listener);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.INBOX_EVENT, listener);
      };
    },
  },
  browserConnections: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CONN_LIST),
    connect: (platform) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CONN_CONNECT, platform),
    verify: (platform) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CONN_VERIFY, platform),
    openAssistedUrl: (platform, url) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CONN_OPEN_URL, platform, url),
    disconnect: (platform) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CONN_DISCONNECT, platform),
    detectBrowsers: () => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CONN_DETECT),
    openForVerification: (platform) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CONN_OPEN_VERIFY, platform),
    verifyAndResume: (platform) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CONN_VERIFY_RESUME, platform),
  },
  relationships: {
    listQueue: (filter) => ipcRenderer.invoke(IPC_CHANNELS.REL_QUEUE_LIST, filter),
    confirmQueueItem: (id, editedText, confirmationSource) =>
      ipcRenderer.invoke(IPC_CHANNELS.REL_QUEUE_CONFIRM, id, editedText, confirmationSource),
    skipQueueItem: (id) => ipcRenderer.invoke(IPC_CHANNELS.REL_QUEUE_SKIP, id),
    prepareOutreach: (input) => ipcRenderer.invoke(IPC_CHANNELS.REL_PREPARE_OUTREACH, input),
    list: (stage) => ipcRenderer.invoke(IPC_CHANNELS.REL_LIST, stage),
    updateStage: (businessId, stage, reason) => ipcRenderer.invoke(IPC_CHANNELS.REL_UPDATE_STAGE, businessId, stage, reason),
    recordSignal: (businessId, signalType) => ipcRenderer.invoke(IPC_CHANNELS.REL_RECORD_SIGNAL, businessId, signalType),
    backfillQueue: (limit) => ipcRenderer.invoke(IPC_CHANNELS.REL_BACKFILL_QUEUE, limit),
    researchBusiness: (input) => ipcRenderer.invoke(IPC_CHANNELS.REL_RESEARCH_BUSINESS, input),
    regenerateComment: (id) => ipcRenderer.invoke(IPC_CHANNELS.REL_REGENERATE_COMMENT, id),
  },
  dataManagement: {
    getOverview: () => ipcRenderer.invoke(IPC_CHANNELS.DATA_GET_OVERVIEW),
    clearCaches: () => ipcRenderer.invoke(IPC_CHANNELS.DATA_CLEAR_CACHES),
    deleteSelective: (categories, options) => ipcRenderer.invoke(IPC_CHANNELS.DATA_DELETE_SELECTIVE, categories, options),
    clearWorkspace: (options) => ipcRenderer.invoke(IPC_CHANNELS.DATA_CLEAR_WORKSPACE, options),
    factoryReset: (confirmationPhrase) => ipcRenderer.invoke(IPC_CHANNELS.DATA_FACTORY_RESET, confirmationPhrase),
  },
  logs: {
    list: (filters) => ipcRenderer.invoke(IPC_CHANNELS.LOGS_LIST, filters),
  },
};

contextBridge.exposeInMainWorld('agentOS', bridge);
