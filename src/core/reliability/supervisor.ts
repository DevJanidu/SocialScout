import type { DatabaseContext } from '../database/client';
import type { AIProviderRegistry } from '../ai/registry';
import type { AgentOrchestrator } from '../orchestrator/orchestrator';
import type { PersistentTaskQueue } from '../queue/task-queue';
import type { PersistentScheduler } from '../scheduler/scheduler';
import type { BrowserRuntimeManager } from '../browser/browser-manager';
import type { AgentMemoryService } from '../memory/agent-memory';
import type { AppLogger } from '../logging/logger';
import type { ResourceMonitor, ResourceSnapshot } from './resource-monitor';
import type { ReliabilityMetricsTracker, ReliabilityReportDTO } from './metrics';
import type { WatchdogController, WatchdogStatusDTO } from './watchdog';

export type DegradationMode =
  | 'healthy'
  | 'degraded_offline'
  | 'degraded_ai_unavailable'
  | 'degraded_memory_pressure'
  | 'emergency_stopped';

export interface SystemDiagnosticsDTO {
  degradationMode: DegradationMode;
  orchestratorMode: string;
  database: { ok: boolean; journalMode: string; tableCount: number; dbPath: string };
  resources: ResourceSnapshot;
  watchdog: WatchdogStatusDTO;
  browser: {
    available: boolean;
    headlessRunning: boolean;
    headedRunning: boolean;
    activeContexts: number;
    crashRecoveryCount: number;
  };
  aiProviders: {
    total: number;
    ready: number;
    degraded: number;
  };
  reliability: ReliabilityReportDTO;
  lastIntegrityCheckAt: string | null;
  lastBackupAt: string | null;
  checkedAt: string;
}

/**
 * Centralized Master Supervisor overseeing database integrity, resource pressure,
 * network state, browser health, AI provider availability, watchdog heartbeats,
 * graceful degradation, and automatic resumption of postponed work.
 */
export class MasterSupervisor {
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private degradationMode: DegradationMode = 'healthy';
  private wasOffline = false;
  private wasAiUnavailable = false;
  private lastIntegrityCheckAt: string | null = null;
  private lastIntegrityCheckMs = 0;
  private lastDbHealth: { ok: boolean; journalMode: string; tableCount: number; dbPath: string } | null = null;
  private lastMaintenanceMs = 0;
  private lastBackupAt: string | null = null;
  private watchdog: WatchdogController | null = null;

  constructor(
    private readonly deps: {
      dbCtx: DatabaseContext;
      backupDir: string;
      aiRegistry: AIProviderRegistry;
      orchestrator: AgentOrchestrator;
      taskQueue: PersistentTaskQueue;
      scheduler: PersistentScheduler;
      browserManager: BrowserRuntimeManager;
      agentMemory: AgentMemoryService;
      resources: ResourceMonitor;
      metrics: ReliabilityMetricsTracker;
      logger: AppLogger;
    },
    private readonly checkIntervalMs = 20_000
  ) {}

  attachWatchdog(watchdog: WatchdogController): void {
    this.watchdog = watchdog;
  }

  getDegradationMode(): DegradationMode {
    return this.degradationMode;
  }

