import crypto from 'node:crypto';
import { eq, desc, asc, and, lt, lte, or, isNull, inArray, sql } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import {
  actionDedupeLedger,
  taskAttempts,
  taskCheckpoints,
  taskQueue,
} from '../database/schema';
import type { AppLogger } from '../logging/logger';
import type { AgentType, TaskStatus } from '../../shared/constants/domain';
import type { TaskDTO } from '../../shared/types';
import { createTaskSchema, type CreateTaskInput } from '../../shared/schemas';

export interface ClaimedTask {
  task: TaskDTO;
  attemptId: string;
  attemptNumber: number;
}

export class PersistentTaskQueue {
  constructor(
    private readonly db: AppDatabase,
    private readonly logger: AppLogger,
    private readonly leaseDurationMs = 30_000
  ) {}

  private mapRow(row: typeof taskQueue.$inferSelect): TaskDTO {
    return {
      id: row.id,
      sessionId: row.sessionId ?? null,
      taskType: row.taskType,
      assignedAgent: (row.assignedAgent as AgentType | null) ?? null,
      priority: row.priority,
      payload: JSON.parse(row.payloadJson) as Record<string, unknown>,
      status: row.status as TaskStatus,
      createdAt: row.createdAt,
      scheduledFor: row.scheduledFor,
      startedAt: row.startedAt,
      completedAt: row.completedAt,
      retryCount: row.retryCount,
      maxRetries: row.maxRetries,
      timeoutMs: row.timeoutMs,
      idempotencyKey: row.idempotencyKey,
      result: row.resultJson ? (JSON.parse(row.resultJson) as Record<string, unknown>) : null,
      recordsProcessed: row.recordsProcessed ?? 0,
      resultsProduced: row.resultsProduced ?? 0,
      zeroRecordsReason: row.zeroRecordsReason ?? null,
      errorMessage: row.errorMessage,
      parentTaskId: row.parentTaskId,
      leaseOwner: row.leaseOwner,
      leaseExpiresAt: row.leaseExpiresAt,
    };
  }

