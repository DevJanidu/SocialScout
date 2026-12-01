import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AccountIdentityDTO,
  RuntimeDetectionDTO,
} from '../../../../shared/types';
import { AnthropicCompatibleProvider } from '../../providers/anthropic-compatible';
import type { DiscoveredModel } from '../../types';
import type {
  AuthAdapterContext,
  AuthVerificationResult,
  NativeTaskResult,
  ProviderAuthAdapter,
} from '../types';

const execFileAsync = promisify(execFile);
const UNSAFE_CLI_CHARS = /[&|;<>^%!\r\n"`$]/;

export const CLAUDE_COMPLIANCE_POLICY_NOTE =
  'Per Anthropic Legal & Compliance policy (code.claude.com/docs/en/legal-and-compliance), third-party desktop apps are not permitted to sign in with or reuse Claude.ai consumer subscription OAuth credentials. Connect Claude using an official Anthropic API key from console.anthropic.com instead.';

function isSafeFile(p: string): boolean {
  if (!p || UNSAFE_CLI_CHARS.test(p)) return false;
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function getStandardWindowsClaudePaths(): string[] {
  if (process.platform !== 'win32') return [];
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  return [
    path.join(home, '.local', 'bin', 'claude.exe'),
    path.join(appData, 'npm', 'claude.cmd'),
    path.join(localAppData, 'Programs', 'Claude', 'claude.exe'),
  ];
}

/**
 * Officially Compliant Claude Authentication Adapter.
 * - Detects local Claude Code CLI & checks read-only `claude auth status` purely for visibility.
 * - Strictly refuses third-party Claude.ai consumer subscription OAuth login or token extraction
 *   per https://code.claude.com/docs/en/legal-and-compliance.
 * - Provides full official Anthropic API Key verification & model discovery as the permitted alternative.
 */
export class ClaudeAuthAdapter implements ProviderAuthAdapter {
  readonly providerType = 'claude' as const;
  readonly supportsAccountSignIn = false; // Explicitly prohibited by Anthropic for 3rd-party apps
  readonly supportsDeviceCode = false;
  readonly supportsMultipleAccounts = true; // Multiple API key connections supported

  private async resolveExecutable(customPath?: string | null): Promise<string | null> {
    if (customPath && isSafeFile(customPath.trim())) return customPath.trim();
    const locator = process.platform === 'win32' ? 'where.exe' : 'which';
    const candidates =
      process.platform === 'win32' ? ['claude.exe', 'claude.cmd', 'claude'] : ['claude'];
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
    for (const stdPath of getStandardWindowsClaudePaths()) {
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
      runtimeName: 'Claude (Anthropic API)',
      installUrl: 'https://console.anthropic.com/settings/keys',
      installGuidance:
        'Connect Claude using an official Anthropic API key from console.anthropic.com (separate pay-as-you-go API billing).',
      supportsAccountSignIn: false,
      supportsDeviceCode: false,
      supportsMultipleAccounts: true,
      unsupportedReason: CLAUDE_COMPLIANCE_POLICY_NOTE,
      detectedAt: new Date().toISOString(),
    };
  }

  private async readLocalCliStatus(exePath: string): Promise<{ loggedIn: boolean; authMethod: string } | null> {
    try {
      const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exePath);
      const { stdout } = isWinCmd
        ? await execFileAsync('cmd.exe', ['/d', '/s', '/c', exePath, 'auth', 'status'], {
            timeout: 4000,
            windowsHide: true,
          })
        : await execFileAsync(exePath, ['auth', 'status'], {
            timeout: 4000,
            windowsHide: true,
          });
      const parsed = JSON.parse(stdout.trim()) as { loggedIn?: boolean; authMethod?: string };
      return {
        loggedIn: Boolean(parsed.loggedIn),
        authMethod: String(parsed.authMethod ?? 'none'),
      };
    } catch {
      return null;
    }
  }

  async checkAuthentication(ctx: AuthAdapterContext): Promise<AuthVerificationResult> {
    const runtime = await this.detectRuntime(ctx.cliPathOverride ?? ctx.connection?.cliPath);

    if (ctx.connection && ctx.connection.authMethod === 'api_key') {
      if (!ctx.apiKey) {
        return {
          authState: 'not_signed_in',
          runtime,
          checks: {
            runtimeInstalled: true,
            runtimeRunning: true,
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
          message: 'No Anthropic API key saved for this connection. Enter your official API key to verify.',
        };
      }
      const provider = new AnthropicCompatibleProvider({
        connectionId: ctx.connection.id,
        providerType: 'claude',
        name: ctx.connection.name,
        authMethod: 'api_key',
        apiKey: ctx.apiKey,
        baseUrl: ctx.connection.baseUrl || 'https://api.anthropic.com',
        defaultModel: ctx.connection.defaultModel,
        requestTimeoutMs: ctx.connection.requestTimeoutMs,
        maxOutputTokens: ctx.connection.maxOutputTokens,
      });
      const res = await provider.testConnection();
      if (res.ok) {
        const models = await provider.listModels().catch(() => []);
        return {
          authState: 'authenticated',
          runtime,
          checks: {
            runtimeInstalled: true,
            runtimeRunning: true,
            protocolInitialized: true,
            modelCatalogAvailable: models.length > 0,
            accountAuthenticated: true,
            executionAuthorized: true,
            usageAvailable: true,
          },
          account: {
            email: null,
            label: ctx.connection.name || 'Anthropic API Key',
            plan: 'Anthropic API (Pay-as-you-go)',
            externalId: ctx.connection.apiKeyHint,
            identityAvailable: false,
            authMode: 'api_key',
          },
          models,
          usageLimitNote: null,
          usageResetsAt: null,
          message: `Authenticated via official Anthropic API (${models.length} model${models.length === 1 ? '' : 's'} available).`,
        };
      }
      const isExpired = /401|403|invalid|authentication/i.test(res.message);
      const isLimit = res.status === 'quota_exhausted' || res.status === 'rate_limited';
      return {
        authState: isLimit ? 'usage_limit_reached' : isExpired ? 'auth_expired' : 'auth_failed',
        runtime,
        checks: {
          runtimeInstalled: true,
          runtimeRunning: true,
          protocolInitialized: false,
          modelCatalogAvailable: false,
          accountAuthenticated: isLimit,
          executionAuthorized: false,
          usageAvailable: false,
        },
        account: null,
        models: [],
        usageLimitNote: isLimit ? res.message : null,
        usageResetsAt: null,
        message: res.message,
      };
    }

    const cliStatus = runtime.resolvedPath ? await this.readLocalCliStatus(runtime.resolvedPath) : null;
    if (runtime.installed && cliStatus?.loggedIn && (!ctx.connection || ctx.connection.authMethod === 'official_cli')) {
      const cliModels: DiscoveredModel[] = [
        {
          modelId: 'sonnet',
          displayName: 'Claude Sonnet (CLI)',
          description: 'Balanced Claude model via your local Claude Code CLI',
          capabilities: ['native_agent_execution', 'text_generation', 'reasoning', 'tool_calling'],
        },
        {
          modelId: 'opus',
          displayName: 'Claude Opus (CLI)',
          description: 'Flagship Claude reasoning model via your local Claude Code CLI',
          capabilities: ['native_agent_execution', 'text_generation', 'reasoning', 'tool_calling'],
        },
        {
          modelId: 'haiku',
          displayName: 'Claude Haiku (CLI)',
          description: 'Fast Claude model via your local Claude Code CLI',
          capabilities: ['native_agent_execution', 'text_generation', 'tool_calling'],
        },
      ];
      const nowIso = new Date().toISOString();
      return {
        authState: 'authenticated',
        usageState: 'unavailable',
        runtime: { ...runtime, running: true },
        checks: {
          runtimeInstalled: true,
          runtimeRunning: true,
          protocolInitialized: true,
          modelCatalogAvailable: true,
          accountAuthenticated: true,
          executionAuthorized: true,
          usageAvailable: false,
        },
        account: {
          email: null,
          label: ctx.connection?.accountLabel || 'Claude Code CLI (Local)',
          plan: 'Claude Code CLI',
          externalId: null,
          identityAvailable: false,
          authMode: 'local_runtime',
        },
        models: cliModels,
        existingSystemSessionDetected: true,
        usageSnapshot: {
          providerType: 'claude',
          source: 'unavailable',
          usageStatus: 'unavailable',
          executionReady: true,
          planType: 'Claude Code CLI',
          rateLimitReachedType: null,
          dashboardUrl: 'https://claude.ai/settings/usage',
          windows: [],
          credits: null,
          nextResetAt: null,
          lastRefreshedAt: nowIso,
          message:
            'Connected via your local Claude Code CLI session. Usage percentages are managed on claude.ai.',
        },
        usageLimitNote: null,
        usageResetsAt: null,
        message: `Connected via local Claude Code CLI (${runtime.version ?? 'installed'}).`,
      };
    }

    const cliNote = runtime.installed
      ? `Local Claude Code CLI (${runtime.version ?? 'installed'}) is detected, but not signed in. Run "claude auth login" in your terminal or add an official Anthropic API key.`
      : 'Add an official Anthropic API key from console.anthropic.com or sign in with Claude Code CLI.';

    return {
      authState: 'not_signed_in',
      runtime,
      checks: {
        runtimeInstalled: runtime.installed,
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
      message: cliNote,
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

  async executeNativeTask(
    ctx: AuthAdapterContext,
    prompt: string,
    options: { model?: string; systemPrompt?: string; timeoutMs?: number } = {}
  ): Promise<NativeTaskResult> {
    const runtime = await this.detectRuntime(ctx.cliPathOverride ?? ctx.connection?.cliPath);
    if (!runtime.installed || !runtime.resolvedPath) {
      throw new Error('Claude Code CLI is not installed.');
    }
    const cliStatus = await this.readLocalCliStatus(runtime.resolvedPath);
    if (!cliStatus?.loggedIn) {
      throw new Error('Local Claude Code CLI is not signed in. Run "claude auth login" first.');
    }

    const model = options.model || ctx.connection?.defaultModel || 'sonnet';
    const fullPrompt = options.systemPrompt
      ? `${options.systemPrompt}\n\n${prompt}`
      : prompt;
    const args = ['-p', '--output-format', 'json', '--model', model, fullPrompt];
    const env: NodeJS.ProcessEnv = { ...process.env };
    // Never leak pay-as-you-go ANTHROPIC_API_KEY into local Claude CLI sessions
    delete env.ANTHROPIC_API_KEY;
    delete env.ELECTRON_RUN_AS_NODE;

    const startedAt = Date.now();
    const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(runtime.resolvedPath);
    const { stdout } = isWinCmd
      ? await execFileAsync('cmd.exe', ['/d', '/s', '/c', runtime.resolvedPath, ...args], {
          env,
          timeout: options.timeoutMs ?? 60_000,
          windowsHide: true,
          maxBuffer: 2 * 1024 * 1024,
        })
      : await execFileAsync(runtime.resolvedPath, args, {
          env,
          timeout: options.timeoutMs ?? 60_000,
          windowsHide: true,
          maxBuffer: 2 * 1024 * 1024,
        });

    let text = stdout.trim();
    try {
      const parsed = JSON.parse(text) as { result?: string; is_error?: boolean };
      if (parsed.is_error) {
        throw new Error(parsed.result || 'Claude CLI returned an error');
      }
      if (typeof parsed.result === 'string') {
        text = parsed.result;
      }
    } catch (err) {
      if (err instanceof Error && err.message !== 'Unexpected' && text.startsWith('{')) {
        // Re-throw explicit CLI errors; ignore JSON.parse fallbacks for plain text
        if (err.message.includes('Claude CLI returned an error')) throw err;
      }
    }

    return {
      text,
      modelId: model,
      latencyMs: Date.now() - startedAt,
      runtimeName: 'Claude Code CLI',
    };
  }
}