  start(): void {
    this.stopped = false;
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (!this.stopped) {
        void this.runHealthCycle().catch(() => {});
      }
    }, this.checkIntervalMs);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async runHealthCycle(options: { forceFullIntegrityCheck?: boolean } = {}): Promise<SystemDiagnosticsDTO> {
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();

    // 1. Sample network + memory + event loop
    const resSnap = await this.deps.resources.sample();
    if (this.stopped) {
      return {
        degradationMode: this.degradationMode,
        orchestratorMode: this.deps.orchestrator.getMode(),
        database: { ok: false, journalMode: 'closed', tableCount: 0, dbPath: this.deps.dbCtx.dbPath },
        resources: resSnap,
        watchdog: this.watchdog?.getStatus() ?? {
          running: false,
          pid: null,
          lastHeartbeatAt: null,
          missedHeartbeats: 0,
          stallEvents: 0,
        },
        browser: {
          available: false,
          headlessRunning: false,
          headedRunning: false,
          activeContexts: 0,
          crashRecoveryCount: 0,
        },
        aiProviders: { total: 0, ready: 0, degraded: 0 },
        reliability: {
          internalSuccessCount: 0,
          internalFailureCount: 0,
          recoveredFailureCount: 0,
          duplicatePreventedCount: 0,
          externalUnavailableCount: 0,
          unsupportedPlatformActionCount: 0,
          authRequiredCount: 0,
          eligibleCoreCompletionRatePct: null,
          recoveryRatePct: null,
        },
        lastIntegrityCheckAt: this.lastIntegrityCheckAt,
        lastBackupAt: this.lastBackupAt,
        checkedAt: nowIso,
      };
    }

    // 2. Database integrity & health check (full PRAGMA quick_check every 5 min or on explicit diagnostics)
    let dbHealth: { ok: boolean; journalMode: string; tableCount: number; dbPath: string };
    if (
      options.forceFullIntegrityCheck ||
      !this.lastDbHealth ||
      nowMs - this.lastIntegrityCheckMs >= 5 * 60 * 1000
    ) {
      dbHealth = await this.deps.dbCtx.checkHealth();
      this.lastDbHealth = dbHealth;
      this.lastIntegrityCheckAt = nowIso;
      this.lastIntegrityCheckMs = nowMs;
    } else {
      const alive = await this.deps.dbCtx.ping();
      dbHealth = { ...this.lastDbHealth, ok: alive && this.lastDbHealth.ok };
    }

    // Periodic retention maintenance (every 30 min) to keep activity logs & task history bounded
    if (nowMs - this.lastMaintenanceMs >= 30 * 60 * 1000) {
      this.lastMaintenanceMs = nowMs;
      await this.deps.logger.pruneOldLogs({ maxRows: 5000, maxAgeDays: 30 }).catch(() => {});
      await this.deps.taskQueue.pruneHistory({ maxAgeDays: 30 }).catch(() => {});
      await this.deps.agentMemory.pruneExpired().catch(() => {});
    }

    // 3. Evaluate AI provider readiness
    const aiConns = await this.deps.aiRegistry.listConnections();
    const enabledAi = aiConns.filter((c) => c.enabled && c.authMethod !== 'official_cli');
    const readyAi = enabledAi.filter((c) => c.status === 'ready');
    const aiUnavailable = enabledAi.length > 0 && readyAi.length === 0;

    // 4. Send heartbeat to independent watchdog process
    this.watchdog?.sendHeartbeat({
      degradationMode: this.degradationMode,
      rssMb: resSnap.rssMb,
      orchestratorMode: this.deps.orchestrator.getMode(),
    });

    // 5. Handle Memory Pressure -> Graceful Degradation (shed browsers & prune caches)
    if (resSnap.memoryPressure === 'critical') {
      this.degradationMode = 'degraded_memory_pressure';
      await this.deps.browserManager.releaseIdleBrowsers(true);
      await this.deps.agentMemory.pruneExpired();
      if (this.deps.orchestrator.getMode() === 'running') {
        await this.deps.orchestrator.pause();
      }
      this.deps.logger.warn(
        'supervisor',
        `Critical memory pressure (${resSnap.rssMb}MB RSS): shed browser instances and paused new jobs`,
        { rssMb: resSnap.rssMb }
      );
    } else if (resSnap.memoryPressure === 'elevated') {
      await this.deps.browserManager.releaseIdleBrowsers(false);
      await this.deps.agentMemory.pruneExpired();
    }

    // 6. Determine overall degradation mode & automatic resumption on recovery
    if (this.deps.orchestrator.getMode() === 'emergency_stopped') {
      this.degradationMode = 'emergency_stopped';
    } else if (resSnap.memoryPressure === 'critical') {
      this.degradationMode = 'degraded_memory_pressure';
    } else if (!resSnap.networkOnline) {
      this.degradationMode = 'degraded_offline';
      this.wasOffline = true;
    } else if (aiUnavailable) {
      this.degradationMode = 'degraded_ai_unavailable';
      this.wasAiUnavailable = true;
    } else {
      const recoveredFromMemory = this.degradationMode === 'degraded_memory_pressure';
      this.degradationMode = 'healthy';

      if (recoveredFromMemory && this.deps.orchestrator.getMode() === 'paused') {
        await this.deps.orchestrator.start();
        this.deps.logger.info('supervisor', 'Memory pressure normalized; resumed orchestrator');
      }

      if (this.wasOffline) {
        this.wasOffline = false;
        const resumed = await this.deps.taskQueue.resumePostponedTasks('offline');
        if (resumed > 0 && this.deps.orchestrator.getMode() === 'running') {
          void this.deps.orchestrator.tick();
        }
        this.deps.logger.info(
          'supervisor',
          `Network connectivity restored; resumed ${resumed} postponed task(s)`
        );
      }

      if (this.wasAiUnavailable) {
        this.wasAiUnavailable = false;
        const resumed = await this.deps.taskQueue.resumePostponedTasks('provider');
        if (resumed > 0 && this.deps.orchestrator.getMode() === 'running') {
          void this.deps.orchestrator.tick();
        }
        this.deps.logger.info(
          'supervisor',
          `AI provider availability restored; resumed ${resumed} postponed task(s)`
        );
      }
    }

    // 7. Reclaim any stale task leases proactively
    await this.deps.taskQueue.recoverInterruptedTasks({ recoverAllRunning: false });

    const [browserHealth, reliability] = await Promise.all([
      this.deps.browserManager.getHealth(),
      this.deps.metrics.getReport(),
    ]);

    return {
      degradationMode: this.degradationMode,
      orchestratorMode: this.deps.orchestrator.getMode(),
      database: dbHealth,
      resources: resSnap,
      watchdog: this.watchdog?.getStatus() ?? {
        running: false,
        pid: null,
        lastHeartbeatAt: null,
        missedHeartbeats: 0,
        stallEvents: 0,
      },
      browser: {
        available: browserHealth.available,
        headlessRunning: browserHealth.headlessRunning,
        headedRunning: browserHealth.headedRunning,
        activeContexts: browserHealth.activeContexts,
        crashRecoveryCount: browserHealth.crashRecoveryCount,
      },
      aiProviders: {
        total: aiConns.length,
        ready: readyAi.length,
        degraded: enabledAi.length - readyAi.length,
      },
      reliability,
      lastIntegrityCheckAt: this.lastIntegrityCheckAt,
      lastBackupAt: this.lastBackupAt,
      checkedAt: nowIso,
    };
  }

  async triggerEmergencyStop(): Promise<void> {
    this.degradationMode = 'emergency_stopped';
    await this.deps.orchestrator.emergencyStop();
    await this.deps.browserManager.releaseIdleBrowsers(true);
    this.deps.logger.warn(
      'supervisor',
      'Master Supervisor executed Emergency Stop across orchestrator and browser runtime'
    );
  }

  async runAutomatedBackup(): Promise<{ backupPath: string; createdAt: string }> {
    const res = await this.deps.dbCtx.createBackup(this.deps.backupDir, 10);
    this.lastBackupAt = res.createdAt;
    this.deps.logger.info('supervisor', `Automated SQLite backup saved: ${res.backupPath}`);
    return res;
  }

  async getDiagnostics(): Promise<SystemDiagnosticsDTO> {
    return this.runHealthCycle({ forceFullIntegrityCheck: true });
  }
}
