import type { AIConnectionState } from '../../../shared/constants/domain';
import { BaseOpenAICompatibleProvider } from './base-openai';
import type { AIProviderConfig, DiscoveredModel } from '../types';

export interface FreeLLMAPIGatewayHealth {
  healthy: boolean;
  providersCount: number | null;
  requestsToday: number | null;
  tokensConsumed: number | null;
  successfulRequests: number | null;
  failedRequests: number | null;
  lastUsedModel: string | null;
}

/**
 * First-class FreeLLMAPI gateway adapter (https://github.com/tashfeenahmed/freellmapi).
 * Supports both FreeLLMAPI Desktop (http://127.0.0.1:31415/v1) and self-hosted servers (port 3001).
 * Dynamically discovers available models via GET /v1/models, supports `auto` and `auto:<strategy>`
 * routing models, and queries documented gateway health without hardcoding online catalogs.
 */
export class FreeLLMAPIProvider extends BaseOpenAICompatibleProvider {
  constructor(config: AIProviderConfig) {
    super('freellmapi', config, [
      'text_generation',
      'structured_json',
      'tool_calling',
      'streaming',
    ]);
  }

  override async listModels(): Promise<DiscoveredModel[]> {
    const discovered = await super.listModels();

    const formatted: DiscoveredModel[] = discovered.map((m) => {
      const id = m.modelId;
      if (id === 'auto') {
        return {
          ...m,
          displayName: 'Auto (Recommended)',
          description: 'Automatic FreeLLMAPI routing & failover across available providers',
        };
      }
      if (id.startsWith('auto:')) {
        const strategy = id.slice(5);
        return {
          ...m,
          displayName: `Auto (${strategy})`,
          description: `FreeLLMAPI "${strategy}" routing strategy`,
        };
      }
      return m;
    });

    // Ensure `auto` is offered as the primary automatic router if `/v1/models` succeeded
    if (!formatted.some((m) => m.modelId === 'auto')) {
      formatted.unshift({
        modelId: 'auto',
        displayName: 'Auto (Recommended)',
        description: 'Automatic FreeLLMAPI routing & failover across available providers',
        capabilities: this.capabilities,
      });
    } else {
      formatted.sort((a, b) => {
        const aAuto = a.modelId === 'auto' ? 0 : a.modelId.startsWith('auto:') ? 1 : 2;
        const bAuto = b.modelId === 'auto' ? 0 : b.modelId.startsWith('auto:') ? 1 : 2;
        return aAuto - bAuto;
      });
    }

    return formatted;
  }

  async fetchGatewayHealth(): Promise<FreeLLMAPIGatewayHealth | null> {
    const baseUrl = this.normalizeBaseUrl();
    const rootUrl = baseUrl.replace(/\/v1$/i, '');

    const tryJson = async (url: string): Promise<Record<string, unknown> | null> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(3000, this.config.requestTimeoutMs));
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: this.buildHeaders(),
          signal: controller.signal,
        });
        if (!res.ok) return null;
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('json')) return null;
        return (await res.json()) as Record<string, unknown>;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    };

    const [healthData, analyticsData, usageData] = await Promise.all([
      tryJson(`${rootUrl}/api/health`),
      tryJson(`${rootUrl}/api/analytics`),
      tryJson(`${baseUrl}/usage`),
    ]);

    const merged = { ...(healthData ?? {}), ...(analyticsData ?? {}), ...(usageData ?? {}) };
    if (Object.keys(merged).length === 0) return null;

    const numOrNull = (val: unknown): number | null =>
      typeof val === 'number' && Number.isFinite(val) ? val : null;

    return {
      healthy: merged.status === 'ok' || merged.healthy === true || healthData !== null,
      providersCount: Array.isArray(merged.providers)
        ? merged.providers.length
        : numOrNull(merged.providersCount ?? merged.activeProviders),
      requestsToday: numOrNull(merged.requestsToday ?? merged.todayRequests ?? merged.totalRequests),
      tokensConsumed: numOrNull(merged.tokensConsumed ?? merged.totalTokens),
      successfulRequests: numOrNull(merged.successfulRequests ?? merged.successCount),
      failedRequests: numOrNull(merged.failedRequests ?? merged.failureCount),
      lastUsedModel: typeof merged.lastUsedModel === 'string' ? merged.lastUsedModel : null,
    };
  }

  async detectSupportedRoutes(): Promise<string[]> {
    const baseUrl = this.normalizeBaseUrl();
    const detected: string[] = [];

    const probe = async (pathSuffix: string, method: 'GET' | 'OPTIONS') => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(4000, this.config.requestTimeoutMs));
      try {
        const res = await fetch(`${baseUrl}${pathSuffix}`, {
          method,
          headers: this.buildHeaders(),
          signal: controller.signal,
        });
        if (res.status !== 404) {
          detected.push(pathSuffix);
        }
      } catch {
        // ignore probe error
      } finally {
        clearTimeout(timer);
      }
    };

    await probe('/models', 'GET');
    await probe('/chat/completions', 'OPTIONS');
    await probe('/responses', 'OPTIONS');
    await probe('/messages', 'OPTIONS');

    return Array.from(new Set(detected));
  }

  override async testConnection(): Promise<{
    ok: boolean;
    status: AIConnectionState;
    latencyMs: number;
    message: string;
    discoveredModelCount?: number;
    detectedRoutes?: string[];
  }> {
    const baseResult = await super.testConnection();
    if (!baseResult.ok) return baseResult;
    const detectedRoutes = await this.detectSupportedRoutes();
    return {
      ...baseResult,
      detectedRoutes,
      message: `${baseResult.message}${
        detectedRoutes.length > 0 ? ` Verified routes: ${detectedRoutes.join(', ')}.` : ''
      }`,
    };
  }
}
