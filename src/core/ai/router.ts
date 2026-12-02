import crypto from 'node:crypto';
import {
  PROVIDER_CATALOG,
  type AICapability,
  type AIIntelligenceMode,
  type AITaskCategory,
} from '../../shared/constants/domain';
import type { AIConnectionDTO, RouterTestResultDTO } from '../../shared/types';
import type { AppLogger } from '../logging/logger';
import type { SettingsService } from '../settings/settings-service';
import type { AIProviderRegistry } from './registry';
import { AIRequestCache, compressPromptText } from './cache';
import type { AIUsageTracker } from './usage';
import { AIProviderError, type AIProvider } from './types';
import { isPendingAuthState } from './auth/state-machine';

export interface RoutedAIRequest {
  requestId?: string;
  category: AITaskCategory;
  prompt: string;
  systemPrompt?: string;
  taskId?: string;
  priority?: number;
  intelligenceMode?: AIIntelligenceMode;
  requiredCapabilities?: AICapability[];
  requireStructuredJson?: boolean;
  maxOutputTokens?: number;
  maxInputChars?: number;
  preferredConnectionId?: string;
  preferredModelId?: string;
  allowPremium?: boolean;
  bypassCache?: boolean;
  deterministicHandler?: () => string | null;
}

export interface RoutedAIResult extends RouterTestResultDTO {
  requestId?: string;
  intelligenceMode?: AIIntelligenceMode;
  structuredData?: unknown;
  postponeUntilIso?: string;
  usageEstimated?: boolean;
}

const MAX_CONCURRENT_PER_CONNECTION = 2;

const COMPLEX_TASK_CATEGORIES = new Set<AITaskCategory>([
  'advanced_reasoning',
  'website_analysis',
  'content_writing',
  'lead_qualification',
]);

export function computeNextQuotaResetIso(resetHourUtc: number, now = new Date()): string {
  const next = new Date(now);
  next.setUTCMinutes(0, 0, 0);
  next.setUTCHours(resetHourUtc);
  if (next.getTime() <= now.getTime()) {
    next.setUTCDate(next.getUTCDate() + 1);
  }
  return next.toISOString();
}

export class IntelligenceRouter {
  private readonly activeRequestsByConnection = new Map<string, number>();
  private readonly activeProviderRequests = new Map<string, AIProvider>();
  private readonly rpmTimestamps = new Map<string, number[]>();

  constructor(
    private readonly registry: AIProviderRegistry,
    private readonly cache: AIRequestCache,
    private readonly usage: AIUsageTracker,
    private readonly logger: AppLogger,
    private readonly settings?: SettingsService
  ) {}

  cancelActiveRequest(requestId: string): boolean {
    const provider = this.activeProviderRequests.get(requestId);
    if (!provider) return false;
    const cancelled = provider.cancelRequest(requestId);
    this.activeProviderRequests.delete(requestId);
    if (cancelled) {
      this.logger.info('ai-router', `Cancelled active AI request ${requestId}`);
    }
    return cancelled;
  }

  private checkAndRecordRpm(connectionId: string, limitRpm: number, nowMs: number): boolean {
    const windowStart = nowMs - 60_000;
    // Periodically prune stale connection keys so long-running maps never leak memory
    if (this.rpmTimestamps.size > 32) {
      for (const [key, stamps] of this.rpmTimestamps) {
        const fresh = stamps.filter((ts) => ts > windowStart);
        if (fresh.length === 0) this.rpmTimestamps.delete(key);
        else this.rpmTimestamps.set(key, fresh);
      }
    }
    const history = (this.rpmTimestamps.get(connectionId) ?? []).filter((ts) => ts > windowStart);
    if (history.length >= Math.max(1, limitRpm)) {
      this.rpmTimestamps.set(connectionId, history);
      return false;
    }
    history.push(nowMs);
    this.rpmTimestamps.set(connectionId, history);
    return true;
  }

