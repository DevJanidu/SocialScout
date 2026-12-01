import crypto from 'node:crypto';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import {
  PROVIDER_CATALOG,
  type AIAuthState,
  type AIConnectionState,
  type AIProviderType,
} from '../../../shared/constants/domain';
import type {
  AccountIdentityDTO,
  AIConnectionDTO,
  AuthFlowStatusDTO,
  AuthVerificationChecksDTO,
  ProviderAuthCheckDTO,
  ProviderUsageSnapshotDTO,
  RuntimeDetectionDTO,
  UsageStatusState,
} from '../../../shared/types';
import {
  completeAuthSchema,
  startAuthSchema,
  type CompleteAuthInput,
  type StartAuthInput,
} from '../../../shared/schemas';
import type { AppDatabase } from '../../database/client';
import { aiConnections, aiModels, aiUsage, providerHealth } from '../../database/schema';
import { getProviderUsageDashboardUrl } from './usage-helpers';
import type { AppLogger } from '../../logging/logger';
import type { SecretStore } from '../../security/secret-store';
import type { AIProviderRegistry } from '../registry';
import type { DiscoveredModel } from '../types';
import {
  canTransitionAuthState,
  isPendingAuthState,
  normalizePersistedAuthState,
} from './state-machine';
import type {
  AuthAdapterContext,
  AuthVerificationResult,
  NativeTaskResult,
  ProviderAuthAdapter,
} from './types';
import { CodexAuthAdapter } from './adapters/codex-auth-adapter';
import { AntigravityAuthAdapter } from './adapters/antigravity-auth-adapter';
import { ClaudeAuthAdapter } from './adapters/claude-auth-adapter';
import { FreeLLMAPIAuthAdapter } from './adapters/freellmapi-auth-adapter';
import { OllamaAuthAdapter } from './adapters/ollama-auth-adapter';
import { ApiKeyAuthAdapter } from './adapters/api-key-auth-adapter';

function mapAuthStateToConnectionStatus(
  authState: AIAuthState,
  enabled: boolean,
  usageState?: UsageStatusState
): AIConnectionState {
  if (!enabled) return 'disabled';
  if (authState === 'authenticated' && usageState === 'exhausted') {
    return 'quota_exhausted';
  }
  switch (authState) {
    case 'authenticated':
      return 'ready';
    case 'checking_runtime':
    case 'auth_initiated':
    case 'waiting_for_browser_auth':
    case 'waiting_for_auth_code':
    case 'verifying_auth':
      return 'connecting';
    case 'usage_limit_reached':
      return 'quota_exhausted';
    case 'not_configured':
    case 'runtime_available':
    case 'not_signed_in':
    case 'cancelled':
    case 'disconnected':
      return 'not_configured';
    case 'auth_expired':
    case 'auth_failed':
    default:
      return 'needs_attention';
  }
}

export interface AIAuthManagerOptions {
  dataDir: string;
  openExternalUrl?: (url: string) => Promise<void>;
  adapters?: Partial<Record<AIProviderType, ProviderAuthAdapter>>;
}

interface ActiveFlowRecord {
  flowId: string;
  attemptId: number;
  adapter: ProviderAuthAdapter;
  connectionId: string;
  providerType: AIProviderType;
}

/**
 * Centralized Native AI Account Authentication Manager.
 * - Enforces an explicit 14-state authentication state machine.
 * - Keeps active authentication flows in the privileged backend (never lost when Settings unmounts).
 * - Guards against stale background probes overwriting active or newer auth attempts via monotonic attemptId.
 * - Reconciles interrupted in-flight attempts safely on startup without ever falsely marking Connected.
 * - Blocks unauthorized execution & model selection until authentication is verified.
 */
export class AIAuthManager {
  private readonly adapters = new Map<AIProviderType, ProviderAuthAdapter>();
  private readonly activeFlowsById = new Map<string, ActiveFlowRecord>();
  private readonly activeFlowByConnection = new Map<string, ActiveFlowRecord>();
  private readonly connectionAttemptSeq = new Map<string, number>();
  private readonly resetTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private usageMonitorTimer: ReturnType<typeof setInterval> | null = null;
  private openExternalUrl?: (url: string) => Promise<void>;

  constructor(
    private readonly db: AppDatabase,
    private readonly registry: AIProviderRegistry,
    private readonly secrets: SecretStore,
    private readonly logger: AppLogger,
    private readonly options: AIAuthManagerOptions
  ) {
    this.openExternalUrl = options.openExternalUrl;

    const defaults: Record<AIProviderType, ProviderAuthAdapter> = {
      openai_codex: new CodexAuthAdapter(),
      google_antigravity: new AntigravityAuthAdapter(),
      claude: new ClaudeAuthAdapter(),
      freellmapi: new FreeLLMAPIAuthAdapter(),
      ollama: new OllamaAuthAdapter(),
      chatgpt_api: new ApiKeyAuthAdapter('chatgpt_api'),
      google_gemini: new ApiKeyAuthAdapter('google_gemini'),
      custom_openai: new ApiKeyAuthAdapter('custom_openai'),
      custom_anthropic: new ApiKeyAuthAdapter('custom_anthropic'),
    };

    for (const [providerType, adapter] of Object.entries(defaults)) {
      const override = options.adapters?.[providerType as AIProviderType];
      this.adapters.set(providerType as AIProviderType, override ?? adapter);
    }
  }

