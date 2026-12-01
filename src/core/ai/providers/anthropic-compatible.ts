import type { AICapability, AIConnectionState } from '../../../shared/constants/domain';
import {
  AIProviderError,
  extractJsonFromText,
  parseRetryAfterHeader,
  type AIGenerateRequest,
  type AIGenerateResponse,
  type AIProvider,
  type AIProviderConfig,
  type AIProviderHealthSnapshot,
  type AIStreamChunk,
  type AIStructuredResponse,
  type DiscoveredModel,
} from '../types';

export class AnthropicCompatibleProvider implements AIProvider {
  readonly isCliAgentRuntime = false;
  private readonly activeControllers = new Map<string, AbortController>();
  private sessionRequests = 0;
  private sessionTokens = 0;
  private lastHealth: AIProviderHealthSnapshot = {
    status: 'not_configured',
    latencyMs: null,
    lastError: null,
    checkedAt: new Date().toISOString(),
  };

  constructor(private readonly config: AIProviderConfig) {}

  get providerType() {
    return this.config.providerType;
  }

  private baseUrl(): string {
    return (this.config.baseUrl.trim() || 'https://api.anthropic.com').replace(/\/+$/, '');
  }

  private headers(): Record<string, string> {
    if (!this.config.apiKey?.trim()) {
      throw new AIProviderError('Anthropic API key is required', 'AUTH_ERROR');
    }
    return {
      'Content-Type': 'application/json',
      'x-api-key': this.config.apiKey.trim(),
      'anthropic-version': '2023-06-01',
    };
  }

  async initialize(): Promise<void> {
    new URL(this.baseUrl());
  }

  async authenticate(): Promise<{ authenticated: boolean; message: string }> {
    const t = await this.testConnection();
    return { authenticated: t.ok, message: t.message };
  }

  async listModels(): Promise<DiscoveredModel[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);
    try {
      const res = await fetch(`${this.baseUrl()}/v1/models`, {
        method: 'GET',
        headers: this.headers(),
        signal: controller.signal,
      });
      if (!res.ok) {
        const retryAfter = parseRetryAfterHeader(res.headers.get('retry-after'));
        if (res.status === 401 || res.status === 403) {
          throw new AIProviderError('Anthropic authentication failed', 'AUTH_ERROR', {
            httpStatus: res.status,
          });
        }
        if (res.status === 429) {
          throw new AIProviderError('Anthropic rate limited', 'RATE_LIMITED', {
            httpStatus: 429,
            retryAfterSeconds: retryAfter,
            transient: true,
          });
        }
        throw new AIProviderError(`Anthropic /v1/models failed (${res.status})`, 'PROVIDER_ERROR', {
          httpStatus: res.status,
        });
      }
      const data = (await res.json()) as { data?: Array<{ id: string; display_name?: string }> };
      return (data.data ?? []).map((m) => ({
        modelId: m.id,
        displayName: m.display_name ?? m.id,
        capabilities: this.getCapabilities(),
      }));
    } catch (err) {
      if (err instanceof AIProviderError) throw err;
      throw new AIProviderError(
        `Unable to reach Anthropic endpoint: ${err instanceof Error ? err.message : 'network error'}`,
        'UNREACHABLE',
        { transient: true }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async testConnection(): Promise<{
    ok: boolean;
    status: AIConnectionState;
    latencyMs: number;
    message: string;
    discoveredModelCount?: number;
  }> {
    const start = Date.now();
    try {
      const models = await this.listModels();
      const latencyMs = Date.now() - start;
      this.lastHealth = {
        status: 'ready',
        latencyMs,
        lastError: null,
        checkedAt: new Date().toISOString(),
      };
      return {
        ok: true,
        status: 'ready',
        latencyMs,
        discoveredModelCount: models.length,
        message: `Connected. Discovered ${models.length} Anthropic-compatible model(s).`,
      };
    } catch (err) {
      const latencyMs = Date.now() - start;
      const msg = err instanceof Error ? err.message : String(err);
      const status: AIConnectionState =
        err instanceof AIProviderError && err.code === 'RATE_LIMITED'
          ? 'rate_limited'
          : err instanceof AIProviderError && err.code === 'UNREACHABLE'
            ? 'offline'
            : 'needs_attention';
      this.lastHealth = { status, latencyMs, lastError: msg, checkedAt: new Date().toISOString() };
      return { ok: false, status, latencyMs, message: msg };
    }
  }

  async generateText(request: AIGenerateRequest): Promise<AIGenerateResponse> {
    const modelId = request.model || this.config.defaultModel;
    if (!modelId) {
      throw new AIProviderError('No model configured for Anthropic connection', 'INVALID_RESPONSE');
    }

    const systemParts = request.messages.filter((m) => m.role === 'system').map((m) => m.content);
    const nonSystem = request.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role, content: m.content }));