  async enqueue(rawInput: CreateTaskInput): Promise<{ task: TaskDTO; deduplicated: boolean }> {
    const input = createTaskSchema.parse(rawInput);

    if (input.idempotencyKey) {
      const existing = await this.db
        .select()
        .from(taskQueue)
        .where(eq(taskQueue.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (existing.length > 0) {
        return { task: this.mapRow(existing[0]), deduplicated: true };
      }
    }

    const now = new Date().toISOString();
    const isFuture = input.scheduledFor ? Date.parse(input.scheduledFor) > Date.now() : false;
    const status: TaskStatus = isFuture ? 'scheduled' : 'pending';
    const id = crypto.randomUUID();

    try {
      await this.db.insert(taskQueue).values({
        id,
        taskType: input.taskType,
        assignedAgent: input.assignedAgent ?? null,
        priority: input.priority,
        payloadJson: JSON.stringify(input.payload),
        status,
        createdAt: now,
        scheduledFor: input.scheduledFor ?? null,
        retryCount: 0,
        maxRetries: input.maxRetries,
        timeoutMs: input.timeoutMs,
        idempotencyKey: input.idempotencyKey ?? null,
        parentTaskId: input.parentTaskId ?? null,
        updatedAt: now,
      });
    } catch (err) {
      // Handle concurrent idempotencyKey race cleanly instead of throwing UNIQUE constraint error
      if (input.idempotencyKey) {
        const existing = await this.db
          .select()
          .from(taskQueue)
          .where(eq(taskQueue.idempotencyKey, input.idempotencyKey))
          .limit(1);
        if (existing.length > 0) {
          return { task: this.mapRow(existing[0]), deduplicated: true };
        }
      }
      throw err;
    }

    this.logger.info(
      'task-queue',
      `Enqueued task "${input.taskType}" (priority ${input.priority})`,
      { taskId: id, taskType: input.taskType, status },
      { type: 'task', id }
    );

    const created = await this.getById(id);
    if (!created) throw new Error('Failed to load enqueued task');
    return { task: created, deduplicated: false };
  }

  async getById(id: string): Promise<TaskDTO | null> {
    const rows = await this.db.select().from(taskQueue).where(eq(taskQueue.id, id)).limit(1);
    return rows[0] ? this.mapRow(rows[0]) : null;
  }

  async list(filters: { status?: string; limit?: number } = {}): Promise<TaskDTO[]> {
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    const rows =
      filters.status && filters.status !== 'all'
        ? await this.db
            .select()
            .from(taskQueue)
            .where(eq(taskQueue.status, filters.status))
            .orderBy(desc(taskQueue.createdAt))
            .limit(limit)
        : await this.db
            .select()
            .from(taskQueue)
            .orderBy(desc(taskQueue.createdAt))
            .limit(limit);
    return rows.map((r) => this.mapRow(r));
  }

  async claimNext(workerId: string): Promise<ClaimedTask | null> {
    const now = new Date();
    const nowIso = now.toISOString();

    const candidates = await this.db
      .select()
      .from(taskQueue)
      .where(
        and(
          inArray(taskQueue.status, ['pending', 'scheduled']),
          or(isNull(taskQueue.scheduledFor), lte(taskQueue.scheduledFor, nowIso))
        )
      )
      .orderBy(desc(taskQueue.priority), asc(taskQueue.createdAt))
      .limit(1);

    const row = candidates[0];
    if (!row) return null;

    const leaseExpiresAt = new Date(now.getTime() + this.leaseDurationMs).toISOString();
    const attemptNumber = row.retryCount + 1;
    const attemptId = crypto.randomUUID();

    // Atomic conditional update to prevent double-claiming
    const updated = await this.db
      .update(taskQueue)
      .set({
        status: 'running',
        startedAt: row.startedAt ?? nowIso,
        leaseOwner: workerId,
        leaseExpiresAt,
        heartbeatAt: nowIso,
        updatedAt: nowIso,
      })
      .where(and(eq(taskQueue.id, row.id), inArray(taskQueue.status, ['pending', 'scheduled'])))
      .returning();

    if (updated.length === 0) return null;

    await this.db.insert(taskAttempts).values({
      id: attemptId,
      taskId: row.id,
      attemptNumber,
      workerId,
      status: 'running',
      startedAt: nowIso,
    });

    return {
      task: this.mapRow(updated[0]),
      attemptId,
      attemptNumber,
    };
  }

  async renewHeartbeat(taskId: string, workerId: string): Promise<void> {
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + this.leaseDurationMs).toISOString();
    await this.db
      .update(taskQueue)
      .set({
        heartbeatAt: now.toISOString(),
        leaseExpiresAt,
        updatedAt: now.toISOString(),
      })
      .where(
        and(
          eq(taskQueue.id, taskId),
          eq(taskQueue.leaseOwner, workerId),
          eq(taskQueue.status, 'running')
        )
      );
  }

  async completeTask(
    taskId: string,
    attemptId: string,
    result: Record<string, unknown>
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db
      .update(taskQueue)
      .set({
        status: 'completed',
        resultJson: JSON.stringify(result),
        errorMessage: null,
        completedAt: nowIso,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: nowIso,
      })
      .where(eq(taskQueue.id, taskId));

    await this.db
      .update(taskAttempts)
      .set({ status: 'completed', completedAt: nowIso })
      .where(eq(taskAttempts.id, attemptId));

    this.logger.info(
      'task-queue',
      `Completed task ${taskId}`,
      { taskId },
      { type: 'task', id: taskId }
    );
  }

  async postponeTask(taskId: string, attemptId: string, runAtIso: string, reason: string): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db
      .update(taskQueue)
      .set({
        status: 'scheduled',
        scheduledFor: runAtIso,
        errorMessage: reason,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: nowIso,
      })
      .where(eq(taskQueue.id, taskId));

    await this.db
      .update(taskAttempts)
      .set({ status: 'postponed', completedAt: nowIso, errorMessage: reason })
      .where(eq(taskAttempts.id, attemptId));

    this.logger.warn(
      'task-queue',
      `Postponed task ${taskId} until ${runAtIso}: ${reason}`,
      { taskId, runAtIso },
      { type: 'task', id: taskId }
    );
  }

