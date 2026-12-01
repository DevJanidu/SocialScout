import crypto from 'node:crypto';
import type { AgentMemoryService } from '../memory/agent-memory';
import type { AgentOrchestrator } from './orchestrator';
import type { PersistentTaskQueue } from '../queue/task-queue';
import type { IntelligenceRouter } from '../ai/router';
import type { ResourceMonitor, ResourceSnapshot } from '../reliability/resource-monitor';
import type { AppLogger } from '../logging/logger';
import type { AIConnectionDTO, ZernioAccountDTO } from '../../shared/types';

export type DailySessionState =
  | 'idle'
  | 'running'
  | 'paused'
  | 'on_break'
  | 'ended'
  | 'emergency_stopped';

export type ProviderAvailabilityState =
  | 'ready'
  | 'temporarily_unavailable'
  | 'rate_limited'
  | 'authentication_expired'
  | 'permission_missing'
  | 'disconnected'
  | 'no_eligible_free_models'
  | 'permanent_failure';

export interface ProviderAvailabilityReport {
  providerId: string;
  providerName: string;
  kind: 'ai' | 'social' | 'database' | 'network';
  state: ProviderAvailabilityState;
  retryAfterIso: string | null;
  reason: string;
}

export interface DailyTargetsConfig {
  sessionDurationMinutes: number;
  instagramQualifiedTarget: number;
  tiktokQualifiedTarget: number;
  maxPostsPerBusiness: number;
  maxCommentDrafts: number;
  allowScheduledPublishingOutsideSession: boolean;
  backgroundModeEnabled: boolean;
}

export const DEFAULT_DAILY_TARGETS: DailyTargetsConfig = {
  sessionDurationMinutes: 480, // 8 hours
  instagramQualifiedTarget: 30,
  tiktokQualifiedTarget: 30,
  maxPostsPerBusiness: 2,
  maxCommentDrafts: 120,
  allowScheduledPublishingOutsideSession: true,
  backgroundModeEnabled: true,
};

export interface DailyProgressCounters {
  businessesDiscovered: number;
  uniqueQualifiedBusinessIds: string[];
  instagramLeadCount: number;
  tiktokLeadCount: number;
  rejectedCandidates: number;
  websiteChecksCompleted: number;
  postsSelected: number;
  engagementDraftsPrepared: number;
  userApprovals: number;
  confirmedInteractions: number;
  publishedContent: number;
  incomingResponses: number;
  interestedProspects: number;
  meetingsBooked: number;
  acquiredClients: number;
  aiRequests: number;
  aiTokens: number;
  providerFailures: number;
}

export interface DailyReportDTO {
  reportId: string;
  sessionId: string;
  dateKey: string;
  generatedAt: string;
  sessionDurationMinutes: number;
  businessesDiscovered: number;
  uniqueQualifiedBusinesses: number;
  instagramLeadCount: number;
  tiktokLeadCount: number;
  rejectedCandidates: number;
  websiteChecksCompleted: number;
  postsSelected: number;
  engagementDraftsPrepared: number;
  userApprovals: number;
  confirmedInteractions: number;
  publishedContent: number;
  incomingResponses: number;
  interestedProspects: number;
  meetingsBooked: number;
  acquiredClients: number;
  aiRequests: number;
  aiTokens: number;
  providerFailures: number;
  pendingWork: number;
  targetShortfalls: Array<{
    target: string;
    achieved: number;
    goal: number;
    reason: string;
  }>;
  naturalLanguageSummary: string | null;
}

export interface ResourceBudgetProfile {
  maxWorkerConcurrency: number;
  maxBrowserPages: number;
  maxAiConcurrency: number;
  allowHeadlessBrowser: boolean;
  reason: string;
}

export interface DailySessionSnapshot {
  sessionId: string | null;
  state: DailySessionState;
  startedAt: string | null;
  scheduledEndAt: string | null;
  endedAt: string | null;
  breakEndsAt: string | null;
  currentTaskLabel: string | null;
  targets: DailyTargetsConfig;
  counters: DailyProgressCounters;
  externalSideEffectsBlocked: boolean;
  emergencyStopNote: string | null;
  localPowerNote: string;
  lastUpdatedAt: string;
}

