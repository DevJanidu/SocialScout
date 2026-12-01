import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, it, expect, afterEach } from 'vitest';
import { createAppRuntime, type AppRuntime } from '../src/core/container';
import { CodexAuthAdapter, parseCodexDevicePrompt } from '../src/core/ai/auth/adapters/codex-auth-adapter';
import { AntigravityAuthAdapter, extractAntigravityAuthUrl } from '../src/core/ai/auth/adapters/antigravity-auth-adapter';
import { CLAUDE_COMPLIANCE_POLICY_NOTE } from '../src/core/ai/auth/adapters/claude-auth-adapter';
import { canTransitionAuthState, isPendingAuthState } from '../src/core/ai/auth/state-machine';
import { aiConnections } from '../src/core/database/schema';
import { safeRemoveDir } from './helpers';

const cleanupDirs: string[] = [];
const cleanupRuntimes: AppRuntime[] = [];
const cleanupServers: http.Server[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  cleanupDirs.push(dir);
  return dir;
}

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

async function startMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ url: string; server: http.Server }> {
  const server = http.createServer(handler);
  cleanupServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock server');
  return { url: `http://127.0.0.1:${addr.port}`, server };
}

/**
 * Fake Codex CLI speaking exact `codex app-server --stdio` JSON-RPC 2.0 and `codex login --device-auth`.
 */
function createFakeCodexCli(dir: string, stateFile: string): string {
  const jsPath = path.join(dir, 'fake-codex.cjs');
  const script = `
const fs = require('node:fs');
const stateFile = ${JSON.stringify(stateFile)};
const args = process.argv.slice(2);

function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); }
  catch { return { signedIn: false, email: null, plan: 'plus', expired: false, usageLimited: false, hangLogin: false }; }
}
function writeState(patch) {
  const cur = readState();
  fs.writeFileSync(stateFile, JSON.stringify({ ...cur, ...patch }));
}

if (args.includes('--version')) {
  console.log('codex-cli 0.172.0-mock');
  process.exit(0);
}

if (args[0] === 'logout') {
  writeState({ signedIn: false, email: null });
  process.exit(0);
}

if (args[0] === 'login' && args.includes('--device-auth')) {
  const st = readState();
  console.log('To sign in, open:');
  console.log('https://auth.openai.com/codex/device');
  console.log('ABCD-9876');
  if (st.hangLogin) {
    setInterval(() => {}, 60000);
  } else {
    setTimeout(() => {
      writeState({ signedIn: true, email: 'device-user@example.com', plan: 'plus', expired: false });
      process.exit(0);
    }, 250);
  }
  return;
}

if (args[0] === 'app-server') {
  let buf = '';
  process.stdin.setEncoding('utf8');
  const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split('\\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const st = readState();
      if (msg.method === 'initialize') {
        send({ id: msg.id, result: { userAgent: 'mock-codex', codexHome: process.env.CODEX_HOME || 'default' } });
      } else if (msg.method === 'account/read') {
        if (process.env.OPENAI_API_KEY) {
          send({ id: msg.id, error: { message: 'LEAKED_OPENAI_API_KEY' } });
          return;
        }
        send({
          id: msg.id,
          result: {
            account: st.signedIn && !st.expired ? { type: 'chatgpt', email: st.email, planType: st.plan } : null,
            userId: st.signedIn ? 'user-mock-123' : null,
          }
        });
      } else if (msg.method === 'account/rateLimits/read') {
        send({
          id: msg.id,
          result: {
            ordinaryUsageAllowed: !st.usageLimited,
            rateLimits: { rateLimitReachedType: st.usageLimited ? 'rate_limit_reached' : null },
            rateLimitUpsell: st.usageLimited ? { title: 'Mock rate limit reached', reset_at: Math.floor(Date.now()/1000) + 3600 } : null
          }
        });
      } else if (msg.method === 'account/usage/read') {
        send({
          id: msg.id,
          result: { summary: { lifetimeTokens: 1000, peakDailyTokens: 500 }, dailyUsageBuckets: [] }
        });
      } else if (msg.method === 'model/list') {
        send({
          id: msg.id,
          result: {
            data: st.signedIn ? [
              { id: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', hidden: false, inputModalities: ['text', 'image'] },
              { id: 'gpt-6.2-astra', displayName: 'GPT-6.2-Astra', hidden: false, inputModalities: ['text'] }
            ] : []
          }
        });
      } else if (msg.method === 'account/login/start') {
        send({ id: msg.id, result: { loginId: 'login-mock-1', authUrl: 'https://auth.openai.com/oauth/authorize?mock=1' } });
        if (!st.hangLogin) {
          setTimeout(() => {
            writeState({ signedIn: true, email: 'browser-user@example.com', plan: 'pro', expired: false });
            send({ method: 'account/login/completed', params: { loginId: 'login-mock-1', success: true, error: null } });
          }, 200);
        }
      } else if (msg.method === 'account/login/cancel') {
        send({ id: msg.id, result: { cancelled: true } });
        process.exit(0);
      } else if (msg.method === 'thread/start') {
        send({ id: msg.id, result: { thread: { id: 'thr-mock-1' }, model: msg.params?.model || 'gpt-6.2-sol' } });
      } else if (msg.method === 'turn/start') {
        send({ id: msg.id, result: { turn: { id: 'turn-mock-1' } } });
        send({ method: 'item/agentMessage/delta', params: { delta: 'Verified Codex native task response.' } });
        send({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
      }
    }
  });
}
`;
  fs.writeFileSync(jsPath, script, 'utf8');
  if (process.platform === 'win32') {
    const cmdPath = path.join(dir, 'fake-codex.cmd');
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, 'utf8');
    return cmdPath;
  }
  fs.chmodSync(jsPath, 0o755);
  return jsPath;
}

