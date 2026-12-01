import crypto from 'node:crypto';
import { CronExpressionParser } from 'cron-parser';
import { eq, asc } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import { scheduledJobs } from '../database/schema';
import type { PersistentTaskQueue } from '../queue/task-queue';
import type { AppLogger } from '../logging/logger';
import type { AgentType } from '../../shared/constants/domain';
import type { ScheduledJobDTO } from '../../shared/types';
import { createScheduledJobSchema, type CreateScheduledJobInput } from '../../shared/schemas';

export function computeNextRunIso(params: {
  scheduleType: 'one_time' | 'recurring';
  cronExpression?: string | null;
  runAt?: string | null;
  timezone: string;
  fromDate?: Date;
}): string | null {
  if (params.scheduleType === 'one_time') {
    if (!params.runAt) return null;
    const ms = Date.parse(params.runAt);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  if (!params.cronExpression) return null;
  const interval = CronExpressionParser.parse(params.cronExpression, {
    currentDate: params.fromDate ?? new Date(),
    tz: params.timezone || 'UTC',
  });
  return interval.next().toDate().toISOString();
}

const DEFAULT_SYSTEM_JOBS: Array<{
  id: string;
  name: string;
  jobType: string;
  agentType: AgentType;
  cronExpression: string;
  timezone: string;
}> = [
  {
    id: 'sys_daily_budget_reset',
    name: 'Daily AI & Agent Budget Rollover',
    jobType: 'system.daily_reset',
    agentType: 'system_supervisor',
    cronExpression: '0 0 * * *',
    timezone: 'UTC',
  },
  {
    id: 'sys_provider_health_check',
    name: 'AI Provider Health Check',
    jobType: 'system.health_check',
    agentType: 'system_supervisor',
    cronExpression: '*/30 * * * *',
    timezone: 'UTC',
  },
  {
    id: 'sys_daily_db_backup',
    name: 'Daily PostgreSQL Database Backup',
    jobType: 'system.db_backup',
    agentType: 'system_supervisor',
    cronExpression: '15 2 * * *',
    timezone: 'UTC',
  },
  {
    id: 'sys_daily_analytics_summary',
    name: 'Daily Acquisition Summary',
    jobType: 'analytics.daily_summary',
    agentType: 'analytics',
    cronExpression: '0 18 * * *',
    timezone: 'America/New_York',
  },
];

export class PersistentScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private isTicking = false;

  constructor(
    private readonly db: AppDatabase,
    private readonly queue: PersistentTaskQueue,
    private readonly logger: AppLogger,
    private readonly checkIntervalMs = 15_000
  ) {}

  private mapRow(row: typeof scheduledJobs.$inferSelect): ScheduledJobDTO {
    return {
      id: row.id,
      name: row.name,
      jobType: row.jobType,
      agentType: (row.agentType as AgentType | null) ?? null,
      scheduleType: row.scheduleType as ScheduledJobDTO['scheduleType'],
      cronExpression: row.cronExpression,
      runAt: row.runAt,
      timezone: row.timezone,
      enabled: row.enabled,
      payload: JSON.parse(row.payloadJson) as Record<string, unknown>,
      lastRunAt: row.lastRunAt,
      nextRunAt: row.nextRunAt,
      lastStatus: row.lastStatus,
    };
  }

  async initialize(): Promise<void> {
    const existing = await this.db.select().from(scheduledJobs);
    const existingIds = new Set(existing.map((j) => j.id));
    const now = new Date();
    const nowIso = now.toISOString();

    for (const def of DEFAULT_SYSTEM_JOBS) {
      if (existingIds.has(def.id)) continue;
      const nextRunAt = computeNextRunIso({
        scheduleType: 'recurring',
        cronExpression: def.cronExpression,
        timezone: def.timezone,
        fromDate: now,
      });
      await this.db.insert(scheduledJobs).values({
        id: def.id,
        name: def.name,
        jobType: def.jobType,
        agentType: def.agentType,
        scheduleType: 'recurring',
        cronExpression: def.cronExpression,
        timezone: def.timezone,
        enabled: true,
        payloadJson: JSON.stringify({ systemJob: true }),
        nextRunAt,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.checkIntervalMs);
    this.logger.info('scheduler', 'Persistent scheduler started');
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.logger.info('scheduler', 'Persistent scheduler stopped');
    }
  }

  async list(): Promise<ScheduledJobDTO[]> {
    const rows = await this.db
      .select()
      .from(scheduledJobs)
      .orderBy(asc(scheduledJobs.nextRunAt));
    return rows.map((r) => this.mapRow(r));
  }

  async create(rawInput: CreateScheduledJobInput): Promise<ScheduledJobDTO> {
    const input = createScheduledJobSchema.parse(rawInput);
    const nextRunAt = computeNextRunIso({
      scheduleType: input.scheduleType,
      cronExpression: input.cronExpression,
      runAt: input.runAt,
      timezone: input.timezone,
    });
    if (!nextRunAt) {
      throw new Error(
        input.scheduleType === 'recurring'
          ? 'Valid cronExpression is required for recurring jobs'
          : 'Valid ISO runAt datetime is required for one-time jobs'
      );
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    await this.db.insert(scheduledJobs).values({
      id,
      name: input.name,
      jobType: input.jobType,
      agentType: input.agentType ?? null,
      scheduleType: input.scheduleType,
      cronExpression: input.cronExpression ?? null,
      runAt: input.runAt ?? null,
      timezone: input.timezone,
      enabled: input.enabled,
      payloadJson: JSON.stringify(input.payload),
      nextRunAt,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    this.logger.info('scheduler', `Created scheduled job "${input.name}" (${input.timezone})`, {
      jobId: id,
      nextRunAt,
    });

    const rows = await this.db.select().from(scheduledJobs).where(eq(scheduledJobs.id, id)).limit(1);
    return this.mapRow(rows[0]);
  }

  async toggle(id: string, enabled: boolean): Promise<ScheduledJobDTO> {
    const rows = await this.db.select().from(scheduledJobs).where(eq(scheduledJobs.id, id)).limit(1);
    const row = rows[0];
    if (!row) throw new Error(`Scheduled job not found: ${id}`);

    const nextRunAt = enabled
      ? computeNextRunIso({
          scheduleType: row.scheduleType as 'one_time' | 'recurring',
          cronExpression: row.cronExpression,
          runAt: row.runAt,
          timezone: row.timezone,
        })
      : row.nextRunAt;

    await this.db
      .update(scheduledJobs)
      .set({ enabled, nextRunAt, updatedAt: new Date().toISOString() })
      .where(eq(scheduledJobs.id, id));

    const updated = await this.db
      .select()
      .from(scheduledJobs)
      .where(eq(scheduledJobs.id, id))
      .limit(1);
    return this.mapRow(updated[0]);
  }

  async delete(id: string): Promise<{ deleted: boolean }> {
    const res = await this.db.delete(scheduledJobs).where(eq(scheduledJobs.id, id)).returning();
    return { deleted: res.length > 0 };
  }

  async tick(now = new Date()): Promise<number> {
    if (this.isTicking) return 0;
    this.isTicking = true;
    let dispatched = 0;

    try {
      const nowIso = now.toISOString();
      const all = await this.db
        .select()
        .from(scheduledJobs)
        .where(eq(scheduledJobs.enabled, true));

      for (const job of all) {
        if (!job.nextRunAt || job.nextRunAt > nowIso) continue;

        const idempotencyKey = `sched:${job.id}:${job.nextRunAt}`;
        await this.queue.enqueue({
          taskType: job.jobType,
          assignedAgent: (job.agentType as AgentType | null) ?? null,
          priority: 60,
          payload: {
            ...(JSON.parse(job.payloadJson) as Record<string, unknown>),
            scheduledJobId: job.id,
            scheduledJobName: job.name,
          },
          maxRetries: 2,
          timeoutMs: 90_000,
          idempotencyKey,
        });

        dispatched += 1;

        if (job.scheduleType === 'one_time') {
          await this.db
            .update(scheduledJobs)
            .set({
              enabled: false,
              lastRunAt: nowIso,
              nextRunAt: null,
              lastStatus: 'dispatched',
              updatedAt: nowIso,
            })
            .where(eq(scheduledJobs.id, job.id));
        } else {
          const nextRunAt = computeNextRunIso({
            scheduleType: 'recurring',
            cronExpression: job.cronExpression,
            timezone: job.timezone,
            fromDate: new Date(now.getTime() + 1000),
          });
          await this.db
            .update(scheduledJobs)
            .set({
              lastRunAt: nowIso,
              nextRunAt,
              lastStatus: 'dispatched',
              updatedAt: nowIso,
            })
            .where(eq(scheduledJobs.id, job.id));
        }

        this.logger.info('scheduler', `Dispatched scheduled job "${job.name}"`, {
          jobId: job.id,
          jobType: job.jobType,
        });
      }
    } catch (err) {
      this.logger.error('scheduler', `Scheduler tick failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.isTicking = false;
    }

    return dispatched;
  }
}