    const controller = new AbortController();
    this.activeControllers.set(request.requestId, controller);
    const timer = setTimeout(
      () => controller.abort(new Error('REQUEST_TIMEOUT')),
      request.timeoutMs ?? this.config.requestTimeoutMs
    );

    const start = Date.now();
    try {
      const res = await fetch(`${this.baseUrl()}/v1/messages`, {
        method: 'POST',
        headers: this.headers(),
        signal: controller.signal,
        body: JSON.stringify({
          model: modelId,
          max_tokens: request.maxOutputTokens ?? this.config.maxOutputTokens,
          system: systemParts.length > 0 ? systemParts.join('\n') : undefined,
          messages: nonSystem,
          temperature: request.temperature ?? 0.2,
        }),
      });

      if (!res.ok) {
        const retryAfter = parseRetryAfterHeader(res.headers.get('retry-after'));
        const txt = await res.text().catch(() => '');
        if (res.status === 401 || res.status === 403) {
          throw new AIProviderError(`Authentication failed: ${txt.slice(0, 180)}`, 'AUTH_ERROR');
        }
        if (res.status === 429) {
          throw new AIProviderError(`Rate limited: ${txt.slice(0, 180)}`, 'RATE_LIMITED', {
            retryAfterSeconds: retryAfter,
            transient: true,
          });
        }
        throw new AIProviderError(`Anthropic error (${res.status}): ${txt.slice(0, 180)}`, 'PROVIDER_ERROR', {
          httpStatus: res.status,
          transient: res.status >= 500,
        });
      }

      const data = (await res.json()) as {
        model?: string;
        content?: Array<{ type: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const text = (data.content ?? [])
        .filter((c) => c.type === 'text')
        .map((c) => c.text ?? '')
        .join('');
      const promptTokens = data.usage?.input_tokens ?? 0;
      const completionTokens = data.usage?.output_tokens ?? 0;
      const totalTokens = promptTokens + completionTokens;
      const latencyMs = Date.now() - start;

      this.sessionRequests += 1;
      this.sessionTokens += totalTokens;
      this.lastHealth = { status: 'ready', latencyMs, lastError: null, checkedAt: new Date().toISOString() };
      return {
        text,
        modelId: data.model ?? modelId,
        usage: { promptTokens, completionTokens, totalTokens },
        latencyMs,
      };
    } finally {
      clearTimeout(timer);
      this.activeControllers.delete(request.requestId);
    }
  }

  async generateStructuredOutput<T = Record<string, unknown>>(
    request: AIGenerateRequest
  ): Promise<AIStructuredResponse<T>> {
    const res = await this.generateText({
      ...request,
      messages: [
        { role: 'system', content: 'Return strictly valid JSON with no markdown commentary.' },
        ...request.messages,
      ],
    });
    return { ...res, data: extractJsonFromText<T>(res.text) };
  }

  async streamResponse(
    request: AIGenerateRequest,
    onChunk: (chunk: AIStreamChunk) => void
  ): Promise<AIGenerateResponse> {
    const res = await this.generateText(request);
    onChunk({ delta: res.text, done: true, usage: res.usage });
    return res;
  }

  getCapabilities(): AICapability[] {
    return ['text_generation', 'structured_json', 'tool_calling', 'reasoning'];
  }

  getUsage(): { requests: number; totalTokens: number } {
    return { requests: this.sessionRequests, totalTokens: this.sessionTokens };
  }

  getHealth(): AIProviderHealthSnapshot {
    return { ...this.lastHealth };
  }

  cancelRequest(requestId: string): boolean {
    const ctrl = this.activeControllers.get(requestId);
    if (!ctrl) return false;
    ctrl.abort();
    this.activeControllers.delete(requestId);
    return true;
  }
}
