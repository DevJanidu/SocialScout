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

export class GoogleGeminiProvider implements AIProvider {
  readonly providerType = 'google_gemini' as const;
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

  private baseUrl(): string {
    return (
      this.config.baseUrl.trim() || 'https://generativelanguage.googleapis.com/v1beta'
    ).replace(/\/+$/, '');
  }

  private headers(): Record<string, string> {
    if (!this.config.apiKey?.trim()) {
      throw new AIProviderError('Google Gemini API key is required', 'AUTH_ERROR');
    }
    return {
      'Content-Type': 'application/json',
      'x-goog-api-key': this.config.apiKey.trim(),
    };
  }

  async initialize(): Promise<void> {
    new URL(this.baseUrl());
  }

  async authenticate(): Promise<{ authenticated: boolean; message: string }> {
    const res = await this.testConnection();
    return { authenticated: res.ok, message: res.message };
  }

  async listModels(): Promise<DiscoveredModel[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);
    try {
      const res = await fetch(`${this.baseUrl()}/models`, {
        method: 'GET',
        headers: this.headers(),
        signal: controller.signal,
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          throw new AIProviderError('Gemini API key rejected', 'AUTH_ERROR');
        }
        throw new AIProviderError(`Gemini listModels failed (${res.status})`, 'PROVIDER_ERROR');
      }
      const data = (await res.json()) as {
        models?: Array<{
          name: string;
          displayName?: string;
          inputTokenLimit?: number;
          outputTokenLimit?: number;
          supportedGenerationMethods?: string[];
        }>;
      };
      return (data.models ?? [])
        .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => ({
          modelId: m.name.replace(/^models\//, ''),
          displayName: m.displayName ?? m.name.replace(/^models\//, ''),
          contextWindow: m.inputTokenLimit ?? null,
          maxOutputTokens: m.outputTokenLimit ?? null,
          capabilities: this.getCapabilities(),
        }));
    } catch (err) {
      if (err instanceof AIProviderError) throw err;
      throw new AIProviderError(
        `Unable to reach Gemini API: ${err instanceof Error ? err.message : 'network error'}`,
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
      this.lastHealth = { status: 'ready', latencyMs, lastError: null, checkedAt: new Date().toISOString() };
      return {
        ok: true,
        status: 'ready',
        latencyMs,
        discoveredModelCount: models.length,
        message: `Connected to Google Gemini API. Found ${models.length} model(s).`,
      };
    } catch (err) {
      const latencyMs = Date.now() - start;
      const msg = err instanceof Error ? err.message : String(err);
      const status: AIConnectionState =
        err instanceof AIProviderError && err.code === 'UNREACHABLE' ? 'offline' : 'needs_attention';
      this.lastHealth = { status, latencyMs, lastError: msg, checkedAt: new Date().toISOString() };
      return { ok: false, status, latencyMs, message: msg };
    }
  }

  async generateText(request: AIGenerateRequest): Promise<AIGenerateResponse> {
    const modelId = (request.model || this.config.defaultModel || '').replace(/^models\//, '');
    if (!modelId) {
      throw new AIProviderError('No Gemini model selected', 'INVALID_RESPONSE');
    }

    const systemText = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n');

    const contents = request.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));

    const controller = new AbortController();
    this.activeControllers.set(request.requestId, controller);
    const timer = setTimeout(
      () => controller.abort(),
      request.timeoutMs ?? this.config.requestTimeoutMs
    );

    const start = Date.now();
    try {
      const res = await fetch(`${this.baseUrl()}/models/${encodeURIComponent(modelId)}:generateContent`, {
        method: 'POST',
        headers: this.headers(),
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: systemText ? { parts: [{ text: systemText }] } : undefined,
          contents,
          generationConfig: {
            maxOutputTokens: request.maxOutputTokens ?? this.config.maxOutputTokens,
            temperature: request.temperature ?? 0.2,
            responseMimeType: request.responseFormat === 'json' ? 'application/json' : undefined,
          },
        }),
      });

      if (!res.ok) {
        const retryAfter = parseRetryAfterHeader(res.headers.get('retry-after'));
        const txt = await res.text().catch(() => '');
        if (res.status === 429) {
          throw new AIProviderError(`Gemini rate limited: ${txt.slice(0, 180)}`, 'RATE_LIMITED', {
            retryAfterSeconds: retryAfter,
            transient: true,
          });
        }
        throw new AIProviderError(`Gemini API error (${res.status}): ${txt.slice(0, 180)}`, 'PROVIDER_ERROR', {
          httpStatus: res.status,
          transient: res.status >= 500,
        });
      }

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          totalTokenCount?: number;
        };
      };

      const text = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
      const promptTokens = data.usageMetadata?.promptTokenCount ?? 0;
      const completionTokens = data.usageMetadata?.candidatesTokenCount ?? 0;
      const totalTokens = data.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens;
      const latencyMs = Date.now() - start;

      this.sessionRequests += 1;
      this.sessionTokens += totalTokens;
      this.lastHealth = { status: 'ready', latencyMs, lastError: null, checkedAt: new Date().toISOString() };
      return { text, modelId, usage: { promptTokens, completionTokens, totalTokens }, latencyMs };
    } finally {
      clearTimeout(timer);
      this.activeControllers.delete(request.requestId);
    }
  }

  async generateStructuredOutput<T = Record<string, unknown>>(
    request: AIGenerateRequest
  ): Promise<AIStructuredResponse<T>> {
    const res = await this.generateText({ ...request, responseFormat: 'json' });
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
    return ['text_generation', 'structured_json', 'tool_calling', 'vision', 'reasoning'];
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
