import type {
  AIAuthState,
  AICapability,
  AIConnectionState,
  AIIntelligenceMode,
  AIProviderType,
  AITaskCategory,
  AgentLifecycleState,
  AgentType,
  OrchestratorMode,
  SocialPlatform,
  TaskStatus,
} from '../constants/domain';

export interface AccountIdentityDTO {
  email: string | null;
  label: string | null;
  plan: string | null;
  externalId: string | null;
  identityAvailable: boolean;
  authMode: 'chatgpt_account' | 'google_account' | 'api_key' | 'local_gateway' | 'local_runtime' | 'none';
}

export interface AuthVerificationChecksDTO {
  runtimeInstalled: boolean;
  runtimeRunning: boolean;
  protocolInitialized: boolean;
  modelCatalogAvailable: boolean;
  accountAuthenticated: boolean;
  executionAuthorized: boolean;
  usageAvailable: boolean;
}

export interface RuntimeDetectionDTO {
  providerType: AIProviderType;
  installed: boolean;
  running?: boolean;
  resolvedPath: string | null;
  version: string | null;
  runtimeName: string;
  installUrl: string;
  installGuidance: string;
  dashboardUrl?: string | null;
  supportsAccountSignIn: boolean;
  supportsDeviceCode: boolean;
  supportsMultipleAccounts: boolean;
  unsupportedReason?: string | null;
  detectedAt: string;
}

export interface AuthFlowStatusDTO {
  flowId: string;
  attemptId: number;
  connectionId: string;
  providerType: AIProviderType;
  method: 'browser' | 'device_code' | 'acp_google' | 'local_probe' | 'api_key';
  state: AIAuthState;
  authorizationUrl: string | null;
  userCode: string | null;
  requiresCodeInput: boolean;
  codePromptHint: string | null;
  canRetry: boolean;
  startedAt: string;
  expiresAt: string | null;
  message: string;
  account: AccountIdentityDTO | null;
  error: string | null;
}

export type UsageStatusState =
  | 'available'
  | 'low'
  | 'exhausted'
  | 'unavailable'
  | 'unknown';

export interface ProviderQuotaWindowDTO {
  id: string;
  limitId: string;
  label: string;
  modelSlug?: string | null;
  usedPercent: number;
  remainingPercent: number;
  windowDurationMins: number | null;
  resetsAt: string | null;
  resetsInText: string | null;
}

export interface ProviderCreditsDTO {
  hasCredits: boolean;
  unlimited: boolean;
  balance: string | number | null;
  availableResetCredits?: number;
}

export interface ProviderUsageSnapshotDTO {
  connectionId: string;
  providerType: AIProviderType;
  source: 'provider_reported' | 'local_tracked' | 'unavailable';
  usageStatus: UsageStatusState;
  executionReady: boolean;
  planType: string | null;
  rateLimitReachedType: string | null;
  dashboardUrl?: string | null;
  windows: ProviderQuotaWindowDTO[];
  credits: ProviderCreditsDTO | null;
  lifetimeTokens?: number | null;
  peakDailyTokens?: number | null;
  dailyUsageBuckets?: Array<{ startDate: string; tokens: number }>;
  localUsage: {
    todayRequests: number;
    todayTokens: number;
    monthRequests: number;
    monthTokens: number;
    dailyRequestBudget: number;
    monthlyTokenBudget: number;
    rateLimitRpm: number;
  };
  nextResetAt: string | null;
  lastRefreshedAt: string | null;
  message: string;
}

export interface ProviderAuthCheckDTO {
  providerType: AIProviderType;
  connectionId: string | null;
  authState: AIAuthState;
  usageState?: UsageStatusState;
  executionReady?: boolean;
  runtime: RuntimeDetectionDTO;
  checks: AuthVerificationChecksDTO;
  account: AccountIdentityDTO | null;
  modelsCount: number;
  existingSystemSessionDetected: boolean;
  activeFlow: AuthFlowStatusDTO | null;
  usage?: ProviderUsageSnapshotDTO | null;
  usageLimitNote: string | null;
  usageResetsAt: string | null;
  message: string;
  checkedAt: string;
}

