import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { createAppRuntime, type AppRuntime } from '../src/core/container';
import { resolveFreeLLMAPIGateway } from '../src/core/ai/auth/adapters/freellmapi-auth-adapter';
import { safeRemoveDir } from './helpers';

const cleanupDirs: string[] = [];
const cleanupRuntimes: AppRuntime[] = [];
const cleanupServers: http.Server[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  cleanupDirs.push(dir);
  return dir;
}

async function startMockGateway(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ url: string; server: http.Server; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  cleanupServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock FreeLLMAPI gateway');
  return {
    url: `http://127.0.0.1:${addr.port}`,
    server,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

afterEach(async () => {
  while (cleanupRuntimes.length > 0) {
    const rt = cleanupRuntimes.pop()!;
    await rt.shutdown().catch(() => {});
  }
  while (cleanupServers.length > 0) {
    const srv = cleanupServers.pop()!;
    srv.closeAllConnections?.();
    await new Promise<void>((r) => srv.close(() => r()));
  }
  while (cleanupDirs.length > 0) {
    await safeRemoveDir(cleanupDirs.pop()!);
  }
});

describe('FreeLLMAPI Desktop Integration & Intelligent Routing', () => {
  it('live OS verification: detects running FreeLLMAPI Desktop on 127.0.0.1:31415 without falsely marking ready', async () => {
    const dir = createTempDir('freellm-live-31415');
    const rt = await createAppRuntime({
      dataDir: dir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanupRuntimes.push(rt);

    const probe = await rt.aiAuth.checkAuthentication('freellmapi');
    const resolved = await resolveFreeLLMAPIGateway();

    console.log(
      JSON.stringify({
        liveFreeLLMAPIDesktopCheck: {
          installed: probe.runtime.installed,
          running: probe.runtime.running,
          resolvedPath: probe.runtime.resolvedPath,
          dashboardUrl: probe.runtime.dashboardUrl,
          authState: probe.authState,
          requiresKey: resolved.requiresKey,
        },
      })
    );

    if (resolved.reachable) {
      expect(probe.runtime.installed).toBe(true);
      expect(probe.runtime.running).toBe(true);
      expect(probe.authState).toBe('not_signed_in'); // Never marked ready before key verification!
      expect(probe.checks.accountAuthenticated).toBe(false);
    }
  }, 15_000);

  it('verifies unified key auth, dynamic models + auto routing, primary router priority, usage tracking, gateway shutdown & recovery', async () => {
    const dir = createTempDir('freellm-e2e');
    let gatewayUp = true;
    let lastRequestedModel = '';

    const gw = await startMockGateway((req, res) => {
      if (!gatewayUp) {
        req.socket.destroy();
        return;
      }

      if (req.url === '/v1/models') {
        if (req.headers.authorization !== 'Bearer flm-unified-key-2026') {
          res.statusCode = 401;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { message: 'Invalid API key', type: 'authentication_error' } }));
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            data: [
              { id: 'auto', object: 'model' },
              { id: 'auto:smart', object: 'model' },
              { id: 'auto:fast', object: 'model' },
              { id: 'llama-3.3-70b-versatile', object: 'model' },
            ],
          })
        );
        return;
      }

      if (req.url === '/api/health') {
        if (req.headers.authorization !== 'Bearer flm-unified-key-2026') {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: { message: 'Authentication required' } }));
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            status: 'ok',
            providersCount: 4,
            requestsToday: 18,
            tokensConsumed: 12450,
            successfulRequests: 17,
            failedRequests: 1,
            lastUsedModel: lastRequestedModel || 'auto',
          })
        );
        return;
      }

      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const parsed = JSON.parse(body) as { model?: string };
          lastRequestedModel = parsed.model || 'auto';
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('X-Routed-Via', 'groq/llama-3.3-70b-versatile');
          res.end(
            JSON.stringify({
              id: 'chatcmpl-flm-1',
              model: lastRequestedModel,
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: '{"category":"Salon","confidence":0.95}' },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 24, completion_tokens: 14, total_tokens: 38 },
            })
          );
        });
        return;
      }

      res.statusCode = 200;
      res.end('{}');
    });

    const rt = await createAppRuntime({
      dataDir: dir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanupRuntimes.push(rt);

    // 1. Custom gateway port detection works cleanly
    const detected = await resolveFreeLLMAPIGateway(`${gw.url}/v1`);
    expect(detected.reachable).toBe(true);
    expect(detected.requiresKey).toBe(true);
    expect(detected.baseUrl).toBe(`${gw.url}/v1`);

    // 2. Reject invalid unified key (never marks ready!)
    const conn = await rt.aiRegistry.createConnection({
      providerType: 'freellmapi',
      name: 'FreeLLMAPI Desktop',
      authMethod: 'api_key',
      apiKey: 'wrong-key',
      baseUrl: `${gw.url}/v1`,
      defaultModel: 'auto',
      enabled: true,
    });
    const badVerify = await rt.aiAuth.verifyConnection(conn.id);
    expect(badVerify.authState).toBe('auth_expired');
    expect(badVerify.checks.accountAuthenticated).toBe(false);

    // 3. Valid unified key -> authenticates, discovers models + auto strategies, and reads gateway stats
    await rt.aiRegistry.updateConnection({ id: conn.id, apiKey: 'flm-unified-key-2026' });
    const okVerify = await rt.aiAuth.verifyConnection(conn.id);
    expect(okVerify.authState).toBe('authenticated');
    expect(okVerify.checks.accountAuthenticated).toBe(true);
    expect(okVerify.modelsCount).toBe(4);
    expect(okVerify.usage?.source).toBe('provider_reported');
    expect(okVerify.usage?.lifetimeTokens).toBe(12450);

    const loaded = await rt.aiRegistry.getConnection(conn.id);
    expect(loaded?.status).toBe('ready');
    expect(loaded?.defaultModel).toBe('auto');
    expect(loaded?.availableModels[0].modelId).toBe('auto');
    expect(loaded?.availableModels.some((m) => m.modelId === 'auto:smart')).toBe(true);

    // 4. Deterministic handler runs with 0 AI tokens; AI classification routes to FreeLLMAPI (`auto`)
    const detRes = await rt.aiRouter.route({
      category: 'business_classification',
      prompt: 'Classify',
      deterministicHandler: () => 'Salon',
    });
    expect(detRes.resolvedVia).toBe('deterministic');
    expect(detRes.totalTokens).toBe(0);

    const routedRes = await rt.aiRouter.route({
      category: 'business_classification',
      prompt: 'Classify "Glow Studio"',
      requireStructuredJson: true,
      bypassCache: true,
    });
    expect(routedRes.success).toBe(true);
    expect(routedRes.connectionId).toBe(conn.id);
    expect(routedRes.modelId).toBe('auto');
    expect(routedRes.totalTokens).toBe(38);
    expect(lastRequestedModel).toBe('auto');

    // 5. Usage recorded locally in SocialScout
    const usageSummary = await rt.aiUsage.getSummary();
    expect(usageSummary.todayRequests).toBeGreaterThanOrEqual(2);
    expect(usageSummary.todayTokens).toBe(38);

    // 6. Gateway shutdown -> graceful failure; recovery -> reconnects cleanly!
    gatewayUp = false;
    const downCheck = await rt.aiAuth.verifyConnection(conn.id);
    expect(downCheck.runtime.running).toBe(false);
    expect(downCheck.checks.accountAuthenticated).toBe(false);

    gatewayUp = true;
    const recoveredCheck = await rt.aiAuth.verifyConnection(conn.id);
    expect(recoveredCheck.runtime.running).toBe(true);
    expect(recoveredCheck.authState).toBe('authenticated');
    expect(recoveredCheck.checks.accountAuthenticated).toBe(true);
  }, 20_000);
});