  /**
   * Startup reconciliation: any connection left in a transient pending auth state
   * (`auth_initiated`, `waiting_for_browser_auth`, `waiting_for_auth_code`, `verifying_auth`)
   * after an app crash or restart cannot be resumed mid-process and is safely reset to
   * `not_signed_in` — NEVER promoted to `authenticated`.
   */
  async reconcileOnStartup(): Promise<number> {
    const rows = await this.db.select().from(aiConnections);
    let reconciled = 0;
    const nowIso = new Date().toISOString();

    for (const row of rows) {
      const normalized = normalizePersistedAuthState(row.authState);
      if (row.providerType === 'freellmapi' && row.dailyRequestBudget === 250) {
        await this.db
          .update(aiConnections)
          .set({ dailyRequestBudget: 35_000, updatedAt: nowIso })
          .where(eq(aiConnections.id, row.id));
      }

      if (isPendingAuthState(normalized)) {
        await this.db
          .update(aiConnections)
          .set({
            authState: 'not_signed_in',
            status: 'not_configured',
            lastError: 'Previous sign-in was interrupted before completion. Start sign-in again.',
            updatedAt: nowIso,
          })
          .where(eq(aiConnections.id, row.id));
        reconciled += 1;
      } else if (normalized !== row.authState) {
        await this.db
          .update(aiConnections)
          .set({ authState: normalized, updatedAt: nowIso })
          .where(eq(aiConnections.id, row.id));
      }
    }

    if (reconciled > 0) {
      this.logger.info(
        'ai-auth',
        `Safely invalidated ${reconciled} interrupted authentication attempt(s) from previous run`
      );
    }
    return reconciled;
  }

  setExternalUrlOpener(opener: (url: string) => Promise<void>): void {
    this.openExternalUrl = opener;
  }

  registerAdapter(adapter: ProviderAuthAdapter): void {
    this.adapters.set(adapter.providerType, adapter);
  }

  getAdapter(providerType: AIProviderType): ProviderAuthAdapter {
    const adapter = this.adapters.get(providerType);
    if (!adapter) {
      throw new Error(`No authentication adapter registered for provider "${providerType}"`);
    }
    return adapter;
  }

  private nextAttemptId(connectionId: string): number {
    const next = (this.connectionAttemptSeq.get(connectionId) ?? 0) + 1;
    this.connectionAttemptSeq.set(connectionId, next);
    return next;
  }

  private isLatestAttempt(connectionId: string, attemptId: number): boolean {
    return (this.connectionAttemptSeq.get(connectionId) ?? 0) === attemptId;
  }

  private async buildContext(
    connection: AIConnectionDTO | null,
    overrides: { profileDir?: string | null; cliPathOverride?: string | null } = {}
  ): Promise<AuthAdapterContext> {
    let apiKey: string | null = null;
    if (connection?.hasApiKey) {
      apiKey = await this.secrets.getSecret(`ai_connection:${connection.id}:api_key`);
    }
    return {
      connection,
      apiKey,
      profileDir: overrides.profileDir ?? connection?.profileDir ?? null,
      cliPathOverride: overrides.cliPathOverride ?? connection?.cliPath ?? null,
      dataDir: this.options.dataDir,
      openExternalUrl: this.openExternalUrl,
    };
  }

  async detectRuntime(
    providerType: AIProviderType,
    customPath?: string | null
  ): Promise<RuntimeDetectionDTO> {
    return this.getAdapter(providerType).detectRuntime(customPath);
  }

  async getRuntimeVersion(providerType: AIProviderType, resolvedPath: string): Promise<string | null> {
    return this.getAdapter(providerType).getRuntimeVersion(resolvedPath);
  }

  /**
   * Returns all currently active/pending authentication flows held by the backend manager
   * so closing and reopening Settings always restores pending authorization panels.
   */
  listActiveAuthFlows(): AuthFlowStatusDTO[] {
    const results: AuthFlowStatusDTO[] = [];
    for (const [flowId, record] of this.activeFlowsById.entries()) {
      const status = record.adapter.getAuthFlowStatus?.(flowId);
      if (!status) {
        this.activeFlowsById.delete(flowId);
        if (this.activeFlowByConnection.get(record.connectionId)?.flowId === flowId) {
          this.activeFlowByConnection.delete(record.connectionId);
        }
        continue;
      }
      if (isPendingAuthState(status.state) || status.state === 'auth_failed' || status.state === 'auth_expired') {
        results.push(status);
      } else {
        this.activeFlowsById.delete(flowId);
        if (this.activeFlowByConnection.get(record.connectionId)?.flowId === flowId) {
          this.activeFlowByConnection.delete(record.connectionId);
        }
      }
    }
    return results;
  }

  private getActiveFlowForConnection(connectionId: string): AuthFlowStatusDTO | null {
    const rec = this.activeFlowByConnection.get(connectionId);
    if (!rec) return null;
    const status = rec.adapter.getAuthFlowStatus?.(rec.flowId) ?? null;
    if (!status) {
      this.activeFlowByConnection.delete(connectionId);
      this.activeFlowsById.delete(rec.flowId);
      return null;
    }
    if (!isPendingAuthState(status.state)) {
      return status;
    }
    return status;
  }

  private async computeLocalUsage(connection: AIConnectionDTO): Promise<ProviderUsageSnapshotDTO['localUsage']> {
    const now = new Date();
    const dateKey = now.toISOString().slice(0, 10);
    const monthKey = now.toISOString().slice(0, 7);
    const rows = await this.db
      .select()
      .from(aiUsage)
      .where(eq(aiUsage.connectionId, connection.id));
    let todayRequests = 0;
    let todayTokens = 0;
    let monthRequests = 0;
    let monthTokens = 0;
    for (const r of rows) {
      if (r.dateKey === dateKey) {
        todayRequests += 1;
        todayTokens += r.totalTokens;
      }
      if (r.monthKey === monthKey) {
        monthRequests += 1;
        monthTokens += r.totalTokens;
      }
    }
    return {
      todayRequests,
      todayTokens,
      monthRequests,
      monthTokens,
      dailyRequestBudget: connection.dailyRequestBudget,
      monthlyTokenBudget: connection.monthlyTokenBudget,
      rateLimitRpm: connection.rateLimitRpm,
    };
  }