export interface StartWorkPreflightInput {
  databaseHealthy: boolean;
  activeCampaignCount: number;
  aiConnections: AIConnectionDTO[];
  socialAccounts?: ZernioAccountDTO[];
}

export interface StartWorkResult {
  started: boolean;
  snapshot: DailySessionSnapshot;
  providerReports: ProviderAvailabilityReport[];
  warnings: string[];
  blockingReason?: string;
}

const MEMORY_AGENT = 'agent_system_supervisor';
const STATE_KEY = 'daily_ops_current_session_v1';

function emptyCounters(): DailyProgressCounters {
  return {
    businessesDiscovered: 0,
    uniqueQualifiedBusinessIds: [],
    instagramLeadCount: 0,
    tiktokLeadCount: 0,
    rejectedCandidates: 0,
    websiteChecksCompleted: 0,
    postsSelected: 0,
    engagementDraftsPrepared: 0,
    userApprovals: 0,
    confirmedInteractions: 0,
    publishedContent: 0,
    incomingResponses: 0,
    interestedProspects: 0,
    meetingsBooked: 0,
    acquiredClients: 0,
    aiRequests: 0,
    aiTokens: 0,
    providerFailures: 0,
  };
}

/**
 * Classifies AI and social provider availability into the 8 canonical Phase 06 states.
 */
export function classifyAIProviderAvailability(conn: AIConnectionDTO): ProviderAvailabilityReport {
  if (!conn.enabled) {
    return {
      providerId: conn.id,
      providerName: conn.name,
      kind: 'ai',
      state: 'disconnected',
      retryAfterIso: null,
      reason: 'Provider connection is disabled.',
    };
  }
  if (conn.status === 'rate_limited') {
    return {
      providerId: conn.id,
      providerName: conn.name,
      kind: 'ai',
      state: 'rate_limited',
      retryAfterIso: conn.health?.retryAfterAt ?? null,
      reason: conn.lastError ?? 'Rate limited; honoring Retry-After cooldown.',
    };
  }
  if (conn.status === 'quota_exhausted' || conn.usageState === 'exhausted') {
    return {
      providerId: conn.id,
      providerName: conn.name,
      kind: 'ai',
      state: 'no_eligible_free_models',
      retryAfterIso: conn.usageSnapshot?.nextResetAt ?? null,
      reason: 'Daily free allowance reached; awaiting quota reset.',
    };
  }
  if (conn.authState === 'auth_expired' || conn.authState === 'not_signed_in') {
    return {
      providerId: conn.id,
      providerName: conn.name,
      kind: 'ai',
      state: 'authentication_expired',
      retryAfterIso: null,
      reason: 'Authentication required or expired.',
    };
  }
  if (conn.status === 'offline') {
    return {
      providerId: conn.id,
      providerName: conn.name,
      kind: 'ai',
      state: 'temporarily_unavailable',
      retryAfterIso: conn.health?.retryAfterAt ?? null,
      reason: conn.lastError ?? 'Local or remote AI endpoint temporarily unreachable.',
    };
  }
  if (conn.status === 'needs_attention') {
    return {
      providerId: conn.id,
      providerName: conn.name,
      kind: 'ai',
      state: 'permanent_failure',
      retryAfterIso: null,
      reason: conn.lastError ?? 'Provider requires configuration review.',
    };
  }
  return {
    providerId: conn.id,
    providerName: conn.name,
    kind: 'ai',
    state: 'ready',
    retryAfterIso: null,
    reason: 'Provider ready for routing.',
  };
}

