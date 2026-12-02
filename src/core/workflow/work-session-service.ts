import crypto from 'node:crypto';
import type { DatabaseContext } from '../database/client';
import type { AppLogger } from '../logging/logger';
import type { AutonomousDiscoveryEngine } from '../discovery/discovery-engine';
import type { BusinessDiscoveryService } from '../discovery/business-service';
import type { WebsiteAuditEngine } from '../auditing/website-auditor';
import type { LeadScoringService } from '../scoring/lead-scorer';
import type { AIProviderRegistry } from '../ai/registry';
import type { IntelligenceRouter } from '../ai/router';
import type { ResourceMonitor } from '../reliability/resource-monitor';
import type { CampaignAndAnalyticsService } from '../analytics/analytics-service';
import { CITY_BOUNDING_BOXES } from '../discovery/overture-provider';
import type { SocialFirstDiscoveryService } from '../discovery/social-first-discovery';
import type { WebsiteQualityEngine } from '../auditing/website-quality-engine';
import type { SocialLeadQualifierAndCrmService } from '../scoring/social-lead-qualifier';
import type { RelationshipEngagementService } from '../social/relationship-engagement-service';

export type WorkSessionStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'paused'
  | 'on_break'
  | 'resuming'
  | 'ending'
  | 'completed'
  | 'blocked'
  | 'error'
  | 'interrupted'
  | 'emergency_stopped';

export type StageId =
  | 'preflight'
  | 'discovery'
  | 'verification'
  | 'audit'
  | 'qualification'
  | 'engagement'
  | 'report';

export type StageStatus = 'pending' | 'running' | 'done' | 'skipped' | 'blocked' | 'failed';

export interface StageProgress {
  id: StageId;
  label: string;
  agentType: string;
  status: StageStatus;
  detail: string;
  processed: number;
  total: number;
}

export interface ActiveWorkerDTO {
  id: 'instagram_discovery' | 'tiktok_discovery' | 'website_investigator' | 'lead_qualification' | 'engagement_assistant';
  label: string;
  status: 'idle' | 'active' | 'paused' | 'completed';
  detail: string;
  activeCount: number;
}

export interface PlatformProgressDTO {
  platform: 'instagram' | 'tiktok';
  dailyTarget: number;
  candidatesDiscovered: number;
  profilesDiscovered: number;
  profilesVerified: number;
  noWebsiteQualified: number;
  poorWebsiteQualified: number;
  businessesQualified: number;
  businessesRejected: number;
  websitesInProgress: number;
  websiteInvestigationsCompleted: number;
  relevantPostsIdentified: number;
  engagementDraftsPrepared: number;
  confirmedEngagementActions: number;
  currentLocation: string | null;
  currentIndustry: string | null;
  currentSearchOperation: string | null;
  currentAgentStatus: string;
  progressPct: number;
  errors: string[];
  blockers: string[];
  shortfallReason: string | null;
}

export interface WorkflowConfig {
  instagramDailyTarget: number;
  tiktokDailyTarget: number;
  maxBusinessesPerDay: number;
  perSliceLimit: number;
  maxSlices: number;
  maxAuditsPerDay: number;
  auditConcurrency: number;
  maxPostsPerBusiness: number;
  maxEngagementDraftsPerDay: number;
  defaultBreakMinutes: number;
  minQualifiedScore: number;
  captureScreenshots: boolean;
}

export const DEFAULT_WORKFLOW_CONFIG: WorkflowConfig = {
  instagramDailyTarget: 30,
  tiktokDailyTarget: 30,
  maxBusinessesPerDay: 60,
  perSliceLimit: 10,
  maxSlices: 8,
  maxAuditsPerDay: 60,
  auditConcurrency: 2,
  maxPostsPerBusiness: 2,
  maxEngagementDraftsPerDay: 120,
  defaultBreakMinutes: 15,
  minQualifiedScore: 55,
  captureScreenshots: true,
};

export interface PreflightCheck {
  id: string;
  label: string;
  status: 'ok' | 'warning' | 'blocked';
  detail: string;
  recovery?: string;
  blocksStages?: StageId[];
}

export interface SessionCounters {
  businessesDiscovered: number;
  duplicatesSkipped: number;
  businessesVerified: number;
  businessesNeedingReview: number;
  businessesWithoutWebsite: number;
  websitesAudited: number;
  websiteAuditFailures: number;
  qualifiedLeads: number;
  businessesWithOpportunity: number;
  leadsScored: number;
  socialPostsIdentified: number;
  engagementDraftsPrepared: number;
  tasksCompleted: number;
  tasksFailed: number;
  tasksSkipped: number;
}

const EMPTY_COUNTERS: SessionCounters = {
  businessesDiscovered: 0,
  duplicatesSkipped: 0,
  businessesVerified: 0,
  businessesNeedingReview: 0,
  businessesWithoutWebsite: 0,
  websitesAudited: 0,
  websiteAuditFailures: 0,
  qualifiedLeads: 0,
  businessesWithOpportunity: 0,
  leadsScored: 0,
  socialPostsIdentified: 0,
  engagementDraftsPrepared: 0,
  tasksCompleted: 0,
  tasksFailed: 0,
  tasksSkipped: 0,
};

function emptyPlatformProgress(platform: 'instagram' | 'tiktok', dailyTarget: number): PlatformProgressDTO {
  return {
    platform,
    dailyTarget,
    candidatesDiscovered: 0,
    profilesDiscovered: 0,
    profilesVerified: 0,
    noWebsiteQualified: 0,
    poorWebsiteQualified: 0,
    businessesQualified: 0,
    businessesRejected: 0,
    websitesInProgress: 0,
    websiteInvestigationsCompleted: 0,
    relevantPostsIdentified: 0,
    engagementDraftsPrepared: 0,
    confirmedEngagementActions: 0,
    currentLocation: null,
    currentIndustry: null,
    currentSearchOperation: null,
    currentAgentStatus: 'Ready to start',
    progressPct: 0,
    errors: [],
    blockers: [],
    shortfallReason: null,
  };
}

function defaultActiveWorkers(): ActiveWorkerDTO[] {
  return [
    { id: 'instagram_discovery', label: 'Instagram Discovery', status: 'idle', detail: 'Ready to search', activeCount: 0 },
    { id: 'tiktok_discovery', label: 'TikTok Discovery', status: 'idle', detail: 'Ready to search', activeCount: 0 },
    { id: 'website_investigator', label: 'Website Investigator', status: 'idle', detail: 'Waiting for verified profiles', activeCount: 0 },
    { id: 'lead_qualification', label: 'Lead Qualification', status: 'idle', detail: 'Waiting for website checks', activeCount: 0 },
    { id: 'engagement_assistant', label: 'Engagement Assistant', status: 'idle', detail: 'Waiting for qualified clients', activeCount: 0 },
  ];
}

export function formatLocalBatchMeta(date: Date, timeZone = 'Asia/Colombo'): {
  batchDateKey: string;
  batchDateLabel: string;
  partOfDay: string;
} {
  try {
    const batchDateKey = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
    const batchDateLabel = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(date);
    const hourStr = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      hour12: false,
    }).format(date);
    const hour = Number(hourStr);
    const partOfDay = hour < 12 ? 'Morning session' : hour < 17 ? 'Afternoon session' : 'Evening session';
    return { batchDateKey, batchDateLabel, partOfDay };
  } catch {
    const iso = date.toISOString();
    return {
      batchDateKey: iso.slice(0, 10),
      batchDateLabel: date.toDateString(),
      partOfDay: 'Work session',
    };
  }
}

const STAGE_DEFS: Array<Pick<StageProgress, 'id' | 'label' | 'agentType'>> = [
  { id: 'preflight', label: 'Preflight checks', agentType: 'system_supervisor' },
  { id: 'discovery', label: 'Instagram & TikTok discovery', agentType: 'business_discovery' },
  { id: 'verification', label: 'Profile verification', agentType: 'business_discovery' },
  { id: 'audit', label: 'Website investigation', agentType: 'website_audit' },
  { id: 'qualification', label: 'Lead qualification', agentType: 'lead_qualification' },
  { id: 'engagement', label: 'Engagement preparation', agentType: 'engagement_assistant' },
  { id: 'report', label: 'Daily report', agentType: 'analytics' },
];

const STATUS_MESSAGES: Partial<Record<WorkSessionStatus, string>> = {
  idle: 'Ready to start your day',
  starting: 'Running preflight checks',
  paused: 'Paused by user',
  on_break: 'On a break',
  resuming: 'Resuming work',
  ending: 'Ending day and generating report',
  completed: 'Daily workload completed',
  emergency_stopped: 'Emergency stop active. Explicit restart required',
  interrupted: 'Previous session was interrupted. You can resume it',
};

const STAGE_RUNNING_MESSAGE: Record<StageId, string> = {
  preflight: 'Running preflight checks',
  discovery: 'Discovering Instagram & TikTok business profiles',
  verification: 'Verifying social profiles & business identity',
  audit: 'Investigating business websites (desktop & mobile)',
  qualification: 'Qualifying website development opportunities',
  engagement: 'Checking engagement readiness',
  report: 'Generating Instagram & TikTok daily report',
};

export interface WorkSessionSnapshot {
  sessionId: string | null;
  batchDateKey: string | null;
  batchDateLabel: string | null;
  sessionNumber: number;
  sessionLabel: string | null;
  status: WorkSessionStatus;
  statusMessage: string;
  campaign: { id: string; name: string } | null;
  currentStage: StageId | null;
  currentAgent: string | null;
  currentTask: string | null;
  startedAt: string | null;
  endedAt: string | null;
  breakEndsAt: string | null;
  elapsedSeconds: number;
  stages: StageProgress[];
  activeWorkers: ActiveWorkerDTO[];
  instagram: PlatformProgressDTO;
  tiktok: PlatformProgressDTO;
  counters: SessionCounters;
  planned: { slices: number; maxBusinesses: number; maxAudits: number };
  overallProgress: number;
  remainingWork: string;
  preflight: PreflightCheck[];
  errorMessage: string | null;
  activeAgents: number;
  activeTasks: number;
  canStart: boolean;
  canResumePrevious: boolean;
  lastCompleted: { sessionId: string; completedAt: string; reportId: string | null } | null;
  workflowConfig: WorkflowConfig;
}

export interface DailyReportRecord {
  id: string;
  sessionId: string | null;
  dateKey: string;
  businessesDiscovered: number;
  businessesVerified: number;
  qualifiedLeads: number;
  businessesWithoutWebsite: number;
  businessesWithOpportunity: number;
  websitesAudited: number;
  relevantPostsIdentified: number;
  engagementDraftsPrepared: number;
  confirmedEngagementActions: number;
  failedOrSkippedTasks: number;
  aiRequests: number;
  aiTokens: number;
  providerErrors: number;
  sessionDurationSeconds: number;
  remainingOpportunities: number;
  summaryText: string | null;
  instagramMetrics: PlatformProgressDTO | null;
  tiktokMetrics: PlatformProgressDTO | null;
  report: Record<string, unknown>;
  generatedAt: string;
}

interface Slice {
  key: string;
  country: string;
  city: string;
  industry: string;
}

