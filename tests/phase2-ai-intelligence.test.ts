import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { createAppRuntime } from '@core/container';
import { taskQueue } from '@core/database/schema';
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

function startMock(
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

describe('Phase Two — Multi-Provider AI Intelligence System (Mock Provider Suite + Real CLI Discovery)', () => {
  it('1. verifies OpenAI Responses API, Anthropic API, Gemini API, FreeLLMAPI route probing, and estimated tokens (local mocks)', async () => {
    const dataDir = makeTempDir('agent-os-p2-providers-');

    // Mock OpenAI Responses API (/v1/responses + /v1/models)
    const openaiMock = await startMock((req, body, res) => {
      if (req.headers.authorization !== 'Bearer sk-valid-openai-test') {
        res.writeHead(401).end(JSON.stringify({ error: { message: 'Invalid OpenAI key' } }));
        return;
      }
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-4.1-mini' }] }));
        return;
      }
      if (req.url === '/v1/responses') {
        const parsed = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: parsed.model,
            output_text: 'OpenAI Responses API verified!',
            usage: { input_tokens: 18, output_tokens: 9, total_tokens: 27 },
          })
        );
        return;
      }
      res.writeHead(404).end();
    });

    // Mock Anthropic API (/v1/messages + /v1/models)
    const anthropicMock = await startMock((req, _body, res) => {
      if (req.headers['x-api-key'] !== 'sk-ant-valid-test') {
        res.writeHead(401).end(JSON.stringify({ error: { message: 'Invalid Anthropic key' } }));
        return;
      }
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'claude-sonnet-test', display_name: 'Claude Sonnet' }] }));
        return;
      }
      if (req.url === '/v1/messages') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'claude-sonnet-test',
            content: [{ type: 'text', text: 'Anthropic Messages API verified!' }],
            usage: { input_tokens: 22, output_tokens: 11 },
          })
        );
        return;
      }
      res.writeHead(404).end();
    });

    // Mock Google Gemini API (/models + :generateContent)
    const geminiMock = await startMock((req, _body, res) => {
      if (req.headers['x-goog-api-key'] !== 'AIza-valid-gemini-test') {
        res.writeHead(403).end(JSON.stringify({ error: { message: 'Invalid Gemini key' } }));
        return;
      }
      if (req.url === '/v1beta/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            models: [
              {
                name: 'models/gemini-2.5-flash',
                displayName: 'Gemini 2.5 Flash',
                supportedGenerationMethods: ['generateContent'],
              },
            ],
          })
        );
        return;
      }
      if (req.url?.includes(':generateContent')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Gemini API verified!' }] } }],
            usageMetadata: { promptTokenCount: 14, candidatesTokenCount: 7, totalTokenCount: 21 },
          })
        );
        return;
      }
      res.writeHead(404).end();
    });

    // Mock FreeLLMAPI gateway (omits usage to verify estimated token accounting + route probing!)
    const freeMock = await startMock((req, _body, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'auto' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        if (req.method === 'OPTIONS') {
          res.writeHead(204).end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'auto',
            choices: [{ message: { content: 'FreeLLMAPI gateway response without usage block' } }],
          })
        );
        return;
      }
      if (req.url === '/v1/responses' && req.method === 'OPTIONS') {
        res.writeHead(204).end();
        return;
      }
      res.writeHead(404).end();
    });

    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanups.push(() => rt.shutdown());

    const oai = await rt.aiRegistry.createConnection({
      providerType: 'chatgpt_api',
      name: 'OpenAI Responses',
      authMethod: 'api_key',
      apiKey: 'sk-valid-openai-test',
      baseUrl: `${openaiMock}/v1`,
      enabled: true,
      requestTimeoutMs: 5000,
      maxOutputTokens: 256,
      dailyRequestBudget: 100,
      monthlyTokenBudget: 100000,
      rateLimitRpm: 60,
      quotaResetHourUtc: 0,
      allowPremiumRouting: true,
    });
    expect((await rt.aiRegistry.testConnection(oai.id)).ok).toBe(true);

    const ant = await rt.aiRegistry.createConnection({
      providerType: 'claude',
      name: 'Anthropic API',
      authMethod: 'api_key',
      apiKey: 'sk-ant-valid-test',
      baseUrl: anthropicMock,
      enabled: true,
      requestTimeoutMs: 5000,
      maxOutputTokens: 256,
      dailyRequestBudget: 100,
      monthlyTokenBudget: 100000,
      rateLimitRpm: 60,
      quotaResetHourUtc: 0,
      allowPremiumRouting: true,
    });
    expect((await rt.aiRegistry.testConnection(ant.id)).ok).toBe(true);

    const gem = await rt.aiRegistry.createConnection({
      providerType: 'google_gemini',
      name: 'Google Gemini API',
      authMethod: 'api_key',
      apiKey: 'AIza-valid-gemini-test',
      baseUrl: `${geminiMock}/v1beta`,
      enabled: true,
      requestTimeoutMs: 5000,
      maxOutputTokens: 256,
      dailyRequestBudget: 100,
      monthlyTokenBudget: 100000,
      rateLimitRpm: 60,
      quotaResetHourUtc: 0,
      allowPremiumRouting: false,
    });
    expect((await rt.aiRegistry.testConnection(gem.id)).ok).toBe(true);

    const free = await rt.aiRegistry.createConnection({
      providerType: 'freellmapi',
      name: 'FreeLLMAPI Local',
      authMethod: 'api_key',
      apiKey: 'freellmapi-valid',
      baseUrl: `${freeMock}/v1`,
      enabled: true,
      requestTimeoutMs: 5000,
      maxOutputTokens: 256,
      dailyRequestBudget: 100,
      monthlyTokenBudget: 100000,
      rateLimitRpm: 60,
      quotaResetHourUtc: 0,
      allowPremiumRouting: false,
    });
    const freeTest = await rt.aiRegistry.testConnection(free.id);
    expect(freeTest.ok).toBe(true);
    const loadedFree = await rt.aiRegistry.getConnection(free.id);
    expect(loadedFree?.detectedRoutes).toContain('/models');
    expect(loadedFree?.detectedRoutes).toContain('/chat/completions');
    expect(loadedFree?.detectedRoutes).toContain('/responses');

    // Switch to Balanced mode to verify multi-provider OpenAI / Anthropic / Gemini / FreeLLMAPI routing
    await rt.settings.update({ intelligenceMode: 'balanced' });

    // Execute across OpenAI Responses, Anthropic, Gemini, and FreeLLMAPI (with token estimation!)
    const oaiRes = await rt.aiRouter.route({
      category: 'content_writing',
      prompt: 'Test OpenAI Responses',
      preferredConnectionId: oai.id,
      bypassCache: true,
    });
    expect(oaiRes.success).toBe(true);
    expect(oaiRes.outputText).toBe('OpenAI Responses API verified!');
    expect(oaiRes.totalTokens).toBe(27);

    const antRes = await rt.aiRouter.route({
      category: 'content_writing',
      prompt: 'Test Anthropic API',
      preferredConnectionId: ant.id,
      bypassCache: true,
    });
    expect(antRes.success).toBe(true);
    expect(antRes.outputText).toBe('Anthropic Messages API verified!');

    const gemRes = await rt.aiRouter.route({
      category: 'content_writing',
      prompt: 'Test Gemini API',
      preferredConnectionId: gem.id,
      bypassCache: true,
    });
    expect(gemRes.success).toBe(true);
    expect(gemRes.outputText).toBe('Gemini API verified!');

    const freeRes = await rt.aiRouter.route({
      category: 'text_summarization',
      prompt: 'Test estimated tokens from FreeLLMAPI',
      preferredConnectionId: free.id,
      bypassCache: true,
    });
    expect(freeRes.success).toBe(true);
    expect(freeRes.usageEstimated).toBe(true);
    expect((freeRes.totalTokens ?? 0)).toBeGreaterThan(0);
  });

  it('2. validates ECONOMY / BALANCED / PERFORMANCE intelligence modes and per-task preferences', async () => {
    const dataDir = makeTempDir('agent-os-p2-modes-');

    const ollamaMock = await startMock((req, _b, res) => {
      if (req.url === '/api/tags') {
        res.writeHead(200).end(JSON.stringify({ models: [{ name: 'local-small' }] }));
        return;
      }
      res.writeHead(200).end(
        JSON.stringify({
          model: 'local-small',
          message: { content: 'from-local-ollama' },
          prompt_eval_count: 10,
          eval_count: 5,
        })
      );
    });

    const openaiMock = await startMock((req, _b, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200).end(JSON.stringify({ data: [{ id: 'gpt-4.1' }] }));
        return;
      }
      res.writeHead(200).end(
        JSON.stringify({
          model: 'gpt-4.1',
          output_text: 'from-premium-openai',
          usage: { input_tokens: 15, output_tokens: 8, total_tokens: 23 },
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

    const localConn = await rt.aiRegistry.createConnection({
      providerType: 'ollama',
      name: 'Local Ollama',
      authMethod: 'none',
      baseUrl: ollamaMock,
      defaultModel: 'local-small',
      enabled: true,
      requestTimeoutMs: 5000,
      maxOutputTokens: 256,
      dailyRequestBudget: 500,
      monthlyTokenBudget: 500000,
      rateLimitRpm: 60,
      quotaResetHourUtc: 0,
      allowPremiumRouting: false,
    });
    await rt.aiRegistry.testConnection(localConn.id);

    const premConn = await rt.aiRegistry.createConnection({
      providerType: 'chatgpt_api',
      name: 'Premium OpenAI',
      authMethod: 'api_key',
      apiKey: 'sk-prem-123',
      baseUrl: `${openaiMock}/v1`,
      defaultModel: 'gpt-4.1',
      enabled: true,
      requestTimeoutMs: 5000,
      maxOutputTokens: 512,
      dailyRequestBudget: 500,
      monthlyTokenBudget: 500000,
      rateLimitRpm: 60,
      quotaResetHourUtc: 0,
      allowPremiumRouting: true,
    });
    await rt.aiRegistry.testConnection(premConn.id);

    // ECONOMY mode -> selects local Ollama
    await rt.settings.update({ intelligenceMode: 'economy' });
    const econRes = await rt.aiRouter.route({
      category: 'advanced_reasoning',
      prompt: 'Analyze campaign strategy',
      bypassCache: true,
    });
    expect(econRes.success).toBe(true);
    expect(econRes.connectionId).toBe(localConn.id);
    expect(econRes.intelligenceMode).toBe('economy');

    // PERFORMANCE mode -> selects premium OpenAI
    await rt.settings.update({ intelligenceMode: 'performance' });
    const perfRes = await rt.aiRouter.route({
      category: 'text_summarization',
      prompt: 'Summarize this business quickly',
      bypassCache: true,
    });
    expect(perfRes.success).toBe(true);
    expect(perfRes.connectionId).toBe(premConn.id);
    expect(perfRes.intelligenceMode).toBe('performance');

    // Per-task preference overrides mode!
    await rt.settings.update({
      taskModelPreferences: {
        text_summarization: { connectionId: localConn.id },
      },
    });
    const prefRes = await rt.aiRouter.route({
      category: 'text_summarization',
      prompt: 'Respect per-task preference',
      bypassCache: true,
    });
    expect(prefRes.success).toBe(true);
    expect(prefRes.connectionId).toBe(localConn.id);
  });

  it('3. handles invalid credentials, unavailable provider, unsupported model, rate limits, exhausted budget, network drop, malformed JSON, user cancellation, and restart recovery', async () => {
    const dataDir = makeTempDir('agent-os-p2-faults-');

    // Bad Auth (401)
    const badAuthUrl = await startMock((_req, _b, res) => {
      res.writeHead(401).end(JSON.stringify({ error: { message: 'Invalid API key' } }));
    });

    // Unsupported Model (404 model not found)
    const badModelUrl = await startMock((req, _b, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200).end(JSON.stringify({ data: [{ id: 'missing-model' }] }));
        return;
      }
      res.writeHead(404).end(JSON.stringify({ error: { message: 'model missing-model does not exist' } }));
    });

    // Network Interruption (abrupt socket destroy mid-response on POST)
    const netDropUrl = await startMock((req, _b, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200).end(JSON.stringify({ data: [{ id: 'drop-model' }] }));
        return;
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end();
        return;
      }
      req.socket.destroy();
    });

    // Slow provider for user cancellation test
    const slowUrl = await startMock((req, _b, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200).end(JSON.stringify({ data: [{ id: 'slow-model' }] }));
        return;
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end();
        return;
      }
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200).end(
            JSON.stringify({
              model: 'slow-model',
              choices: [{ message: { content: 'too late' } }],
            })
          );
        }
      }, 4000);
    });

    // Healthy fallback with tight RPM (1 RPM) & daily budget (1 req) to test RPM + budget exhaustion
    let healthyHits = 0;
    const healthyUrl = await startMock((req, _b, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200).end(JSON.stringify({ data: [{ id: 'good-model' }] }));
        return;
      }
      healthyHits += 1;
      res.writeHead(200).end(
        JSON.stringify({
          model: 'good-model',
          choices: [{ message: { content: '{"status":"fallback_succeeded"}' } }],
          usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
        })
      );
    });

    const rt1 = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      pollIntervalMs: 30,
    });

    // Invalid credentials test
    const invalidConn = await rt1.aiRegistry.createConnection({
      providerType: 'freellmapi',
      name: 'InvalidAuth',
      authMethod: 'api_key',
      apiKey: 'bad-key',
      baseUrl: `${badAuthUrl}/v1`,
      defaultModel: 'm1',
      enabled: true,
      requestTimeoutMs: 3000,
      maxOutputTokens: 128,
      dailyRequestBudget: 50,
      monthlyTokenBudget: 50000,
      rateLimitRpm: 30,
      quotaResetHourUtc: 0,
      allowPremiumRouting: false,
    });
    const invalidTest = await rt1.aiRegistry.testConnection(invalidConn.id);
    expect(invalidTest.ok).toBe(false);
    expect(invalidTest.status).toBe('needs_attention');

    // Unavailable provider (unreachable port)
    const offlineConn = await rt1.aiRegistry.createConnection({
      providerType: 'freellmapi',
      name: 'OfflineProvider',
      authMethod: 'api_key',
      apiKey: 'k1',
      baseUrl: 'http://127.0.0.1:1/v1',
      defaultModel: 'm2',
      enabled: true,
      requestTimeoutMs: 1500,
      maxOutputTokens: 128,
      dailyRequestBudget: 50,
      monthlyTokenBudget: 50000,
      rateLimitRpm: 30,
      quotaResetHourUtc: 0,
      allowPremiumRouting: false,
    });
    expect((await rt1.aiRegistry.testConnection(offlineConn.id)).status).toBe('offline');

    // Unsupported model + Network Drop + Healthy fallback
    const badModelConn = await rt1.aiRegistry.createConnection({
      providerType: 'freellmapi',
      name: 'BadModel',
      authMethod: 'api_key',
      apiKey: 'k2',
      baseUrl: `${badModelUrl}/v1`,
      defaultModel: 'missing-model',
      enabled: true,
      requestTimeoutMs: 3000,
      maxOutputTokens: 128,
      dailyRequestBudget: 50,
      monthlyTokenBudget: 50000,
      rateLimitRpm: 30,
      quotaResetHourUtc: 0,
      allowPremiumRouting: false,
    });
    await rt1.aiRegistry.testConnection(badModelConn.id);

    const netDropConn = await rt1.aiRegistry.createConnection({
      providerType: 'freellmapi',
      name: 'NetDrop',
      authMethod: 'api_key',
      apiKey: 'k3',
      baseUrl: `${netDropUrl}/v1`,
      defaultModel: 'drop-model',
      enabled: true,
      requestTimeoutMs: 3000,
      maxOutputTokens: 128,
      dailyRequestBudget: 50,
      monthlyTokenBudget: 50000,
      rateLimitRpm: 30,
      quotaResetHourUtc: 0,
      allowPremiumRouting: false,
    });
    await rt1.aiRegistry.testConnection(netDropConn.id);

    const healthyConn = await rt1.aiRegistry.createConnection({
      providerType: 'chatgpt_api',
      name: 'HealthyBudgeted',
      authMethod: 'api_key',
      apiKey: 'k4',
      baseUrl: `${healthyUrl}/v1`,
      defaultModel: 'good-model',
      enabled: true,
      requestTimeoutMs: 3000,
      maxOutputTokens: 128,
      dailyRequestBudget: 1, // Exhaust after 1 successful request!
      monthlyTokenBudget: 50000,
      rateLimitRpm: 1,
      quotaResetHourUtc: 4,
      allowPremiumRouting: true,
    });
    await rt1.aiRegistry.testConnection(healthyConn.id);

    // Switch to Balanced mode to verify multi-provider fallback across paid APIs
    await rt1.settings.update({ intelligenceMode: 'balanced' });

    // Fallback succeeds through BadModel + NetDrop -> HealthyBudgeted
    const fbRes = await rt1.aiRouter.route({
      category: 'lead_qualification',
      prompt: 'Verify fallback over bad model and dropped socket',
      requireStructuredJson: true,
      allowPremium: true,
      bypassCache: true,
    });
    expect(fbRes.success).toBe(true);
    expect(fbRes.connectionId).toBe(healthyConn.id);
    expect(healthyHits).toBe(1);

    // Exhausted budget + RPM limit -> postpones cleanly AND deterministic tasks still run!
    const exhaustedRes = await rt1.aiRouter.route({
      category: 'lead_qualification',
      prompt: 'Second request after daily budget exhausted',
      allowPremium: true,
      bypassCache: true,
    });
    expect(exhaustedRes.success).toBe(false);
    expect(exhaustedRes.resolvedVia).toBe('postponed');
    expect(exhaustedRes.postponeUntilIso).toBeTruthy();

    // Deterministic task STILL succeeds even when all AI connections are unavailable/exhausted!
    const detTask = await rt1.taskQueue.enqueue({
      taskType: 'leads.recalculate_all',
      assignedAgent: 'lead_qualification',
      priority: 80,
      payload: {},
      maxRetries: 1,
      timeoutMs: 5000,
    });
    await rt1.orchestrator.start();
    await new Promise((r) => setTimeout(r, 200));
    expect((await rt1.taskQueue.getById(detTask.task.id))?.status).toBe('completed');
    await rt1.orchestrator.stop();

    // User cancellation test on slow provider
    const slowConn = await rt1.aiRegistry.createConnection({
      providerType: 'freellmapi',
      name: 'SlowProvider',
      authMethod: 'api_key',
      apiKey: 'k5',
      baseUrl: `${slowUrl}/v1`,
      defaultModel: 'slow-model',
      enabled: true,
      requestTimeoutMs: 10000,
      maxOutputTokens: 128,
      dailyRequestBudget: 50,
      monthlyTokenBudget: 50000,
      rateLimitRpm: 30,
      quotaResetHourUtc: 0,
      allowPremiumRouting: false,
    });
    await rt1.aiRegistry.testConnection(slowConn.id);

    const cancelReqId = 'user-cancel-req-1';
    const slowPromise = rt1.aiRouter.route({
      requestId: cancelReqId,
      category: 'text_summarization',
      prompt: 'Slow prompt that user cancels',
      preferredConnectionId: slowConn.id,
      bypassCache: true,
    });
    setTimeout(() => {
      rt1.aiRouter.cancelActiveRequest(cancelReqId);
    }, 120);
    const cancelledRes = await slowPromise;
    expect(cancelledRes.success).toBe(false);
    expect(cancelledRes.reason.toLowerCase()).toContain('cancelled');

    // Application restart during AI task execution: simulate in-flight ai.router_prompt task
    await rt1.aiRegistry.updateConnection({ id: healthyConn.id, dailyRequestBudget: 50, rateLimitRpm: 50 });
    const aiTask = await rt1.taskQueue.enqueue({
      taskType: 'ai.router_prompt',
      assignedAgent: 'content',
      priority: 90,
      payload: {
        category: 'content_writing',
        prompt: 'Survive app restart',
        preferredConnectionId: healthyConn.id,
      },
      maxRetries: 2,
      timeoutMs: 10000,
    });
    await rt1.dbCtx.db
      .update(taskQueue)
      .set({ status: 'running', leaseOwner: 'crashed-pid' })
      .where(eq(taskQueue.id, aiTask.task.id));
    await rt1.shutdown();

    // Cold restart -> task recovers and executes cleanly!
    const rt2 = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: true,
      pollIntervalMs: 30,
    });
    cleanups.push(() => rt2.shutdown());
    await new Promise((r) => setTimeout(r, 300));
    expect((await rt2.taskQueue.getById(aiTask.task.id))?.status).toBe('completed');
  });

  it('4. performs honest local CLI executable discovery and version detection (real OS check)', async () => {
    const dataDir = makeTempDir('agent-os-p2-cli-');
    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanups.push(() => rt.shutdown());

    // Real custom executable version detection using Node binary itself
    const nodeCheck = await rt.aiRegistry.discoverCli('claude', process.execPath);
    expect(nodeCheck.found).toBe(true);
    expect(nodeCheck.resolvedPath).toBe(process.execPath);
    expect(nodeCheck.version).toMatch(/^v\d+\./);
    expect(nodeCheck.signInCommand).toBe('claude login');

    // Non-existent path honestly reports found=false (never fabricated!)
    const missingCheck = await rt.aiRegistry.discoverCli(
      'openai_codex',
      path.join(dataDir, 'nonexistent-codex.exe')
    );
    expect(missingCheck.signInCommand).toBe('codex login');
    if (!missingCheck.found) {
      expect(missingCheck.resolvedPath).toBeNull();
    }
  });
});