  private tierRank(
    conn: AIConnectionDTO,
    mode: AIIntelligenceMode,
    category: AITaskCategory
  ): number {
    const tier = PROVIDER_CATALOG[conn.providerType].tier;
    if (mode === 'free_only') {
      // FreeLLMAPI is the primary intelligence engine; Ollama (local) optional secondary; never premium
      if (conn.providerType === 'freellmapi') return 1;
      if (tier === 'local') return 2;
      if (tier === 'budget') return 3;
      return 99;
    }
    if (mode === 'performance') {
      // Strongest permitted model first: premium -> budget -> local
      if (tier === 'premium') return 1;
      if (tier === 'budget') return 2;
      return 3;
    }
    if (mode === 'balanced') {
      // FreeLLMAPI & budget gateways are primary for AI tasks; local Ollama also 1 for simple tasks; premium only when permitted
      if (conn.providerType === 'freellmapi') return 1;
      if (COMPLEX_TASK_CATEGORIES.has(category)) {
        if (tier === 'budget') return 1;
        if (tier === 'premium') return 2;
        return 3;
      }
      if (tier === 'local' || tier === 'budget') return 1;
      return 3;
    }
    // Economy: local -> FreeLLMAPI/budget -> premium (only if explicitly permitted)
    if (tier === 'local') return 1;
    if (conn.providerType === 'freellmapi' || tier === 'budget') return 2;
    return 3;
  }

  private tierLabel(conn: AIConnectionDTO): 'local' | 'budget_api' | 'premium_api' {
    const tier = PROVIDER_CATALOG[conn.providerType].tier;
    if (tier === 'local') return 'local';
    if (tier === 'budget') return 'budget_api';
    return 'premium_api';
  }

  private isEligible(
    conn: AIConnectionDTO,
    req: RoutedAIRequest,
    mode: AIIntelligenceMode,
    preferredConnectionId: string | undefined,
    nowMs: number
  ): { eligible: boolean; reason?: string; resetAtIso?: string } {
    if (!conn.enabled || conn.status === 'disabled') {
      return { eligible: false, reason: 'disabled' };
    }
    if (
      isPendingAuthState(conn.authState) ||
      conn.authState === 'auth_expired' ||
      conn.authState === 'auth_failed' ||
      conn.authState === 'cancelled' ||
      conn.authState === 'disconnected' ||
      conn.authState === 'not_configured'
    ) {
      return { eligible: false, reason: `not_authenticated:${conn.authState}` };
    }
    if (
      conn.authMethod === 'official_cli' ||
      (PROVIDER_CATALOG[conn.providerType].category === 'cli_agent_runtime' &&
        conn.authMethod !== 'api_key')
    ) {
      return { eligible: false, reason: 'cli_runtime_not_raw_inference' };
    }
    if (!conn.defaultModel && conn.availableModels.length === 0 && !req.preferredModelId) {
      return { eligible: false, reason: 'no_model_configured' };
    }

    // Premium tier gating:
    // - FREE_ONLY mode UNCONDITIONALLY blocks all premium/paid providers (never silently switches to paid).
    // - ECONOMY mode avoids premium unless explicitly overridden on the request.
    const isPremium = PROVIDER_CATALOG[conn.providerType].tier === 'premium';
    if (isPremium) {
      if (mode === 'free_only') {
        return { eligible: false, reason: 'blocked_by_free_only_mode' };
      }
      if (mode === 'economy' && !req.allowPremium) {
        return { eligible: false, reason: 'blocked_by_economy_mode' };
      }
      const permitted =
        Boolean(req.allowPremium) ||
        conn.allowPremiumRouting ||
        mode === 'performance' ||
        preferredConnectionId === conn.id;
      if (!permitted) {
        return { eligible: false, reason: 'premium_not_permitted' };
      }
    }

    // Required capabilities check
    const requiredCaps: AICapability[] = [
      'text_generation',
      ...(req.requiredCapabilities ?? []),
      ...(req.requireStructuredJson ? (['structured_json'] as const) : []),
    ];
    for (const cap of requiredCaps) {
      if (!conn.capabilities.includes(cap)) {
        return { eligible: false, reason: `missing_capability:${cap}` };
      }
    }

    // Circuit breaker & Retry-After cooldown check
    if (conn.health?.retryAfterAt) {
      const retryMs = Date.parse(conn.health.retryAfterAt);
      if (!Number.isNaN(retryMs) && retryMs > nowMs) {
        return {
          eligible: false,
          reason: `cooldown_until:${conn.health.retryAfterAt}`,
          resetAtIso: conn.health.retryAfterAt,
        };
      }
    }

    if (conn.status === 'quota_exhausted' || conn.usageState === 'exhausted') {
      return {
        eligible: false,
        reason: 'quota_exhausted',
        resetAtIso:
          conn.usageSnapshot?.nextResetAt ??
          conn.health?.retryAfterAt ??
          computeNextQuotaResetIso(conn.quotaResetHourUtc),
      };
    }

    if (
      conn.status === 'needs_attention' &&
      conn.lastError &&
      /Authentication failed|401|403|Invalid API key|rejected/i.test(conn.lastError)
    ) {
      return { eligible: false, reason: 'auth_expired_or_invalid' };
    }

    // Concurrency cap
    const active = this.activeRequestsByConnection.get(conn.id) ?? 0;
    if (active >= MAX_CONCURRENT_PER_CONNECTION) {
      return { eligible: false, reason: 'concurrency_limit' };
    }

    // Per-provider sliding-window RPM rate limit
    const windowStart = nowMs - 60_000;
    const recent = (this.rpmTimestamps.get(conn.id) ?? []).filter((ts) => ts > windowStart);
    if (recent.length >= Math.max(1, conn.rateLimitRpm)) {
      const earliestExpiry = new Date(recent[0] + 60_000).toISOString();
      return {
        eligible: false,
        reason: `rpm_limit_reached (${conn.rateLimitRpm}/min)`,
        resetAtIso: earliestExpiry,
      };
    }

    return { eligible: true };
  }