  private async assembleUsageSnapshot(
    connection: AIConnectionDTO,
    verification?: AuthVerificationResult
  ): Promise<ProviderUsageSnapshotDTO> {
    const localUsage = await this.computeLocalUsage(connection);
    const nowIso = new Date().toISOString();

    if (verification?.usageSnapshot) {
      return {
        ...verification.usageSnapshot,
        connectionId: connection.id,
        localUsage,
      };
    }

    const baseStatus: UsageStatusState =
      verification?.usageState ??
      (connection.status === 'quota_exhausted'
        ? 'exhausted'
        : connection.authMethod === 'official_cli'
          ? 'unavailable'
          : localUsage.todayRequests >= connection.dailyRequestBudget ||
              localUsage.monthTokens >= connection.monthlyTokenBudget
            ? 'exhausted'
            : localUsage.todayRequests >= connection.dailyRequestBudget * 0.8 ||
                localUsage.monthTokens >= connection.monthlyTokenBudget * 0.8
              ? 'low'
              : 'available');

    const isApiOrLocal = connection.authMethod !== 'official_cli';
    const message =
      connection.providerType === 'google_antigravity'
        ? 'Usage information unavailable from Antigravity ACP runtime.'
        : connection.providerType === 'claude'
          ? 'Usage information unavailable from Anthropic without inference.'
          : isApiOrLocal
            ? 'Tracked locally by SocialScout (no provider quota endpoint).'
            : 'Usage information unavailable.';

    return {
      connectionId: connection.id,
      providerType: connection.providerType,
      source: isApiOrLocal ? 'local_tracked' : 'unavailable',
      usageStatus: baseStatus,
      executionReady: baseStatus !== 'exhausted' && connection.authState === 'authenticated',
      planType: connection.accountPlan ?? null,
      rateLimitReachedType: null,
      dashboardUrl: getProviderUsageDashboardUrl(connection.providerType),
      windows: [],
      credits: null,
      localUsage,
      nextResetAt: verification?.usageResetsAt ?? null,
      lastRefreshedAt: nowIso,
      message,
    };
  }

  private scheduleResetRecheck(connectionId: string, resetsAtIso: string | null): void {
    const existingTimer = this.resetTimers.get(connectionId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.resetTimers.delete(connectionId);
    }
    if (!resetsAtIso) return;
    const resetMs = Date.parse(resetsAtIso);
    if (Number.isNaN(resetMs)) return;
    // Recheck ~3s after the reported quota reset (capped at 24h to avoid Node 32-bit timeout overflow)
    const delayMs = Math.max(1000, resetMs - Date.now() + 3000);
    if (delayMs > 24 * 60 * 60 * 1000) return;
    const timer = setTimeout(() => {
      this.resetTimers.delete(connectionId);
      void this.refreshProviderUsage(connectionId).catch(() => {});
    }, delayMs);
    timer.unref?.();
    this.resetTimers.set(connectionId, timer);
  }

  private async persistVerification(
    connectionId: string,
    verification: AuthVerificationResult,
    expectedAttemptId?: number
  ): Promise<boolean> {
    // Reject stale results from superseded authentication attempts!
    if (expectedAttemptId !== undefined && !this.isLatestAttempt(connectionId, expectedAttemptId)) {
      return false;
    }

    const existing = await this.registry.getConnection(connectionId);
    if (!existing) return false;

    const currentState = normalizePersistedAuthState(existing.authState);
    if (!canTransitionAuthState(currentState, verification.authState)) {
      this.logger.warn(
        'ai-auth',
        `Blocked invalid auth transition for ${connectionId}: ${currentState} -> ${verification.authState}`
      );
      return false;
    }

    const nowIso = new Date().toISOString();
    const isAuthenticated = verification.authState === 'authenticated';
    const isVerifiedAccount =
      verification.authState === 'authenticated' ||
      verification.authState === 'usage_limit_reached';
    const usageState: UsageStatusState =
      verification.usageState ??
      (verification.authState === 'usage_limit_reached'
        ? 'exhausted'
        : isAuthenticated
          ? existing.usageState === 'unknown'
            ? 'unavailable'
            : existing.usageState
          : 'unavailable');

    const mappedStatus = mapAuthStateToConnectionStatus(
      verification.authState,
      existing.enabled,
      usageState
    );

    const assembledSnapshot = isVerifiedAccount
      ? await this.assembleUsageSnapshot(existing, verification)
      : null;

    await this.db
      .update(aiConnections)
      .set({
        status: mappedStatus,
        authState: verification.authState,
        usageState,
        usageSnapshotJson: assembledSnapshot ? JSON.stringify(assembledSnapshot) : null,
        cliPath: verification.runtime.resolvedPath ?? existing.cliPath,
        cliVersion: verification.runtime.version ?? existing.cliVersion,
        accountEmail: verification.account?.email ?? (isVerifiedAccount ? existing.accountEmail : null),
        accountLabel: verification.account?.label ?? (isVerifiedAccount ? existing.accountLabel : null),
        accountPlan: verification.account?.plan ?? (isVerifiedAccount ? existing.accountPlan : null),
        accountExternalId:
          verification.account?.externalId ?? (isVerifiedAccount ? existing.accountExternalId : null),
        authVerifiedAt: isVerifiedAccount ? nowIso : null,
        lastSuccessfulRequestAt:
          isAuthenticated && usageState !== 'exhausted' ? nowIso : existing.lastSuccessfulRequestAt,
        lastError:
          isAuthenticated && usageState !== 'exhausted'
            ? null
            : usageState === 'exhausted'
              ? verification.usageLimitNote ?? 'Connected — Usage limit reached.'
              : verification.message,
        detectedRoutesJson:
          verification.detectedRoutes !== undefined
            ? JSON.stringify(verification.detectedRoutes)
            : JSON.stringify(existing.detectedRoutes),
        updatedAt: nowIso,
      })
      .where(eq(aiConnections.id, connectionId));

    const isHealthyForExecution = isAuthenticated && usageState !== 'exhausted';
    await this.db
      .update(providerHealth)
      .set({
        status: mappedStatus,
        consecutiveFailures: isHealthyForExecution ? 0 : (existing.health?.consecutiveFailures ?? 0),
        circuitState: isHealthyForExecution ? 'closed' : existing.health?.circuitState ?? 'closed',
        circuitOpenedAt: isHealthyForExecution ? null : undefined,
        retryAfterAt: isHealthyForExecution
          ? null
          : verification.usageResetsAt ?? existing.health?.retryAfterAt ?? null,
        lastCheckedAt: nowIso,
        lastError: isHealthyForExecution ? null : verification.message,
        updatedAt: nowIso,
      })
      .where(eq(providerHealth.connectionId, connectionId));

    if (usageState === 'exhausted' && verification.usageResetsAt) {
      this.scheduleResetRecheck(connectionId, verification.usageResetsAt);
    }

    // Only sync usable models when the account is ACTUALLY authenticated (even if usage is exhausted!)
    if (isVerifiedAccount && verification.models.length > 0) {
      await this.syncModels(connectionId, existing.defaultModel, verification.models);
    }
    return true;
  }