  async failTask(
    taskId: string,
    attemptId: string,
    errorMessage: string,
    options: { retryable?: boolean } = {}
  ): Promise<'retried' | 'dead_letter' | 'failed'> {
    const now = new Date();
    const nowIso = now.toISOString();
    const current = await this.getById(taskId);
    if (!current) return 'failed';

    await this.db
      .update(taskAttempts)
      .set({ status: 'failed', completedAt: nowIso, errorMessage })
      .where(eq(taskAttempts.id, attemptId));

    const retryable = options.retryable ?? true;
    const nextRetryCount = current.retryCount + 1;

    if (retryable && nextRetryCount <= current.maxRetries) {
      // Exponential backoff: 5s, 15s, 45s, capped at 10m
      const backoffMs = Math.min(10 * 60 * 1000, 5_000 * 3 ** (nextRetryCount - 1));
      const scheduledFor = new Date(now.getTime() + backoffMs).toISOString();

      await this.db
        .update(taskQueue)
        .set({
          status: 'scheduled',
          retryCount: nextRetryCount,
          scheduledFor,
          errorMessage,
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: nowIso,
        })
        .where(eq(taskQueue.id, taskId));

      this.logger.warn(
        'task-queue',
        `Task ${taskId} failed (attempt ${nextRetryCount}/${current.maxRetries}); retrying at ${scheduledFor}`,
        { taskId, errorMessage },
        { type: 'task', id: taskId }
      );
      return 'retried';
    }

    const finalStatus: TaskStatus = retryable ? 'dead_letter' : 'failed';
    await this.db
      .update(taskQueue)
      .set({
        status: finalStatus,
        retryCount: nextRetryCount,
        completedAt: nowIso,
        errorMessage,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: nowIso,
      })
      .where(eq(taskQueue.id, taskId));

    this.logger.error(
      'task-queue',
      `Task ${taskId} moved to ${finalStatus}: ${errorMessage}`,
      { taskId, retryCount: nextRetryCount },
      { type: 'task', id: taskId }
    );
    return finalStatus === 'dead_letter' ? 'dead_letter' : 'failed';
  }

  async cancelTask(taskId: string): Promise<{ cancelled: boolean }> {
    const nowIso = new Date().toISOString();
    const res = await this.db
      .update(taskQueue)
      .set({
        status: 'cancelled',
        completedAt: nowIso,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: nowIso,
      })
      .where(
        and(
          eq(taskQueue.id, taskId),
          inArray(taskQueue.status, ['pending', 'scheduled', 'paused', 'running'])
        )
      )
      .returning();

    if (res.length > 0) {
      this.logger.info('task-queue', `Cancelled task ${taskId}`, { taskId }, { type: 'task', id: taskId });
      return { cancelled: true };
    }
    return { cancelled: false };
  }