  async route(req: RoutedAIRequest): Promise<RoutedAIResult> {
    const start = Date.now();
    const requestId = req.requestId ?? crypto.randomUUID();
    const appSettings = this.settings ? await this.settings.getAll() : null;
    const mode: AIIntelligenceMode =
      req.intelligenceMode ?? appSettings?.intelligenceMode ?? 'free_only';

    // Per-task preference lookup
    const taskPref = appSettings?.taskModelPreferences?.[req.category];
    const preferredConnectionId = req.preferredConnectionId ?? taskPref?.connectionId;
    const preferredModelId = req.preferredModelId ?? taskPref?.modelId;

    // Context compression tuned by Intelligence Mode (strict compact payloads in free_only / economy)
    const maxInputChars =
      req.maxInputChars ??
      (mode === 'free_only'
        ? 2200
        : mode === 'economy'
          ? 1600
          : mode === 'balanced'
            ? 3500
            : 6000);
    const modeOutputCap =
      mode === 'free_only'
        ? 1024
        : mode === 'economy'
          ? 512
          : mode === 'balanced'
            ? 1024
            : 2048;
    const compressedPrompt = compressPromptText(req.prompt, maxInputChars);
    const compressedSystem = req.systemPrompt
      ? compressPromptText(
          req.systemPrompt,
          mode === 'free_only' || mode === 'economy' ? 900 : 1400
        )
      : undefined;

    // Tier 1: Deterministic code when AI is unnecessary
    if (req.deterministicHandler) {
      const deterministic = req.deterministicHandler();
      if (deterministic !== null) {
        await this.usage.recordUsage({
          connectionId: null,
          providerType: 'deterministic',
          modelId: 'deterministic-rules',
          taskCategory: req.category,
          taskId: req.taskId,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          latencyMs: Date.now() - start,
          cached: false,
          success: true,
        });
        return {
          success: true,
          requestId,
          intelligenceMode: mode,
          resolvedVia: 'deterministic',
          modelId: 'deterministic-rules',
          outputText: deterministic,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          latencyMs: Date.now() - start,
          reason: 'Handled deterministically without spending AI tokens.',
        };
      }
    }

    // Tier 2: Cached results
    const { cacheKey, promptHash } = this.cache.computeCacheKey({
      category: req.category,
      systemPrompt: compressedSystem,
      prompt: compressedPrompt,
      requireJson: Boolean(req.requireStructuredJson),
    });

    if (!req.bypassCache) {
      const cached = await this.cache.get(cacheKey);
      if (cached) {
        await this.usage.recordUsage({
          connectionId: null,
          providerType: 'cache',
          modelId: cached.modelId,
          taskCategory: req.category,
          taskId: req.taskId,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          latencyMs: Date.now() - start,
          cached: true,
          success: true,
        });
        return {
          success: true,
          requestId,
          intelligenceMode: mode,
          resolvedVia: 'cache',
          modelId: cached.modelId,
          outputText: cached.responseText,
          structuredData: cached.responseJson ?? undefined,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          latencyMs: Date.now() - start,
          reason: 'Returned cached result (0 tokens spent).',
        };
      }
    }

    // Tiers 3-5: Select eligible candidates according to Intelligence Mode & budgets
    const connections = await this.registry.listConnections();
    const nowMs = Date.now();
    const requestedMaxOut = Math.min(req.maxOutputTokens ?? modeOutputCap, modeOutputCap);
    const estimatedTokens =
      Math.ceil((compressedPrompt.length + (compressedSystem?.length ?? 0)) / 4) + requestedMaxOut;

    const candidates: AIConnectionDTO[] = [];
    const skipReasons: string[] = [];
    const earliestResets: number[] = [];

    for (const conn of connections) {
      const elig = this.isEligible(conn, req, mode, preferredConnectionId, nowMs);
      if (!elig.eligible) {
        skipReasons.push(`${conn.name}: ${elig.reason}`);
        if (elig.resetAtIso) {
          const ms = Date.parse(elig.resetAtIso);
          if (!Number.isNaN(ms)) earliestResets.push(ms);
        }
        continue;
      }
      const budget = await this.usage.checkConnectionBudget(
        conn.id,
        conn.dailyRequestBudget,
        conn.monthlyTokenBudget,
        estimatedTokens
      );
      if (!budget.allowed) {
        skipReasons.push(`${conn.name}: ${budget.reason}`);
        earliestResets.push(Date.parse(computeNextQuotaResetIso(conn.quotaResetHourUtc)));
        continue;
      }
      candidates.push(conn);
    }

    // Sort candidates: preferred connection -> intelligence mode tier -> ready status -> fewer failures -> latency
    candidates.sort((a, b) => {
      if (preferredConnectionId) {
        if (a.id === preferredConnectionId) return -1;
        if (b.id === preferredConnectionId) return 1;
      }
      const tierDiff = this.tierRank(a, mode, req.category) - this.tierRank(b, mode, req.category);
      if (tierDiff !== 0) return tierDiff;
      const aReady = a.status === 'ready' ? 0 : 1;
      const bReady = b.status === 'ready' ? 0 : 1;
      if (aReady !== bReady) return aReady - bReady;
      const failDiff = (a.health?.consecutiveFailures ?? 0) - (b.health?.consecutiveFailures ?? 0);
      if (failDiff !== 0) return failDiff;
      return (a.health?.latencyMs ?? 5000) - (b.health?.latencyMs ?? 5000);
    });

    if (candidates.length === 0) {
      const nextResetMs =
        earliestResets.length > 0 ? Math.min(...earliestResets) : Date.now() + 5 * 60 * 1000;
      const postponeUntilIso = new Date(nextResetMs).toISOString();
      const summary =
        connections.length === 0
          ? 'No AI connections configured. Set up FreeLLMAPI, Ollama, or an API key in AI Connections.'
          : `All permitted AI providers are currently unavailable or at their configured limit (${skipReasons.slice(0, 4).join('; ')}). Task postponed until ${postponeUntilIso}.`;
      this.logger.warn('ai-router', summary, { category: req.category, mode });
      return {
        success: false,
        requestId,
        intelligenceMode: mode,
        resolvedVia: 'postponed',
        latencyMs: Date.now() - start,
        reason: summary,
        error: summary,
        postponeUntilIso,
      };
    }

    const errors: string[] = [];
    let hadAvailabilityFailure = false;

    for (const candidate of candidates) {
      if (!this.checkAndRecordRpm(candidate.id, candidate.rateLimitRpm, Date.now())) {
        errors.push(`${candidate.name}: RPM limit reached`);
        hadAvailabilityFailure = true;
        continue;
      }

      const activeCount = this.activeRequestsByConnection.get(candidate.id) ?? 0;
      this.activeRequestsByConnection.set(candidate.id, activeCount + 1);

      try {
        const { provider } = await this.registry.getProviderInstance(candidate.id);
        this.activeProviderRequests.set(requestId, provider);

        const selectedModel =
          (preferredConnectionId === candidate.id ? preferredModelId : undefined) ??
          (req.preferredModelId && !preferredConnectionId ? req.preferredModelId : undefined) ??
          candidate.defaultModel ??
          candidate.availableModels[0]?.modelId ??
          undefined;

        const messages = [
          ...(compressedSystem ? [{ role: 'system' as const, content: compressedSystem }] : []),
          { role: 'user' as const, content: compressedPrompt },
        ];

        const effectiveMaxOut = Math.min(requestedMaxOut, candidate.maxOutputTokens);

        const response = await this.cache.deduplicateInFlight(cacheKey, async () => {
          if (req.requireStructuredJson) {
            const structured = await provider.generateStructuredOutput({
              requestId,
              model: selectedModel,
              messages,
              maxOutputTokens: effectiveMaxOut,
              responseFormat: 'json',
            });
            await this.cache.set({
              cacheKey,
              taskCategory: req.category,
              modelId: structured.modelId,
              promptHash,
              responseText: structured.text,
              responseJson: structured.data,
            });
            return {
              responseText: structured.text,
              responseJson: structured.data,
              modelId: structured.modelId,
              usage: structured.usage,
              latencyMs: structured.latencyMs,
            };
          } else {
            const textRes = await provider.generateText({
              requestId,
              model: selectedModel,
              messages,
              maxOutputTokens: effectiveMaxOut,
            });
            await this.cache.set({
              cacheKey,
              taskCategory: req.category,
              modelId: textRes.modelId,
              promptHash,
              responseText: textRes.text,
            });
            return {
              responseText: textRes.text,
              responseJson: null,
              modelId: textRes.modelId,
              usage: textRes.usage,
              latencyMs: textRes.latencyMs,
            };
          }
        });

        const usageMetrics = (
          response as {
            usage?: {
              promptTokens: number;
              completionTokens: number;
              totalTokens: number;
              estimated?: boolean;
            };
          }
        ).usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: true };
        const latencyMs = (response as { latencyMs?: number }).latencyMs ?? Date.now() - start;

        await this.registry.recordHealthSuccess(candidate.id, latencyMs);
        await this.usage.recordUsage({
          connectionId: candidate.id,
          providerType: candidate.providerType,
          modelId: response.modelId,
          taskCategory: req.category,
          taskId: req.taskId,
          promptTokens: usageMetrics.promptTokens,
          completionTokens: usageMetrics.completionTokens,
          totalTokens: usageMetrics.totalTokens,
          latencyMs,
          cached: false,
          success: true,
        });

        this.logger.info(
          'ai-router',
          `Routed ${req.category} [${mode}] via ${candidate.name} (${response.modelId})`,
          {
            connectionId: candidate.id,
            tokens: usageMetrics.totalTokens,
            estimated: Boolean(usageMetrics.estimated),
            latencyMs,
          }
        );

        return {
          success: true,
          requestId,
          intelligenceMode: mode,
          resolvedVia: this.tierLabel(candidate),
          connectionId: candidate.id,
          connectionName: candidate.name,
          modelId: response.modelId,
          outputText: response.responseText,
          structuredData: response.responseJson ?? undefined,
          promptTokens: usageMetrics.promptTokens,
          completionTokens: usageMetrics.completionTokens,
          totalTokens: usageMetrics.totalTokens,
          usageEstimated: Boolean(usageMetrics.estimated),
          latencyMs,
          reason: `Selected ${candidate.name} (${mode} mode · ${this.tierLabel(candidate)}) using ${response.modelId}.`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);

        // If user explicitly cancelled the request, abort immediately without falling back
        if (err instanceof AIProviderError && err.code === 'CANCELLED') {
          return {
            success: false,
            requestId,
            intelligenceMode: mode,
            resolvedVia: 'error',
            latencyMs: Date.now() - start,
            reason: 'Request cancelled by user.',
            error: msg,
          };
        }

        errors.push(`${candidate.name}: ${msg}`);

        const mappedStatus =
          err instanceof AIProviderError
            ? err.code === 'RATE_LIMITED'
              ? 'rate_limited'
              : err.code === 'QUOTA_EXHAUSTED'
                ? 'quota_exhausted'
                : err.code === 'UNREACHABLE' || err.code === 'TIMEOUT'
                  ? 'offline'
                  : 'needs_attention'
            : 'needs_attention';

        const retryAfterSeconds =
          err instanceof AIProviderError ? err.options.retryAfterSeconds : undefined;

        const isInvalidResponse = err instanceof AIProviderError && err.code === 'INVALID_RESPONSE';
        const isTransient =
          err instanceof AIProviderError &&
          (err.code === 'TIMEOUT' || err.code === 'RATE_LIMITED' || err.code === 'UNREACHABLE');
        if (!isInvalidResponse) {
          hadAvailabilityFailure = true;
          await this.registry.recordHealthFailure(
            candidate.id,
            mappedStatus,
            msg,
            retryAfterSeconds,
            { transient: isTransient }
          );
        }
        await this.usage.recordUsage({
          connectionId: candidate.id,
          providerType: candidate.providerType,
          modelId: candidate.defaultModel ?? 'unknown',
          taskCategory: req.category,
          taskId: req.taskId,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          latencyMs: Date.now() - start,
          cached: false,
          success: false,
          errorCode: err instanceof AIProviderError ? err.code : 'UNKNOWN',
        });

        this.logger.warn(
          'ai-router',
          `Provider ${candidate.name} failed (${isInvalidResponse ? 'invalid_response' : mappedStatus}), attempting fallback if available`,
          { connectionId: candidate.id, error: msg }
        );
      } finally {
        this.activeProviderRequests.delete(requestId);
        const cur = this.activeRequestsByConnection.get(candidate.id) ?? 1;
        this.activeRequestsByConnection.set(candidate.id, Math.max(0, cur - 1));
      }
    }

    const combinedError = `All candidate providers failed: ${errors.join(' | ')}`;
    if (!hadAvailabilityFailure && errors.length > 0) {
      return {
        success: false,
        requestId,
        intelligenceMode: mode,
        resolvedVia: 'error',
        latencyMs: Date.now() - start,
        reason: combinedError,
        error: combinedError,
      };
    }
    return {
      success: false,
      requestId,
      intelligenceMode: mode,
      resolvedVia: 'postponed',
      latencyMs: Date.now() - start,
      reason: combinedError,
      error: combinedError,
      postponeUntilIso: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
    };
  }
}
