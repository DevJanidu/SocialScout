import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Pool, type PoolConfig } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema';
import { resolvePgBinary } from '../postgres/client';

const execFileAsync = promisify(execFile);

export type AppDatabase = NodePgDatabase<typeof schema>;

export interface DatabaseRecordCounts {
  campaigns: number;
  businesses: number;
  leads: number;
  websiteAudits: number;
  engagementDrafts: number;
  engagementHistory: number;
  socialAccounts: number;
  socialProfiles: number;
  socialPosts: number;
  agents: number;
  agentRuns: number;
  tasks: number;
  scheduledJobs: number;
  aiConnections: number;
  aiUsage: number;
  dailySessions: number;
  dailyReports: number;
  activityLogs: number;
  discoverySources: number;
}

export interface DatabaseHealthDTO {
  ok: boolean;
  engine: 'PostgreSQL';
  journalMode: string;
  version: string | null;
  host: string;
  port: number;
  databaseName: string;
  schema: string;
  migrationStatus: 'up_to_date' | 'pending' | 'error';
  appliedMigrations: string[];
  lastConnectedAt: string | null;
  tableCount: number;
  recordCounts: DatabaseRecordCounts;
  latencyMs: number;
  dbPath: string;
  error?: string;
}

export interface DatabaseContext {
  db: AppDatabase;
  pool: Pool;
  dbPath: string;
  databaseName: string;
  schemaName: string;
  runMigrations: () => Promise<void>;
  ping: () => Promise<boolean>;
  checkHealth: () => Promise<DatabaseHealthDTO>;
  testConnection: () => Promise<{ ok: boolean; latencyMs: number; version?: string; error?: string }>;
  createBackup: (
    backupDir: string,
    maxRetained?: number
  ) => Promise<{ backupPath: string; createdAt: string }>;
  restoreFromBackup: (backupPath: string) => Promise<void>;
  close: () => Promise<void>;
}

/**
 * Loads KEY=VALUE pairs from a local .env file without overriding existing process.env values.
 * Never logs or exposes secret values.
 */
export function loadLocalEnvFile(startDir?: string): void {
  const candidates = [
    startDir ? path.join(startDir, '.env') : null,
    path.join(process.cwd(), '.env'),
    path.resolve(__dirname, '..', '..', '..', '.env'),
    path.resolve(__dirname, '..', '..', '.env'),
  ].filter((p): p is string => Boolean(p));

  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    try {
      const content = fs.readFileSync(envPath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim();
        let val = line.slice(eqIdx + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        if (key && process.env[key] === undefined) {
          process.env[key] = val;
        }
      }
      break;
    } catch {
      // Ignore unreadable env file
    }
  }
}

export function resolveDatabaseUrl(explicitUrl?: string): string {
  if (explicitUrl && explicitUrl.trim()) return explicitUrl.trim();
  loadLocalEnvFile();
  const fromEnv = process.env.DATABASE_URL?.trim();
  if (fromEnv) return fromEnv;
  throw new Error(
    'PostgreSQL DATABASE_URL is not configured. Set DATABASE_URL in .env or environment variables (for example: postgresql://<user>:<password>@127.0.0.1:5432/SocialScout).'
  );
}