export interface AIConnectionDTO {
  id: string;
  providerType: AIProviderType;
  name: string;
  authMethod: 'api_key' | 'none' | 'official_cli';
  hasApiKey: boolean;
  apiKeyHint: string | null;
  baseUrl: string;
  modelIdentifier: string | null;
  defaultModel: string | null;
  enabled: boolean;
  status: AIConnectionState;
  authState: AIAuthState;
  usageState: UsageStatusState;
  executionReady: boolean;
  usageSnapshot: ProviderUsageSnapshotDTO | null;
  accountEmail: string | null;
  accountLabel: string | null;
  accountPlan: string | null;
  accountExternalId: string | null;
  profileDir: string | null;
  isActiveAccount: boolean;
  authVerifiedAt: string | null;
  requestTimeoutMs: number;
  maxOutputTokens: number;
  dailyRequestBudget: number;
  monthlyTokenBudget: number;
  rateLimitRpm: number;
  quotaResetHourUtc: number;
  cliPath: string | null;
  cliVersion: string | null;
  detectedRoutes: string[];
  allowPremiumRouting: boolean;
  lastSuccessfulRequestAt: string | null;
  lastError: string | null;
  capabilities: AICapability[];
  availableModels: AIModelDTO[];
  health: ProviderHealthDTO | null;
  createdAt: string;
  updatedAt: string;
}

export interface CliDiscoveryResultDTO {
  providerType: AIProviderType;
  executableName: string;
  found: boolean;
  resolvedPath: string | null;
  version: string | null;
  signInCommand: string;
  docsUrl: string;
  message: string;
}

export interface AIModelReasoningEffortDTO {
  reasoningEffort: string;
  description: string;
}

export interface AIModelDTO {
  id: string;
  connectionId: string;
  modelId: string;
  displayName: string;
  description?: string | null;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  capabilities: AICapability[];
  supportedReasoningEfforts?: AIModelReasoningEffortDTO[];
  defaultReasoningEffort?: string | null;
  isDefault: boolean;
  isAvailable: boolean;
  discoveredAt: string;
}

