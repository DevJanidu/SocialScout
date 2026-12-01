import fs from 'node:fs';
import path from 'node:path';
import { PgBoss, type Job, type JobWithMetadata } from 'pg-boss';

export const PGBOSS_JOB_TYPES = [
  'business.discovery',
  'profile.verification',
  'website.investigation',
  'ai.qualification',
  'post.analysis',
  'engagement.drafting',
  'publishing.scheduled',
  'account.health_check',
  'reporting.daily',
  'data.maintenance',
  'backup.verification',
] as const;

export type PgBossJobType = (typeof PGBOSS_JOB_TYPES)[number];

export const DEAD_LETTER_QUEUE = 'socialscout.dead_letter';

export interface PgBossWorkerOptions {
  connectionString: string;
  lockFilePath?: string;
  heartbeatFilePath?: string;
  /** Conservative worker concurrency (default 2) for 16 GB RAM / Intel i5 desktop systems. */
  defaultConcurrency?: number;
  maxPoolSize?: number;
}

export interface EnqueueJobOptions {
  workspaceId: string;
  payload: Record<string, unknown>;
  idempotencyKey?: string;
  singletonSeconds?: number;
  priority?: number;
  retryLimit?: number;
  startAfterSeconds?: number;
  expireInSeconds?: number;
}

export interface PgBossJobPayload {
  workspaceId: string;
  payload: Record<string, unknown>;
}

/**
 * Independent, PostgreSQL-backed persistent job queue & worker supervisor powered by `pg-boss`.
 * Provides durable jobs, single-instance PID locking, exponential retry backoff, dead-lettering,
 * provider cooldowns, singleton idempotency, cancellation, heartbeats, and graceful shutdown.
 */
export class SocialScoutPgWorker {
  private boss: PgBoss | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lockAcquired = false;
  private started = false;
  private readonly providerCooldowns = new Map<string, number>();

  constructor(private readonly options: PgBossWorkerOptions) {}

  private acquireSingleInstanceLock(): void {
    if (!this.options.lockFilePath) return;
    fs.mkdirSync(path.dirname(this.options.lockFilePath), { recursive: true });
    if (fs.existsSync(this.options.lockFilePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.options.lockFilePath, 'utf8')) as {
          pid?: number;
        };
        if (raw.pid && raw.pid !== process.pid) {
          // Check if the owning process is still alive
          try {
            process.kill(raw.pid, 0);
            throw new Error(
              `Duplicate SocialScout background worker prevented (active PID ${raw.pid}).`
            );
          } catch (err) {
            if (err instanceof Error && err.message.includes('Duplicate SocialScout')) {
              throw err;
            }
            // Stale lockfile from crashed worker — safe to reclaim
          }
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('Duplicate SocialScout')) {
          throw err;
        }
      }
    }
    fs.writeFileSync(
      this.options.lockFilePath,
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
      'utf8'
    );
    this.lockAcquired = true;
  }

  private releaseSingleInstanceLock(): void {
    if (!this.lockAcquired || !this.options.lockFilePath) return;
    try {
      fs.unlinkSync(this.options.lockFilePath);
    } catch {
      // ignore cleanup error
    }
    this.lockAcquired = false;
  }

  private writeHeartbeat(): void {
    if (!this.options.heartbeatFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.options.heartbeatFilePath), { recursive: true });
      fs.writeFileSync(
        this.options.heartbeatFilePath,
        JSON.stringify({
          pid: process.pid,
          status: 'healthy',
          rssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
          updatedAt: new Date().toISOString(),
        }),
        'utf8'
      );
    } catch {
      // ignore heartbeat IO error
    }
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.acquireSingleInstanceLock();

    const boss = new PgBoss({
      connectionString: this.options.connectionString,
      max: this.options.maxPoolSize ?? 4,
      supervise: true,
      monitorIntervalSeconds: 30,
    });

    await boss.start();

    // Ensure dead-letter queue and all 11 domain queues exist
    await boss.createQueue(DEAD_LETTER_QUEUE, {
      policy: 'standard',
      retryLimit: 0,
    });

    for (const queueName of PGBOSS_JOB_TYPES) {
      await boss.createQueue(queueName, {
        policy: 'standard',
        retryLimit: 3,
        retryDelay: 5,
        retryBackoff: true,
        expireInSeconds: 300,
        deadLetter: DEAD_LETTER_QUEUE,
      });
    }

    this.boss = boss;
    this.started = true;
    this.writeHeartbeat();
    this.heartbeatTimer = setInterval(() => this.writeHeartbeat(), 10_000);
  }

  setProviderCooldown(providerKey: string, durationMs: number): void {
    this.providerCooldowns.set(providerKey, Date.now() + durationMs);
  }

  isProviderCoolingDown(providerKey: string): boolean {
    const until = this.providerCooldowns.get(providerKey);
    if (!until) return false;
    if (Date.now() >= until) {
      this.providerCooldowns.delete(providerKey);
      return false;
    }
    return true;
  }

  async enqueue(jobType: PgBossJobType, opts: EnqueueJobOptions): Promise<string | null> {
    if (!this.boss) throw new Error('SocialScoutPgWorker is not started');
    const id = await this.boss.send(
      jobType,
      {
        workspaceId: opts.workspaceId,
        payload: opts.payload,
      } satisfies PgBossJobPayload,
      {
        priority: opts.priority ?? 50,
        retryLimit: opts.retryLimit ?? 3,
        retryBackoff: true,
        singletonKey: opts.idempotencyKey,
        singletonSeconds: opts.idempotencyKey ? (opts.singletonSeconds ?? 3600) : undefined,
        startAfter: opts.startAfterSeconds,
        expireInSeconds: opts.expireInSeconds ?? 300,
      }
    );
    return id;
  }

  async registerWorker(
    jobType: PgBossJobType,
    handler: (job: Job<PgBossJobPayload>) => Promise<void>,
    options: { batchSize?: number; pollingIntervalSeconds?: number } = {}
  ): Promise<string> {
    if (!this.boss) throw new Error('SocialScoutPgWorker is not started');
    return this.boss.work<PgBossJobPayload>(
      jobType,
      {
        batchSize: options.batchSize ?? this.options.defaultConcurrency ?? 2,
        pollingIntervalSeconds: options.pollingIntervalSeconds ?? 1,
      },
      async (jobs) => {
        for (const job of jobs) {
          await handler(job);
        }
      }
    );
  }

  async cancelJob(jobType: PgBossJobType, jobId: string): Promise<void> {
    if (!this.boss) throw new Error('SocialScoutPgWorker is not started');
    await this.boss.cancel(jobType, jobId);
  }

  async getJobById(
    jobType: PgBossJobType,
    jobId: string
  ): Promise<JobWithMetadata<PgBossJobPayload> | null> {
    if (!this.boss) throw new Error('SocialScoutPgWorker is not started');
    return this.boss.getJobById<PgBossJobPayload>(jobType, jobId);
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.boss) {
      await this.boss.stop({ graceful: true, timeout: 10_000 });
      this.boss = null;
    }
    this.started = false;
    this.releaseSingleInstanceLock();
  }
}
