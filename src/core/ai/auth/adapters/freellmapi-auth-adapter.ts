import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AccountIdentityDTO,
  RuntimeDetectionDTO,
} from '../../../../shared/types';
import { FreeLLMAPIProvider } from '../../providers/freellmapi';
import type { DiscoveredModel } from '../../types';
import type {
  AuthAdapterContext,
  AuthVerificationResult,
  ProviderAuthAdapter,
} from '../types';

export const FREELMMAPI_DESKTOP_BASE_URL = 'http://127.0.0.1:31415/v1';
export const FREELMMAPI_SERVER_BASE_URL = 'http://localhost:3001/v1';
const CANDIDATE_GATEWAY_URLS = [
  'http://127.0.0.1:31415/v1',
  'http://localhost:31415/v1',
  'http://127.0.0.1:3001/v1',
  'http://localhost:3001/v1',
];

function detectLocalFreeLLMInstallPath(): string | null {
  const home = os.homedir();
  const candidates = [
    path.join(home, 'freellmapi'),
    path.join(home, '.freellmapi'),
  ];
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    candidates.push(
      path.join(localAppData, 'Programs', 'FreeLLMAPI'),
      path.join(localAppData, 'Programs', 'freellmapi'),
      path.join(localAppData, 'FreeLLMAPI'),
      path.join(localAppData, 'freellmapi')
    );
  }
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function probeGatewayCandidate(baseUrl: string): Promise<{
  baseUrl: string;
  reachable: boolean;
  requiresKey: boolean;
  httpStatus: number | null;
}> {
  const normalized = baseUrl.replace(/\/+$/, '');
  const modelsUrl = /\/v1$/i.test(normalized) ? `${normalized}/models` : `${normalized}/v1/models`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const res = await fetch(modelsUrl, {
      method: 'GET',
      signal: controller.signal,
    });
    // Confirm it's an API gateway (200, or 401/403 JSON auth error) rather than an unrelated 404 server
    if (res.status === 200) {
      return { baseUrl: normalized, reachable: true, requiresKey: false, httpStatus: 200 };
    }
    if (res.status === 401 || res.status === 403) {
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('json')) {
        return { baseUrl: normalized, reachable: true, requiresKey: true, httpStatus: res.status };
      }
      const text = await res.text().catch(() => '');
      if (text.includes('error') || text.toLowerCase().includes('key') || text.toLowerCase().includes('auth')) {
        return { baseUrl: normalized, reachable: true, requiresKey: true, httpStatus: res.status };
      }
    }
    return { baseUrl: normalized, reachable: false, requiresKey: false, httpStatus: res.status };
  } catch {
    return { baseUrl: normalized, reachable: false, requiresKey: false, httpStatus: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveFreeLLMAPIGateway(customBaseUrl?: string | null): Promise<{
  baseUrl: string;
  dashboardUrl: string;
  reachable: boolean;
  requiresKey: boolean;
  httpStatus: number | null;
}> {
  const custom = customBaseUrl?.trim().replace(/\/+$/, '');
  const isDefaultLocalUrl =
    !custom || CANDIDATE_GATEWAY_URLS.includes(custom);

  const orderedCandidates: string[] = [];
  if (custom) {
    orderedCandidates.push(custom);
  }
  // Only fall back across standard local ports (31415 / 3001) when no custom non-default URL was specified
  if (isDefaultLocalUrl) {
    for (const cand of CANDIDATE_GATEWAY_URLS) {
      if (!orderedCandidates.includes(cand)) {
        orderedCandidates.push(cand);
      }
    }
  }

  for (const cand of orderedCandidates) {
    const probe = await probeGatewayCandidate(cand);
    if (probe.reachable) {
      return {
        baseUrl: probe.baseUrl,
        dashboardUrl: dashboardUrlFromBase(probe.baseUrl),
        reachable: true,
        requiresKey: probe.requiresKey,
        httpStatus: probe.httpStatus,
      };
    }
  }

  const fallbackBase = custom || FREELMMAPI_DESKTOP_BASE_URL;
  return {
    baseUrl: fallbackBase,
    dashboardUrl: dashboardUrlFromBase(fallbackBase),
    reachable: false,
    requiresKey: false,
    httpStatus: null,
  };
}

function dashboardUrlFromBase(baseUrl: string): string {
  try {
    const u = new URL(baseUrl);
    return `${u.protocol}//${u.host}`;
  } catch {
    return 'http://127.0.0.1:31415';
  }
}

/**
 * Dedicated FreeLLMAPI Local Gateway Adapter.
 * Automatically detects:
 * - Official FreeLLMAPI desktop app on http://127.0.0.1:31415/v1
 * - Self-hosted FreeLLMAPI server on http://localhost:3001/v1
 * - Custom / manually configured local gateway URLs
 */
export class FreeLLMAPIAuthAdapter implements ProviderAuthAdapter {
  readonly providerType = 'freellmapi' as const;
  readonly supportsAccountSignIn = false;
  readonly supportsDeviceCode = false;
  readonly supportsMultipleAccounts = true;

  async getRuntimeVersion(_resolvedPath: string): Promise<string | null> {
    return 'Local Gateway';
  }

  async detectRuntime(customBaseUrl?: string | null): Promise<RuntimeDetectionDTO> {
    const installDir = detectLocalFreeLLMInstallPath();
    const resolved = await resolveFreeLLMAPIGateway(customBaseUrl);

    return {
      providerType: this.providerType,
      installed: Boolean(installDir) || resolved.reachable,
      running: resolved.reachable,
      resolvedPath: resolved.reachable ? resolved.baseUrl : installDir,
      version: resolved.reachable
        ? `Running on ${new URL(resolved.dashboardUrl).host}`
        : installDir
          ? 'Installed (stopped)'
          : null,
      runtimeName: 'FreeLLMAPI Local Gateway',
      installUrl: 'https://github.com/tashfeenahmed/freellmapi',
      installGuidance:
        'Install the FreeLLMAPI desktop app (runs on http://127.0.0.1:31415) or self-hosted server (port 3001), then click Copy Key in FreeLLMAPI.',
      dashboardUrl: resolved.dashboardUrl,
      supportsAccountSignIn: false,
      supportsDeviceCode: false,
      supportsMultipleAccounts: true,
      detectedAt: new Date().toISOString(),
    };
  }

  async checkAuthentication(ctx: AuthAdapterContext): Promise<AuthVerificationResult> {
    const requestedBase = ctx.connection?.baseUrl?.trim() || null;
    const runtime = await this.detectRuntime(requestedBase);
    const activeBaseUrl = runtime.running && runtime.resolvedPath?.startsWith('http')
      ? runtime.resolvedPath
      : requestedBase || FREELMMAPI_DESKTOP_BASE_URL;
    const dashboardUrl = runtime.dashboardUrl || dashboardUrlFromBase(activeBaseUrl);

    if (!runtime.running) {
      return {
        authState: runtime.installed ? 'runtime_available' : 'not_configured',
        usageState: 'unavailable',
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
          ? `FreeLLMAPI is installed, but the gateway is not running on ${dashboardUrl}. Start FreeLLMAPI and try again.`
          : 'FreeLLMAPI gateway was not detected on ports 31415 or 3001. Start the FreeLLMAPI desktop app and click Check again.',
      };
    }

    const provider = new FreeLLMAPIProvider({
      connectionId: ctx.connection?.id ?? 'probe',
      providerType: 'freellmapi',
      name: ctx.connection?.name ?? 'FreeLLMAPI',
      authMethod: ctx.apiKey ? 'api_key' : 'none',
      apiKey: ctx.apiKey ?? null,
      baseUrl: activeBaseUrl,
      defaultModel: ctx.connection?.defaultModel ?? 'auto',
      requestTimeoutMs: ctx.connection?.requestTimeoutMs ?? 15_000,
      maxOutputTokens: ctx.connection?.maxOutputTokens ?? 1024,
    });

    const testRes = await provider.testConnection();
    if (testRes.ok) {
      const models = await provider.listModels().catch(() => []);
      const gatewayHealth = await provider.fetchGatewayHealth().catch(() => null);
      const nowIso = new Date().toISOString();

      return {
        authState: 'authenticated',
        usageState: 'available',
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
          label: `FreeLLMAPI (${new URL(dashboardUrl).host})`,
          plan: 'Unified Free-Tier Gateway',
          externalId: ctx.connection?.apiKeyHint ?? null,
          identityAvailable: false,
          authMode: 'local_gateway',
        },
        models,
        detectedRoutes: testRes.detectedRoutes ?? [],
        usageSnapshot: {
          providerType: 'freellmapi',
          source: gatewayHealth ? 'provider_reported' : 'local_tracked',
          usageStatus: 'available',
          executionReady: true,
          planType: 'Unified Free-Tier Gateway',
          rateLimitReachedType: null,
          dashboardUrl,
          windows: [],
          credits: null,
          lifetimeTokens: gatewayHealth?.tokensConsumed ?? null,
          nextResetAt: null,
          lastRefreshedAt: nowIso,
          message: gatewayHealth
            ? `Gateway healthy · ${models.length} model(s) available${
                gatewayHealth.providersCount !== null
                  ? ` · ${gatewayHealth.providersCount} provider(s)`
                  : ''
              }.`
            : `Gateway healthy on ${new URL(dashboardUrl).host} · ${models.length} model(s) available (SocialScout usage tracked locally).`,
        },
        usageLimitNote: null,
        usageResetsAt: null,
        message: `Connected to FreeLLMAPI (${new URL(dashboardUrl).host} · ${models.length} model${models.length === 1 ? '' : 's'} discovered).`,
      };
    }

    const needsKey = /401|403|authentication|key/i.test(testRes.message);
    if (needsKey) {
      return {
        authState: ctx.apiKey ? 'auth_expired' : 'not_signed_in',
        usageState: 'unavailable',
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
        account: null,
        models: [],
        usageLimitNote: null,
        usageResetsAt: null,
        message: ctx.apiKey
          ? 'Your FreeLLMAPI unified key was rejected. Click Copy Key in the FreeLLMAPI desktop app and update it.'
          : `FreeLLMAPI gateway detected on ${dashboardUrl}. Click Connect and paste your unified key (via Copy Key in FreeLLMAPI).`,
      };
    }

    const isLimit = testRes.status === 'rate_limited' || testRes.status === 'quota_exhausted';
    return {
      authState: isLimit ? 'authenticated' : 'auth_failed',
      usageState: isLimit ? 'exhausted' : 'unavailable',
      runtime,
      checks: {
        runtimeInstalled: true,
        runtimeRunning: true,
        protocolInitialized: true,
        modelCatalogAvailable: false,
        accountAuthenticated: isLimit,
        executionAuthorized: false,
        usageAvailable: false,
      },
      account: null,
      models: [],
      usageLimitNote: isLimit ? testRes.message : null,
      usageResetsAt: null,
      message: testRes.message,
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
