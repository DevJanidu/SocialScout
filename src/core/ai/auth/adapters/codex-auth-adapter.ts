import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import type { AIAuthState } from '../../../../shared/constants/domain';
import type {
  AccountIdentityDTO,
  AuthFlowStatusDTO,
  ProviderUsageSnapshotDTO,
  RuntimeDetectionDTO,
  UsageStatusState,
} from '../../../../shared/types';
import type { DiscoveredModel } from '../../types';
import {
  parseCodexUsageResponse,
  type RawCodexAccountUsageResponse,
  type RawCodexRateLimitsResponse,
} from '../usage-helpers';
import type {
  AuthAdapterContext,
  AuthVerificationResult,
  NativeTaskResult,
  ProviderAuthAdapter,
  StartAuthOptions,
} from '../types';

const execFileAsync = promisify(execFile);
const UNSAFE_CLI_CHARS = /[&|;<>^%!\r\n"`$]/;
const DEVICE_URL = 'https://auth.openai.com/codex/device';
const ALLOWED_AUTH_URL_RE = /^https:\/\/(auth\.openai\.com|chatgpt\.com)\//i;
const AUTH_TIMEOUT_MS = 5 * 60_000;

function isSafeFile(p: string): boolean {
  if (!p || UNSAFE_CLI_CHARS.test(p)) return false;
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function getStandardWindowsCodexPaths(): string[] {
  if (process.platform !== 'win32') return [];
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return [
    path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'),
    path.join(appData, 'npm', 'codex.cmd'),
    path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'codex.exe'),
  ];
}

function spawnBinary(
  exePath: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd?: string
): ChildProcess {
  const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exePath);
  if (isWinCmd) {
    return spawn('cmd.exe', ['/d', '/s', '/c', exePath, ...args], {
      cwd: cwd || os.homedir(),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  }
  return spawn(exePath, args, {
    cwd: cwd || os.homedir(),
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
}

function killProcessCleanly(child: ChildProcess | null): void {
  if (!child || child.killed) return;
  try {
    child.stdin?.end();
  } catch {
    // ignore
  }
  try {
    child.kill();
  } catch {
    // ignore
  }
}

function buildCodexEnv(profileDir?: string | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Never leak pay-as-you-go OPENAI_API_KEY into Codex account sessions
  delete env.OPENAI_API_KEY;
  delete env.OPENAI_BASE_URL;
  if (profileDir && path.isAbsolute(profileDir)) {
    fs.mkdirSync(profileDir, { recursive: true });
    env.CODEX_HOME = profileDir;
  }
  return env;
}

export function parseCodexDevicePrompt(
  rawOutput: string
): { authorizationUrl: string; userCode: string } | null {
  const clean = stripVTControlCharacters(rawOutput);
  const lines = clean
    .split(/\r?\n/)
    .slice(0, -1)
    .map((l) => l.trim());
  const hasDeviceUrl = lines.some((l) => /^https:\/\/auth\.openai\.com\/codex\/device\/?$/i.test(l));
  if (!hasDeviceUrl) return null;
  const userCode = lines.find((l) => /^[A-Z0-9]{4,8}-[A-Z0-9]{4,8}$/.test(l));
  return userCode ? { authorizationUrl: DEVICE_URL, userCode } : null;
}

interface CodexRpcResult {
  initialized: boolean;
  account: AccountIdentityDTO | null;
  models: DiscoveredModel[];
  usageState: UsageStatusState;
  usageSnapshot: Omit<ProviderUsageSnapshotDTO, 'connectionId' | 'localUsage'> | null;
  usageLimitReached: boolean;
  usageLimitNote: string | null;
  usageResetsAt: string | null;
  error?: string;
}

interface ActiveCodexFlow {
  status: AuthFlowStatusDTO;
  child: ChildProcess | null;
  loginId?: string;
  timer: ReturnType<typeof setTimeout>;
  profileDir?: string | null;
  exePath: string;
}

/**
 * Official OpenAI Codex App Server & Native CLI Authentication Adapter.
 * Uses `codex app-server --stdio` JSON-RPC (`initialize`, `account/read`,
 * `account/rateLimits/read`, `model/list`, `account/login/start`, `thread/start`, `turn/start`)
 * and official `codex login --device-auth`.
 * Preserves existing `~/.codex` config for the primary account and uses isolated `CODEX_HOME`
 * directories for additional accounts. Never extracts raw tokens or silently switches to API billing.
 */
export class CodexAuthAdapter implements ProviderAuthAdapter {
  readonly providerType = 'openai_codex' as const;
  readonly supportsAccountSignIn = true;
  readonly supportsDeviceCode = true;
  readonly supportsMultipleAccounts = true;

  private readonly activeFlows = new Map<string, ActiveCodexFlow>();

  constructor(private readonly customExecutableOverride?: string) {}

  private async resolveExecutable(customPath?: string | null): Promise<string | null> {
    const override = customPath?.trim() || this.customExecutableOverride?.trim();
    if (override && isSafeFile(override)) return override;

    const locator = process.platform === 'win32' ? 'where.exe' : 'which';
    const candidates =
      process.platform === 'win32' ? ['codex.exe', 'codex.cmd', 'codex'] : ['codex'];
    for (const bin of candidates) {
      try {
        const { stdout } = await execFileAsync(locator, [bin], {
          timeout: 3000,
          windowsHide: true,
        });
        const match = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.length > 0 && isSafeFile(l));
        if (match) return match;
      } catch {
        // continue
      }
    }

    for (const stdPath of getStandardWindowsCodexPaths()) {
      if (isSafeFile(stdPath)) return stdPath;
    }
    return null;
  }

  async getRuntimeVersion(resolvedPath: string): Promise<string | null> {
    if (!isSafeFile(resolvedPath)) return null;
    try {
      const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolvedPath);
      const { stdout, stderr } = isWinCmd
        ? await execFileAsync('cmd.exe', ['/d', '/s', '/c', resolvedPath, '--version'], {
            timeout: 4000,
            windowsHide: true,
          })
        : await execFileAsync(resolvedPath, ['--version'], {
            timeout: 4000,
            windowsHide: true,
          });
      const firstLine = `${stdout}\n${stderr}`
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0);
      return firstLine ? firstLine.slice(0, 120) : null;
    } catch {
      return null;
    }
  }

  async detectRuntime(customPath?: string | null): Promise<RuntimeDetectionDTO> {
    const resolvedPath = await this.resolveExecutable(customPath);
    const version = resolvedPath ? await this.getRuntimeVersion(resolvedPath) : null;
    return {
      providerType: this.providerType,
      installed: Boolean(resolvedPath),
      resolvedPath,
      version,
      runtimeName: 'OpenAI Codex CLI & App Server',
      installUrl: 'https://developers.openai.com/codex/cli/',
      installGuidance:
        'Install OpenAI Codex CLI (`npm install -g @openai/codex`) or the official Codex desktop app, then sign in with your ChatGPT account.',
      supportsAccountSignIn: true,
      supportsDeviceCode: true,
      supportsMultipleAccounts: true,
      detectedAt: new Date().toISOString(),
    };
  }

  private async queryAppServer(
    exePath: string,
    profileDir?: string | null,
    options: { includeModels?: boolean; includeRateLimits?: boolean; timeoutMs?: number } = {}
  ): Promise<CodexRpcResult> {
    const timeoutMs = options.timeoutMs ?? 8_000;
    const env = buildCodexEnv(profileDir);

    return new Promise<CodexRpcResult>((resolve) => {
      let finished = false;
      let child: ChildProcess | null = null;
      let stdoutBuf = '';
      let initialized = false;
      let accountDone = false;
      let modelsDone = !options.includeModels;
      let rateLimitsDone = !options.includeRateLimits;
      let usageReadDone = !options.includeRateLimits;

      let account: AccountIdentityDTO | null = null;
      const models: DiscoveredModel[] = [];
      let rawRateLimits: RawCodexRateLimitsResponse | null = null;
      let rawAccountUsage: RawCodexAccountUsageResponse | null = null;
      let rpcError: string | undefined;

      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        killProcessCleanly(child);
        const parsedUsage = account
          ? parseCodexUsageResponse(rawRateLimits, rawAccountUsage)
          : {
              usageState: 'unavailable' as UsageStatusState,
              usageSnapshot: null,
              usageLimitNote: null,
              usageResetsAt: null,
            };
        resolve({
          initialized,
          account,
          models,
          usageState: parsedUsage.usageState,
          usageSnapshot: parsedUsage.usageSnapshot,
          usageLimitReached: parsedUsage.usageState === 'exhausted',
          usageLimitNote: parsedUsage.usageLimitNote,
          usageResetsAt: parsedUsage.usageResetsAt,
          error: rpcError,
        });
      };

      const checkAllDone = () => {
        if (initialized && accountDone && modelsDone && rateLimitsDone) {
          if (usageReadDone) {
            finish();
          } else {
            // Do not hang if an older Codex CLI/mock does not implement account/usage/read
            setTimeout(() => finish(), 350).unref?.();
          }
        }
      };

      const timer = setTimeout(() => {
        if (!initialized) rpcError = 'Timed out waiting for Codex App Server handshake.';
        finish();
      }, timeoutMs);
      timer.unref?.();

      try {
        child = spawnBinary(exePath, ['app-server', '--stdio'], env);
      } catch (err) {
        rpcError = err instanceof Error ? err.message : String(err);
        finish();
        return;
      }

      const send = (payload: Record<string, unknown>) => {
        try {
          child?.stdin?.write(`${JSON.stringify(payload)}\n`);
        } catch {
          // ignore
        }
      };

      child.stderr?.resume(); // Never retain or log raw CLI stderr that could include sensitive auth details
      child.on('error', (err) => {
        rpcError = err.message;
        finish();
      });
      child.on('close', () => {
        finish();
      });

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        if (finished) return;
        stdoutBuf += chunk;
        let idx: number;
        while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (!line) continue;
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }

          if (msg.id === 1 && !initialized) {
            if (msg.error) {
              rpcError = String((msg.error as { message?: string }).message ?? 'Initialize failed');
              finish();
              return;
            }
            initialized = true;
            send({ method: 'initialized' });
            send({ id: 2, method: 'account/read', params: { refreshToken: false } });
            if (options.includeModels) {
              send({ id: 3, method: 'model/list', params: {} });
            }
            if (options.includeRateLimits) {
              send({ id: 4, method: 'account/rateLimits/read', params: {} });
              send({ id: 5, method: 'account/usage/read', params: {} });
            }
            continue;
          }

          if (msg.id === 2) {
            accountDone = true;
            const res = msg.result as
              | {
                  account?: {
                    type?: string;
                    email?: string;
                    planType?: string;
                    workspaceName?: string | null;
                  } | null;
                  userId?: string | null;
                  workspaceRouting?: { chatgptAccountId?: string | null } | null;
                }
              | undefined;
            if (res?.account && (res.account.email || res.account.type)) {
              const plan = res.account.planType
                ? res.account.planType.charAt(0).toUpperCase() + res.account.planType.slice(1)
                : null;
              account = {
                email: res.account.email ?? null,
                label: res.account.workspaceName || res.account.email || 'ChatGPT Account',
                plan,
                externalId: res.workspaceRouting?.chatgptAccountId ?? res.userId ?? null,
                identityAvailable: Boolean(res.account.email),
                authMode: res.account.type === 'apiKey' ? 'api_key' : 'chatgpt_account',
              };
            } else {
              account = null;
            }
            checkAllDone();
            continue;
          }

          if (msg.method === 'account/rateLimits/updated' && msg.params) {
            rawRateLimits = msg.params as RawCodexRateLimitsResponse;
            continue;
          }

          if (msg.id === 3) {
            modelsDone = true;
            const res = msg.result as
              | {
                  data?: Array<{
                    id?: string;
                    model?: string;
                    displayName?: string;
                    description?: string | null;
                    hidden?: boolean;
                    inputModalities?: string[];
                    supportedReasoningEfforts?: Array<{
                      reasoningEffort?: string;
                      description?: string;
                    }>;
                    defaultReasoningEffort?: string | null;
                  }>;
                }
              | undefined;
            for (const item of res?.data ?? []) {
              const id = item.id || item.model;
              if (!id || item.hidden) continue;
              models.push({
                modelId: id,
                displayName: item.displayName || id,
                description: item.description ?? null,
                supportedReasoningEfforts: (item.supportedReasoningEfforts ?? [])
                  .filter((e): e is { reasoningEffort: string; description: string } =>
                    Boolean(e.reasoningEffort)
                  )
                  .map((e) => ({
                    reasoningEffort: e.reasoningEffort,
                    description: e.description || '',
                  })),
                defaultReasoningEffort: item.defaultReasoningEffort ?? null,
                capabilities: [
                  'native_agent_execution',
                  'text_generation',
                  'reasoning',
                  'tool_calling',
                  ...(item.inputModalities?.includes('image') ? (['vision'] as const) : []),
                ],
              });
            }
            checkAllDone();
            continue;
          }

          if (msg.id === 4) {
            rateLimitsDone = true;
            if (!msg.error && msg.result) {
              rawRateLimits = msg.result as RawCodexRateLimitsResponse;
            }
            checkAllDone();
            continue;
          }

          if (msg.id === 5) {
            usageReadDone = true;
            if (!msg.error && msg.result) {
              rawAccountUsage = msg.result as RawCodexAccountUsageResponse;
            }
            checkAllDone();
          }
        }
      });

      send({
        id: 1,
        method: 'initialize',
        params: {
          clientInfo: {
            name: 'acquisition-os',
            title: 'Acquisition OS',
            version: '0.1.0',
          },
          capabilities: { experimentalApi: true },
        },
      });
    });
  }

  async checkAuthentication(ctx: AuthAdapterContext): Promise<AuthVerificationResult> {
    const runtime = await this.detectRuntime(ctx.cliPathOverride ?? ctx.connection?.cliPath);
    if (!runtime.installed || !runtime.resolvedPath) {
      return {
        authState: 'not_configured',
        runtime,
        checks: {
          runtimeInstalled: false,
          runtimeRunning: false,
          protocolInitialized: false,
          modelCatalogAvailable: false,
          accountAuthenticated: false,
          executionAuthorized: false,
          usageAvailable: false,
        },
        account: null,
        models: [],
        existingSystemSessionDetected: false,
        usageLimitNote: null,
        usageResetsAt: null,
        message: 'OpenAI Codex CLI is not installed yet. Install Codex to sign in with your ChatGPT account.',
      };
    }

    const profileDir = ctx.profileDir ?? ctx.connection?.profileDir ?? null;
    const rpc = await this.queryAppServer(runtime.resolvedPath, profileDir, {
      includeModels: true,
      includeRateLimits: true,
    });

    const enrichedRuntime: RuntimeDetectionDTO = {
      ...runtime,
      running: rpc.initialized,
    };

    if (!rpc.initialized) {
      return {
        authState: 'auth_failed',
        runtime: enrichedRuntime,
        checks: {
          runtimeInstalled: true,
          runtimeRunning: false,
          protocolInitialized: false,
          modelCatalogAvailable: false,
          accountAuthenticated: false,
          executionAuthorized: false,
          usageAvailable: false,
        },
        account: null,
        models: [],
        existingSystemSessionDetected: false,
        usageLimitNote: null,
        usageResetsAt: null,
        message: rpc.error || 'Codex App Server did not respond to initialization.',
      };
    }

    if (!rpc.account) {
      return {
        authState: 'not_signed_in',
        runtime: enrichedRuntime,
        checks: {
          runtimeInstalled: true,
          runtimeRunning: true,
          protocolInitialized: true,
          modelCatalogAvailable: rpc.models.length > 0,
          accountAuthenticated: false,
          executionAuthorized: false,
          usageAvailable: false,
        },
        account: null,
        models: [],
        existingSystemSessionDetected: false,
        usageLimitNote: null,
        usageResetsAt: null,
        message: 'Codex is installed but not signed in. Click Sign in to authenticate in your browser.',
      };
    }

    // An account with exhausted usage MUST remain 'authenticated' (never signed out!).
    // Its quota exhaustion is represented separately via usageState: 'exhausted' & executionAuthorized: false.
    const authState: AIAuthState = 'authenticated';
    const identityStr = rpc.account.email
      ? `${rpc.account.email}${rpc.account.plan ? ` (${rpc.account.plan})` : ''}`
      : 'ChatGPT account';

    return {
      authState,
      usageState: rpc.usageState,
      runtime: enrichedRuntime,
      checks: {
        runtimeInstalled: true,
        runtimeRunning: true,
        protocolInitialized: true,
        modelCatalogAvailable: rpc.models.length > 0,
        accountAuthenticated: true,
        executionAuthorized: !rpc.usageLimitReached,
        usageAvailable: !rpc.usageLimitReached,
      },
      account: rpc.account,
      models: rpc.models,
      existingSystemSessionDetected: !profileDir,
      usageSnapshot: rpc.usageSnapshot,
      usageLimitNote: rpc.usageLimitNote,
      usageResetsAt: rpc.usageResetsAt,
      message: rpc.usageLimitReached
        ? `Connected — Usage limit reached (${identityStr}).`
        : `Authenticated as ${identityStr} (${rpc.models.length} model${rpc.models.length === 1 ? '' : 's'} available).`,
    };
  }

  async getAccountIdentity(ctx: AuthAdapterContext): Promise<AccountIdentityDTO | null> {
    const check = await this.checkAuthentication(ctx);
    return check.account;
  }

  async listModels(ctx: AuthAdapterContext): Promise<DiscoveredModel[]> {
    const check = await this.checkAuthentication(ctx);
    return check.models;
  }

  async verifyConnection(ctx: AuthAdapterContext): Promise<AuthVerificationResult> {
    return this.checkAuthentication(ctx);
  }

  async startAuthentication(
    ctx: AuthAdapterContext,
    options: StartAuthOptions
  ): Promise<AuthFlowStatusDTO> {
    const runtime = await this.detectRuntime(options.cliPathOverride ?? ctx.cliPathOverride ?? ctx.connection?.cliPath);
    const nowIso = new Date().toISOString();
    if (!runtime.installed || !runtime.resolvedPath) {
      return {
        flowId: crypto.randomUUID(),
        attemptId: options.attemptId,
        connectionId: options.connectionId,
        providerType: this.providerType,
        method: options.method === 'device_code' ? 'device_code' : 'browser',
        state: 'not_configured',
        authorizationUrl: null,
        userCode: null,
        requiresCodeInput: false,
        codePromptHint: null,
        canRetry: true,
        startedAt: nowIso,
        expiresAt: null,
        message: 'Install OpenAI Codex CLI first before signing in.',
        account: null,
        error: 'Codex CLI executable not found.',
      };
    }

    const profileDir = options.profileDir ?? ctx.profileDir ?? ctx.connection?.profileDir ?? null;
    if (options.method === 'device_code') {
      return this.startDeviceCodeFlow(runtime.resolvedPath, profileDir, ctx, options);
    }
    return this.startBrowserAppServerFlow(runtime.resolvedPath, profileDir, ctx, options);
  }

  private async startBrowserAppServerFlow(
    exePath: string,
    profileDir: string | null,
    ctx: AuthAdapterContext,
    options: StartAuthOptions
  ): Promise<AuthFlowStatusDTO> {
    const flowId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + AUTH_TIMEOUT_MS).toISOString();
    const env = buildCodexEnv(profileDir);

    const status: AuthFlowStatusDTO = {
      flowId,
      attemptId: options.attemptId,
      connectionId: options.connectionId,
      providerType: this.providerType,
      method: 'browser',
      state: 'auth_initiated',
      authorizationUrl: null,
      userCode: null,
      requiresCodeInput: false,
      codePromptHint: null,
      canRetry: false,
      startedAt: nowIso,
      expiresAt,
      message: 'Starting official OpenAI Codex browser sign-in...',
      account: null,
      error: null,
    };

    const child = spawnBinary(exePath, ['app-server', '--stdio'], env);
    child.stderr?.resume();

    const timer = setTimeout(() => {
      const f = this.activeFlows.get(flowId);
      if (!f) return;
      if (
        f.status.state === 'auth_initiated' ||
        f.status.state === 'waiting_for_browser_auth' ||
        f.status.state === 'verifying_auth'
      ) {
        f.status.state = 'auth_expired';
        f.status.canRetry = true;
        f.status.error = 'Sign-in timed out after 5 minutes. Start sign-in again.';
        f.status.message = f.status.error;
        killProcessCleanly(f.child);
        f.child = null;
        options.onFlowUpdate?.({ ...f.status });
      }
    }, AUTH_TIMEOUT_MS);
    timer.unref?.();

    const activeFlow: ActiveCodexFlow = { status, child, timer, profileDir, exePath };
    this.activeFlows.set(flowId, activeFlow);

    return new Promise<AuthFlowStatusDTO>((resolveStart) => {
      let startSettled = false;
      let stdoutBuf = '';
      let initialized = false;

      const settleStart = () => {
        if (startSettled) return;
        startSettled = true;
        resolveStart({ ...status });
      };

      const startTimer = setTimeout(() => {
        if (!startSettled) {
          status.state = 'waiting_for_browser_auth';
          status.message = 'Waiting for Codex browser authorization link...';
          settleStart();
        }
      }, 10_000);
      startTimer.unref?.();

      const send = (payload: Record<string, unknown>) => {
        try {
          child.stdin?.write(`${JSON.stringify(payload)}\n`);
        } catch {
          // ignore
        }
      };

      child.on('error', (err) => {
        clearTimeout(startTimer);
        status.state = 'auth_failed';
        status.canRetry = true;
        status.error = err.message;
        status.message = `Failed to start Codex sign-in: ${err.message}`;
        killProcessCleanly(child);
        activeFlow.child = null;
        options.onFlowUpdate?.({ ...status });
        settleStart();
      });

      child.on('close', () => {
        clearTimeout(startTimer);
        activeFlow.child = null;
        if (status.state === 'waiting_for_browser_auth' || status.state === 'auth_initiated') {
          status.state = 'not_signed_in';
          status.canRetry = true;
          status.message = 'Browser sign-in ended before completion.';
          options.onFlowUpdate?.({ ...status });
        }
        settleStart();
      });

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        stdoutBuf += chunk;
        let idx: number;
        while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (!line) continue;
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }

          if (msg.id === 1 && !initialized) {
            initialized = true;
            send({ method: 'initialized' });
            send({ id: 2, method: 'account/login/start', params: { type: 'chatgpt' } });
            continue;
          }

          if (msg.id === 2) {
            clearTimeout(startTimer);
            if (msg.error) {
              const errMsg = String((msg.error as { message?: string }).message ?? 'Login start failed');
              status.state = 'auth_failed';
              status.canRetry = true;
              status.error = errMsg;
              status.message = errMsg;
              killProcessCleanly(child);
              options.onFlowUpdate?.({ ...status });
              settleStart();
              return;
            }
            const res = msg.result as { loginId?: string; authUrl?: string } | undefined;
            if (res?.loginId) activeFlow.loginId = res.loginId;
            if (res?.authUrl && ALLOWED_AUTH_URL_RE.test(res.authUrl)) {
              status.authorizationUrl = res.authUrl;
              status.state = 'waiting_for_browser_auth';
              status.message = 'Complete sign-in in your browser to connect your ChatGPT account.';
              if (ctx.openExternalUrl) {
                void ctx.openExternalUrl(res.authUrl).catch(() => {});
              }
            }
            options.onFlowUpdate?.({ ...status });
            settleStart();
            continue;
          }

          if (msg.method === 'account/login/completed') {
            const params = msg.params as { success?: boolean; error?: string | null } | undefined;
            clearTimeout(activeFlow.timer);
            killProcessCleanly(child);
            activeFlow.child = null;

            if (params?.success) {
              status.state = 'verifying_auth';
              status.message = 'Sign-in received — verifying account details...';
              options.onFlowUpdate?.({ ...status });
              void this.checkAuthentication({
                ...ctx,
                profileDir,
                cliPathOverride: exePath,
              }).then(async (verified) => {
                status.state = verified.authState;
                status.account = verified.account;
                status.message = verified.message;
                status.canRetry = verified.authState !== 'authenticated';
                status.error =
                  verified.authState === 'authenticated' || verified.authState === 'usage_limit_reached'
                    ? null
                    : verified.message;
                options.onFlowUpdate?.({ ...status });
                if (options.onVerified) await options.onVerified(verified);
              });
            } else {
              status.state = 'auth_failed';
              status.canRetry = true;
              status.error = params?.error || 'ChatGPT sign-in was not completed.';
              status.message = status.error;
              options.onFlowUpdate?.({ ...status });
            }
          }
        }
      });

      send({
        id: 1,
        method: 'initialize',
        params: {
          clientInfo: { name: 'acquisition-os', title: 'Acquisition OS', version: '0.1.0' },
          capabilities: { experimentalApi: true },
        },
      });
    });
  }

  private async startDeviceCodeFlow(
    exePath: string,
    profileDir: string | null,
    ctx: AuthAdapterContext,
    options: StartAuthOptions
  ): Promise<AuthFlowStatusDTO> {
    const flowId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + AUTH_TIMEOUT_MS).toISOString();
    const env = buildCodexEnv(profileDir);

    const status: AuthFlowStatusDTO = {
      flowId,
      attemptId: options.attemptId,
      connectionId: options.connectionId,
      providerType: this.providerType,
      method: 'device_code',
      state: 'auth_initiated',
      authorizationUrl: DEVICE_URL,
      userCode: null,
      requiresCodeInput: false,
      codePromptHint: null,
      canRetry: false,
      startedAt: nowIso,
      expiresAt,
      message: 'Requesting official OpenAI device sign-in code...',
      account: null,
      error: null,
    };

    const child = spawnBinary(exePath, ['login', '--device-auth'], env);

    const timer = setTimeout(() => {
      const f = this.activeFlows.get(flowId);
      if (!f) return;
      if (f.status.state === 'waiting_for_browser_auth' || f.status.state === 'auth_initiated') {
        f.status.state = 'auth_expired';
        f.status.canRetry = true;
        f.status.error = 'Device sign-in code expired. Start sign-in again for a fresh code.';
        f.status.message = f.status.error;
        killProcessCleanly(f.child);
        f.child = null;
        options.onFlowUpdate?.({ ...f.status });
      }
    }, AUTH_TIMEOUT_MS);
    timer.unref?.();

    const activeFlow: ActiveCodexFlow = { status, child, timer, profileDir, exePath };
    this.activeFlows.set(flowId, activeFlow);

    return new Promise<AuthFlowStatusDTO>((resolveStart) => {
      let startSettled = false;
      let outputBuf = '';

      const settleStart = () => {
        if (startSettled) return;
        startSettled = true;
        resolveStart({ ...status });
      };

      const startTimer = setTimeout(() => {
        if (status.state === 'auth_initiated') status.state = 'waiting_for_browser_auth';
        settleStart();
      }, 10_000);
      startTimer.unref?.();

      const handleChunk = (chunk: string) => {
        if (outputBuf.length < 16_384) outputBuf += chunk;
        if (!status.userCode) {
          const prompt = parseCodexDevicePrompt(outputBuf);
          if (prompt) {
            clearTimeout(startTimer);
            status.state = 'waiting_for_browser_auth';
            status.authorizationUrl = prompt.authorizationUrl;
            status.userCode = prompt.userCode;
            status.message = `Enter code ${prompt.userCode} at ${prompt.authorizationUrl} to finish sign-in.`;
            if (ctx.openExternalUrl) {
              void ctx.openExternalUrl(prompt.authorizationUrl).catch(() => {});
            }
            options.onFlowUpdate?.({ ...status });
            settleStart();
          }
        }
      };

      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', handleChunk);
      child.stderr?.on('data', handleChunk);

      child.on('error', (err) => {
        clearTimeout(startTimer);
        clearTimeout(timer);
        status.state = 'auth_failed';
        status.canRetry = true;
        status.error = err.message;
        status.message = `Could not launch Codex device sign-in: ${err.message}`;
        activeFlow.child = null;
        options.onFlowUpdate?.({ ...status });
        settleStart();
      });

      child.on('close', (code) => {
        clearTimeout(startTimer);
        clearTimeout(timer);
        activeFlow.child = null;
        if (status.state === 'cancelled' || status.state === 'disconnected') {
          settleStart();
          return;
        }
        if (code === 0) {
          status.state = 'verifying_auth';
          status.message = 'Authorization complete — verifying account...';
          options.onFlowUpdate?.({ ...status });
          void this.checkAuthentication({
            ...ctx,
            profileDir,
            cliPathOverride: exePath,
          }).then(async (verified) => {
            status.state = verified.authState;
            status.account = verified.account;
            status.message = verified.message;
            status.canRetry = verified.authState !== 'authenticated';
            status.error =
              verified.authState === 'authenticated' || verified.authState === 'usage_limit_reached'
                ? null
                : verified.message;
            options.onFlowUpdate?.({ ...status });
            if (options.onVerified) await options.onVerified(verified);
            settleStart();
          });
        } else {
          status.state = 'auth_failed';
          status.canRetry = true;
          status.error = /device.{0,40}(disabled|not enabled|not allowed)/i.test(outputBuf)
            ? 'Device-code login is disabled in your ChatGPT security settings. Use browser sign-in or enable device login.'
            : 'Device sign-in did not complete. Try signing in again.';
          status.message = status.error;
          options.onFlowUpdate?.({ ...status });
          settleStart();
        }
      });
    });
  }

  getAuthFlowStatus(flowId: string): AuthFlowStatusDTO | null {
    const flow = this.activeFlows.get(flowId);
    return flow ? { ...flow.status } : null;
  }

  async cancelAuthentication(flowId: string): Promise<{ cancelled: boolean }> {
    const flow = this.activeFlows.get(flowId);
    if (!flow) return { cancelled: false };
    if (flow.status.state === 'authenticated' || flow.status.state === 'usage_limit_reached') {
      return { cancelled: false };
    }
    clearTimeout(flow.timer);
    flow.status.state = 'cancelled';
    flow.status.canRetry = true;
    flow.status.message = 'Sign-in cancelled.';
    flow.status.error = null;
    if (flow.child && flow.loginId) {
      try {
        flow.child.stdin?.write(
          `${JSON.stringify({ id: 99, method: 'account/login/cancel', params: { loginId: flow.loginId } })}\n`
        );
      } catch {
        // ignore
      }
    }
    killProcessCleanly(flow.child);
    flow.child = null;
    return { cancelled: true };
  }

  async disconnectAccount(ctx: AuthAdapterContext): Promise<{ disconnected: boolean; message: string }> {
    // Only invoke `codex logout` on isolated app-managed profiles so we never unexpectedly wipe ~/.codex
    const profileDir = ctx.profileDir ?? ctx.connection?.profileDir;
    if (profileDir && path.isAbsolute(profileDir)) {
      const runtime = await this.detectRuntime(ctx.cliPathOverride ?? ctx.connection?.cliPath);
      if (runtime.installed && runtime.resolvedPath) {
        const env = buildCodexEnv(profileDir);
        await new Promise<void>((resolve) => {
          const proc = spawnBinary(runtime.resolvedPath!, ['logout'], env);
          proc.stderr?.resume();
          proc.stdout?.resume();
          const t = setTimeout(() => {
            killProcessCleanly(proc);
            resolve();
          }, 4000);
          t.unref?.();
          proc.on('close', () => {
            clearTimeout(t);
            resolve();
          });
          proc.on('error', () => {
            clearTimeout(t);
            resolve();
          });
        });
      }
      return {
        disconnected: true,
        message: 'Signed out of isolated Codex account profile.',
      };
    }

    return {
      disconnected: true,
      message:
        'Disconnected from Acquisition OS while preserving your existing ~/.codex CLI login untouched.',
    };
  }

  async executeNativeTask(
    ctx: AuthAdapterContext,
    prompt: string,
    options: { model?: string; systemPrompt?: string; timeoutMs?: number } = {}
  ): Promise<NativeTaskResult> {
    const runtime = await this.detectRuntime(ctx.cliPathOverride ?? ctx.connection?.cliPath);
    if (!runtime.installed || !runtime.resolvedPath) {
      throw new Error('OpenAI Codex runtime is not installed.');
    }
    const start = Date.now();
    const timeoutMs = options.timeoutMs ?? 45_000;
    const env = buildCodexEnv(ctx.profileDir ?? ctx.connection?.profileDir);

    return new Promise<NativeTaskResult>((resolve, reject) => {
      let finished = false;
      let stdoutBuf = '';
      let threadId: string | null = null;
      let collected = '';
      let modelUsed = options.model ?? ctx.connection?.defaultModel ?? 'codex-default';
      const child = spawnBinary(runtime.resolvedPath!, ['app-server', '--stdio'], env);
      child.stderr?.resume();

      const done = (err?: Error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        killProcessCleanly(child);
        if (err) reject(err);
        else {
          resolve({
            text: collected.trim() || 'Task completed via Codex App Server.',
            modelId: modelUsed,
            latencyMs: Date.now() - start,
            runtimeName: 'OpenAI Codex App Server',
          });
        }
      };

      const timer = setTimeout(() => done(new Error('Codex App Server task timed out')), timeoutMs);
      timer.unref?.();

      const send = (payload: Record<string, unknown>) => {
        try {
          child.stdin?.write(`${JSON.stringify(payload)}\n`);
        } catch {
          // ignore
        }
      };

      child.on('error', (err) => done(err));
      child.on('close', () => {
        if (!finished) done(new Error('Codex App Server exited before completing turn.'));
      });

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        stdoutBuf += chunk;
        let idx: number;
        while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (!line) continue;
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }

          if (msg.id === 1) {
            send({ method: 'initialized' });
            send({
              id: 2,
              method: 'thread/start',
              params: {
                ...(options.model ? { model: options.model } : {}),
                sandbox: 'read-only',
                approvalPolicy: 'never',
              },
            });
            continue;
          }

          if (msg.id === 2) {
            if (msg.error) {
              done(new Error(String((msg.error as { message?: string }).message ?? 'thread/start failed')));
              return;
            }
            const res = msg.result as { thread?: { id?: string }; model?: string } | undefined;
            threadId = res?.thread?.id ?? null;
            if (res?.model) modelUsed = res.model;
            if (!threadId) {
              done(new Error('Codex App Server did not return a thread ID'));
              return;
            }
            const combinedPrompt = options.systemPrompt
              ? `${options.systemPrompt}\n\n${prompt}`
              : prompt;
            send({
              id: 3,
              method: 'turn/start',
              params: {
                threadId,
                input: [{ type: 'text', text: combinedPrompt }],
              },
            });
            continue;
          }

          if (msg.id === 3 && msg.error) {
            done(new Error(String((msg.error as { message?: string }).message ?? 'turn/start failed')));
            return;
          }

          if (msg.method === 'item/agentMessage/delta') {
            const p = msg.params as { delta?: string } | undefined;
            if (p?.delta) collected += p.delta;
          } else if (msg.method === 'turn/completed') {
            const p = msg.params as { turn?: { status?: string; error?: { message?: string } } } | undefined;
            if (p?.turn?.status === 'failed') {
              done(new Error(p.turn.error?.message || 'Codex turn failed (check usage limits)'));
            } else {
              done();
            }
          }
        }
      });

      send({
        id: 1,
        method: 'initialize',
        params: {
          clientInfo: { name: 'acquisition-os', title: 'Acquisition OS', version: '0.1.0' },
          capabilities: { experimentalApi: true },
        },
      });
    });
  }
}
