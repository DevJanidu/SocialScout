import type { AICapability, AIConnectionState, AIProviderType } from '../../../shared/constants/domain';
import { stripThinkingTags } from '../../social/reply-validator';
import {
  AIProviderError,
  estimateTokenCount,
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

export abstract class BaseOpenAICompatibleProvider implements AIProvider {
  readonly isCliAgentRuntime = false;
  protected readonly activeControllers = new Map<string, AbortController>();
  protected sessionRequests = 0;
  protected sessionTokens = 0;
  protected lastHealth: AIProviderHealthSnapshot = {
    status: 'not_configured',
    latencyMs: null,
    lastError: null,
    checkedAt: new Date().toISOString(),
  };

  constructor(
    public readonly providerType: AIProviderType,
    protected readonly config: AIProviderConfig,
    protected readonly capabilities: AICapability[]
  ) {}

  protected normalizeBaseUrl(): string {
    const trimmed = this.config.baseUrl.trim().replace(/\/+$/, '');
    if (!trimmed) {
      throw new AIProviderError('Base URL is not configured', 'AUTH_ERROR');
    }
    return trimmed;
  }

  protected buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (this.config.apiKey && this.config.apiKey.trim()) {
      headers.Authorization = `Bearer ${this.config.apiKey.trim()}`;
    }
    return headers;
  }

  async initialize(): Promise<void> {
    // Stateless HTTP provider; validate basic URL syntax if present.
    if (this.config.baseUrl.trim()) {
      new URL(this.config.baseUrl.trim());
    }
  }

  async authenticate(): Promise<{ authenticated: boolean; message: string }> {
    if (this.config.authMethod === 'api_key' && !this.config.apiKey?.trim()) {
      return { authenticated: false, message: 'API key is required for this connection' };
    }
    const test = await this.testConnection();
    return { authenticated: test.ok, message: test.message };
  }

  protected async fetchWithTimeout(
    url: string,
    init: RequestInit,
    requestId: string,
    timeoutMs: number
  ): Promise<Response> {
    const controller = new AbortController();
    this.activeControllers.set(requestId, controller);
    const timer = setTimeout(() => controller.abort(new Error('REQUEST_TIMEOUT')), timeoutMs);

    try {
      try {
        return await fetch(url, { ...init, signal: controller.signal });
      } catch (firstErr) {
        // Retry once on transient network / stale keep-alive socket failure (e.g. local FreeLLMAPI restart)
        if (controller.signal.aborted) throw firstErr;
        await new Promise((r) => setTimeout(r, 50));
        if (controller.signal.aborted) throw firstErr;
        return await fetch(url, { ...init, signal: controller.signal });
      }
    } catch (err) {
      if (controller.signal.aborted) {
        const reason = String(controller.signal.reason ?? '');
        if (reason.includes('REQUEST_TIMEOUT')) {
          throw new AIProviderError(
            `Request timed out after ${timeoutMs}ms`,
            'TIMEOUT',
            { transient: true, cause: err }
          );
        }
        throw new AIProviderError('Request was cancelled', 'CANCELLED', { cause: err });
      }
      throw new AIProviderError(
        `Unable to reach endpoint: ${err instanceof Error ? err.message : 'network error'}`,
        'UNREACHABLE',
        { transient: true, cause: err }
      );
    } finally {
      clearTimeout(timer);
      this.activeControllers.delete(requestId);
    }
  }

  protected async mapHttpError(res: Response): Promise<AIProviderError> {
    const retryAfter = parseRetryAfterHeader(res.headers.get('retry-after'));
    let detail = '';
    try {
      const bodyText = await res.text();
      if (bodyText) {
        try {
          const parsed = JSON.parse(bodyText) as { error?: { message?: string }; message?: string };
          detail = parsed.error?.message ?? parsed.message ?? bodyText.slice(0, 240);
        } catch {
          detail = bodyText.slice(0, 240);
        }
      }
    } catch {
      // ignore body read error
    }

    if (res.status === 401 || res.status === 403) {
      return new AIProviderError(
        `Authentication failed (${res.status}): ${detail || 'Invalid API key or insufficient permissions'}`,
        'AUTH_ERROR',
        { httpStatus: res.status, transient: false }
      );
    }
    if (res.status === 429) {
      const isQuota = /quota|insufficient_quota|billing/i.test(detail);
      return new AIProviderError(
        `Provider limit hit (${res.status}): ${detail || 'Rate limit exceeded'}`,
        isQuota ? 'QUOTA_EXHAUSTED' : 'RATE_LIMITED',
        { httpStatus: 429, retryAfterSeconds: retryAfter, transient: !isQuota }
      );
    }
    if (res.status === 404 || /model.*not.*found|does not exist|unsupported model/i.test(detail)) {
      return new AIProviderError(
        `Unsupported or unavailable model (${res.status}): ${detail || res.statusText}`,
        'MODEL_UNSUPPORTED',
        { httpStatus: res.status, transient: false }
      );
    }
    if (res.status >= 500) {
      return new AIProviderError(
        `Upstream server error (${res.status}): ${detail || res.statusText}`,
        'PROVIDER_ERROR',
        { httpStatus: res.status, retryAfterSeconds: retryAfter, transient: true }
      );
    }
    return new AIProviderError(
      `Provider request failed (${res.status}): ${detail || res.statusText}`,
      'PROVIDER_ERROR',
      { httpStatus: res.status, transient: false }
    );
  }

  async listModels(): Promise<DiscoveredModel[]> {
    const baseUrl = this.normalizeBaseUrl();
    const res = await this.fetchWithTimeout(
      `${baseUrl}/models`,
      { method: 'GET', headers: this.buildHeaders() },
      `models-${Date.now()}`,
      this.config.requestTimeoutMs
    );

    if (!res.ok) {
      throw await this.mapHttpError(res);
    }

    type RawModelItem = {
      id?: string;
      name?: string;
      context_length?: number;
      max_output_tokens?: number;
    };

    const payload = (await res.json()) as {
      data?: RawModelItem[];
      models?: RawModelItem[];
    };

    const rawList: RawModelItem[] = Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload.models)
        ? payload.models
        : [];

    const models: DiscoveredModel[] = rawList
      .map((item) => {
        const modelId = String(item.id ?? item.name ?? '').trim();
        if (!modelId) return null;
        return {
          modelId,
          displayName: String(item.name ?? modelId),
          contextWindow: typeof item.context_length === 'number' ? item.context_length : null,
          maxOutputTokens:
            typeof item.max_output_tokens === 'number' ? item.max_output_tokens : null,
          capabilities: this.getCapabilities(),
        };
      })
      .filter((m): m is NonNullable<typeof m> => m !== null);

    return models;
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
        message:
          models.length > 0
            ? `Connected successfully. Discovered ${models.length} model(s).`
            : 'Connected successfully (endpoint returned 0 listed models; you may configure a manual model ID).',
      };
    } catch (err) {
      const latencyMs = Date.now() - start;
      const mappedStatus: AIConnectionState =
        err instanceof AIProviderError
          ? err.code === 'RATE_LIMITED'
            ? 'rate_limited'
            : err.code === 'QUOTA_EXHAUSTED'
              ? 'quota_exhausted'
              : err.code === 'UNREACHABLE' || err.code === 'TIMEOUT'
                ? 'offline'
                : 'needs_attention'
          : 'offline';
      const msg = err instanceof Error ? err.message : String(err);
      this.lastHealth = {
        status: mappedStatus,
        latencyMs,
        lastError: msg,
        checkedAt: new Date().toISOString(),
      };
      return {
        ok: false,
        status: mappedStatus,
        latencyMs,
        message: msg,
      };
    }
  }

  async generateText(request: AIGenerateRequest): Promise<AIGenerateResponse> {
    const baseUrl = this.normalizeBaseUrl();
    const modelId = request.model || this.config.defaultModel;
    if (!modelId) {
      throw new AIProviderError(
        'No model selected for this connection. Refresh models or set a default model.',
        'INVALID_RESPONSE'
      );
    }

    const body: Record<string, unknown> = {
      model: modelId,
      messages: request.messages,
      max_tokens: request.maxOutputTokens ?? this.config.maxOutputTokens,
      temperature: request.temperature ?? 0.2,
      stream: false,
    };

    if (request.responseFormat === 'json') {
      body.response_format = { type: 'json_object' };
    }

    const start = Date.now();
    const res = await this.fetchWithTimeout(
      `${baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(body),
      },
      request.requestId,
      request.timeoutMs ?? this.config.requestTimeoutMs
    );

    if (!res.ok) {
      throw await this.mapHttpError(res);
    }

    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };

    const rawContent = data.choices?.[0]?.message?.content ?? '';
    // Never leak <think>...</think> or reasoning_content blocks into final text
    const text = stripThinkingTags(rawContent);
    const hasExactUsage =
      typeof data.usage?.prompt_tokens === 'number' ||
      typeof data.usage?.completion_tokens === 'number' ||
      typeof data.usage?.total_tokens === 'number';
    const promptTokens = hasExactUsage
      ? data.usage?.prompt_tokens ?? 0
      : estimateTokenCount(request.messages.map((m) => m.content).join('\n'));
    const completionTokens = hasExactUsage
      ? data.usage?.completion_tokens ?? 0
      : estimateTokenCount(text);
    const totalTokens = hasExactUsage
      ? data.usage?.total_tokens ?? promptTokens + completionTokens
      : promptTokens + completionTokens;
    const latencyMs = Date.now() - start;

    this.sessionRequests += 1;
    this.sessionTokens += totalTokens;
    this.lastHealth = {
      status: 'ready',
      latencyMs,
      lastError: null,
      checkedAt: new Date().toISOString(),
    };

    return {
      text,
      modelId: data.model ?? modelId,
      usage: { promptTokens, completionTokens, totalTokens, estimated: !hasExactUsage },
      latencyMs,
      finishReason: data.choices?.[0]?.finish_reason,
    };
  }

  async generateStructuredOutput<T = Record<string, unknown>>(
    request: AIGenerateRequest
  ): Promise<AIStructuredResponse<T>> {
    const response = await this.generateText({
      ...request,
      responseFormat: 'json',
    });
    const parsed = extractJsonFromText<T>(response.text);
    return {
      ...response,
      data: parsed,
    };
  }

  async streamResponse(
    request: AIGenerateRequest,
    onChunk: (chunk: AIStreamChunk) => void
  ): Promise<AIGenerateResponse> {
    const baseUrl = this.normalizeBaseUrl();
    const modelId = request.model || this.config.defaultModel;
    if (!modelId) {
      throw new AIProviderError('No model selected for streaming request', 'INVALID_RESPONSE');
    }

    const start = Date.now();
    const res = await this.fetchWithTimeout(
      `${baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({
          model: modelId,
          messages: request.messages,
          max_tokens: request.maxOutputTokens ?? this.config.maxOutputTokens,
          temperature: request.temperature ?? 0.2,
          stream: true,
        }),
      },
      request.requestId,
      request.timeoutMs ?? this.config.requestTimeoutMs
    );

    if (!res.ok) {
      throw await this.mapHttpError(res);
    }

    if (!res.body) {
      throw new AIProviderError('Streaming response body was empty', 'INVALID_RESPONSE');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') {
          onChunk({ delta: '', done: true, usage });
          continue;
        }
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
          };
          const delta = parsed.choices?.[0]?.delta?.content ?? '';
          if (parsed.usage) {
            usage = {
              promptTokens: parsed.usage.prompt_tokens ?? 0,
              completionTokens: parsed.usage.completion_tokens ?? 0,
              totalTokens: parsed.usage.total_tokens ?? 0,
            };
          }
          if (delta) {
            fullText += delta;
            onChunk({ delta, done: false });
          }
        } catch {
          // ignore malformed SSE keepalive frames
        }
      }
    }

    const latencyMs = Date.now() - start;
    this.sessionRequests += 1;
    this.sessionTokens += usage.totalTokens;
    return {
      text: fullText,
      modelId,
      usage,
      latencyMs,
    };
  }

  getCapabilities(): AICapability[] {
    return [...this.capabilities];
  }

  getUsage(): { requests: number; totalTokens: number } {
    return { requests: this.sessionRequests, totalTokens: this.sessionTokens };
  }

  getHealth(): AIProviderHealthSnapshot {
    return { ...this.lastHealth };
  }

  cancelRequest(requestId: string): boolean {
    const controller = this.activeControllers.get(requestId);
    if (!controller) return false;
    controller.abort(new Error('USER_CANCELLED'));
    this.activeControllers.delete(requestId);
    return true;
  }
}
