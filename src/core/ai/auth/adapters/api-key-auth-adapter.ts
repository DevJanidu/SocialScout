import { PROVIDER_CATALOG, type AIProviderType } from '../../../../shared/constants/domain';
import type {
  AccountIdentityDTO,
  RuntimeDetectionDTO,
} from '../../../../shared/types';
import { AnthropicCompatibleProvider } from '../../providers/anthropic-compatible';
import { GoogleGeminiProvider } from '../../providers/gemini';
import { OpenAICompatibleProvider } from '../../providers/openai-compatible';
import { OpenAIResponsesProvider } from '../../providers/openai-responses';
import type { AIProvider, DiscoveredModel } from '../../types';
import type {
  AuthAdapterContext,
  AuthVerificationResult,
  ProviderAuthAdapter,
} from '../types';

const INSTALL_DOCS: Record<string, { url: string; guidance: string; plan: string }> = {
  chatgpt_api: {
    url: 'https://platform.openai.com/api-keys',
    guidance: 'Create an API key in the OpenAI Platform dashboard (separate pay-as-you-go API billing).',
    plan: 'OpenAI API (Pay-as-you-go)',
  },
  google_gemini: {
    url: 'https://aistudio.google.com/apikey',
    guidance: 'Create an official Gemini API key in Google AI Studio.',
    plan: 'Google Gemini Developer API',
  },
  custom_openai: {
    url: 'https://openrouter.ai/keys',
    guidance: 'Enter the endpoint URL and API key (if required) for your OpenAI-compatible gateway.',
    plan: 'Custom OpenAI-Compatible Endpoint',
  },
  custom_anthropic: {
    url: 'https://console.anthropic.com/settings/keys',
    guidance: 'Enter the endpoint URL and API key for your Anthropic Messages-compatible gateway.',
    plan: 'Custom Anthropic-Compatible Endpoint',
  },
};

export class ApiKeyAuthAdapter implements ProviderAuthAdapter {
  readonly supportsAccountSignIn = false;
  readonly supportsDeviceCode = false;
  readonly supportsMultipleAccounts = true;

  constructor(readonly providerType: AIProviderType) {}

  async getRuntimeVersion(): Promise<string | null> {
    return 'HTTPS API';
  }

  async detectRuntime(): Promise<RuntimeDetectionDTO> {
    const catalog = PROVIDER_CATALOG[this.providerType];
    const meta = INSTALL_DOCS[this.providerType] ?? {
      url: '',
      guidance: 'Enter your API key to connect.',
      plan: 'API Key',
    };
    return {
      providerType: this.providerType,
      installed: true,
      running: true,
      resolvedPath: catalog.defaultBaseUrl || null,
      version: 'Direct API',
      runtimeName: catalog.displayName,
      installUrl: meta.url,
      installGuidance: meta.guidance,
      supportsAccountSignIn: false,
      supportsDeviceCode: false,
      supportsMultipleAccounts: true,
      detectedAt: new Date().toISOString(),
    };
  }

  private buildProvider(ctx: AuthAdapterContext): AIProvider {
    const catalog = PROVIDER_CATALOG[this.providerType];
    const cfg = {
      connectionId: ctx.connection?.id ?? 'probe',
      providerType: this.providerType,
      name: ctx.connection?.name ?? catalog.displayName,
      authMethod: (ctx.connection?.authMethod ?? 'api_key') as 'api_key' | 'none' | 'official_cli',
      apiKey: ctx.apiKey ?? null,
      baseUrl: ctx.connection?.baseUrl || catalog.defaultBaseUrl,
      defaultModel: ctx.connection?.defaultModel ?? null,
      requestTimeoutMs: ctx.connection?.requestTimeoutMs ?? 20_000,
      maxOutputTokens: ctx.connection?.maxOutputTokens ?? 1024,
    };
    switch (this.providerType) {
      case 'chatgpt_api':
        return new OpenAIResponsesProvider(cfg);
      case 'google_gemini':
        return new GoogleGeminiProvider(cfg);
      case 'custom_anthropic':
        return new AnthropicCompatibleProvider(cfg);
      default:
        return new OpenAICompatibleProvider(cfg);
    }
  }

  async checkAuthentication(ctx: AuthAdapterContext): Promise<AuthVerificationResult> {
    const runtime = await this.detectRuntime();
    if (!ctx.connection) {
      return {
        authState: 'not_configured',
        runtime,
        checks: {
          runtimeInstalled: true,
          runtimeRunning: true,
          protocolInitialized: false,
          modelCatalogAvailable: false,
          accountAuthenticated: false,
          executionAuthorized: false,
          usageAvailable: false,
        },
        account: null,
        models: [],
        usageLimitNote: null,
        usageResetsAt: null,
        message: 'Not configured yet. Add an API key to connect.',
      };
    }

    const provider = this.buildProvider(ctx);
    const res = await provider.testConnection();
    const meta = INSTALL_DOCS[this.providerType] ?? { plan: 'API Key' };

    if (res.ok) {
      const models = await provider.listModels().catch(() => []);
      return {
        authState: 'authenticated',
        runtime,
        checks: {
          runtimeInstalled: true,
          runtimeRunning: true,
          protocolInitialized: true,
          modelCatalogAvailable: models.length > 0,
          accountAuthenticated: true,
          executionAuthorized: true,
          usageAvailable: true,
        },
        account: {
          email: null,
          label: ctx.connection.name,
          plan: meta.plan,
          externalId: ctx.connection.apiKeyHint,
          identityAvailable: false,
          authMode: 'api_key',
        },
        models,
        usageLimitNote: null,
        usageResetsAt: null,
        message: `Authenticated (${models.length} model${models.length === 1 ? '' : 's'} discovered).`,
      };
    }

    const isAuthErr = /401|403|invalid|authentication|unauthorized/i.test(res.message);
    const isLimit = res.status === 'rate_limited' || res.status === 'quota_exhausted';
    return {
      authState: isLimit ? 'usage_limit_reached' : isAuthErr ? 'auth_expired' : 'auth_failed',
      runtime,
      checks: {
        runtimeInstalled: true,
        runtimeRunning: true,
        protocolInitialized: false,
        modelCatalogAvailable: false,
        accountAuthenticated: isLimit,
        executionAuthorized: false,
        usageAvailable: false,
      },
      account: null,
      models: [],
      usageLimitNote: isLimit ? res.message : null,
      usageResetsAt: null,
      message: res.message,
    };
  }

  async getAccountIdentity(ctx: AuthAdapterContext): Promise<AccountIdentityDTO | null> {
    const check = await this.checkAuthentication(ctx);
    return check.account;
  }

  async listModels(ctx: AuthAdapterContext): Promise<DiscoveredModel[]> {
    const check = await this.checkAuthentication(ctx);
    return check.models;
  }

  async verifyConnection(ctx: AuthAdapterContext): Promise<AuthVerificationResult> {
    return this.checkAuthentication(ctx);
  }
}