  private async syncModels(
    connectionId: string,
    existingDefault: string | null,
    discovered: DiscoveredModel[]
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db
      .update(aiModels)
      .set({ isAvailable: false })
      .where(eq(aiModels.connectionId, connectionId));

    const existingRows = await this.db
      .select()
      .from(aiModels)
      .where(eq(aiModels.connectionId, connectionId));
    const byModelId = new Map(existingRows.map((m) => [m.modelId, m]));
    const stillValidDefault =
      existingDefault && discovered.some((m) => m.modelId === existingDefault)
        ? existingDefault
        : null;
    const effectiveDefault = stillValidDefault ?? discovered[0]?.modelId ?? null;

    for (const model of discovered) {
      const match = byModelId.get(model.modelId);
      const isDefault = effectiveDefault === model.modelId;
      if (match) {
        await this.db
          .update(aiModels)
          .set({
            displayName: model.displayName,
            description: model.description ?? null,
            contextWindow: model.contextWindow ?? null,
            maxOutputTokens: model.maxOutputTokens ?? null,
            capabilitiesJson: JSON.stringify(model.capabilities),
            reasoningEffortsJson: JSON.stringify(model.supportedReasoningEfforts ?? []),
            defaultReasoningEffort: model.defaultReasoningEffort ?? null,
            isDefault,
            isAvailable: true,
            discoveredAt: nowIso,
          })
          .where(eq(aiModels.id, match.id));
      } else {
        const newId = crypto.randomUUID();
        await this.db.insert(aiModels).values({
          id: newId,
          connectionId,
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
          discoveredAt: nowIso,
        });
      }
    }

    if (effectiveDefault !== existingDefault) {
      await this.db
        .update(aiConnections)
        .set({ defaultModel: effectiveDefault, updatedAt: nowIso })
        .where(eq(aiConnections.id, connectionId));
    }
  }

  async checkAuthentication(
    providerType: AIProviderType,
    connectionId?: string | null
  ): Promise<ProviderAuthCheckDTO> {
    const adapter = this.getAdapter(providerType);
    let connection = connectionId ? await this.registry.getConnection(connectionId) : null;

    if (!connection) {
      const accounts = await this.listAccounts(providerType);
      // Prefer any account currently in an active pending flow so reopening Settings NEVER hides it!
      const withPendingFlow = accounts.find((a) => {
        const f = this.getActiveFlowForConnection(a.id);
        return Boolean(f && isPendingAuthState(f.state));
      });
      connection =
        withPendingFlow ??
        accounts.find((a) => a.isActiveAccount) ??
        accounts[0] ??
        null;
    }

    // CRITICAL GUARD: If this connection has an active in-progress auth flow, return its exact pending
    // flow state immediately — NEVER run a background probe that could overwrite it with 'authenticated'!
    if (connection) {
      const activeFlow = this.getActiveFlowForConnection(connection.id);
      if (activeFlow && isPendingAuthState(activeFlow.state)) {
        const runtime = await adapter.detectRuntime(connection.cliPath);
        const pendingChecks: AuthVerificationChecksDTO = {
          runtimeInstalled: runtime.installed,
          runtimeRunning: Boolean(runtime.running),
          protocolInitialized: false,
          modelCatalogAvailable: false,
          accountAuthenticated: false,
          executionAuthorized: false,
          usageAvailable: false,
        };
        return {
          providerType,
          connectionId: connection.id,
          authState: activeFlow.state,
          runtime,
          checks: pendingChecks,
          account: null,
          modelsCount: 0,
          existingSystemSessionDetected: false,
          activeFlow,
          usageLimitNote: null,
          usageResetsAt: null,
          message: activeFlow.message,
          checkedAt: new Date().toISOString(),
        };
      }
    }

    const attemptId = connection ? this.nextAttemptId(connection.id) : 0;
    const ctx = await this.buildContext(connection);
    const verification = await adapter.checkAuthentication(ctx);

    if (connection) {
      // Double-check no new flow started while `checkAuthentication` was awaiting!
      const raceFlow = this.getActiveFlowForConnection(connection.id);
      if (raceFlow && isPendingAuthState(raceFlow.state)) {
        return {
          providerType,
          connectionId: connection.id,
          authState: raceFlow.state,
          runtime: verification.runtime,
          checks: {
            runtimeInstalled: verification.runtime.installed,
            runtimeRunning: Boolean(verification.runtime.running),
            protocolInitialized: false,
            modelCatalogAvailable: false,
            accountAuthenticated: false,
            executionAuthorized: false,
            usageAvailable: false,
          },
          account: null,
          modelsCount: 0,
          existingSystemSessionDetected: false,
          activeFlow: raceFlow,
          usageLimitNote: null,
          usageResetsAt: null,
          message: raceFlow.message,
          checkedAt: new Date().toISOString(),
        };
      }
      await this.persistVerification(connection.id, verification, attemptId);
    }

    const updatedConn = connection ? await this.registry.getConnection(connection.id) : null;
    const usage: ProviderUsageSnapshotDTO | null = updatedConn
      ? await this.assembleUsageSnapshot(updatedConn, verification)
      : verification.usageSnapshot
        ? {
            ...verification.usageSnapshot,
            connectionId: '',
            localUsage: {
              todayRequests: 0,
              todayTokens: 0,
              monthRequests: 0,
              monthTokens: 0,
              dailyRequestBudget: providerType === 'freellmapi' ? 35_000 : 250,
              monthlyTokenBudget: 2000000,
              rateLimitRpm: 30,
            },
          }
        : null;

    return {
      providerType,
      connectionId: connection?.id ?? null,
      authState: verification.authState,
      usageState: verification.usageState ?? usage?.usageStatus ?? 'unknown',
      executionReady:
        verification.authState === 'authenticated' &&
        (verification.usageState ?? usage?.usageStatus) !== 'exhausted',
      runtime: verification.runtime,
      checks: verification.checks,
      account: verification.account,
      modelsCount: verification.models.length,
      existingSystemSessionDetected: Boolean(verification.existingSystemSessionDetected),
      activeFlow: null,
      usage,
      usageLimitNote: verification.usageLimitNote,
      usageResetsAt: verification.usageResetsAt,
      message: verification.message,
      checkedAt: new Date().toISOString(),
    };
  }