export function classifySocialProviderAvailability(
  account: ZernioAccountDTO
): ProviderAvailabilityReport {
  if (!account.isActive || account.health === 'disconnected') {
    return {
      providerId: account.id,
      providerName: `${account.platform} (@${account.username ?? 'unknown'})`,
      kind: 'social',
      state: 'disconnected',
      retryAfterIso: null,
      reason: 'Social account is disconnected.',
    };
  }
  if (account.health === 'reconnection_required') {
    return {
      providerId: account.id,
      providerName: `${account.platform} (@${account.username ?? 'unknown'})`,
      kind: 'social',
      state: 'authentication_expired',
      retryAfterIso: null,
      reason: 'Social account authorization expired; reconnect in Zernio.',
    };
  }
  if (account.health === 'missing_permissions') {
    return {
      providerId: account.id,
      providerName: `${account.platform} (@${account.username ?? 'unknown'})`,
      kind: 'social',
      state: 'permission_missing',
      retryAfterIso: null,
      reason: `Missing permissions: ${(account.healthDetails?.missingPermissions ?? []).join(', ') || 'required scopes'}.`,
    };
  }
  if (account.health === 'unable_to_verify') {
    return {
      providerId: account.id,
      providerName: `${account.platform} (@${account.username ?? 'unknown'})`,
      kind: 'social',
      state: 'temporarily_unavailable',
      retryAfterIso: null,
      reason: 'Unable to verify social account health right now.',
    };
  }
  return {
    providerId: account.id,
    providerName: `${account.platform} (@${account.username ?? 'unknown'})`,
    kind: 'social',
    state: 'ready',
    retryAfterIso: null,
    reason: 'Social account verified and ready.',
  };
}

/**
 * Computes conservative hardware-aware concurrency limits tuned for
 * Intel Core i5 (8th gen), 16 GB RAM, no dedicated GPU.
 */
export function computeResourceBudget(snapshot: ResourceSnapshot): ResourceBudgetProfile {
  if (snapshot.memoryPressure === 'critical') {
    return {
      maxWorkerConcurrency: 1,
      maxBrowserPages: 0,
      maxAiConcurrency: 1,
      allowHeadlessBrowser: false,
      reason: `Critical memory pressure (${snapshot.rssMb} MB RSS): headless browser disabled, concurrency capped to 1.`,
    };
  }
  if (snapshot.memoryPressure === 'elevated' || snapshot.eventLoopLagMs > 120) {
    return {
      maxWorkerConcurrency: 1,
      maxBrowserPages: 1,
      maxAiConcurrency: 1,
      allowHeadlessBrowser: true,
      reason: `Elevated load (${snapshot.rssMb} MB RSS, ${snapshot.eventLoopLagMs}ms lag): throttled to 1 worker.`,
    };
  }
  return {
    maxWorkerConcurrency: 2,
    maxBrowserPages: 1,
    maxAiConcurrency: 2,
    allowHeadlessBrowser: true,
    reason: `Healthy desktop budget (${snapshot.rssMb} MB RSS): 2 workers, max 1 browser page, HTTP preferred.`,
  };
}

/**
 * Central deterministic daily operations orchestrator.
 * Manages work sessions, breaks, configurable daily targets, provider health,
 * resource budgets, emergency stop, restart persistence, and daily reports.
 */
export class DailyOperationsEngine {
  private snapshot: DailySessionSnapshot;

  constructor(
    private readonly memory: AgentMemoryService,
    private readonly orchestrator: AgentOrchestrator,
    private readonly queue: PersistentTaskQueue,
    private readonly router: IntelligenceRouter,
    private readonly resourceMonitor: ResourceMonitor,
    private readonly logger: AppLogger,
    initialTargets: Partial<DailyTargetsConfig> = {}
  ) {
    this.snapshot = {
      sessionId: null,
      state: 'idle',
      startedAt: null,
      scheduledEndAt: null,
      endedAt: null,
      breakEndsAt: null,
      currentTaskLabel: null,
      targets: { ...DEFAULT_DAILY_TARGETS, ...initialTargets },
      counters: emptyCounters(),
      externalSideEffectsBlocked: false,
      emergencyStopNote: null,
      localPowerNote:
        'Local background operation continues while minimized, provided this computer remains powered on and awake.',
      lastUpdatedAt: new Date().toISOString(),
    };
  }

