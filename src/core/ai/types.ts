import type {
  AICapability,
  AIConnectionState,
  AIProviderType,
} from '../../shared/constants/domain';

export interface AIProviderConfig {
  connectionId: string;
  providerType: AIProviderType;
  name: string;
  authMethod: 'api_key' | 'none' | 'official_cli';
  apiKey: string | null;
  baseUrl: string;
  defaultModel: string | null;
  cliPath?: string | null;
  requestTimeoutMs: number;
  maxOutputTokens: number;
}

export function estimateTokenCount(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return Math.max(1, Math.ceil(cleaned.length / 4));
}

export interface DiscoveredModel {
  modelId: string;
  displayName: string;
  description?: string | null;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  capabilities: AICapability[];
  supportedReasoningEfforts?: Array<{ reasoningEffort: string; description: string }>;
  defaultReasoningEffort?: string | null;
}

export interface AIMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AIGenerateRequest {
  requestId: string;
  model?: string;
  messages: AIMessage[];
  maxOutputTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  responseFormat?: 'text' | 'json';
}

export interface AIUsageMetrics {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimated?: boolean;
}

export interface AIGenerateResponse {
  text: string;
  modelId: string;
  usage: AIUsageMetrics;
  latencyMs: number;
  finishReason?: string;
}

export interface AIStructuredResponse<T = unknown> extends AIGenerateResponse {
  data: T;
}

export interface AIStreamChunk {
  delta: string;
  done: boolean;
  usage?: AIUsageMetrics;
}

export interface AIProviderHealthSnapshot {
  status: AIConnectionState;
  latencyMs: number | null;
  lastError: string | null;
  checkedAt: string;
}

export class AIProviderError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'AUTH_ERROR'
      | 'RATE_LIMITED'
      | 'QUOTA_EXHAUSTED'
      | 'MODEL_UNSUPPORTED'
      | 'TIMEOUT'
      | 'UNREACHABLE'
      | 'UNSUPPORTED'
      | 'INVALID_RESPONSE'
      | 'CANCELLED'
      | 'PROVIDER_ERROR',
    public readonly options: {
      httpStatus?: number;
      retryAfterSeconds?: number;
      transient?: boolean;
      cause?: unknown;
    } = {}
  ) {
    super(message);
    this.name = 'AIProviderError';
  }
}

export interface AIProvider {
  readonly providerType: AIProviderType;
  readonly isCliAgentRuntime: boolean;

  initialize(): Promise<void>;
  authenticate(): Promise<{ authenticated: boolean; message: string }>;
  testConnection(): Promise<{
    ok: boolean;
    status: AIConnectionState;
    latencyMs: number;
    message: string;
    discoveredModelCount?: number;
    detectedRoutes?: string[];
    cliVersion?: string | null;
    cliPath?: string | null;
  }>;
  detectSupportedRoutes?(): Promise<string[]>;
  listModels(): Promise<DiscoveredModel[]>;
  generateText(request: AIGenerateRequest): Promise<AIGenerateResponse>;
  generateStructuredOutput<T = Record<string, unknown>>(
    request: AIGenerateRequest
  ): Promise<AIStructuredResponse<T>>;
  streamResponse(
    request: AIGenerateRequest,
    onChunk: (chunk: AIStreamChunk) => void
  ): Promise<AIGenerateResponse>;
  getCapabilities(): AICapability[];
  getUsage(): { requests: number; totalTokens: number };
  getHealth(): AIProviderHealthSnapshot;
  cancelRequest(requestId: string): boolean;
}

export function parseRetryAfterHeader(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.ceil(seconds);
  }
  const dateMs = Date.parse(headerValue);
  if (!Number.isNaN(dateMs)) {
    const diff = Math.ceil((dateMs - Date.now()) / 1000);
    return diff > 0 ? diff : undefined;
  }
  return undefined;
}

export function extractJsonFromText<T = Record<string, unknown>>(text: string): T {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) {
      return JSON.parse(fenced[1].trim()) as T;
    }
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1)) as T;
    }
    throw new AIProviderError('Model response did not contain valid JSON', 'INVALID_RESPONSE');
  }
}