  async startAuthentication(rawInput: StartAuthInput): Promise<AuthFlowStatusDTO> {
    const input = startAuthSchema.parse(rawInput);
    const adapter = this.getAdapter(input.providerType);
    const nowIso = new Date().toISOString();

    if (!adapter.startAuthentication) {
      const runtime = await adapter.detectRuntime();
      return {
        flowId: crypto.randomUUID(),
        attemptId: 0,
        connectionId: input.connectionId ?? '',
        providerType: input.providerType,
        method: 'api_key',
        state: 'auth_failed',
        authorizationUrl: null,
        userCode: null,
        requiresCodeInput: false,
        codePromptHint: null,
        canRetry: false,
        startedAt: nowIso,
        expiresAt: null,
        message:
          runtime.unsupportedReason ||
          `${PROVIDER_CATALOG[input.providerType].displayName} does not support browser account sign-in.`,
        account: null,
        error: runtime.unsupportedReason || 'Browser account sign-in is not supported for this provider.',
      };
    }

    let connection = input.connectionId ? await this.registry.getConnection(input.connectionId) : null;
    const existingForProvider = await this.listAccounts(input.providerType);

    if (!connection) {
      const shouldIsolate = input.isolatedAccount || existingForProvider.length > 0;
      const catalog = PROVIDER_CATALOG[input.providerType];
      const accountNumber = existingForProvider.length + 1;
      const defaultName =
        input.accountLabel?.trim() ||
        (shouldIsolate ? `${catalog.displayName} (Account ${accountNumber})` : catalog.displayName);

      connection = await this.registry.createConnection({
        providerType: input.providerType,
        name: defaultName,
        authMethod: catalog.defaultAuthMethod,
        baseUrl: catalog.defaultBaseUrl,
        enabled: true,
        allowPremiumRouting: false,
      });

      const profileDir = shouldIsolate
        ? path.join(this.options.dataDir, 'provider-profiles', input.providerType, connection.id)
        : null;

      await this.db
        .update(aiConnections)
        .set({
          profileDir,
          authState: 'auth_initiated',
          status: 'connecting',
          authVerifiedAt: null,
          accountEmail: null,
          accountPlan: null,
          isActiveAccount: existingForProvider.length === 0,
          updatedAt: nowIso,
        })
        .where(eq(aiConnections.id, connection.id));

      connection = (await this.registry.getConnection(connection.id))!;
    } else {
      // Cancel any superseded active flow for this connection cleanly
      const prevFlow = this.activeFlowByConnection.get(connection.id);
      if (prevFlow) {
        await this.cancelAuthentication(prevFlow.flowId).catch(() => {});
      }
      await this.db
        .update(aiConnections)
        .set({
          authState: 'auth_initiated',
          status: 'connecting',
          authVerifiedAt: null,
          lastError: null,
          updatedAt: nowIso,
        })
        .where(eq(aiConnections.id, connection.id));
      connection = (await this.registry.getConnection(connection.id))!;
    }

    const connId = connection.id;
    const attemptId = this.nextAttemptId(connId);
    const ctx = await this.buildContext(connection);

    let createdFlowId: string | null = null;
    const flow = await adapter.startAuthentication(ctx, {
      connectionId: connId,
      attemptId,
      method: input.method,
      profileDir: connection.profileDir,
      cliPathOverride: connection.cliPath,
      onFlowUpdate: (updated) => {
        if (!this.isLatestAttempt(connId, attemptId)) return;
        void this.db
          .update(aiConnections)
          .set({
            authState: updated.state,
            status: mapAuthStateToConnectionStatus(updated.state, true),
            lastError: updated.error,
            updatedAt: new Date().toISOString(),
          })
          .where(eq(aiConnections.id, connId))
          .catch(() => {});
      },
      onVerified: async (verification) => {
        if (!this.isLatestAttempt(connId, attemptId)) return;
        if (createdFlowId && verification.authState === 'authenticated') {
          this.activeFlowsById.delete(createdFlowId);
          if (this.activeFlowByConnection.get(connId)?.flowId === createdFlowId) {
            this.activeFlowByConnection.delete(connId);
          }
        }
        await this.persistVerification(connId, verification, attemptId);
        this.logger.info(
          'ai-auth',
          `Authentication flow ${createdFlowId ?? 'unknown'} finished with state "${verification.authState}"`,
          { connectionId: connId, authState: verification.authState }
        );
      },
    });

    createdFlowId = flow.flowId;
    if (isPendingAuthState(flow.state) || flow.state === 'auth_failed' || flow.state === 'auth_expired') {
      const rec: ActiveFlowRecord = {
        flowId: flow.flowId,
        attemptId,
        adapter,
        connectionId: connId,
        providerType: input.providerType,
      };
      this.activeFlowsById.set(flow.flowId, rec);
      this.activeFlowByConnection.set(connId, rec);
    }

    // Persist initial started state (e.g. waiting_for_auth_code / waiting_for_browser_auth)
    if (this.isLatestAttempt(connId, attemptId)) {
      await this.db
        .update(aiConnections)
        .set({
          authState: flow.state,
          status: mapAuthStateToConnectionStatus(flow.state, true),
          lastError: flow.error,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(aiConnections.id, connId));
    }

    this.logger.info('ai-auth', `Started ${input.method} authentication (${flow.state}) for ${input.providerType}`, {
      connectionId: connId,
      flowId: flow.flowId,
    });
    return flow;
  }

  getAuthFlowStatus(flowId: string): AuthFlowStatusDTO | null {
    const rec = this.activeFlowsById.get(flowId);
    if (rec) {
      return rec.adapter.getAuthFlowStatus?.(flowId) ?? null;
    }
    for (const adapter of this.adapters.values()) {
      const st = adapter.getAuthFlowStatus?.(flowId);
      if (st) return st;
    }
    return null;
  }

  async completeAuthentication(rawInput: CompleteAuthInput): Promise<ProviderAuthCheckDTO> {
    const input = completeAuthSchema.parse(rawInput);
    const rec = this.activeFlowsById.get(input.flowId);
    if (!rec) {
      throw new Error('Authentication session not found or has expired. Start sign-in again.');
    }
    if (!rec.adapter.completeAuthentication) {
      return this.verifyConnection(rec.connectionId);
    }

    // Submit code to official runtime; NEVER log input.callbackUrlOrCode!
    const verification = await rec.adapter.completeAuthentication(
      input.flowId,
      input.callbackUrlOrCode
    );

    await this.persistVerification(rec.connectionId, verification, rec.attemptId);

    if (verification.authState === 'authenticated' || verification.authState === 'usage_limit_reached') {
      this.activeFlowsById.delete(input.flowId);
      if (this.activeFlowByConnection.get(rec.connectionId)?.flowId === input.flowId) {
        this.activeFlowByConnection.delete(rec.connectionId);
      }
    }

    const updatedConn = await this.registry.getConnection(rec.connectionId);
    const usage = updatedConn
      ? await this.assembleUsageSnapshot(updatedConn, verification)
      : null;

    return {
      providerType: rec.providerType,
      connectionId: rec.connectionId,
      authState: verification.authState,
      usageState: verification.usageState ?? usage?.usageStatus ?? 'unknown',
      executionReady:
        verification.authState === 'authenticated' &&
        (verification.usageState ?? usage?.usageStatus) !== 'exhausted',
      runtime: verification.runtime,
      checks: verification.checks,
      account: verification.account,
      modelsCount: verification.models.length,
      existingSystemSessionDetected: Boolean(verification.existingSystemSessionDetected),
      activeFlow: this.getAuthFlowStatus(input.flowId),
      usage,
      usageLimitNote: verification.usageLimitNote,
      usageResetsAt: verification.usageResetsAt,
      message: verification.message,
      checkedAt: new Date().toISOString(),
    };
  }

  async cancelAuthentication(flowId: string): Promise<{ cancelled: boolean }> {
    const rec = this.activeFlowsById.get(flowId);
    if (!rec) return { cancelled: false };

    const currentStatus = rec.adapter.getAuthFlowStatus?.(flowId);
    if (
      currentStatus &&
      (currentStatus.state === 'authenticated' || currentStatus.state === 'usage_limit_reached')
    ) {
      this.activeFlowsById.delete(flowId);
      if (this.activeFlowByConnection.get(rec.connectionId)?.flowId === flowId) {
        this.activeFlowByConnection.delete(rec.connectionId);
      }
      return { cancelled: false };
    }

    this.nextAttemptId(rec.connectionId); // Invalidate any in-flight verification callbacks
    const result = (await rec.adapter.cancelAuthentication?.(flowId)) ?? { cancelled: false };
    if (result.cancelled) {
      await this.db
        .update(aiConnections)
        .set({
          authState: 'cancelled',
          status: 'not_configured',
          authVerifiedAt: null,
          lastError: null,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(aiConnections.id, rec.connectionId));
      this.logger.info('ai-auth', `Cancelled authentication flow ${flowId}`, {
        connectionId: rec.connectionId,
      });
    }
    this.activeFlowsById.delete(flowId);
    if (this.activeFlowByConnection.get(rec.connectionId)?.flowId === flowId) {
      this.activeFlowByConnection.delete(rec.connectionId);
    }
    return result;
  }

  async getAccountIdentity(connectionId: string): Promise<AccountIdentityDTO | null> {
    const connection = await this.registry.getConnection(connectionId);
    if (!connection) return null;
    const adapter = this.getAdapter(connection.providerType);
    const ctx = await this.buildContext(connection);
    return adapter.getAccountIdentity(ctx);
  }

  async refreshConnection(connectionId: string): Promise<ProviderAuthCheckDTO> {
    return this.verifyConnection(connectionId);
  }

  async listAccounts(providerType?: AIProviderType): Promise<AIConnectionDTO[]> {
    const all = await this.registry.listConnections();
    return providerType ? all.filter((c) => c.providerType === providerType) : all;
  }

  async switchAccount(connectionId: string): Promise<AIConnectionDTO> {
    const target = await this.registry.getConnection(connectionId);
    if (!target) throw new Error(`Account connection not found: ${connectionId}`);
    if (target.authState !== 'authenticated' && target.authState !== 'usage_limit_reached') {
      throw new Error('Only an authenticated account can be set as the active account.');
    }
    const nowIso = new Date().toISOString();

    await this.db
      .update(aiConnections)
      .set({ isActiveAccount: false, updatedAt: nowIso })
      .where(eq(aiConnections.providerType, target.providerType));

    await this.db
      .update(aiConnections)
      .set({ isActiveAccount: true, enabled: true, updatedAt: nowIso })
      .where(eq(aiConnections.id, connectionId));

    this.logger.info('ai-auth', `Switched active ${target.providerType} account to "${target.name}"`, {
      connectionId,
    });
    return (await this.registry.getConnection(connectionId))!;
  }

  async disconnectAccount(
    connectionId: string
  ): Promise<{ disconnected: boolean; connection: AIConnectionDTO | null; message: string }> {
    const target = await this.registry.getConnection(connectionId);
    if (!target) {
      return { disconnected: false, connection: null, message: 'Connection not found.' };
    }

    const activeRec = this.activeFlowByConnection.get(connectionId);
    if (activeRec) {
      await this.cancelAuthentication(activeRec.flowId);
    }

    this.nextAttemptId(connectionId);
    const adapter = this.getAdapter(target.providerType);
    const ctx = await this.buildContext(target);
    const adapterRes = (await adapter.disconnectAccount?.(ctx)) ?? {
      disconnected: true,
      message: 'Disconnected account from Acquisition OS.',
    };

    const nowIso = new Date().toISOString();
    await this.db
      .update(aiConnections)
      .set({
        authState: 'disconnected',
        usageState: 'unknown',
        usageSnapshotJson: null,
        status: 'not_configured',
        accountEmail: null,
        accountPlan: null,
        accountExternalId: null,
        authVerifiedAt: null,
        lastError: null,
        updatedAt: nowIso,
      })
      .where(eq(aiConnections.id, connectionId));

    this.logger.info('ai-auth', `Disconnected ${target.providerType} account "${target.name}"`, {
      connectionId,
    });
    return {
      disconnected: adapterRes.disconnected,
      connection: await this.registry.getConnection(connectionId),
      message: adapterRes.message,
    };
  }

  async listModels(connectionId: string): Promise<DiscoveredModel[]> {
    const connection = await this.registry.getConnection(connectionId);
    if (!connection) throw new Error(`Connection not found: ${connectionId}`);
    if (connection.authState !== 'authenticated' && connection.authState !== 'usage_limit_reached') {
      return [];
    }
    const adapter = this.getAdapter(connection.providerType);
    const ctx = await this.buildContext(connection);
    const models = await adapter.listModels(ctx);
    if (models.length > 0) {
      await this.syncModels(connectionId, connection.defaultModel, models);
    }
    return models;
  }

  async verifyConnection(connectionId: string): Promise<ProviderAuthCheckDTO> {
    const connection = await this.registry.getConnection(connectionId);
    if (!connection) {
      throw new Error(`Connection not found: ${connectionId}`);
    }

    const activeFlow = this.getActiveFlowForConnection(connectionId);
    if (activeFlow && isPendingAuthState(activeFlow.state)) {
      const runtime = await this.detectRuntime(connection.providerType, connection.cliPath);
      return {
        providerType: connection.providerType,
        connectionId,
        authState: activeFlow.state,
        runtime,
        checks: {
          runtimeInstalled: runtime.installed,
          runtimeRunning: Boolean(runtime.running),
          protocolInitialized: false,
          modelCatalogAvailable: false,
          accountAuthenticated: false,
          executionAuthorized: false,
          usageAvailable: false,
        },
        account: null,
        modelsCount: 0,
        existingSystemSessionDetected: false,
        activeFlow,
        usageLimitNote: null,
        usageResetsAt: null,
        message: activeFlow.message,
        checkedAt: new Date().toISOString(),
      };
    }

    const attemptId = this.nextAttemptId(connectionId);
    const adapter = this.getAdapter(connection.providerType);
    const ctx = await this.buildContext(connection);
    const verification = await adapter.verifyConnection(ctx);
    await this.persistVerification(connectionId, verification, attemptId);

    const updatedConn = await this.registry.getConnection(connectionId);
    const usage = updatedConn
      ? await this.assembleUsageSnapshot(updatedConn, verification)
      : null;

    return {
      providerType: connection.providerType,
      connectionId,
      authState: verification.authState,
      usageState: verification.usageState ?? usage?.usageStatus ?? 'unknown',
      executionReady:
        verification.authState === 'authenticated' &&
        (verification.usageState ?? usage?.usageStatus) !== 'exhausted',
      runtime: verification.runtime,
      checks: verification.checks,
      account: verification.account,
      modelsCount: verification.models.length,
      existingSystemSessionDetected: Boolean(verification.existingSystemSessionDetected),
      activeFlow: null,
      usage,
      usageLimitNote: verification.usageLimitNote,
      usageResetsAt: verification.usageResetsAt,
      message: verification.message,
      checkedAt: new Date().toISOString(),
    };
  }

  /**
   * Explicitly adopts a pre-existing authenticated host session (e.g., ~/.codex or host Antigravity)
   * ONLY when the user explicitly clicks "Use signed-in account" — never implicitly during a new sign-in.
   */
  async adoptExistingSession(providerType: AIProviderType): Promise<ProviderAuthCheckDTO> {
    const adapter = this.getAdapter(providerType);
    const probeCtx = await this.buildContext(null);
    const check = await adapter.checkAuthentication(probeCtx);

    if (check.authState !== 'authenticated' && check.authState !== 'usage_limit_reached') {
      throw new Error(`No verified existing session found for ${providerType}: ${check.message}`);
    }

    const catalog = PROVIDER_CATALOG[providerType];
    const existing = await this.listAccounts(providerType);
    const primary = existing.find((c) => !c.profileDir) ?? null;

    let targetId: string;
    if (primary) {
      targetId = primary.id;
    } else {
      const created = await this.registry.createConnection({
        providerType,
        name: check.account?.email || check.account?.label || catalog.displayName,
        authMethod:
          providerType === 'claude' || check.account?.authMode === 'local_runtime'
            ? 'official_cli'
            : catalog.defaultAuthMethod,
        baseUrl: catalog.defaultBaseUrl,
        enabled: true,
        allowPremiumRouting: false,
      });
      targetId = created.id;
    }

    const attemptId = this.nextAttemptId(targetId);
    await this.persistVerification(targetId, check, attemptId);
    const updatedConn = await this.registry.getConnection(targetId);
    const usage = updatedConn
      ? await this.assembleUsageSnapshot(updatedConn, check)
      : null;

    return {
      providerType,
      connectionId: targetId,
      authState: check.authState,
      usageState: check.usageState ?? usage?.usageStatus ?? 'unknown',
      executionReady:
        check.authState === 'authenticated' &&
        (check.usageState ?? usage?.usageStatus) !== 'exhausted',
      runtime: check.runtime,
      checks: check.checks,
      account: check.account,
      modelsCount: check.models.length,
      existingSystemSessionDetected: true,
      activeFlow: null,
      usage,
      usageLimitNote: check.usageLimitNote,
      usageResetsAt: check.usageResetsAt,
      message: check.message,
      checkedAt: new Date().toISOString(),
    };
  }

  async getProviderUsage(connectionId: string): Promise<ProviderUsageSnapshotDTO | null> {
    const conn = await this.registry.getConnection(connectionId);
    if (!conn) return null;
    const localUsage = await this.computeLocalUsage(conn);
    if (conn.usageSnapshot) {
      return {
        ...conn.usageSnapshot,
        localUsage,
      };
    }
    return this.assembleUsageSnapshot(conn);
  }

  async refreshProviderUsage(connectionId: string): Promise<ProviderUsageSnapshotDTO | null> {
    const conn = await this.registry.getConnection(connectionId);
    if (!conn) return null;
    if (conn.authState !== 'authenticated' && conn.authState !== 'usage_limit_reached') {
      return this.assembleUsageSnapshot(conn);
    }
    const check = await this.verifyConnection(connectionId);
    return check.usage ?? this.getProviderUsage(connectionId);
  }

  startUsageMonitor(intervalMs = 5 * 60_000): void {
    if (this.usageMonitorTimer) return;
    this.usageMonitorTimer = setInterval(() => {
      void this.runScheduledUsageSweep().catch(() => {});
    }, intervalMs);
    this.usageMonitorTimer.unref?.();
  }

  private async runScheduledUsageSweep(): Promise<void> {
    const conns = await this.registry.listConnections();
    for (const conn of conns) {
      if (!conn.enabled || conn.authState !== 'authenticated') continue;
      if (conn.authMethod === 'official_cli' && conn.providerType === 'openai_codex') {
        await this.refreshProviderUsage(conn.id).catch(() => {});
      }
    }
  }

  async executeNativeTask(
    connectionId: string,
    prompt: string,
    options: { model?: string; systemPrompt?: string; timeoutMs?: number } = {}
  ): Promise<NativeTaskResult> {
    const connection = await this.registry.getConnection(connectionId);
    if (!connection) throw new Error(`Connection not found: ${connectionId}`);
    if (connection.authMethod !== 'official_cli') {
      throw new Error('executeNativeTask is only for native runtime account connections.');
    }
    // STRICT SECURITY GATE: Never execute tasks on unauthenticated, pending, expired, or cancelled connections!
    if (connection.authState !== 'authenticated') {
      throw new Error(
        `AUTHENTICATION_REQUIRED: "${connection.name}" is in state "${connection.authState}" and cannot execute AI tasks until authenticated.`
      );
    }
    if (connection.usageState === 'exhausted' || connection.status === 'quota_exhausted') {
      throw new Error(
        `USAGE_LIMIT_REACHED: "${connection.name}" is authenticated, but its usage allowance is currently exhausted.`
      );
    }
    const adapter = this.getAdapter(connection.providerType);
    if (!adapter.executeNativeTask) {
      throw new Error(`${connection.name} does not support native runtime task execution.`);
    }
    const ctx = await this.buildContext(connection);
    return adapter.executeNativeTask(ctx, prompt, options);
  }

  async shutdown(): Promise<void> {
    if (this.usageMonitorTimer) {
      clearInterval(this.usageMonitorTimer);
      this.usageMonitorTimer = null;
    }
    for (const t of this.resetTimers.values()) {
      clearTimeout(t);
    }
    this.resetTimers.clear();
    const flowIds = Array.from(this.activeFlowsById.keys());
    for (const id of flowIds) {
      await this.cancelAuthentication(id).catch(() => {});
    }
  }
}
