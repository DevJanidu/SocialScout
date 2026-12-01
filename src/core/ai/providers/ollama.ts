import type { AICapability, AIConnectionState } from '../../../shared/constants/domain';
import {
  AIProviderError,
  extractJsonFromText,
  type AIGenerateRequest,
  type AIGenerateResponse,
  type AIProvider,
  type AIProviderConfig,
  type AIProviderHealthSnapshot,
  type AIStreamChunk,
  type AIStructuredResponse,
  type DiscoveredModel,
} from '../types';

export class OllamaProvider implements AIProvider {
  readonly providerType = 'ollama' as const;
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
    return (this.config.baseUrl.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  }

  async initialize(): Promise<void> {
    new URL(this.baseUrl());
  }

  async authenticate(): Promise<{ authenticated: boolean; message: string }> {
    const test = await this.testConnection();
    return { authenticated: test.ok, message: test.message };
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    requestId: string,
    timeoutMs: number
  ): Promise<Response> {
    const controller = new AbortController();
    this.activeControllers.set(requestId, controller);
    const timer = setTimeout(() => controller.abort(new Error('REQUEST_TIMEOUT')), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (controller.signal.aborted) {
        const reason = String(controller.signal.reason ?? '');
        if (reason.includes('REQUEST_TIMEOUT')) {
          throw new AIProviderError(`Ollama timed out after ${timeoutMs}ms`, 'TIMEOUT', {
            transient: true,
          });
        }
        throw new AIProviderError('Ollama request cancelled', 'CANCELLED');
      }
      throw new AIProviderError(
        `Ollama server unreachable at ${this.baseUrl()}: ${err instanceof Error ? err.message : 'network error'}`,
        'UNREACHABLE',
        { transient: true }
      );
    } finally {
      clearTimeout(timer);
      this.activeControllers.delete(requestId);
    }
  }

  async listModels(): Promise<DiscoveredModel[]> {
    const res = await this.fetchWithTimeout(
      `${this.baseUrl()}/api/tags`,
      { method: 'GET' },
      `ollama-tags-${Date.now()}`,
      this.config.requestTimeoutMs
    );
    if (!res.ok) {
      throw new AIProviderError(`Ollama /api/tags failed (${res.status})`, 'PROVIDER_ERROR', {
        httpStatus: res.status,
      });
    }
    const data = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
    return (data.models ?? [])
      .map((m) => {
        const id = String(m.name ?? m.model ?? '').trim();
        if (!id) return null;
        return {
          modelId: id,
          displayName: id,
          contextWindow: null,
          maxOutputTokens: null,
          capabilities: this.getCapabilities(),
        };
      })
      .filter((m): m is NonNullable<typeof m> => m !== null);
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
            ? `Ollama connected. Found ${models.length} local model(s).`
            : 'Ollama is running, but no local models are installed yet (run `ollama pull <model>`).',
      };
    } catch (err) {
      const latencyMs = Date.now() - start;
      const msg = err instanceof Error ? err.message : String(err);
      this.lastHealth = {
        status: 'offline',
        latencyMs,
        lastError: msg,
        checkedAt: new Date().toISOString(),
      };
      return {
        ok: false,
        status: 'offline',
        latencyMs,
        message: msg,
      };
    }
  }

  async generateText(request: AIGenerateRequest): Promise<AIGenerateResponse> {
    const modelId = request.model || this.config.defaultModel;
    if (!modelId) {
      throw new AIProviderError('No Ollama model configured', 'INVALID_RESPONSE');
    }
    const start = Date.now();
    const res = await this.fetchWithTimeout(
      `${this.baseUrl()}/api/chat`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: modelId,
          messages: request.messages,
          stream: false,
          format: request.responseFormat === 'json' ? 'json' : undefined,
          options: {
            num_predict: request.maxOutputTokens ?? this.config.maxOutputTokens,
            temperature: request.temperature ?? 0.2,
          },
        }),
      },
      request.requestId,
      request.timeoutMs ?? this.config.requestTimeoutMs
    );

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new AIProviderError(
        `Ollama chat failed (${res.status}): ${txt.slice(0, 200)}`,
        'PROVIDER_ERROR',
        { httpStatus: res.status, transient: res.status >= 500 }
      );
    }

    const data = (await res.json()) as {
      model?: string;
      message?: { content?: string };
      prompt_eval_count?: number;
      eval_count?: number;
    };

    const promptTokens = data.prompt_eval_count ?? 0;
    const completionTokens = data.eval_count ?? 0;
    const totalTokens = promptTokens + completionTokens;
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
      text: (data.message?.content ?? '').replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '').replace(/<(think|thinking|reasoning)>[\s\S]*$/gi, '').trim(),
      modelId: data.model ?? modelId,
      usage: { promptTokens, completionTokens, totalTokens },
      latencyMs,
    };
  }

  async generateStructuredOutput<T = Record<string, unknown>>(
    request: AIGenerateRequest
  ): Promise<AIStructuredResponse<T>> {
    const res = await this.generateText({ ...request, responseFormat: 'json' });
    return {
      ...res,
      data: extractJsonFromText<T>(res.text),
    };
  }

  async streamResponse(
    request: AIGenerateRequest,
    onChunk: (chunk: AIStreamChunk) => void
  ): Promise<AIGenerateResponse> {
    const modelId = request.model || this.config.defaultModel;
    if (!modelId) {
      throw new AIProviderError('No Ollama model configured', 'INVALID_RESPONSE');
    }
    const start = Date.now();
    const res = await this.fetchWithTimeout(
      `${this.baseUrl()}/api/chat`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: modelId,
          messages: request.messages,
          stream: true,
          options: {
            num_predict: request.maxOutputTokens ?? this.config.maxOutputTokens,
            temperature: request.temperature ?? 0.2,
          },
        }),
      },
      request.requestId,
      request.timeoutMs ?? this.config.requestTimeoutMs
    );
    if (!res.ok || !res.body) {
      throw new AIProviderError(`Ollama streaming failed (${res.status})`, 'PROVIDER_ERROR');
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
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as {
            message?: { content?: string };
            done?: boolean;
            prompt_eval_count?: number;
            eval_count?: number;
          };
          const delta = parsed.message?.content ?? '';
          if (delta) {
            fullText += delta;
            onChunk({ delta, done: false });
          }
          if (parsed.done) {
            const p = parsed.prompt_eval_count ?? 0;
            const c = parsed.eval_count ?? 0;
            usage = { promptTokens: p, completionTokens: c, totalTokens: p + c };
            onChunk({ delta: '', done: true, usage });
          }
        } catch {
          // ignore partial json
        }
      }
    }

    this.sessionRequests += 1;
    this.sessionTokens += usage.totalTokens;
    return { text: fullText, modelId, usage, latencyMs: Date.now() - start };
  }

  getCapabilities(): AICapability[] {
    return ['text_generation', 'structured_json', 'streaming'];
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
    ctrl.abort(new Error('USER_CANCELLED'));
    this.activeControllers.delete(requestId);
    return true;
  }
}