export interface ProviderHealthDTO {
  connectionId: string;
  status: AIConnectionState;
  latencyMs: number | null;
  consecutiveFailures: number;
  circuitState: 'closed' | 'open' | 'half_open';
  retryAfterAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface AIUsageSummaryDTO {
  todayRequests: number;
  todayTokens: number;
  monthRequests: number;
  monthTokens: number;
  cacheHits: number;
  byConnection: Array<{
    connectionId: string;
    connectionName: string;
    providerType: AIProviderType;
    todayRequests: number;
    todayTokens: number;
    monthRequests: number;
    monthTokens: number;
    dailyRequestBudget: number;
    monthlyTokenBudget: number;
  }>;
  byCategory: Array<{
    category: AITaskCategory;
    requests: number;
    totalTokens: number;
  }>;
}

export interface RouterTestResultDTO {
  success: boolean;
  resolvedVia: 'deterministic' | 'cache' | 'local' | 'budget_api' | 'premium_api' | 'postponed' | 'error';
  connectionId?: string;
  connectionName?: string;
  modelId?: string;
  outputText?: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  latencyMs: number;
  reason: string;
  error?: string;
}

export interface AgentDTO {
  id: string;
  agentType: AgentType;
  name: string;
  description: string;
  enabled: boolean;
  status: AgentLifecycleState;
  assignedConnectionId: string | null;
  scheduleCron: string | null;
  executionBudgetDaily: number;
  executionsToday: number;
  lastRunAt: string | null;
  nextScheduledRunAt: string | null;
  lastError: string | null;
  totalRuns: number;
  successfulRuns: number;
  failedRuns: number;
}

export interface TaskDTO {
  id: string;
  sessionId?: string | null;
  taskType: string;
  assignedAgent: AgentType | null;
  priority: number;
  payload: Record<string, unknown>;
  status: TaskStatus;
  createdAt: string;
  scheduledFor: string | null;
  startedAt: string | null;
  completedAt: string | null;
  retryCount: number;
  maxRetries: number;
  timeoutMs: number;
  idempotencyKey: string | null;
  result: Record<string, unknown> | null;
  recordsProcessed?: number;
  resultsProduced?: number;
  zeroRecordsReason?: string | null;
  errorMessage: string | null;
  parentTaskId: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
}

export interface ScheduledJobDTO {
  id: string;
  name: string;
  jobType: string;
  agentType: AgentType | null;
  scheduleType: 'one_time' | 'recurring';
  cronExpression: string | null;
  runAt: string | null;
  timezone: string;
  enabled: boolean;
  payload: Record<string, unknown>;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastStatus: string | null;
}

export interface BusinessDTO {
  id: string;
  name: string;
  normalizedName: string;
  country: string;
  city: string | null;
  industry: string;
  websiteUrl: string | null;
  normalizedDomain: string | null;
  publicEmail: string | null;
  publicPhone: string | null;
  instagramUrl: string | null;
  tiktokUrl: string | null;
  discoverySource: string;
  discoveredAt: string;
  verificationStatus: 'unverified' | 'verified' | 'needs_review';
  latestAudit?: WebsiteAuditDTO | null;
  lead?: LeadDTO | null;
}

export interface WebsiteAuditFinding {
  check: string;
  status: 'pass' | 'warn' | 'fail' | 'unknown';
  certainty: 'confirmed' | 'heuristic';
  summary: string;
  details?: Record<string, unknown>;
}

export interface WebsiteAuditDTO {
  id: string;
  businessId: string;
  url: string;
  auditEngine: 'playwright' | 'http_deterministic';
  status: 'completed' | 'unreachable' | 'blocked' | 'failed';
  httpStatus: number | null;
  isReachable: boolean;
  hasHttps: boolean;
  hasMobileViewport: boolean | null;
  responsiveIndicator: boolean | null;
  pageTitle: string | null;
  metaDescription: string | null;
  brokenInternalLinksCount: number;
  checkedInternalLinksCount: number;
  hasContactInfo: boolean;
  hasBookingIndicator: boolean;
  accessibilityScore: number | null;
  performanceLoadMs: number | null;
  findings: WebsiteAuditFinding[];
  screenshotPath: string | null;
  auditedAt: string;
}

export interface LeadScoreReason {
  factor: string;
  points: number;
  maxPoints: number;
  reason: string;
  certainty: 'confirmed' | 'heuristic';
}

export interface LeadDTO {
  id: string;
  businessId: string;
  businessName?: string;
  country?: string;
  city?: string | null;
  industry?: string;
  websiteUrl?: string | null;
  stage: 'new' | 'qualified' | 'audited' | 'engaged' | 'contacted' | 'archived';
  score: number;
  reasons: LeadScoreReason[];
  aiSummary: string | null;
  createdAt: string;
  updatedAt: string;
}

export type SocialConnectionHealthState =
  | 'connected'
  | 'connected_refresh_required'
  | 'expiring_soon'
  | 'reconnection_required'
  | 'disconnected'
  | 'missing_permissions'
  | 'unable_to_verify'
  | 'unknown';

export interface SocialAccountHealthDetailsDTO {
  rawStatus: string | null;
  tokenValid: boolean | null;
  tokenExpiresAt: string | null;
  tokenExpiresIn: number | null;
  needsRefresh: boolean;
  canPost: boolean | null;
  canFetchAnalytics: boolean | null;
  missingPermissions: string[];
  issues: string[];
  recommendations: string[];
  checkedAt: string | null;
  integrationLane?: string | null;
  messagingRestriction?: string | null;
  inboundActivity?: {
    firstMessageAt?: string | null;
    lastMessageAt?: string | null;
    firstCommentAt?: string | null;
    lastCommentAt?: string | null;
  } | null;
}

export interface SocialAccountDTO {
  id: string;
  platform: SocialPlatform;
  accountIdentifier: string | null;
  username: string | null;
  displayName: string | null;
  profilePictureUrl: string | null;
  externalProvider: 'meta' | 'zernio' | null;
  externalProfileId: string | null;
  connectionHealth: SocialConnectionHealthState;
  healthDetails: SocialAccountHealthDetailsDTO | null;
  connectionType: 'official_oauth' | 'zernio_managed' | 'browser_assisted' | 'not_configured';
  grantedPermissions: string[];
  status: 'not_configured' | 'authorization_required' | 'verified' | 'expired' | 'error';
  lastVerifiedAt: string | null;
  authExpiresAt: string | null;
  supportedOperations: Array<{
    operation: string;
    support: 'supported' | 'authorization_required' | 'unsupported';
    note: string;
  }>;
}

export interface ZernioProfileDTO {
  id: string;
  name: string;
  description: string | null;
  isDefault: boolean;
  color: string | null;
  createdAt: string | null;
}

export interface ZernioAccountDTO {
  id: string;
  profileId: string | null;
  platform: string;
  username: string | null;
  displayName: string | null;
  profilePictureUrl: string | null;
  isActive: boolean;
  health: SocialConnectionHealthState;
  healthDetails: SocialAccountHealthDetailsDTO | null;
  tokenExpiresAt: string | null;
  grantedPermissions: string[];
  accountType?: 'business' | 'personal' | 'creator' | 'unknown';
  integrationLane?: 'business' | 'developer' | 'unknown';
  platformUserId?: string | null;
  profileUrl?: string | null;
  instagramScopedId?: string | null;
  tiktokCommentAuthorId?: string | null;
  messagingRestriction?: string | null;
  isBusinessAccount?: boolean | null;
}

export interface ZernioStatusDTO {
  connected: boolean;
  status: 'not_configured' | 'connected' | 'auth_expired' | 'error';
  apiKeyHint: string | null;
  profiles: ZernioProfileDTO[];
  accounts: ZernioAccountDTO[];
  syncedSocialCount: number;
  lastSyncedAt: string | null;
  lastError: string | null;
}

export interface EngagementDraftDTO {
  id: string;
  leadId: string;
  businessName?: string;
  platform: SocialPlatform;
  targetUrl: string | null;
  contentContext: string;
  draftText: string;
  status: 'draft' | 'approved' | 'user_completed' | 'rejected';
  generatedBy: 'deterministic' | 'ai' | 'manual';
  createdAt: string;
}

export interface CampaignConfigDTO {
  recentActivityDays?: number;
  requireWebsiteOpportunity?: boolean;
  minQualificationScore?: number;
  requiredVerificationEvidence?: string[];
  preferredDiscoveryProviders?: Array<'exa_lite' | 'tavily_basic'>;
  aiDailyTokenBudget?: number;
  maxEngagementOpportunitiesPerBusiness?: number;
  scheduleSummary?: string;
  dailyWorkloadLimit?: number;
  geographicPriorityNote?: string;
  industryPriorityNote?: string;
}

export interface CampaignPlatformAnalyticsDTO {
  dailyTarget: number;
  profilesDiscovered: number;
  profilesVerified: number;
  businessesQualified: number;
  businessesRejected: number;
  websitesInvestigated: number;
  websiteOpportunities: number;
  engagementDraftsPrepared: number;
  confirmedEngagement: number;
  contactedCount: number;
  shortfallNote: string | null;
}

export interface CampaignAnalyticsDTO {
  campaignId: string;
  instagram: CampaignPlatformAnalyticsDTO;
  tiktok: CampaignPlatformAnalyticsDTO;
  providerUsage: Array<{ id: string; displayName: string; requestsToday: number; requestsMonth: number; status: string }>;
}

export interface CampaignDTO {
  id: string;
  name: string;
  objective?: string | null;
  description: string | null;
  instagramEnabled?: boolean;
  tiktokEnabled?: boolean;
  instagramDailyTarget?: number;
  tiktokDailyTarget?: number;
  targetCountries: string[];
  targetIndustries: string[];
  targetCities: string[];
  config?: CampaignConfigDTO;
  status: 'draft' | 'active' | 'paused' | 'completed';
  dailyLeadTarget: number;
  timezone: string;
  createdAt: string;
  updatedAt: string;
}

export interface ActivityLogDTO {
  id: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  category: string;
  message: string;
  entityType: string | null;
  entityId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface DashboardSnapshotDTO {
  systemStatus: 'healthy' | 'degraded' | 'offline';
  orchestratorMode: OrchestratorMode;
  uptimeSeconds: number;
  memoryRssMb: number;
  databaseHealthy: boolean;
  activeAgents: number;
  totalAgents: number;
  connectedAiEngines: number;
  totalAiEngines: number;
  connectedSocialAccounts: number;
  businessesDiscovered: number;
  qualifiedLeads: number;
  pendingTasks: number;
  runningTasks: number;
  completedTasks: number;
  failedTasks: number;
  aiTokensToday: number;
  aiTokensMonth: number;
  providerAvailability: Array<{
    id: string;
    name: string;
    providerType: AIProviderType;
    status: AIConnectionState;
    latencyMs: number | null;
  }>;
  recentActivity: ActivityLogDTO[];
  scheduledJobs: ScheduledJobDTO[];
}

export interface SystemDiagnosticsSummaryDTO {
  degradationMode:
    | 'healthy'
    | 'degraded_offline'
    | 'degraded_ai_unavailable'
    | 'degraded_memory_pressure'
    | 'emergency_stopped';
  orchestratorMode: string;
  database: { ok: boolean; journalMode: string; tableCount: number; dbPath: string };
  resources: {
    rssMb: number;
    heapUsedMb: number;
    systemFreeMb: number;
    memoryPressure: 'normal' | 'elevated' | 'critical';
    eventLoopLagMs: number;
    networkOnline: boolean;
  };
  watchdog: {
    running: boolean;
    pid: number | null;
    lastHeartbeatAt: string | null;
    missedHeartbeats: number;
    stallEvents: number;
  };
  browser: {
    available: boolean;
    headlessRunning: boolean;
    activeContexts: number;
    crashRecoveryCount: number;
  };
  reliability: {
    internalSuccessCount: number;
    internalFailureCount: number;
    recoveredFailureCount: number;
    duplicatePreventedCount: number;
    externalUnavailableCount: number;
    unsupportedPlatformActionCount: number;
    authRequiredCount: number;
    eligibleCoreCompletionRatePct: number | null;
    recoveryRatePct: number | null;
  };
  checkedAt: string;
}

export type BrowserPreferenceChannel = 'auto' | 'msedge' | 'chrome' | 'chromium' | 'brave';

export interface DetectedBrowserOptionDTO {
  id: Exclude<BrowserPreferenceChannel, 'auto'>;
  name: string;
  available: boolean;
  executablePath: string | null;
  playwrightChannel: 'msedge' | 'chrome' | 'chromium' | null;
  officialSupport: boolean;
  note: string;
}

export interface AppSettingsDTO {
  theme: 'dark' | 'light';
  advancedMode: boolean;
  intelligenceMode: AIIntelligenceMode;
  taskModelPreferences: Record<string, { connectionId?: string; modelId?: string }>;
  minimizeToTray: boolean;
  defaultTimezone: string;
  workerConcurrency: number;
  defaultDailyRequestBudget: number;
  defaultMonthlyTokenBudget: number;
  allowPremiumFallback: boolean;
  websiteAuditMaxLinks: number;
  websiteAuditTimeoutMs: number;
  browserHeadlessDefault: boolean;
  browserPreference: BrowserPreferenceChannel;
  braveExecutablePath: string | null;
  internalApiEnabled: boolean;
  internalApiPort: number;
}
