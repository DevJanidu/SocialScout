import type { AIAuthState } from '../../../shared/constants/domain';

/**
 * Explicit Authentication State Machine.
 * Every state transition must be validated here. Only verified authentication completion
 * events can transition a connection into 'authenticated'.
 */
const ALLOWED_TRANSITIONS: Record<AIAuthState, ReadonlySet<AIAuthState>> = {
  not_configured: new Set([
    'not_configured',
    'checking_runtime',
    'runtime_available',
    'not_signed_in',
    'auth_initiated',
    'verifying_auth',
    'authenticated',
    'usage_limit_reached',
    'auth_failed',
    'disconnected',
  ]),
  checking_runtime: new Set([
    'not_configured',
    'runtime_available',
    'not_signed_in',
    'authenticated',
    'usage_limit_reached',
    'auth_expired',
    'auth_failed',
  ]),
  runtime_available: new Set([
    'checking_runtime',
    'runtime_available',
    'not_signed_in',
    'auth_initiated',
    'verifying_auth',
    'authenticated',
    'usage_limit_reached',
    'auth_failed',
    'disconnected',
  ]),
  not_signed_in: new Set([
    'not_signed_in',
    'checking_runtime',
    'not_configured',
    'runtime_available',
    'auth_initiated',
    'verifying_auth',
    'authenticated',
    'usage_limit_reached',
    'auth_expired',
    'auth_failed',
    'disconnected',
  ]),
  auth_initiated: new Set([
    'waiting_for_browser_auth',
    'waiting_for_auth_code',
    'verifying_auth',
    'auth_failed',
    'cancelled',
    'not_signed_in',
    'not_configured',
  ]),
  waiting_for_browser_auth: new Set([
    'waiting_for_browser_auth',
    'waiting_for_auth_code',
    'verifying_auth',
    'auth_failed',
    'auth_expired',
    'cancelled',
    'not_signed_in',
  ]),
  waiting_for_auth_code: new Set([
    'waiting_for_auth_code',
    'verifying_auth',
    'auth_failed',
    'auth_expired',
    'cancelled',
    'not_signed_in',
  ]),
  verifying_auth: new Set([
    'authenticated',
    'usage_limit_reached',
    'auth_failed',
    'auth_expired',
    'not_signed_in',
    'cancelled',
  ]),
  authenticated: new Set([
    'authenticated',
    'checking_runtime',
    'verifying_auth',
    'auth_initiated',
    'usage_limit_reached',
    'auth_expired',
    'auth_failed',
    'not_signed_in',
    'disconnected',
  ]),
  usage_limit_reached: new Set([
    'usage_limit_reached',
    'authenticated',
    'checking_runtime',
    'verifying_auth',
    'auth_initiated',
    'auth_expired',
    'auth_failed',
    'disconnected',
  ]),
  auth_failed: new Set([
    'auth_failed',
    'checking_runtime',
    'not_configured',
    'runtime_available',
    'not_signed_in',
    'auth_initiated',
    'verifying_auth',
    'authenticated',
    'disconnected',
  ]),
  auth_expired: new Set([
    'auth_expired',
    'checking_runtime',
    'not_signed_in',
    'auth_initiated',
    'verifying_auth',
    'authenticated',
    'auth_failed',
    'disconnected',
  ]),
  cancelled: new Set([
    'cancelled',
    'checking_runtime',
    'not_signed_in',
    'runtime_available',
    'auth_initiated',
    'verifying_auth',
    'disconnected',
  ]),
  disconnected: new Set([
    'disconnected',
    'checking_runtime',
    'not_configured',
    'runtime_available',
    'not_signed_in',
    'auth_initiated',
    'verifying_auth',
    'authenticated',
  ]),
};

export function isPendingAuthState(state: AIAuthState): boolean {
  return (
    state === 'checking_runtime' ||
    state === 'auth_initiated' ||
    state === 'waiting_for_browser_auth' ||
    state === 'waiting_for_auth_code' ||
    state === 'verifying_auth'
  );
}

export function canTransitionAuthState(from: AIAuthState, to: AIAuthState): boolean {
  const allowed = ALLOWED_TRANSITIONS[from];
  return Boolean(allowed && allowed.has(to));
}

export function assertValidAuthTransition(from: AIAuthState, to: AIAuthState, context: string): void {
  if (!canTransitionAuthState(from, to)) {
    throw new Error(`Invalid authentication state transition (${context}): "${from}" -> "${to}"`);
  }
}

/**
 * Normalizes legacy persisted DB auth states from older builds into the strict 14-state machine.
 */
export function normalizePersistedAuthState(raw: string | null | undefined): AIAuthState {
  switch (raw) {
    case 'connected':
    case 'authenticated':
      return 'authenticated';
    case 'checking_installation':
    case 'checking_runtime':
      return 'checking_runtime';
    case 'installation_required':
    case 'not_configured':
      return 'not_configured';
    case 'waiting_for_verification':
    case 'waiting_for_auth_code':
      return 'waiting_for_auth_code';
    case 'verifying_account':
    case 'verifying_auth':
      return 'verifying_auth';
    case 'needs_attention':
    case 'auth_failed':
      return 'auth_failed';
    case 'runtime_available':
    case 'not_signed_in':
    case 'auth_initiated':
    case 'waiting_for_browser_auth':
    case 'auth_expired':
    case 'cancelled':
    case 'disconnected':
    case 'usage_limit_reached':
      return raw;
    default:
      return 'not_signed_in';
  }
}
