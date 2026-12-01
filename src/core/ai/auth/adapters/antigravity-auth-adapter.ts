import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AccountIdentityDTO,
  AuthFlowStatusDTO,
  AuthVerificationChecksDTO,
  RuntimeDetectionDTO,
} from '../../../../shared/types';
import type { DiscoveredModel } from '../../types';
import type {
  AuthAdapterContext,
  AuthVerificationResult,
  NativeTaskResult,
  ProviderAuthAdapter,
  StartAuthOptions,
} from '../types';

const execFileAsync = promisify(execFile);
const UNSAFE_CLI_CHARS = /[&|;<>^%!\r\n"`$]/;
const ANTIGRAVITY_AUTH_PREFIX = 'Open the following link to authenticate the ACP server:';
const GOOGLE_AUTH_URL_RE = /https:\/\/accounts\.google\.com\/[^\s"'<>]+/i;
const CODE_PROMPT_RE = /paste the authorization code|full URL of the page you land on/i;
const AUTH_TIMEOUT_MS = 5 * 60_000;
const PROFILE_VERIFIED_MARKER = '.agy-auth-verified.json';

function isSafeFile(p: string): boolean {
  if (!p || UNSAFE_CLI_CHARS.test(p)) return false;
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function getStandardWindowsAgyPaths(): string[] {
  if (process.platform !== 'win32') return [];
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return [
    path.join(localAppData, 'agy', 'bin', 'agy.exe'),
    path.join(localAppData, 'Programs', 'Antigravity', 'bin', 'agy.exe'),
    path.join(localAppData, 'Programs', 'Antigravity', 'antigravity.exe'),
  ];
}

/**
 * IMPORTANT: `agy acp --app-data-dir` requires a RELATIVE folder name under `--gemini-dir`
 * (absolute paths fail on Windows with `must not be absolute`). Always pair absolute
 * `--gemini-dir` with relative `--app-data-dir agy-profile`.
 */
function buildAgyArgs(subArgs: string[], profileDir?: string | null): string[] {
  if (profileDir && path.isAbsolute(profileDir)) {
    const geminiDir = path.join(profileDir, 'gemini');
    fs.mkdirSync(geminiDir, { recursive: true });
    return [...subArgs, '--gemini-dir', geminiDir, '--app-data-dir', 'agy-profile'];
  }
  return subArgs;
}

function buildCleanAgyEnv(profileDir?: string | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Never leak pay-as-you-go Gemini API keys or Vertex env vars into Antigravity ACP account sessions
  delete env.GEMINI_API_KEY;
  delete env.GOOGLE_API_KEY;
  delete env.GOOGLE_APPLICATION_CREDENTIALS;
  delete env.ELECTRON_RUN_AS_NODE;
  if (profileDir && path.isAbsolute(profileDir)) {
    const geminiDir = path.join(profileDir, 'gemini');
    fs.mkdirSync(geminiDir, { recursive: true });
    env.GEMINI_HOME = geminiDir;
    env.AGY_ACP_FORCE_FILE_STORAGE = '1';
  }
  return env;
}

function profileMarkerPath(profileDir: string): string {
  return path.join(profileDir, PROFILE_VERIFIED_MARKER);
}

function hasVerifiedIsolatedProfile(profileDir?: string | null): boolean {
  if (!profileDir || !path.isAbsolute(profileDir)) return false;
  try {
    const raw = fs.readFileSync(profileMarkerPath(profileDir), 'utf8');
    const parsed = JSON.parse(raw) as { verified?: boolean };
    return Boolean(parsed.verified);
  } catch {
    return false;
  }
}

function markIsolatedProfileVerified(profileDir: string): void {
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(
    profileMarkerPath(profileDir),
    JSON.stringify({ verified: true, verifiedAt: new Date().toISOString() }),
    'utf8'
  );
}

function clearIsolatedProfileMarker(profileDir?: string | null): void {
  if (!profileDir || !path.isAbsolute(profileDir)) return;
  try {
    fs.rmSync(profileMarkerPath(profileDir), { force: true });
  } catch {
    // ignore
  }
}

function spawnBinary(exePath: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess {
  const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exePath);
  if (isWinCmd) {
    return spawn('cmd.exe', ['/d', '/s', '/c', exePath, ...args], {
      cwd: os.homedir(),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  }
  return spawn(exePath, args, {
    cwd: os.homedir(),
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

export function extractAntigravityAuthUrl(line: string): string | null {
  const trimmed = line.trim();
  if (trimmed.startsWith(ANTIGRAVITY_AUTH_PREFIX)) {
    const candidate = trimmed.slice(ANTIGRAVITY_AUTH_PREFIX.length).trim();
    if (/^https:\/\/accounts\.google\.com\//i.test(candidate)) return candidate;
  }
  const m = trimmed.match(GOOGLE_AUTH_URL_RE);
  return m ? m[0] : null;
}

function classifyLoginFailure(rawOutput: string): {
  state: 'auth_failed' | 'auth_expired';
  message: string;
} {
  if (/expired|code_expired|timed out/i.test(rawOutput)) {
    return {
      state: 'auth_expired',
      message: 'That authorization code has expired. Start Google sign-in again to get a fresh code.',
    };
  }
  if (/invalid_grant|malformed auth code|invalid code|bad request/i.test(rawOutput)) {
    return {
      state: 'auth_failed',
      message:
        'Google rejected the authorization code (invalid or already used). Copy the fresh code from your browser or retry sign-in.',
    };
  }
  if (/state mismatch|csrf/i.test(rawOutput)) {
    return {
      state: 'auth_failed',
      message:
        'The callback state did not match this sign-in session. Start Google sign-in again from this window.',
    };
  }
  return {
    state: 'auth_failed',
    message: 'Google sign-in did not complete. Please retry and paste the full authorization code.',
  };
}

interface AcpCheckResult {
  initialized: boolean;
  sessionCreated: boolean;
  authExplicitlyDenied: boolean;
  authExpired: boolean;
  agentName: string | null;
  agentVersion: string | null;
  tierName: string | null;
  upgradeUri: string | null;
  models: DiscoveredModel[];
  currentModelId: string | null;
  error?: string;
}

interface ActiveAgyFlow {
  status: AuthFlowStatusDTO;
  child: ChildProcess | null;
  timer: ReturnType<typeof setTimeout>;
  profileDir: string | null;
  exePath: string;
  ctx: AuthAdapterContext;
  options: StartAuthOptions;
  outputTail: string;
  completionWaiter?: {
    resolve: (res: AuthVerificationResult) => void;
    reject: (err: Error) => void;
  };
}

/**
 * Official Google Antigravity Agent Client Protocol (ACP) Adapter.
 * - Uses unmodified `agy acp --stdio` and `agy acp --login`.
 * - Explicitly prompts for and submits the Google authorization code / callback URL to
 *   `agy acp --login`'s stdin (never logging or persisting the code, clearing it immediately).
 * - Separates runtime detection, protocol initialization, model catalog availability, and
 *   actual verified account authentication (model list alone NEVER marks an account authenticated!).
 * - Prevents isolated accounts or newly initiated sign-in attempts from inheriting a pre-existing
 *   host Antigravity session.
 */
export class AntigravityAuthAdapter implements ProviderAuthAdapter {
  readonly providerType = 'google_antigravity' as const;
  readonly supportsAccountSignIn = true;
  readonly supportsDeviceCode = false;
  readonly supportsMultipleAccounts = true;

  private readonly activeFlows = new Map<string, ActiveAgyFlow>();

  constructor(private readonly customExecutableOverride?: string) {}

  private async resolveExecutable(customPath?: string | null): Promise<string | null> {
    const override = customPath?.trim() || this.customExecutableOverride?.trim();
    if (override && isSafeFile(override)) return override;

    const locator = process.platform === 'win32' ? 'where.exe' : 'which';
    const candidates =
      process.platform === 'win32'
        ? ['agy.exe', 'agy.cmd', 'antigravity.exe', 'agy']
        : ['agy', 'antigravity'];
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

    for (const stdPath of getStandardWindowsAgyPaths()) {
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
      running: false,
      resolvedPath,
      version,
      runtimeName: 'Google Antigravity ACP Runtime',
      installUrl: 'https://antigravity.google/docs/ide/extensions/acp/',
      installGuidance:
        'Install the official Google Antigravity CLI (`agy`) from antigravity.google, then sign in with Google and submit the authorization code.',
      supportsAccountSignIn: true,
      supportsDeviceCode: false,
      supportsMultipleAccounts: true,
      detectedAt: new Date().toISOString(),
    };
  }

  private async probeAcpSession(
    exePath: string,
    profileDir?: string | null,
    timeoutMs = 15_000
  ): Promise<AcpCheckResult> {
    const args = buildAgyArgs(['acp', '--stdio'], profileDir);
    const env = buildCleanAgyEnv(profileDir);

    return new Promise<AcpCheckResult>((resolve) => {
      let finished = false;
      let stdoutBuf = '';
      let initialized = false;
      let sessionCreated = false;
      let authExplicitlyDenied = false;
      let authExpired = false;
      let agentName: string | null = null;
      let agentVersion: string | null = null;
      let tierName: string | null = null;
      let upgradeUri: string | null = null;
      let currentModelId: string | null = null;
      const models: DiscoveredModel[] = [];
      let rpcError: string | undefined;

      let child: ChildProcess | null = null;

      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        killProcessCleanly(child);
        resolve({
          initialized,
          sessionCreated,
          authExplicitlyDenied,
          authExpired,
          agentName,
          agentVersion,
          tierName,
          upgradeUri,
          models,
          currentModelId,
          error: rpcError,
        });
      };

      const timer = setTimeout(() => {
        if (!initialized) rpcError = 'Timed out initializing Antigravity ACP Server.';
        finish();
      }, timeoutMs);
      timer.unref?.();

      try {
        child = spawnBinary(exePath, args, env);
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

      child.stderr?.resume();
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
              rpcError = String((msg.error as { message?: string }).message ?? 'ACP initialize failed');
              finish();
              return;
            }
            initialized = true;
            const res = msg.result as
              | { agentInfo?: { name?: string; version?: string } }
              | undefined;
            agentName = res?.agentInfo?.name ?? 'Antigravity ACP Server';
            agentVersion = res?.agentInfo?.version ?? null;

            send({
              jsonrpc: '2.0',
              id: 2,
              method: 'session/new',
              params: { cwd: os.homedir(), mcpServers: [] },
            });
            continue;
          }

          if (msg.id === 2) {
            if (msg.error) {
              const errObj = msg.error as { code?: number; message?: string };
              rpcError = errObj.message || 'Authentication required';
              authExplicitlyDenied = true;
              authExpired = /expired|revoked|invalid_grant/i.test(rpcError);
              finish();
              return;
            }
            const res = msg.result as
              | {
                  sessionId?: string;
                  models?: {
                    currentModelId?: string;
                    availableModels?: Array<{ modelId?: string; name?: string }>;
                  };
                  _meta?: {
                    antigravity?: {
                      tier?: { name?: string | null; id?: string | null; upgradeUri?: string | null } | null;
                    } | null;
                  } | null;
                }
              | undefined;

            if (res?.sessionId) {
              sessionCreated = true;
            }
            tierName = res?._meta?.antigravity?.tier?.name ?? null;
            upgradeUri = res?._meta?.antigravity?.tier?.upgradeUri ?? null;
            currentModelId = res?.models?.currentModelId ?? null;
            for (const m of res?.models?.availableModels ?? []) {
              if (!m.modelId) continue;
              models.push({
                modelId: m.modelId,
                displayName: m.name || m.modelId,
                capabilities: [
                  'native_agent_execution',
                  'text_generation',
                  'reasoning',
                  'tool_calling',
                  'vision',
                ],
              });
            }
            finish();
          }
        }
      });

      send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'acquisition-os', version: '0.1.0' },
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
        message: 'Google Antigravity CLI (`agy`) is not installed yet. Install it to connect via ACP.',
      };
    }

    const profileDir = ctx.profileDir ?? ctx.connection?.profileDir ?? null;
    const probe = await this.probeAcpSession(runtime.resolvedPath, profileDir);
    const enrichedRuntime: RuntimeDetectionDTO = {
      ...runtime,
      running: probe.initialized,
      version: probe.agentVersion
        ? `${runtime.version ?? 'agy'} (ACP ${probe.agentVersion})`
        : runtime.version,
    };

    const baseChecks: AuthVerificationChecksDTO = {
      runtimeInstalled: true,
      runtimeRunning: probe.initialized,
      protocolInitialized: probe.initialized,
      modelCatalogAvailable: probe.models.length > 0,
      accountAuthenticated: false,
      executionAuthorized: false,
      usageAvailable: false,
    };

    if (!probe.initialized) {
      return {
        authState: 'auth_failed',
        runtime: enrichedRuntime,
        checks: baseChecks,
        account: null,
        models: [],
        existingSystemSessionDetected: false,
        usageLimitNote: null,
        usageResetsAt: null,
        message: probe.error || 'Antigravity ACP server failed to initialize.',
      };
    }

    // CRITICAL FIX: An isolated secondary account MUST complete its own official login!
    // Never let a brand-new isolated account inherit the host PC's primary Antigravity session
    // just because `session/new` returned the model catalog!
    if (profileDir && !hasVerifiedIsolatedProfile(profileDir)) {
      return {
        authState: 'not_signed_in',
        runtime: enrichedRuntime,
        checks: baseChecks,
        account: null,
        models: [],
        existingSystemSessionDetected: false,
        usageLimitNote: null,
        usageResetsAt: null,
        message:
          'Isolated Antigravity account is not signed in yet. Click Sign in with Google and submit the authorization code.',
      };
    }

    // CRITICAL FIX: If an existing connection has NOT completed verification yet (authVerifiedAt === null
    // and authState !== 'authenticated'), do NOT silently promote it to 'authenticated' on probe alone!
    // Models alone do NOT prove this connection completed sign-in!
    if (
      ctx.connection &&
      !ctx.connection.authVerifiedAt &&
      ctx.connection.authState !== 'authenticated'
    ) {
      return {
        authState: probe.authExpired ? 'auth_expired' : 'not_signed_in',
        runtime: enrichedRuntime,
        checks: baseChecks,
        account: null,
        models: [],
        existingSystemSessionDetected: !profileDir && probe.sessionCreated,
        usageLimitNote: null,
        usageResetsAt: null,
        message:
          'Sign-in has not been completed for this connection. Complete Google authorization and submit the authorization code.',
      };
    }

    if (probe.authExplicitlyDenied || !probe.sessionCreated) {
      return {
        authState: probe.authExpired ? 'auth_expired' : 'not_signed_in',
        runtime: enrichedRuntime,
        checks: baseChecks,
        account: null,
        models: [],
        existingSystemSessionDetected: false,
        usageLimitNote: null,
        usageResetsAt: null,
        message: probe.authExpired
          ? 'Your Google Antigravity session expired. Click Sign in with Google to reconnect.'
          : 'Antigravity runtime is ready, but no authenticated session is active. Click Sign in with Google.',
      };
    }

    // When checking an unconfigured provider (ctx.connection === null), detect an existing
    // host Antigravity session honestly as `existingSystemSessionDetected: true` without
    // claiming a new account has been connected until the user explicitly adopts or signs in.
    const verifiedChecks: AuthVerificationChecksDTO = {
      runtimeInstalled: true,
      runtimeRunning: true,
      protocolInitialized: true,
      modelCatalogAvailable: probe.models.length > 0,
      accountAuthenticated: true,
      executionAuthorized: true,
      usageAvailable: true,
    };

    const account: AccountIdentityDTO = {
      email: ctx.connection?.accountEmail ?? null,
      label:
        ctx.connection?.accountLabel ||
        (profileDir ? 'Google Antigravity (Isolated)' : 'Google Antigravity ACP'),
      plan: probe.tierName, // Real tier from ACP _meta.antigravity.tier.name (e.g. "Google AI Pro") or null
      externalId: null,
      identityAvailable: Boolean(ctx.connection?.accountEmail),
      authMode: 'google_account',
    };

    const nowIso = new Date().toISOString();
    return {
      authState: 'authenticated',
      usageState: 'unavailable',
      runtime: enrichedRuntime,
      checks: verifiedChecks,
      account,
      models: probe.models,
      existingSystemSessionDetected: !profileDir,
      usageSnapshot: {
        providerType: this.providerType,
        source: 'unavailable',
        usageStatus: 'unavailable',
        executionReady: true,
        planType: probe.tierName,
        rateLimitReachedType: null,
        dashboardUrl: probe.upgradeUri || 'https://antigravity.google/',
        windows: [],
        credits: null,
        nextResetAt: null,
        lastRefreshedAt: nowIso,
        message: probe.tierName
          ? `Plan: ${probe.tierName} · Antigravity ACP does not expose percentage quota reset windows.`
          : 'Usage information unavailable from Antigravity ACP runtime.',
      },
      usageLimitNote: null,
      usageResetsAt: null,
      message: `Authenticated via ${probe.agentName ?? 'Antigravity ACP Server'} (${probe.models.length} model${probe.models.length === 1 ? '' : 's'} available; account email not exposed by ACP runtime).`,
    };
  }

  async getAccountIdentity(ctx: AuthAdapterContext): Promise<AccountIdentityDTO | null> {
    const check = await this.checkAuthentication(ctx);
    return check.account;
  }

  async listModels(ctx: AuthAdapterContext): Promise<DiscoveredModel[]> {
    const check = await this.checkAuthentication(ctx);
    return check.checks.accountAuthenticated ? check.models : [];
  }

  async verifyConnection(ctx: AuthAdapterContext): Promise<AuthVerificationResult> {
    return this.checkAuthentication(ctx);
  }

  async startAuthentication(
    ctx: AuthAdapterContext,
    options: StartAuthOptions
  ): Promise<AuthFlowStatusDTO> {
    const runtime = await this.detectRuntime(
      options.cliPathOverride ?? ctx.cliPathOverride ?? ctx.connection?.cliPath
    );
    const nowIso = new Date().toISOString();

    if (!runtime.installed || !runtime.resolvedPath) {
      return {
        flowId: crypto.randomUUID(),
        attemptId: options.attemptId,
        connectionId: options.connectionId,
        providerType: this.providerType,
        method: 'acp_google',
        state: 'not_configured',
        authorizationUrl: null,
        userCode: null,
        requiresCodeInput: false,
        codePromptHint: null,
        canRetry: true,
        startedAt: nowIso,
        expiresAt: null,
        message: 'Install Google Antigravity (`agy`) first before signing in with Google.',
        account: null,
        error: 'Antigravity CLI executable not found.',
      };
    }

    const flowId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + AUTH_TIMEOUT_MS).toISOString();
    const profileDir = options.profileDir ?? ctx.profileDir ?? ctx.connection?.profileDir ?? null;
    const args = buildAgyArgs(['acp', '--login'], profileDir);
    const env = buildCleanAgyEnv(profileDir);

    const status: AuthFlowStatusDTO = {
      flowId,
      attemptId: options.attemptId,
      connectionId: options.connectionId,
      providerType: this.providerType,
      method: 'acp_google',
      state: 'auth_initiated',
      authorizationUrl: null,
      userCode: null,
      requiresCodeInput: true,
      codePromptHint:
        'Paste the authorization code (or full callback URL) shown by Google after signing in.',
      canRetry: false,
      startedAt: nowIso,
      expiresAt,
      message: 'Starting official Google Antigravity sign-in...',
      account: null,
      error: null,
    };

    const child = spawnBinary(runtime.resolvedPath, args, env);

    const timer = setTimeout(() => {
      const f = this.activeFlows.get(flowId);
      if (!f) return;
      if (
        f.status.state === 'auth_initiated' ||
        f.status.state === 'waiting_for_browser_auth' ||
        f.status.state === 'waiting_for_auth_code' ||
        f.status.state === 'verifying_auth'
      ) {
        f.status.state = 'auth_expired';
        f.status.canRetry = true;
        f.status.error = 'Google sign-in timed out after 5 minutes. Click Retry to start a fresh sign-in.';
        f.status.message = f.status.error;
        killProcessCleanly(f.child);
        f.child = null;
        f.completionWaiter?.reject(new Error(f.status.error));
        f.completionWaiter = undefined;
        options.onFlowUpdate?.({ ...f.status });
      }
    }, AUTH_TIMEOUT_MS);
    timer.unref?.();

    const activeFlow: ActiveAgyFlow = {
      status,
      child,
      timer,
      profileDir,
      exePath: runtime.resolvedPath,
      ctx,
      options,
      outputTail: '',
    };
    this.activeFlows.set(flowId, activeFlow);

    return new Promise<AuthFlowStatusDTO>((resolveStart) => {
      let startSettled = false;
      let lineBuf = '';
      let openedBrowser = false;

      const settleStart = () => {
        if (startSettled) return;
        startSettled = true;
        resolveStart({ ...status });
      };

      const startTimer = setTimeout(() => {
        if (status.state === 'auth_initiated') {
          status.state = status.authorizationUrl ? 'waiting_for_auth_code' : 'waiting_for_browser_auth';
          status.message = status.authorizationUrl
            ? 'Complete sign-in in Google, then paste the authorization code below and click Verify.'
            : 'Waiting for Google sign-in link from Antigravity runtime...';
          options.onFlowUpdate?.({ ...status });
        }
        settleStart();
      }, 6_000);
      startTimer.unref?.();

      const scanText = (chunk: string) => {
        // Keep a tiny bounded tail ONLY for safe error classification (never persisted or logged)
        activeFlow.outputTail = (activeFlow.outputTail + chunk).slice(-2048);
        lineBuf += chunk;
        const lines = lineBuf.split(/\r?\n/);
        lineBuf = lines.pop() ?? '';

        const inspect = (line: string) => {
          const url = extractAntigravityAuthUrl(line);
          if (url && !openedBrowser) {
            openedBrowser = true;
            status.authorizationUrl = url;
            status.state = 'waiting_for_browser_auth';
            status.message =
              'Browser opened for Google sign-in. Copy the authorization code and paste it below.';
            if (ctx.openExternalUrl) {
              void ctx.openExternalUrl(url).catch(() => {});
            }
            options.onFlowUpdate?.({ ...status });
          }
          if (CODE_PROMPT_RE.test(line)) {
            clearTimeout(startTimer);
            status.state = 'waiting_for_auth_code';
            status.requiresCodeInput = true;
            status.message =
              'Paste the authorization code (or full redirect URL) from your browser below, then click Verify.';
            options.onFlowUpdate?.({ ...status });
            settleStart();
          }
        };

        for (const l of lines) inspect(l);
        if (lineBuf && CODE_PROMPT_RE.test(lineBuf)) {
          inspect(lineBuf);
          lineBuf = '';
        }
      };

      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', scanText);
      child.stderr?.on('data', scanText);

      child.on('error', (err) => {
        clearTimeout(startTimer);
        clearTimeout(timer);
        status.state = 'auth_failed';
        status.canRetry = true;
        status.error = err.message;
        status.message = `Could not launch Antigravity Google sign-in: ${err.message}`;
        activeFlow.child = null;
        options.onFlowUpdate?.({ ...status });
        activeFlow.completionWaiter?.reject(err);
        activeFlow.completionWaiter = undefined;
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
          // Official `agy acp --login` exited 0 after real Google OAuth token exchange!
          if (profileDir) {
            markIsolatedProfileVerified(profileDir);
          }
          status.state = 'verifying_auth';
          status.message = 'Authorization accepted — verifying Antigravity ACP session and models...';
          options.onFlowUpdate?.({ ...status });

          void this.verifyPostLogin(runtime.resolvedPath!, profileDir, ctx).then(async (verified) => {
            status.state = verified.authState;
            status.account = verified.account;
            status.message = verified.message;
            status.error = verified.authState === 'authenticated' ? null : verified.message;
            status.canRetry = verified.authState !== 'authenticated';
            activeFlow.outputTail = '';
            options.onFlowUpdate?.({ ...status });
            if (options.onVerified) await options.onVerified(verified);
            activeFlow.completionWaiter?.resolve(verified);
            activeFlow.completionWaiter = undefined;
            settleStart();
          });
        } else {
          const failure = classifyLoginFailure(activeFlow.outputTail);
          activeFlow.outputTail = '';
          status.state = failure.state;
          status.canRetry = true;
          status.error = failure.message;
          status.message = failure.message;
          options.onFlowUpdate?.({ ...status });

          const failedVerification: AuthVerificationResult = {
            authState: failure.state,
            runtime,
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
            usageLimitNote: null,
            usageResetsAt: null,
            message: failure.message,
          };
          if (options.onVerified) void options.onVerified(failedVerification);
          activeFlow.completionWaiter?.resolve(failedVerification);
          activeFlow.completionWaiter = undefined;
          settleStart();
        }
      });
    });
  }

  private async verifyPostLogin(
    exePath: string,
    profileDir: string | null,
    ctx: AuthAdapterContext
  ): Promise<AuthVerificationResult> {
    const runtime = await this.detectRuntime(exePath);
    const probe = await this.probeAcpSession(exePath, profileDir);
    const enrichedRuntime: RuntimeDetectionDTO = {
      ...runtime,
      running: probe.initialized,
      version: probe.agentVersion
        ? `${runtime.version ?? 'agy'} (ACP ${probe.agentVersion})`
        : runtime.version,
    };

    if (!probe.initialized || !probe.sessionCreated || probe.authExplicitlyDenied) {
      clearIsolatedProfileMarker(profileDir);
      return {
        authState: probe.authExpired ? 'auth_expired' : 'auth_failed',
        runtime: enrichedRuntime,
        checks: {
          runtimeInstalled: true,
          runtimeRunning: probe.initialized,
          protocolInitialized: probe.initialized,
          modelCatalogAvailable: probe.models.length > 0,
          accountAuthenticated: false,
          executionAuthorized: false,
          usageAvailable: false,
        },
        account: null,
        models: [],
        usageLimitNote: null,
        usageResetsAt: null,
        message: probe.error || 'Antigravity ACP post-login verification failed.',
      };
    }

    return {
      authState: 'authenticated',
      runtime: enrichedRuntime,
      checks: {
        runtimeInstalled: true,
        runtimeRunning: true,
        protocolInitialized: true,
        modelCatalogAvailable: probe.models.length > 0,
        accountAuthenticated: true,
        executionAuthorized: true,
        usageAvailable: true,
      },
      account: {
        email: ctx.connection?.accountEmail ?? null,
        label:
          ctx.connection?.accountLabel ||
          (profileDir ? 'Google Antigravity (Isolated)' : 'Google Antigravity ACP'),
        plan: null,
        externalId: null,
        identityAvailable: Boolean(ctx.connection?.accountEmail),
        authMode: 'google_account',
      },
      models: probe.models,
      usageLimitNote: null,
      usageResetsAt: null,
      message: `Authenticated via ${probe.agentName ?? 'Antigravity ACP Server'} (${probe.models.length} model${probe.models.length === 1 ? '' : 's'} discovered; account email not exposed by ACP runtime).`,
    };
  }

  /**
   * Submits the user's authorization code or full callback URL to the running official
   * `agy acp --login` process via stdin. The code is never logged or persisted and is
   * cleared from memory immediately after submission.
   */
  async completeAuthentication(
    flowId: string,
    callbackUrlOrCode: string
  ): Promise<AuthVerificationResult> {
    const flow = this.activeFlows.get(flowId);
    if (!flow || !flow.child || flow.child.killed || !flow.child.stdin?.writable) {
      throw new Error(
        'This sign-in session is no longer active or has expired. Click Retry to start a new Google sign-in.'
      );
    }

    let submitted = callbackUrlOrCode.trim();
    if (!submitted) {
      throw new Error('Please paste the authorization code or full callback URL from Google.');
    }

    flow.status.state = 'verifying_auth';
    flow.status.error = null;
    flow.status.message = 'Submitting authorization code to official Antigravity runtime...';
    flow.options.onFlowUpdate?.({ ...flow.status });

    const waitPromise = new Promise<AuthVerificationResult>((resolve, reject) => {
      flow.completionWaiter = { resolve, reject };
    });

    try {
      flow.child.stdin.write(`${submitted}\n`);
    } finally {
      // Immediately clear authorization code reference from memory
      submitted = '';
    }

    return waitPromise;
  }

  getAuthFlowStatus(flowId: string): AuthFlowStatusDTO | null {
    const flow = this.activeFlows.get(flowId);
    return flow ? { ...flow.status } : null;
  }

  async cancelAuthentication(flowId: string): Promise<{ cancelled: boolean }> {
    const flow = this.activeFlows.get(flowId);
    if (!flow) return { cancelled: false };
    if (flow.status.state === 'authenticated') return { cancelled: false };
    clearTimeout(flow.timer);
    flow.status.state = 'cancelled';
    flow.status.canRetry = true;
    flow.status.message = 'Google sign-in cancelled.';
    flow.status.error = null;
    flow.outputTail = '';
    killProcessCleanly(flow.child);
    flow.child = null;
    flow.completionWaiter?.reject(new Error('Authentication cancelled'));
    flow.completionWaiter = undefined;
    flow.options.onFlowUpdate?.({ ...flow.status });
    return { cancelled: true };
  }

  async disconnectAccount(ctx: AuthAdapterContext): Promise<{ disconnected: boolean; message: string }> {
    const profileDir = ctx.profileDir ?? ctx.connection?.profileDir;
    clearIsolatedProfileMarker(profileDir);
    if (profileDir && path.isAbsolute(profileDir) && fs.existsSync(profileDir)) {
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
      } catch {
        // non-fatal
      }
      return {
        disconnected: true,
        message: 'Disconnected and cleared isolated Antigravity account profile.',
      };
    }
    return {
      disconnected: true,
      message: 'Disconnected from Acquisition OS while preserving your system Antigravity sign-in.',
    };
  }

  async executeNativeTask(
    ctx: AuthAdapterContext,
    prompt: string,
    options: { model?: string; systemPrompt?: string; timeoutMs?: number } = {}
  ): Promise<NativeTaskResult> {
    if (!ctx.connection || ctx.connection.authState !== 'authenticated') {
      throw new Error('AUTHENTICATION_REQUIRED: Complete Google Antigravity sign-in before executing tasks.');
    }
    const runtime = await this.detectRuntime(ctx.cliPathOverride ?? ctx.connection?.cliPath);
    if (!runtime.installed || !runtime.resolvedPath) {
      throw new Error('Google Antigravity ACP runtime is not installed.');
    }
    const start = Date.now();
    const timeoutMs = options.timeoutMs ?? 60_000;
    const profileDir = ctx.profileDir ?? ctx.connection?.profileDir;
    const args = buildAgyArgs(['acp', '--stdio'], profileDir);
    const env = buildCleanAgyEnv(profileDir);

    return new Promise<NativeTaskResult>((resolve, reject) => {
      let finished = false;
      let stdoutBuf = '';
      let sessionId: string | null = null;
      let modelUsed = options.model ?? ctx.connection?.defaultModel ?? 'gemini-4-neon-high';
      let collected = '';
      const child = spawnBinary(runtime.resolvedPath!, args, env);
      child.stderr?.resume();

      const done = (err?: Error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        killProcessCleanly(child);
        if (err) reject(err);
        else {
          resolve({
            text: collected.trim() || 'Task completed via Antigravity ACP.',
            modelId: modelUsed,
            latencyMs: Date.now() - start,
            runtimeName: 'Google Antigravity ACP Server',
          });
        }
      };

      const timer = setTimeout(() => done(new Error('Antigravity ACP task timed out')), timeoutMs);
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
        if (!finished) done(new Error('Antigravity ACP server exited before completing prompt.'));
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
            if (msg.error) {
              done(new Error(String((msg.error as { message?: string }).message ?? 'ACP init failed')));
              return;
            }
            send({
              jsonrpc: '2.0',
              id: 2,
              method: 'session/new',
              params: { cwd: os.homedir(), mcpServers: [] },
            });
            continue;
          }

          if (msg.id === 2) {
            if (msg.error) {
              done(new Error(String((msg.error as { message?: string }).message ?? 'ACP session/new failed')));
              return;
            }
            const res = msg.result as { sessionId?: string; models?: { currentModelId?: string } } | undefined;
            sessionId = res?.sessionId ?? null;
            if (res?.models?.currentModelId && !options.model) {
              modelUsed = res.models.currentModelId;
            }
            if (!sessionId) {
              done(new Error('Antigravity ACP did not return a sessionId'));
              return;
            }
            const textPrompt = options.systemPrompt
              ? `${options.systemPrompt}\n\n${prompt}`
              : prompt;
            send({
              jsonrpc: '2.0',
              id: 3,
              method: 'session/prompt',
              params: {
                sessionId,
                prompt: [{ type: 'text', text: textPrompt }],
              },
            });
            continue;
          }

          if (msg.method === 'session/update') {
            const p = msg.params as {
              update?: { sessionUpdate?: string; content?: { type?: string; text?: string } };
            } | undefined;
            if (
              p?.update?.sessionUpdate === 'agent_message_chunk' &&
              p.update.content?.type === 'text' &&
              p.update.content.text
            ) {
              collected += p.update.content.text;
            }
          } else if (msg.id === 3) {
            if (msg.error) {
              done(new Error(String((msg.error as { message?: string }).message ?? 'ACP prompt failed')));
            } else {
              done();
            }
          }
        }
      });

      send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'acquisition-os', version: '0.1.0' },
        },
      });
    });
  }
}
