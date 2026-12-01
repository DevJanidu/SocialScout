import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import type {
  AICapability,
  AIConnectionState,
  AIProviderType,
} from '../../../shared/constants/domain';
import type { CliDiscoveryResultDTO } from '../../../shared/types';
import {
  AIProviderError,
  type AIGenerateRequest,
  type AIGenerateResponse,
  type AIProvider,
  type AIProviderConfig,
  type AIProviderHealthSnapshot,
  type AIStreamChunk,
  type AIStructuredResponse,
  type DiscoveredModel,
} from '../types';

const execFileAsync = promisify(execFile);

interface CliSpec {
  providerType: AIProviderType;
  displayName: string;
  candidates: string[];
  versionArgs: string[];
  signInCommand: string;
  docsUrl: string;
}

const CLI_SPECS: Record<string, CliSpec> = {
  claude: {
    providerType: 'claude',
    displayName: 'Claude Code CLI',
    candidates: process.platform === 'win32' ? ['claude.cmd', 'claude.exe', 'claude'] : ['claude'],
    versionArgs: ['--version'],
    signInCommand: 'claude login',
    docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/overview',
  },
  openai_codex: {
    providerType: 'openai_codex',
    displayName: 'OpenAI Codex CLI',
    candidates: process.platform === 'win32' ? ['codex.cmd', 'codex.exe', 'codex'] : ['codex'],
    versionArgs: ['--version'],
    signInCommand: 'codex login',
    docsUrl: 'https://github.com/openai/codex',
  },
  google_antigravity: {
    providerType: 'google_antigravity',
    displayName: 'Google Antigravity Runtime',
    candidates:
      process.platform === 'win32'
        ? ['agy.cmd', 'agy.exe', 'antigravity.cmd', 'agy']
        : ['agy', 'antigravity'],
    versionArgs: ['--version'],
    signInCommand: 'agy auth login',
    docsUrl: 'https://ai.google.dev/',
  },
};

const UNSAFE_CLI_PATH_CHARS = /[&|;<>^%!\r\n"`$]/;

function isSafeExecutableFile(filePath: string): boolean {
  if (!filePath || UNSAFE_CLI_PATH_CHARS.test(filePath)) return false;
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

async function findExecutablePath(
  candidates: string[],
  customPath?: string | null
): Promise<string | null> {
  if (customPath && customPath.trim()) {
    const trimmed = customPath.trim();
    if (isSafeExecutableFile(trimmed)) return trimmed;
  }

  const locator = process.platform === 'win32' ? 'where.exe' : 'which';
  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync(locator, [bin], {
        timeout: 3000,
        windowsHide: true,
      });
      const firstLine = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0 && isSafeExecutableFile(l));
      if (firstLine) return firstLine;
    } catch {
      // candidate not in PATH
    }
  }
  return null;
}

async function detectExecutableVersion(
  executablePath: string,
  versionArgs: string[]
): Promise<string | null> {
  if (!isSafeExecutableFile(executablePath)) return null;
  try {
    const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(executablePath);
    const { stdout, stderr } = isWinCmd
      ? await execFileAsync('cmd.exe', ['/d', '/s', '/c', executablePath, ...versionArgs], {
          timeout: 4000,
          windowsHide: true,
        })
      : await execFileAsync(executablePath, versionArgs, {
          timeout: 4000,
          windowsHide: true,
        });
    const combined = `${stdout}\n${stderr}`.trim();
    const firstLine = combined
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0);
    return firstLine ? firstLine.slice(0, 120) : null;
  } catch {
    return null;
  }
}

export async function discoverCliRuntime(
  providerType: AIProviderType,
  customPath?: string | null
): Promise<CliDiscoveryResultDTO> {
  const spec = CLI_SPECS[providerType];
  if (!spec) {
    return {
      providerType,
      executableName: providerType,
      found: false,
      resolvedPath: null,
      version: null,
      signInCommand: '',
      docsUrl: '',
      message: `${providerType} does not use a local CLI runtime.`,
    };
  }

  const resolvedPath = await findExecutablePath(spec.candidates, customPath);
  if (!resolvedPath) {
    return {
      providerType,
      executableName: spec.candidates[0],
      found: false,
      resolvedPath: null,
      version: null,
      signInCommand: spec.signInCommand,
      docsUrl: spec.docsUrl,
      message: `${spec.displayName} executable was not found on this computer. Install it via official docs and sign in with "${spec.signInCommand}".`,
    };
  }

  const version = await detectExecutableVersion(resolvedPath, spec.versionArgs);
  return {
    providerType,
    executableName: spec.candidates[0],
    found: true,
    resolvedPath,
    version,
    signInCommand: spec.signInCommand,
    docsUrl: spec.docsUrl,
    message: version
      ? `Detected ${spec.displayName} (${version}) at ${resolvedPath}. Complete official authentication using "${spec.signInCommand}".`
      : `Detected ${spec.displayName} at ${resolvedPath}. Complete official authentication using "${spec.signInCommand}".`,
  };
}