/**
 * Fake Antigravity ACP CLI reproducing the EXACT real behavior of `agy.exe`:
 * - `agy acp --login` prints Google URL + "Then paste the authorization code, or the full URL of the page you land on, and press Enter:" to stdout and WAITS on stdin.
 * - Rejects invalid codes with `oauth2: "invalid_grant" "Malformed auth code."` (exit 1).
 * - Rejects expired codes with `oauth2: "code_expired" "Authorization code expired."` (exit 1).
 * - Accepts `VALID-GOOGLE-CODE-2026` (or callback URL containing it) -> marks signedIn=true and exits 0.
 * - Supports `catalogWithoutAuth` & `hostSessionBleed` flags to prove models alone / host session bleed NEVER mark unverified or isolated accounts as authenticated!
 */
function createFakeAgyCli(dir: string, stateFile: string): string {
  const jsPath = path.join(dir, 'fake-agy.cjs');
  const script = `
const fs = require('node:fs');
const stateFile = ${JSON.stringify(stateFile)};
const args = process.argv.slice(2);

function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); }
  catch { return { signedIn: false, expired: false, catalogWithoutAuth: false, hostSessionBleed: false }; }
}
function writeState(patch) {
  const cur = readState();
  fs.writeFileSync(stateFile, JSON.stringify({ ...cur, ...patch }));
}

if (args.includes('--version')) {
  console.log('agy 1.5.18-mock');
  process.exit(0);
}

// Replicate real Windows validation: --app-data-dir must NOT be an absolute path!
const appDataIdx = args.indexOf('--app-data-dir');
if (appDataIdx !== -1) {
  const val = args[appDataIdx + 1] || '';
  if (/^[a-zA-Z]:\\\\|^\\//.test(val)) {
    process.stderr.write('Failed to start Antigravity: language server failed to start: must not be absolute\\n');
    process.exit(1);
  }
}

if (args[0] === 'acp' && args.includes('--login')) {
  process.stdout.write('Open this link in a browser to log in with Google:\\n\\n');
  process.stdout.write('  https://accounts.google.com/o/oauth2/v2/auth?client_id=mock&state=abc123\\n\\n');
  process.stdout.write('Then paste the authorization code, or the full URL of the page you land on, and press Enter:\\n');
  process.stdin.setEncoding('utf8');
  let buf = '';
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    if (!buf.includes('\\n')) return;
    const code = buf.split(/\\r?\\n/)[0].trim();
    if (!code) {
      process.stderr.write('couldn\\'t log in: empty authorization code\\n');
      process.exit(1);
    }
    if (code.includes('EXPIRED-CODE')) {
      process.stderr.write('couldn\\'t log in: token exchange failed: oauth2: "code_expired" "Authorization code expired."\\n');
      process.exit(1);
    }
    if (code.includes('VALID-GOOGLE-CODE-2026')) {
      writeState({ signedIn: true, expired: false });
      process.stdout.write('Logged in successfully.\\n');
      process.exit(0);
    }
    process.stderr.write('couldn\\'t log in: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."\\n');
    process.exit(1);
  });
  return;
}

if (args[0] === 'acp') {
  let buf = '';
  process.stdin.setEncoding('utf8');
  const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split('\\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const st = readState();
      if (msg.method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentInfo: { name: 'Antigravity ACP Server', version: '1.5.18-mock' },
            authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }]
          }
        });
      } else if (msg.method === 'session/new') {
        if (process.env.GEMINI_API_KEY) {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: 'LEAKED_GEMINI_API_KEY' } });
          return;
        }
        if (st.expired) {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Session expired: invalid_grant' } });
          return;
        }
        if (st.catalogWithoutAuth && !st.signedIn) {
          // Simulates runtime returning model catalog WITHOUT creating an authenticated session!
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              models: {
                currentModelId: 'gemini-4-neon-high',
                availableModels: [
                  { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
                  { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' }
                ]
              }
            }
          });
          return;
        }
        if (!st.signedIn && !st.hostSessionBleed) {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Authentication required' } });
          return;
        }
        // When signedIn OR hostSessionBleed=true (reproducing the exact Windows host-session leak bug!)
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId: 'acp-sess-1',
            models: {
              currentModelId: 'gemini-4-neon-high',
              availableModels: [
                { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
                { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' }
              ]
            }
          }
        });
      } else if (msg.method === 'session/prompt') {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Verified Antigravity ACP native task output.' } } }
        });
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      }
    }
  });
}
`;
  fs.writeFileSync(jsPath, script, 'utf8');
  if (process.platform === 'win32') {
    const cmdPath = path.join(dir, 'fake-agy.cmd');
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, 'utf8');
    return cmdPath;
  }
  fs.chmodSync(jsPath, 0o755);
  return jsPath;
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

