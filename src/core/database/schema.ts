import {
  pgTable,
  text,
  integer,
  boolean,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// 1. settings
export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: text('updated_at').notNull(),
});

// 2. ai_connections (credentials stored in OS-backed SecretStore, referenced by secretRef)
export const aiConnections = pgTable(
  'ai_connections',
  {
    id: text('id').primaryKey(),
    providerType: text('provider_type').notNull(),
    name: text('name').notNull(),
    authMethod: text('auth_method').notNull().default('api_key'),
    secretRef: text('secret_ref'),
    apiKeyHint: text('api_key_hint'),
    baseUrl: text('base_url').notNull().default(''),
    modelIdentifier: text('model_identifier'),
    defaultModel: text('default_model'),
    enabled: boolean('enabled').notNull().default(true),
    status: text('status').notNull().default('not_configured'),
    requestTimeoutMs: integer('request_timeout_ms').notNull().default(30000),
    maxOutputTokens: integer('max_output_tokens').notNull().default(1024),
    dailyRequestBudget: integer('daily_request_budget').notNull().default(250),
    monthlyTokenBudget: integer('monthly_token_budget').notNull().default(2000000),
    rateLimitRpm: integer('rate_limit_rpm').notNull().default(30),
    quotaResetHourUtc: integer('quota_reset_hour_utc').notNull().default(0),
    cliPath: text('cli_path'),
    cliVersion: text('cli_version'),
    detectedRoutesJson: text('detected_routes_json').notNull().default('[]'),
    authState: text('auth_state').notNull().default('not_signed_in'),
    usageState: text('usage_state').notNull().default('unknown'),
    usageSnapshotJson: text('usage_snapshot_json'),
    accountEmail: text('account_email'),
    accountLabel: text('account_label'),
    accountPlan: text('account_plan'),
    accountExternalId: text('account_external_id'),
    profileDir: text('profile_dir'),
    isActiveAccount: boolean('is_active_account').notNull().default(true),
    authVerifiedAt: text('auth_verified_at'),
    allowPremiumRouting: boolean('allow_premium_routing').notNull().default(false),
    capabilitiesJson: text('capabilities_json').notNull().default('[]'),
    lastSuccessfulRequestAt: text('last_successful_request_at'),
    lastError: text('last_error'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_ai_connections_provider_type').on(table.providerType),
    index('idx_ai_connections_enabled').on(table.enabled),
  ]
);

// 3. ai_models
export const aiModels = pgTable(
  'ai_models',
  {
    id: text('id').primaryKey(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => aiConnections.id, { onDelete: 'cascade' }),
    modelId: text('model_id').notNull(),
    displayName: text('display_name').notNull(),
    description: text('description'),
    contextWindow: integer('context_window'),
    maxOutputTokens: integer('max_output_tokens'),
    capabilitiesJson: text('capabilities_json').notNull().default('[]'),
    reasoningEffortsJson: text('reasoning_efforts_json').notNull().default('[]'),
    defaultReasoningEffort: text('default_reasoning_effort'),
    isDefault: boolean('is_default').notNull().default(false),
    isAvailable: boolean('is_available').notNull().default(true),
    discoveredAt: text('discovered_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_ai_models_conn_model').on(table.connectionId, table.modelId),
    index('idx_ai_models_connection').on(table.connectionId),
  ]
);

// 4. ai_usage
export const aiUsage = pgTable(
  'ai_usage',
  {
    id: text('id').primaryKey(),
    connectionId: text('connection_id').references(() => aiConnections.id, {
      onDelete: 'set null',
    }),
    providerType: text('provider_type').notNull(),
    modelId: text('model_id').notNull(),
    taskCategory: text('task_category').notNull(),
    taskId: text('task_id'),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    totalTokens: integer('total_tokens').notNull().default(0),
    latencyMs: integer('latency_ms').notNull().default(0),
    cached: boolean('cached').notNull().default(false),
    success: boolean('success').notNull().default(true),
    errorCode: text('error_code'),
    dateKey: text('date_key').notNull(),
    monthKey: text('month_key').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_ai_usage_conn_date').on(table.connectionId, table.dateKey),
    index('idx_ai_usage_conn_month').on(table.connectionId, table.monthKey),
    index('idx_ai_usage_date').on(table.dateKey),
    index('idx_ai_usage_month').on(table.monthKey),
    index('idx_ai_usage_created').on(table.createdAt),
  ]
);

// 5. ai_request_cache
export const aiRequestCache = pgTable(
  'ai_request_cache',
  {
    cacheKey: text('cache_key').primaryKey(),
    taskCategory: text('task_category').notNull(),
    modelId: text('model_id').notNull(),
    promptHash: text('prompt_hash').notNull(),
    responseText: text('response_text').notNull(),
    responseJson: text('response_json'),
    hitCount: integer('hit_count').notNull().default(0),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
    lastAccessedAt: text('last_accessed_at').notNull(),
  },
  (table) => [
    index('idx_ai_request_cache_expires').on(table.expiresAt),
    index('idx_ai_request_cache_category').on(table.taskCategory),
  ]
);

// 6. provider_health
export const providerHealth = pgTable('provider_health', {
  connectionId: text('connection_id')
    .primaryKey()
    .references(() => aiConnections.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('not_configured'),
  latencyMs: integer('latency_ms'),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  circuitState: text('circuit_state').notNull().default('closed'),
  circuitOpenedAt: text('circuit_opened_at'),
  retryAfterAt: text('retry_after_at'),
  lastCheckedAt: text('last_checked_at'),
  lastError: text('last_error'),
  updatedAt: text('updated_at').notNull(),
});

// 7. agents
export const agents = pgTable(
  'agents',
  {
    id: text('id').primaryKey(),
    agentType: text('agent_type').notNull().unique(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    status: text('status').notNull().default('idle'),
    assignedConnectionId: text('assigned_connection_id').references(() => aiConnections.id, {
      onDelete: 'set null',
    }),
    scheduleCron: text('schedule_cron'),
    executionBudgetDaily: integer('execution_budget_daily').notNull().default(100),
    executionsToday: integer('executions_today').notNull().default(0),
    budgetDateKey: text('budget_date_key').notNull(),
    lastRunAt: text('last_run_at'),
    nextScheduledRunAt: text('next_scheduled_run_at'),
    lastError: text('last_error'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_agents_status').on(table.status)]
);

// 8. agent_runs
export const agentRuns = pgTable(
  'agent_runs',
  {
    id: text('id').primaryKey(),
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    taskId: text('task_id'),
    status: text('status').notNull(),
    startedAt: text('started_at').notNull(),
    completedAt: text('completed_at'),
    durationMs: integer('duration_ms'),
    summary: text('summary'),
    errorMessage: text('error_message'),
    tokensUsed: integer('tokens_used').notNull().default(0),
  },
  (table) => [
    index('idx_agent_runs_agent').on(table.agentId),
    index('idx_agent_runs_started').on(table.startedAt),
  ]
);

// 9. agent_memory
export const agentMemory = pgTable(
  'agent_memory',
  {
    id: text('id').primaryKey(),
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    memoryKey: text('memory_key').notNull(),
    valueJson: text('value_json').notNull(),
    expiresAt: text('expires_at'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [uniqueIndex('uq_agent_memory_key').on(table.agentId, table.memoryKey)]
);

// 10. task_queue
export const taskQueue = pgTable(
  'task_queue',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id'),
    taskType: text('task_type').notNull(),
    assignedAgent: text('assigned_agent'),
    priority: integer('priority').notNull().default(50),
    payloadJson: text('payload_json').notNull().default('{}'),
    status: text('status').notNull().default('pending'),
    createdAt: text('created_at').notNull(),
    scheduledFor: text('scheduled_for'),
    startedAt: text('started_at'),
    completedAt: text('completed_at'),
    retryCount: integer('retry_count').notNull().default(0),
    maxRetries: integer('max_retries').notNull().default(3),
    timeoutMs: integer('timeout_ms').notNull().default(60000),
    idempotencyKey: text('idempotency_key'),
    resultJson: text('result_json'),
    recordsProcessed: integer('records_processed').notNull().default(0),
    resultsProduced: integer('results_produced').notNull().default(0),
    zeroRecordsReason: text('zero_records_reason'),
    errorMessage: text('error_message'),
    parentTaskId: text('parent_task_id'),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: text('lease_expires_at'),
    heartbeatAt: text('heartbeat_at'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_task_queue_status_priority').on(table.status, table.priority, table.scheduledFor),
    index('idx_task_queue_lease').on(table.status, table.leaseExpiresAt),
    index('idx_task_queue_status_created').on(table.status, table.createdAt),
    index('idx_task_queue_created').on(table.createdAt),
    index('idx_task_queue_session').on(table.sessionId),
    uniqueIndex('uq_task_queue_idempotency').on(table.idempotencyKey),
  ]
);

// 11. task_attempts
export const taskAttempts = pgTable(
  'task_attempts',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => taskQueue.id, { onDelete: 'cascade' }),
    attemptNumber: integer('attempt_number').notNull(),
    workerId: text('worker_id').notNull(),
    status: text('status').notNull(),
    startedAt: text('started_at').notNull(),
    completedAt: text('completed_at'),
    errorMessage: text('error_message'),
  },
  (table) => [
    index('idx_task_attempts_task').on(table.taskId),
    index('idx_task_attempts_started').on(table.startedAt),
  ]
);

// 12. social_accounts
export const socialAccounts = pgTable(
  'social_accounts',
  {
    id: text('id').primaryKey(),
    platform: text('platform').notNull(),
    accountIdentifier: text('account_identifier'),
    username: text('username'),
    displayName: text('display_name'),
    profilePictureUrl: text('profile_picture_url'),
    externalProvider: text('external_provider'),
    externalProfileId: text('external_profile_id'),
    connectionHealth: text('connection_health').notNull().default('unknown'),
    healthDetailsJson: text('health_details_json'),
    connectionType: text('connection_type').notNull().default('not_configured'),
    secretRef: text('secret_ref'),
    grantedPermissionsJson: text('granted_permissions_json').notNull().default('[]'),
    status: text('status').notNull().default('not_configured'),
    lastVerifiedAt: text('last_verified_at'),
    authExpiresAt: text('auth_expires_at'),
    accountType: text('account_type'),
    integrationLane: text('integration_lane'),
    platformUserId: text('platform_user_id'),
    profileUrl: text('profile_url'),
    accountMetadataJson: text('account_metadata_json').notNull().default('{}'),
    supportedOperationsJson: text('supported_operations_json').notNull().default('[]'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_social_accounts_platform').on(table.platform)]
);

// 13. social_profiles
export const socialProfiles = pgTable(
  'social_profiles',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id').references(() => businesses.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    handle: text('handle').notNull(),
    profileUrl: text('profile_url').notNull(),
    displayName: text('display_name'),
    category: text('category'),
    location: text('location'),
    websiteLink: text('website_link'),
    profileImageUrl: text('profile_image_url'),
    followersCount: integer('followers_count'),
    postsCount: integer('posts_count'),
    bioText: text('bio_text'),
    lastPostAt: text('last_post_at'),
    isActive: boolean('is_active'),
    discoverySource: text('discovery_source'),
    verificationStatus: text('verification_status').notNull().default('unverified_business'),
    activityStatus: text('activity_status').notNull().default('activity_unavailable'),
    verificationEvidenceJson: text('verification_evidence_json').notNull().default('{}'),
    verifiedAt: text('verified_at'),
    fetchedAt: text('fetched_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_social_profiles_platform_handle').on(table.platform, table.handle),
    index('idx_social_profiles_business').on(table.businessId),
    index('idx_social_profiles_platform').on(table.platform),
  ]
);

// 14. businesses
export const businesses = pgTable(
  'businesses',
  {
    id: text('id').primaryKey(),
    campaignId: text('campaign_id'),
    name: text('name').notNull(),
    normalizedName: text('normalized_name').notNull(),
    country: text('country').notNull(),
    city: text('city'),
    address: text('address'),
    industry: text('industry').notNull(),
    websiteUrl: text('website_url'),
    normalizedDomain: text('normalized_domain'),
    publicEmail: text('public_email'),
    publicPhone: text('public_phone'),
    instagramUrl: text('instagram_url'),
    tiktokUrl: text('tiktok_url'),
    discoverySource: text('discovery_source').notNull(),
    sourceReference: text('source_reference'),
    discoveredAt: text('discovered_at').notNull(),
    verificationStatus: text('verification_status').notNull().default('unverified'),
    verificationConfidence: integer('verification_confidence'),
    dedupeKey: text('dedupe_key').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_businesses_dedupe').on(table.dedupeKey),
    index('idx_businesses_country_industry').on(table.country, table.industry),
    index('idx_businesses_domain').on(table.normalizedDomain),
    index('idx_businesses_campaign').on(table.campaignId),
  ]
);

// 15. business_contacts
export const businessContacts = pgTable(
  'business_contacts',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    contactType: text('contact_type').notNull(),
    value: text('value').notNull(),
    source: text('source').notNull(),
    verified: boolean('verified').notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_business_contacts_business').on(table.businessId),
    uniqueIndex('uq_business_contacts_val').on(table.businessId, table.contactType, table.value),
  ]
);

// 16. website_audits
export const websiteAudits = pgTable(
  'website_audits',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    finalUrl: text('final_url'),
    auditEngine: text('audit_engine').notNull(),
    status: text('status').notNull(),
    websiteClassification: text('website_classification'),
    qualityScore: integer('quality_score'),
    coveragePct: integer('coverage_pct'),
    httpStatus: integer('http_status'),
    isReachable: boolean('is_reachable').notNull().default(false),
    hasHttps: boolean('has_https').notNull().default(false),
    hasMobileViewport: boolean('has_mobile_viewport'),
    responsiveIndicator: boolean('responsive_indicator'),
    horizontalOverflowMobile: boolean('horizontal_overflow_mobile'),
    pageTitle: text('page_title'),
    metaDescription: text('meta_description'),
    brokenInternalLinksCount: integer('broken_internal_links_count').notNull().default(0),
    checkedInternalLinksCount: integer('checked_internal_links_count').notNull().default(0),
    hasContactInfo: boolean('has_contact_info').notNull().default(false),
    hasBookingIndicator: boolean('has_booking_indicator').notNull().default(false),
    accessibilityScore: integer('accessibility_score'),
    performanceLoadMs: integer('performance_load_ms'),
    findingsJson: text('findings_json').notNull().default('[]'),
    categoryScoresJson: text('category_scores_json').notNull().default('[]'),
    screenshotPath: text('screenshot_path'),
    desktopScreenshotPath: text('desktop_screenshot_path'),
    mobileScreenshotPath: text('mobile_screenshot_path'),
    auditedAt: text('audited_at').notNull(),
  },
  (table) => [
    index('idx_website_audits_business').on(table.businessId),
    index('idx_website_audits_business_date').on(table.businessId, table.auditedAt),
    index('idx_website_audits_date').on(table.auditedAt),
  ]
);

// 17. leads
export const leads = pgTable(
  'leads',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .unique()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    primaryPlatform: text('primary_platform'),
    stage: text('stage').notNull().default('new'),
    crmStage: text('crm_stage').notNull().default('discovered'),
    score: integer('score').notNull().default(0),
    websiteStatus: text('website_status'),
    websiteQualityScore: integer('website_quality_score'),
    verificationConfidence: integer('verification_confidence'),
    recommendedService: text('recommended_service'),
    engagementStatus: text('engagement_status').notNull().default('not_started'),
    outreachStatus: text('outreach_status').notNull().default('not_contacted'),
    doNotContact: boolean('do_not_contact').notNull().default(false),
    rejectionReason: text('rejection_reason'),
    aiSummary: text('ai_summary'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_leads_score').on(table.score),
    index('idx_leads_stage').on(table.stage),
    index('idx_leads_crm_stage').on(table.crmStage),
    index('idx_leads_platform').on(table.primaryPlatform),
  ]
);

// 18. lead_scores
export const leadScores = pgTable(
  'lead_scores',
  {
    id: text('id').primaryKey(),
    leadId: text('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    score: integer('score').notNull(),
    reasonsJson: text('reasons_json').notNull().default('[]'),
    scoringVersion: text('scoring_version').notNull().default('1.0.0'),
    calculatedBy: text('calculated_by').notNull().default('deterministic'),
    calculatedAt: text('calculated_at').notNull(),
  },
  (table) => [
    index('idx_lead_scores_lead').on(table.leadId),
    index('idx_lead_scores_lead_date').on(table.leadId, table.calculatedAt),
  ]
);

// 19. campaigns
export const campaigns = pgTable('campaigns', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  objective: text('objective'),
  description: text('description'),
  instagramEnabled: boolean('instagram_enabled').notNull().default(true),
  tiktokEnabled: boolean('tiktok_enabled').notNull().default(true),
  instagramDailyTarget: integer('instagram_daily_target').notNull().default(30),
  tiktokDailyTarget: integer('tiktok_daily_target').notNull().default(30),
  targetCountriesJson: text('target_countries_json').notNull().default('[]'),
  targetCitiesJson: text('target_cities_json').notNull().default('[]'),
  targetIndustriesJson: text('target_industries_json').notNull().default('[]'),
  configJson: text('config_json').notNull().default('{}'),
  status: text('status').notNull().default('draft'),
  dailyLeadTarget: integer('daily_lead_target').notNull().default(60),
  timezone: text('timezone').notNull().default('America/New_York'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

// 20. engagement_drafts
export const engagementDrafts = pgTable(
  'engagement_drafts',
  {
    id: text('id').primaryKey(),
    leadId: text('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    targetUrl: text('target_url'),
    contentContext: text('content_context').notNull(),
    draftText: text('draft_text').notNull(),
    status: text('status').notNull().default('draft'),
    generatedBy: text('generated_by').notNull().default('deterministic'),
    dedupeHash: text('dedupe_hash').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_engagement_drafts_lead').on(table.leadId),
    uniqueIndex('uq_engagement_drafts_dedupe').on(table.leadId, table.dedupeHash),
  ]
);

// 21. engagement_history
export const engagementHistory = pgTable(
  'engagement_history',
  {
    id: text('id').primaryKey(),
    leadId: text('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    draftId: text('draft_id').references(() => engagementDrafts.id, {
      onDelete: 'set null',
    }),
    platform: text('platform').notNull(),
    actionType: text('action_type').notNull(),
    executionMode: text('execution_mode').notNull().default('user_assisted'),
    targetUrl: text('target_url'),
    contentText: text('content_text'),
    outcome: text('outcome').notNull(),
    executedAt: text('executed_at').notNull(),
  },
  (table) => [index('idx_engagement_history_lead').on(table.leadId)]
);

// 22. analytics_events
export const analyticsEvents = pgTable(
  'analytics_events',
  {
    id: text('id').primaryKey(),
    eventType: text('event_type').notNull(),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    numericValue: integer('numeric_value'),
    payloadJson: text('payload_json'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_analytics_events_type_date').on(table.eventType, table.createdAt),
  ]
);

// 23. activity_logs
export const activityLogs = pgTable(
  'activity_logs',
  {
    id: text('id').primaryKey(),
    level: text('level').notNull().default('info'),
    category: text('category').notNull(),
    message: text('message').notNull(),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    metadataJson: text('metadata_json'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_activity_logs_created').on(table.createdAt),
    index('idx_activity_logs_level_cat').on(table.level, table.category),
    index('idx_activity_logs_level_created').on(table.level, table.createdAt),
  ]
);

// 24. scheduled_jobs
export const scheduledJobs = pgTable(
  'scheduled_jobs',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    jobType: text('job_type').notNull(),
    agentType: text('agent_type'),
    scheduleType: text('schedule_type').notNull(),
    cronExpression: text('cron_expression'),
    runAt: text('run_at'),
    timezone: text('timezone').notNull().default('UTC'),
    enabled: boolean('enabled').notNull().default(true),
    payloadJson: text('payload_json').notNull().default('{}'),
    lastRunAt: text('last_run_at'),
    nextRunAt: text('next_run_at'),
    lastStatus: text('last_status'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_scheduled_jobs_next').on(table.enabled, table.nextRunAt)]
);

// 25. task_checkpoints
export const taskCheckpoints = pgTable(
  'task_checkpoints',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => taskQueue.id, { onDelete: 'cascade' }),
    stepName: text('step_name').notNull(),
    stepIndex: integer('step_index').notNull(),
    stateJson: text('state_json').notNull().default('{}'),
    completedAt: text('completed_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_task_checkpoints_task_step').on(table.taskId, table.stepName),
    index('idx_task_checkpoints_task').on(table.taskId),
  ]
);

// 26. action_dedupe_ledger
export const actionDedupeLedger = pgTable(
  'action_dedupe_ledger',
  {
    dedupeKey: text('dedupe_key').primaryKey(),
    actionType: text('action_type').notNull(),
    entityId: text('entity_id'),
    status: text('status').notNull().default('in_progress'),
    resultJson: text('result_json'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_action_dedupe_type').on(table.actionType)]
);

// 27. reliability_events
export const reliabilityEvents = pgTable(
  'reliability_events',
  {
    id: text('id').primaryKey(),
    category: text('category').notNull(),
    component: text('component').notNull(),
    taskId: text('task_id'),
    detail: text('detail').notNull(),
    metadataJson: text('metadata_json'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_reliability_events_category').on(table.category, table.createdAt),
    index('idx_reliability_events_created').on(table.createdAt),
  ]
);

// 28. discovery_sources
export const discoverySources = pgTable(
  'discovery_sources',
  {
    id: text('id').primaryKey(),
    providerId: text('provider_id').notNull().unique(),
    displayName: text('display_name').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    commercialUsePermitted: boolean('commercial_use_permitted').notNull().default(true),
    licenseName: text('license_name').notNull(),
    status: text('status').notNull().default('ready'),
    lastCheckedAt: text('last_checked_at'),
    lastSyncedAt: text('last_synced_at'),
    configJson: text('config_json').notNull().default('{}'),
    lastError: text('last_error'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_discovery_sources_provider').on(table.providerId)]
);

// 29. social_posts
export const socialPosts = pgTable(
  'social_posts',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    socialProfileId: text('social_profile_id').references(() => socialProfiles.id, {
      onDelete: 'set null',
    }),
    platform: text('platform').notNull(),
    postUrl: text('post_url').notNull(),
    caption: text('caption'),
    publishedAt: text('published_at'),
    mediaType: text('media_type'),
    fetchedAt: text('fetched_at').notNull(),
    selectedForEngagement: boolean('selected_for_engagement').notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_social_posts_url').on(table.businessId, table.postUrl),
    index('idx_social_posts_business').on(table.businessId),
  ]
);

// 30. daily_work_sessions (12-state work-session state machine)
export const dailyWorkSessions = pgTable(
  'daily_work_sessions',
  {
    id: text('id').primaryKey(),
    campaignId: text('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('idle'),
    currentStage: text('current_stage'),
    currentAgent: text('current_agent'),
    currentTask: text('current_task'),
    statusMessage: text('status_message').notNull().default('Ready to start your day'),
    startedAt: text('started_at'),
    pausedAt: text('paused_at'),
    breakEndsAt: text('break_ends_at'),
    endedAt: text('ended_at'),
    completedAt: text('completed_at'),
    elapsedSeconds: integer('elapsed_seconds').notNull().default(0),
    plannedWorkloadJson: text('planned_workload_json').notNull().default('{}'),
    completedWorkloadJson: text('completed_workload_json').notNull().default('{}'),
    preflightJson: text('preflight_json'),
    stageProgressJson: text('stage_progress_json').notNull().default('[]'),
    instagramProgressJson: text('instagram_progress_json').notNull().default('{}'),
    tiktokProgressJson: text('tiktok_progress_json').notNull().default('{}'),
    errorMessage: text('error_message'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_daily_work_sessions_status').on(table.status),
    index('idx_daily_work_sessions_created').on(table.createdAt),
  ]
);

// 31. daily_reports (permanent daily completion reports)
export const dailyReports = pgTable(
  'daily_reports',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id').references(() => dailyWorkSessions.id, { onDelete: 'set null' }),
    dateKey: text('date_key').notNull(),
    campaignId: text('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    businessesDiscovered: integer('businesses_discovered').notNull().default(0),
    businessesVerified: integer('businesses_verified').notNull().default(0),
    qualifiedLeads: integer('qualified_leads').notNull().default(0),
    businessesWithoutWebsite: integer('businesses_without_website').notNull().default(0),
    businessesWithOpportunity: integer('businesses_with_opportunity').notNull().default(0),
    websitesAudited: integer('websites_audited').notNull().default(0),
    relevantPostsIdentified: integer('relevant_posts_identified').notNull().default(0),
    engagementDraftsPrepared: integer('engagement_drafts_prepared').notNull().default(0),
    confirmedEngagementActions: integer('confirmed_engagement_actions').notNull().default(0),
    failedOrSkippedTasks: integer('failed_or_skipped_tasks').notNull().default(0),
    aiRequests: integer('ai_requests').notNull().default(0),
    aiTokens: integer('ai_tokens').notNull().default(0),
    providerErrors: integer('provider_errors').notNull().default(0),
    sessionDurationSeconds: integer('session_duration_seconds').notNull().default(0),
    remainingOpportunities: integer('remaining_opportunities').notNull().default(0),
    summaryText: text('summary_text'),
    instagramMetricsJson: text('instagram_metrics_json').notNull().default('{}'),
    tiktokMetricsJson: text('tiktok_metrics_json').notNull().default('{}'),
    reportJson: text('report_json').notNull().default('{}'),
    generatedAt: text('generated_at').notNull(),
  },
  (table) => [
    index('idx_daily_reports_date').on(table.dateKey),
    index('idx_daily_reports_session').on(table.sessionId),
  ]
);

// 32. outreach_records (persistent client relationship & outreach history)
export const outreachRecords = pgTable(
  'outreach_records',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    leadId: text('lead_id').references(() => leads.id, { onDelete: 'set null' }),
    platform: text('platform').notNull(),
    eventType: text('event_type').notNull(), // discovered | verified | qualified | engagement_prepared | engagement_confirmed | outreach_prepared | contacted | replied | interested | demo_requested | proposal_sent | client_acquired | not_interested | do_not_contact | note
    status: text('status').notNull().default('recorded'),
    messageText: text('message_text'),
    notes: text('notes'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_outreach_records_business').on(table.businessId),
    index('idx_outreach_records_lead').on(table.leadId),
  ]
);

// 33. search_providers (Exa Lite & Tavily Basic external discovery providers)
export const searchProviders = pgTable('search_providers', {
  id: text('id').primaryKey(), // exa_lite | tavily_basic
  displayName: text('display_name').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  priority: integer('priority').notNull().default(1),
  preferredPlatform: text('preferred_platform').notNull().default('all'), // all | instagram | tiktok
  secretRef: text('secret_ref'),
  apiKeyHint: text('api_key_hint'),
  status: text('status').notNull().default('not_configured'), // not_configured | connected | error | rate_limited | budget_exhausted
  dailyBudget: integer('daily_budget').notNull().default(80),
  monthlyBudget: integer('monthly_budget').notNull().default(2500),
  allowPaidUsage: boolean('allow_paid_usage').notNull().default(false),
  requestsToday: integer('requests_today').notNull().default(0),
  requestsMonth: integer('requests_month').notNull().default(0),
  successfulResults: integer('successful_results').notNull().default(0),
  usageDateKey: text('usage_date_key').notNull(),
  usageMonthKey: text('usage_month_key').notNull(),
  lastSuccessfulAt: text('last_successful_at'),
  lastError: text('last_error'),
  capabilitiesJson: text('capabilities_json').notNull().default('{}'),
  updatedAt: text('updated_at').notNull(),
});

// 34. search_provider_cache (reusable discovery query cache & duplicate search prevention)
export const searchProviderCache = pgTable(
  'search_provider_cache',
  {
    cacheKey: text('cache_key').primaryKey(),
    providerId: text('provider_id').notNull(),
    platform: text('platform').notNull(),
    queryText: text('query_text').notNull(),
    responseJson: text('response_json').notNull(),
    hitCount: integer('hit_count').notNull().default(0),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_search_cache_expires').on(table.expiresAt)]
);

export type DatabaseSchema = {
  settings: typeof settings;
  aiConnections: typeof aiConnections;
  aiModels: typeof aiModels;
  aiUsage: typeof aiUsage;
  aiRequestCache: typeof aiRequestCache;
  providerHealth: typeof providerHealth;
  agents: typeof agents;
  agentRuns: typeof agentRuns;
  agentMemory: typeof agentMemory;
  taskQueue: typeof taskQueue;
  taskAttempts: typeof taskAttempts;
  socialAccounts: typeof socialAccounts;
  socialProfiles: typeof socialProfiles;
  socialPosts: typeof socialPosts;
  businesses: typeof businesses;
  businessContacts: typeof businessContacts;
  websiteAudits: typeof websiteAudits;
  leads: typeof leads;
  leadScores: typeof leadScores;
  campaigns: typeof campaigns;
  engagementDrafts: typeof engagementDrafts;
  engagementHistory: typeof engagementHistory;
  analyticsEvents: typeof analyticsEvents;
  activityLogs: typeof activityLogs;
  scheduledJobs: typeof scheduledJobs;
  taskCheckpoints: typeof taskCheckpoints;
  actionDedupeLedger: typeof actionDedupeLedger;
  reliabilityEvents: typeof reliabilityEvents;
  discoverySources: typeof discoverySources;
  dailyWorkSessions: typeof dailyWorkSessions;
  dailyReports: typeof dailyReports;
  outreachRecords: typeof outreachRecords;
  searchProviders: typeof searchProviders;
  searchProviderCache: typeof searchProviderCache;
};
