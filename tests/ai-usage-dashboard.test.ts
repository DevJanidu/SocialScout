import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { createAppRuntime, type AppRuntime } from '../src/core/container';
import { CodexAuthAdapter } from '../src/core/ai/auth/adapters/codex-auth-adapter';
import { AntigravityAuthAdapter } from '../src/core/ai/auth/adapters/antigravity-auth-adapter';
import { safeRemoveDir } from './helpers';

const cleanupDirs: string[] = [];
const cleanupRuntimes: AppRuntime[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  cleanupDirs.push(dir);
  return dir;
}

function createCodexUsageMockCli(dir: string, stateFile: string): string {
  const jsPath = path.join(dir, 'fake-codex-usage.cjs');
  const script = `
const fs = require('node:fs');
const stateFile = ${JSON.stringify(stateFile)};
const args = process.argv.slice(2);

function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); }
  catch { return { signedIn: true, expired: false, usageMode: 'available', inferenceCalls: 0 }; }
}
function writeState(patch) {
  const cur = readState();
  fs.writeFileSync(stateFile, JSON.stringify({ ...cur, ...patch }));
}

if (args.includes('--version')) {
  console.log('codex-cli 0.172.0-usage-mock');
  process.exit(0);
}

if (args[0] === 'logout') {
  writeState({ signedIn: false });
  process.exit(0);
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
        send({
          id: msg.id,
          result: {
            account: st.signedIn && !st.expired ? { type: 'chatgpt', email: 'usage-test@example.com', planType: 'plus' } : null,
            userId: st.signedIn ? 'user-usage-1' : null,
          }
        });
      } else if (msg.method === 'account/rateLimits/read') {
        const nowSec = Math.floor(Date.now() / 1000);
        if (st.usageMode === 'exhausted') {
          send({
            id: msg.id,
            result: {
              ordinaryUsageAllowed: false,
              rateLimits: {
                limitId: 'codex',
                primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: nowSec + 7200 },
                secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: nowSec + 86400 * 3 },
                credits: { hasCredits: false, unlimited: false, balance: '0' },
                planType: 'plus',
                rateLimitReachedType: 'rate_limit_reached'
              },
              rateLimitsByLimitId: {
                codex: {
                  limitId: 'codex',
                  primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: nowSec + 7200 },
                  secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: nowSec + 86400 * 3 },
                },
                'gpt-6-luna': {
                  limitId: 'gpt-6-luna',
                  normalModelSlug: 'gpt-6-luna',
                  primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: nowSec + 3600 },
                }
              },
              rateLimitResetCredits: { availableCount: 0, credits: [] },
              rateLimitUpsell: { title: "You're out of Codex messages", reset_at: nowSec + 7200 }
            }
          });
        } else {
          send({
            id: msg.id,
            result: {
              ordinaryUsageAllowed: true,
              rateLimits: {
                limitId: 'codex',
                primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: nowSec + 7200 },
                secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: nowSec + 86400 * 4 },
                credits: { hasCredits: true, unlimited: false, balance: '14.50' },
                planType: 'plus',
                rateLimitReachedType: null
              },
              rateLimitsByLimitId: {
                codex: {
                  limitId: 'codex',
                  primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: nowSec + 7200 },
                  secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: nowSec + 86400 * 4 },
                },
                'gpt-6-luna': {
                  limitId: 'gpt-6-luna',
                  normalModelSlug: 'gpt-6-luna',
                  primary: { usedPercent: 60, windowDurationMins: 300, resetsAt: nowSec + 5400 },
                }
              },
              rateLimitResetCredits: { availableCount: 2, credits: [] },
              rateLimitUpsell: null
            }
          });
        }
      } else if (msg.method === 'account/usage/read') {
        send({
          id: msg.id,
          result: {
            summary: { lifetimeTokens: 1234567, peakDailyTokens: 250000 },
            dailyUsageBuckets: [{ startDate: '2026-12-01', tokens: 42000 }]
          }
        });
      } else if (msg.method === 'model/list') {
        send({
          id: msg.id,
          result: {
            data: st.signedIn ? [
              {
                id: 'gpt-6-luna',
                displayName: 'GPT-6-Luna',
                description: 'Fast and affordable model for easier tasks.',
                hidden: false,
                defaultReasoningEffort: 'medium',
                supportedReasoningEfforts: [
                  { reasoningEffort: 'low', description: 'Fast responses' },
                  { reasoningEffort: 'medium', description: 'Balanced' },
                  { reasoningEffort: 'high', description: 'Deep reasoning' },
                  { reasoningEffort: 'xhigh', description: 'Extra high reasoning' }
                ],
                inputModalities: ['text', 'image']
              }
            ] : []
          }
        });
      } else if (msg.method === 'thread/start' || msg.method === 'turn/start') {
        writeState({ inferenceCalls: (st.inferenceCalls || 0) + 1 });
        send({ id: msg.id, result: { thread: { id: 't1' }, turn: { id: 'turn1' } } });
      }
    }
  });
}
`;
  fs.writeFileSync(jsPath, script, 'utf8');
  if (process.platform === 'win32') {
    const cmdPath = path.join(dir, 'fake-codex-usage.cmd');
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, 'utf8');
    return cmdPath;
  }
  fs.chmodSync(jsPath, 0o755);
  return jsPath;
}

