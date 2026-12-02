import crypto from 'node:crypto';
import { eq, desc } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import { aiConnections, aiModels, providerHealth } from '../database/schema';
import { maskSecretHint, type SecretStore } from '../security/secret-store';
import { validateOutboundUrl } from '../security/url-guard';
import type { AppLogger } from '../logging/logger';
import {
  PROVIDER_CATALOG,
  type AICapability,
  type AIConnectionState,
  type AIProviderType,
} from '../../shared/constants/domain';
import type { AIConnectionDTO, AIModelDTO, ProviderHealthDTO } from '../../shared/types';
import {
  createAIConnectionSchema,
  updateAIConnectionSchema,
  type CreateAIConnectionInput,
  type UpdateAIConnectionInput,
} from '../../shared/schemas';
import type { AIProvider, AIProviderConfig } from './types';
import { FreeLLMAPIProvider } from './providers/freellmapi';
import { OpenAICompatibleProvider } from './providers/openai-compatible';
import { OpenAIResponsesProvider } from './providers/openai-responses';
import { OllamaProvider } from './providers/ollama';
import { AnthropicCompatibleProvider } from './providers/anthropic-compatible';
import { GoogleGeminiProvider } from './providers/gemini';
import { NativeCliAgentProvider, discoverCliRuntime } from './providers/cli-runtime';
import { normalizePersistedAuthState } from './auth/state-machine';

export class AIProviderRegistry {
  constructor(
    private readonly db: AppDatabase,
    private readonly secrets: SecretStore,
    private readonly logger: AppLogger
  ) {}

  private secretKeyFor(connectionId: string): string {
    return `ai_connection:${connectionId}:api_key`;
  }

  discoverCli(providerType: AIProviderType, customPath?: string | null) {
    return discoverCliRuntime(providerType, customPath);
  }

  instantiateProvider(config: AIProviderConfig): AIProvider {
    if (config.authMethod === 'official_cli') {
      return new NativeCliAgentProvider(config);
    }

    switch (config.providerType) {
      case 'freellmapi':
        return new FreeLLMAPIProvider(config);
      case 'ollama':
        return new OllamaProvider(config);
      case 'chatgpt_api':
        return new OpenAIResponsesProvider(config);
      case 'custom_openai':
        return new OpenAICompatibleProvider(config);
      case 'custom_anthropic':
      case 'claude':
        return new AnthropicCompatibleProvider(config);
      case 'google_gemini':
        return new GoogleGeminiProvider(config);
      case 'openai_codex':
      case 'google_antigravity':
        return new NativeCliAgentProvider(config);
    }
  }

  async getProviderInstance(connectionId: string): Promise<{
    provider: AIProvider;
    connection: AIConnectionDTO;
  }> {
    const conn = await this.getConnection(connectionId);
    if (!conn) {
      throw new Error(`AI connection not found: ${connectionId}`);
    }
    const apiKey = conn.hasApiKey ? await this.secrets.getSecret(this.secretKeyFor(conn.id)) : null;
    const provider = this.instantiateProvider({
      connectionId: conn.id,
      providerType: conn.providerType,
      name: conn.name,
      authMethod: conn.authMethod,
      apiKey,
      baseUrl: conn.baseUrl,
      defaultModel: conn.defaultModel ?? conn.modelIdentifier,
      cliPath: conn.cliPath,
      requestTimeoutMs: conn.requestTimeoutMs,
      maxOutputTokens: conn.maxOutputTokens,
    });
    return { provider, connection: conn };
  }

