import {
  pgTable,
  text,
  integer,
  boolean,
  jsonb,
  timestamp,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';

// ============================================================================
// 1. Identity & Multi-Tenant Workspace Isolation (Neon PostgreSQL Compatible)
// ============================================================================

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    displayName: text('display_name').notNull(),
    role: text('role').notNull().default('owner'), // owner | member
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('users_email_uidx').on(t.email)]
);

export const workspaces = pgTable(
  'workspaces',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('active'), // active | paused | archived
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('workspaces_slug_uidx').on(t.slug)]
);

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('owner'), // owner | admin | operator | viewer
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('workspace_members_ws_user_uidx').on(t.workspaceId, t.userId),
    index('workspace_members_ws_idx').on(t.workspaceId),
  ]
);

// ============================================================================
// 2. Campaigns, Social Accounts & AI Providers
// ============================================================================

export const campaigns = pgTable(
  'campaigns',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    targetCountries: jsonb('target_countries').$type<string[]>().notNull().default(['US']),
    targetIndustries: jsonb('target_industries').$type<string[]>().notNull().default(['Salons']),
    dailyLeadTarget: integer('daily_lead_target').notNull().default(30),
    timezone: text('timezone').notNull().default('UTC'),
    status: text('status').notNull().default('draft'), // draft | active | paused | completed | archived
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('campaigns_ws_status_idx').on(t.workspaceId, t.status)]
);

export const socialAccounts = pgTable(
  'social_accounts',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(), // instagram | tiktok | facebook | linkedin
    accountIdentifier: text('account_identifier').notNull(),
    username: text('username'),
    displayName: text('display_name'),
    profilePictureUrl: text('profile_picture_url'),
    externalProvider: text('external_provider').notNull().default('zernio'),
    externalProfileId: text('external_profile_id'),
    connectionType: text('connection_type').notNull().default('official_oauth'),
    connectionHealth: text('connection_health').notNull().default('disconnected'),
    healthDetails: jsonb('health_details').$type<Record<string, unknown>>().default({}),
    secretRef: text('secret_ref'), // OS safeStorage pointer only (never plaintext secret)
    grantedPermissions: jsonb('granted_permissions').$type<string[]>().notNull().default([]),
    status: text('status').notNull().default('not_configured'),
    lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }),
    authExpiresAt: timestamp('auth_expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('social_accounts_ws_plat_id_uidx').on(
      t.workspaceId,
      t.platform,
      t.accountIdentifier
    ),
    index('social_accounts_ws_idx').on(t.workspaceId),
  ]
);

export const aiProviders = pgTable(
  'ai_providers',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    providerType: text('provider_type').notNull(), // freellmapi | ollama | openai_codex | claude | google_antigravity | ...
    name: text('name').notNull(),
    authMethod: text('auth_method').notNull().default('api_key'),
    secretRef: text('secret_ref'), // OS safeStorage pointer only
    apiKeyHint: text('api_key_hint'),
    baseUrl: text('base_url').notNull(),
    defaultModel: text('default_model'),
    enabled: boolean('enabled').notNull().default(true),
    status: text('status').notNull().default('not_configured'),
    authState: text('auth_state').notNull().default('not_configured'),
    usageState: text('usage_state').notNull().default('unknown'),
    dailyRequestBudget: integer('daily_request_budget').notNull().default(35000),
    monthlyTokenBudget: integer('monthly_token_budget').notNull().default(2000000),
    rateLimitRpm: integer('rate_limit_rpm').notNull().default(30),
    allowPremiumRouting: boolean('allow_premium_routing').notNull().default(false),
    capabilities: jsonb('capabilities').$type<string[]>().notNull().default([]),
    accountEmail: text('account_email'),
    accountPlan: text('account_plan'),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('ai_providers_ws_type_idx').on(t.workspaceId, t.providerType)]
);

// ============================================================================
// 3. Discovery, Businesses, Profiles, Evidence & Leads CRM
// ============================================================================

export const businessCandidates = pgTable(
  'business_candidates',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    campaignId: text('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    source: text('source').notNull(), // overture_maps | foursquare | manual | csv_import
    sourceExternalId: text('source_external_id'),
    dedupeHash: text('dedupe_hash').notNull(),
    rawName: text('raw_name').notNull(),
    country: text('country').notNull(),
    city: text('city'),
    industry: text('industry').notNull(),
    followerCount: integer('follower_count'),
    status: text('status').notNull().default('pending'), // pending | verified | promoted | rejected
    rejectionReason: text('rejection_reason'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    discoveredAt: timestamp('discovered_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('business_candidates_ws_dedupe_uidx').on(t.workspaceId, t.dedupeHash),
    index('business_candidates_ws_status_idx').on(t.workspaceId, t.status),
  ]
);

export const businesses = pgTable(
  'businesses',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    normalizedName: text('normalized_name').notNull(),
    country: text('country').notNull(),
    city: text('city'),
    industry: text('industry').notNull(),
    websiteUrl: text('website_url'),
    normalizedDomain: text('normalized_domain'),
    publicEmail: text('public_email'),
    publicPhone: text('public_phone'),
    instagramUrl: text('instagram_url'),
    tiktokUrl: text('tiktok_url'),
    discoverySource: text('discovery_source').notNull(),
    verificationStatus: text('verification_status').notNull().default('unverified'),
    discoveredAt: timestamp('discovered_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('businesses_ws_norm_name_country_uidx').on(
      t.workspaceId,
      t.normalizedName,
      t.country
    ),
    index('businesses_ws_country_ind_idx').on(t.workspaceId, t.country, t.industry),
  ]
);

export const businessProfiles = pgTable(
  'business_profiles',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(), // instagram | tiktok
    handle: text('handle').notNull(),
    profileUrl: text('profile_url').notNull(),
    bioText: text('bio_text'),
    followerCount: integer('follower_count'),
    postCount: integer('post_count'),
    lastPostAt: timestamp('last_post_at', { withTimezone: true }),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('business_profiles_ws_plat_handle_uidx').on(
      t.workspaceId,
      t.platform,
      t.handle
    ),
    index('business_profiles_biz_idx').on(t.businessId),
  ]
);

