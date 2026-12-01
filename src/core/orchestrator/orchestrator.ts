import crypto from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import { agents, agentRuns } from '../database/schema';
import type { AppLogger } from '../logging/logger';
import type { PersistentTaskQueue } from '../queue/task-queue';
import type { SettingsService } from '../settings/settings-service';
import type {
  AgentLifecycleState,
  AgentType,
  OrchestratorMode,
} from '../../shared/constants/domain';
import type { AgentDTO, TaskDTO } from '../../shared/types';
import { updateAgentSchema, type UpdateAgentInput } from '../../shared/schemas';

export interface TaskExecutionContext {
  task: TaskDTO;
  signal: AbortSignal;
  heartbeat: () => Promise<void>;
  assignedConnectionId: string | null;
}

export interface TaskExecutionOutcome {
  status: 'completed' | 'postponed' | 'waiting_for_authorization';
  result?: Record<string, unknown>;
  postponeUntilIso?: string;
  reason?: string;
  tokensUsed?: number;
}

export type TaskHandler = (ctx: TaskExecutionContext) => Promise<TaskExecutionOutcome>;

const INITIAL_AGENTS: Array<{
  agentType: AgentType;
  name: string;
  description: string;
  defaultCron: string | null;
  dailyBudget: number;
}> = [
  {
    agentType: 'business_discovery',
    name: 'Business Discovery Agent',
    description:
      'Normalizes, deduplicates, and ingests businesses from authorized discovery sources (CSV, manual, configured adapters).',
    defaultCron: '0 9 * * *',
    dailyBudget: 100,
  },
  {
    agentType: 'lead_qualification',
    name: 'Lead Qualification Agent',
    description:
      'Calculates deterministic 0-100 lead scores and optionally enriches top prospects via the Intelligence Router.',
    defaultCron: '30 9 * * *',
    dailyBudget: 150,
  },
  {
    agentType: 'website_audit',
    name: 'Website Audit Agent',
    description:
      'Executes deterministic website health, HTTPS, mobile viewport, booking indicator, and link audits on permitted URLs.',
    defaultCron: '0 10 * * *',
    dailyBudget: 80,
  },
  {
    agentType: 'engagement_assistant',
    name: 'Engagement Assistant',
    description:
      'Prepares genuine, context-aware comment drafts for the user-assisted engagement queue with duplicate protection.',
    defaultCron: null,
    dailyBudget: 60,
  },
  {
    agentType: 'content',
    name: 'Content Agent',
    description:
      'Drafts concise campaign outreach notes and social media post concepts within strict AI token budgets.',
    defaultCron: null,
    dailyBudget: 40,
  },
  {
    agentType: 'analytics',
    name: 'Analytics Agent',
    description:
      'Aggregates daily pipeline performance, lead funnel metrics, and AI token efficiency reports.',
    defaultCron: '0 18 * * *',
    dailyBudget: 24,
  },
  {
    agentType: 'system_supervisor',
    name: 'System Supervisor',
    description:
      'Runs provider health checks, lease recovery, cache pruning, budget rollovers, and database backup tasks.',
    defaultCron: '*/30 * * * *',
    dailyBudget: 200,
  },
];

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export class AgentOrchestrator {
  private mode: OrchestratorMode = 'stopped';
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private readonly handlers = new Map<string, TaskHandler>();
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly workerId = `worker-${crypto.randomUUID().slice(0, 8)}`;
  private activeWorkers = 0;
  private isPolling = false;
  private lastRecoveryCheckMs = 0;
  private cachedConcurrency = 2;
  private concurrencyCachedAtMs = 0;

  constructor(
    private readonly db: AppDatabase,
    private readonly queue: PersistentTaskQueue,
    private readonly settings: SettingsService,
    private readonly logger: AppLogger,
    private readonly pollIntervalMs = 1000
  ) {}

  getMode(): OrchestratorMode {
    return this.mode;
  }

  registerTaskHandler(taskType: string, handler: TaskHandler): void {
    this.handlers.set(taskType, handler);
  }

  async initialize(): Promise<void> {
    const now = new Date().toISOString();
    const dateKey = todayKey();
    const existing = await this.db.select().from(agents);
    const existingTypes = new Set(existing.map((a) => a.agentType));

    for (const def of INITIAL_AGENTS) {
      if (existingTypes.has(def.agentType)) continue;
      await this.db.insert(agents).values({
        id: `agent_${def.agentType}`,
        agentType: def.agentType,
        name: def.name,
        description: def.description,
        enabled: true,
        status: 'idle',
        scheduleCron: def.defaultCron,
        executionBudgetDaily: def.dailyBudget,
        executionsToday: 0,
        budgetDateKey: dateKey,
        createdAt: now,
        updatedAt: now,
      });
    }

    // Recover any tasks left in 'running' state from a crash or hard quit
    await this.queue.recoverInterruptedTasks({ recoverAllRunning: true });

    // Reset stale 'running' agent statuses to 'idle'
    await this.db
      .update(agents)
      .set({ status: 'idle', updatedAt: now })
      .where(eq(agents.status, 'running'));
  }

  async start(): Promise<{ mode: OrchestratorMode }> {
    if (this.mode === 'running') return { mode: this.mode };
    this.mode = 'running';
    const now = new Date().toISOString();
    await this.db
      .update(agents)
      .set({ status: 'idle', updatedAt: now })
      .where(eq(agents.status, 'paused'));
    await this.db
      .update(agents)
      .set({ status: 'idle', updatedAt: now })
      .where(eq(agents.status, 'stopped'));

    this.startLoop();
    this.logger.info('orchestrator', 'Agent orchestrator started');
    void this.tick();
    return { mode: this.mode };
  }

  async pause(): Promise<{ mode: OrchestratorMode }> {
    this.mode = 'paused';
    this.stopLoop();
    const now = new Date().toISOString();
    await this.db
      .update(agents)
      .set({ status: 'paused', updatedAt: now })
      .where(eq(agents.status, 'idle'));
    this.logger.info('orchestrator', 'Agent orchestrator paused (no new tasks will be claimed)');
    return { mode: this.mode };
  }

  async stop(): Promise<{ mode: OrchestratorMode }> {
    this.mode = 'stopped';
    this.stopLoop();
    // Cooperatively cancel running tasks
    for (const [, controller] of this.activeControllers) {
      controller.abort(new Error('ORCHESTRATOR_STOPPED'));
    }
    const now = new Date().toISOString();
    await this.db.update(agents).set({ status: 'stopped', updatedAt: now });
    this.logger.info('orchestrator', 'Agent orchestrator stopped');
    return { mode: this.mode };
  }

  async emergencyStop(): Promise<{ mode: OrchestratorMode }> {
    this.mode = 'emergency_stopped';
    this.stopLoop();
    for (const [taskId, controller] of this.activeControllers) {
      controller.abort(new Error('EMERGENCY_STOP'));
      await this.queue.cancelTask(taskId).catch(() => {});
    }
    const now = new Date().toISOString();
    await this.db.update(agents).set({ status: 'stopped', updatedAt: now });
    this.logger.warn(
      'orchestrator',
      'EMERGENCY STOP activated: all active jobs signalled to abort and new actions blocked'
    );
    return { mode: this.mode };
  }

  private startLoop(): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
  }

  private stopLoop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async tick(): Promise<void> {
    if (this.mode !== 'running' || this.isPolling) return;
    this.isPolling = true;
    try {
      const nowMs = Date.now();
      // Run expired-lease recovery periodically (at most every 15s) instead of every poll tick
      if (nowMs - this.lastRecoveryCheckMs >= 15_000) {
        this.lastRecoveryCheckMs = nowMs;
        await this.queue.recoverInterruptedTasks({ recoverAllRunning: false });
      }
      // Cache workerConcurrency briefly (10s) to avoid redundant settings queries while idle
      if (nowMs - this.concurrencyCachedAtMs >= 10_000) {
        const appSettings = await this.settings.getAll();
        this.cachedConcurrency = Math.max(1, Math.min(8, appSettings.workerConcurrency));
        this.concurrencyCachedAtMs = nowMs;
      }
      const maxConcurrency = this.cachedConcurrency;

      while (this.mode === 'running' && this.activeWorkers < maxConcurrency) {
        const claimed = await this.queue.claimNext(this.workerId);
        if (!claimed) break;

        this.activeWorkers += 1;
        void this.executeClaimed(claimed).finally(() => {
          this.activeWorkers -= 1;
        });
      }
    } catch (err) {
      this.logger.error('orchestrator', `Polling tick error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.isPolling = false;
    }
  }

  private async executeClaimed(claimed: {
    task: TaskDTO;
    attemptId: string;
    attemptNumber: number;
  }): Promise<void> {
    const { task, attemptId } = claimed;
    const controller = new AbortController();
    this.activeControllers.set(task.id, controller);

    const startedMs = Date.now();
    const runId = crypto.randomUUID();
    const agentRow = task.assignedAgent
      ? (
          await this.db
            .select()
            .from(agents)
            .where(eq(agents.agentType, task.assignedAgent))
            .limit(1)
        )[0] ?? null
      : null;

    // Check agent enabled & daily budget
    if (agentRow) {
      const currentDateKey = todayKey();
      let executionsToday = agentRow.executionsToday;
      if (agentRow.budgetDateKey !== currentDateKey) {
        executionsToday = 0;
        await this.db
          .update(agents)
          .set({ executionsToday: 0, budgetDateKey: currentDateKey, updatedAt: new Date().toISOString() })
          .where(eq(agents.id, agentRow.id));
      }

      if (!agentRow.enabled) {
        this.activeControllers.delete(task.id);
        await this.queue.postponeTask(
          task.id,
          attemptId,
          new Date(Date.now() + 15 * 60 * 1000).toISOString(),
          `Agent "${agentRow.name}" is currently disabled`
        );
        return;
      }

      if (executionsToday >= agentRow.executionBudgetDaily) {
        this.activeControllers.delete(task.id);
        const tomorrow = new Date();
        tomorrow.setUTCHours(24, 5, 0, 0);
        await this.queue.postponeTask(
          task.id,
          attemptId,
          tomorrow.toISOString(),
          `Agent "${agentRow.name}" daily execution budget exhausted (${executionsToday}/${agentRow.executionBudgetDaily})`
        );
        return;
      }

      await this.setAgentStatus(agentRow.id, 'running');
      await this.db.insert(agentRuns).values({
        id: runId,
        agentId: agentRow.id,
        taskId: task.id,
        status: 'running',
        startedAt: new Date().toISOString(),
      });
    }

    const heartbeatInterval = setInterval(() => {
      void this.queue.renewHeartbeat(task.id, this.workerId).catch(() => {});
    }, 10_000);

    const timeoutTimer = setTimeout(() => {
      controller.abort(new Error(`TASK_TIMEOUT_${task.timeoutMs}MS`));
    }, task.timeoutMs);

    let onAbortReject: (() => void) | null = null;
    try {
      const handler = this.handlers.get(task.taskType);
      if (!handler) {
        throw new Error(`No registered handler for task type "${task.taskType}"`);
      }

      // Race handler against AbortSignal so hung handlers cannot leak worker slots past timeout/E-Stop
      const abortPromise = new Promise<never>((_, reject) => {
        if (controller.signal.aborted) {
          reject(
            controller.signal.reason instanceof Error
              ? controller.signal.reason
              : new Error(String(controller.signal.reason ?? 'TASK_ABORTED'))
          );
          return;
        }
        onAbortReject = () => {
          reject(
            controller.signal.reason instanceof Error
              ? controller.signal.reason
              : new Error(String(controller.signal.reason ?? 'TASK_ABORTED'))
          );
        };
        controller.signal.addEventListener('abort', onAbortReject, { once: true });
      });

      const outcome = await Promise.race([
        handler({
          task,
          signal: controller.signal,
          heartbeat: () => this.queue.renewHeartbeat(task.id, this.workerId),
          assignedConnectionId: agentRow?.assignedConnectionId ?? null,
        }),
        abortPromise,
      ]);

      const durationMs = Date.now() - startedMs;
      const nowIso = new Date().toISOString();

      if (outcome.status === 'postponed') {
        const until = outcome.postponeUntilIso ?? new Date(Date.now() + 5 * 60 * 1000).toISOString();
        await this.queue.postponeTask(
          task.id,
          attemptId,
          until,
          outcome.reason ?? 'Waiting for AI provider availability'
        );
        if (agentRow) {
          await this.setAgentStatus(agentRow.id, 'waiting_for_provider', outcome.reason ?? null);
          await this.db
            .update(agentRuns)
            .set({
              status: 'waiting_for_provider',
              completedAt: nowIso,
              durationMs,
              summary: outcome.reason ?? 'Postponed',
            })
            .where(eq(agentRuns.id, runId));
        }
        return;
      }

      if (outcome.status === 'waiting_for_authorization') {
        await this.queue.postponeTask(
          task.id,
          attemptId,
          new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          outcome.reason ?? 'Action requires explicit user authorization'
        );
        if (agentRow) {
          await this.setAgentStatus(
            agentRow.id,
            'waiting_for_authorization',
            outcome.reason ?? null
          );
          await this.db
            .update(agentRuns)
            .set({
              status: 'waiting_for_authorization',
              completedAt: nowIso,
              durationMs,
              summary: outcome.reason ?? 'Waiting for authorization',
            })
            .where(eq(agentRuns.id, runId));
        }
        return;
      }

      await this.queue.completeTask(task.id, attemptId, outcome.result ?? { ok: true });
      if (agentRow) {
        await this.db
          .update(agents)
          .set({
            status: this.mode === 'running' ? 'idle' : this.mode === 'paused' ? 'paused' : 'stopped',
            executionsToday: sql`${agents.executionsToday} + 1`,
            lastRunAt: nowIso,
            lastError: null,
            updatedAt: nowIso,
          })
          .where(eq(agents.id, agentRow.id));

        await this.db
          .update(agentRuns)
          .set({
            status: 'completed',
            completedAt: nowIso,
            durationMs,
            summary: JSON.stringify(outcome.result ?? { ok: true }).slice(0, 500),
            tokensUsed: outcome.tokensUsed ?? 0,
          })
          .where(eq(agentRuns.id, runId));
      }
    } catch (err) {
      const durationMs = Date.now() - startedMs;
      const nowIso = new Date().toISOString();
      const message = err instanceof Error ? err.message : String(err);
      const isCancelled =
        controller.signal.aborted &&
        (String(controller.signal.reason).includes('EMERGENCY_STOP') ||
          String(controller.signal.reason).includes('ORCHESTRATOR_STOPPED'));

      if (isCancelled) {
        await this.queue.cancelTask(task.id);
      } else {
        await this.queue.failTask(task.id, attemptId, message, { retryable: true });
      }

      if (agentRow) {
        await this.setAgentStatus(
          agentRow.id,
          isCancelled ? 'stopped' : 'failed',
          message
        );
        await this.db
          .update(agentRuns)
          .set({
            status: isCancelled ? 'stopped' : 'failed',
            completedAt: nowIso,
            durationMs,
            errorMessage: message,
          })
          .where(eq(agentRuns.id, runId));
      }
    } finally {
      if (onAbortReject) {
        controller.signal.removeEventListener('abort', onAbortReject);
      }
      clearInterval(heartbeatInterval);
      clearTimeout(timeoutTimer);
      this.activeControllers.delete(task.id);
    }
  }

  private async setAgentStatus(
    agentId: string,
    status: AgentLifecycleState,
    lastError: string | null = null
  ): Promise<void> {
    await this.db
      .update(agents)
      .set({ status, lastError, updatedAt: new Date().toISOString() })
      .where(eq(agents.id, agentId));
  }

  async listAgents(): Promise<AgentDTO[]> {
    const [agentRows, groupedRuns] = await Promise.all([
      this.db.select().from(agents),
      this.db
        .select({
          agentId: agentRuns.agentId,
          status: agentRuns.status,
          count: sql<number>`count(*)`,
        })
        .from(agentRuns)
        .groupBy(agentRuns.agentId, agentRuns.status),
    ]);

    const runStats = new Map<string, { total: number; ok: number; fail: number }>();
    for (const r of groupedRuns) {
      const cnt = Number(r.count ?? 0);
      const cur = runStats.get(r.agentId) ?? { total: 0, ok: 0, fail: 0 };
      cur.total += cnt;
      if (r.status === 'completed') cur.ok += cnt;
      if (r.status === 'failed') cur.fail += cnt;
      runStats.set(r.agentId, cur);
    }

    return agentRows.map((a) => {
      const st = runStats.get(a.id) ?? { total: 0, ok: 0, fail: 0 };
      return {
        id: a.id,
        agentType: a.agentType as AgentType,
        name: a.name,
        description: a.description,
        enabled: a.enabled,
        status: a.status as AgentLifecycleState,
        assignedConnectionId: a.assignedConnectionId,
        scheduleCron: a.scheduleCron,
        executionBudgetDaily: a.executionBudgetDaily,
        executionsToday: a.executionsToday,
        lastRunAt: a.lastRunAt,
        nextScheduledRunAt: a.nextScheduledRunAt,
        lastError: a.lastError,
        totalRuns: st.total,
        successfulRuns: st.ok,
        failedRuns: st.fail,
      };
    });
  }

  async updateAgent(rawInput: UpdateAgentInput): Promise<AgentDTO> {
    const input = updateAgentSchema.parse(rawInput);
    const updates: Record<string, unknown> = { updatedAt: new Date().toISOString() };
    if (input.enabled !== undefined) updates.enabled = input.enabled;
    if (input.assignedConnectionId !== undefined) {
      updates.assignedConnectionId = input.assignedConnectionId;
    }
    if (input.scheduleCron !== undefined) updates.scheduleCron = input.scheduleCron;
    if (input.executionBudgetDaily !== undefined) {
      updates.executionBudgetDaily = input.executionBudgetDaily;
    }

    await this.db.update(agents).set(updates).where(eq(agents.id, input.id));
    const list = await this.listAgents();
    const found = list.find((a) => a.id === input.id);
    if (!found) throw new Error(`Agent not found: ${input.id}`);
    return found;
  }

  async triggerAgentNow(agentId: string): Promise<TaskDTO> {
    const list = await this.listAgents();
    const agent = list.find((a) => a.id === agentId);
    if (!agent) throw new Error(`Agent not found: ${agentId}`);

    const taskTypeMap: Record<AgentType, string> = {
      business_discovery: 'discovery.sync',
      lead_qualification: 'leads.recalculate_all',
      website_audit: 'audit.batch_pending',
      engagement_assistant: 'engagement.refresh_queue',
      content: 'content.daily_brief',
      analytics: 'analytics.daily_summary',
      system_supervisor: 'system.health_check',
    };

    const { task } = await this.queue.enqueue({
      taskType: taskTypeMap[agent.agentType],
      assignedAgent: agent.agentType,
      priority: 75,
      payload: { triggeredManually: true, agentId: agent.id },
      maxRetries: 2,
      timeoutMs: 60_000,
    });

    if (this.mode === 'running') {
      void this.tick();
    }
    return task;
  }

  async resetDailyCounters(): Promise<void> {
    await this.db.update(agents).set({
      executionsToday: 0,
      budgetDateKey: todayKey(),
      updatedAt: new Date().toISOString(),
    });
  }
}
