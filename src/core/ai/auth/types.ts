import type {
  AIAuthState,
  AIProviderType,
} from '../../../shared/constants/domain';
import type {
  AccountIdentityDTO,
  AIConnectionDTO,
  AuthFlowStatusDTO,
  AuthVerificationChecksDTO,
  ProviderUsageSnapshotDTO,
  RuntimeDetectionDTO,
  UsageStatusState,
} from '../../../shared/types';
import type { DiscoveredModel } from '../types';

export interface AuthAdapterContext {
  connection: AIConnectionDTO | null;
  apiKey?: string | null;
  profileDir?: string | null;
  cliPathOverride?: string | null;
  dataDir: string;
  openExternalUrl?: (url: string) => Promise<void>;
}

export interface AuthVerificationResult {
  authState: AIAuthState;
  usageState?: UsageStatusState;
  runtime: RuntimeDetectionDTO;
  checks: AuthVerificationChecksDTO;
  account: AccountIdentityDTO | null;
  models: DiscoveredModel[];
  existingSystemSessionDetected?: boolean;
  usageSnapshot?: Omit<ProviderUsageSnapshotDTO, 'connectionId' | 'localUsage'> | null;
  usageLimitNote: string | null;
  usageResetsAt: string | null;
  detectedRoutes?: string[];
  message: string;
}

export interface StartAuthOptions {
  connectionId: string;
  attemptId: number;
  method: 'browser' | 'device_code' | 'acp_google' | 'local_probe';
  profileDir?: string | null;
  cliPathOverride?: string | null;
  onFlowUpdate?: (flow: AuthFlowStatusDTO) => void;
  onVerified?: (verification: AuthVerificationResult) => Promise<void>;
}

export interface NativeTaskResult {
  text: string;
  modelId: string;
  latencyMs: number;
  runtimeName: string;
}

export interface ProviderAuthAdapter {
  readonly providerType: AIProviderType;
  readonly supportsAccountSignIn: boolean;
  readonly supportsDeviceCode: boolean;
  readonly supportsMultipleAccounts: boolean;

  detectRuntime(customPath?: string | null): Promise<RuntimeDetectionDTO>;
  getRuntimeVersion(resolvedPath: string): Promise<string | null>;
  checkAuthentication(ctx: AuthAdapterContext): Promise<AuthVerificationResult>;
  getAccountIdentity(ctx: AuthAdapterContext): Promise<AccountIdentityDTO | null>;
  listModels(ctx: AuthAdapterContext): Promise<DiscoveredModel[]>;
  verifyConnection(ctx: AuthAdapterContext): Promise<AuthVerificationResult>;

  startAuthentication?(
    ctx: AuthAdapterContext,
    options: StartAuthOptions
  ): Promise<AuthFlowStatusDTO>;
  getAuthFlowStatus?(flowId: string): AuthFlowStatusDTO | null;
  completeAuthentication?(
    flowId: string,
    callbackUrlOrCode: string
  ): Promise<AuthVerificationResult>;
  cancelAuthentication?(flowId: string): Promise<{ cancelled: boolean }>;
  disconnectAccount?(ctx: AuthAdapterContext): Promise<{ disconnected: boolean; message: string }>;

  executeNativeTask?(
    ctx: AuthAdapterContext,
    prompt: string,
    options?: { model?: string; systemPrompt?: string; timeoutMs?: number }
  ): Promise<NativeTaskResult>;
}