  async listConnections(): Promise<AIConnectionDTO[]> {
    const [conns, models, healths] = await Promise.all([
      this.db.select().from(aiConnections).orderBy(desc(aiConnections.createdAt)),
      this.db.select().from(aiModels),
      this.db.select().from(providerHealth),
    ]);

    const modelsByConn = new Map<string, AIModelDTO[]>();
    for (const m of models) {
      if (!m.isAvailable) continue;
      const list = modelsByConn.get(m.connectionId) ?? [];
      list.push({
        id: m.id,
        connectionId: m.connectionId,
        modelId: m.modelId,
        displayName: m.displayName,
        description: m.description ?? null,
        contextWindow: m.contextWindow,
        maxOutputTokens: m.maxOutputTokens,
        capabilities: JSON.parse(m.capabilitiesJson) as AICapability[],
        supportedReasoningEfforts: JSON.parse(m.reasoningEffortsJson || '[]'),
        defaultReasoningEffort: m.defaultReasoningEffort ?? null,
        isDefault: m.isDefault,
        isAvailable: m.isAvailable,
        discoveredAt: m.discoveredAt,
      });
      modelsByConn.set(m.connectionId, list);
    }

    const healthByConn = new Map<string, ProviderHealthDTO>();
    for (const h of healths) {
      healthByConn.set(h.connectionId, {
        connectionId: h.connectionId,
        status: h.status as AIConnectionState,
        latencyMs: h.latencyMs,
        consecutiveFailures: h.consecutiveFailures,
        circuitState: h.circuitState as ProviderHealthDTO['circuitState'],
        retryAfterAt: h.retryAfterAt,
        lastCheckedAt: h.lastCheckedAt,
        lastError: h.lastError,
      });
    }

    return conns.map((c) => {
      const normalizedAuth = normalizePersistedAuthState(c.authState);
      const health = healthByConn.get(c.id) ?? null;
      const retryMs = health?.retryAfterAt ? Date.parse(health.retryAfterAt) : NaN;
      const cooldownExpired =
        c.enabled &&
        normalizedAuth === 'authenticated' &&
        (c.status === 'offline' || c.status === 'rate_limited') &&
        health?.circuitState !== 'closed' &&
        Number.isFinite(retryMs) &&
        retryMs <= Date.now();
      const effectiveStatus = (
        !c.enabled ? 'disabled' : cooldownExpired ? 'ready' : c.status
      ) as AIConnectionState;
      const usageState = (c.usageState || 'unknown') as AIConnectionDTO['usageState'];
      let usageSnapshot: AIConnectionDTO['usageSnapshot'] = null;
      if (c.usageSnapshotJson) {
        try {
          usageSnapshot = JSON.parse(c.usageSnapshotJson) as AIConnectionDTO['usageSnapshot'];
        } catch {
          usageSnapshot = null;
        }
      }
      const executionReady =
        c.enabled &&
        normalizedAuth === 'authenticated' &&
        effectiveStatus === 'ready' &&
        usageState !== 'exhausted';

      return {
        id: c.id,
        providerType: c.providerType as AIProviderType,
        name: c.name,
        authMethod: c.authMethod as AIConnectionDTO['authMethod'],
        hasApiKey: Boolean(c.secretRef),
        apiKeyHint: c.apiKeyHint,
        baseUrl: c.baseUrl,
        modelIdentifier: c.modelIdentifier,
        defaultModel: c.defaultModel,
        enabled: c.enabled,
        status: effectiveStatus,
        authState: normalizedAuth,
        usageState,
        executionReady,
        usageSnapshot,
        accountEmail: c.accountEmail ?? null,
      accountLabel: c.accountLabel ?? null,
      accountPlan: c.accountPlan ?? null,
      accountExternalId: c.accountExternalId ?? null,
      profileDir: c.profileDir ?? null,
      isActiveAccount: c.isActiveAccount ?? true,
      authVerifiedAt: c.authVerifiedAt ?? null,
      requestTimeoutMs: c.requestTimeoutMs,
      maxOutputTokens: c.maxOutputTokens,
      dailyRequestBudget: c.dailyRequestBudget,
      monthlyTokenBudget: c.monthlyTokenBudget,
      rateLimitRpm: c.rateLimitRpm,
      quotaResetHourUtc: c.quotaResetHourUtc,
      cliPath: c.cliPath,
      cliVersion: c.cliVersion,
      detectedRoutes: JSON.parse(c.detectedRoutesJson || '[]') as string[],
      allowPremiumRouting: c.allowPremiumRouting,
      lastSuccessfulRequestAt: c.lastSuccessfulRequestAt,
      lastError: c.lastError,
      capabilities: JSON.parse(c.capabilitiesJson) as AICapability[],
      availableModels: modelsByConn.get(c.id) ?? [],
      health: healthByConn.get(c.id) ?? null,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
    });
  }

  async getConnection(id: string): Promise<AIConnectionDTO | null> {
    const [conns, models, healths] = await Promise.all([
      this.db.select().from(aiConnections).where(eq(aiConnections.id, id)).limit(1),
      this.db.select().from(aiModels).where(eq(aiModels.connectionId, id)),
      this.db.select().from(providerHealth).where(eq(providerHealth.connectionId, id)).limit(1),
    ]);
    const c = conns[0];
    if (!c) return null;
    const h = healths[0];
    const normalizedAuth = normalizePersistedAuthState(c.authState);
    const effectiveStatus = (c.enabled ? c.status : 'disabled') as AIConnectionState;
    const usageState = (c.usageState || 'unknown') as AIConnectionDTO['usageState'];
    let usageSnapshot: AIConnectionDTO['usageSnapshot'] = null;
    if (c.usageSnapshotJson) {
      try {
        usageSnapshot = JSON.parse(c.usageSnapshotJson) as AIConnectionDTO['usageSnapshot'];
      } catch {
        usageSnapshot = null;
      }
    }
    const executionReady =
      c.enabled &&
      normalizedAuth === 'authenticated' &&
      effectiveStatus === 'ready' &&
      usageState !== 'exhausted';

    return {
      id: c.id,
      providerType: c.providerType as AIProviderType,
      name: c.name,
      authMethod: c.authMethod as AIConnectionDTO['authMethod'],
      hasApiKey: Boolean(c.secretRef),
      apiKeyHint: c.apiKeyHint,
      baseUrl: c.baseUrl,
      modelIdentifier: c.modelIdentifier,
      defaultModel: c.defaultModel,
      enabled: c.enabled,
      status: effectiveStatus,
      authState: normalizedAuth,
      usageState,
      executionReady,
      usageSnapshot,
      accountEmail: c.accountEmail ?? null,
      accountLabel: c.accountLabel ?? null,
      accountPlan: c.accountPlan ?? null,
      accountExternalId: c.accountExternalId ?? null,
      profileDir: c.profileDir ?? null,
      isActiveAccount: c.isActiveAccount ?? true,
      authVerifiedAt: c.authVerifiedAt ?? null,
      requestTimeoutMs: c.requestTimeoutMs,
      maxOutputTokens: c.maxOutputTokens,
      dailyRequestBudget: c.dailyRequestBudget,
      monthlyTokenBudget: c.monthlyTokenBudget,
      rateLimitRpm: c.rateLimitRpm,
      quotaResetHourUtc: c.quotaResetHourUtc,
      cliPath: c.cliPath,
      cliVersion: c.cliVersion,
      detectedRoutes: JSON.parse(c.detectedRoutesJson || '[]') as string[],
      allowPremiumRouting: c.allowPremiumRouting,
      lastSuccessfulRequestAt: c.lastSuccessfulRequestAt,
      lastError: c.lastError,
      capabilities: JSON.parse(c.capabilitiesJson) as AICapability[],
      availableModels: models
        .filter((m) => m.isAvailable)
        .map((m) => ({
          id: m.id,
        connectionId: m.connectionId,
        modelId: m.modelId,
        displayName: m.displayName,
        description: m.description ?? null,
        contextWindow: m.contextWindow,
        maxOutputTokens: m.maxOutputTokens,
        capabilities: JSON.parse(m.capabilitiesJson) as AICapability[],
        supportedReasoningEfforts: JSON.parse(m.reasoningEffortsJson || '[]'),
        defaultReasoningEffort: m.defaultReasoningEffort ?? null,
        isDefault: m.isDefault,
        isAvailable: m.isAvailable,
        discoveredAt: m.discoveredAt,
      })),
      health: h
        ? {
            connectionId: h.connectionId,
            status: h.status as AIConnectionState,
            latencyMs: h.latencyMs,
            consecutiveFailures: h.consecutiveFailures,
            circuitState: h.circuitState as ProviderHealthDTO['circuitState'],
            retryAfterAt: h.retryAfterAt,
            lastCheckedAt: h.lastCheckedAt,
            lastError: h.lastError,
          }
        : null,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  async createConnection(rawInput: CreateAIConnectionInput): Promise<AIConnectionDTO> {
    const input = createAIConnectionSchema.parse(rawInput);
    const catalog = PROVIDER_CATALOG[input.providerType];
    const baseUrl = input.baseUrl.trim() || catalog.defaultBaseUrl;

    if (baseUrl) {
      const urlCheck = validateOutboundUrl(baseUrl, { allowLocalhost: true });
      if (!urlCheck.valid) {
        throw new Error(`Invalid provider base URL: ${urlCheck.reason}`);
      }
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    let secretRef: string | null = null;
    let apiKeyHint: string | null = null;

    if (input.apiKey && input.apiKey.trim()) {
      secretRef = this.secretKeyFor(id);
      await this.secrets.setSecret(secretRef, input.apiKey.trim());
      apiKeyHint = maskSecretHint(input.apiKey.trim());
    }

    const initialStatus: AIConnectionState = !input.enabled
      ? 'disabled'
      : input.authMethod === 'official_cli'
        ? 'not_configured'
        : 'needs_attention';

    await this.db.insert(aiConnections).values({
      id,
      providerType: input.providerType,
      name: input.name,
      authMethod: input.authMethod,
      secretRef,
      apiKeyHint,
      baseUrl,
      modelIdentifier: input.modelIdentifier ?? null,
      defaultModel: input.defaultModel ?? input.modelIdentifier ?? null,
      enabled: input.enabled,
      status: initialStatus,
      requestTimeoutMs: input.requestTimeoutMs,
      maxOutputTokens: input.maxOutputTokens,
      dailyRequestBudget: input.dailyRequestBudget,
      monthlyTokenBudget: input.monthlyTokenBudget,
      rateLimitRpm: input.rateLimitRpm,
      quotaResetHourUtc: input.quotaResetHourUtc,
      cliPath: input.cliPath ?? null,
      allowPremiumRouting: input.allowPremiumRouting,
      capabilitiesJson: JSON.stringify(catalog.capabilities),
      createdAt: now,
      updatedAt: now,
    });

    await this.db.insert(providerHealth).values({
      connectionId: id,
      status: initialStatus,
      consecutiveFailures: 0,
      circuitState: 'closed',
      updatedAt: now,
    });

    // If user manually supplied a model identifier, seed it in ai_models
    const manualModel = input.defaultModel ?? input.modelIdentifier;
    if (manualModel && manualModel.trim()) {
      await this.db.insert(aiModels).values({
        id: crypto.randomUUID(),
        connectionId: id,
        modelId: manualModel.trim(),
        displayName: manualModel.trim(),
        capabilitiesJson: JSON.stringify(catalog.capabilities),
        isDefault: true,
        isAvailable: true,
        discoveredAt: now,
      });
    }

    this.logger.info('ai', `Created AI connection "${input.name}" (${input.providerType})`, {
      connectionId: id,
      providerType: input.providerType,
      baseUrl,
    });

    const created = await this.getConnection(id);
    if (!created) throw new Error('Failed to load newly created AI connection');
    return created;
  }

  async updateConnection(rawInput: UpdateAIConnectionInput): Promise<AIConnectionDTO> {
    const input = updateAIConnectionSchema.parse(rawInput);
    const existing = await this.getConnection(input.id);
    if (!existing) throw new Error(`AI connection not found: ${input.id}`);

    const now = new Date().toISOString();
    const updates: Record<string, unknown> = { updatedAt: now };

    if (input.name !== undefined) updates.name = input.name;
    if (input.authMethod !== undefined) updates.authMethod = input.authMethod;
    if (input.baseUrl !== undefined) {
      if (input.baseUrl.trim()) {
        const check = validateOutboundUrl(input.baseUrl, { allowLocalhost: true });
        if (!check.valid) throw new Error(`Invalid base URL: ${check.reason}`);
      }
      updates.baseUrl = input.baseUrl.trim();
    }
    if (input.modelIdentifier !== undefined) updates.modelIdentifier = input.modelIdentifier;
    if (input.defaultModel !== undefined) updates.defaultModel = input.defaultModel;
    if (input.enabled !== undefined) {
      updates.enabled = input.enabled;
      if (!input.enabled) {
        updates.status = 'disabled';
      } else if (existing.status === 'disabled') {
        updates.status = 'needs_attention';
      }
    }
    if (input.requestTimeoutMs !== undefined) updates.requestTimeoutMs = input.requestTimeoutMs;
    if (input.maxOutputTokens !== undefined) updates.maxOutputTokens = input.maxOutputTokens;
    if (input.dailyRequestBudget !== undefined) updates.dailyRequestBudget = input.dailyRequestBudget;
    if (input.monthlyTokenBudget !== undefined) updates.monthlyTokenBudget = input.monthlyTokenBudget;
    if (input.rateLimitRpm !== undefined) updates.rateLimitRpm = input.rateLimitRpm;
    if (input.quotaResetHourUtc !== undefined) updates.quotaResetHourUtc = input.quotaResetHourUtc;
    if (input.cliPath !== undefined) updates.cliPath = input.cliPath;
    if (input.allowPremiumRouting !== undefined) {
      updates.allowPremiumRouting = input.allowPremiumRouting;
    }

    if (input.apiKey !== undefined && input.apiKey.trim().length > 0) {
      const secretRef = this.secretKeyFor(input.id);
      await this.secrets.setSecret(secretRef, input.apiKey.trim());
      updates.secretRef = secretRef;
      updates.apiKeyHint = maskSecretHint(input.apiKey.trim());
    }

    await this.db.update(aiConnections).set(updates).where(eq(aiConnections.id, input.id));

    if (input.defaultModel && input.defaultModel.trim()) {
      await this.ensureModelRecord(input.id, input.defaultModel.trim(), true);
    }

    this.logger.info('ai', `Updated AI connection "${input.name ?? existing.name}"`, {
      connectionId: input.id,
    });

    const updated = await this.getConnection(input.id);
    if (!updated) throw new Error('Failed to reload AI connection');
    return updated;
  }

  private async ensureModelRecord(connectionId: string, modelId: string, makeDefault: boolean) {
    const now = new Date().toISOString();
    const existingModels = await this.db
      .select()
      .from(aiModels)
      .where(eq(aiModels.connectionId, connectionId));

    if (makeDefault) {
      await this.db
        .update(aiModels)
        .set({ isDefault: false })
        .where(eq(aiModels.connectionId, connectionId));
    }

    const found = existingModels.find((m) => m.modelId === modelId);
    if (found) {
      await this.db
        .update(aiModels)
        .set({ isDefault: makeDefault, isAvailable: true, discoveredAt: now })
        .where(eq(aiModels.id, found.id));
    } else {
      await this.db.insert(aiModels).values({
        id: crypto.randomUUID(),
        connectionId,
        modelId,
        displayName: modelId,
        capabilitiesJson: JSON.stringify(['text_generation']),
        isDefault: makeDefault,
        isAvailable: true,
        discoveredAt: now,
      });
    }
  }

  async deleteConnection(id: string): Promise<{ deleted: boolean }> {
    const existing = await this.getConnection(id);
    if (!existing) return { deleted: false };
    await this.secrets.deleteSecret(this.secretKeyFor(id));
    await this.db.delete(aiConnections).where(eq(aiConnections.id, id));
    this.logger.info('ai', `Deleted AI connection "${existing.name}"`, { connectionId: id });
    return { deleted: true };
  }

  async testConnection(id: string): Promise<{
    ok: boolean;
    status: AIConnectionState;
    latencyMs: number;
    message: string;
  }> {
    const { provider, connection } = await this.getProviderInstance(id);
    const now = new Date().toISOString();

    await this.db
      .update(aiConnections)
      .set({ status: 'connecting', updatedAt: now })
      .where(eq(aiConnections.id, id));

    const result = await provider.testConnection();
    const finalStatus: AIConnectionState = connection.enabled ? result.status : 'disabled';
    const checkedAt = new Date().toISOString();

    await this.db
      .update(aiConnections)
      .set({
        status: finalStatus,
        authState: result.ok
          ? 'authenticated'
          : finalStatus === 'quota_exhausted' || finalStatus === 'rate_limited'
            ? 'usage_limit_reached'
            : finalStatus === 'offline'
              ? 'not_configured'
              : /401|403|invalid|authentication/i.test(result.message)
                ? 'auth_expired'
                : 'auth_failed',
        authVerifiedAt: result.ok ? checkedAt : connection.authVerifiedAt,
        lastError: result.ok ? null : result.message,
        lastSuccessfulRequestAt: result.ok ? checkedAt : connection.lastSuccessfulRequestAt,
        cliVersion: result.cliVersion !== undefined ? result.cliVersion : connection.cliVersion,
        cliPath: result.cliPath !== undefined ? result.cliPath : connection.cliPath,
        detectedRoutesJson:
          result.detectedRoutes !== undefined
            ? JSON.stringify(result.detectedRoutes)
            : JSON.stringify(connection.detectedRoutes),
        updatedAt: checkedAt,
      })
      .where(eq(aiConnections.id, id));

    await this.db
      .update(providerHealth)
      .set({
        status: finalStatus,
        latencyMs: result.latencyMs,
        consecutiveFailures: result.ok ? 0 : (connection.health?.consecutiveFailures ?? 0) + 1,
        circuitState: result.ok ? 'closed' : connection.health?.circuitState ?? 'closed',
        circuitOpenedAt: result.ok ? null : undefined,
        retryAfterAt: result.ok ? null : connection.health?.retryAfterAt ?? null,
        lastCheckedAt: checkedAt,
        lastError: result.ok ? null : result.message,
        updatedAt: checkedAt,
      })
      .where(eq(providerHealth.connectionId, id));

    if (result.ok) {
      // Also refresh models automatically on first successful test
      try {
        await this.refreshModels(id);
      } catch {
        // non-fatal
      }
    }

    this.logger.info(
      'ai',
      `Connection test for "${connection.name}": ${result.ok ? 'READY' : finalStatus}`,
      { connectionId: id, latencyMs: result.latencyMs, ok: result.ok }
    );

    return {
      ok: result.ok,
      status: finalStatus,
      latencyMs: result.latencyMs,
      message: result.message,
    };
  }

  async refreshModels(id: string): Promise<{ models: AIModelDTO[]; message: string }> {
    const { provider, connection } = await this.getProviderInstance(id);
    const discovered = await provider.listModels();
    const now = new Date().toISOString();

    // Mark previously discovered models unavailable unless manual default
    await this.db
      .update(aiModels)
      .set({ isAvailable: false })
      .where(eq(aiModels.connectionId, id));

    const currentDefault = connection.defaultModel ?? discovered[0]?.modelId ?? null;

    // Fetch existing models once before the loop (eliminating N+1 queries)
    const existingRows = await this.db
      .select()
      .from(aiModels)
      .where(eq(aiModels.connectionId, id));
    const existingByModelId = new Map(existingRows.map((m) => [m.modelId, m]));

    for (const model of discovered) {
      const match = existingByModelId.get(model.modelId);
      const isDefault = currentDefault === model.modelId;

      if (match) {
        await this.db
          .update(aiModels)
          .set({
            displayName: model.displayName,
            contextWindow: model.contextWindow ?? null,
            maxOutputTokens: model.maxOutputTokens ?? null,
            capabilitiesJson: JSON.stringify(model.capabilities),
            isDefault,
            isAvailable: true,
            discoveredAt: now,
          })
          .where(eq(aiModels.id, match.id));
      } else {
        const newId = crypto.randomUUID();
        await this.db.insert(aiModels).values({
          id: newId,
          connectionId: id,
          modelId: model.modelId,
          displayName: model.displayName,
          contextWindow: model.contextWindow ?? null,
          maxOutputTokens: model.maxOutputTokens ?? null,
          capabilitiesJson: JSON.stringify(model.capabilities),
          isDefault,
          isAvailable: true,
          discoveredAt: now,
        });
        existingByModelId.set(model.modelId, {
          id: newId,
          connectionId: id,
          modelId: model.modelId,
          displayName: model.displayName,
          description: model.description ?? null,
          contextWindow: model.contextWindow ?? null,
          maxOutputTokens: model.maxOutputTokens ?? null,
          capabilitiesJson: JSON.stringify(model.capabilities),
          reasoningEffortsJson: JSON.stringify(model.supportedReasoningEfforts ?? []),
          defaultReasoningEffort: model.defaultReasoningEffort ?? null,
          isDefault,
          isAvailable: true,
          discoveredAt: now,
        });
      }
    }

    if (!connection.defaultModel && currentDefault) {
      await this.db
        .update(aiConnections)
        .set({ defaultModel: currentDefault, updatedAt: now })
        .where(eq(aiConnections.id, id));
    }

    const updated = await this.getConnection(id);
    const models = updated?.availableModels ?? [];
    this.logger.info('ai', `Refreshed ${discovered.length} model(s) for "${connection.name}"`, {
      connectionId: id,
      count: discovered.length,
    });
    return {
      models,
      message: `Discovered ${discovered.length} available model(s).`,
    };
  }

  async recordHealthFailure(
    connectionId: string,
    status: AIConnectionState,
    errorMessage: string,
    retryAfterSeconds?: number,
    options?: { transient?: boolean }
  ): Promise<void> {
    const now = new Date();
    const nowIso = now.toISOString();
    const existing = await this.db
      .select()
      .from(providerHealth)
      .where(eq(providerHealth.connectionId, connectionId))
      .limit(1);

    const consecutiveFailures = (existing[0]?.consecutiveFailures ?? 0) + 1;
    const isTransient = Boolean(options?.transient);
    const shouldOpenCircuit = consecutiveFailures >= 3;
    // For single transient timeouts or rate-limit hiccups (< 3 consecutive failures),
    // keep the connection eligible after a brief cooldown instead of flapping the entire app to "AI unavailable".
    const persistedConnectionStatus: AIConnectionState =
      isTransient && !shouldOpenCircuit ? 'ready' : status;
    const retryAfterAt = retryAfterSeconds
      ? new Date(now.getTime() + retryAfterSeconds * 1000).toISOString()
      : shouldOpenCircuit
        ? new Date(now.getTime() + Math.min(180, 20 * 2 ** (consecutiveFailures - 3)) * 1000).toISOString()
        : isTransient
          ? new Date(now.getTime() + 10 * 1000).toISOString()
          : null;

    await this.db
      .update(providerHealth)
      .set({
        status: persistedConnectionStatus,
        consecutiveFailures,
        circuitState: shouldOpenCircuit ? 'open' : isTransient ? 'half_open' : 'closed',
        circuitOpenedAt: shouldOpenCircuit ? nowIso : existing[0]?.circuitOpenedAt ?? null,
        retryAfterAt,
        lastCheckedAt: nowIso,
        lastError: errorMessage,
        updatedAt: nowIso,
      })
      .where(eq(providerHealth.connectionId, connectionId));

    await this.db
      .update(aiConnections)
      .set({ status: persistedConnectionStatus, lastError: errorMessage, updatedAt: nowIso })
      .where(eq(aiConnections.id, connectionId));
  }

  async recordHealthSuccess(connectionId: string, latencyMs: number): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db
      .update(providerHealth)
      .set({
        status: 'ready',
        latencyMs,
        consecutiveFailures: 0,
        circuitState: 'closed',
        circuitOpenedAt: null,
        retryAfterAt: null,
        lastCheckedAt: nowIso,
        lastError: null,
        updatedAt: nowIso,
      })
      .where(eq(providerHealth.connectionId, connectionId));

    await this.db
      .update(aiConnections)
      .set({
        status: 'ready',
        lastSuccessfulRequestAt: nowIso,
        lastError: null,
        updatedAt: nowIso,
      })
      .where(eq(aiConnections.id, connectionId));
  }
}