export function parseRedactedConnectionInfo(connectionString: string): {
  host: string;
  port: number;
  databaseName: string;
  redactedUrl: string;
} {
  try {
    const u = new URL(connectionString);
    const host = u.hostname || '127.0.0.1';
    const port = u.port ? Number.parseInt(u.port, 10) : 5432;
    const databaseName = u.pathname.replace(/^\//, '') || 'SocialScout';
    return {
      host,
      port,
      databaseName,
      redactedUrl: `postgresql://${host}:${port}/${databaseName}`,
    };
  } catch {
    return {
      host: '127.0.0.1',
      port: 5432,
      databaseName: 'SocialScout',
      redactedUrl: 'postgresql://127.0.0.1:5432/SocialScout',
    };
  }
}

const PG_INITIAL_SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS _schema_migrations (
    id TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ai_connections (
    id TEXT PRIMARY KEY,
    provider_type TEXT NOT NULL,
    name TEXT NOT NULL,
    auth_method TEXT NOT NULL DEFAULT 'api_key',
    secret_ref TEXT,
    api_key_hint TEXT,
    base_url TEXT NOT NULL DEFAULT '',
    model_identifier TEXT,
    default_model TEXT,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    status TEXT NOT NULL DEFAULT 'not_configured',
    request_timeout_ms INTEGER NOT NULL DEFAULT 30000,
    max_output_tokens INTEGER NOT NULL DEFAULT 1024,
    daily_request_budget INTEGER NOT NULL DEFAULT 250,
    monthly_token_budget INTEGER NOT NULL DEFAULT 2000000,
    rate_limit_rpm INTEGER NOT NULL DEFAULT 30,
    quota_reset_hour_utc INTEGER NOT NULL DEFAULT 0,
    cli_path TEXT,
    cli_version TEXT,
    detected_routes_json TEXT NOT NULL DEFAULT '[]',
    auth_state TEXT NOT NULL DEFAULT 'not_signed_in',
    usage_state TEXT NOT NULL DEFAULT 'unknown',
    usage_snapshot_json TEXT,
    account_email TEXT,
    account_label TEXT,
    account_plan TEXT,
    account_external_id TEXT,
    profile_dir TEXT,
    is_active_account BOOLEAN NOT NULL DEFAULT TRUE,
    auth_verified_at TEXT,
    allow_premium_routing BOOLEAN NOT NULL DEFAULT FALSE,
    capabilities_json TEXT NOT NULL DEFAULT '[]',
    last_successful_request_at TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ai_connections_provider_type ON ai_connections(provider_type)`,
  `CREATE INDEX IF NOT EXISTS idx_ai_connections_enabled ON ai_connections(enabled)`,
  `CREATE TABLE IF NOT EXISTS ai_models (
    id TEXT PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES ai_connections(id) ON DELETE CASCADE,
    model_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    description TEXT,
    context_window INTEGER,
    max_output_tokens INTEGER,
    capabilities_json TEXT NOT NULL DEFAULT '[]',
    reasoning_efforts_json TEXT NOT NULL DEFAULT '[]',
    default_reasoning_effort TEXT,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    is_available BOOLEAN NOT NULL DEFAULT TRUE,
    discovered_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_models_conn_model ON ai_models(connection_id, model_id)`,
  `CREATE INDEX IF NOT EXISTS idx_ai_models_connection ON ai_models(connection_id)`,
  `CREATE TABLE IF NOT EXISTS ai_usage (
    id TEXT PRIMARY KEY,
    connection_id TEXT REFERENCES ai_connections(id) ON DELETE SET NULL,
    provider_type TEXT NOT NULL,
    model_id TEXT NOT NULL,
    task_category TEXT NOT NULL,
    task_id TEXT,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    cached BOOLEAN NOT NULL DEFAULT FALSE,
    success BOOLEAN NOT NULL DEFAULT TRUE,
    error_code TEXT,
    date_key TEXT NOT NULL,
    month_key TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ai_usage_conn_date ON ai_usage(connection_id, date_key)`,
  `CREATE INDEX IF NOT EXISTS idx_ai_usage_conn_month ON ai_usage(connection_id, month_key)`,
  `CREATE INDEX IF NOT EXISTS idx_ai_usage_date ON ai_usage(date_key)`,
  `CREATE INDEX IF NOT EXISTS idx_ai_usage_month ON ai_usage(month_key)`,
  `CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage(created_at)`,
  `CREATE TABLE IF NOT EXISTS ai_request_cache (
    cache_key TEXT PRIMARY KEY,
    task_category TEXT NOT NULL,
    model_id TEXT NOT NULL,
    prompt_hash TEXT NOT NULL,
    response_text TEXT NOT NULL,
    response_json TEXT,
    hit_count INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_accessed_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ai_request_cache_expires ON ai_request_cache(expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_ai_request_cache_category ON ai_request_cache(task_category)`,
  `CREATE TABLE IF NOT EXISTS provider_health (
    connection_id TEXT PRIMARY KEY REFERENCES ai_connections(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'not_configured',
    latency_ms INTEGER,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    circuit_state TEXT NOT NULL DEFAULT 'closed',
    circuit_opened_at TEXT,
    retry_after_at TEXT,
    last_checked_at TEXT,
    last_error TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    agent_type TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    status TEXT NOT NULL DEFAULT 'idle',
    assigned_connection_id TEXT REFERENCES ai_connections(id) ON DELETE SET NULL,
    schedule_cron TEXT,
    execution_budget_daily INTEGER NOT NULL DEFAULT 100,
    executions_today INTEGER NOT NULL DEFAULT 0,
    budget_date_key TEXT NOT NULL,
    last_run_at TEXT,
    next_scheduled_run_at TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agents_status ON agents(status)`,
  `CREATE TABLE IF NOT EXISTS agent_runs (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    task_id TEXT,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    duration_ms INTEGER,
    summary TEXT,
    error_message TEXT,
    tokens_used INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agent_runs_agent ON agent_runs(agent_id)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_runs_started ON agent_runs(started_at)`,
  `CREATE TABLE IF NOT EXISTS agent_memory (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    memory_key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    expires_at TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_memory_key ON agent_memory(agent_id, memory_key)`,
  `CREATE TABLE IF NOT EXISTS task_queue (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    task_type TEXT NOT NULL,
    assigned_agent TEXT,
    priority INTEGER NOT NULL DEFAULT 50,
    payload_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    scheduled_for TEXT,
    started_at TEXT,
    completed_at TEXT,
    retry_count INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 3,
    timeout_ms INTEGER NOT NULL DEFAULT 60000,
    idempotency_key TEXT,
    result_json TEXT,
    records_processed INTEGER NOT NULL DEFAULT 0,
    results_produced INTEGER NOT NULL DEFAULT 0,
    zero_records_reason TEXT,
    error_message TEXT,
    parent_task_id TEXT,
    lease_owner TEXT,
    lease_expires_at TEXT,
    heartbeat_at TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_task_queue_status_priority ON task_queue(status, priority, scheduled_for)`,
  `CREATE INDEX IF NOT EXISTS idx_task_queue_lease ON task_queue(status, lease_expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_task_queue_status_created ON task_queue(status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_task_queue_created ON task_queue(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_task_queue_session ON task_queue(session_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_task_queue_idempotency ON task_queue(idempotency_key)`,
  `CREATE TABLE IF NOT EXISTS task_attempts (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES task_queue(id) ON DELETE CASCADE,
    attempt_number INTEGER NOT NULL,
    worker_id TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    error_message TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_task_attempts_task ON task_attempts(task_id)`,
  `CREATE INDEX IF NOT EXISTS idx_task_attempts_started ON task_attempts(started_at)`,
  `CREATE TABLE IF NOT EXISTS social_accounts (
    id TEXT PRIMARY KEY,
    platform TEXT NOT NULL,
    account_identifier TEXT,
    username TEXT,
    display_name TEXT,
    profile_picture_url TEXT,
    external_provider TEXT,
    external_profile_id TEXT,
    connection_health TEXT NOT NULL DEFAULT 'unknown',
    health_details_json TEXT,
    connection_type TEXT NOT NULL DEFAULT 'not_configured',
    secret_ref TEXT,
    granted_permissions_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'not_configured',
    last_verified_at TEXT,
    auth_expires_at TEXT,
    supported_operations_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_social_accounts_platform ON social_accounts(platform)`,
  `CREATE TABLE IF NOT EXISTS campaigns (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    target_countries_json TEXT NOT NULL DEFAULT '[]',
    target_cities_json TEXT NOT NULL DEFAULT '[]',
    target_industries_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'draft',
    daily_lead_target INTEGER NOT NULL DEFAULT 25,
    timezone TEXT NOT NULL DEFAULT 'America/New_York',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS businesses (
    id TEXT PRIMARY KEY,
    campaign_id TEXT,
    name TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    country TEXT NOT NULL,
    city TEXT,
    address TEXT,
    industry TEXT NOT NULL,
    website_url TEXT,
    normalized_domain TEXT,
    public_email TEXT,
    public_phone TEXT,
    instagram_url TEXT,
    tiktok_url TEXT,
    discovery_source TEXT NOT NULL,
    source_reference TEXT,
    discovered_at TEXT NOT NULL,
    verification_status TEXT NOT NULL DEFAULT 'unverified',
    verification_confidence INTEGER,
    dedupe_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_businesses_dedupe ON businesses(dedupe_key)`,
  `CREATE INDEX IF NOT EXISTS idx_businesses_country_industry ON businesses(country, industry)`,
  `CREATE INDEX IF NOT EXISTS idx_businesses_domain ON businesses(normalized_domain)`,
  `CREATE INDEX IF NOT EXISTS idx_businesses_campaign ON businesses(campaign_id)`,
  `CREATE TABLE IF NOT EXISTS social_profiles (
    id TEXT PRIMARY KEY,
    business_id TEXT REFERENCES businesses(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    handle TEXT NOT NULL,
    profile_url TEXT NOT NULL,
    followers_count INTEGER,
    posts_count INTEGER,
    bio_text TEXT,
    last_post_at TEXT,
    is_active BOOLEAN,
    fetched_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_social_profiles_platform_handle ON social_profiles(platform, handle)`,
  `CREATE INDEX IF NOT EXISTS idx_social_profiles_business ON social_profiles(business_id)`,
  `CREATE TABLE IF NOT EXISTS social_posts (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    social_profile_id TEXT REFERENCES social_profiles(id) ON DELETE SET NULL,
    platform TEXT NOT NULL,
    post_url TEXT NOT NULL,
    caption TEXT,
    published_at TEXT,
    media_type TEXT,
    fetched_at TEXT NOT NULL,
    selected_for_engagement BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_social_posts_url ON social_posts(business_id, post_url)`,
  `CREATE INDEX IF NOT EXISTS idx_social_posts_business ON social_posts(business_id)`,
  `CREATE TABLE IF NOT EXISTS business_contacts (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    contact_type TEXT NOT NULL,
    value TEXT NOT NULL,
    source TEXT NOT NULL,
    verified BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_business_contacts_business ON business_contacts(business_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_business_contacts_val ON business_contacts(business_id, contact_type, value)`,
  `CREATE TABLE IF NOT EXISTS website_audits (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    audit_engine TEXT NOT NULL,
    status TEXT NOT NULL,
    http_status INTEGER,
    is_reachable BOOLEAN NOT NULL DEFAULT FALSE,
    has_https BOOLEAN NOT NULL DEFAULT FALSE,
    has_mobile_viewport BOOLEAN,
    responsive_indicator BOOLEAN,
    page_title TEXT,
    meta_description TEXT,
    broken_internal_links_count INTEGER NOT NULL DEFAULT 0,
    checked_internal_links_count INTEGER NOT NULL DEFAULT 0,
    has_contact_info BOOLEAN NOT NULL DEFAULT FALSE,
    has_booking_indicator BOOLEAN NOT NULL DEFAULT FALSE,
    accessibility_score INTEGER,
    performance_load_ms INTEGER,
    findings_json TEXT NOT NULL DEFAULT '[]',
    screenshot_path TEXT,
    audited_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_website_audits_business ON website_audits(business_id)`,
  `CREATE INDEX IF NOT EXISTS idx_website_audits_business_date ON website_audits(business_id, audited_at)`,
  `CREATE INDEX IF NOT EXISTS idx_website_audits_date ON website_audits(audited_at)`,
  `CREATE TABLE IF NOT EXISTS leads (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL UNIQUE REFERENCES businesses(id) ON DELETE CASCADE,
    stage TEXT NOT NULL DEFAULT 'new',
    score INTEGER NOT NULL DEFAULT 0,
    ai_summary TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_leads_score ON leads(score)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_stage ON leads(stage)`,
  `CREATE TABLE IF NOT EXISTS lead_scores (
    id TEXT PRIMARY KEY,
    lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    score INTEGER NOT NULL,
    reasons_json TEXT NOT NULL DEFAULT '[]',
    scoring_version TEXT NOT NULL DEFAULT '1.0.0',
    calculated_by TEXT NOT NULL DEFAULT 'deterministic',
    calculated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_lead_scores_lead ON lead_scores(lead_id)`,
  `CREATE INDEX IF NOT EXISTS idx_lead_scores_lead_date ON lead_scores(lead_id, calculated_at)`,
  `CREATE TABLE IF NOT EXISTS engagement_drafts (
    id TEXT PRIMARY KEY,
    lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    target_url TEXT,
    content_context TEXT NOT NULL,
    draft_text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    generated_by TEXT NOT NULL DEFAULT 'deterministic',
    dedupe_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_engagement_drafts_lead ON engagement_drafts(lead_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_engagement_drafts_dedupe ON engagement_drafts(lead_id, dedupe_hash)`,
  `CREATE TABLE IF NOT EXISTS engagement_history (
    id TEXT PRIMARY KEY,
    lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    draft_id TEXT REFERENCES engagement_drafts(id) ON DELETE SET NULL,
    platform TEXT NOT NULL,
    action_type TEXT NOT NULL,
    execution_mode TEXT NOT NULL DEFAULT 'user_assisted',
    target_url TEXT,
    content_text TEXT,
    outcome TEXT NOT NULL,
    executed_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_engagement_history_lead ON engagement_history(lead_id)`,
  `CREATE TABLE IF NOT EXISTS analytics_events (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    entity_type TEXT,
    entity_id TEXT,
    numeric_value INTEGER,
    payload_json TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_analytics_events_type_date ON analytics_events(event_type, created_at)`,
  `CREATE TABLE IF NOT EXISTS activity_logs (
    id TEXT PRIMARY KEY,
    level TEXT NOT NULL DEFAULT 'info',
    category TEXT NOT NULL,
    message TEXT NOT NULL,
    entity_type TEXT,
    entity_id TEXT,
    metadata_json TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON activity_logs(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_activity_logs_level_cat ON activity_logs(level, category)`,
  `CREATE INDEX IF NOT EXISTS idx_activity_logs_level_created ON activity_logs(level, created_at)`,
  `CREATE TABLE IF NOT EXISTS scheduled_jobs (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    job_type TEXT NOT NULL,
    agent_type TEXT,
    schedule_type TEXT NOT NULL,
    cron_expression TEXT,
    run_at TEXT,
    timezone TEXT NOT NULL DEFAULT 'UTC',
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    payload_json TEXT NOT NULL DEFAULT '{}',
    last_run_at TEXT,
    next_run_at TEXT,
    last_status TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_next ON scheduled_jobs(enabled, next_run_at)`,
  `CREATE TABLE IF NOT EXISTS task_checkpoints (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES task_queue(id) ON DELETE CASCADE,
    step_name TEXT NOT NULL,
    step_index INTEGER NOT NULL,
    state_json TEXT NOT NULL DEFAULT '{}',
    completed_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_task_checkpoints_task_step ON task_checkpoints(task_id, step_name)`,
  `CREATE INDEX IF NOT EXISTS idx_task_checkpoints_task ON task_checkpoints(task_id)`,
  `CREATE TABLE IF NOT EXISTS action_dedupe_ledger (
    dedupe_key TEXT PRIMARY KEY,
    action_type TEXT NOT NULL,
    entity_id TEXT,
    status TEXT NOT NULL DEFAULT 'in_progress',
    result_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_action_dedupe_type ON action_dedupe_ledger(action_type)`,
  `CREATE TABLE IF NOT EXISTS reliability_events (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    component TEXT NOT NULL,
    task_id TEXT,
    detail TEXT NOT NULL,
    metadata_json TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_reliability_events_category ON reliability_events(category, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_reliability_events_created ON reliability_events(created_at)`,
  `CREATE TABLE IF NOT EXISTS discovery_sources (
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    commercial_use_permitted BOOLEAN NOT NULL DEFAULT TRUE,
    license_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ready',
    last_checked_at TEXT,
    last_synced_at TEXT,
    config_json TEXT NOT NULL DEFAULT '{}',
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_discovery_sources_provider ON discovery_sources(provider_id)`,
  `CREATE TABLE IF NOT EXISTS daily_work_sessions (
    id TEXT PRIMARY KEY,
    campaign_id TEXT REFERENCES campaigns(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'idle',
    current_stage TEXT,
    current_agent TEXT,
    current_task TEXT,
    status_message TEXT NOT NULL DEFAULT 'Ready to start your day',
    started_at TEXT,
    paused_at TEXT,
    break_ends_at TEXT,
    ended_at TEXT,
    completed_at TEXT,
    elapsed_seconds INTEGER NOT NULL DEFAULT 0,
    planned_workload_json TEXT NOT NULL DEFAULT '{}',
    completed_workload_json TEXT NOT NULL DEFAULT '{}',
    preflight_json TEXT,
    stage_progress_json TEXT NOT NULL DEFAULT '[]',
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_daily_work_sessions_status ON daily_work_sessions(status)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_work_sessions_created ON daily_work_sessions(created_at)`,
  `CREATE TABLE IF NOT EXISTS daily_reports (
    id TEXT PRIMARY KEY,
    session_id TEXT REFERENCES daily_work_sessions(id) ON DELETE SET NULL,
    date_key TEXT NOT NULL,
    campaign_id TEXT REFERENCES campaigns(id) ON DELETE SET NULL,
    businesses_discovered INTEGER NOT NULL DEFAULT 0,
    businesses_verified INTEGER NOT NULL DEFAULT 0,
    qualified_leads INTEGER NOT NULL DEFAULT 0,
    businesses_without_website INTEGER NOT NULL DEFAULT 0,
    businesses_with_opportunity INTEGER NOT NULL DEFAULT 0,
    websites_audited INTEGER NOT NULL DEFAULT 0,
    relevant_posts_identified INTEGER NOT NULL DEFAULT 0,
    engagement_drafts_prepared INTEGER NOT NULL DEFAULT 0,
    confirmed_engagement_actions INTEGER NOT NULL DEFAULT 0,
    failed_or_skipped_tasks INTEGER NOT NULL DEFAULT 0,
    ai_requests INTEGER NOT NULL DEFAULT 0,
    ai_tokens INTEGER NOT NULL DEFAULT 0,
    provider_errors INTEGER NOT NULL DEFAULT 0,
    session_duration_seconds INTEGER NOT NULL DEFAULT 0,
    remaining_opportunities INTEGER NOT NULL DEFAULT 0,
    summary_text TEXT,
    report_json TEXT NOT NULL DEFAULT '{}',
    generated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_daily_reports_date ON daily_reports(date_key)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_reports_session ON daily_reports(session_id)`,
];

export interface CreateDatabaseOptions {
  databaseUrl?: string;
  /** Optional PostgreSQL schema name (defaults to 'public'; tests may pass an isolated schema). */
  schemaName?: string;
  /** If true, drops the isolated schema when close() is called (used by ephemeral tests). */
  dropSchemaOnClose?: boolean;
  /** Conservative pool size default (5) for Intel i5 / 16 GB RAM desktop systems. */
  maxPoolSize?: number;
}

const EMPTY_RECORD_COUNTS: DatabaseRecordCounts = {
  campaigns: 0,
  businesses: 0,
  leads: 0,
  websiteAudits: 0,
  engagementDrafts: 0,
  engagementHistory: 0,
  socialAccounts: 0,
  socialProfiles: 0,
  socialPosts: 0,
  agents: 0,
  agentRuns: 0,
  tasks: 0,
  scheduledJobs: 0,
  aiConnections: 0,
  aiUsage: 0,
  dailySessions: 0,
  dailyReports: 0,
  activityLogs: 0,
  discoverySources: 0,
};

/**
 * Creates a genuine PostgreSQL database context (Neon-compatible via pg.Pool + Drizzle ORM).
 * Never silently falls back to SQLite.
 */
export async function createDatabase(
  dbPathOrOptions?: string | CreateDatabaseOptions
): Promise<DatabaseContext> {
  let opts: CreateDatabaseOptions = {};
  if (typeof dbPathOrOptions === 'string') {
    // Legacy signature support: if a Vitest test passes a temp dbPath or ':memory:', isolate it in a dedicated PG test schema
    if (process.env.VITEST === 'true' || dbPathOrOptions === ':memory:') {
      const hash = crypto
        .createHash('sha1')
        .update(`${dbPathOrOptions}:${Date.now()}:${Math.random()}`)
        .digest('hex')
        .slice(0, 12);
      opts = {
        schemaName: `test_${hash}`,
        dropSchemaOnClose: true,
      };
    }
  } else if (dbPathOrOptions) {
    opts = dbPathOrOptions;
  }

  const connectionString = resolveDatabaseUrl(opts.databaseUrl);
  const info = parseRedactedConnectionInfo(connectionString);
  const schemaName = (opts.schemaName ?? 'public').replace(/[^a-zA-Z0-9_]/g, '_');
  const dropSchemaOnClose = opts.dropSchemaOnClose ?? false;

  const isRemoteSsl = /sslmode=require/i.test(connectionString)
    ? { rejectUnauthorized: true }
    : false;

  // If using an isolated non-public schema (e.g., tests), create it first
  if (schemaName !== 'public') {
    const bootstrapPool = new Pool({
      connectionString,
      max: 1,
      connectionTimeoutMillis: 5_000,
      ssl: isRemoteSsl,
    });
    bootstrapPool.on('error', () => undefined);
    try {
      await bootstrapPool.query(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
    } finally {
      await bootstrapPool.end();
    }
  }

  const poolConfig: PoolConfig = {
    connectionString,
    max: opts.maxPoolSize ?? 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ssl: isRemoteSsl,
    options: schemaName !== 'public' ? `-c search_path="${schemaName}",public` : undefined,
  };

  const pool = new Pool(poolConfig);
  pool.on('error', () => undefined);

  const db = drizzle(pool, { schema });
  let lastConnectedAt: string | null = null;
  let closed = false;

  const testConnection = async () => {
    const start = Date.now();
    try {
      const res = await pool.query<{ version: string }>('SELECT version()');
      lastConnectedAt = new Date().toISOString();
      return {
        ok: true,
        latencyMs: Date.now() - start,
        version: res.rows[0]?.version,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };

  const runMigrations = async () => {
    const client = await pool.connect();
    try {
      if (schemaName !== 'public') {
        await client.query(`SET search_path TO "${schemaName}", public`);
      }
      await client.query('BEGIN');
      for (const stmt of PG_INITIAL_SCHEMA_STATEMENTS) {
        await client.query(stmt);
      }

      const appliedRes = await client.query<{ id: string }>(
        'SELECT id FROM _schema_migrations'
      );
      const applied = new Set(appliedRes.rows.map((r) => r.id));
      const now = new Date().toISOString();

      if (!applied.has('0001_pg_core_schema')) {
        await client.query(
          'INSERT INTO _schema_migrations (id, applied_at) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          ['0001_pg_core_schema', now]
        );
      }

      if (!applied.has('0002_pg_workflow_enrichment')) {
        // Idempotent column additions in case tables pre-existed
        const alterStmts = [
          `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS target_cities_json TEXT NOT NULL DEFAULT '[]'`,
          `ALTER TABLE businesses ADD COLUMN IF NOT EXISTS campaign_id TEXT`,
          `ALTER TABLE businesses ADD COLUMN IF NOT EXISTS address TEXT`,
          `ALTER TABLE businesses ADD COLUMN IF NOT EXISTS source_reference TEXT`,
          `ALTER TABLE businesses ADD COLUMN IF NOT EXISTS verification_confidence INTEGER`,
          `ALTER TABLE task_queue ADD COLUMN IF NOT EXISTS session_id TEXT`,
          `ALTER TABLE task_queue ADD COLUMN IF NOT EXISTS records_processed INTEGER NOT NULL DEFAULT 0`,
          `ALTER TABLE task_queue ADD COLUMN IF NOT EXISTS results_produced INTEGER NOT NULL DEFAULT 0`,
          `ALTER TABLE task_queue ADD COLUMN IF NOT EXISTS zero_records_reason TEXT`,
        ];
        for (const stmt of alterStmts) {
          await client.query(stmt);
        }
        await client.query(
          'INSERT INTO _schema_migrations (id, applied_at) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          ['0002_pg_workflow_enrichment', now]
        );
      }

      if (!applied.has('0003_social_first_crm_and_audits')) {
        const stmts = [
          `ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS display_name TEXT`,
          `ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS category TEXT`,
          `ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS location TEXT`,
          `ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS website_link TEXT`,
          `ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS profile_image_url TEXT`,
          `ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS discovery_source TEXT`,
          `ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS verification_status TEXT NOT NULL DEFAULT 'unverified_business'`,
          `ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS activity_status TEXT NOT NULL DEFAULT 'activity_unavailable'`,
          `ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS verification_evidence_json TEXT NOT NULL DEFAULT '{}'`,
          `ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS verified_at TEXT`,
          `CREATE INDEX IF NOT EXISTS idx_social_profiles_platform ON social_profiles(platform)`,
          `ALTER TABLE website_audits ADD COLUMN IF NOT EXISTS final_url TEXT`,
          `ALTER TABLE website_audits ADD COLUMN IF NOT EXISTS website_classification TEXT`,
          `ALTER TABLE website_audits ADD COLUMN IF NOT EXISTS quality_score INTEGER`,
          `ALTER TABLE website_audits ADD COLUMN IF NOT EXISTS coverage_pct INTEGER`,
          `ALTER TABLE website_audits ADD COLUMN IF NOT EXISTS horizontal_overflow_mobile BOOLEAN`,
          `ALTER TABLE website_audits ADD COLUMN IF NOT EXISTS category_scores_json TEXT NOT NULL DEFAULT '[]'`,
          `ALTER TABLE website_audits ADD COLUMN IF NOT EXISTS desktop_screenshot_path TEXT`,
          `ALTER TABLE website_audits ADD COLUMN IF NOT EXISTS mobile_screenshot_path TEXT`,
          `ALTER TABLE leads ADD COLUMN IF NOT EXISTS primary_platform TEXT`,
          `ALTER TABLE leads ADD COLUMN IF NOT EXISTS crm_stage TEXT NOT NULL DEFAULT 'discovered'`,
          `ALTER TABLE leads ADD COLUMN IF NOT EXISTS website_status TEXT`,
          `ALTER TABLE leads ADD COLUMN IF NOT EXISTS website_quality_score INTEGER`,
          `ALTER TABLE leads ADD COLUMN IF NOT EXISTS verification_confidence INTEGER`,
          `ALTER TABLE leads ADD COLUMN IF NOT EXISTS recommended_service TEXT`,
          `ALTER TABLE leads ADD COLUMN IF NOT EXISTS engagement_status TEXT NOT NULL DEFAULT 'not_started'`,
          `ALTER TABLE leads ADD COLUMN IF NOT EXISTS outreach_status TEXT NOT NULL DEFAULT 'not_contacted'`,
          `ALTER TABLE leads ADD COLUMN IF NOT EXISTS do_not_contact BOOLEAN NOT NULL DEFAULT FALSE`,
          `ALTER TABLE leads ADD COLUMN IF NOT EXISTS rejection_reason TEXT`,
          `CREATE INDEX IF NOT EXISTS idx_leads_crm_stage ON leads(crm_stage)`,
          `CREATE INDEX IF NOT EXISTS idx_leads_platform ON leads(primary_platform)`,
          `ALTER TABLE daily_work_sessions ADD COLUMN IF NOT EXISTS instagram_progress_json TEXT NOT NULL DEFAULT '{}'`,
          `ALTER TABLE daily_work_sessions ADD COLUMN IF NOT EXISTS tiktok_progress_json TEXT NOT NULL DEFAULT '{}'`,
          `ALTER TABLE daily_reports ADD COLUMN IF NOT EXISTS instagram_metrics_json TEXT NOT NULL DEFAULT '{}'`,
          `ALTER TABLE daily_reports ADD COLUMN IF NOT EXISTS tiktok_metrics_json TEXT NOT NULL DEFAULT '{}'`,
          `CREATE TABLE IF NOT EXISTS outreach_records (
            id TEXT PRIMARY KEY,
            business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
            lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
            platform TEXT NOT NULL,
            event_type TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'recorded',
            message_text TEXT,
            notes TEXT,
            created_at TEXT NOT NULL
          )`,
          `CREATE INDEX IF NOT EXISTS idx_outreach_records_business ON outreach_records(business_id)`,
          `CREATE INDEX IF NOT EXISTS idx_outreach_records_lead ON outreach_records(lead_id)`,
        ];
        for (const stmt of stmts) {
          await client.query(stmt);
        }
        await client.query(
          'INSERT INTO _schema_migrations (id, applied_at) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          ['0003_social_first_crm_and_audits', now]
        );
      }

      if (!applied.has('0004_campaigns_and_discovery_providers')) {
        const stmts = [
          `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS objective TEXT`,
          `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS instagram_enabled BOOLEAN NOT NULL DEFAULT TRUE`,
          `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS tiktok_enabled BOOLEAN NOT NULL DEFAULT TRUE`,
          `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS instagram_daily_target INTEGER NOT NULL DEFAULT 30`,
          `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS tiktok_daily_target INTEGER NOT NULL DEFAULT 30`,
          `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS config_json TEXT NOT NULL DEFAULT '{}'`,
          `CREATE TABLE IF NOT EXISTS search_providers (
            id TEXT PRIMARY KEY,
            display_name TEXT NOT NULL,
            enabled BOOLEAN NOT NULL DEFAULT TRUE,
            priority INTEGER NOT NULL DEFAULT 1,
            preferred_platform TEXT NOT NULL DEFAULT 'all',
            secret_ref TEXT,
            api_key_hint TEXT,
            status TEXT NOT NULL DEFAULT 'not_configured',
            daily_budget INTEGER NOT NULL DEFAULT 80,
            monthly_budget INTEGER NOT NULL DEFAULT 2500,
            allow_paid_usage BOOLEAN NOT NULL DEFAULT FALSE,
            requests_today INTEGER NOT NULL DEFAULT 0,
            requests_month INTEGER NOT NULL DEFAULT 0,
            successful_results INTEGER NOT NULL DEFAULT 0,
            usage_date_key TEXT NOT NULL,
            usage_month_key TEXT NOT NULL,
            last_successful_at TEXT,
            last_error TEXT,
            capabilities_json TEXT NOT NULL DEFAULT '{}',
            updated_at TEXT NOT NULL
          )`,
          `CREATE TABLE IF NOT EXISTS search_provider_cache (
            cache_key TEXT PRIMARY KEY,
            provider_id TEXT NOT NULL,
            platform TEXT NOT NULL,
            query_text TEXT NOT NULL,
            response_json TEXT NOT NULL,
            hit_count INTEGER NOT NULL DEFAULT 0,
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL
          )`,
          `CREATE INDEX IF NOT EXISTS idx_search_cache_expires ON search_provider_cache(expires_at)`,
        ];
        for (const stmt of stmts) {
          await client.query(stmt);
        }
        await client.query(
          'INSERT INTO _schema_migrations (id, applied_at) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          ['0004_campaigns_and_discovery_providers', now]
        );
      }

      if (!applied.has('0005_work_batches_and_parallel_pipeline')) {
        const stmts = [
          `ALTER TABLE daily_work_sessions ADD COLUMN IF NOT EXISTS batch_date_key TEXT`,
          `ALTER TABLE daily_work_sessions ADD COLUMN IF NOT EXISTS batch_date_label TEXT`,
          `ALTER TABLE daily_work_sessions ADD COLUMN IF NOT EXISTS session_number INTEGER NOT NULL DEFAULT 1`,
          `ALTER TABLE daily_work_sessions ADD COLUMN IF NOT EXISTS session_label TEXT`,
          `ALTER TABLE daily_work_sessions ADD COLUMN IF NOT EXISTS workspace_timezone TEXT NOT NULL DEFAULT 'Asia/Colombo'`,
          `ALTER TABLE daily_work_sessions ADD COLUMN IF NOT EXISTS campaign_snapshot_json TEXT NOT NULL DEFAULT '{}'`,
          `ALTER TABLE daily_work_sessions ADD COLUMN IF NOT EXISTS worker_states_json TEXT NOT NULL DEFAULT '[]'`,
          `CREATE INDEX IF NOT EXISTS idx_daily_work_sessions_batch_date ON daily_work_sessions(batch_date_key)`,
          `ALTER TABLE website_audits ADD COLUMN IF NOT EXISTS session_id TEXT REFERENCES daily_work_sessions(id) ON DELETE SET NULL`,
          `CREATE INDEX IF NOT EXISTS idx_website_audits_session ON website_audits(session_id)`,
          `ALTER TABLE engagement_drafts ADD COLUMN IF NOT EXISTS session_id TEXT REFERENCES daily_work_sessions(id) ON DELETE SET NULL`,
          `ALTER TABLE activity_logs ADD COLUMN IF NOT EXISTS session_id TEXT REFERENCES daily_work_sessions(id) ON DELETE SET NULL`,
          `CREATE TABLE IF NOT EXISTS session_business_items (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES daily_work_sessions(id) ON DELETE CASCADE,
            business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
            platform TEXT NOT NULL,
            discovery_status TEXT NOT NULL DEFAULT 'candidate',
            is_new_business BOOLEAN NOT NULL DEFAULT TRUE,
            is_previously_qualified BOOLEAN NOT NULL DEFAULT FALSE,
            website_classification TEXT,
            website_confidence INTEGER,
            website_quality_score INTEGER,
            opportunity_score INTEGER,
            verification_confidence INTEGER,
            qualification_reason TEXT,
            rejection_reason TEXT,
            website_audit_id TEXT REFERENCES website_audits(id) ON DELETE SET NULL,
            engagement_drafts_count INTEGER NOT NULL DEFAULT 0,
            discovered_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )`,
          `CREATE UNIQUE INDEX IF NOT EXISTS uq_session_biz_platform ON session_business_items(session_id, business_id, platform)`,
          `CREATE INDEX IF NOT EXISTS idx_session_biz_session ON session_business_items(session_id)`,
          `CREATE INDEX IF NOT EXISTS idx_session_biz_business ON session_business_items(business_id)`,
          `CREATE INDEX IF NOT EXISTS idx_session_biz_status ON session_business_items(session_id, discovery_status)`,
          // Backfill batch_date_key for existing sessions cleanly
          `UPDATE daily_work_sessions
             SET batch_date_key = COALESCE(batch_date_key, SUBSTRING(COALESCE(started_at, created_at) FROM 1 FOR 10)),
                 batch_date_label = COALESCE(batch_date_label, TO_CHAR(CAST(COALESCE(started_at, created_at) AS TIMESTAMPTZ) AT TIME ZONE 'Asia/Colombo', 'FMDay, FMMonth FMDD, YYYY')),
                 session_label = COALESCE(session_label, 'Session 01')
           WHERE batch_date_key IS NULL`,
        ];
        for (const stmt of stmts) {
          await client.query(stmt);
        }
        await client.query(
          'INSERT INTO _schema_migrations (id, applied_at) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          ['0005_work_batches_and_parallel_pipeline', now]
        );
      }

      if (!applied.has('0006_unified_inbox_and_knowledge')) {
        const stmts = [
          `CREATE TABLE IF NOT EXISTS business_knowledge_base (
            id TEXT PRIMARY KEY,
            business_name TEXT NOT NULL DEFAULT 'JaniduDev',
            portfolio_url TEXT NOT NULL DEFAULT 'https://janidudev.com',
            contact_email TEXT NOT NULL DEFAULT 'hello@janidudev.com',
            services_json TEXT NOT NULL DEFAULT '[]',
            starting_prices_json TEXT NOT NULL DEFAULT '[]',
            payment_terms TEXT NOT NULL DEFAULT '',
            offers_json TEXT NOT NULL DEFAULT '[]',
            portfolio_examples_json TEXT NOT NULL DEFAULT '[]',
            faqs_json TEXT NOT NULL DEFAULT '[]',
            communication_tone TEXT NOT NULL DEFAULT 'Natural, friendly, confident, concise, and approachable',
            supported_languages_json TEXT NOT NULL DEFAULT '["English","Sinhala"]',
            business_hours TEXT NOT NULL DEFAULT 'Mon–Sat, 09:00–20:00 (Asia/Colombo)',
            escalation_rules_json TEXT NOT NULL DEFAULT '[]',
            updated_at TEXT NOT NULL
          )`,
          `CREATE TABLE IF NOT EXISTS communication_preferences (
            platform TEXT PRIMARY KEY,
            mode TEXT NOT NULL DEFAULT 'ai_assisted',
            auto_reply_comments BOOLEAN NOT NULL DEFAULT FALSE,
            auto_reply_dms BOOLEAN NOT NULL DEFAULT FALSE,
            auto_reply_categories_json TEXT NOT NULL DEFAULT '["compliment","general_question","portfolio_request"]',
            require_approval_for_pricing BOOLEAN NOT NULL DEFAULT TRUE,
            require_approval_for_negotiation BOOLEAN NOT NULL DEFAULT TRUE,
            inbox_monitoring_enabled BOOLEAN NOT NULL DEFAULT FALSE,
            polling_interval_sec INTEGER NOT NULL DEFAULT 60,
            last_polled_at TEXT,
            paused_reason TEXT,
            updated_at TEXT NOT NULL
          )`,
          `CREATE TABLE IF NOT EXISTS inbox_conversations (
            id TEXT PRIMARY KEY,
            external_conversation_id TEXT NOT NULL,
            platform TEXT NOT NULL,
            account_id TEXT NOT NULL,
            account_username TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'dm',
            post_id TEXT,
            post_caption TEXT,
            post_url TEXT,
            sender_id TEXT,
            sender_handle TEXT NOT NULL,
            sender_name TEXT,
            sender_avatar_url TEXT,
            unread_count INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'open',
            relationship_status TEXT NOT NULL DEFAULT 'new',
            manual_takeover BOOLEAN NOT NULL DEFAULT FALSE,
            do_not_contact BOOLEAN NOT NULL DEFAULT FALSE,
            latest_message_text TEXT,
            latest_message_at TEXT NOT NULL,
            ai_draft_text TEXT,
            ai_draft_category TEXT,
            ai_draft_reason TEXT,
            recommended_next_action TEXT,
            memory_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )`,
          `CREATE UNIQUE INDEX IF NOT EXISTS uq_inbox_conv_ext ON inbox_conversations(platform, external_conversation_id)`,
          `CREATE INDEX IF NOT EXISTS idx_inbox_conv_platform ON inbox_conversations(platform, status)`,
          `CREATE INDEX IF NOT EXISTS idx_inbox_conv_latest ON inbox_conversations(latest_message_at)`,
          `CREATE TABLE IF NOT EXISTS inbox_messages (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL REFERENCES inbox_conversations(id) ON DELETE CASCADE,
            external_message_id TEXT NOT NULL,
            platform TEXT NOT NULL,
            account_id TEXT NOT NULL,
            direction TEXT NOT NULL,
            message_type TEXT NOT NULL DEFAULT 'dm',
            sender_handle TEXT NOT NULL,
            sender_name TEXT,
            body_text TEXT NOT NULL,
            comment_category TEXT,
            is_ai_generated BOOLEAN NOT NULL DEFAULT FALSE,
            delivery_status TEXT NOT NULL DEFAULT 'received',
            error_message TEXT,
            sent_at TEXT,
            created_at TEXT NOT NULL
          )`,
          `CREATE UNIQUE INDEX IF NOT EXISTS uq_inbox_msg_ext ON inbox_messages(platform, external_message_id)`,
          `CREATE INDEX IF NOT EXISTS idx_inbox_msg_conv ON inbox_messages(conversation_id, created_at)`,
          `CREATE TABLE IF NOT EXISTS inbox_webhook_events (
            id TEXT PRIMARY KEY,
            external_event_id TEXT NOT NULL,
            platform TEXT NOT NULL,
            event_type TEXT NOT NULL,
            payload_json TEXT NOT NULL DEFAULT '{}',
            processed_at TEXT NOT NULL
          )`,
          `CREATE UNIQUE INDEX IF NOT EXISTS uq_inbox_webhook_ext ON inbox_webhook_events(external_event_id)`,
        ];
        for (const stmt of stmts) {
          await client.query(stmt);
        }
        await client.query(
          'INSERT INTO _schema_migrations (id, applied_at) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          ['0006_unified_inbox_and_knowledge', now]
        );
      }

      if (!applied.has('0007_browser_connections_and_relationships')) {
        const stmts = [
          `CREATE TABLE IF NOT EXISTS browser_connections (
            platform TEXT PRIMARY KEY,
            status TEXT NOT NULL DEFAULT 'not_connected',
            account_username TEXT,
            account_display_name TEXT,
            profile_dir TEXT NOT NULL,
            connected_at TEXT,
            last_verified_at TEXT,
            last_error TEXT,
            updated_at TEXT NOT NULL
          )`,
          `CREATE TABLE IF NOT EXISTS engagement_queue_items (
            id TEXT PRIMARY KEY,
            session_id TEXT REFERENCES daily_work_sessions(id) ON DELETE SET NULL,
            business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
            lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
            platform TEXT NOT NULL,
            action_type TEXT NOT NULL,
            post_id TEXT,
            post_url TEXT,
            post_caption TEXT,
            profile_url TEXT,
            suggested_text TEXT,
            execution_mode TEXT NOT NULL DEFAULT 'assisted',
            status TEXT NOT NULL DEFAULT 'prepared',
            dedupe_key TEXT NOT NULL,
            reason TEXT,
            confirmed_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )`,
          `CREATE UNIQUE INDEX IF NOT EXISTS uq_eng_queue_dedupe ON engagement_queue_items(dedupe_key)`,
          `CREATE INDEX IF NOT EXISTS idx_eng_queue_platform_status ON engagement_queue_items(platform, status)`,
          `CREATE INDEX IF NOT EXISTS idx_eng_queue_business ON engagement_queue_items(business_id)`,
          `CREATE TABLE IF NOT EXISTS business_relationships (
            business_id TEXT PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
            lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
            stage TEXT NOT NULL DEFAULT 'newly_discovered',
            stage_reason TEXT,
            first_discovered_at TEXT NOT NULL,
            first_interaction_at TEXT,
            confirmed_likes_count INTEGER NOT NULL DEFAULT 0,
            confirmed_comments_count INTEGER NOT NULL DEFAULT 0,
            business_replies_count INTEGER NOT NULL DEFAULT 0,
            incoming_messages_count INTEGER NOT NULL DEFAULT 0,
            outreach_attempts_count INTEGER NOT NULL DEFAULT 0,
            review_period_days INTEGER NOT NULL DEFAULT 3,
            strong_signal_detected BOOLEAN NOT NULL DEFAULT FALSE,
            contact_opted_out BOOLEAN NOT NULL DEFAULT FALSE,
            last_interaction_at TEXT,
            updated_at TEXT NOT NULL
          )`,
          `CREATE INDEX IF NOT EXISTS idx_biz_rel_stage ON business_relationships(stage)`,
        ];
        for (const stmt of stmts) {
          await client.query(stmt);
        }
        await client.query(
          'INSERT INTO _schema_migrations (id, applied_at) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          ['0007_browser_connections_and_relationships', now]
        );
      }

      if (!applied.has('0008_b2b_sales_and_rate_limits')) {
        const stmts = [
          `CREATE TABLE IF NOT EXISTS zernio_rate_limit_state (
            id TEXT PRIMARY KEY,
            limit_per_window INTEGER NOT NULL DEFAULT 60,
            remaining INTEGER NOT NULL DEFAULT 60,
            reset_at TEXT,
            cooldown_until TEXT,
            last_429_at TEXT,
            last_error TEXT,
            requests_today INTEGER NOT NULL DEFAULT 0,
            usage_date_key TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )`,
          `CREATE TABLE IF NOT EXISTS inbox_pending_replies (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL REFERENCES inbox_conversations(id) ON DELETE CASCADE,
            platform TEXT NOT NULL,
            reply_text TEXT NOT NULL,
            reply_to_comment_id TEXT,
            is_ai_generated BOOLEAN NOT NULL DEFAULT TRUE,
            priority INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'pending',
            attempts INTEGER NOT NULL DEFAULT 0,
            next_retry_at TEXT,
            last_error TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )`,
          `CREATE INDEX IF NOT EXISTS idx_inbox_pending_status ON inbox_pending_replies(status, priority, next_retry_at)`,
          `ALTER TABLE inbox_conversations ADD COLUMN IF NOT EXISTS processing_status TEXT NOT NULL DEFAULT 'idle'`,
          `ALTER TABLE inbox_conversations ADD COLUMN IF NOT EXISTS last_response_latency_ms INTEGER`,
          `ALTER TABLE inbox_conversations ADD COLUMN IF NOT EXISTS external_updated_at TEXT`,
          `ALTER TABLE business_knowledge_base ADD COLUMN IF NOT EXISTS packages_json TEXT NOT NULL DEFAULT '[]'`,
          `UPDATE communication_preferences SET require_approval_for_pricing = FALSE WHERE platform IN ('instagram','tiktok')`,
        ];
        for (const stmt of stmts) {
          await client.query(stmt);
        }
        await client.query(
          'INSERT INTO _schema_migrations (id, applied_at) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          ['0008_b2b_sales_and_rate_limits', now]
        );
      }

      if (!applied.has('0009_phase1_qualification_and_ai_policy')) {
        const stmts = [
          `ALTER TABLE communication_preferences ADD COLUMN IF NOT EXISTS ai_fallback_policy TEXT NOT NULL DEFAULT 'hold_until_ready'`,
          // Non-destructively reconcile rejected/strong-website leads so archived leads are not left with crm_stage='qualified'
          `UPDATE leads SET stage = 'archived', crm_stage = 'not_interested', updated_at = $1
           WHERE (rejection_reason IS NOT NULL AND rejection_reason <> '')
              OR website_status = 'professional_website'
              OR (website_status = 'upgrade_opportunity' AND website_quality_score >= 78)`,
          // Reconcile uncontacted relationships whose lead was archived/rejected (preserving any engaged/contacted history)
          `UPDATE business_relationships br SET stage = 'not_interested', stage_reason = 'Reconciled: business did not pass strict website-opportunity qualification.', updated_at = $1
           FROM leads l
           WHERE br.business_id = l.business_id
             AND l.stage = 'archived'
             AND br.stage = 'qualified'
             AND br.confirmed_likes_count = 0
             AND br.confirmed_comments_count = 0
             AND br.outreach_attempts_count = 0`,
        ];
        await client.query(stmts[0]);
        await client.query(stmts[1], [now]);
        await client.query(stmts[2], [now]);
        await client.query(
          'INSERT INTO _schema_migrations (id, applied_at) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          ['0009_phase1_qualification_and_ai_policy', now]
        );
      }

      if (!applied.has('0010_commercial_beta_hygiene')) {
        // 1. Mark generic platform pages ('TikTok', 'Instagram', 'Login', 'Home') as rejected without deleting records
        await client.query(
          `UPDATE businesses SET verification_status = 'rejected', updated_at = $1
           WHERE lower(trim(name)) IN ('tiktok','instagram','login','log in','sign up','home','search','explore','discover')`,
          [now]
        );
        await client.query(
          `UPDATE leads l SET stage = 'archived', crm_stage = 'not_interested',
             rejection_reason = 'Invalid generic platform page name (reconciled by hygiene pass)', updated_at = $1
           FROM businesses b
           WHERE l.business_id = b.id
             AND lower(trim(b.name)) IN ('tiktok','instagram','login','log in','sign up','home','search','explore','discover')`,
          [now]
        );
        // 2. Clean overly long SEO pipe-delimited business names while preserving the primary business name
        await client.query(
          `UPDATE businesses SET name = trim(split_part(name, '|', 1)), updated_at = $1
           WHERE length(name) > 55 AND name LIKE '%|%' AND length(trim(split_part(name, '|', 1))) >= 3`,
          [now]
        );
        // 3. Do not auto-qualify inaccessible_or_unverified websites without evidence (preserve historical record)
        await client.query(
          `UPDATE leads SET stage = 'archived', crm_stage = 'not_interested',
             rejection_reason = COALESCE(rejection_reason, 'Website temporarily inaccessible or unverified — requires re-check before qualifying.'),
             updated_at = $1
           WHERE website_status = 'inaccessible_or_unverified' AND stage <> 'archived'`,
          [now]
        );
        await client.query(
          `UPDATE business_relationships br SET stage = 'not_interested', updated_at = $1
           FROM leads l
           WHERE br.business_id = l.business_id
             AND l.stage = 'archived'
             AND br.stage = 'qualified'
             AND br.confirmed_likes_count = 0
             AND br.confirmed_comments_count = 0
             AND br.outreach_attempts_count = 0`,
          [now]
        );
        await client.query(
          'INSERT INTO _schema_migrations (id, applied_at) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          ['0010_commercial_beta_hygiene', now]
        );
      }

      await client.query('COMMIT');
      lastConnectedAt = now;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  };

  const ping = async (): Promise<boolean> => {
    try {
      await pool.query('SELECT 1');
      lastConnectedAt = new Date().toISOString();
      return true;
    } catch {
      return false;
    }
  };

  const checkHealth = async (): Promise<DatabaseHealthDTO> => {
    const start = Date.now();
    try {
      const [verRes, tablesRes, migRes] = await Promise.all([
        pool.query<{ version: string; current_database: string; current_schema: string }>(
          'SELECT version(), current_database(), current_schema()'
        ),
        pool.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE'`,
          [schemaName]
        ),
        pool
          .query<{ id: string }>('SELECT id FROM _schema_migrations ORDER BY id ASC')
          .catch(() => ({ rows: [] as Array<{ id: string }> })),
      ]);

      const countTable = async (tableName: string): Promise<number> => {
        try {
          const r = await pool.query<{ cnt: string }>(
            `SELECT count(*)::text AS cnt FROM "${schemaName}"."${tableName}"`
          );
          return Number.parseInt(r.rows[0]?.cnt ?? '0', 10) || 0;
        } catch {
          return 0;
        }
      };

      const [
        campaignsCount,
        businessesCount,
        leadsCount,
        websiteAuditsCount,
        engagementDraftsCount,
        engagementHistoryCount,
        socialAccountsCount,
        socialProfilesCount,
        socialPostsCount,
        agentsCount,
        agentRunsCount,
        tasksCount,
        scheduledJobsCount,
        aiConnectionsCount,
        aiUsageCount,
        dailySessionsCount,
        dailyReportsCount,
        activityLogsCount,
        discoverySourcesCount,
      ] = await Promise.all([
        countTable('campaigns'),
        countTable('businesses'),
        countTable('leads'),
        countTable('website_audits'),
        countTable('engagement_drafts'),
        countTable('engagement_history'),
        countTable('social_accounts'),
        countTable('social_profiles'),
        countTable('social_posts'),
        countTable('agents'),
        countTable('agent_runs'),
        countTable('task_queue'),
        countTable('scheduled_jobs'),
        countTable('ai_connections'),
        countTable('ai_usage'),
        countTable('daily_work_sessions'),
        countTable('daily_reports'),
        countTable('activity_logs'),
        countTable('discovery_sources'),
      ]);

      lastConnectedAt = new Date().toISOString();
      const appliedMigrations = migRes.rows.map((r) => r.id);
      const hasCoreMigrations =
        appliedMigrations.includes('0001_pg_core_schema') &&
        appliedMigrations.includes('0002_pg_workflow_enrichment');

      return {
        ok: true,
        engine: 'PostgreSQL',
        journalMode: 'postgresql',
        version: verRes.rows[0]?.version ?? null,
        host: info.host,
        port: info.port,
        databaseName: verRes.rows[0]?.current_database ?? info.databaseName,
        schema: verRes.rows[0]?.current_schema ?? schemaName,
        migrationStatus: hasCoreMigrations ? 'up_to_date' : 'pending',
        appliedMigrations,
        lastConnectedAt,
        tableCount: Number.parseInt(tablesRes.rows[0]?.cnt ?? '0', 10) || 0,
        recordCounts: {
          campaigns: campaignsCount,
          businesses: businessesCount,
          leads: leadsCount,
          websiteAudits: websiteAuditsCount,
          engagementDrafts: engagementDraftsCount,
          engagementHistory: engagementHistoryCount,
          socialAccounts: socialAccountsCount,
          socialProfiles: socialProfilesCount,
          socialPosts: socialPostsCount,
          agents: agentsCount,
          agentRuns: agentRunsCount,
          tasks: tasksCount,
          scheduledJobs: scheduledJobsCount,
          aiConnections: aiConnectionsCount,
          aiUsage: aiUsageCount,
          dailySessions: dailySessionsCount,
          dailyReports: dailyReportsCount,
          activityLogs: activityLogsCount,
          discoverySources: discoverySourcesCount,
        },
        latencyMs: Date.now() - start,
        dbPath: info.redactedUrl,
      };
    } catch (err) {
      return {
        ok: false,
        engine: 'PostgreSQL',
        journalMode: 'postgresql',
        version: null,
        host: info.host,
        port: info.port,
        databaseName: info.databaseName,
        schema: schemaName,
        migrationStatus: 'error',
        appliedMigrations: [],
        lastConnectedAt,
        tableCount: 0,
        recordCounts: { ...EMPTY_RECORD_COUNTS },
        latencyMs: Date.now() - start,
        dbPath: info.redactedUrl,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };

  const createBackup = async (
    backupDir: string,
    maxRetained = 10
  ): Promise<{ backupPath: string; createdAt: string }> => {
    fs.mkdirSync(backupDir, { recursive: true });
    const createdAt = new Date().toISOString();
    const stamp = createdAt.replace(/[:.]/g, '-');
    const backupPath = path.join(backupDir, `socialscout-pg-${stamp}.dump`);
    const pgDump = resolvePgBinary('pg_dump');

    await execFileAsync(pgDump, [
      '--format=custom',
      '--no-owner',
      '--no-acl',
      `--schema=${schemaName}`,
      '--file',
      backupPath,
      connectionString,
    ]);

    const files = fs
      .readdirSync(backupDir)
      .filter((f) => f.startsWith('socialscout-pg-') && f.endsWith('.dump'))
      .sort()
      .reverse();
    for (const stale of files.slice(maxRetained)) {
      fs.rmSync(path.join(backupDir, stale), { force: true });
    }

    return { backupPath, createdAt };
  };

  const restoreFromBackup = async (backupPath: string): Promise<void> => {
    if (!fs.existsSync(backupPath)) {
      throw new Error(`Backup file not found: ${backupPath}`);
    }
    const pgRestore = resolvePgBinary('pg_restore');
    await execFileAsync(pgRestore, [
      '--clean',
      '--if-exists',
      '--no-owner',
      '--no-acl',
      '--dbname',
      connectionString,
      backupPath,
    ]);
  };

  const close = async () => {
    if (closed) return;
    closed = true;
    if (dropSchemaOnClose && schemaName !== 'public') {
      await pool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => undefined);
    }
    await pool.end();
  };

  return {
    db,
    pool,
    dbPath: info.redactedUrl,
    databaseName: info.databaseName,
    schemaName,
    runMigrations,
    ping,
    checkHealth,
    testConnection,
    createBackup,
    restoreFromBackup,
    close,
  };
}