  async restoreFromPersistence(): Promise<DailySessionSnapshot> {
    const saved = await this.memory.get<DailySessionSnapshot>(MEMORY_AGENT, STATE_KEY);
    if (saved) {
      this.snapshot = {
        ...this.snapshot,
        ...saved,
        targets: { ...DEFAULT_DAILY_TARGETS, ...(saved.targets ?? {}) },
        counters: { ...emptyCounters(), ...(saved.counters ?? {}) },
      };
    }
    return this.getSnapshot();
  }

  private async persist(): Promise<void> {
    this.snapshot.lastUpdatedAt = new Date().toISOString();
    await this.memory.set(MEMORY_AGENT, STATE_KEY, this.snapshot);
  }

  getSnapshot(): DailySessionSnapshot {
    return {
      ...this.snapshot,
      targets: { ...this.snapshot.targets },
      counters: {
        ...this.snapshot.counters,
        uniqueQualifiedBusinessIds: [...this.snapshot.counters.uniqueQualifiedBusinessIds],
      },
    };
  }

  async updateTargets(partial: Partial<DailyTargetsConfig>): Promise<DailyTargetsConfig> {
    this.snapshot.targets = { ...this.snapshot.targets, ...partial };
    await this.persist();
    return { ...this.snapshot.targets };
  }

  isScheduledPublishingAllowedNow(): boolean {
    if (this.snapshot.state === 'emergency_stopped' || this.snapshot.externalSideEffectsBlocked) {
      return false;
    }
    if (this.snapshot.state === 'running') return true;
    return this.snapshot.targets.allowScheduledPublishingOutsideSession;
  }