/**
 * Native CLI Agent Runtime adapter for Claude Code, OpenAI Codex CLI, and Google Antigravity.
 * Performs real executable & version discovery while strictly separating native agent runtimes
 * from raw inference endpoints (never scraping private tokens or faking unrestricted API access).
 */
export class NativeCliAgentProvider implements AIProvider {
  readonly isCliAgentRuntime = true;
  private lastHealth: AIProviderHealthSnapshot = {
    status: 'not_configured',
    latencyMs: null,
    lastError: null,
    checkedAt: new Date().toISOString(),
  };

  constructor(private readonly config: AIProviderConfig) {}

  get providerType(): AIProviderType {
    return this.config.providerType;
  }

  async initialize(): Promise<void> {}

  async authenticate(): Promise<{ authenticated: boolean; message: string }> {
    const info = await discoverCliRuntime(this.providerType, this.config.cliPath);
    return {
      authenticated: false,
      message: info.found
        ? `Executable found (${info.version ?? info.resolvedPath}). Sign in through the official command: "${info.signInCommand}".`
        : info.message,
    };
  }

  async testConnection(): Promise<{
    ok: boolean;
    status: AIConnectionState;
    latencyMs: number;
    message: string;
    cliVersion?: string | null;
    cliPath?: string | null;
  }> {
    const start = Date.now();
    const info = await discoverCliRuntime(this.providerType, this.config.cliPath);
    const latencyMs = Date.now() - start;

    if (!info.found) {
      this.lastHealth = {
        status: 'offline',
        latencyMs,
        lastError: info.message,
        checkedAt: new Date().toISOString(),
      };
      return {
        ok: false,
        status: 'offline',
        latencyMs,
        message: info.message,
        cliVersion: null,
        cliPath: null,
      };
    }

    // IMPORTANT: Finding an executable is NOT account authentication!
    // Return 'not_configured' here so callers must verify actual account auth via AIAuthManager.
    this.lastHealth = {
      status: 'not_configured',
      latencyMs,
      lastError: null,
      checkedAt: new Date().toISOString(),
    };
    return {
      ok: false,
      status: 'not_configured',
      latencyMs,
      message: `${info.message} Use Sign in or Verify account to authenticate.`,
      cliVersion: info.version,
      cliPath: info.resolvedPath,
    };
  }

  async listModels(): Promise<DiscoveredModel[]> {
    return [];
  }

  async generateText(_request: AIGenerateRequest): Promise<AIGenerateResponse> {
    throw new AIProviderError(
      `${this.config.name} is a native CLI agent runtime and is intentionally separated from raw model inference APIs.`,
      'UNSUPPORTED'
    );
  }

  async generateStructuredOutput<T = Record<string, unknown>>(
    _request: AIGenerateRequest
  ): Promise<AIStructuredResponse<T>> {
    throw new AIProviderError(
      `${this.config.name} is a native CLI agent runtime and does not expose raw JSON inference.`,
      'UNSUPPORTED'
    );
  }

  async streamResponse(
    _request: AIGenerateRequest,
    _onChunk: (chunk: AIStreamChunk) => void
  ): Promise<AIGenerateResponse> {
    throw new AIProviderError(
      `${this.config.name} is a native CLI agent runtime and does not expose raw inference streaming.`,
      'UNSUPPORTED'
    );
  }

  getCapabilities(): AICapability[] {
    return ['native_agent_execution', 'reasoning', 'tool_calling'];
  }

  getUsage(): { requests: number; totalTokens: number } {
    return { requests: 0, totalTokens: 0 };
  }

  getHealth(): AIProviderHealthSnapshot {
    return { ...this.lastHealth };
  }

  cancelRequest(_requestId: string): boolean {
    return false;
  }
}