  async retryTaskManually(taskId: string): Promise<TaskDTO> {
    const nowIso = new Date().toISOString();
    await this.db
      .update(taskQueue)
      .set({
        status: 'pending',
        scheduledFor: null,
        completedAt: null,
        errorMessage: null,
        retryCount: 0,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: nowIso,
      })
      .where(eq(taskQueue.id, taskId));
    const task = await this.getById(taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    this.logger.info('task-queue', `Manually requeued task ${taskId}`, { taskId });
    return task;
  }

  /**
   * Startup and periodic crash recovery: reclaims interrupted running tasks whose leases
   * have expired (or all running tasks during clean cold startup).
   */
  async recoverInterruptedTasks(options: { recoverAllRunning?: boolean } = {}): Promise<number> {
    const nowIso = new Date().toISOString();
    const stale = options.recoverAllRunning
      ? await this.db.select().from(taskQueue).where(eq(taskQueue.status, 'running'))
      : await this.db
          .select()
          .from(taskQueue)
          .where(and(eq(taskQueue.status, 'running'), lte(taskQueue.leaseExpiresAt, nowIso)));

    let recovered = 0;
    for (const row of stale) {
      const nextRetry = row.retryCount + 1;
      if (nextRetry <= row.maxRetries) {
        const updated = await this.db
          .update(taskQueue)
          .set({
            status: 'pending',
            retryCount: nextRetry,
            scheduledFor: null,
            leaseOwner: null,
            leaseExpiresAt: null,
            errorMessage: 'Recovered after unexpected shutdown or lease expiration',
            updatedAt: nowIso,
          })
          .where(and(eq(taskQueue.id, row.id), eq(taskQueue.status, 'running')))
          .returning({ id: taskQueue.id });
        recovered += updated.length;
      } else {
        const updated = await this.db
          .update(taskQueue)
          .set({
            status: 'dead_letter',
            retryCount: nextRetry,
            completedAt: nowIso,
            leaseOwner: null,
            leaseExpiresAt: null,
            errorMessage: 'Exceeded max retries after crash recovery',
            updatedAt: nowIso,
          })
          .where(and(eq(taskQueue.id, row.id), eq(taskQueue.status, 'running')))
          .returning({ id: taskQueue.id });
        recovered += updated.length;
      }
    }

    if (recovered > 0) {
      this.logger.warn('task-queue', `Recovered ${recovered} interrupted task(s) from prior run`, {
        recoveredCount: recovered,
      });
    }
    return recovered;
  }

  async getStats(): Promise<{
    pending: number;
    scheduled: number;
    running: number;
    completed: number;
    failed: number;
    deadLetter: number;
    cancelled: number;
  }> {
    const grouped = await this.db
      .select({
        status: taskQueue.status,
        count: sql<number>`count(*)`,
      })
      .from(taskQueue)
      .groupBy(taskQueue.status);
    const stats = {
      pending: 0,
      scheduled: 0,
      running: 0,
      completed: 0,
      failed: 0,
      deadLetter: 0,
      cancelled: 0,
    };
    for (const r of grouped) {
      const cnt = Number(r.count ?? 0);
      switch (r.status) {
        case 'pending':
          stats.pending = cnt;
          break;
        case 'scheduled':
          stats.scheduled = cnt;
          break;
        case 'running':
          stats.running = cnt;
          break;
        case 'completed':
          stats.completed = cnt;
          break;
        case 'failed':
          stats.failed = cnt;
          break;
        case 'dead_letter':
          stats.deadLetter = cnt;
          break;
        case 'cancelled':
          stats.cancelled = cnt;
          break;
      }
    }
    return stats;
  }

  /**
   * Persistent Task Checkpoints: save progress after each discrete step so crashed tasks
   * resume from the last verified step without repeating completed side effects.
   */
  async saveCheckpoint(
    taskId: string,
    stepName: string,
    stepIndex: number,
    state: Record<string, unknown> = {}
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const existing = await this.db
      .select()
      .from(taskCheckpoints)
      .where(and(eq(taskCheckpoints.taskId, taskId), eq(taskCheckpoints.stepName, stepName)))
      .limit(1);

    if (existing.length > 0) {
      await this.db
        .update(taskCheckpoints)
        .set({
          stepIndex,
          stateJson: JSON.stringify(state),
          completedAt: nowIso,
        })
        .where(eq(taskCheckpoints.id, existing[0].id));
    } else {
      await this.db.insert(taskCheckpoints).values({
        id: crypto.randomUUID(),
        taskId,
        stepName,
        stepIndex,
        stateJson: JSON.stringify(state),
        completedAt: nowIso,
      });
    }
  }

  async getCheckpoints(
    taskId: string
  ): Promise<
    Array<{
      stepName: string;
      stepIndex: number;
      state: Record<string, unknown>;
      completedAt: string;
    }>
  > {
    const rows = await this.db
      .select()
      .from(taskCheckpoints)
      .where(eq(taskCheckpoints.taskId, taskId))
      .orderBy(asc(taskCheckpoints.stepIndex));
    return rows.map((r) => ({
      stepName: r.stepName,
      stepIndex: r.stepIndex,
      state: JSON.parse(r.stateJson) as Record<string, unknown>,
      completedAt: r.completedAt,
    }));
  }

  /**
   * Idempotent Action Dedupe Ledger: atomically prevents duplicate external or state-mutating
   * actions even across retries, parallel workers, or application crashes.
   */
  async claimActionDedupe(
    dedupeKey: string,
    actionType: string,
    entityId?: string | null
  ): Promise<{ acquired: boolean; existingResult?: Record<string, unknown> | null }> {
    const nowIso = new Date().toISOString();
    try {
      await this.db.insert(actionDedupeLedger).values({
        dedupeKey,
        actionType,
        entityId: entityId ?? null,
        status: 'in_progress',
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      return { acquired: true };
    } catch {
      const existing = await this.db
        .select()
        .from(actionDedupeLedger)
        .where(eq(actionDedupeLedger.dedupeKey, dedupeKey))
        .limit(1);
      return {
        acquired: false,
        existingResult: existing[0]?.resultJson
          ? (JSON.parse(existing[0].resultJson) as Record<string, unknown>)
          : null,
      };
    }
  }

  async completeActionDedupe(
    dedupeKey: string,
    result: Record<string, unknown> = { ok: true }
  ): Promise<void> {
    await this.db
      .update(actionDedupeLedger)
      .set({
        status: 'completed',
        resultJson: JSON.stringify(result),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(actionDedupeLedger.dedupeKey, dedupeKey));
  }

  async releaseActionDedupe(dedupeKey: string): Promise<void> {
    await this.db
      .delete(actionDedupeLedger)
      .where(
        and(
          eq(actionDedupeLedger.dedupeKey, dedupeKey),
          eq(actionDedupeLedger.status, 'in_progress')
        )
      );
  }

  /**
   * Automatically resumes postponed tasks when network or AI providers recover.
   */
  async resumePostponedTasks(reasonContains?: string): Promise<number> {
    const nowIso = new Date().toISOString();
    const scheduledRows = await this.db
      .select()
      .from(taskQueue)
      .where(eq(taskQueue.status, 'scheduled'));

    let resumed = 0;
    for (const row of scheduledRows) {
      if (!row.errorMessage) continue;
      if (
        reasonContains &&
        !row.errorMessage.toLowerCase().includes(reasonContains.toLowerCase())
      ) {
        continue;
      }
      const updated = await this.db
        .update(taskQueue)
        .set({
          status: 'pending',
          scheduledFor: null,
          updatedAt: nowIso,
        })
        .where(and(eq(taskQueue.id, row.id), eq(taskQueue.status, 'scheduled')))
        .returning({ id: taskQueue.id });
      resumed += updated.length;
    }

    if (resumed > 0) {
      this.logger.info(
        'task-queue',
        `Automatically resumed ${resumed} postponed task(s)${reasonContains ? ` (matching "${reasonContains}")` : ''}`
      );
    }
    return resumed;
  }

  /**
   * Prunes old terminal task attempts & completed/cancelled task records so SQLite stays lean
   * during continuous long-running operation.
   */
  async pruneHistory(options: { maxAgeDays?: number } = {}): Promise<{
    prunedAttempts: number;
    prunedTasks: number;
  }> {
    const maxAgeDays = Math.max(1, options.maxAgeDays ?? 30);
    const cutoffIso = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000).toISOString();

    const deletedAttempts = await this.db
      .delete(taskAttempts)
      .where(lt(taskAttempts.startedAt, cutoffIso))
      .returning({ id: taskAttempts.id });

    const deletedTasks = await this.db
      .delete(taskQueue)
      .where(
        and(
          inArray(taskQueue.status, ['completed', 'cancelled']),
          lt(taskQueue.completedAt, cutoffIso)
        )
      )
      .returning({ id: taskQueue.id });

    return {
      prunedAttempts: deletedAttempts.length,
      prunedTasks: deletedTasks.length,
    };
  }
}