class SessionAbort extends Error {
  constructor(readonly reason: 'end' | 'emergency') {
    super(`SESSION_${reason.toUpperCase()}`);
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

export interface WorkSessionDeps {
  dbCtx: DatabaseContext;
  logger: AppLogger;
  discoveryEngine: AutonomousDiscoveryEngine;
  socialDiscovery: SocialFirstDiscoveryService;
  businessService: BusinessDiscoveryService;
  websiteAuditor: WebsiteAuditEngine;
  websiteQuality: WebsiteQualityEngine;
  leadScorer: LeadScoringService;
  socialQualifier: SocialLeadQualifierAndCrmService;
  relationships?: RelationshipEngagementService;
  aiRegistry: AIProviderRegistry;
  aiRouter: IntelligenceRouter;
  resourceMonitor: ResourceMonitor;
  analytics: CampaignAndAnalyticsService;
  localParquetPath?: string;
}

/**
 * Central Dual-Platform Social-Media-First Daily Operations Orchestrator.
 * Pressing Start Day activates independent Instagram (target 30) and TikTok (target 30)
 * business discovery, website investigation (Playwright screenshots + 7-category quality score),
 * separate opportunity qualification, engagement preparation, CRM tracking, and daily reporting.
 */
export class WorkSessionService {
  private sessionId: string | null = null;
  private batchDateKey: string | null = null;
  private batchDateLabel: string | null = null;
  private sessionNumber = 1;
  private sessionLabel: string | null = null;
  private status: WorkSessionStatus = 'idle';
  private runnerActive = false;
  private abortController: AbortController | null = null;
  private abortReason: 'end' | 'emergency' | null = null;
  private activeSince: number | null = null;
  private accumulatedSeconds = 0;
  private breakTimer: ReturnType<typeof setTimeout> | null = null;
  private gateResolvers: Array<() => void> = [];
  private currentStage: StageId | null = null;
  private currentAgent: string | null = null;
  private currentTask: string | null = null;
  private stages: StageProgress[] = this.freshStages();
  private activeWorkers: ActiveWorkerDTO[] = defaultActiveWorkers();
  private counters: SessionCounters = { ...EMPTY_COUNTERS };
  private instagram: PlatformProgressDTO = emptyPlatformProgress('instagram', 30);
  private tiktok: PlatformProgressDTO = emptyPlatformProgress('tiktok', 30);
  private preflight: PreflightCheck[] = [];
  private errorMessage: string | null = null;
  private campaign: { id: string; name: string } | null = null;
  private config: WorkflowConfig = { ...DEFAULT_WORKFLOW_CONFIG };
  private planned = { slices: 0, maxBusinesses: 60, maxAudits: 60 };
  private activeTaskCount = 0;
  private startedAt: string | null = null;
  private endedAt: string | null = null;
  private sessionDiscoveredBusinessIds = new Map<'instagram' | 'tiktok', Set<string>>([
    ['instagram', new Set()],
    ['tiktok', new Set()],
  ]);

  constructor(private readonly deps: WorkSessionDeps) {}

  private get pool() {
    return this.deps.dbCtx.pool;
  }

  private freshStages(): StageProgress[] {
    return STAGE_DEFS.map((s) => ({ ...s, status: 'pending', detail: '', processed: 0, total: 0 }));
  }

  async getConfig(): Promise<WorkflowConfig> {
    const res = await this.pool.query<{ value_json: string }>(
      `SELECT value_json FROM settings WHERE key = 'workflow_config_v1'`
    );
    const saved = res.rows[0] ? (JSON.parse(res.rows[0].value_json) as Partial<WorkflowConfig>) : {};
    return { ...DEFAULT_WORKFLOW_CONFIG, ...saved };
  }

  async updateConfig(patch: Partial<WorkflowConfig>): Promise<WorkflowConfig> {
    const merged = { ...(await this.getConfig()), ...patch };
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)));
    merged.instagramDailyTarget = clamp(merged.instagramDailyTarget, 0, 200);
    merged.tiktokDailyTarget = clamp(merged.tiktokDailyTarget, 0, 200);
    merged.maxBusinessesPerDay = clamp(
      merged.maxBusinessesPerDay ?? merged.instagramDailyTarget + merged.tiktokDailyTarget,
      1,
      500
    );
    merged.perSliceLimit = clamp(merged.perSliceLimit, 1, 100);
    merged.maxSlices = clamp(merged.maxSlices, 1, 50);
    merged.maxAuditsPerDay = clamp(merged.maxAuditsPerDay, 0, 500);
    merged.auditConcurrency = clamp(merged.auditConcurrency, 1, 3);
    merged.maxPostsPerBusiness = clamp(merged.maxPostsPerBusiness, 1, 2);
    merged.maxEngagementDraftsPerDay = clamp(merged.maxEngagementDraftsPerDay, 0, 500);
    merged.defaultBreakMinutes = clamp(merged.defaultBreakMinutes, 1, 240);
    merged.minQualifiedScore = clamp(merged.minQualifiedScore, 1, 100);
    merged.captureScreenshots = Boolean(merged.captureScreenshots ?? true);

