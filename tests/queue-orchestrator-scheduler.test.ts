import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { createAppRuntime } from '@core/container';
import { taskQueue } from '@core/database/schema';
import { safeRemoveDir } from './helpers';

const cleanupFns: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    await cleanupFns.pop()!();
  }
});

describe('Persistent Task Queue, Agent Orchestrator & Timezone Scheduler', () => {
  it('enforces priority, idempotency, pause/stop controls, and recovers tasks after restart', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-os-queue-test-'));
    cleanupFns.push(() => safeRemoveDir(dataDir));

    const rt1 = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      pollIntervalMs: 50,
    });

    // Idempotency prevents duplicate tasks
    const first = await rt1.taskQueue.enqueue({
      taskType: 'custom.echo',
      assignedAgent: 'system_supervisor',
      priority: 50,
      payload: { msg: 'hello' },
      maxRetries: 2,
      timeoutMs: 10000,
      idempotencyKey: 'unique-echo-1',
    });
    const dup = await rt1.taskQueue.enqueue({
      taskType: 'custom.echo',
      assignedAgent: 'system_supervisor',
      priority: 50,
      payload: { msg: 'hello' },
      maxRetries: 2,
      timeoutMs: 10000,
      idempotencyKey: 'unique-echo-1',
    });
    expect(first.deduplicated).toBe(false);
    expect(dup.deduplicated).toBe(true);
    expect(dup.task.id).toBe(first.task.id);

    // Pause keeps task pending while orchestrator is paused
    await rt1.orchestrator.pause();
    expect(rt1.orchestrator.getMode()).toBe('paused');
    await rt1.orchestrator.tick();
    const stillPending = await rt1.taskQueue.getById(first.task.id);
    expect(stillPending?.status).toBe('pending');

    // Simulate an interrupted running job left behind from a crash
    const crashed = await rt1.taskQueue.enqueue({
      taskType: 'analytics.daily_summary',
      assignedAgent: 'analytics',
      priority: 90,
      payload: {},
      maxRetries: 2,
      timeoutMs: 10000,
    });
    await rt1.dbCtx.db
      .update(taskQueue)
      .set({ status: 'running', leaseOwner: 'dead-worker-pid' })
      .where(eq(taskQueue.id, crashed.task.id));

    await rt1.shutdown();

    // Cold restart runtime: interrupted running task MUST recover and both tasks persist!
    const rt2 = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      pollIntervalMs: 50,
    });
    cleanupFns.push(() => rt2.shutdown());

    const recoveredTask = await rt2.taskQueue.getById(crashed.task.id);
    expect(recoveredTask?.status).toBe('pending');
    expect(recoveredTask?.retryCount).toBe(1);

    const executed: string[] = [];
    rt2.orchestrator.registerTaskHandler('custom.echo', async ({ task }) => {
      executed.push(String(task.payload.msg));
      return { status: 'completed', result: { echoed: task.payload.msg } };
    });

    await rt2.orchestrator.start();
    await new Promise((r) => setTimeout(r, 350));

    const doneEcho = await rt2.taskQueue.getById(first.task.id);
    const doneRecovered = await rt2.taskQueue.getById(crashed.task.id);
    expect(doneEcho?.status).toBe('completed');
    expect(doneRecovered?.status).toBe('completed');
    expect(executed).toEqual(['hello']);

    // Emergency Stop prevents new tasks from running
    await rt2.orchestrator.emergencyStop();
    expect(rt2.orchestrator.getMode()).toBe('emergency_stopped');
    const blockedTask = await rt2.taskQueue.enqueue({
      taskType: 'custom.echo',
      assignedAgent: 'system_supervisor',
      priority: 80,
      payload: { msg: 'blocked' },
      maxRetries: 1,
      timeoutMs: 5000,
    });
    await new Promise((r) => setTimeout(r, 150));
    expect((await rt2.taskQueue.getById(blockedTask.task.id))?.status).toBe('pending');
  });

  it('persists timezone-aware schedules and dispatches due jobs cleanly', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-os-sched-test-'));
    cleanupFns.push(() => safeRemoveDir(dataDir));

    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanupFns.push(() => rt.shutdown());

    const dueTime = new Date(Date.now() - 2_000).toISOString();
    const job = await rt.scheduler.create({
      name: 'Sydney One-Time Audit Sweep',
      jobType: 'leads.recalculate_all',
      agentType: 'lead_qualification',
      scheduleType: 'one_time',
      runAt: dueTime,
      timezone: 'Australia/Sydney',
      enabled: true,
      payload: { market: 'AU' },
    });

    expect(job.timezone).toBe('Australia/Sydney');
    const dispatched = await rt.scheduler.tick();
    expect(dispatched).toBeGreaterThanOrEqual(1);

    const tasks = await rt.taskQueue.list();
    expect(tasks.some((t) => t.taskType === 'leads.recalculate_all')).toBe(true);
  });
});