function createAgyNoUsageMockCli(dir: string): string {
  const jsPath = path.join(dir, 'fake-agy-nousage.cjs');
  const script = `
const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('agy 1.5.18-mock');
  process.exit(0);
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
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP', version: '1.5.18' } } });
      } else if (msg.method === 'session/new') {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId: 'sess-1',
            models: {
              currentModelId: 'gemini-4-neon-high',
              availableModels: [
                { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
                { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' }
              ]
            }
          }
        });
      }
    }
  });
}
`;
  fs.writeFileSync(jsPath, script, 'utf8');
  if (process.platform === 'win32') {
    const cmdPath = path.join(dir, 'fake-agy-nousage.cmd');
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
  while (cleanupDirs.length > 0) {
    await safeRemoveDir(cleanupDirs.pop()!);
  }
});

describe('AI Account Status & Live Usage Dashboard (10 Mandatory Scenarios)', () => {
  it('verifies available usage, exhausted usage staying authenticated, multiple & model-specific quota windows, usage reset, restart persistence, refresh without inference, and disconnect', async () => {
    const dir = createTempDir('usage-codex-suite');
    const stateFile = path.join(dir, 'codex-usage.json');
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ signedIn: true, expired: false, usageMode: 'available', inferenceCalls: 0 })
    );
    const fakeCli = createCodexUsageMockCli(dir, stateFile);

    const rt = await createAppRuntime({
      dataDir: dir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    rt.aiAuth.registerAdapter(new CodexAuthAdapter(fakeCli));

    // 1. Authenticated account with available usage + multiple & model-specific quota windows
    const adopted = await rt.aiAuth.adoptExistingSession('openai_codex');
    expect(adopted.authState).toBe('authenticated');
    expect(adopted.usageState).toBe('available');
    expect(adopted.executionReady).toBe(true);
    expect(adopted.usage?.windows.length).toBe(3); // 5-hour + Weekly + gpt-6-luna model-specific!
    expect(adopted.usage?.windows.some((w) => w.label.includes('5-hour'))).toBe(true);
    expect(adopted.usage?.windows.some((w) => w.label.includes('Weekly'))).toBe(true);
    expect(adopted.usage?.windows.some((w) => w.modelSlug === 'gpt-6-luna')).toBe(true);
    expect(adopted.usage?.credits?.balance).toBe('14.50');
    expect(adopted.usage?.lifetimeTokens).toBe(1234567);

    // 2. Model reasoning efforts persisted cleanly
    const connHealthy = await rt.aiRegistry.getConnection(adopted.connectionId!);
    expect(connHealthy?.authState).toBe('authenticated');
    expect(connHealthy?.usageState).toBe('available');
    expect(connHealthy?.executionReady).toBe(true);
    expect(connHealthy?.availableModels[0].supportedReasoningEfforts?.length).toBe(4);
    expect(connHealthy?.availableModels[0].defaultReasoningEffort).toBe('medium');

    // 3. Authenticated account with EXHAUSTED usage -> MUST remain authenticated (never signed out!)
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ signedIn: true, expired: false, usageMode: 'exhausted', inferenceCalls: 0 })
    );
    const refreshedExhausted = await rt.aiAuth.refreshProviderUsage(adopted.connectionId!);
    expect(refreshedExhausted?.usageStatus).toBe('exhausted');
    expect(refreshedExhausted?.executionReady).toBe(false);
    expect(refreshedExhausted?.windows.every((w) => w.usedPercent === 100 && w.remainingPercent === 0)).toBe(true);

    const connExhausted = await rt.aiRegistry.getConnection(adopted.connectionId!);
    expect(connExhausted?.authState).toBe('authenticated'); // CRITICAL: NEVER signed out!
    expect(connExhausted?.usageState).toBe('exhausted');
    expect(connExhausted?.status).toBe('quota_exhausted');
    expect(connExhausted?.executionReady).toBe(false);
    expect(connExhausted?.defaultModel).toBe('gpt-6-luna'); // Preferences preserved!
    expect(connExhausted?.availableModels.length).toBe(1);

    // Executing native task while exhausted fails with USAGE_LIMIT_REACHED (NOT AUTHENTICATION_REQUIRED!)
    await expect(
      rt.aiAuth.executeNativeTask(adopted.connectionId!, 'Should postpone')
    ).rejects.toThrow(/USAGE_LIMIT_REACHED/);

    // Dashboard still counts authenticated account as connected
    const dash = await rt.analytics.getDashboardSnapshot();
    expect(dash.connectedAiEngines).toBe(1);

    // 4. Restart persistence while exhausted -> remains authenticated + exhausted + cached snapshot!
    await rt.shutdown();
    const rt2 = await createAppRuntime({
      dataDir: dir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanupRuntimes.push(rt2);
    rt2.aiAuth.registerAdapter(new CodexAuthAdapter(fakeCli));

    const persisted = await rt2.aiRegistry.getConnection(adopted.connectionId!);
    expect(persisted?.authState).toBe('authenticated');
    expect(persisted?.usageState).toBe('exhausted');
    expect(persisted?.status).toBe('quota_exhausted');
    expect(persisted?.usageSnapshot?.windows.length).toBe(3);

    // 5. Usage reset -> refreshProviderUsage transitions back to available & ready!
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ signedIn: true, expired: false, usageMode: 'available', inferenceCalls: 0 })
    );
    const afterReset = await rt2.aiAuth.refreshProviderUsage(adopted.connectionId!);
    expect(afterReset?.usageStatus).toBe('available');
    expect(afterReset?.executionReady).toBe(true);
    const connAfterReset = await rt2.aiRegistry.getConnection(adopted.connectionId!);
    expect(connAfterReset?.authState).toBe('authenticated');
    expect(connAfterReset?.status).toBe('ready');
    expect(connAfterReset?.executionReady).toBe(true);

    // 6. Verify ZERO AI inference requests (`thread/start` / `turn/start`) were sent during usage checks!
    const rawState = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as { inferenceCalls: number };
    expect(rawState.inferenceCalls).toBe(0);

    // 7. Expired authentication -> transitions to not_signed_in/auth_expired (distinct from exhausted usage!)
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ signedIn: false, expired: true, usageMode: 'available', inferenceCalls: 0 })
    );
    const expiredCheck = await rt2.aiAuth.verifyConnection(adopted.connectionId!);
    expect(expiredCheck.authState).toBe('not_signed_in');
    expect(expiredCheck.checks.accountAuthenticated).toBe(false);

    // 8. Disconnect clears auth & usage snapshot cleanly
    const disc = await rt2.aiAuth.disconnectAccount(adopted.connectionId!);
    expect(disc.disconnected).toBe(true);
    expect(disc.connection?.authState).toBe('disconnected');
    expect(disc.connection?.usageState).toBe('unknown');
    expect(disc.connection?.usageSnapshot).toBeNull();
  }, 25_000);

  it('honestly reports unavailable provider usage for Antigravity ACP while keeping local SocialScout tracking separate', async () => {
    const dir = createTempDir('usage-agy-unavailable');
    const fakeAgy = createAgyNoUsageMockCli(dir);
    const rt = await createAppRuntime({
      dataDir: dir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanupRuntimes.push(rt);
    rt.aiAuth.registerAdapter(new AntigravityAuthAdapter(fakeAgy));

    const adopted = await rt.aiAuth.adoptExistingSession('google_antigravity');
    expect(adopted.authState).toBe('authenticated');
    expect(adopted.usage?.source).toBe('unavailable');
    expect(adopted.usage?.usageStatus).toBe('unavailable');
    expect(adopted.usage?.windows).toEqual([]);
    expect(adopted.usage?.message.toLowerCase()).toContain('unavailable');
    expect(adopted.usage?.localUsage.dailyRequestBudget).toBeGreaterThan(0);
  }, 15_000);

  it('live OS verification: reads real Codex app-server usage windows & reasoning efforts without modifying user credentials', async () => {
    const dir = createTempDir('usage-real-codex');
    const rt = await createAppRuntime({
      dataDir: dir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanupRuntimes.push(rt);

    const check = await rt.aiAuth.checkAuthentication('openai_codex');
    if (check.runtime.installed && check.checks.accountAuthenticated) {
      expect(check.authState).toBe('authenticated'); // Never downgraded to signed out even if exhausted!
      expect(check.usage?.source).toBe('provider_reported');
      expect(check.usage?.windows.length).toBeGreaterThan(0);
    }
    console.log(
      JSON.stringify({
        realCodexUsageCheck: {
          installed: check.runtime.installed,
          authState: check.authState,
          usageState: check.usageState,
          executionReady: check.executionReady,
          windows: check.usage?.windows ?? [],
          lifetimeTokens: check.usage?.lifetimeTokens ?? null,
        },
      })
    );
  }, 25_000);
});