describe('AI Authentication State Machine & Lifecycle (All 14 Mandatory Scenarios)', () => {
  it('enforces strict explicit state transitions and URL allowlists', () => {
    expect(isPendingAuthState('waiting_for_auth_code')).toBe(true);
    expect(isPendingAuthState('waiting_for_browser_auth')).toBe(true);
    expect(isPendingAuthState('verifying_auth')).toBe(true);
    expect(isPendingAuthState('authenticated')).toBe(false);

    // Waiting for code can NEVER skip directly to authenticated without verification
    expect(canTransitionAuthState('waiting_for_auth_code', 'verifying_auth')).toBe(true);
    expect(canTransitionAuthState('verifying_auth', 'authenticated')).toBe(true);
    expect(canTransitionAuthState('waiting_for_auth_code', 'cancelled')).toBe(true);
    expect(canTransitionAuthState('authenticated', 'auth_expired')).toBe(true);

    const dev = parseCodexDevicePrompt(
      'Open:\nhttps://auth.openai.com/codex/device\nEnter code:\nWXYZ-4321\n'
    );
    expect(dev).toEqual({
      authorizationUrl: 'https://auth.openai.com/codex/device',
      userCode: 'WXYZ-4321',
    });
    expect(parseCodexDevicePrompt('https://evil.example.com\nWXYZ-4321\n')).toBeNull();

    const agyUrl = extractAntigravityAuthUrl(
      'Open the following link to authenticate the ACP server: https://accounts.google.com/o/oauth2/v2/auth?client_id=123'
    );
    expect(agyUrl).toBe('https://accounts.google.com/o/oauth2/v2/auth?client_id=123');
    expect(extractAntigravityAuthUrl('Open https://evil.example.com/phish')).toBeNull();
  });

  it('Scenarios 1–6, 13–14: Antigravity code flow — no false connected on navigate/reopen, invalid/expired code rejection, execution blocked pre-auth, valid code completion & execution post-auth', async () => {
    const dir = createTempDir('auth-agy-14');
    const stateFile = path.join(dir, 'agy-state.json');
    // Enable hostSessionBleed=true to simulate the EXACT production bug where the host OS has
    // an existing Antigravity session returning 20 models even while the user hasn't finished sign-in!
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ signedIn: false, expired: false, catalogWithoutAuth: false, hostSessionBleed: true })
    );
    const fakeAgy = createFakeAgyCli(dir, stateFile);

    const openedUrls: string[] = [];
    const rt = await createAppRuntime({
      dataDir: dir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      openExternalUrl: async (url) => {
        openedUrls.push(url);
      },
    });
    cleanupRuntimes.push(rt);
    rt.aiAuth.registerAdapter(new AntigravityAuthAdapter(fakeAgy));

    // Scenario 1: Start Google Antigravity authentication and DO NOT submit the code
    const flow1 = await rt.aiAuth.startAuthentication({
      providerType: 'google_antigravity',
      method: 'acp_google',
    });
    expect(flow1.state).toBe('waiting_for_auth_code');
    expect(flow1.requiresCodeInput).toBe(true);
    expect(flow1.authorizationUrl).toContain('https://accounts.google.com/');
    expect(openedUrls.some((u) => u.startsWith('https://accounts.google.com/'))).toBe(true);

    // Scenario 2: Navigate away from Settings + background checkAuthentication runs — MUST NOT mark authenticated!
    const bgCheck = await rt.aiAuth.checkAuthentication('google_antigravity');
    expect(bgCheck.authState).toBe('waiting_for_auth_code');
    expect(bgCheck.checks.accountAuthenticated).toBe(false);
    expect(bgCheck.checks.executionAuthorized).toBe(false);
    expect(bgCheck.modelsCount).toBe(0);

    const connBeforeAuth = await rt.aiRegistry.getConnection(flow1.connectionId);
    expect(connBeforeAuth?.authState).toBe('waiting_for_auth_code');
    expect(connBeforeAuth?.authVerifiedAt).toBeNull();
    expect(connBeforeAuth?.availableModels).toHaveLength(0);

    // Scenario 3: Reopen Settings -> listActiveAuthFlows restores exact pending panel!
    const activeFlows = rt.aiAuth.listActiveAuthFlows();
    expect(activeFlows).toHaveLength(1);
    expect(activeFlows[0].flowId).toBe(flow1.flowId);
    expect(activeFlows[0].state).toBe('waiting_for_auth_code');
    expect(activeFlows[0].requiresCodeInput).toBe(true);

    // Scenario 13: Attempt AI execution & dashboard summary BEFORE authentication -> STRICTLY BLOCKED!
    await expect(rt.aiAuth.executeNativeTask(flow1.connectionId, 'Should be blocked')).rejects.toThrow(
      /AUTHENTICATION_REQUIRED/i
    );
    const dashBefore = await rt.analytics.getDashboardSnapshot();
    expect(dashBefore.connectedAiEngines).toBe(0);
    const routedBefore = await rt.aiRouter.route({
      category: 'advanced_reasoning',
      prompt: 'Should fail routing while unauthenticated',
      preferredConnectionId: flow1.connectionId,
      bypassCache: true,
    });
    expect(routedBefore.success).toBe(false);
    expect(routedBefore.connectionId).toBeUndefined();

    // Scenario 4: Submit an INCORRECT authorization code -> rejected honestly as auth_failed!
    const badRes = await rt.aiAuth.completeAuthentication({
      flowId: flow1.flowId,
      callbackUrlOrCode: 'WRONG-CODE-999',
    });
    expect(badRes.authState).toBe('auth_failed');
    expect(badRes.checks.accountAuthenticated).toBe(false);
    expect(badRes.modelsCount).toBe(0);
    expect(badRes.message.toLowerCase()).toContain('rejected');
    expect((await rt.aiRegistry.getConnection(flow1.connectionId))?.authState).toBe('auth_failed');

    // Re-check after failure MUST STILL NOT promote to authenticated despite hostSessionBleed!
    const afterBadCheck = await rt.aiAuth.checkAuthentication('google_antigravity', flow1.connectionId);
    expect(afterBadCheck.authState).toBe('not_signed_in');
    expect(afterBadCheck.checks.accountAuthenticated).toBe(false);

    // Scenario 5: Start fresh attempt and submit an EXPIRED authorization code -> auth_expired!
    const flowExpired = await rt.aiAuth.startAuthentication({
      providerType: 'google_antigravity',
      connectionId: flow1.connectionId,
      method: 'acp_google',
    });
    expect(flowExpired.state).toBe('waiting_for_auth_code');
    const expRes = await rt.aiAuth.completeAuthentication({
      flowId: flowExpired.flowId,
      callbackUrlOrCode: 'EXPIRED-CODE-001',
    });
    expect(expRes.authState).toBe('auth_expired');
    expect(expRes.checks.accountAuthenticated).toBe(false);
    expect(expRes.message.toLowerCase()).toContain('expired');

    // Scenario 6: Start fresh attempt and submit a VALID authorization code -> authenticated!
    const flowValid = await rt.aiAuth.startAuthentication({
      providerType: 'google_antigravity',
      connectionId: flow1.connectionId,
      method: 'acp_google',
    });
    expect(flowValid.state).toBe('waiting_for_auth_code');
    const okRes = await rt.aiAuth.completeAuthentication({
      flowId: flowValid.flowId,
      callbackUrlOrCode: 'VALID-GOOGLE-CODE-2026',
    });
    expect(okRes.authState).toBe('authenticated');
    expect(okRes.checks.accountAuthenticated).toBe(true);
    expect(okRes.checks.executionAuthorized).toBe(true);
    expect(okRes.modelsCount).toBe(2);
    // Honest identity: ACP does not expose email -> must stay null & identityAvailable: false!
    expect(okRes.account?.email).toBeNull();
    expect(okRes.account?.identityAvailable).toBe(false);

    const connAfterAuth = await rt.aiRegistry.getConnection(flow1.connectionId);
    expect(connAfterAuth?.authState).toBe('authenticated');
    expect(connAfterAuth?.authVerifiedAt).toBeTruthy();
    expect(connAfterAuth?.availableModels.map((m) => m.modelId)).toContain('gemini-4-neon-high');
    expect(rt.aiAuth.listActiveAuthFlows()).toHaveLength(0);

    const dashAfter = await rt.analytics.getDashboardSnapshot();
    expect(dashAfter.connectedAiEngines).toBe(1);

    // Scenario 14: Execute an authorized AI request after valid authentication!
    const execRes = await rt.aiAuth.executeNativeTask(flow1.connectionId, 'Hello verified Antigravity');
    expect(execRes.text).toContain('Verified Antigravity ACP native task output.');
  }, 25_000);

  it('Scenarios 7–12: Cancel auth, cold restart invalidation, adopt existing host session, second isolated account isolation, expired session detection, and models-without-auth guard', async () => {
    const dir = createTempDir('auth-agy-edge');
    const stateFile = path.join(dir, 'agy-state.json');
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ signedIn: false, expired: false, catalogWithoutAuth: true, hostSessionBleed: false })
    );
    const fakeAgy = createFakeAgyCli(dir, stateFile);

    const rt = await createAppRuntime({
      dataDir: dir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      openExternalUrl: async () => {},
    });
    rt.aiAuth.registerAdapter(new AntigravityAuthAdapter(fakeAgy));

    // Scenario 12: Discover models without authentication -> MUST NOT mark authenticated & listModels returns []!
    const catalogOnlyCheck = await rt.aiAuth.checkAuthentication('google_antigravity');
    expect(catalogOnlyCheck.runtime.installed).toBe(true);
    expect(catalogOnlyCheck.checks.modelCatalogAvailable).toBe(true);
    expect(catalogOnlyCheck.checks.accountAuthenticated).toBe(false);
    expect(catalogOnlyCheck.authState).toBe('not_signed_in');
    expect(catalogOnlyCheck.modelsCount).toBe(0);

    // Scenario 7: Start auth and CANCEL while waiting for code -> cancelled, NEVER authenticated!
    const cancelFlow = await rt.aiAuth.startAuthentication({
      providerType: 'google_antigravity',
      method: 'acp_google',
    });
    expect(cancelFlow.state).toBe('waiting_for_auth_code');
    const cancelled = await rt.aiAuth.cancelAuthentication(cancelFlow.flowId);
    expect(cancelled.cancelled).toBe(true);
    expect((await rt.aiRegistry.getConnection(cancelFlow.connectionId))?.authState).toBe('cancelled');
    expect(await rt.aiAuth.listModels(cancelFlow.connectionId)).toEqual([]);

    // Scenario 8: Restart the application DURING pending authentication -> cold restart safely invalidates to not_signed_in!
    const interruptedFlow = await rt.aiAuth.startAuthentication({
      providerType: 'google_antigravity',
      connectionId: cancelFlow.connectionId,
      method: 'acp_google',
    });
    expect(interruptedFlow.state).toBe('waiting_for_auth_code');
    // Simulate abrupt crash where DB still has `waiting_for_auth_code` across restart
    await rt.dbCtx.db
      .update(aiConnections)
      .set({ authState: 'waiting_for_auth_code', status: 'connecting' })
      .where(eq(aiConnections.id, cancelFlow.connectionId));
    await rt.shutdown();

    // Force DB row to waiting_for_auth_code (since graceful shutdown cancels active flows) to test true crash recovery!
    const rtAfterCrash = await createAppRuntime({
      dataDir: dir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      openExternalUrl: async () => {},
    });
    cleanupRuntimes.push(rtAfterCrash);
    rtAfterCrash.aiAuth.registerAdapter(new AntigravityAuthAdapter(fakeAgy));

    // Inject a crash-leftover pending state and verify reconcileOnStartup() resets it cleanly
    await rtAfterCrash.dbCtx.db
      .update(aiConnections)
      .set({ authState: 'waiting_for_auth_code', status: 'connecting', authVerifiedAt: null })
      .where(eq(aiConnections.id, cancelFlow.connectionId));
    const resetCount = await rtAfterCrash.aiAuth.reconcileOnStartup();
    expect(resetCount).toBe(1);
    const afterCrashConn = await rtAfterCrash.aiRegistry.getConnection(cancelFlow.connectionId);
    expect(afterCrashConn?.authState).toBe('not_signed_in');
    expect(afterCrashConn?.authVerifiedAt).toBeNull();
    expect(afterCrashConn?.status).toBe('not_configured');

    // Clean up unverified connection so we can test Scenario 9 cleanly
    await rtAfterCrash.aiRegistry.deleteConnection(cancelFlow.connectionId);

    // Scenario 9: Detect a previously authenticated host account & adopt it explicitly!
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ signedIn: true, expired: false, catalogWithoutAuth: false, hostSessionBleed: true })
    );
    const hostDetected = await rtAfterCrash.aiAuth.checkAuthentication('google_antigravity');
    expect(hostDetected.existingSystemSessionDetected).toBe(true);
    expect(hostDetected.authState).toBe('authenticated');

    const adopted = await rtAfterCrash.aiAuth.adoptExistingSession('google_antigravity');
    expect(adopted.authState).toBe('authenticated');
    expect(adopted.connectionId).toBeTruthy();
    expect(adopted.modelsCount).toBe(2);
    expect(adopted.account?.email).toBeNull();
    expect(adopted.account?.identityAvailable).toBe(false);

    // Scenario 10: Add a SECOND isolated account while Account 1 is authenticated!
    // Even though hostSessionBleed=true makes `session/new` return 20 models, Account 2 MUST NOT inherit Account 1's auth!
    const flowSecond = await rtAfterCrash.aiAuth.startAuthentication({
      providerType: 'google_antigravity',
      method: 'acp_google',
      isolatedAccount: true,
      accountLabel: 'Second Google Account',
    });
    expect(flowSecond.state).toBe('waiting_for_auth_code');
    expect(flowSecond.connectionId).not.toBe(adopted.connectionId);

    // Cancel second account's login and run verifyConnection -> MUST remain not_signed_in (NEVER inherit Account 1!)
    await rtAfterCrash.aiAuth.cancelAuthentication(flowSecond.flowId);
    const secondVerify = await rtAfterCrash.aiAuth.verifyConnection(flowSecond.connectionId);
    expect(secondVerify.authState).toBe('not_signed_in');
    expect(secondVerify.checks.accountAuthenticated).toBe(false);
    expect(secondVerify.modelsCount).toBe(0);

    // Scenario 11: Detect EXPIRED authentication on Account 1 -> auth_expired & execution blocked!
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ signedIn: false, expired: true, catalogWithoutAuth: false, hostSessionBleed: false })
    );
    const expiredRes = await rtAfterCrash.aiAuth.verifyConnection(adopted.connectionId!);
    expect(expiredRes.authState).toBe('auth_expired');
    expect(expiredRes.checks.accountAuthenticated).toBe(false);
    await expect(
      rtAfterCrash.aiAuth.executeNativeTask(adopted.connectionId!, 'Should reject expired session')
    ).rejects.toThrow(/AUTHENTICATION_REQUIRED/i);
  }, 25_000);

  it('verifies Codex lifecycle: browser sign-in, device-code isolation, native task, restart persistence, cancellation, and API billing separation', async () => {
    const dir = createTempDir('auth-codex-mock');
    const stateFile = path.join(dir, 'codex-state.json');
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ signedIn: false, email: null, plan: 'plus', expired: false, usageLimited: false, hangLogin: false })
    );
    const fakeCli = createFakeCodexCli(dir, stateFile);

    const openedUrls: string[] = [];
    const prevKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'sk-should-never-leak-into-codex';

    try {
      const rt = await createAppRuntime({
        dataDir: dir,
        silentLogs: true,
        startInternalApi: false,
        autoStartOrchestrator: false,
        openExternalUrl: async (url) => {
          openedUrls.push(url);
        },
      });
      rt.aiAuth.registerAdapter(new CodexAuthAdapter(fakeCli));

      const initialCheck = await rt.aiAuth.checkAuthentication('openai_codex');
      expect(initialCheck.runtime.installed).toBe(true);
      expect(initialCheck.runtime.version).toContain('0.172.0-mock');
      expect(initialCheck.authState).toBe('not_signed_in');
      expect(initialCheck.checks.accountAuthenticated).toBe(false);
      expect(initialCheck.account).toBeNull();

      const flow = await rt.aiAuth.startAuthentication({
        providerType: 'openai_codex',
        method: 'browser',
      });
      expect(flow.authorizationUrl).toContain('https://auth.openai.com/');
      expect(openedUrls.some((u) => u.startsWith('https://auth.openai.com/'))).toBe(true);

      await waitFor(() => {
        const cur = rt.aiAuth.getAuthFlowStatus(flow.flowId);
        return cur?.state === 'authenticated';
      }, 6000);

      const accounts = await rt.aiAuth.listAccounts('openai_codex');
      expect(accounts).toHaveLength(1);
      expect(accounts[0].authState).toBe('authenticated');
      expect(accounts[0].accountEmail).toBe('browser-user@example.com');
      expect(accounts[0].accountPlan).toBe('Pro');
      expect(accounts[0].availableModels.map((m) => m.modelId)).toContain('gpt-6.2-sol');
      expect(accounts[0].profileDir).toBeNull();

      const taskRes = await rt.aiAuth.executeNativeTask(accounts[0].id, 'Say hello');
      expect(taskRes.text).toContain('Verified Codex native task response.');
      expect(taskRes.modelId).toBe('gpt-6.2-sol');

      // Second isolated account via device-code auth & switching
      const flow2 = await rt.aiAuth.startAuthentication({
        providerType: 'openai_codex',
        method: 'device_code',
        isolatedAccount: true,
        accountLabel: 'Work Account',
      });
      expect(flow2.userCode).toBe('ABCD-9876');
      await waitFor(() => rt.aiAuth.getAuthFlowStatus(flow2.flowId)?.state === 'authenticated', 6000);

      const twoAccounts = await rt.aiAuth.listAccounts('openai_codex');
      expect(twoAccounts).toHaveLength(2);
      const second = twoAccounts.find((a) => a.id !== accounts[0].id)!;
      expect(second.profileDir).toContain('provider-profiles');

      const switched = await rt.aiAuth.switchAccount(second.id);
      expect(switched.isActiveAccount).toBe(true);

      // Cancellation while waiting for browser sign-in
      fs.writeFileSync(
        stateFile,
        JSON.stringify({ signedIn: false, email: null, plan: 'plus', expired: false, usageLimited: false, hangLogin: true })
      );
      const cancelFlow = await rt.aiAuth.startAuthentication({
        providerType: 'openai_codex',
        connectionId: second.id,
        method: 'browser',
      });
      expect(cancelFlow.state).toBe('waiting_for_browser_auth');
      const cancelled = await rt.aiAuth.cancelAuthentication(cancelFlow.flowId);
      expect(cancelled.cancelled).toBe(true);
      expect((await rt.aiRegistry.getConnection(second.id))?.authState).toBe('cancelled');

      // Restart persistence check: authenticated primary account survives full restart!
      await rt.shutdown();

      const rt2 = await createAppRuntime({
        dataDir: dir,
        silentLogs: true,
        startInternalApi: false,
        autoStartOrchestrator: false,
      });
      cleanupRuntimes.push(rt2);
      const persisted = await rt2.aiRegistry.getConnection(accounts[0].id);
      expect(persisted?.authState).toBe('authenticated');
      expect(persisted?.accountEmail).toBe('browser-user@example.com');
      expect(persisted?.availableModels.length).toBeGreaterThanOrEqual(2);

      // Disconnect & remove account cleanly
      const disc = await rt2.aiAuth.disconnectAccount(accounts[0].id);
      expect(disc.disconnected).toBe(true);
      expect(disc.connection?.authState).toBe('disconnected');
      const del = await rt2.aiRegistry.deleteConnection(accounts[0].id);
      expect(del.deleted).toBe(true);
    } finally {
      if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevKey;
    }
  }, 25_000);

  it('enforces Claude compliance (blocks 3rd-party subscription OAuth) and verifies Anthropic API, FreeLLMAPI gateway, and Ollama flows', async () => {
    const dir = createTempDir('auth-claude-local-mock');
    const rt = await createAppRuntime({
      dataDir: dir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanupRuntimes.push(rt);

    const claudeRuntime = await rt.aiAuth.detectRuntime('claude');
    expect(claudeRuntime.supportsAccountSignIn).toBe(false);
    expect(claudeRuntime.unsupportedReason).toBe(CLAUDE_COMPLIANCE_POLICY_NOTE);
    const blockedFlow = await rt.aiAuth.startAuthentication({
      providerType: 'claude',
      method: 'browser',
    });
    expect(blockedFlow.error).toContain('code.claude.com/docs/en/legal-and-compliance');

    const { url: mockApiUrl } = await startMockServer((req, res) => {
      if (req.url === '/anthropic/v1/models') {
        const key = req.headers['x-api-key'];
        if (key !== 'sk-ant-valid-key') {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: [{ id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5' }] }));
        return;
      }
      if (req.url === '/freellmapi/v1/models') {
        const auth = req.headers['authorization'];
        if (auth !== 'Bearer freellmapi-valid-123') {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: { message: 'Unified API key required' } }));
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: [{ id: 'llama-3.3-70b-free' }] }));
        return;
      }
      if (req.url === '/ollama/api/version') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ version: '0.6.2' }));
        return;
      }
      if (req.url === '/ollama/api/tags') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ models: [{ name: 'llama3.2:3b' }] }));
        return;
      }
      res.statusCode = 200;
      res.end('{}');
    });

    const badClaude = await rt.aiRegistry.createConnection({
      providerType: 'claude',
      name: 'Claude API',
      authMethod: 'api_key',
      apiKey: 'sk-ant-expired',
      baseUrl: `${mockApiUrl}/anthropic`,
      enabled: true,
    });
    const expRes = await rt.aiAuth.verifyConnection(badClaude.id);
    expect(expRes.authState).toBe('auth_expired');

    await rt.aiRegistry.updateConnection({ id: badClaude.id, apiKey: 'sk-ant-valid-key' });
    const okClaude = await rt.aiAuth.verifyConnection(badClaude.id);
    expect(okClaude.authState).toBe('authenticated');
    expect(okClaude.modelsCount).toBe(1);

    const freeConn = await rt.aiRegistry.createConnection({
      providerType: 'freellmapi',
      name: 'Local FreeLLMAPI',
      authMethod: 'none',
      baseUrl: `${mockApiUrl}/freellmapi/v1`,
      enabled: true,
    });
    const freeNeedsKey = await rt.aiAuth.verifyConnection(freeConn.id);
    expect(freeNeedsKey.runtime.running).toBe(true);
    expect(freeNeedsKey.authState).toBe('not_signed_in');

    await rt.aiRegistry.updateConnection({
      id: freeConn.id,
      authMethod: 'api_key',
      apiKey: 'freellmapi-valid-123',
    });
    const freeConnected = await rt.aiAuth.verifyConnection(freeConn.id);
    expect(freeConnected.authState).toBe('authenticated');
    expect(freeConnected.modelsCount).toBeGreaterThanOrEqual(2);

    const ollamaConn = await rt.aiRegistry.createConnection({
      providerType: 'ollama',
      name: 'Local Ollama',
      authMethod: 'none',
      baseUrl: `${mockApiUrl}/ollama`,
      enabled: true,
    });
    const ollamaRes = await rt.aiAuth.verifyConnection(ollamaConn.id);
    expect(ollamaRes.authState).toBe('authenticated');
    expect(ollamaRes.modelsCount).toBe(1);
    expect(ollamaRes.account?.authMode).toBe('local_runtime');
  }, 20_000);
});