export const businessEvidence = pgTable(
  'business_evidence',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    evidenceType: text('evidence_type').notNull(), // location | website_check | social_activity | ai_authenticity
    certainty: text('certainty').notNull().default('heuristic'), // confirmed | heuristic
    summary: text('summary').notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    collectedAt: timestamp('collected_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('business_evidence_ws_biz_idx').on(t.workspaceId, t.businessId)]
);

export const leads = pgTable(
  'leads',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    campaignId: text('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    score: integer('score').notNull().default(0),
    stage: text('stage').notNull().default('new'), // new | qualified | drafting | engaged | replied | won | archived
    scoreReasons: jsonb('score_reasons').$type<unknown[]>().notNull().default([]),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('leads_ws_biz_uidx').on(t.workspaceId, t.businessId),
    index('leads_ws_score_idx').on(t.workspaceId, t.score),
  ]
);

export const websiteAudits = pgTable(
  'website_audits',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    auditEngine: text('audit_engine').notNull().default('http_deterministic'),
    status: text('status').notNull().default('completed'),
    httpStatus: integer('http_status'),
    isReachable: boolean('is_reachable').notNull().default(false),
    hasHttps: boolean('has_https').notNull().default(false),
    hasMobileViewport: boolean('has_mobile_viewport'),
    responsiveIndicator: boolean('responsive_indicator'),
    hasBookingIndicator: boolean('has_booking_indicator').notNull().default(false),
    brokenInternalLinksCount: integer('broken_internal_links_count').notNull().default(0),
    accessibilityScore: integer('accessibility_score'),
    performanceLoadMs: integer('performance_load_ms'),
    findings: jsonb('findings').$type<unknown[]>().notNull().default([]),
    auditedAt: timestamp('audited_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('website_audits_ws_biz_idx').on(t.workspaceId, t.businessId)]
);

// ============================================================================
// 4. Social Posts, Engagement, Approvals & Publishing
// ============================================================================

export const socialPosts = pgTable(
  'social_posts',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    externalPostId: text('external_post_id').notNull(),
    postUrl: text('post_url'),
    caption: text('caption'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    selectedForEngagement: boolean('selected_for_engagement').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('social_posts_ws_plat_ext_uidx').on(
      t.workspaceId,
      t.platform,
      t.externalPostId
    ),
    index('social_posts_ws_biz_idx').on(t.workspaceId, t.businessId),
  ]
);

export const engagementDrafts = pgTable(
  'engagement_drafts',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    leadId: text('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    socialPostId: text('social_post_id').references(() => socialPosts.id, {
      onDelete: 'set null',
    }),
    platform: text('platform').notNull(),
    targetUrl: text('target_url'),
    contentContext: text('content_context').notNull(),
    draftText: text('draft_text').notNull(),
    status: text('status').notNull().default('draft'), // draft | approved | user_completed | rejected
    generatedBy: text('generated_by').notNull().default('deterministic'),
    dedupeHash: text('dedupe_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('engagement_drafts_ws_dedupe_uidx').on(t.workspaceId, t.dedupeHash),
    index('engagement_drafts_ws_status_idx').on(t.workspaceId, t.status),
  ]
);

export const engagementHistory = pgTable(
  'engagement_history',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    leadId: text('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    draftId: text('draft_id').references(() => engagementDrafts.id, { onDelete: 'set null' }),
    platform: text('platform').notNull(),
    actionType: text('action_type').notNull(), // comment | reply | publish
    executionMode: text('execution_mode').notNull().default('user_assisted'), // user_assisted | official_api
    targetUrl: text('target_url'),
    contentText: text('content_text').notNull(),
    outcome: text('outcome').notNull(),
    executedAt: timestamp('executed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('engagement_history_ws_lead_idx').on(t.workspaceId, t.leadId)]
);

export const approvalRecords = pgTable(
  'approval_records',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    entityType: text('entity_type').notNull(), // engagement_draft | scheduled_post
    entityId: text('entity_id').notNull(),
    decision: text('decision').notNull(), // approved | rejected | edited
    decidedByUserId: text('decided_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    notes: text('notes'),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('approval_records_ws_entity_idx').on(t.workspaceId, t.entityType, t.entityId)]
);

export const scheduledPosts = pgTable(
  'scheduled_posts',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    socialAccountId: text('social_account_id')
      .notNull()
      .references(() => socialAccounts.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    caption: text('caption').notNull(),
    mediaUrls: jsonb('media_urls').$type<string[]>().notNull().default([]),
    scheduledFor: timestamp('scheduled_for', { withTimezone: true }).notNull(),
    status: text('status').notNull().default('draft'), // draft | approved | queued | published | failed | cancelled
    externalPostId: text('external_post_id'),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('scheduled_posts_ws_status_idx').on(t.workspaceId, t.status, t.scheduledFor)]
);

// ============================================================================
// 5. Operations, pg-boss Task Mirror, Usage, Limits, Reports, Audit & Settings
// ============================================================================

export const agentSessions = pgTable(
  'agent_sessions',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('stopped'), // running | on_break | paused | stopped | emergency_stopped
    targetDurationMinutes: integer('target_duration_minutes').notNull().default(480),
    backgroundMode: boolean('background_mode').notNull().default(true),
    startedAt: timestamp('started_at', { withTimezone: true }),
    breakEndsAt: timestamp('break_ends_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('agent_sessions_ws_status_idx').on(t.workspaceId, t.status)]
);

export const tasks = pgTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    pgBossJobId: text('pg_boss_job_id'),
    jobType: text('job_type').notNull(),
    idempotencyKey: text('idempotency_key'),
    priority: integer('priority').notNull().default(50),
    status: text('status').notNull().default('pending'), // pending | active | completed | failed | cancelled | dead_letter
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb('result').$type<Record<string, unknown>>(),
    errorMessage: text('error_message'),
    retryCount: integer('retry_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('tasks_ws_idempotency_uidx').on(t.workspaceId, t.idempotencyKey),
    index('tasks_ws_status_idx').on(t.workspaceId, t.status),
  ]
);

export const aiUsage = pgTable(
  'ai_usage',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    aiProviderId: text('ai_provider_id').references(() => aiProviders.id, {
      onDelete: 'set null',
    }),
    providerType: text('provider_type').notNull(),
    modelId: text('model_id').notNull(),
    taskCategory: text('task_category').notNull(),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    totalTokens: integer('total_tokens').notNull().default(0),
    latencyMs: integer('latency_ms').notNull().default(0),
    cached: boolean('cached').notNull().default(false),
    success: boolean('success').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('ai_usage_ws_created_idx').on(t.workspaceId, t.createdAt)]
);

export const providerLimits = pgTable(
  'provider_limits',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    aiProviderId: text('ai_provider_id')
      .notNull()
      .references(() => aiProviders.id, { onDelete: 'cascade' }),
    windowLabel: text('window_label').notNull(),
    requestsUsed: integer('requests_used').notNull().default(0),
    requestsLimit: integer('requests_limit').notNull().default(35000),
    tokensUsed: integer('tokens_used').notNull().default(0),
    tokensLimit: integer('tokens_limit').notNull().default(2000000),
    cooldownUntil: timestamp('cooldown_until', { withTimezone: true }),
    resetsAt: timestamp('resets_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('provider_limits_ws_prov_window_uidx').on(
      t.workspaceId,
      t.aiProviderId,
      t.windowLabel
    ),
  ]
);

export const dailyReports = pgTable(
  'daily_reports',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    reportDate: text('report_date').notNull(), // YYYY-MM-DD
    businessesDiscovered: integer('businesses_discovered').notNull().default(0),
    qualifiedLeads: integer('qualified_leads').notNull().default(0),
    draftsPrepared: integer('drafts_prepared').notNull().default(0),
    auditsCompleted: integer('audits_completed').notNull().default(0),
    aiTokensUsed: integer('ai_tokens_used').notNull().default(0),
    summaryText: text('summary_text'),
    metrics: jsonb('metrics').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('daily_reports_ws_date_uidx').on(t.workspaceId, t.reportDate)]
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    level: text('level').notNull().default('info'),
    category: text('category').notNull(),
    message: text('message').notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('audit_logs_ws_created_idx').on(t.workspaceId, t.createdAt)]
);

export const settings = pgTable(
  'settings',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('settings_ws_key_uidx').on(t.workspaceId, t.key)]
);

/** All workspace-scoped tables protected by PostgreSQL Row-Level Security (RLS). */
export const WORKSPACE_SCOPED_TABLES = [
  'campaigns',
  'social_accounts',
  'ai_providers',
  'business_candidates',
  'businesses',
  'business_profiles',
  'business_evidence',
  'leads',
  'website_audits',
  'social_posts',
  'engagement_drafts',
  'engagement_history',
  'approval_records',
  'scheduled_posts',
  'agent_sessions',
  'tasks',
  'ai_usage',
  'provider_limits',
  'daily_reports',
  'audit_logs',
  'settings',
] as const;
