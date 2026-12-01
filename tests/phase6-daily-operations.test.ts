import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { createAppRuntime } from '@core/container';
import {
  DailyOperationsEngine,
  classifyAIProviderAvailability,
  classifySocialProviderAvailability,
  computeResourceBudget,
} from '@core/orchestrator/daily-operations-engine';
import type { ZernioAccountDTO } from '@shared/types';
import { safeRemoveDir } from './helpers';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function startServer(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanups.push(close);
  return { url: `http://127.0.0.1:${addr.port}`, close };
}

describe('Phase 06 — Autonomous Daily Operations, Recovery & Daily Reports', () => {
  it('verifies work sessions, breaks, provider states, resource budgets, restart recovery, End Day reports, Emergency Stop, and zero premium AI calls', async () => {
    let premiumCalls = 0;

    const freeServer = await startServer((req, _body, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'llama-3.3-70b-free' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'p6-summary',
            model: 'llama-3.3-70b-free',
            choices: [
              {
                message: {
                  role: 'assistant',
                  content:
                    'Today SocialScout discovered 18 businesses, qualified 3 unique local prospects, and prepared 4 genuine engagement drafts while preserving pending work.',
                },
              },
            ],
            usage: { prompt_tokens: 80, completion_tokens: 28, total_tokens: 108 },
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const trapPremium = await startServer((req, _body, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-4o' }] }));
        return;
      }
      premiumCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{}' } }] }));
    });

    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socialscout-p6-'));
    cleanups.push(() => safeRemoveDir(dataDir));

    let rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });

    const freeConn = await rt.aiRegistry.createConnection({
      providerType: 'freellmapi',
      name: 'FreeLLMAPI Desktop',
      authMethod: 'api_key',
      apiKey: 'p6-key',
      baseUrl: `${freeServer.url}/v1`,
      defaultModel: 'auto',
      enabled: true,
      requestTimeoutMs: 5000,
      maxOutputTokens: 256,
      dailyRequestBudget: 35000,
      monthlyTokenBudget: 2000000,
      rateLimitRpm: 60,
      quotaResetHourUtc: 0,
      allowPremiumRouting: false,
    });
    await rt.aiRegistry.testConnection(freeConn.id);

    const paidConn = await rt.aiRegistry.createConnection({
      providerType: 'chatgpt_api',
      name: 'Paid Trap',
      authMethod: 'api_key',
      apiKey: 'sk-trap',
      baseUrl: `${trapPremium.url}/v1`,
      defaultModel: 'gpt-4o',
      enabled: true,
      requestTimeoutMs: 5000,
      maxOutputTokens: 256,
      dailyRequestBudget: 100,
      monthlyTokenBudget: 100000,
      rateLimitRpm: 60,
      quotaResetHourUtc: 0,
      allowPremiumRouting: true,
    });
    await rt.aiRegistry.testConnection(paidConn.id);

    // 1. Verify all 8 canonical provider availability classifications
    const baseConn = (await rt.aiRegistry.listConnections()).find((c) => c.id === freeConn.id)!;
    expect(classifyAIProviderAvailability(baseConn).state).toBe('ready');
    expect(classifyAIProviderAvailability({ ...baseConn, enabled: false }).state).toBe('disconnected');
    expect(classifyAIProviderAvailability({ ...baseConn, status: 'rate_limited' }).state).toBe('rate_limited');
    expect(classifyAIProviderAvailability({ ...baseConn, status: 'quota_exhausted' }).state).toBe(
      'no_eligible_free_models'
    );
    expect(classifyAIProviderAvailability({ ...baseConn, authState: 'auth_expired' }).state).toBe(
      'authentication_expired'
    );
    expect(classifyAIProviderAvailability({ ...baseConn, status: 'offline' }).state).toBe(
      'temporarily_unavailable'
    );
    expect(classifyAIProviderAvailability({ ...baseConn, status: 'needs_attention' }).state).toBe(
      'permanent_failure'
    );

    const socialMissingPerm: ZernioAccountDTO = {
      id: 'acc_1',
      profileId: 'p1',
      platform: 'instagram',
      username: 'janidudevstudio',
      displayName: 'Studio',
      profilePictureUrl: null,
      isActive: true,
      health: 'missing_permissions',
      healthDetails: {
        rawStatus: 'missing_permissions',
        tokenValid: true,
        tokenExpiresAt: null,
        tokenExpiresIn: null,
        needsRefresh: false,
        canPost: false,
        canFetchAnalytics: false,
        missingPermissions: ['instagram_content_publish'],
        issues: [],
        recommendations: [],
        checkedAt: new Date().toISOString(),
      },
      tokenExpiresAt: null,
      grantedPermissions: [],
    };
    expect(classifySocialProviderAvailability(socialMissingPerm).state).toBe('permission_missing');

    // 2. Hardware-aware resource budget guardrails (i5 8th-gen / 16GB RAM)
    expect(
      computeResourceBudget({
        rssMb: 280,
        heapUsedMb: 120,
        heapTotalMb: 200,
        systemFreeMb: 8000,
        systemTotalMb: 16000,
        memoryPressure: 'normal',
        eventLoopLagMs: 4,
        networkOnline: true,
        checkedAt: new Date().toISOString(),
      }).maxWorkerConcurrency
    ).toBe(2);
    const critBudget = computeResourceBudget({
      rssMb: 1300,
      heapUsedMb: 900,
      heapTotalMb: 1024,
      systemFreeMb: 2000,
      systemTotalMb: 16000,
      memoryPressure: 'critical',
      eventLoopLagMs: 180,
      networkOnline: true,
      checkedAt: new Date().toISOString(),
    });
    expect(critBudget.maxWorkerConcurrency).toBe(1);
    expect(critBudget.allowHeadlessBrowser).toBe(false);

    // 3. Start Work preflight validation (blocks without DB health or active campaign)
    let ops = new DailyOperationsEngine(
      rt.agentMemory,
      rt.orchestrator,
      rt.taskQueue,
      rt.aiRouter,
      rt.resourceMonitor,
      rt.logger
    );

    const blockedDb = await ops.startWork({
      databaseHealthy: false,
      activeCampaignCount: 1,
      aiConnections: [baseConn],
    });
    expect(blockedDb.started).toBe(false);

    const blockedCampaign = await ops.startWork({
      databaseHealthy: true,
      activeCampaignCount: 0,
      aiConnections: [baseConn],
    });
    expect(blockedCampaign.started).toBe(false);

    // Valid Start Work (default 8-hour session, 30 IG + 30 TikTok targets)
    const started = await ops.startWork({
      databaseHealthy: true,
      activeCampaignCount: 1,
      aiConnections: [baseConn],
    });
    expect(started.started).toBe(true);
    expect(started.snapshot.state).toBe('running');
    expect(started.snapshot.targets.sessionDurationMinutes).toBe(480);
    expect(started.snapshot.targets.instagramQualifiedTarget).toBe(30);
    expect(started.snapshot.targets.tiktokQualifiedTarget).toBe(30);
    expect(rt.orchestrator.getMode()).toBe('running');

    // Enqueue a pending task so we can verify persistence across Pause, Break, Restart, and End Day
    await rt.taskQueue.enqueue({
      assignedAgent: 'business_discovery',
      taskType: 'daily_discovery_batch',
      priority: 50,
      maxRetries: 2,
      timeoutMs: 30000,
      payload: { campaignId: 'camp_salons' },
      idempotencyKey: 'p6-batch-1',
    });

    // Record real progress: 1 business on BOTH IG + TikTok counts as 1 unique business + 1 IG + 1 TikTok
    await ops.recordProgress({
      businessesDiscovered: 18,
      qualifiedBusinessId: 'biz_1',
      instagramLeadCount: 1,
      tiktokLeadCount: 1,
      websiteChecksCompleted: 12,
      postsSelected: 4,
      engagementDraftsPrepared: 4,
      userApprovals: 2,
      confirmedInteractions: 1,
      aiRequests: 6,
      aiTokens: 920,
    });
    await ops.recordProgress({
      qualifiedBusinessId: 'biz_2',
      instagramLeadCount: 1,
      rejectedCandidates: 7,
    });
    await ops.recordProgress({
      qualifiedBusinessId: 'biz_3',
      instagramLeadCount: 1,
      publishedContent: 1,
      incomingResponses: 1,
      interestedProspects: 1,
    });

    // 4. Pause & Resume
    const paused = await ops.pauseWork();
    expect(paused.state).toBe('paused');
    expect(rt.orchestrator.getMode()).toBe('paused');

    const resumed = await ops.resumeWork();
    expect(resumed.state).toBe('running');
    expect(rt.orchestrator.getMode()).toBe('running');

    // 5. Scheduled Break & Auto-Resume on tick() + Internet interruption probe
    let onlineFlag = false;
    rt.resourceMonitor.setProbes({ networkProbe: async () => onlineFlag });
    const onBreak = await ops.takeBreak(15);
    expect(onBreak.state).toBe('on_break');
    expect(onBreak.breakEndsAt).toBeTruthy();

    const duringBreak = await ops.tick(Date.now() + 5 * 60 * 1000);
    expect(duringBreak.autoResumedFromBreak).toBe(false);
    expect((await rt.resourceMonitor.sample()).networkOnline).toBe(false);

    onlineFlag = true;
    const afterBreak = await ops.tick(Date.now() + 20 * 60 * 1000);
    expect(afterBreak.autoResumedFromBreak).toBe(true);
    expect(ops.getSnapshot().state).toBe('running');

    // 6. Application / Worker / Database Restart Persistence Verification
    await rt.shutdown();

    rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanups.push(() => rt.shutdown());

    ops = new DailyOperationsEngine(
      rt.agentMemory,
      rt.orchestrator,
      rt.taskQueue,
      rt.aiRouter,
      rt.resourceMonitor,
      rt.logger
    );
    const restored = await ops.restoreFromPersistence();
    expect(restored.state).toBe('running');
    expect(restored.counters.uniqueQualifiedBusinessIds).toHaveLength(3);
    expect(restored.counters.instagramLeadCount).toBe(3);
    expect(restored.counters.tiktokLeadCount).toBe(1);

    // Duplicate enqueue of same idempotencyKey after restart is prevented
    const dupRes = await rt.taskQueue.enqueue({
      assignedAgent: 'business_discovery',
      taskType: 'daily_discovery_batch',
      priority: 50,
      maxRetries: 2,
      timeoutMs: 30000,
      payload: { campaignId: 'camp_salons' },
      idempotencyKey: 'p6-batch-1',
    });
    expect(dupRes.deduplicated).toBe(true);

    // 7. End Day: stops acquisition, preserves pending jobs, allows scheduled publishing outside session, generates Daily Report
    const ended = await ops.endDay({ includeAiSummary: true });
    expect(ended.snapshot.state).toBe('ended');
    expect(rt.orchestrator.getMode()).toBe('stopped');
    expect(ops.isScheduledPublishingAllowedNow()).toBe(true);

    expect(ended.report.businessesDiscovered).toBe(18);
    expect(ended.report.uniqueQualifiedBusinesses).toBe(3);
    expect(ended.report.instagramLeadCount).toBe(3);
    expect(ended.report.tiktokLeadCount).toBe(1);
    expect(ended.report.rejectedCandidates).toBe(7);
    expect(ended.report.engagementDraftsPrepared).toBe(4);
    expect(ended.report.pendingWork).toBeGreaterThanOrEqual(1);
    expect(ended.report.targetShortfalls).toHaveLength(2);
    expect(ended.report.naturalLanguageSummary).toContain('SocialScout');

    // Export daily report in JSON, Markdown, and CSV
    expect(JSON.parse(ops.exportDailyReport(ended.report, 'json')).uniqueQualifiedBusinesses).toBe(3);
    expect(ops.exportDailyReport(ended.report, 'markdown')).toContain('SocialScout Daily Report');
    expect(ops.exportDailyReport(ended.report, 'csv')).toContain('uniqueQualifiedBusinesses');

    // 8. Emergency Stop: blocks all external side effects (including scheduled publishing) & documents non-reversibility honestly
    const em = await ops.emergencyStop();
    expect(em.state).toBe('emergency_stopped');
    expect(em.externalSideEffectsBlocked).toBe(true);
    expect(em.emergencyStopNote).toMatch(/cannot always be reversed/i);
    expect(ops.isScheduledPublishingAllowedNow()).toBe(false);
    expect(rt.orchestrator.getMode()).toBe('emergency_stopped');

    // Paid AI trap was NEVER called
    expect(premiumCalls).toBe(0);
  }, 30000);
});