  async startWork(preflight: StartWorkPreflightInput): Promise<StartWorkResult> {
    const warnings: string[] = [];
    const providerReports: ProviderAvailabilityReport[] = [
      {
        providerId: 'database',
        providerName: 'Local Database',
        kind: 'database',
        state: preflight.databaseHealthy ? 'ready' : 'temporarily_unavailable',
        retryAfterIso: null,
        reason: preflight.databaseHealthy ? 'Database healthy.' : 'Database unreachable.',
      },
    ];

    if (!preflight.databaseHealthy) {
      return {
        started: false,
        snapshot: this.getSnapshot(),
        providerReports,
        warnings,
        blockingReason: 'Cannot start work session: database health check failed.',
      };
    }

    if (preflight.activeCampaignCount <= 0) {
      return {
        started: false,
        snapshot: this.getSnapshot(),
        providerReports,
        warnings,
        blockingReason: 'Cannot start work session: no active campaign configured.',
      };
    }

    for (const conn of preflight.aiConnections) {
      providerReports.push(classifyAIProviderAvailability(conn));
    }
    for (const acc of preflight.socialAccounts ?? []) {
      providerReports.push(classifySocialProviderAvailability(acc));
    }

    const freeAiReady = providerReports.some(
      (r) => r.kind === 'ai' && r.state === 'ready'
    );
    if (!freeAiReady) {
      warnings.push(
        'No free AI provider is currently ready; deterministic discovery and local checks will proceed while AI-dependent tasks postpone safely.'
      );
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const endIso = new Date(
      nowMs + this.snapshot.targets.sessionDurationMinutes * 60 * 1000
    ).toISOString();

    this.snapshot = {
      ...this.snapshot,
      sessionId: crypto.randomUUID(),
      state: 'running',
      startedAt: nowIso,
      scheduledEndAt: endIso,
      endedAt: null,
      breakEndsAt: null,
      currentTaskLabel: 'Waiting for next eligible task',
      counters: emptyCounters(),
      externalSideEffectsBlocked: false,
      emergencyStopNote: null,
      lastUpdatedAt: nowIso,
    };

    await this.orchestrator.start();
    await this.persist();
    this.logger.info('daily-ops', 'Work session started', {
      sessionId: this.snapshot.sessionId,
      durationMinutes: this.snapshot.targets.sessionDurationMinutes,
    });

    return {
      started: true,
      snapshot: this.getSnapshot(),
      providerReports,
      warnings,
    };
  }

  async pauseWork(): Promise<DailySessionSnapshot> {
    await this.orchestrator.pause();
    this.snapshot.state = 'paused';
    this.snapshot.currentTaskLabel = 'Paused by user';
    await this.persist();
    return this.getSnapshot();
  }

  async takeBreak(durationMinutes: number): Promise<DailySessionSnapshot> {
    const mins = Math.max(1, Math.min(240, Math.round(durationMinutes)));
    await this.orchestrator.pause();
    this.snapshot.state = 'on_break';
    this.snapshot.breakEndsAt = new Date(Date.now() + mins * 60 * 1000).toISOString();
    this.snapshot.currentTaskLabel = `On scheduled break (${mins}m)`;
    await this.persist();
    return this.getSnapshot();
  }

  async resumeWork(): Promise<DailySessionSnapshot> {
    if (this.snapshot.state === 'emergency_stopped') {
      this.snapshot.externalSideEffectsBlocked = false;
      this.snapshot.emergencyStopNote = null;
    }
    this.snapshot.state = 'running';
    this.snapshot.breakEndsAt = null;
    this.snapshot.currentTaskLabel = 'Resuming eligible background tasks';
    await this.orchestrator.start();
    await this.persist();
    return this.getSnapshot();
  }

  async tick(nowMs = Date.now()): Promise<{ autoResumedFromBreak: boolean; budget: ResourceBudgetProfile }> {
    const resSnap = await this.resourceMonitor.sample();
    const budget = computeResourceBudget(resSnap);

    let autoResumedFromBreak = false;
    if (
      this.snapshot.state === 'on_break' &&
      this.snapshot.breakEndsAt &&
      nowMs >= Date.parse(this.snapshot.breakEndsAt)
    ) {
      await this.resumeWork();
      autoResumedFromBreak = true;
    }

    return { autoResumedFromBreak, budget };
  }

  async recordProgress(delta: Partial<Omit<DailyProgressCounters, 'uniqueQualifiedBusinessIds'>> & {
    qualifiedBusinessId?: string;
    currentTaskLabel?: string | null;
  }): Promise<void> {
    const c = this.snapshot.counters;
    if (delta.businessesDiscovered) c.businessesDiscovered += delta.businessesDiscovered;
    if (delta.qualifiedBusinessId && !c.uniqueQualifiedBusinessIds.includes(delta.qualifiedBusinessId)) {
      c.uniqueQualifiedBusinessIds.push(delta.qualifiedBusinessId);
    }
    if (delta.instagramLeadCount) c.instagramLeadCount += delta.instagramLeadCount;
    if (delta.tiktokLeadCount) c.tiktokLeadCount += delta.tiktokLeadCount;
    if (delta.rejectedCandidates) c.rejectedCandidates += delta.rejectedCandidates;
    if (delta.websiteChecksCompleted) c.websiteChecksCompleted += delta.websiteChecksCompleted;
    if (delta.postsSelected) c.postsSelected += delta.postsSelected;
    if (delta.engagementDraftsPrepared) c.engagementDraftsPrepared += delta.engagementDraftsPrepared;
    if (delta.userApprovals) c.userApprovals += delta.userApprovals;
    if (delta.confirmedInteractions) c.confirmedInteractions += delta.confirmedInteractions;
    if (delta.publishedContent) c.publishedContent += delta.publishedContent;
    if (delta.incomingResponses) c.incomingResponses += delta.incomingResponses;
    if (delta.interestedProspects) c.interestedProspects += delta.interestedProspects;
    if (delta.meetingsBooked) c.meetingsBooked += delta.meetingsBooked;
    if (delta.acquiredClients) c.acquiredClients += delta.acquiredClients;
    if (delta.aiRequests) c.aiRequests += delta.aiRequests;
    if (delta.aiTokens) c.aiTokens += delta.aiTokens;
    if (delta.providerFailures) c.providerFailures += delta.providerFailures;
    if (delta.currentTaskLabel !== undefined) {
      this.snapshot.currentTaskLabel = delta.currentTaskLabel;
    }
    await this.persist();
  }

  async endDay(options: { includeAiSummary?: boolean } = {}): Promise<{
    snapshot: DailySessionSnapshot;
    report: DailyReportDTO;
  }> {
    await this.orchestrator.stop();
    const nowIso = new Date().toISOString();
    this.snapshot.state = 'ended';
    this.snapshot.endedAt = nowIso;
    this.snapshot.breakEndsAt = null;
    this.snapshot.currentTaskLabel = 'Work day ended; pending jobs preserved';
    await this.persist();

    const report = await this.generateDailyReport({
      includeAiSummary: options.includeAiSummary ?? false,
    });
    return { snapshot: this.getSnapshot(), report };
  }

  async emergencyStop(): Promise<DailySessionSnapshot> {
    await this.orchestrator.emergencyStop();
    const nowIso = new Date().toISOString();
    this.snapshot.state = 'emergency_stopped';
    this.snapshot.endedAt = nowIso;
    this.snapshot.breakEndsAt = null;
    this.snapshot.externalSideEffectsBlocked = true;
    this.snapshot.currentTaskLabel = 'Emergency stop active';
    this.snapshot.emergencyStopNote =
      'All running tasks cancelled and new external side effects blocked. Operations already submitted to external APIs before cancellation cannot always be reversed.';
    await this.persist();
    return this.getSnapshot();
  }

  async generateDailyReport(options: { includeAiSummary?: boolean } = {}): Promise<DailyReportDTO> {
    const nowMs = Date.now();
    const startMs = this.snapshot.startedAt ? Date.parse(this.snapshot.startedAt) : nowMs;
    const endMs = this.snapshot.endedAt ? Date.parse(this.snapshot.endedAt) : nowMs;
    const sessionDurationMinutes = Math.max(0, Math.round((endMs - startMs) / 60000));

    const allTasks = await this.queue.list({ limit: 500 });
    const pendingWork = allTasks.filter(
      (t) => t.status === 'pending' || t.status === 'scheduled' || t.status === 'paused'
    ).length;
    const c = this.snapshot.counters;
    const t = this.snapshot.targets;

    const targetShortfalls: DailyReportDTO['targetShortfalls'] = [];
    if (c.instagramLeadCount < t.instagramQualifiedTarget) {
      targetShortfalls.push({
        target: 'Instagram qualified profiles',
        achieved: c.instagramLeadCount,
        goal: t.instagramQualifiedTarget,
        reason:
          c.providerFailures > 0
            ? 'Shortfall influenced by temporary provider unavailability; weak or duplicate leads were not fabricated.'
            : 'Verified data availability did not yield enough qualifying businesses; weak or duplicate leads were not fabricated.',
      });
    }
    if (c.tiktokLeadCount < t.tiktokQualifiedTarget) {
      targetShortfalls.push({
        target: 'TikTok qualified profiles',
        achieved: c.tiktokLeadCount,
        goal: t.tiktokQualifiedTarget,
        reason:
          'TikTok does not provide a commercial discovery API; only verified matched profiles were counted without fabricating leads.',
      });
    }

    let naturalLanguageSummary: string | null = null;
    if (options.includeAiSummary) {
      const routed = await this.router.route({
        category: 'daily_reporting',
        intelligenceMode: 'free_only',
        maxInputChars: 900,
        maxOutputTokens: 140,
        systemPrompt:
          'Write a concise 2-sentence factual daily summary from the provided deterministic metrics. Never invent numbers.',
        prompt: JSON.stringify({
          discovered: c.businessesDiscovered,
          uniqueQualified: c.uniqueQualifiedBusinessIds.length,
          igLeads: c.instagramLeadCount,
          ttLeads: c.tiktokLeadCount,
          drafts: c.engagementDraftsPrepared,
          pendingWork,
        }),
      });
      if (routed.success && routed.outputText?.trim()) {
        naturalLanguageSummary = routed.outputText.trim();
      }
    }

    const report: DailyReportDTO = {
      reportId: crypto.randomUUID(),
      sessionId: this.snapshot.sessionId ?? 'no-session',
      dateKey: new Date(nowMs).toISOString().slice(0, 10),
      generatedAt: new Date(nowMs).toISOString(),
      sessionDurationMinutes,
      businessesDiscovered: c.businessesDiscovered,
      uniqueQualifiedBusinesses: c.uniqueQualifiedBusinessIds.length,
      instagramLeadCount: c.instagramLeadCount,
      tiktokLeadCount: c.tiktokLeadCount,
      rejectedCandidates: c.rejectedCandidates,
      websiteChecksCompleted: c.websiteChecksCompleted,
      postsSelected: c.postsSelected,
      engagementDraftsPrepared: c.engagementDraftsPrepared,
      userApprovals: c.userApprovals,
      confirmedInteractions: c.confirmedInteractions,
      publishedContent: c.publishedContent,
      incomingResponses: c.incomingResponses,
      interestedProspects: c.interestedProspects,
      meetingsBooked: c.meetingsBooked,
      acquiredClients: c.acquiredClients,
      aiRequests: c.aiRequests,
      aiTokens: c.aiTokens,
      providerFailures: c.providerFailures,
      pendingWork,
      targetShortfalls,
      naturalLanguageSummary,
    };

    await this.memory.set(MEMORY_AGENT, `daily_report_${report.dateKey}`, report);
    return report;
  }

  exportDailyReport(report: DailyReportDTO, format: 'json' | 'markdown' | 'csv'): string {
    if (format === 'json') {
      return JSON.stringify(report, null, 2);
    }
    if (format === 'csv') {
      const headers = [
        'dateKey',
        'sessionDurationMinutes',
        'businessesDiscovered',
        'uniqueQualifiedBusinesses',
        'instagramLeadCount',
        'tiktokLeadCount',
        'rejectedCandidates',
        'websiteChecksCompleted',
        'postsSelected',
        'engagementDraftsPrepared',
        'userApprovals',
        'confirmedInteractions',
        'publishedContent',
        'incomingResponses',
        'interestedProspects',
        'meetingsBooked',
        'acquiredClients',
        'aiRequests',
        'aiTokens',
        'providerFailures',
        'pendingWork',
      ];
      const row = headers.map((h) => String((report as unknown as Record<string, unknown>)[h] ?? 0));
      return `${headers.join(',')}\n${row.join(',')}\n`;
    }
    const shortfallLines =
      report.targetShortfalls.length > 0
        ? report.targetShortfalls
            .map((s) => `- ${s.target}: ${s.achieved}/${s.goal} (${s.reason})`)
            .join('\n')
        : '- All configured targets met.';
    return [
      `# SocialScout Daily Report (${report.dateKey})`,
      '',
      `- Session duration: ${report.sessionDurationMinutes} min`,
      `- Businesses discovered: ${report.businessesDiscovered}`,
      `- Unique qualified businesses: ${report.uniqueQualifiedBusinesses} (Instagram: ${report.instagramLeadCount}, TikTok: ${report.tiktokLeadCount})`,
      `- Rejected candidates: ${report.rejectedCandidates}`,
      `- Website checks completed: ${report.websiteChecksCompleted}`,
      `- Posts selected: ${report.postsSelected}`,
      `- Engagement drafts prepared: ${report.engagementDraftsPrepared}`,
      `- User approvals: ${report.userApprovals} | Confirmed interactions: ${report.confirmedInteractions}`,
      `- Published content: ${report.publishedContent} | Incoming responses: ${report.incomingResponses}`,
      `- Interested prospects: ${report.interestedProspects} | Meetings booked: ${report.meetingsBooked} | Acquired clients: ${report.acquiredClients}`,
      `- AI usage: ${report.aiRequests} requests / ${report.aiTokens} tokens | Provider failures: ${report.providerFailures}`,
      `- Pending work preserved: ${report.pendingWork}`,
      '',
      '## Target Shortfalls',
      shortfallLines,
      report.naturalLanguageSummary ? `\n## Summary\n${report.naturalLanguageSummary}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }
}
