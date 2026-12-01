import { BaseOpenAICompatibleProvider } from './base-openai';
import {
  AIProviderError,
  estimateTokenCount,
  type AIGenerateRequest,
  type AIGenerateResponse,
  type AIProviderConfig,
} from '../types';

/**
 * Official OpenAI Responses API adapter (`POST /v1/responses`), with clean fallback to
 * `/v1/chat/completions` when connected to a compatible proxy that only implements Chat Completions.
 */
export class OpenAIResponsesProvider extends BaseOpenAICompatibleProvider {
  constructor(config: AIProviderConfig) {
    super(config.providerType, config, [
      'text_generation',
      'structured_json',
      'tool_calling',
      'vision',
      'reasoning',
      'streaming',
    ]);
  }

  override async generateText(request: AIGenerateRequest): Promise<AIGenerateResponse> {
    const baseUrl = this.normalizeBaseUrl();
    const modelId = request.model || this.config.defaultModel;
    if (!modelId) {
      throw new AIProviderError(
        'No model selected for OpenAI connection. Refresh models or pick a default model.',
        'INVALID_RESPONSE'
      );
    }

    const instructions = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n');
    const input = request.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role, content: m.content }));

    const body: Record<string, unknown> = {
      model: modelId,
      input,
      max_output_tokens: request.maxOutputTokens ?? this.config.maxOutputTokens,
      temperature: request.temperature ?? 0.2,
    };
    if (instructions) body.instructions = instructions;
    if (request.responseFormat === 'json') {
      body.text = { format: { type: 'json_object' } };
    }

    const start = Date.now();
    const res = await this.fetchWithTimeout(
      `${baseUrl}/responses`,
      {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(body),
      },
      request.requestId,
      request.timeoutMs ?? this.config.requestTimeoutMs
    );

    // If a custom OpenAI-compatible server doesn't implement /v1/responses, cleanly fall back to /chat/completions
    if (res.status === 404 || res.status === 405) {
      const errText = await res.clone().text().catch(() => '');
      if (!/model/i.test(errText)) {
        return super.generateText(request);
      }
    }

    if (!res.ok) {
      throw await this.mapHttpError(res);
    }

    const data = (await res.json()) as {
      model?: string;
      output_text?: string;
      output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
      choices?: Array<{ message?: { content?: string } }>;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };

    const outputText =
      typeof data.output_text === 'string'
        ? data.output_text
        : Array.isArray(data.output) && data.output.length > 0
          ? data.output
              .flatMap((o) => o.content ?? [])
              .map((c) => c.text ?? '')
              .join('')
          : data.choices?.[0]?.message?.content ?? '';

    const rawPrompt = data.usage?.input_tokens ?? data.usage?.prompt_tokens;
    const rawCompletion = data.usage?.output_tokens ?? data.usage?.completion_tokens;
    const hasExact = typeof rawPrompt === 'number' || typeof rawCompletion === 'number';
    const promptTokens = hasExact
      ? rawPrompt ?? 0
      : estimateTokenCount(request.messages.map((m) => m.content).join('\n'));
    const completionTokens = hasExact ? rawCompletion ?? 0 : estimateTokenCount(outputText);
    const totalTokens = hasExact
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
      text: outputText,
      modelId: data.model ?? modelId,
      usage: { promptTokens, completionTokens, totalTokens, estimated: !hasExact },
      latencyMs,
    };
  }
}