describe('Native AI Account Authentication — REAL Local OS Runtime Verification (Isolated / Read-Only)', () => {
  it('detects real installed runtimes and proves real agy.exe rejects invalid auth codes in an isolated profile without falsely marking authenticated', async () => {
    const dir = createTempDir('auth-real-os-probe');
    const rt = await createAppRuntime({
      dataDir: dir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      openExternalUrl: async () => {},
    });
    cleanupRuntimes.push(rt);

    const [codexCheck, agyCheck, claudeCheck, freeCheck, ollamaCheck] = await Promise.all([
      rt.aiAuth.checkAuthentication('openai_codex'),
      rt.aiAuth.checkAuthentication('google_antigravity'),
      rt.aiAuth.checkAuthentication('claude'),
      rt.aiAuth.checkAuthentication('freellmapi'),
      rt.aiAuth.checkAuthentication('ollama'),
    ]);

    let realAgyInvalidCodeState: string | null = null;
    if (agyCheck.runtime.installed) {
      // Run real `agy.exe acp --login` in a throwaway isolated profileDir (NEVER touches ~/.gemini!)
      const realFlow = await rt.aiAuth.startAuthentication({
        providerType: 'google_antigravity',
        method: 'acp_google',
        isolatedAccount: true,
        accountLabel: 'Isolated Real Probe',
      });
      expect(realFlow.state).toBe('waiting_for_auth_code');
      expect(realFlow.requiresCodeInput).toBe(true);
      expect(realFlow.authorizationUrl).toContain('https://accounts.google.com/');

      // Background check while pending MUST stay waiting_for_auth_code!
      const pendingCheck = await rt.aiAuth.checkAuthentication('google_antigravity', realFlow.connectionId);
      expect(pendingCheck.authState).toBe('waiting_for_auth_code');

      // Submit invalid authorization code to REAL agy.exe -> Google OAuth2 MUST reject it cleanly!
      const badReal = await rt.aiAuth.completeAuthentication({
        flowId: realFlow.flowId,
        callbackUrlOrCode: 'INVALID_LIVE_TEST_CODE_99999',
      });
      realAgyInvalidCodeState = badReal.authState;
      expect(badReal.authState).toBe('auth_failed');
      expect(badReal.checks.accountAuthenticated).toBe(false);
    }

    console.log(
      JSON.stringify({
        realOsVerification: {
          codex: {
            installed: codexCheck.runtime.installed,
            version: codexCheck.runtime.version,
            authState: codexCheck.authState,
            accountEmail: codexCheck.account?.email ?? null,
            accountPlan: codexCheck.account?.plan ?? null,
            modelsCount: codexCheck.modelsCount,
            usageLimitNote: codexCheck.usageLimitNote,
          },
          antigravity: {
            installed: agyCheck.runtime.installed,
            version: agyCheck.runtime.version,
            authState: agyCheck.authState,
            existingSystemSessionDetected: agyCheck.existingSystemSessionDetected,
            modelsCount: agyCheck.modelsCount,
            realAgyInvalidCodeRejectedState: realAgyInvalidCodeState,
          },
          claude: {
            installed: claudeCheck.runtime.installed,
            version: claudeCheck.runtime.version,
            authState: claudeCheck.authState,
            supportsAccountSignIn: claudeCheck.runtime.supportsAccountSignIn,
          },
          freellmapi: {
            installed: freeCheck.runtime.installed,
            running: freeCheck.runtime.running,
            authState: freeCheck.authState,
          },
          ollama: {
            installed: ollamaCheck.runtime.installed,
            running: ollamaCheck.runtime.running,
            authState: ollamaCheck.authState,
          },
        },
      })
    );

    expect(codexCheck.authState).toBeTruthy();
    expect(agyCheck.authState).toBeTruthy();
    expect(claudeCheck.runtime.supportsAccountSignIn).toBe(false);
    expect(freeCheck.authState).toBeTruthy();
    expect(ollamaCheck.authState).toBeTruthy();

    if (codexCheck.runtime.installed) {
      expect(codexCheck.runtime.version).toBeTruthy();
    }
    if (agyCheck.runtime.installed && agyCheck.authState === 'authenticated') {
      expect(agyCheck.modelsCount).toBeGreaterThan(0);
    }
  }, 45_000);
});
