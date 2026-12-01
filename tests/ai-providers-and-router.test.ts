import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { createAppRuntime } from '@core/container';
import { safeRemoveDir } from './helpers';

const cleanupFns: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()!;
    await fn();
  }
});

function startMockServer(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => handler(req, body, res));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      const close = () => new Promise<void>((r) => server.close(() => r()));
      cleanupFns.push(close);
      resolve({ url: `http://127.0.0.1:${addr.port}`, close });
    });
  });
}

describe('AI Engine Adapters (FreeLLMAPI, Ollama) & Intelligence Router', () => {
  it('connects to FreeLLMAPI & Ollama, discovers models, routes with cache & fallback, and records usage', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-os-ai-test-'));
    cleanupFns.push(() => safeRemoveDir(dataDir));

    let freeLlmCalls = 0;
    let ollamaShouldFail = false;

    const freeLlmMock = await startMockServer((req, body, res) => {
      if (req.headers.authorization !== 'Bearer freellmapi-test-key-12345') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Invalid unified key' } }));
        return;
      }
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              { id: 'auto', name: 'FreeLLMAPI Auto Router' },
              { id: 'llama-3.3-70b-free', name: 'Llama 3.3 70B Free' },
            ],
          })
        );
        return;
      }
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        freeLlmCalls += 1;
        const parsed = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: parsed.model,
            choices: [
              {
                message: { content: '{"qualified":true,"reason":"Needs modern booking site"}' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 42, completion_tokens: 18, total_tokens: 60 },
          })
        );
        return;
      }
      res.writeHead(404).end();
    });

    const ollamaMock = await startMockServer((req, _body, res) => {
      if (ollamaShouldFail) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Local model overloaded' }));
        return;
      }
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'qwen2.5:3b' }] }));
        return;
      }
      if (req.url === '/api/chat') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'qwen2.5:3b',
            message: { content: 'Local Ollama concise summary' },
            prompt_eval_count: 25,
            eval_count: 10,
          })
        );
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
    cleanupFns.push(() => rt.shutdown());

    // 1. Configure FreeLLMAPI connection
    const freeConn = await rt.aiRegistry.createConnection({
      providerType: 'freellmapi',
      name: 'Local FreeLLMAPI Gateway',
      authMethod: 'api_key',
      apiKey: 'freellmapi-test-key-12345',
      baseUrl: `${freeLlmMock.url}/v1`,
      enabled: true,
      requestTimeoutMs: 10000,
      maxOutputTokens: 512,
      dailyRequestBudget: 100,
      monthlyTokenBudget: 100000,
      allowPremiumRouting: false,
    });

    expect(freeConn.hasApiKey).toBe(true);
    expect(freeConn.apiKeyHint).toBe('free••••2345');

    const freeTest = await rt.aiRegistry.testConnection(freeConn.id);
    expect(freeTest.ok).toBe(true);
    expect(freeTest.status).toBe('ready');

    const refreshedFree = await rt.aiRegistry.getConnection(freeConn.id);
    expect(refreshedFree?.availableModels.length).toBe(2);
    expect(refreshedFree?.defaultModel).toBe('auto');

    // 2. Configure local Ollama connection
    const ollamaConn = await rt.aiRegistry.createConnection({
      providerType: 'ollama',
      name: 'Local Ollama',
      authMethod: 'none',
      baseUrl: ollamaMock.url,
      enabled: true,
      requestTimeoutMs: 10000,
      maxOutputTokens: 512,
      dailyRequestBudget: 500,
      monthlyTokenBudget: 500000,
      allowPremiumRouting: false,
    });
    const ollamaTest = await rt.aiRegistry.testConnection(ollamaConn.id);
    expect(ollamaTest.ok).toBe(true);

    // 3. Tier 1: Deterministic handler skips AI completely
    const det = await rt.aiRouter.route({
      category: 'business_classification',
      prompt: 'Classify salon',
      deterministicHandler: () => 'Salons',
    });
    expect(det.success).toBe(true);
    expect(det.resolvedVia).toBe('deterministic');
    expect(det.totalTokens).toBe(0);

    // 4. Tier 3: In economy mode, router prefers local Ollama over budget API
    const localRes = await rt.aiRouter.route({
      category: 'text_summarization',
      prompt: 'Summarize this salon profile',
      intelligenceMode: 'economy',
    });
    expect(localRes.success).toBe(true);
    expect(localRes.resolvedVia).toBe('local');
    expect(localRes.modelId).toBe('qwen2.5:3b');
    expect(localRes.totalTokens).toBe(35);

    // 5. Tier 2: Identical prompt returns from SQLite cache (0 tokens!)
    const cachedRes = await rt.aiRouter.route({
      category: 'text_summarization',
      prompt: 'Summarize this salon profile',
    });
    expect(cachedRes.success).toBe(true);
    expect(cachedRes.resolvedVia).toBe('cache');
    expect(cachedRes.totalTokens).toBe(0);

    // 6. Automatic Fallback: When Ollama fails, router seamlessly falls back to FreeLLMAPI!
    ollamaShouldFail = true;
    const fallbackRes = await rt.aiRouter.route({
      category: 'lead_qualification',
      prompt: 'Evaluate Acme Salon in Austin',
      requireStructuredJson: true,
    });
    expect(fallbackRes.success).toBe(true);
    expect(fallbackRes.resolvedVia).toBe('budget_api');
    expect(fallbackRes.connectionId).toBe(freeConn.id);
    expect(fallbackRes.totalTokens).toBe(60);
    expect((fallbackRes.structuredData as { qualified: boolean }).qualified).toBe(true);
    expect(freeLlmCalls).toBe(1);

    // 7. Verify persistent AI usage summary recorded tokens & cache hit
    const usage = await rt.aiUsage.getSummary();
    expect(usage.todayTokens).toBe(95); // 35 (Ollama) + 60 (FreeLLMAPI)
    expect(usage.cacheHits).toBe(1);
    expect(usage.todayRequests).toBeGreaterThanOrEqual(2);
  });
});