    await this.pool.query(
      `INSERT INTO settings (key, value_json, updated_at) VALUES ('workflow_config_v1', $1, $2)
       ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at`,
      [JSON.stringify(merged), nowIso()]
    );
    this.config = merged;
    if (this.status === 'idle') {
      this.instagram.dailyTarget = merged.instagramDailyTarget;
      this.tiktok.dailyTarget = merged.tiktokDailyTarget;
    }
    return merged;
  }

  async recoverOnStartup(): Promise<{ interruptedSessionId: string | null }> {
    const rows = await this.pool.query<{ id: string }>(
      `SELECT id FROM daily_work_sessions WHERE status IN ('starting','running','resuming','ending') ORDER BY created_at DESC`
    );
    let interrupted: string | null = null;
    for (const r of rows.rows) {
      await this.pool.query(
        `UPDATE daily_work_sessions SET status='interrupted', status_message=$2, updated_at=$3 WHERE id=$1`,
        [r.id, STATUS_MESSAGES.interrupted, nowIso()]
      );
      await this.pool.query(
        `UPDATE task_queue SET status='cancelled', error_message='Interrupted by application close; will be re-run on resume', updated_at=$2
         WHERE session_id=$1 AND status='running'`,
        [r.id, nowIso()]
      );
      interrupted = interrupted ?? r.id;
    }
    await this.loadLatestSession();
    return { interruptedSessionId: interrupted };
  }

  private async loadLatestSession(): Promise<void> {
    this.config = await this.getConfig().catch(() => ({ ...DEFAULT_WORKFLOW_CONFIG }));
    this.instagram = emptyPlatformProgress('instagram', this.config.instagramDailyTarget);
    this.tiktok = emptyPlatformProgress('tiktok', this.config.tiktokDailyTarget);

    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM daily_work_sessions ORDER BY created_at DESC LIMIT 1`
    );
    const row = res.rows[0];
    if (!row) return;
    const status = row.status as WorkSessionStatus;
    if (!['paused', 'on_break', 'interrupted', 'emergency_stopped'].includes(status)) return;
    this.sessionId = row.id as string;
    this.status = status;
    this.stages = JSON.parse(String(row.stage_progress_json || '[]')) as StageProgress[];
    if (this.stages.length === 0) this.stages = this.freshStages();
    this.counters = { ...EMPTY_COUNTERS, ...(JSON.parse(String(row.completed_workload_json || '{}')) as Partial<SessionCounters>) };
    if (row.instagram_progress_json && String(row.instagram_progress_json) !== '{}') {
      this.instagram = { ...this.instagram, ...(JSON.parse(String(row.instagram_progress_json)) as Partial<PlatformProgressDTO>) };
    }
    if (row.tiktok_progress_json && String(row.tiktok_progress_json) !== '{}') {
      this.tiktok = { ...this.tiktok, ...(JSON.parse(String(row.tiktok_progress_json)) as Partial<PlatformProgressDTO>) };
    }
    this.accumulatedSeconds = Number(row.elapsed_seconds ?? 0);
    this.startedAt = (row.started_at as string) ?? null;
    this.errorMessage = (row.error_message as string) ?? null;
    this.preflight = row.preflight_json ? (JSON.parse(String(row.preflight_json)) as PreflightCheck[]) : [];
    const campRes = await this.pool.query<{ id: string; name: string }>(
      `SELECT id, name FROM campaigns WHERE id = $1`,
      [row.campaign_id]
    );
    this.campaign = campRes.rows[0] ?? null;
  }

  private elapsedNow(): number {
    return this.accumulatedSeconds + (this.activeSince ? Math.floor((Date.now() - this.activeSince) / 1000) : 0);
  }

  private async persist(extra: {
    completedAt?: string | null;
    pausedAt?: string | null;
    breakEndsAt?: string | null;
    endedAt?: string | null;
    statusMessageOverride?: string | null;
  } = {}): Promise<void> {
    if (!this.sessionId) return;
    const message =
      extra.statusMessageOverride ??
      (this.currentStage && this.status === 'running'
        ? STAGE_RUNNING_MESSAGE[this.currentStage]
        : (STATUS_MESSAGES[this.status] ?? this.status));
    await this.pool.query(
      `UPDATE daily_work_sessions SET status=$2, status_message=$3, current_stage=$4, current_agent=$5, current_task=$6,
         elapsed_seconds=$7, planned_workload_json=$8, completed_workload_json=$9, stage_progress_json=$10,
         instagram_progress_json=$11, tiktok_progress_json=$12, worker_states_json=$13, error_message=$14, updated_at=$15,
         paused_at = COALESCE($16, paused_at), break_ends_at = $17, ended_at = COALESCE($18, ended_at), completed_at = COALESCE($19, completed_at)
       WHERE id=$1`,
      [
        this.sessionId,
        this.status,
        this.errorMessage && ['blocked', 'error'].includes(this.status) ? this.errorMessage : message,
        this.currentStage,
        this.currentAgent,
        this.currentTask,
        this.elapsedNow(),
        JSON.stringify(this.planned),
        JSON.stringify(this.counters),
        JSON.stringify(this.stages),
        JSON.stringify(this.instagram),
        JSON.stringify(this.tiktok),
        JSON.stringify(this.activeWorkers),
        this.errorMessage,
        nowIso(),
        extra.pausedAt ?? null,
        extra.breakEndsAt ?? null,
        extra.endedAt ?? null,
        extra.completedAt ?? null,
      ]
    );
  }

  private setWorker(id: ActiveWorkerDTO['id'], patch: Partial<ActiveWorkerDTO>): void {
    const w = this.activeWorkers.find((x) => x.id === id);
    if (w) Object.assign(w, patch);
  }

  private setStage(id: StageId, patch: Partial<StageProgress>): void {
    const s = this.stages.find((x) => x.id === id);
    if (s) Object.assign(s, patch);
  }

  private async setAgentStatus(agentType: string | null, status: 'running' | 'idle'): Promise<void> {
    if (!agentType) return;
    const now = nowIso();
    await this.pool.query(
      `UPDATE agents SET status=$2, updated_at=$3, last_run_at = CASE WHEN $2='running' THEN $3 ELSE last_run_at END,
         executions_today = CASE WHEN $2='running' THEN executions_today + 1 ELSE executions_today END
       WHERE agent_type=$1`,
      [agentType, status, now]
    );
  }

  async runPreflight(): Promise<{ checks: PreflightCheck[]; blocked: boolean; campaign: { id: string; name: string } | null }> {
    const checks: PreflightCheck[] = [];
    const db = await this.deps.dbCtx.checkHealth();
    checks.push({
      id: 'database',
      label: `PostgreSQL (${db.host}:${db.port}/${db.databaseName})`,
      status: db.ok ? 'ok' : 'blocked',
      detail: db.ok ? `Connected, ${db.tableCount} tables` : `Connection failed: ${db.error}`,
      recovery: db.ok ? undefined : 'Start PostgreSQL and verify DATABASE_URL in .env.',
      blocksStages: db.ok ? undefined : ['discovery', 'verification', 'audit', 'qualification', 'engagement', 'report'],
    });

    let campaign: { id: string; name: string } | null = null;
    let campaignDetail = 'No active campaign';
    try {
      const c = await this.pool.query<{ id: string; name: string; target_countries_json: string; target_industries_json: string }>(
        `SELECT id, name, target_countries_json, target_industries_json FROM campaigns WHERE status='active' ORDER BY created_at ASC LIMIT 1`
      );
      if (c.rows[0]) {
        const countries = JSON.parse(c.rows[0].target_countries_json) as string[];
        const industries = JSON.parse(c.rows[0].target_industries_json) as string[];
        if (countries.length > 0 && industries.length > 0) {
          campaign = { id: c.rows[0].id, name: c.rows[0].name };
          campaignDetail = `${c.rows[0].name}: ${countries.length} market(s), ${industries.length} industr${industries.length === 1 ? 'y' : 'ies'}`;
        }
      }
    } catch (err) {
      campaignDetail = String(err);
    }
    checks.push({
      id: 'campaign',
      label: 'Campaign configuration',
      status: campaign ? 'ok' : 'blocked',
      detail: campaignDetail,
      recovery: campaign ? undefined : 'Open Campaigns and activate a campaign with target countries and industries.',
    });

    const prov = await this.deps.discoveryEngine.getSnapshot().then((s) => s.providers).catch(() => []);
    const provOk = prov.some((p) => p.available);
    checks.push({
      id: 'discovery_source',
      label: 'Social-first discovery source (Overture Maps social links + public web links)',
      status: provOk ? 'ok' : 'blocked',
      detail: provOk ? 'DuckDB engine ready for Instagram & TikTok business profile queries.' : 'DuckDB engine unavailable',
      blocksStages: provOk ? undefined : ['discovery'],
    });

    const conns = await this.deps.aiRegistry.listConnections().catch(() => []);
    const readyAi = conns.filter((c) => c.enabled && c.authState === 'authenticated' && c.status === 'ready');
    checks.push({
      id: 'ai_provider',
      label: 'AI provider',
      status: readyAi.length > 0 ? 'ok' : 'warning',
      detail:
        readyAi.length > 0
          ? `${readyAi.map((c) => c.name).join(', ')} ready`
          : 'No AI provider currently ready. Deterministic social discovery, Playwright website audits, and qualification will run.',
    });

    const snap = await this.deps.resourceMonitor.sample().catch(() => null);
    if (snap) {
      checks.push({
        id: 'resources',
        label: 'System resources',
        status: snap.lowDiskSpace || snap.memoryPressure === 'critical' || !snap.networkOnline ? 'warning' : 'ok',
        detail: `RSS ${snap.rssMb} MB, free memory ${snap.systemFreeMb} MB, network ${snap.networkOnline ? 'online' : 'offline'}`,
      });
    }

    return { checks, blocked: checks.some((c) => c.status === 'blocked'), campaign };
  }

  async start(): Promise<WorkSessionSnapshot> {
    if (this.status === 'emergency_stopped') {
      throw new Error('Emergency stop is active. Acknowledge the emergency stop before starting a new day.');
    }
    if (this.runnerActive || ['starting', 'running', 'resuming', 'ending'].includes(this.status)) {
      return this.getSnapshot();
    }
    if (this.status === 'paused' || this.status === 'on_break' || this.status === 'interrupted') {
      return this.resume();
    }

    this.config = await this.getConfig();
    this.sessionId = crypto.randomUUID();
    this.status = 'starting';
    this.stages = this.freshStages();
    this.activeWorkers = defaultActiveWorkers();
    this.counters = { ...EMPTY_COUNTERS };
    this.instagram = emptyPlatformProgress('instagram', this.config.instagramDailyTarget);
    this.tiktok = emptyPlatformProgress('tiktok', this.config.tiktokDailyTarget);
    this.sessionDiscoveredBusinessIds.get('instagram')!.clear();
    this.sessionDiscoveredBusinessIds.get('tiktok')!.clear();
    this.accumulatedSeconds = 0;
    this.activeSince = Date.now();
    this.errorMessage = null;
    this.abortReason = null;
    this.currentStage = 'preflight';
    this.startedAt = nowIso();
    this.endedAt = null;
    const created = nowIso();

    // Compute local batch date & session number in workspace timezone (default Asia/Colombo)
    let workspaceTz = 'Asia/Colombo';
    try {
      const tzRow = await this.pool.query<{ value_json: string }>(
        `SELECT value_json FROM settings WHERE key = 'app_settings'`
      );
      if (tzRow.rows[0]) {
        const parsed = JSON.parse(tzRow.rows[0].value_json) as { defaultTimezone?: string };
        if (parsed.defaultTimezone) workspaceTz = parsed.defaultTimezone;
      }
    } catch {
      // keep Asia/Colombo default
    }
    const batchMeta = formatLocalBatchMeta(new Date(), workspaceTz);
    this.batchDateKey = batchMeta.batchDateKey;
    this.batchDateLabel = batchMeta.batchDateLabel;

    try {
      const countRes = await this.pool.query<{ cnt: string }>(
        `SELECT count(*)::text cnt FROM daily_work_sessions WHERE batch_date_key = $1`,
        [this.batchDateKey]
      );
      this.sessionNumber = Number(countRes.rows[0]?.cnt ?? 0) + 1;
      const padded = String(this.sessionNumber).padStart(2, '0');
      this.sessionLabel = `Session ${padded} — ${batchMeta.partOfDay}`;

      await this.pool.query(
        `INSERT INTO daily_work_sessions (
           id, status, status_message, started_at, batch_date_key, batch_date_label,
           session_number, session_label, workspace_timezone,
           instagram_progress_json, tiktok_progress_json, worker_states_json, created_at, updated_at
         ) VALUES ($1,'starting','Running preflight checks',$2,$3,$4,$5,$6,$7,$8,$9,$10,$2,$2)`,
        [
          this.sessionId,
          created,
          this.batchDateKey,
          this.batchDateLabel,
          this.sessionNumber,
          this.sessionLabel,
          workspaceTz,
          JSON.stringify(this.instagram),
          JSON.stringify(this.tiktok),
          JSON.stringify(this.activeWorkers),
        ]
      );
    } catch (err) {
      this.status = 'error';
      this.errorMessage = `Database connection required: ${err instanceof Error ? err.message : String(err)}`;
      this.sessionId = null;
      return this.getSnapshot();
    }
    this.deps.logger.info('workflow', 'Start Day pressed: Instagram & TikTok daily workflow starting', {
      sessionId: this.sessionId,
      instagramTarget: this.config.instagramDailyTarget,
      tiktokTarget: this.config.tiktokDailyTarget,
    });
    this.runnerActive = true;
    void this.runPipeline(false)
      .catch((err) => this.fail(err))
      .finally(() => {
        this.runnerActive = false;
      });
    return this.getSnapshot();
  }

  async pause(): Promise<WorkSessionSnapshot> {
    if (!['running', 'starting', 'resuming'].includes(this.status)) return this.getSnapshot();
    this.freezeClock();
    this.status = 'paused';
    this.clearBreakTimer();
    await this.persist({ pausedAt: nowIso() });
    return this.getSnapshot();
  }

  async takeBreak(minutes?: number): Promise<WorkSessionSnapshot> {
    if (!['running', 'starting', 'resuming', 'paused'].includes(this.status)) return this.getSnapshot();
    const mins = Math.max(1, Math.min(240, minutes ?? this.config.defaultBreakMinutes));
    this.freezeClock();
    this.status = 'on_break';
    const endsAt = new Date(Date.now() + mins * 60_000).toISOString();
    this.clearBreakTimer();
    this.breakTimer = setTimeout(() => void this.resume().catch(() => undefined), mins * 60_000);
    this.breakTimer.unref?.();
    await this.persist({ breakEndsAt: endsAt, pausedAt: nowIso() });
    return this.getSnapshot();
  }

  async resume(): Promise<WorkSessionSnapshot> {
    if (!this.sessionId || !['paused', 'on_break', 'interrupted'].includes(this.status)) return this.getSnapshot();
    const wasInterrupted = this.status === 'interrupted';
    this.clearBreakTimer();
    this.status = 'resuming';
    this.activeSince = Date.now();
    await this.pool.query(`UPDATE daily_work_sessions SET break_ends_at = NULL WHERE id=$1`, [this.sessionId]);
    if (wasInterrupted || !this.runnerActive) {
      this.status = 'running';
      await this.persist({ breakEndsAt: null });
      this.runnerActive = true;
      this.abortReason = null;
      void this.runPipeline(true)
        .catch((err) => this.fail(err))
        .finally(() => {
          this.runnerActive = false;
        });
    } else {
      this.status = 'running';
      await this.persist({ breakEndsAt: null });
      this.openGate();
    }
    return this.getSnapshot();
  }

  async endDay(): Promise<WorkSessionSnapshot> {
    if (!this.sessionId || !['running', 'starting', 'resuming', 'paused', 'on_break', 'interrupted'].includes(this.status)) {
      return this.getSnapshot();
    }
    this.clearBreakTimer();
    const hadRunner = this.runnerActive;
    this.freezeClock();
    this.abortReason = 'end';
    this.status = 'ending';
    this.abortController?.abort(new SessionAbort('end'));
    this.activeSince = Date.now();
    await this.persist();
    this.openGate();
    if (!hadRunner) {
      this.runnerActive = true;
      try {
        await this.finalize(true);
      } finally {
        this.runnerActive = false;
      }
    }
    return this.getSnapshot();
  }

  async emergencyStop(): Promise<WorkSessionSnapshot> {
    this.clearBreakTimer();
    this.abortReason = 'emergency';
    this.abortController?.abort(new SessionAbort('emergency'));
    this.openGate();
    if (this.sessionId && !['idle', 'completed', 'blocked', 'error', 'emergency_stopped'].includes(this.status)) {
      this.freezeClock();
      this.status = 'emergency_stopped';
      this.errorMessage = null;
      await this.pool.query(
        `UPDATE task_queue SET status='cancelled', error_message='Cancelled by emergency stop', updated_at=$2 WHERE session_id=$1 AND status='running'`,
        [this.sessionId, nowIso()]
      );
      await this.pool.query(`UPDATE agents SET status='idle', updated_at=$1 WHERE status='running'`, [nowIso()]);
      this.currentAgent = null;
      this.currentTask = null;
      this.activeTaskCount = 0;
      await this.persist({ endedAt: nowIso() });
    }
    return this.getSnapshot();
  }

  async acknowledgeEmergencyStop(): Promise<WorkSessionSnapshot> {
    if (this.status === 'emergency_stopped') {
      this.status = 'idle';
      this.sessionId = null;
      this.stages = this.freshStages();
      this.counters = { ...EMPTY_COUNTERS };
      this.instagram = emptyPlatformProgress('instagram', this.config.instagramDailyTarget);
      this.tiktok = emptyPlatformProgress('tiktok', this.config.tiktokDailyTarget);
      this.currentStage = null;
      this.accumulatedSeconds = 0;
      this.activeSince = null;
    }
    return this.getSnapshot();
  }

  async startNewSession(): Promise<WorkSessionSnapshot> {
    if (['completed', 'blocked', 'error'].includes(this.status)) {
      this.status = 'idle';
      this.sessionId = null;
      this.stages = this.freshStages();
      this.counters = { ...EMPTY_COUNTERS };
      this.instagram = emptyPlatformProgress('instagram', this.config.instagramDailyTarget);
      this.tiktok = emptyPlatformProgress('tiktok', this.config.tiktokDailyTarget);
      this.currentStage = null;
      this.currentAgent = null;
      this.currentTask = null;
      this.errorMessage = null;
      this.preflight = [];
      this.accumulatedSeconds = 0;
      this.activeSince = null;
      this.startedAt = null;
      this.endedAt = null;
    }
    return this.getSnapshot();
  }

  async shutdown(): Promise<void> {
    this.clearBreakTimer();
    if (this.runnerActive && this.sessionId) {
      this.abortReason = 'emergency';
      this.abortController?.abort(new SessionAbort('emergency'));
      this.openGate();
      await this.pool
        .query(`UPDATE daily_work_sessions SET elapsed_seconds=$2, updated_at=$3 WHERE id=$1`, [
          this.sessionId,
          this.elapsedNow(),
          nowIso(),
        ])
        .catch(() => undefined);
    }
  }

  private freezeClock(): void {
    if (this.activeSince) {
      this.accumulatedSeconds += Math.floor((Date.now() - this.activeSince) / 1000);
      this.activeSince = null;
    }
  }

  private clearBreakTimer(): void {
    if (this.breakTimer) clearTimeout(this.breakTimer);
    this.breakTimer = null;
  }

  private openGate(): void {
    const r = this.gateResolvers;
    this.gateResolvers = [];
    for (const f of r) f();
  }

  private async gate(): Promise<void> {
    for (;;) {
      if (this.abortReason) throw new SessionAbort(this.abortReason);
      if (this.status === 'paused' || this.status === 'on_break') {
        await new Promise<void>((resolve) => this.gateResolvers.push(resolve));
        continue;
      }
      return;
    }
  }

  private async fail(err: unknown): Promise<void> {
    if (err instanceof SessionAbort) return;
    const message = err instanceof Error ? err.message : String(err);
    this.freezeClock();
    this.status = 'error';
    this.errorMessage = message;
    this.currentTask = null;
    this.currentAgent = null;
    await this.pool.query(`UPDATE agents SET status='idle', updated_at=$1 WHERE status='running'`, [nowIso()]).catch(() => undefined);
    await this.persist({ endedAt: nowIso() }).catch(() => undefined);
    this.deps.logger.error('workflow', `Work session failed: ${message}`, { sessionId: this.sessionId });
  }

  private async runTask<T extends Record<string, unknown>>(
    meta: { key: string; taskType: string; agentType: string; label: string; priority?: number; stage: StageId },
    fn: (signal: AbortSignal) => Promise<{
      result: T;
      recordsProcessed: number;
      resultsProduced: number;
      zeroReason?: string;
      status?: 'completed' | 'skipped';
    }>
  ): Promise<{ result: T; skippedFromCheckpoint: boolean }> {
    await this.gate();
    const idem = `${this.sessionId}:${meta.key}`;
    const existing = await this.pool.query<{ id: string; status: string; result_json: string | null }>(
      `SELECT id, status, result_json FROM task_queue WHERE idempotency_key=$1`,
      [idem]
    );
    if (existing.rows[0] && ['completed', 'skipped'].includes(existing.rows[0].status)) {
      return {
        result: (existing.rows[0].result_json ? JSON.parse(existing.rows[0].result_json) : {}) as T,
        skippedFromCheckpoint: true,
      };
    }

    const taskId = existing.rows[0]?.id ?? crypto.randomUUID();
    const started = nowIso();
    if (existing.rows[0]) {
      await this.pool.query(
        `UPDATE task_queue SET status='running', started_at=$2, completed_at=NULL, retry_count=retry_count+1, error_message=NULL, updated_at=$2 WHERE id=$1`,
        [taskId, started]
      );
    } else {
      await this.pool.query(
        `INSERT INTO task_queue (id, session_id, task_type, assigned_agent, priority, payload_json, status, created_at, started_at, max_retries, timeout_ms, idempotency_key, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,'running',$7,$7,2,300000,$8,$7)`,
        [taskId, this.sessionId, meta.taskType, meta.agentType, meta.priority ?? 60, JSON.stringify({ label: meta.label, stage: meta.stage }), started, idem]
      );
    }

    this.currentStage = meta.stage;
    this.currentAgent = meta.agentType;
    this.currentTask = meta.label;
    this.activeTaskCount += 1;
    await this.setAgentStatus(meta.agentType, 'running');
    await this.persist();

    const ac = new AbortController();
    this.abortController = ac;
    const t0 = Date.now();
    try {
      const out = await fn(ac.signal);
      if (this.abortReason) throw new SessionAbort(this.abortReason);
      const status = out.status ?? 'completed';
      await this.pool.query(
        `UPDATE task_queue SET status=$2, completed_at=$3, result_json=$4, records_processed=$5, results_produced=$6, zero_records_reason=$7, updated_at=$3 WHERE id=$1`,
        [
          taskId,
          status,
          nowIso(),
          JSON.stringify(out.result),
          out.recordsProcessed,
          out.resultsProduced,
          out.recordsProcessed === 0 || out.resultsProduced === 0 ? (out.zeroReason ?? null) : null,
        ]
      );
      await this.recordAgentRun(meta.agentType, taskId, 'completed', t0, meta.label, null);
      if (status === 'completed') this.counters.tasksCompleted += 1;
      else this.counters.tasksSkipped += 1;
      return { result: out.result, skippedFromCheckpoint: false };
    } catch (err) {
      if (err instanceof SessionAbort) {
        await this.pool.query(
          `UPDATE task_queue SET status='cancelled', error_message=$2, updated_at=$3 WHERE id=$1`,
          [taskId, err.reason === 'end' ? 'Cancelled by End Day' : 'Cancelled by emergency stop', nowIso()]
        );
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      await this.pool.query(
        `UPDATE task_queue SET status='failed', error_message=$2, completed_at=$3, updated_at=$3 WHERE id=$1`,
        [taskId, message, nowIso()]
      );
      await this.recordAgentRun(meta.agentType, taskId, 'failed', t0, meta.label, message);
      this.counters.tasksFailed += 1;
      throw err;
    } finally {
      this.activeTaskCount = Math.max(0, this.activeTaskCount - 1);
      this.abortController = null;
      await this.setAgentStatus(meta.agentType, 'idle');
      this.currentTask = null;
      this.currentAgent = null;
    }
  }

  private async recordAgentRun(agentType: string, taskId: string, status: string, t0: number, label: string, error: string | null): Promise<void> {
    const agent = await this.pool.query<{ id: string }>(`SELECT id FROM agents WHERE agent_type=$1`, [agentType]);
    if (!agent.rows[0]) return;
    await this.pool.query(
      `INSERT INTO agent_runs (id, agent_id, task_id, status, started_at, completed_at, duration_ms, summary, error_message, tokens_used)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,0)`,
      [crypto.randomUUID(), agent.rows[0].id, taskId, status, new Date(t0).toISOString(), nowIso(), Date.now() - t0, label, error]
    );
  }

  private async runPipeline(resuming: boolean): Promise<void> {
    try {
      this.config = await this.getConfig();
      this.currentStage = 'preflight';
      this.setStage('preflight', { status: 'running', detail: 'Checking PostgreSQL, campaign, discovery sources & providers' });
      this.status = resuming ? 'running' : 'starting';
      await this.persist();

      const pf = await this.runPreflight();
      this.preflight = pf.checks;
      if (pf.blocked || !pf.campaign) {
        this.freezeClock();
        this.status = 'blocked';
        const blockers = pf.checks.filter((c) => c.status === 'blocked');
        this.errorMessage = blockers.map((c) => `${c.label}: ${c.detail}${c.recovery ? ` (${c.recovery})` : ''}`).join(' | ') || 'Preflight failed';
        this.setStage('preflight', { status: 'blocked', detail: this.errorMessage });
        for (const s of this.stages) if (s.id !== 'preflight') s.status = 'blocked';
        this.currentStage = null;
        await this.persist({ endedAt: nowIso() });
        return;
      }

      this.campaign = pf.campaign;
      await this.pool.query(`UPDATE daily_work_sessions SET campaign_id=$2, preflight_json=$3 WHERE id=$1`, [
        this.sessionId,
        pf.campaign.id,
        JSON.stringify(pf.checks),
      ]);
      this.setStage('preflight', { status: 'done', detail: 'Preflight passed' });
      this.status = 'running';
      await this.persist();

      const slices = await this.planSlices(pf.campaign.id);
      const campRow = await this.pool.query<{
        instagram_enabled: number;
        tiktok_enabled: number;
        instagram_daily_target: number;
        tiktok_daily_target: number;
      }>(
        `SELECT instagram_enabled, tiktok_enabled, instagram_daily_target, tiktok_daily_target FROM campaigns WHERE id=$1`,
        [pf.campaign.id]
      );
      if (campRow.rows[0]) {
        const cr = campRow.rows[0];
        this.instagram.dailyTarget =
          cr.instagram_enabled === 0
            ? 0
            : this.config.instagramDailyTarget !== 30
              ? this.config.instagramDailyTarget
              : (cr.instagram_daily_target ?? 30);
        this.tiktok.dailyTarget =
          cr.tiktok_enabled === 0
            ? 0
            : this.config.tiktokDailyTarget !== 30
              ? this.config.tiktokDailyTarget
              : (cr.tiktok_daily_target ?? 30);
      }
      this.planned = {
        slices: slices.length,
        maxBusinesses: this.instagram.dailyTarget + this.tiktok.dailyTarget,
        maxAudits: this.config.maxAuditsPerDay,
      };
      await this.persist();

      // Parallel Producer-Consumer Pipelines:
      // Instagram & TikTok discover simultaneously, and each verified business is immediately
      // sent to Website Investigation -> Lead Qualification -> Session Batch Recording without waiting.
      await this.runParallelPipelines(slices);

      // Stage 6: Engagement Preparation (Honest capability boundary)
      await this.stageEngagement();

      // Stage 7: Separate IG & TikTok Daily Report & Auto-Completion
      await this.finalize(false);
    } catch (err) {
      if (err instanceof SessionAbort) {
        if (err.reason === 'end') await this.finalize(true);
        return;
      }
      throw err;
    }
  }

  private async planSlices(campaignId: string): Promise<Slice[]> {
    const c = await this.pool.query<{ target_countries_json: string; target_cities_json: string; target_industries_json: string }>(
      `SELECT target_countries_json, target_cities_json, target_industries_json FROM campaigns WHERE id=$1`,
      [campaignId]
    );
    const row = c.rows[0];
    const countries = (JSON.parse(row.target_countries_json) as string[]).map((x) => x.toUpperCase());
    const cities = JSON.parse(row.target_cities_json || '[]') as string[];
    const industries = JSON.parse(row.target_industries_json) as string[];
    const out: Slice[] = [];
    const perCountry = countries.map((country) => {
      const matched = cities.filter((city) => CITY_BOUNDING_BOXES[`${country}:${city}`]);
      const useCities =
        matched.length > 0
          ? matched
          : Object.values(CITY_BOUNDING_BOXES).filter((b) => b.country === country).slice(0, 1).map((b) => b.city);
      return useCities.map((city) => ({ country, city }));
    });
    for (let i = 0; i < industries.length; i++) {
      for (const list of perCountry) {
        for (const loc of list) {
          out.push({
            key: `${loc.country}:${loc.city}:${industries[i].toLowerCase()}`,
            country: loc.country,
            city: loc.city,
            industry: industries[i],
          });
        }
      }
    }
    const effectiveMax = this.config.maxSlices <= 2 ? this.config.maxSlices : Math.max(this.config.maxSlices, 30);
    return out.slice(0, effectiveMax);
  }

  /**
   * True Parallel Producer-Consumer Pipeline:
   * - Instagram Discovery Producer and TikTok Discovery Producer run simultaneously via Promise.all.
   * - As each verified business is produced, it is immediately queued into a bounded Website
   *   Investigator + Lead Qualification consumer pool (respecting hardware concurrency).
   * - Continues searching slices/offsets until the QUALIFIED target (30 IG / 30 TikTok) is reached
   *   or sources/budgets are exhausted.
   * - Enforces 80/20 Priority A (No Verified Independent Website) vs Priority B (Poor Website),
   *   rejects professional websites, never counts previously qualified businesses toward today's
   *   new qualified target, and records every item in `session_business_items`.
   */
  private async runParallelPipelines(slices: Slice[]): Promise<void> {
    const totalTarget = this.instagram.dailyTarget + this.tiktok.dailyTarget;
    this.setStage('discovery', { status: 'running', total: totalTarget, processed: 0, detail: 'Instagram & TikTok discovery running in parallel' });
    this.setStage('verification', { status: 'running', total: totalTarget, processed: 0, detail: 'Verifying incoming profiles' });
    this.setStage('audit', { status: 'running', total: totalTarget, processed: 0, detail: 'Waiting for verified businesses' });
    this.setStage('qualification', { status: 'running', total: totalTarget, processed: 0, detail: 'Applying 80/20 website-first qualification gate' });
    await this.persist();

    const maxAuditConcurrency = Math.min(3, Math.max(2, this.config.auditConcurrency));
    let activeAudits = 0;
    const waitQueue: Array<() => void> = [];
    const acquireAuditSlot = async (): Promise<void> => {
      if (activeAudits < maxAuditConcurrency) {
        activeAudits += 1;
        return;
      }
      await new Promise<void>((resolve) => waitQueue.push(resolve));
      activeAudits += 1;
    };
    const releaseAuditSlot = (): void => {
      activeAudits = Math.max(0, activeAudits - 1);
      const next = waitQueue.shift();
      if (next) next();
    };

    const inFlightConsumers = new Set<Promise<void>>();
    const processedInSession = new Set<string>();

    const enqueueBusiness = (platform: 'instagram' | 'tiktok', businessId: string, isNewProfile: boolean) => {
      const dedupeKey = `${platform}:${businessId}`;
      if (processedInSession.has(dedupeKey)) return;
      processedInSession.add(dedupeKey);

      const taskPromise = (async () => {
        const prog = platform === 'instagram' ? this.instagram : this.tiktok;
        await this.gate();
        if (prog.businessesQualified >= prog.dailyTarget) return;

        // Check if this business was ALREADY qualified in a previous day's session so we never inflate today's count
        const prevQualRes = await this.pool.query<{ cnt: string }>(
          `SELECT count(*)::text cnt FROM session_business_items WHERE business_id=$1 AND discovery_status='qualified' AND session_id <> $2`,
          [businessId, this.sessionId]
        );
        const isPreviouslyQualified = Number(prevQualRes.rows[0]?.cnt ?? 0) > 0;

        await acquireAuditSlot();
        prog.websitesInProgress += 1;
        this.setWorker('website_investigator', {
          status: 'active',
          activeCount: activeAudits,
          detail: `Checking ${activeAudits} website${activeAudits === 1 ? '' : 's'} (desktop & mobile)`,
        });
        await this.persist();

        try {
          await this.gate();
          const auditRes = await this.deps.websiteQuality.investigateBusiness(businessId, {
            captureScreenshots: this.config.captureScreenshots,
            sessionId: this.sessionId ?? undefined,
          });
          prog.websiteInvestigationsCompleted += 1;
          this.counters.websitesAudited += 1;

          this.setWorker('lead_qualification', {
            status: 'active',
            activeCount: 1,
            detail: `Evaluating ${platform === 'instagram' ? 'Instagram' : 'TikTok'} website opportunity`,
          });

          const qual = await this.deps.socialQualifier.qualifyBusiness(businessId);
          this.counters.leadsScored += 1;

          const isNoWebsite =
            auditRes.websiteClassification === 'no_verified_website' ||
            auditRes.websiteClassification === 'social_media_only' ||
            auditRes.websiteClassification === 'third_party_booking_only';
          const isPoorWebsite = auditRes.websiteClassification === 'upgrade_opportunity';
          const isProfessional = auditRes.websiteClassification === 'professional_website';

          // 80/20 Website-First Priority Gate:
          // Priority A (No Verified Independent Website) always accepted up to dailyTarget.
          // Priority B (Genuinely Poor Website) accepted up to 20% preferred cap (min 6) or remaining slots if no-website supply is scarce.
          const poorCap = Math.max(6, Math.ceil(prog.dailyTarget * 0.25));
          let accepted = false;
          let rejectionReason: string | null = qual.rejectionReason;
          let qualificationReason: string | null = null;

          if (isPreviouslyQualified) {
            accepted = false;
            rejectionReason = 'Previously qualified in an earlier daily batch (preserved in history without inflating today’s target).';
          } else if (isProfessional || qual.rejectionReason) {
            accepted = false;
            rejectionReason = qual.rejectionReason || 'Modern professional website already in place.';
          } else if (isNoWebsite && prog.businessesQualified < prog.dailyTarget) {
            accepted = true;
            prog.noWebsiteQualified += 1;
            this.counters.businessesWithoutWebsite += 1;
            qualificationReason = `Priority A: ${auditRes.websiteClassification.replace(/_/g, ' ')} — high-value new website build opportunity.`;
          } else if (isPoorWebsite && prog.businessesQualified < prog.dailyTarget && prog.poorWebsiteQualified < poorCap) {
            accepted = true;
            prog.poorWebsiteQualified += 1;
            this.counters.businessesWithOpportunity += 1;
            qualificationReason = `Priority B: Website improvement opportunity (quality ${auditRes.qualityScore ?? 'N/A'}/100) with verified visual/technical findings.`;
          } else if (isPoorWebsite && prog.poorWebsiteQualified >= poorCap) {
            accepted = false;
            rejectionReason = 'Poor-website 20% daily distribution cap reached; prioritizing businesses without verified websites.';
          } else {
            accepted = false;
            rejectionReason = rejectionReason || 'Did not meet website-first qualification threshold.';
          }

          if (accepted) {
            prog.businessesQualified += 1;
            this.counters.qualifiedLeads += 1;
          } else {
            prog.businessesRejected += 1;
          }

          prog.progressPct = prog.dailyTarget > 0 ? Math.min(100, Math.round((prog.businessesQualified / prog.dailyTarget) * 100)) : 100;

          // Persist exact session snapshot row into session_business_items
          const now = nowIso();
          await this.pool.query(
            `INSERT INTO session_business_items (
               id, session_id, business_id, platform, discovery_status, is_new_business,
               is_previously_qualified, website_classification, website_confidence,
               website_quality_score, opportunity_score, verification_confidence,
               qualification_reason, rejection_reason, website_audit_id,
               engagement_drafts_count, discovered_at, updated_at
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,0,$16,$16)
             ON CONFLICT (session_id, business_id, platform) DO UPDATE SET
               discovery_status = EXCLUDED.discovery_status,
               website_classification = EXCLUDED.website_classification,
               website_quality_score = EXCLUDED.website_quality_score,
               opportunity_score = EXCLUDED.opportunity_score,
               qualification_reason = EXCLUDED.qualification_reason,
               rejection_reason = EXCLUDED.rejection_reason,
               website_audit_id = EXCLUDED.website_audit_id,
               updated_at = EXCLUDED.updated_at`,
            [
              crypto.randomUUID(),
              this.sessionId,
              businessId,
              platform,
              accepted ? 'qualified' : 'rejected',
              isNewProfile,
              isPreviouslyQualified,
              auditRes.websiteClassification,
              auditRes.coveragePct,
              isNoWebsite ? null : auditRes.qualityScore,
              qual.opportunityScore,
              auditRes.coveragePct || 75,
              qualificationReason,
              rejectionReason,
              auditRes.auditId,
              now,
            ]
          );

          // Update live stage counters consistently from authoritative state
          const totalVerified = this.instagram.profilesVerified + this.tiktok.profilesVerified;
          const totalAudited = this.instagram.websiteInvestigationsCompleted + this.tiktok.websiteInvestigationsCompleted;
          const totalQualified = this.instagram.businessesQualified + this.tiktok.businessesQualified;
          this.setStage('audit', {
            status: 'running',
            processed: totalAudited,
            total: Math.max(totalVerified, totalAudited),
            detail: `Checked ${totalAudited} websites (IG ${this.instagram.websiteInvestigationsCompleted}, TikTok ${this.tiktok.websiteInvestigationsCompleted})`,
          });
          this.setStage('qualification', {
            status: 'running',
            processed: totalQualified,
            total: totalTarget,
            detail: `${totalQualified}/${totalTarget} qualified (IG ${this.instagram.businessesQualified}/${this.instagram.dailyTarget} · TikTok ${this.tiktok.businessesQualified}/${this.tiktok.dailyTarget})`,
          });
          await this.persist();
        } catch (err) {
          if (err instanceof SessionAbort) throw err;
          this.counters.websiteAuditFailures += 1;
        } finally {
          prog.websitesInProgress = Math.max(0, prog.websitesInProgress - 1);
          releaseAuditSlot();
          if (activeAudits === 0) {
            this.setWorker('website_investigator', { status: 'idle', activeCount: 0, detail: 'Waiting for verified profiles' });
            this.setWorker('lead_qualification', { status: 'idle', activeCount: 0, detail: 'Waiting for website checks' });
          }
        }
      })().finally(() => {
        inFlightConsumers.delete(taskPromise);
      });

      inFlightConsumers.add(taskPromise);
    };

    const runPlatformProducer = async (platform: 'instagram' | 'tiktok'): Promise<void> => {
      const prog = platform === 'instagram' ? this.instagram : this.tiktok;
      const workerId = platform === 'instagram' ? 'instagram_discovery' : 'tiktok_discovery';
      if (prog.dailyTarget <= 0) {
        prog.currentAgentStatus = 'Skipped (target 0)';
        this.setWorker(workerId, { status: 'completed', activeCount: 0, detail: 'Disabled in campaign' });
        return;
      }

      prog.currentAgentStatus = 'Discovering profiles';
      this.setWorker(workerId, { status: 'active', activeCount: 1, detail: 'Starting targeted search' });
      await this.persist();

      // Search dynamically across campaign slices until QUALIFIED target is reached (bounded to 24 slices max)
      const maxSlicesToTry = Math.min(slices.length, 24);
      let slicesTried = 0;
      let consecutiveErrors = 0;

      for (let i = 0; i < maxSlicesToTry; i++) {
        await this.gate();
        if (prog.businessesQualified >= prog.dailyTarget) break;
        if (consecutiveErrors >= 3) break;

        const slice = slices[i];
        slicesTried += 1;
        prog.currentLocation = `${slice.city}, ${slice.country}`;
        prog.currentIndustry = slice.industry;
        prog.currentSearchOperation = `Searching ${slice.industry} in ${slice.city}, ${slice.country}`;
        this.setWorker(workerId, {
          status: 'active',
          activeCount: 1,
          detail: `Searching ${slice.industry} in ${slice.city}`,
        });
        await this.persist();

        // Request enough candidates to cover remaining qualified target (accounting for rejections)
        const remainingQual = Math.max(1, prog.dailyTarget - prog.businessesQualified);
        const batchLimit = Math.min(12, Math.max(4, remainingQual));

        try {
          const out = await this.runTask(
            {
              key: `social_disc:${platform}:${slice.key}:${slicesTried}`,
              taskType: `${platform}.discover`,
              agentType: 'business_discovery',
              label: `${platform === 'instagram' ? 'Instagram' : 'TikTok'} Discovery: ${slice.industry} in ${slice.city}, ${slice.country}`,
              stage: 'discovery',
              priority: 80,
            },
            async (signal) => {
              const r = await this.deps.socialDiscovery.discoverForPlatform({
                platform,
                country: slice.country,
                city: slice.city,
                industry: slice.industry,
                limit: batchLimit,
                campaignId: this.campaign?.id ?? null,
                localParquetPath: this.deps.localParquetPath,
                allowWebsiteLinkEnrichment: platform === 'tiktok' || batchLimit > 0,
                signal,
              });
              if (r.outcome === 'failed_source_unavailable') {
                throw new Error(r.explanation);
              }
              return {
                result: r as unknown as Record<string, unknown>,
                recordsProcessed: r.scanned,
                resultsProduced: r.discovered,
                zeroReason: r.discovered === 0 ? r.explanation : undefined,
              };
            }
          );

          const res = out.result as unknown as import('../discovery/social-first-discovery').SocialDiscoveryBatchResult;
          if (res.outcome === 'failed_source_unavailable' || res.error) {
            consecutiveErrors += 1;
            prog.errors.push(res.error ?? `${slice.city} ${slice.industry}: source error`);
          } else {
            consecutiveErrors = 0;
          }
          prog.candidatesDiscovered += res.scanned;
          this.counters.duplicatesSkipped += res.duplicatesSkipped;

          for (const item of res.results) {
            this.sessionDiscoveredBusinessIds.get(platform)!.add(item.businessId);
            prog.profilesDiscovered += 1;
            prog.profilesVerified += 1;
            this.counters.businessesDiscovered += 1;
            this.counters.businessesVerified += 1;
            // Immediately hand off to Website Investigator + Qualification workers (producer-consumer!)
            enqueueBusiness(platform, item.businessId, item.isNewProfile);
          }

          this.setStage('discovery', {
            status: 'running',
            processed: this.instagram.profilesDiscovered + this.tiktok.profilesDiscovered,
            total: totalTarget,
            detail: `IG ${this.instagram.profilesVerified} verified (${this.instagram.businessesQualified}/${this.instagram.dailyTarget} qualified) · TikTok ${this.tiktok.profilesVerified} verified (${this.tiktok.businessesQualified}/${this.tiktok.dailyTarget} qualified)`,
          });
          this.setStage('verification', {
            status: 'running',
            processed: this.instagram.profilesVerified + this.tiktok.profilesVerified,
            total: Math.max(this.instagram.profilesDiscovered + this.tiktok.profilesDiscovered, totalTarget),
            detail: `IG ${this.instagram.profilesVerified} verified · TikTok ${this.tiktok.profilesVerified} verified`,
          });
          await this.persist();

          // Wait briefly if consumer backlog is large so we notice as soon as qualified target is hit
          if (inFlightConsumers.size >= maxAuditConcurrency * 2) {
            await Promise.race([...inFlightConsumers]).catch(() => undefined);
          }
        } catch (err) {
          if (err instanceof SessionAbort) throw err;
          consecutiveErrors += 1;
          prog.errors.push(`${slice.city} ${slice.industry}: search could not complete`);
        }
      }

      // Wait for this platform's in-flight consumer tasks before reporting final shortfall
      await Promise.allSettled([...inFlightConsumers]);

      if (prog.businessesQualified >= prog.dailyTarget) {
        prog.currentAgentStatus = 'Daily target reached';
        prog.shortfallReason = null;
      } else {
        prog.currentAgentStatus = 'Completed';
        prog.shortfallReason = `Qualified ${prog.businessesQualified} of ${prog.dailyTarget} ${platform === 'instagram' ? 'Instagram' : 'TikTok'} businesses across ${slicesTried} market searches (${prog.profilesVerified} verified, ${prog.businessesRejected} rejected).`;
      }
      prog.currentSearchOperation = null;
      this.setWorker(workerId, {
        status: 'completed',
        activeCount: 0,
        detail: `${prog.businessesQualified}/${prog.dailyTarget} qualified`,
      });
      await this.persist();
    };

    // Launch Instagram & TikTok producers SIMULTANEOUSLY!
    await Promise.all([runPlatformProducer('instagram'), runPlatformProducer('tiktok')]);
    // Drain any remaining consumer work
    await Promise.allSettled([...inFlightConsumers]);

    const totalErrors = this.instagram.errors.length + this.tiktok.errors.length;
    const totalDiscovered = this.instagram.profilesDiscovered + this.tiktok.profilesDiscovered;
    this.setStage('discovery', {
      status: totalDiscovered === 0 && totalErrors > 0 ? 'failed' : 'done',
      processed: totalDiscovered,
      total: totalTarget,
      detail:
        totalDiscovered === 0 && totalErrors > 0
          ? `Discovery failed across configured slices (${totalErrors} error(s))`
          : `IG ${this.instagram.profilesVerified} verified · TikTok ${this.tiktok.profilesVerified} verified`,
    });
    this.setStage('verification', {
      status: 'done',
      processed: this.instagram.profilesVerified + this.tiktok.profilesVerified,
      total: this.instagram.profilesDiscovered + this.tiktok.profilesDiscovered,
      detail: `IG ${this.instagram.profilesVerified} verified · TikTok ${this.tiktok.profilesVerified} verified`,
    });
    this.setStage('audit', {
      status: 'done',
      processed: this.counters.websitesAudited,
      total: this.counters.websitesAudited,
      detail: `Checked ${this.counters.websitesAudited} websites`,
    });
    this.setStage('qualification', {
      status: 'done',
      processed: this.counters.qualifiedLeads,
      total: totalTarget,
      detail: `Qualified ${this.counters.qualifiedLeads} clients (IG ${this.instagram.businessesQualified}/${this.instagram.dailyTarget} · TikTok ${this.tiktok.businessesQualified}/${this.tiktok.dailyTarget})`,
    });
    this.setWorker('website_investigator', { status: 'completed', activeCount: 0, detail: `Checked ${this.counters.websitesAudited} websites` });
    this.setWorker('lead_qualification', { status: 'completed', activeCount: 0, detail: `Qualified ${this.counters.qualifiedLeads} businesses` });
    await this.persist();
  }

  private async stageSocialDiscovery(platform: 'instagram' | 'tiktok', slices: Slice[]): Promise<void> {
    const prog = platform === 'instagram' ? this.instagram : this.tiktok;
    if (prog.dailyTarget <= 0) {
      prog.currentAgentStatus = 'Skipped (target 0)';
      return;
    }
    this.setStage('discovery', {
      status: 'running',
      total: this.config.instagramDailyTarget + this.config.tiktokDailyTarget,
      processed: this.instagram.profilesDiscovered + this.tiktok.profilesDiscovered,
      detail: `Discovering ${platform} business profiles...`,
    });
    prog.currentAgentStatus = 'Discovering profiles';
    await this.persist();

    let sliceErrors = 0;
    for (const slice of slices) {
      await this.gate();
      if (prog.profilesDiscovered >= prog.dailyTarget) break;
      const needed = Math.min(this.config.perSliceLimit, prog.dailyTarget - prog.profilesDiscovered);
      prog.currentSearchOperation = `${slice.industry} in ${slice.city}, ${slice.country}`;
      await this.persist();

      try {
        const out = await this.runTask(
          {
            key: `social_disc:${platform}:${slice.key}`,
            taskType: `${platform}.discover`,
            agentType: 'business_discovery',
            label: `${platform === 'instagram' ? 'Instagram' : 'TikTok'} Discovery: ${slice.industry} in ${slice.city}, ${slice.country}`,
            stage: 'discovery',
            priority: 80,
          },
          async (signal) => {
            const r = await this.deps.socialDiscovery.discoverForPlatform({
              platform,
              country: slice.country,
              city: slice.city,
              industry: slice.industry,
              limit: needed,
              campaignId: this.campaign?.id ?? null,
              localParquetPath: this.deps.localParquetPath,
              allowWebsiteLinkEnrichment: platform === 'tiktok' || needed > 0,
              signal,
            });
            if (r.outcome === 'failed_source_unavailable') throw new Error(r.explanation);
            return {
              result: {
                discovered: r.discovered,
                duplicatesSkipped: r.duplicatesSkipped,
                businessIds: r.results.map((x) => x.businessId),
                verified: r.results.filter((x) => x.verificationStatus === 'verified_business').length,
                explanation: r.explanation,
              },
              recordsProcessed: r.scanned,
              resultsProduced: r.discovered,
              zeroReason: r.explanation,
            };
          }
        );

        const res = out.result as { discovered?: number; duplicatesSkipped?: number; verified?: number; businessIds?: string[] };
        if (!out.skippedFromCheckpoint) {
          prog.profilesDiscovered += Number(res.discovered ?? 0);
          prog.profilesVerified += Number(res.verified ?? 0);
          this.counters.businessesDiscovered += Number(res.discovered ?? 0);
          this.counters.businessesVerified += Number(res.verified ?? 0);
          this.counters.duplicatesSkipped += Number(res.duplicatesSkipped ?? 0);
        }
        for (const bid of res.businessIds ?? []) {
          this.sessionDiscoveredBusinessIds.get(platform)!.add(bid);
        }
        prog.progressPct = Math.min(100, Math.round((prog.profilesDiscovered / Math.max(1, prog.dailyTarget)) * 50));
      } catch (err) {
        if (err instanceof SessionAbort) throw err;
        sliceErrors += 1;
        prog.errors.push(`${slice.city}/${slice.industry}: ${err instanceof Error ? err.message : String(err)}`);
      }
      this.setStage('discovery', {
        processed: this.instagram.profilesDiscovered + this.tiktok.profilesDiscovered,
        detail: `IG ${this.instagram.profilesDiscovered}/${this.instagram.dailyTarget} · TikTok ${this.tiktok.profilesDiscovered}/${this.tiktok.dailyTarget}`,
      });
      await this.persist();
    }

    prog.currentSearchOperation = null;
    if (prog.profilesDiscovered < prog.dailyTarget) {
      prog.shortfallReason =
        platform === 'tiktok'
          ? `Discovered ${prog.profilesDiscovered}/${prog.dailyTarget} verified TikTok business profiles across ${slices.length} configured slices. TikTok provides no commercial business discovery API; results come strictly from verified Overture social links and public local business homepages.`
          : `Discovered ${prog.profilesDiscovered}/${prog.dailyTarget} verified Instagram business profiles across ${slices.length} configured slices.`;
    }
    prog.currentAgentStatus = sliceErrors > 0 && prog.profilesDiscovered === 0 ? 'Source unavailable' : 'Discovery complete';

    if (platform === 'tiktok') {
      const totalDisc = this.instagram.profilesDiscovered + this.tiktok.profilesDiscovered;
      this.setStage('discovery', {
        status: totalDisc > 0 ? 'done' : sliceErrors > 0 ? 'failed' : 'done',
        detail: `IG ${this.instagram.profilesDiscovered}/${this.instagram.dailyTarget} · TikTok ${this.tiktok.profilesDiscovered}/${this.tiktok.dailyTarget}`,
      });
    }
    await this.persist();
  }

  private async stageWebsiteInvestigation(): Promise<void> {
    await this.gate();
    const igIds = Array.from(this.sessionDiscoveredBusinessIds.get('instagram') ?? []);
    const ttIds = Array.from(this.sessionDiscoveredBusinessIds.get('tiktok') ?? []);
    const uniqueBizIds = Array.from(new Set([...igIds, ...ttIds])).slice(0, this.config.maxAuditsPerDay);

    this.setStage('audit', {
      status: 'running',
      total: uniqueBizIds.length,
      processed: 0,
      detail: `Investigating ${uniqueBizIds.length} social-discovered business website(s)`,
    });
    if (igIds.length > 0) this.instagram.currentAgentStatus = 'Investigating websites';
    if (ttIds.length > 0) this.tiktok.currentAgentStatus = 'Investigating websites';
    await this.persist();

    if (uniqueBizIds.length === 0) {
      this.setStage('audit', { status: 'skipped', detail: 'No new social businesses to investigate' });
      await this.persist();
      return;
    }

    let processed = 0;
    for (const bizId of uniqueBizIds) {
      await this.gate();
      const bizRow = await this.pool.query<{ name: string }>(`SELECT name FROM businesses WHERE id=$1`, [bizId]);
      const name = bizRow.rows[0]?.name ?? bizId;
      try {
        const out = await this.runTask(
          {
            key: `web_investigate:${bizId}`,
            taskType: 'audit.website',
            agentType: 'website_audit',
            label: `Investigate website: ${name}`,
            stage: 'audit',
            priority: 65,
          },
          async () => {
            const inv = await this.deps.websiteQuality.investigateBusiness(bizId, {
              captureScreenshots: this.config.captureScreenshots,
            });
            return {
              result: {
                auditId: inv.auditId,
                classification: inv.websiteClassification,
                qualityScore: inv.qualityScore,
                coveragePct: inv.coveragePct,
                hasDesktopScreenshot: Boolean(inv.desktopScreenshotPath),
                hasMobileScreenshot: Boolean(inv.mobileScreenshotPath),
              },
              recordsProcessed: 1,
              resultsProduced: 1,
            };
          }
        );
        if (!out.skippedFromCheckpoint) {
          this.counters.websitesAudited += 1;
          if ((out.result as { classification?: string }).classification === 'no_verified_website') {
            this.counters.businessesWithoutWebsite += 1;
          }
          if (this.sessionDiscoveredBusinessIds.get('instagram')!.has(bizId)) {
            this.instagram.websiteInvestigationsCompleted += 1;
          }
          if (this.sessionDiscoveredBusinessIds.get('tiktok')!.has(bizId)) {
            this.tiktok.websiteInvestigationsCompleted += 1;
          }
        }
      } catch (err) {
        if (err instanceof SessionAbort) throw err;
        this.counters.websiteAuditFailures += 1;
      }
      processed += 1;
      this.setStage('audit', {
        processed,
        detail: `${this.counters.websitesAudited} investigated (${this.counters.websiteAuditFailures} failed)`,
      });
      await this.persist();
    }

    this.setStage('audit', { status: 'done' });
    await this.persist();
  }

  private async stageQualification(): Promise<void> {
    await this.gate();
    const igIds = Array.from(this.sessionDiscoveredBusinessIds.get('instagram') ?? []);
    const ttIds = Array.from(this.sessionDiscoveredBusinessIds.get('tiktok') ?? []);
    const uniqueBizIds = Array.from(new Set([...igIds, ...ttIds]));

    this.setStage('qualification', {
      status: 'running',
      total: uniqueBizIds.length,
      processed: 0,
      detail: `Scoring ${uniqueBizIds.length} verified social business(es)`,
    });
    await this.persist();

    if (uniqueBizIds.length === 0) {
      this.setStage('qualification', { status: 'skipped', detail: 'No verified social businesses to qualify' });
      await this.persist();
      return;
    }

    await this.runTask(
      {
        key: 'social_qualify:all',
        taskType: 'leads.qualify',
        agentType: 'lead_qualification',
        label: `Qualify ${uniqueBizIds.length} Instagram & TikTok business opportunities`,
        stage: 'qualification',
        priority: 55,
      },
      async () => {
        let qualified = 0;
        for (const bizId of uniqueBizIds) {
          await this.gate();
          const res = await this.deps.socialQualifier.qualifyBusiness(bizId, this.config.minQualifiedScore);
          this.counters.leadsScored += 1;
          if (res.qualified) {
            qualified += 1;
            this.counters.businessesWithOpportunity += 1;
            if (this.sessionDiscoveredBusinessIds.get('instagram')!.has(bizId)) {
              this.instagram.businessesQualified += 1;
            }
            if (this.sessionDiscoveredBusinessIds.get('tiktok')!.has(bizId)) {
              this.tiktok.businessesQualified += 1;
            }
          } else {
            if (this.sessionDiscoveredBusinessIds.get('instagram')!.has(bizId)) {
              this.instagram.businessesRejected += 1;
            }
            if (this.sessionDiscoveredBusinessIds.get('tiktok')!.has(bizId)) {
              this.tiktok.businessesRejected += 1;
            }
          }
        }
        this.counters.qualifiedLeads = qualified;
        this.instagram.progressPct = Math.min(
          100,
          Math.round((this.instagram.businessesQualified / Math.max(1, this.instagram.dailyTarget)) * 100)
        );
        this.tiktok.progressPct = Math.min(
          100,
          Math.round((this.tiktok.businessesQualified / Math.max(1, this.tiktok.dailyTarget)) * 100)
        );
        return {
          result: {
            scored: uniqueBizIds.length,
            qualified,
            instagramQualified: this.instagram.businessesQualified,
            tiktokQualified: this.tiktok.businessesQualified,
          },
          recordsProcessed: uniqueBizIds.length,
          resultsProduced: qualified,
          zeroReason: 'No discovered business met the website-opportunity qualification threshold.',
        };
      }
    );

    this.setStage('qualification', {
      status: 'done',
      processed: uniqueBizIds.length,
      detail: `IG ${this.instagram.businessesQualified}/${this.instagram.dailyTarget} qualified · TikTok ${this.tiktok.businessesQualified}/${this.tiktok.dailyTarget} qualified`,
    });
    await this.persist();
  }

  private async stageEngagement(): Promise<void> {
    await this.gate();
    const totalQual = this.instagram.businessesQualified + this.tiktok.businessesQualified;
    this.setStage('engagement', {
      status: 'running',
      detail: totalQual === 0 ? 'Checking qualified businesses for engagement' : `Preparing engagement for ${totalQual} qualified businesses`,
    });
    await this.persist();

    let likesPrepared = 0;
    let commentsPrepared = 0;
    let profileReviewsPrepared = 0;
    let relevantPostsIdentified = 0;
    let profilesVerified = 0;
    let profilesUnavailable = 0;
    let awaitingVerification = 0;

    if (this.deps.relationships && this.sessionId && totalQual > 0) {
      const qualRows = await this.deps.dbCtx.pool.query<{ business_id: string; platform: string }>(
        `SELECT DISTINCT business_id, platform
         FROM session_business_items
         WHERE session_id = $1 AND discovery_status = 'qualified'
         LIMIT 80`,
        [this.sessionId]
      );

      const igBizIds = qualRows.rows.filter((r) => r.platform !== 'tiktok').map((r) => r.business_id);
      const ttBizIds = qualRows.rows.filter((r) => r.platform === 'tiktok').map((r) => r.business_id);

      const runLane = async (plat: 'instagram' | 'tiktok', bizIds: string[]) => {
        for (const businessId of bizIds) {
          await this.gate();
          const res = await this.deps.relationships!.prepareEngagementForBusiness({
            businessId,
            platform: plat,
            sessionId: this.sessionId,
          });
          likesPrepared += res.likesPrepared;
          commentsPrepared += res.commentsPrepared;
          profileReviewsPrepared += res.profileReviewsPrepared;
          relevantPostsIdentified += res.postsIdentified;
          profilesVerified += res.profilesVerified;
          profilesUnavailable += res.profilesUnavailable;
          awaitingVerification += res.awaitingVerification;
          const preparedForBiz = res.likesPrepared + res.commentsPrepared;
          if (plat === 'instagram') {
            this.instagram.engagementDraftsPrepared += preparedForBiz;
            if (res.availability === 'verification_challenge') {
              this.instagram.currentAgentStatus = 'Verification Required';
              break;
            }
          } else {
            this.tiktok.engagementDraftsPrepared += preparedForBiz;
            if (res.availability === 'verification_challenge') {
              this.tiktok.currentAgentStatus = 'Verification Required';
              break;
            }
          }
        }
      };

      // Run Instagram and TikTok post-qualification research in parallel and independently
      await Promise.all([runLane('instagram', igBizIds), runLane('tiktok', ttBizIds)]);
      this.counters.engagementDraftsPrepared = likesPrepared + commentsPrepared;
    }

    const totalActionDrafts = likesPrepared + commentsPrepared;
    const totalQueueItems = totalActionDrafts + profileReviewsPrepared;

    await this.runTask(
      {
        key: 'engagement:prepare',
        taskType: 'engagement.research',
        agentType: 'engagement_assistant',
        label: 'Verify profiles, research recent posts & prepare contextual engagement drafts',
        stage: 'engagement',
        priority: 40,
      },
      async () => ({
        result: {
          qualifiedBusinesses: totalQual,
          profilesVerified,
          profilesUnavailable,
          relevantPostsIdentified,
          likesPrepared,
          commentsPrepared,
          profileReviewsPrepared,
          awaitingVerification,
          draftsPrepared: totalActionDrafts,
        },
        recordsProcessed: totalQual,
        resultsProduced: totalQueueItems,
        status: totalQueueItems > 0 ? ('completed' as const) : ('skipped' as const),
        zeroReason:
          totalQueueItems > 0
            ? undefined
            : awaitingVerification > 0
              ? 'Paused awaiting manual platform verification in the browser.'
              : totalQual === 0
                ? 'No qualified Instagram or TikTok businesses available for engagement.'
                : 'No new engagement items were needed (profiles unavailable or already queued).',
      })
    );

    const detailParts: string[] = [];
    if (relevantPostsIdentified > 0) detailParts.push(`${relevantPostsIdentified} recent post(s) researched`);
    if (likesPrepared > 0) detailParts.push(`${likesPrepared} like opportunity(ies)`);
    if (commentsPrepared > 0) detailParts.push(`${commentsPrepared} AI comment draft(s)`);
    if (profileReviewsPrepared > 0) detailParts.push(`${profileReviewsPrepared} assisted profile review(s)`);
    if (awaitingVerification > 0) detailParts.push(`${awaitingVerification} awaiting browser verification`);
    if (profilesUnavailable > 0) detailParts.push(`${profilesUnavailable} unavailable profile(s) excluded`);

    this.setStage('engagement', {
      status: totalQueueItems > 0 || awaitingVerification > 0 ? 'done' : 'skipped',
      detail:
        detailParts.length > 0
          ? detailParts.join(' · ')
          : totalQual === 0
            ? 'No qualified leads yet'
            : `${totalQual} qualified profile(s) already queued in Engagement`,
    });
    if (this.instagram.currentAgentStatus !== 'Verification Required') {
      this.instagram.currentAgentStatus = 'Completed';
    }
    if (this.tiktok.currentAgentStatus !== 'Verification Required') {
      this.tiktok.currentAgentStatus = 'Completed';
    }
    await this.persist();
  }

  private async finalize(partial: boolean): Promise<void> {
    this.abortReason = null;
    this.status = partial ? 'ending' : 'running';
    this.currentStage = 'report';
    this.setStage('report', { status: 'running', detail: 'Generating Instagram & TikTok daily report' });
    for (const s of this.stages) {
      if (partial && (s.status === 'running' || s.status === 'pending') && s.id !== 'report') {
        s.status = s.status === 'running' ? 'done' : 'skipped';
        s.detail = s.detail || 'Stopped by End Day';
      }
    }
    await this.persist();
    this.currentAgent = 'analytics';
    await this.setAgentStatus('analytics', 'running');
    let report: DailyReportRecord | null = null;
    try {
      report = await this.generateReport(partial);
    } finally {
      await this.setAgentStatus('analytics', 'idle');
    }
    this.setStage('report', { status: 'done', detail: 'Instagram & TikTok daily report saved in PostgreSQL' });
    this.freezeClock();
    this.status = 'completed';
    this.currentStage = null;
    this.currentAgent = null;
    this.currentTask = null;
    this.endedAt = nowIso();
    const breakdown = (report?.report?.completionBreakdown ?? null) as {
      completionState?: string;
      statusMessage?: string;
    } | null;
    await this.persist({
      completedAt: this.endedAt,
      endedAt: this.endedAt,
      statusMessageOverride: breakdown?.statusMessage ?? null,
    });
  }

  private async generateReport(partial: boolean): Promise<DailyReportRecord> {
    const startedAt = this.startedAt ?? nowIso();
    const usage = await this.pool.query<{ requests: string; tokens: string; errors: string }>(
      `SELECT count(*)::text requests, COALESCE(SUM(total_tokens),0)::text tokens, COALESCE(SUM(CASE WHEN success THEN 0 ELSE 1 END),0)::text errors
       FROM ai_usage WHERE created_at >= $1`,
      [startedAt]
    );
    const failedTasksRes = await this.pool.query<{ cnt: string }>(
      `SELECT count(*)::text cnt FROM task_queue WHERE session_id = $1 AND status IN ('failed','cancelled','skipped')`,
      [this.sessionId]
    );
    const confirmedRes = await this.pool.query<{ cnt: string }>(
      `SELECT count(*)::text cnt FROM engagement_queue_items
       WHERE confirmed_at >= $1 AND status = 'confirmed' AND action_type IN ('like','comment','outreach')`,
      [startedAt]
    );
    const queueBreakdownRes = await this.pool.query<{
      posts_identified: string;
      drafts_prepared: string;
      profile_reviews: string;
      awaiting_verification: string;
      failed_items: string;
    }>(
      `SELECT
         (SELECT count(*)::text FROM social_posts WHERE verified_at >= $1) AS posts_identified,
         count(*) FILTER (WHERE action_type IN ('like','comment','outreach') AND status = 'prepared')::text AS drafts_prepared,
         count(*) FILTER (WHERE action_type = 'profile_review' AND status = 'prepared' AND workflow_state <> 'awaiting_verification')::text AS profile_reviews,
         count(*) FILTER (WHERE workflow_state = 'awaiting_verification' AND status = 'prepared')::text AS awaiting_verification,
         count(*) FILTER (WHERE status = 'failed' OR workflow_state = 'failed')::text AS failed_items
       FROM engagement_queue_items
       WHERE session_id = $2 OR created_at >= $1`,
      [startedAt, this.sessionId]
    );

    const qb = queueBreakdownRes.rows[0];
    const postsIdentified = Number(qb?.posts_identified ?? 0);
    const draftsPrepared = Number(qb?.drafts_prepared ?? 0);
    const profileReviewsRemaining = Number(qb?.profile_reviews ?? 0);
    const awaitingVerificationCount = Number(qb?.awaiting_verification ?? 0);
    const confirmedCount = Number(confirmedRes.rows[0]?.cnt ?? 0);
    const failedTaskCount = Number(failedTasksRes.rows[0]?.cnt ?? 0) + Number(qb?.failed_items ?? 0);
    const assistedActionsRemaining = draftsPrepared + profileReviewsRemaining;

    const completionState: 'completed' | 'assisted_actions_remaining' | 'awaiting_verification' | 'completed_with_limitations' =
      awaitingVerificationCount > 0
        ? 'awaiting_verification'
        : partial || failedTaskCount > 0
          ? 'completed_with_limitations'
          : assistedActionsRemaining > 0
            ? 'assisted_actions_remaining'
            : 'completed';

    const statusNotes: string[] = [];
    if (draftsPrepared > 0) statusNotes.push(`${draftsPrepared} assisted engagement draft(s) ready`);
    if (profileReviewsRemaining > 0) statusNotes.push(`${profileReviewsRemaining} profile review(s) remaining`);
    if (awaitingVerificationCount > 0) statusNotes.push(`${awaitingVerificationCount} task(s) awaiting browser verification`);
    if (failedTaskCount > 0) statusNotes.push(`${failedTaskCount} failed or skipped task(s)`);

    const completionStatusMessage =
      completionState === 'awaiting_verification'
        ? `Research completed with platform verification needed (${statusNotes.join(', ')}).`
        : completionState === 'completed_with_limitations'
          ? `Day completed with limitations (${statusNotes.length > 0 ? statusNotes.join(', ') : 'stopped early'}).`
          : completionState === 'assisted_actions_remaining'
            ? `Preparation completed: ${statusNotes.join(', ')}. Confirmed social interactions: ${confirmedCount}.`
            : `Day completed cleanly. Confirmed social interactions: ${confirmedCount}.`;

    const completionBreakdown = {
      completionState,
      statusMessage: completionStatusMessage,
      discoveryCompleted: this.counters.businessesDiscovered > 0,
      qualificationCompleted: this.counters.qualifiedLeads > 0,
      engagementPreparationCompleted: draftsPrepared > 0 || profileReviewsRemaining > 0 || postsIdentified > 0,
      relevantPostsIdentified: postsIdentified,
      engagementDraftsPrepared: draftsPrepared,
      profileReviewsRemaining,
      assistedActionsRemaining,
      awaitingVerificationCount,
      confirmedInteractionsCount: confirmedCount,
      failedTasks: failedTaskCount,
    };

    const dateKey = this.batchDateKey ?? formatLocalBatchMeta(new Date(), 'Asia/Colombo').batchDateKey;
    const durationSeconds = this.elapsedNow();
    const ig = this.instagram;
    const tt = this.tiktok;
    const summaryText =
      `${partial ? 'Partial day' : 'Daily'} summary (${completionState.replace(/_/g, ' ')}): ` +
      `Instagram: ${ig.profilesDiscovered} discovered, ${ig.businessesQualified}/${ig.dailyTarget} qualified, ${ig.websiteInvestigationsCompleted} websites audited. ` +
      `TikTok: ${tt.profilesDiscovered} discovered, ${tt.businessesQualified}/${tt.dailyTarget} qualified, ${tt.websiteInvestigationsCompleted} websites audited. ` +
      `Engagement prep: ${postsIdentified} recent post(s), ${draftsPrepared} draft(s), ${profileReviewsRemaining} profile review(s), ${awaitingVerificationCount} awaiting verification, ${confirmedCount} confirmed interaction(s).`;

    const report: DailyReportRecord = {
      id: crypto.randomUUID(),
      sessionId: this.sessionId,
      dateKey,
      businessesDiscovered: this.counters.businessesDiscovered,
      businessesVerified: this.counters.businessesVerified,
      qualifiedLeads: this.counters.qualifiedLeads,
      businessesWithoutWebsite: this.counters.businessesWithoutWebsite,
      businessesWithOpportunity: this.counters.businessesWithOpportunity,
      websitesAudited: this.counters.websitesAudited,
      relevantPostsIdentified: postsIdentified,
      engagementDraftsPrepared: draftsPrepared,
      confirmedEngagementActions: confirmedCount,
      failedOrSkippedTasks: failedTaskCount,
      aiRequests: Number(usage.rows[0]?.requests ?? 0),
      aiTokens: Number(usage.rows[0]?.tokens ?? 0),
      providerErrors: Number(usage.rows[0]?.errors ?? 0),
      sessionDurationSeconds: durationSeconds,
      remainingOpportunities: assistedActionsRemaining + awaitingVerificationCount,
      summaryText,
      instagramMetrics: ig,
      tiktokMetrics: tt,
      report: {
        partial,
        completionBreakdown,
        instagram: ig,
        tiktok: tt,
        counters: this.counters,
        stages: this.stages,
        campaign: this.campaign,
      },
      generatedAt: nowIso(),
    };

    await this.pool.query(
      `INSERT INTO daily_reports (
         id, session_id, date_key, campaign_id, businesses_discovered, businesses_verified, qualified_leads,
         businesses_without_website, businesses_with_opportunity, websites_audited, relevant_posts_identified,
         engagement_drafts_prepared, confirmed_engagement_actions, failed_or_skipped_tasks, ai_requests,
         ai_tokens, provider_errors, session_duration_seconds, remaining_opportunities, summary_text,
         instagram_metrics_json, tiktok_metrics_json, report_json, generated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
      [
        report.id,
        report.sessionId,
        report.dateKey,
        this.campaign?.id ?? null,
        report.businessesDiscovered,
        report.businessesVerified,
        report.qualifiedLeads,
        report.businessesWithoutWebsite,
        report.businessesWithOpportunity,
        report.websitesAudited,
        report.relevantPostsIdentified,
        report.engagementDraftsPrepared,
        report.confirmedEngagementActions,
        report.failedOrSkippedTasks,
        report.aiRequests,
        report.aiTokens,
        report.providerErrors,
        report.sessionDurationSeconds,
        report.remainingOpportunities,
        report.summaryText,
        JSON.stringify(ig),
        JSON.stringify(tt),
        JSON.stringify(report.report),
        report.generatedAt,
      ]
    );
    return report;
  }

  async listReports(limit = 30): Promise<DailyReportRecord[]> {
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM daily_reports ORDER BY generated_at DESC LIMIT $1`,
      [limit]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      sessionId: (r.session_id as string) ?? null,
      dateKey: String(r.date_key),
      businessesDiscovered: Number(r.businesses_discovered),
      businessesVerified: Number(r.businesses_verified),
      qualifiedLeads: Number(r.qualified_leads),
      businessesWithoutWebsite: Number(r.businesses_without_website),
      businessesWithOpportunity: Number(r.businesses_with_opportunity),
      websitesAudited: Number(r.websites_audited),
      relevantPostsIdentified: Number(r.relevant_posts_identified),
      engagementDraftsPrepared: Number(r.engagement_drafts_prepared),
      confirmedEngagementActions: Number(r.confirmed_engagement_actions),
      failedOrSkippedTasks: Number(r.failed_or_skipped_tasks),
      aiRequests: Number(r.ai_requests),
      aiTokens: Number(r.ai_tokens),
      providerErrors: Number(r.provider_errors),
      sessionDurationSeconds: Number(r.session_duration_seconds),
      remainingOpportunities: Number(r.remaining_opportunities),
      summaryText: (r.summary_text as string) ?? null,
      instagramMetrics: r.instagram_metrics_json && String(r.instagram_metrics_json) !== '{}'
        ? (JSON.parse(String(r.instagram_metrics_json)) as PlatformProgressDTO)
        : null,
      tiktokMetrics: r.tiktok_metrics_json && String(r.tiktok_metrics_json) !== '{}'
        ? (JSON.parse(String(r.tiktok_metrics_json)) as PlatformProgressDTO)
        : null,
      report: JSON.parse(String(r.report_json || '{}')) as Record<string, unknown>,
      generatedAt: String(r.generated_at),
    }));
  }

  async getSnapshot(): Promise<WorkSessionSnapshot> {
    const config = await this.getConfig().catch(() => this.config);
    const live = ['starting', 'running', 'resuming', 'ending'].includes(this.status);
    const done = this.stages.filter((s) => ['done', 'skipped'].includes(s.status)).length;
    const running = this.stages.find((s) => s.status === 'running');
    let progress = 0;
    if (this.sessionId) {
      const frac = running && running.total > 0 ? running.processed / running.total : 0;
      progress = Math.min(100, Math.round(((done + frac) / this.stages.length) * 100));
      if (this.status === 'completed') progress = 100;
    }

    const remainingWork =
      this.status === 'idle'
        ? `Daily targets: ${config.instagramDailyTarget} Instagram + ${config.tiktokDailyTarget} TikTok qualified businesses`
        : this.status === 'completed'
          ? 'Daily workload completed'
          : this.stages
              .filter((s) => s.status === 'pending' || s.status === 'running')
              .map((s) => s.label.toLowerCase())
              .join(', ') || 'Wrapping up';

    let lastCompleted: WorkSessionSnapshot['lastCompleted'] = null;
    let canStart = true;
    try {
      const r = await this.pool.query<{ id: string; completed_at: string }>(
        `SELECT id, completed_at FROM daily_work_sessions WHERE status='completed' AND completed_at IS NOT NULL ORDER BY completed_at DESC LIMIT 1`
      );
      if (r.rows[0]) {
        const rep = await this.pool.query<{ id: string }>(
          `SELECT id FROM daily_reports WHERE session_id=$1 ORDER BY generated_at DESC LIMIT 1`,
          [r.rows[0].id]
        );
        lastCompleted = { sessionId: r.rows[0].id, completedAt: r.rows[0].completed_at, reportId: rep.rows[0]?.id ?? null };
      }
    } catch {
      canStart = false;
    }

    const breakRow =
      this.status === 'on_break' && this.sessionId
        ? await this.pool
            .query<{ break_ends_at: string | null }>(`SELECT break_ends_at FROM daily_work_sessions WHERE id=$1`, [this.sessionId])
            .then((r) => r.rows[0]?.break_ends_at ?? null)
            .catch(() => null)
        : null;

    const message =
      this.status === 'running' && this.currentStage
        ? STAGE_RUNNING_MESSAGE[this.currentStage]
        : ['blocked', 'error'].includes(this.status)
          ? (this.errorMessage ?? this.status)
          : (STATUS_MESSAGES[this.status] ?? this.status);

    return {
      sessionId: this.sessionId,
      batchDateKey: this.batchDateKey,
      batchDateLabel: this.batchDateLabel,
      sessionNumber: this.sessionNumber,
      sessionLabel: this.sessionLabel,
      status: this.status,
      statusMessage: message,
      campaign: this.campaign,
      currentStage: this.currentStage,
      currentAgent: live ? this.currentAgent : null,
      currentTask: live ? this.currentTask : null,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      breakEndsAt: breakRow,
      elapsedSeconds: this.sessionId ? this.elapsedNow() : 0,
      stages: this.stages,
      activeWorkers: this.activeWorkers,
      instagram: this.instagram,
      tiktok: this.tiktok,
      counters: this.counters,
      planned: this.planned,
      overallProgress: progress,
      remainingWork,
      preflight: this.preflight,
      errorMessage: this.errorMessage,
      activeAgents: live && this.currentAgent ? 1 : 0,
      activeTasks: this.activeTaskCount,
      canStart,
      canResumePrevious: this.status === 'interrupted',
      lastCompleted,
      workflowConfig: config,
    };
  }
}
