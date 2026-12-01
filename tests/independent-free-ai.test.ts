import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { createAppRuntime } from '@core/container';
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

interface MockServerHandle {
  url: string;
  close: () => Promise<void>;
}

async function startMockServer(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void
): Promise<MockServerHandle> {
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
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanups.push(close);
  return { url: `http://127.0.0.1:${addr.port}`, close };
}

describe('Independent Free AI Operations — Mandatory Acceptance Suite', () => {
  it('runs the entire daily acquisition workflow on FreeLLMAPI alone in Free Only mode with zero premium calls', async () => {
    let freeCalls = 0;
    let premiumCalls = 0;
    let freeMode: 'ok' | 'server_error' | 'rate_limited' = 'ok';

    const freeServer = await startMockServer((req, body, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [{ id: 'auto' }, { id: 'llama-3.3-70b-free' }, { id: 'qwen-2.5-72b-free' }],
          })
        );
        return;
      }
      if (req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', providersCount: 4, requestsToday: freeCalls }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        freeCalls += 1;
        if (freeMode === 'server_error') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Simulated free model failure' } }));
          return;
        }
        if (freeMode === 'rate_limited') {
          res.writeHead(429, {
            'Content-Type': 'application/json',
            'Retry-After': '60',
          });
          res.end(JSON.stringify({ error: { message: 'Free provider rate limit reached' } }));
          return;
        }

        const parsed = JSON.parse(body || '{}') as {
          messages?: Array<{ role: string; content: string }>;
        };
        const userText = parsed.messages?.find((m) => m.role === 'user')?.content ?? '';

        let replyJson: unknown;
        if (userText.includes('viral_memes_12k')) {
          replyJson = {
            isGenuineBusiness: false,
            authenticityScore: 18,
            category: 'Entertainment / Meme Page',
            hasBusinessOperationsEvidence: false,
            promoteToLeads: false,
            reason: 'High follower count but no evidence of real local business operations.',
          };
        } else if (userText.includes('bright_fade_barbers')) {
          replyJson = {
            isGenuineBusiness: true,
            authenticityScore: 88,
            category: 'Salons',
            hasBusinessOperationsEvidence: true,
            promoteToLeads: true,
            reason: 'Active Austin barbershop posting client cuts, hours, and walk-in info without a website.',
          };
        } else if (userText.includes('Audit metrics:')) {
          replyJson = {
            summary: 'Site is missing HTTPS and online booking.',
            topOpportunities: ['Add SSL/HTTPS', 'Add mobile-friendly booking flow'],
            recommendedPitchAngle: 'Offer a fast mobile booking site to capture Instagram visitors.',
          };
        } else if (userText.includes('Draft comment for:')) {
          replyJson = {
            comment: 'Super clean fade work on that last cut—love the attention to detail!',
            relevanceScore: 92,
            safeToQueue: true,
            toneNote: 'Genuine and non-promotional',
          };
        } else {
          replyJson = {
            headline: 'Steady autonomous discovery on FreeLLMAPI',
            highlights: ['1 qualified local business promoted', 'Rejected candidates filtered cheaply'],
            recommendations: ['Review the engagement draft queue this afternoon'],
          };
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: `chatcmpl-free-${freeCalls}`,
            model: 'llama-3.3-70b-free',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify(replyJson) },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 110, completion_tokens: 55, total_tokens: 165 },
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    // Trap premium server: must NEVER receive a single inference call in free_only mode!
    const premiumTrapServer = await startMockServer((req, _body, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-4o' }] }));
        return;
      }
      premiumCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'should-never-happen',
          choices: [{ message: { role: 'assistant', content: '{"error":"premium called"}' } }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        })
      );
    });

    const dataDir = makeTempDir('socialscout-free-ai-');
    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });

    // 1. Default intelligence mode MUST be `free_only`
    const initialSettings = await rt.settings.getAll();
    expect(initialSettings.intelligenceMode).toBe('free_only');

    // Configure FreeLLMAPI (primary) + trap premium provider (even with allowPremiumRouting: true!)
    // Claude, Codex, and Antigravity are completely disconnected / absent.
    const freeConn = await rt.aiRegistry.createConnection({
      providerType: 'freellmapi',
      name: 'FreeLLMAPI Desktop',
      authMethod: 'api_key',
      apiKey: 'freellmapi-test-key',
      baseUrl: `${freeServer.url}/v1`,
      defaultModel: 'auto',
      enabled: true,
      requestTimeoutMs: 5000,
      maxOutputTokens: 512,
      dailyRequestBudget: 50,
      monthlyTokenBudget: 500_000,
      rateLimitRpm: 30,
      quotaResetHourUtc: 0,
      allowPremiumRouting: false,
    });
    expect((await rt.aiRegistry.testConnection(freeConn.id)).ok).toBe(true);

    const trapPremium = await rt.aiRegistry.createConnection({
      providerType: 'chatgpt_api',
      name: 'Paid OpenAI Trap',
      authMethod: 'api_key',
      apiKey: 'sk-trap-key',
      baseUrl: `${premiumTrapServer.url}/v1`,
      defaultModel: 'gpt-4o',
      enabled: true,
      requestTimeoutMs: 5000,
      maxOutputTokens: 512,
      dailyRequestBudget: 100,
      monthlyTokenBudget: 1_000_000,
      rateLimitRpm: 60,
      quotaResetHourUtc: 0,
      allowPremiumRouting: true,
    });
    expect((await rt.aiRegistry.testConnection(trapPremium.id)).ok).toBe(true);

    // Verify even an explicit `allowPremium: true` call is strictly blocked in `free_only` mode
    const directFree = await rt.aiRouter.route({
      category: 'business_classification',
      prompt: 'Classify local business',
      allowPremium: true,
      preferredConnectionId: trapPremium.id,
      bypassCache: true,
    });
    expect(directFree.success).toBe(true);
    expect(directFree.connectionId).toBe(freeConn.id);
    expect(premiumCalls).toBe(0);

    // 2. Deterministic pre-qualification rejections (0 AI tokens spent!)
    const callsBeforeDeterministic = freeCalls;
    const lowFollowers = await rt.autonomousQualifier.qualifyCandidate({
      handle: 'tiny_account',
      platform: 'instagram',
      displayName: 'Tiny Account',
      bio: 'Local bakery in Austin',
      country: 'US',
      city: 'Austin',
      followerCount: 42,
      recentPostCaptions: ['Fresh bread today'],
      lastPostDaysAgo: 2,
    });
    expect(lowFollowers.outcome).toBe('rejected_deterministic');

    const hasWebsite = await rt.autonomousQualifier.qualifyCandidate({
      handle: 'already_has_site',
      platform: 'instagram',
      displayName: 'Established Salon',
      bio: 'Book at https://establishedsalon.com',
      country: 'US',
      city: 'Miami',
      followerCount: 1500,
      recentPostCaptions: ['Summer balayage'],
      lastPostDaysAgo: 3,
    });
    expect(hasWebsite.outcome).toBe('rejected_deterministic');

    const wrongCountry = await rt.autonomousQualifier.qualifyCandidate({
      handle: 'outside_region',
      platform: 'tiktok',
      displayName: 'Paris Cafe',
      bio: 'Coffee in Paris',
      country: 'FR',
      city: 'Paris',
      followerCount: 900,
      recentPostCaptions: ['Croissants'],
      lastPostDaysAgo: 1,
    });
    expect(wrongCountry.outcome).toBe('rejected_deterministic');

    // Zero AI calls for deterministic rejections!
    expect(freeCalls).toBe(callsBeforeDeterministic);

    // Re-evaluating a rejected candidate hits minimal dedupe cache (0 AI tokens)
    const repeatReject = await rt.autonomousQualifier.qualifyCandidate({
      handle: 'tiny_account',
      platform: 'instagram',
      displayName: 'Tiny Account',
      bio: 'Local bakery in Austin',
      country: 'US',
      city: 'Austin',
      followerCount: 500, // even if changed, dedupe hash skips it
      recentPostCaptions: ['Fresh bread'],
      lastPostDaysAgo: 1,
    });
    expect(repeatReject.outcome).toBe('duplicate_skipped');
    expect(freeCalls).toBe(callsBeforeDeterministic);

    // 3. Follower count alone is NOT proof of authenticity (AI rejects 12k meme page)
    const fakeBiz = await rt.autonomousQualifier.qualifyCandidate({
      handle: 'viral_memes_12k',
      platform: 'instagram',
      displayName: 'Daily Viral Memes',
      bio: 'DM for promo | Austin TX',
      country: 'US',
      city: 'Austin',
      followerCount: 12000,
      recentPostCaptions: ['Funny cat video #22'],
      lastPostDaysAgo: 1,
    });
    expect(fakeBiz.outcome).toBe('rejected_ai');

    // 4. Genuine local business without website IS promoted to permanent Leads CRM
    const realBiz = await rt.autonomousQualifier.qualifyCandidate({
      handle: 'bright_fade_barbers',
      platform: 'instagram',
      displayName: 'Bright Fade Barbers',
      bio: 'Walk-ins welcome Tue-Sun 9am-7pm | South Austin',
      country: 'US',
      city: 'Austin',
      followerCount: 420,
      recentPostCaptions: ['Fresh skin fade before the weekend', 'Now open Sundays'],
      lastPostDaysAgo: 2,
    });
    expect(realBiz.outcome).toBe('promoted');
    expect(realBiz.business?.name).toBe('Bright Fade Barbers');

    // Only the 1 qualified business exists in the permanent Leads CRM (no rejected spam!)
    const leads = await rt.leadScorer.listLeads();
    expect(leads.length).toBe(1);
    expect(leads[0].businessName).toBe('Bright Fade Barbers');

    // 5. Website analysis (compact structured input) + caching (second call = 0 tokens)
    const web1 = await rt.freeIntelligence.analyzeWebsiteQuality({
      businessName: 'Bright Fade Barbers',
      industry: 'Salons',
      url: 'http://brightfade.example',
      isReachable: true,
      hasHttps: false,
      hasMobileViewport: false,
      hasBookingIndicator: false,
      brokenLinksCount: 2,
      loadMs: 4200,
    });
    expect(web1.ok).toBe(true);
    expect(web1.data?.topOpportunities.length).toBeGreaterThan(0);
    const callsAfterWeb1 = freeCalls;

    const web2 = await rt.freeIntelligence.analyzeWebsiteQuality({
      businessName: 'Bright Fade Barbers',
      industry: 'Salons',
      url: 'http://brightfade.example',
      isReachable: true,
      hasHttps: false,
      hasMobileViewport: false,
      hasBookingIndicator: false,
      brokenLinksCount: 2,
      loadMs: 4200,
    });
    expect(web2.ok).toBe(true);
    expect(web2.routed.resolvedVia).toBe('cache');
    expect(freeCalls).toBe(callsAfterWeb1); // 0 new API calls!

    // 6. Engagement drafting + daily summary on FreeLLMAPI
    const draftRes = await rt.freeIntelligence.draftGenuineEngagement({
      businessName: 'Bright Fade Barbers',
      industry: 'Salons',
      location: 'Austin, US',
      platform: 'instagram',
      postContext: 'Showcasing a crisp taper fade for a regular client',
    });
    expect(draftRes.ok).toBe(true);
    expect(draftRes.data?.safeToQueue).toBe(true);

    const summaryRes = await rt.freeIntelligence.generateDailySummary({
      businessesDiscovered: 1,
      qualifiedLeads: 1,
      rejectedCandidates: 4,
      auditsCompleted: 1,
      draftsQueued: 1,
      aiRequestsToday: freeCalls,
      cacheHits: 1,
    });
    expect(summaryRes.ok).toBe(true);
    expect(summaryRes.data?.headline).toContain('FreeLLMAPI');

    // 7. Fault Simulation: Free model failure (HTTP 500) — no silent switch to premium!
    freeMode = 'server_error';
    const failRes = await rt.aiRouter.route({
      category: 'content_analysis',
      prompt: 'Analyze post during free model error',
      bypassCache: true,
    });
    expect(failRes.success).toBe(false);
    expect(premiumCalls).toBe(0);

    // 8. Fault Simulation: Free provider rate limit (429 + Retry-After) — enters cooldown & postpones
    freeMode = 'rate_limited';
    const rlRes = await rt.aiRouter.route({
      category: 'content_analysis',
      prompt: 'Analyze post during rate limit',
      bypassCache: true,
    });
    expect(rlRes.success).toBe(false);
    expect(premiumCalls).toBe(0);

    // Subsequent call during cooldown immediately postpones without hitting network or premium
    const callsAtCooldown = freeCalls;
    const postponedRes = await rt.aiRouter.route({
      category: 'content_analysis',
      prompt: 'Analyze post while cooling down',
      bypassCache: true,
    });
    expect(postponedRes.resolvedVia).toBe('postponed');
    expect(freeCalls).toBe(callsAtCooldown);
    expect(premiumCalls).toBe(0);

    // 9. Fault Simulation: Gateway disconnection + deterministic task continues + AI task preserved
    await freeServer.close();
    const detEnq = await rt.taskQueue.enqueue({
      taskType: 'leads.recalculate_all',
      assignedAgent: 'lead_qualification',
      priority: 80,
      maxRetries: 2,
      timeoutMs: 10_000,
      payload: {},
    });
    const aiEnq = await rt.taskQueue.enqueue({
      taskType: 'discovery.qualify_candidate',
      assignedAgent: 'business_discovery',
      priority: 50,
      maxRetries: 2,
      timeoutMs: 10_000,
      payload: {
        candidate: {
          handle: 'offline_candidate_salon',
          platform: 'instagram',
          displayName: 'Offline Test Salon',
          bio: 'Hair & color in Sydney',
          country: 'AU',
          city: 'Sydney',
          followerCount: 350,
          recentPostCaptions: ['New color slot open'],
          lastPostDaysAgo: 3,
        },
      },
    });

    // Orchestrator pause & resume verification
    await rt.orchestrator.start();
    await rt.orchestrator.pause();
    expect(rt.orchestrator.getMode()).toBe('paused');
    await rt.orchestrator.start();
    expect(rt.orchestrator.getMode()).toBe('running');

    // Wait briefly for deterministic task to complete and AI task to postpone
    await new Promise((r) => setTimeout(r, 1500));
    const tasksAfter = await rt.taskQueue.list({ limit: 50 });
    const detAfter = tasksAfter.find((t) => t.id === detEnq.task.id);
    const aiAfter = tasksAfter.find((t) => t.id === aiEnq.task.id);
    expect(detAfter?.status).toBe('completed');
    expect(['scheduled', 'pending']).toContain(aiAfter?.status);
    expect(premiumCalls).toBe(0);

    // 10. Fault Simulation: Exhaustion of all free provider allowances (dailyRequestBudget = 1, already exceeded)
    await rt.aiRegistry.updateConnection({ id: freeConn.id, dailyRequestBudget: 1 });
    const exhaustedRes = await rt.aiRouter.route({
      category: 'comment_drafting',
      prompt: 'Draft comment when all free allowances are exhausted',
      bypassCache: true,
    });
    expect(exhaustedRes.success).toBe(false);
    expect(exhaustedRes.resolvedVia).toBe('postponed');
    expect(premiumCalls).toBe(0);

    // 11. Application restart persistence check
    await rt.shutdown();
    const rt2 = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanups.push(() => rt2.shutdown());

    const persistedSettings = await rt2.settings.getAll();
    expect(persistedSettings.intelligenceMode).toBe('free_only');

    const persistedLeads = await rt2.leadScorer.listLeads();
    expect(persistedLeads.length).toBe(1);
    expect(persistedLeads[0].businessName).toBe('Bright Fade Barbers');

    const persistedTasks = await rt2.taskQueue.list({ limit: 50 });
    const persistedPendingAi = persistedTasks.find((t) => t.id === aiEnq.task.id);
    expect(persistedPendingAi).toBeDefined();
    expect(['scheduled', 'pending']).toContain(persistedPendingAi?.status);

    // Rejected candidate cache survived restart (still skips with 0 AI tokens)
    const persistedSkip = await rt2.autonomousQualifier.qualifyCandidate({
      handle: 'viral_memes_12k',
      platform: 'instagram',
      displayName: 'Daily Viral Memes',
      bio: 'DM for promo',
      country: 'US',
      city: 'Austin',
      followerCount: 12000,
      recentPostCaptions: ['Meme'],
      lastPostDaysAgo: 1,
    });
    expect(persistedSkip.outcome).toBe('duplicate_skipped');

    const usageSummary = await rt2.aiUsage.getSummary();
    expect(usageSummary.cacheHits).toBeGreaterThanOrEqual(1);
    expect(usageSummary.todayRequests).toBeGreaterThan(0);

    // Absolute invariant: ZERO premium / paid AI calls across the entire suite
    expect(premiumCalls).toBe(0);
  });
});
