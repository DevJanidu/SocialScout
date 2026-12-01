import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AccountIdentityDTO,
  RuntimeDetectionDTO,
} from '../../../../shared/types';
import { OllamaProvider } from '../../providers/ollama';
import type { DiscoveredModel } from '../../types';
import type {
  AuthAdapterContext,
  AuthVerificationResult,
  ProviderAuthAdapter,
} from '../types';

const execFileAsync = promisify(execFile);
const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

function getStandardWindowsOllamaPaths(): string[] {
  if (process.platform !== 'win32') return [];
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return [path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe')];
}

async function resolveOllamaCli(): Promise<string | null> {
  const locator = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const { stdout } = await execFileAsync(locator, ['ollama'], {
      timeout: 2500,
      windowsHide: true,
    });
    const first = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0 && fs.existsSync(l));
    if (first) return first;
  } catch {
    // continue
  }
  for (const p of getStandardWindowsOllamaPaths()) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function probeOllamaDaemon(baseUrl: string): Promise<{ running: boolean; version: string | null }> {
  const normalized = baseUrl.replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(`${normalized}/api/version`, { signal: controller.signal });
    if (res.ok) {
      const json = (await res.json().catch(() => ({}))) as { version?: string };
      return { running: true, version: json.version ?? 'running' };
    }
    return { running: false, version: null };
  } catch {
    return { running: false, version: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Local Ollama Runtime Adapter.
 * Automatically detects local Ollama CLI, running daemon, and installed open-weight models
 * without requesting any authentication credentials.
 */
export class OllamaAuthAdapter implements ProviderAuthAdapter {
  readonly providerType = 'ollama' as const;
  readonly supportsAccountSignIn = false;
  readonly supportsDeviceCode = false;
  readonly supportsMultipleAccounts = true;

  async getRuntimeVersion(resolvedPath: string): Promise<string | null> {
    try {
      const { stdout } = await execFileAsync(resolvedPath, ['--version'], {
        timeout: 3000,
        windowsHide: true,
      });
      return stdout.trim().slice(0, 80) || null;
    } catch {
      return null;
    }
  }

  async detectRuntime(customBaseUrl?: string | null): Promise<RuntimeDetectionDTO> {
    const baseUrl = customBaseUrl?.trim() || DEFAULT_OLLAMA_URL;
    const [cliPath, daemon] = await Promise.all([resolveOllamaCli(), probeOllamaDaemon(baseUrl)]);
    const cliVersion = cliPath && !daemon.version ? await this.getRuntimeVersion(cliPath) : null;

    return {
      providerType: this.providerType,
      installed: Boolean(cliPath) || daemon.running,
      running: daemon.running,
      resolvedPath: cliPath ?? (daemon.running ? baseUrl : null),
      version: daemon.version ? `Ollama ${daemon.version}` : cliVersion,
      runtimeName: 'Ollama Local Runtime',
      installUrl: 'https://ollama.com/download',
      installGuidance:
        'Download and install Ollama from ollama.com, start it, and pull a lightweight model like `ollama pull llama3.2:3b`.',
      supportsAccountSignIn: false,
      supportsDeviceCode: false,
      supportsMultipleAccounts: true,
      detectedAt: new Date().toISOString(),
    };
  }

  async checkAuthentication(ctx: AuthAdapterContext): Promise<AuthVerificationResult> {
    const baseUrl = ctx.connection?.baseUrl?.trim() || DEFAULT_OLLAMA_URL;
    const runtime = await this.detectRuntime(baseUrl);

    if (!runtime.running) {
      return {
        authState: runtime.installed ? 'runtime_available' : 'not_configured',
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
        usageLimitNote: null,
        usageResetsAt: null,
        message: runtime.installed
          ? 'Ollama is installed on this computer, but the Ollama service is not running. Start Ollama and click Refresh.'
          : 'Ollama was not detected on this computer. Install Ollama to run private local models for free.',
      };
    }

    const provider = new OllamaProvider({
      connectionId: ctx.connection?.id ?? 'ollama-probe',
      providerType: 'ollama',
      name: ctx.connection?.name ?? 'Ollama',
      authMethod: 'none',
      apiKey: null,
      baseUrl,
      defaultModel: ctx.connection?.defaultModel ?? null,
      requestTimeoutMs: ctx.connection?.requestTimeoutMs ?? 15_000,
      maxOutputTokens: ctx.connection?.maxOutputTokens ?? 1024,
    });

    const models = await provider.listModels().catch(() => []);
    if (models.length === 0) {
      return {
        authState: 'runtime_available',
        runtime,
        checks: {
          runtimeInstalled: true,
          runtimeRunning: true,
          protocolInitialized: true,
          modelCatalogAvailable: false,
          accountAuthenticated: false,
          executionAuthorized: false,
          usageAvailable: false,
        },
        account: {
          email: null,
          label: 'Local Ollama (0 models)',
          plan: 'Private Local Runtime (Free)',
          externalId: null,
          identityAvailable: false,
          authMode: 'local_runtime',
        },
        models: [],
        usageLimitNote: null,
        usageResetsAt: null,
        message:
          'Ollama is running, but no models are installed yet. Run `ollama pull llama3.2:3b` in a terminal, then click Refresh.',
      };
    }

    return {
      authState: 'authenticated',
      runtime,
      checks: {
        runtimeInstalled: true,
        runtimeRunning: true,
        protocolInitialized: true,
        modelCatalogAvailable: true,
        accountAuthenticated: true,
        executionAuthorized: true,
        usageAvailable: true,
      },
      account: {
        email: null,
        label: `Local Ollama (${models.length} model${models.length === 1 ? '' : 's'})`,
        plan: 'Private Local Runtime (Free)',
        externalId: null,
        identityAvailable: false,
        authMode: 'local_runtime',
      },
      models,
      usageLimitNote: null,
      usageResetsAt: null,
      message: `Ollama is running locally with ${models.length} installed model${models.length === 1 ? '' : 's'}.`,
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
}
