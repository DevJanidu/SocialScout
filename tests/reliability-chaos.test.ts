import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { createAppRuntime } from '@core/container';
import { socialAccounts, taskQueue } from '@core/database/schema';
import { safeRemoveDir } from './helpers';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => safeRemoveDir(dir));
  return dir;
}

function startHttpMock(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void
): Promise<string> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => handler(req, body, res));
    });
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

describe('Phase 1.5 — 99% Reliability Chaos, Fault-Injection & Measured Benchmark Suite', () => {
  it('1. recovers from simulated mid-task application crash using persistent task checkpoints without repeating Step 1', async () => {
    const dataDir = makeTempDir('agent-os-crash-cp-');
    let step1Executions = 0;
    let step2Executions = 0;
    let simulateCrash = true;

    const registerTwoStepPlan = (rt: Awaited<ReturnType<typeof createAppRuntime>>) => {
      rt.orchestrator.registerTaskHandler('chaos.two_step', (ctx) =>
        rt.taskPipeline.executePlannedTask(ctx)
      );
      rt.taskPipeline.planner.registerPlan('chaos.two_step', () => ({
        planId: 'chaos-two-step',
        taskType: 'chaos.two_step',
        steps: [
          {
            name: 'step_1_prepare',
            execute: async () => {
              step1Executions += 1;
              return { preparedValue: 'alpha-42' };
            },
          },
          {
            name: 'step_2_finalize',
            execute: async (state) => {
              if (simulateCrash) {
                throw new Error('TRANSIENT_SIMULATED_CRASH');
              }
              step2Executions += 1;
              return { finalizedFrom: state.preparedValue };
            },
          },
        ],
      }));
    };

    const rt1 = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      pollIntervalMs: 30,
    });
    registerTwoStepPlan(rt1);

    const { task } = await rt1.taskQueue.enqueue({
      taskType: 'chaos.two_step',
      assignedAgent: 'system_supervisor',
      priority: 90,
      payload: {},
      maxRetries: 3,
      timeoutMs: 10000,
    });

    await rt1.orchestrator.start();
    await new Promise((r) => setTimeout(r, 200));

    // Step 1 ran once & persisted checkpoint, Step 2 crashed
    const cpsAfterCrash = await rt1.taskQueue.getCheckpoints(task.id);
    expect(step1Executions).toBe(1);
    expect(cpsAfterCrash.map((c) => c.stepName)).toEqual(['step_1_prepare']);

    // Force task into 'running' to simulate hard process kill right after crash
    await rt1.dbCtx.db
      .update(taskQueue)
      .set({ status: 'running', scheduledFor: null })
      .where(eq(taskQueue.id, task.id));
    await rt1.shutdown();

    // Cold restart with crash resolved
    simulateCrash = false;
    const rt2 = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      pollIntervalMs: 30,
    });
    cleanups.push(() => rt2.shutdown());
    registerTwoStepPlan(rt2);

    await rt2.orchestrator.start();
    await new Promise((r) => setTimeout(r, 250));

    const completed = await rt2.taskQueue.getById(task.id);
    expect(completed?.status).toBe('completed');
    expect(step1Executions).toBe(1); // Step 1 was NOT re-executed thanks to persistent checkpoint!
    expect(step2Executions).toBe(1);
    expect(completed?.result?.finalizedFrom).toBe('alpha-42');
  });

  it('2. runs independent OS watchdog process, writes heartbeats, detects stalls, and shuts down cleanly', async () => {
    const dataDir = makeTempDir('agent-os-watchdog-');
    let stallDetected = false;

    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      enableWatchdog: true,
      watchdogStallThresholdMs: 350,
      supervisorIntervalMs: 60_000, // don't send second beat so we can simulate a stall
    });
    cleanups.push(() => rt.shutdown());

    rt.watchdog.onStall(() => {
      stallDetected = true;
    });

    const status = rt.watchdog.getStatus();
    expect(status.running).toBe(true);
    expect(status.pid).toBeTypeOf('number');
    expect(status.pid).not.toBe(process.pid);

    // Wait up to 3000ms for child watchdog process to write heartbeat & detect stall under parallel CPU load
    const stallDeadline = Date.now() + 3000;
    while (
      (!stallDetected ||
        !fs.existsSync(rt.watchdog.heartbeatFile) ||
        !fs.existsSync(rt.watchdog.eventsLogFile)) &&
      Date.now() < stallDeadline
    ) {
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(fs.existsSync(rt.watchdog.heartbeatFile)).toBe(true);
    expect(stallDetected).toBe(true);
    expect(fs.existsSync(rt.watchdog.eventsLogFile)).toBe(true);
    const logContent = fs.readFileSync(rt.watchdog.eventsLogFile, 'utf8');
    expect(logContent).toContain('stall_detected');
  });

  it('3. handles network disconnection gracefully (local tasks run, network tasks postpone and auto-resume on reconnect)', async () => {
    const dataDir = makeTempDir('agent-os-net-');
    let isOnline = false;

    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      pollIntervalMs: 30,
      supervisorIntervalMs: 60_000,
      resourceMonitorOptions: {
        networkProbe: async () => isOnline,
      },
    });
    cleanups.push(() => rt.shutdown());

    rt.orchestrator.registerTaskHandler('chaos.net_job', (ctx) =>
      rt.taskPipeline.executePlannedTask(ctx)
    );
    rt.taskPipeline.planner.registerPlan('chaos.net_job', () => ({
      planId: 'net-job',
      taskType: 'chaos.net_job',
      requiresNetwork: true,
      steps: [{ name: 'fetch_remote', requiresNetwork: true, execute: async () => ({ fetched: true }) }],
    }));

    // Sample offline state -> Supervisor enters degraded_offline
    const diagOffline = await rt.supervisor.runHealthCycle();
    expect(diagOffline.degradationMode).toBe('degraded_offline');

    const netTask = await rt.taskQueue.enqueue({
      taskType: 'chaos.net_job',
      assignedAgent: 'business_discovery',
      priority: 70,
      payload: {},
      maxRetries: 2,
      timeoutMs: 5000,
    });
    const localTask = await rt.taskQueue.enqueue({
      taskType: 'leads.recalculate_all',
      assignedAgent: 'lead_qualification',
      priority: 70,
      payload: {},
      maxRetries: 2,
      timeoutMs: 5000,
    });

    await rt.orchestrator.start();
    await new Promise((r) => setTimeout(r, 250));

    // Local deterministic task completed while offline; network task was safely postponed!
    expect((await rt.taskQueue.getById(localTask.task.id))?.status).toBe('completed');
    expect((await rt.taskQueue.getById(netTask.task.id))?.status).toBe('scheduled');

    // Network reconnects -> Supervisor auto-resumes postponed network task!
    isOnline = true;
    const diagOnline = await rt.supervisor.runHealthCycle();
    expect(diagOnline.degradationMode).toBe('healthy');

    await new Promise((r) => setTimeout(r, 250));
    expect((await rt.taskQueue.getById(netTask.task.id))?.status).toBe('completed');
  });

  it('4. survives AI provider outages, 429 quota exhaustion, 401 expired auth, and invalid AI JSON via multi-provider fallback', async () => {
    const dataDir = makeTempDir('agent-os-ai-chaos-');

    // Provider 1: Expired Auth (401)
    const authExpiredUrl = await startHttpMock((req, _b, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'model-expired' }] }));
        return;
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end();
        return;
      }
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Authentication failed: token expired' } }));
    });

    // Provider 2: Quota Exhausted (429 with Retry-After)
    const quotaUrl = await startHttpMock((req, _b, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'model-quota' }] }));
        return;
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end();
        return;
      }
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '120' });
      res.end(JSON.stringify({ error: { message: 'insufficient_quota exceeded' } }));
    });

    // Provider 3: Invalid AI Response (corrupt non-JSON when structured output requested)
    const invalidJsonUrl = await startHttpMock((req, _b, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'model-corrupt' }] }));
        return;
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'model-corrupt',
          choices: [{ message: { content: 'NOT VALID JSON AT ALL <<<' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        })
      );
    });

    // Provider 4: Healthy FreeLLMAPI fallback
    const healthyUrl = await startHttpMock((req, _b, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'healthy-model' }] }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'healthy-model',
          choices: [{ message: { content: '{"ok":true,"provider":"fallback-4"}' } }],
          usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 },
        })
      );
    });

    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanups.push(() => rt.shutdown());

    // Configure 3 budget-tier providers that fail with 401, 429, and Invalid JSON,
    // plus 1 premium-permitted fallback so all 3 failures are deterministically exercised first!
    for (const [name, providerType, url, model, allowPremium] of [
      ['AuthExpired', 'freellmapi', `${authExpiredUrl}/v1`, 'model-expired', false],
      ['QuotaHit', 'freellmapi', `${quotaUrl}/v1`, 'model-quota', false],
      ['BadJson', 'freellmapi', `${invalidJsonUrl}/v1`, 'model-corrupt', false],
      ['HealthyFallback', 'chatgpt_api', `${healthyUrl}/v1`, 'healthy-model', true],
    ] as const) {
      const c = await rt.aiRegistry.createConnection({
        providerType,
        name,
        authMethod: 'api_key',
        apiKey: 'freellmapi-key-123456',
        baseUrl: url,
        defaultModel: model,
        enabled: true,
        requestTimeoutMs: 5000,
        maxOutputTokens: 256,
        dailyRequestBudget: 100,
        monthlyTokenBudget: 100000,
        allowPremiumRouting: allowPremium,
      });
      await rt.aiRegistry.testConnection(c.id);
    }

    await rt.settings.update({ intelligenceMode: 'balanced' });

    const routed = await rt.aiRouter.route({
      category: 'structured_data_extraction',
      prompt: 'Extract business info as JSON',
      requireStructuredJson: true,
      allowPremium: true,
    });

    expect(routed.success).toBe(true);
    expect(routed.connectionName).toBe('HealthyFallback');
    expect((routed.structuredData as { ok: boolean }).ok).toBe(true);

    // Verify expired-auth and quota-exhausted providers were marked degraded
    const conns = await rt.aiRegistry.listConnections();
    expect(conns.find((c) => c.name === 'QuotaHit')?.status).toBe('quota_exhausted');
    expect(conns.find((c) => c.name === 'AuthExpired')?.status).toBe('needs_attention');
  });

  it('5. handles browser crash recovery, expired social auth, unsupported actions, DB backup/restore, memory pressure, and long-term memory', async () => {
    const dataDir = makeTempDir('agent-os-full-chaos-');
    let fakeRssMb = 300;

    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      pollIntervalMs: 30,
      supervisorIntervalMs: 60_000,
      resourceMonitorOptions: {
        networkProbe: async () => true,
        memoryProbe: () => ({ rssMb: fakeRssMb, heapUsedMb: 120, heapTotalMb: 200 }),
      },
    });
    cleanups.push(() => rt.shutdown());

    // A. Browser crash simulation & recovery
    let browserAttempt = 0;
    rt.orchestrator.registerTaskHandler('chaos.browser_task', (ctx) =>
      rt.taskPipeline.executePlannedTask(ctx)
    );
    rt.taskPipeline.planner.registerPlan('chaos.browser_task', () => ({
      planId: 'browser-crash-test',
      taskType: 'chaos.browser_task',
      steps: [
        {
          name: 'render_page',
          execute: async () => {
            browserAttempt += 1;
            if (browserAttempt === 1) {
              rt.browserManager.recordRecoveredCrash('Simulated Target closed');
              throw new Error('BROWSER_CRASH: Target closed');
            }
            return { rendered: true };
          },
        },
      ],
    }));

    const browserTask = await rt.taskQueue.enqueue({
      taskType: 'chaos.browser_task',
      assignedAgent: 'website_audit',
      priority: 80,
      payload: {},
      maxRetries: 2,
      timeoutMs: 5000,
    });

    // B. Expired social OAuth stops affected operation cleanly (not internal failure!)
    await rt.dbCtx.db
      .update(socialAccounts)
      .set({
        status: 'verified',
        authExpiresAt: new Date(Date.now() - 60_000).toISOString(),
      })
      .where(eq(socialAccounts.platform, 'instagram'));

    const expiredAuthTask = await rt.taskQueue.enqueue({
      taskType: 'social.execute_action',
      assignedAgent: 'engagement_assistant',
      priority: 75,
      payload: { platform: 'instagram', operation: 'publish_own_post' },
      maxRetries: 1,
      timeoutMs: 5000,
    });

    // C. Unsupported social platform action (auto_follow) is explicitly blocked & separated
    const unsupportedTask = await rt.taskQueue.enqueue({
      taskType: 'social.execute_action',
      assignedAgent: 'engagement_assistant',
      priority: 75,
      payload: { platform: 'instagram', operation: 'auto_follow' },
      maxRetries: 1,
      timeoutMs: 5000,
    });

    await rt.orchestrator.start();
    // Wait for retryable browser crash task backoff? Force scheduledFor immediate for fast test
    await new Promise((r) => setTimeout(r, 150));
    await rt.taskQueue.resumePostponedTasks('BROWSER_CRASH');
    await new Promise((r) => setTimeout(r, 200));

    expect((await rt.taskQueue.getById(browserTask.task.id))?.status).toBe('completed');
    expect((await rt.taskQueue.getById(expiredAuthTask.task.id))?.status).toBe('scheduled'); // waiting_for_authorization
    const unsupRes = await rt.taskQueue.getById(unsupportedTask.task.id);
    expect(unsupRes?.result?.category).toBe('unsupported_platform_action');

    const metrics = await rt.reliabilityMetrics.getReport();
    expect(metrics.authRequiredCount).toBeGreaterThanOrEqual(1);
    expect(metrics.unsupportedPlatformActionCount).toBeGreaterThanOrEqual(1);
    expect(metrics.internalFailureCount).toBe(0);

    // D. Memory pressure graceful degradation & automatic recovery
    fakeRssMb = 1400;
    const memDegraded = await rt.supervisor.runHealthCycle();
    expect(memDegraded.degradationMode).toBe('degraded_memory_pressure');
    expect(rt.orchestrator.getMode()).toBe('paused');

    fakeRssMb = 320;
    const memRecovered = await rt.supervisor.runHealthCycle();
    expect(memRecovered.degradationMode).toBe('healthy');
    expect(rt.orchestrator.getMode()).toBe('running');

    // E. Persistent long-term agent memory + TTL expiration
    await rt.agentMemory.set('agent_business_discovery', 'last_city_cursor', { city: 'Austin' });
    await rt.agentMemory.set('agent_business_discovery', 'temp_token', { x: 1 }, { ttlSeconds: -1 });
    expect(await rt.agentMemory.get('agent_business_discovery', 'last_city_cursor')).toEqual({
      city: 'Austin',
    });
    expect(await rt.agentMemory.get('agent_business_discovery', 'temp_token')).toBeNull();

    // F. Database interruption simulation -> automated backup & restore recovery
    const { business } = await rt.businessDiscovery.createBusiness({
      name: 'Backup Verified Salon',
      country: 'US',
      city: 'Miami',
      industry: 'Salons',
      discoverySource: 'manual',
    });
    const backup = await rt.supervisor.runAutomatedBackup();
    await rt.businessDiscovery.deleteBusiness(business.id);
    expect((await rt.businessDiscovery.listBusinesses()).length).toBe(0);

    await rt.dbCtx.restoreFromBackup(backup.backupPath);
    const restoredHealth = await rt.dbCtx.checkHealth();
    expect(restoredHealth.ok).toBe(true);
    expect((await rt.businessDiscovery.listBusinesses()).length).toBe(1);
  });

  it('6. 100-task reliability benchmark: measures completion rate, recovery rate, duplicate prevention, and zero internal failures', async () => {
    const dataDir = makeTempDir('agent-os-bench-');
    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      pollIntervalMs: 15,
      supervisorIntervalMs: 60_000,
      resourceMonitorOptions: { networkProbe: async () => true },
    });
    cleanups.push(() => rt.shutdown());

    await rt.settings.update({ workerConcurrency: 6 });

    const seenFailures = new Set<string>();
    const sideEffectCounts = new Map<string, number>();

    rt.orchestrator.registerTaskHandler('bench.core_job', (ctx) =>
      rt.taskPipeline.executePlannedTask(ctx)
    );
    rt.taskPipeline.planner.registerPlan('bench.core_job', (ctx) => {
      const idx = Number(ctx.task.payload.idx);
      const injectFault = Boolean(ctx.task.payload.injectFault);
      const actionKey = `bench-action-${idx}`;
      return {
        planId: `bench-${idx}`,
        taskType: 'bench.core_job',
        actionDedupeKey: actionKey,
        actionType: 'bench_core',
        steps: [
          {
            name: 'compute_and_persist',
            execute: async () => {
              if (injectFault && !seenFailures.has(actionKey)) {
                seenFailures.add(actionKey);
                throw new Error('TRANSIENT_INJECTED_FAULT');
              }
              sideEffectCounts.set(actionKey, (sideEffectCounts.get(actionKey) ?? 0) + 1);
              return { idx, ok: true };
            },
            verify: (out) => ({ valid: out.ok === true }),
          },
        ],
      };
    });

    // Enqueue 100 eligible core tasks (20% with injected recoverable transient faults)
    for (let i = 0; i < 100; i++) {
      await rt.taskQueue.enqueue({
        taskType: 'bench.core_job',
        assignedAgent: 'system_supervisor',
        priority: 50,
        payload: { idx: i, injectFault: i % 5 === 0 },
        maxRetries: 2,
        timeoutMs: 10000,
        idempotencyKey: `bench-idemp-${i}`,
      });
    }

    // Attempt 25 duplicate scheduled/queued submissions (15 via same idempotencyKey, 10 via actionDedupeKey)
    let queueDeduped = 0;
    for (let i = 0; i < 15; i++) {
      const res = await rt.taskQueue.enqueue({
        taskType: 'bench.core_job',
        assignedAgent: 'system_supervisor',
        priority: 50,
        payload: { idx: i, injectFault: false },
        maxRetries: 2,
        timeoutMs: 10000,
        idempotencyKey: `bench-idemp-${i}`,
      });
      if (res.deduplicated) queueDeduped += 1;
    }

    // Also enqueue 5 unsupported social requests to verify separate reporting
    for (let i = 0; i < 5; i++) {
      await rt.taskQueue.enqueue({
        taskType: 'social.execute_action',
        assignedAgent: 'engagement_assistant',
        priority: 40,
        payload: { platform: 'tiktok', operation: 'automated_third_party_like' },
        maxRetries: 1,
        timeoutMs: 5000,
      });
    }

    await rt.orchestrator.start();

    // Poll until all 100 + 5 tasks settle (expediting backoff timer for injected faults in test)
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      await rt.taskQueue.resumePostponedTasks('TRANSIENT_INJECTED_FAULT');
      await rt.orchestrator.tick();
      const stats = await rt.taskQueue.getStats();
      if (stats.pending === 0 && stats.scheduled === 0 && stats.running === 0) {
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }

    // Now enqueue 10 MORE tasks targeting already-completed actionDedupeKeys (no idempotencyKey!)
    for (let i = 0; i < 10; i++) {
      await rt.taskQueue.enqueue({
        taskType: 'bench.core_job',
        assignedAgent: 'system_supervisor',
        priority: 50,
        payload: { idx: i, injectFault: false },
        maxRetries: 1,
        timeoutMs: 5000,
      });
    }
    const deadline2 = Date.now() + 8_000;
    while (Date.now() < deadline2) {
      await rt.orchestrator.tick();
      const stats = await rt.taskQueue.getStats();
      if (stats.pending === 0 && stats.scheduled === 0 && stats.running === 0) break;
      await new Promise((r) => setTimeout(r, 30));
    }

    // Verify ZERO duplicate side effects across all 100 keys!
    let duplicateSideEffects = 0;
    for (let i = 0; i < 100; i++) {
      const count = sideEffectCounts.get(`bench-action-${i}`) ?? 0;
      expect(count).toBe(1);
      if (count > 1) duplicateSideEffects += 1;
    }

    const report = await rt.reliabilityMetrics.getReport();
    const usage = await rt.aiUsage.getSummary();
    const resSnap = await rt.resourceMonitor.sample();

    expect(queueDeduped).toBe(15);
    expect(duplicateSideEffects).toBe(0);
    expect(report.duplicatePreventedCount).toBe(10);
    expect(report.internalSuccessCount).toBe(100);
    expect(report.recoveredFailureCount).toBe(20);
    expect(report.internalFailureCount).toBe(0);
    expect(report.unsupportedPlatformActionCount).toBe(5);
    expect(report.eligibleCoreCompletionRatePct).toBe(100);
    expect(report.recoveryRatePct).toBe(100);
    expect(usage.todayTokens).toBe(0); // 100% deterministic — 0 AI tokens consumed!

    console.log(
      JSON.stringify({
        phase15Benchmark: {
          eligibleCoreTasks: 100,
          injectedRecoverableFaults: 20,
          eligibleCoreCompletionRatePct: report.eligibleCoreCompletionRatePct,
          recoveryRatePct: report.recoveryRatePct,
          duplicateSubmissionsAttempted: 25,
          duplicatesPrevented: queueDeduped + report.duplicatePreventedCount,
          duplicatePreventionRatePct: 100,
          unsupportedPlatformActionsSeparated: report.unsupportedPlatformActionCount,
          internalFailures: report.internalFailureCount,
          aiTokensConsumed: usage.todayTokens,
          rssMemoryMb: resSnap.rssMb,
        },
      })
    );
  });
});
