import crypto from 'node:crypto';
import type {
  SocialAccountHealthDetailsDTO,
  SocialConnectionHealthState,
  ZernioAccountDTO,
  ZernioProfileDTO,
} from '../../shared/types';
import { validateOutboundUrl } from '../security/url-guard';

export const ZERNIO_DEFAULT_API_BASE_URL = 'https://zernio.com/api/v1';

/**
 * Request Priority Order:
 * 1: Eligible customer message replies
 * 2: Incoming message & comment synchronization
 * 3: Conversation context retrieval
 * 4: Supported comment replies
 * 5: Account health checks
 * 6: Nonessential statistics & background refreshes
 */
export type ZernioRequestPriority = 1 | 2 | 3 | 4 | 5 | 6;

export interface ZernioRateLimitState {
  limitPerWindow: number;
  remaining: number;
  resetAt: string | null;
  cooldownUntil: string | null;
  cooldownSecondsRemaining: number;
  last429At: string | null;
  lastError: string | null;
  requestsThisSession: number;
}

export function verifyZernioWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!secret || !signatureHeader) return false;
  const cleanSig = signatureHeader.trim().replace(/^sha256=/i, '');
  const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  try {
    const a = Buffer.from(cleanSig, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export class ZernioApiError extends Error {
  constructor(
    message: string,
    public readonly code: 'AUTH_ERROR' | 'RATE_LIMITED' | 'NETWORK_ERROR' | 'API_ERROR',
    public readonly httpStatus?: number,
    public readonly retryAfterSeconds?: number,
    public readonly providerErrorCode?: string
  ) {
    super(message);
    this.name = 'ZernioApiError';
  }
}

export interface ZernioInboxResponseMeta {
  accountsQueried: number;
  accountsFailed: number;
  failedAccounts: Array<{ accountId?: string; platform?: string; error?: string; code?: string }>;
  accountsSkipped: Array<{ accountId?: string; platform?: string; reason?: string; code?: string }>;
  lastUpdated: string | null;
}

function parseInboxMeta(raw: unknown): ZernioInboxResponseMeta {
  const m = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    accountsQueried: typeof m.accountsQueried === 'number' ? m.accountsQueried : 0,
    accountsFailed: typeof m.accountsFailed === 'number' ? m.accountsFailed : 0,
    failedAccounts: Array.isArray(m.failedAccounts)
      ? (m.failedAccounts as ZernioInboxResponseMeta['failedAccounts'])
      : [],
    accountsSkipped: Array.isArray(m.accountsSkipped)
      ? (m.accountsSkipped as ZernioInboxResponseMeta['accountsSkipped'])
      : [],
    lastUpdated: typeof m.lastUpdated === 'string' ? m.lastUpdated : null,
  };
}

function normalizeStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((x) => {
        if (typeof x === 'string') return x.trim();
        if (x && typeof x === 'object' && typeof (x as Record<string, unknown>).message === 'string') {
          return String((x as Record<string, unknown>).message).trim();
        }
        return '';
      })
      .filter((s) => s.length > 0);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Classifies an account's connection health strictly from Zernio's official
 * `GET /v1/accounts/{accountId}/health` response — NEVER naively flagging short-lived
 * auto-refreshed access tokens (such as TikTok's 24-hour access token) as expiring soon!
 */
export function classifyZernioHealth(
  isActive: boolean,
  details: SocialAccountHealthDetailsDTO | null
): SocialConnectionHealthState {
  if (!isActive) return 'disconnected';
  if (!details) return 'unable_to_verify';

  const rawStatus = (details.rawStatus || '').toLowerCase();

  if (details.tokenValid === false || rawStatus === 'error' || rawStatus === 'expired' || rawStatus === 'invalid') {
    return 'reconnection_required';
  }
  if (rawStatus === 'disconnected' || rawStatus === 'inactive') {
    return 'disconnected';
  }
  if (details.missingPermissions.length > 0) {
    return 'missing_permissions';
  }
  if (details.needsRefresh) {
    return 'connected_refresh_required';
  }
  if (rawStatus === 'warning' || rawStatus === 'expiring_soon') {
    return 'expiring_soon';
  }
  if (rawStatus === 'healthy' || rawStatus === 'connected' || rawStatus === 'ok' || details.tokenValid === true) {
    return 'connected';
  }
  return 'unable_to_verify';
}

function parseProfile(raw: Record<string, unknown>): ZernioProfileDTO | null {
  const id = String(raw._id ?? raw.id ?? '').trim();
  if (!id) return null;
  return {
    id,
    name: String(raw.name ?? 'Default Profile'),
    description: typeof raw.description === 'string' ? raw.description : null,
    isDefault: Boolean(raw.isDefault ?? raw.is_default),
    color: typeof raw.color === 'string' ? raw.color : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
  };
}

function parseAccount(raw: Record<string, unknown>): ZernioAccountDTO | null {
  const id = String(raw._id ?? raw.id ?? '').trim();
  const platform = String(raw.platform ?? '').trim().toLowerCase();
  if (!id || !platform) return null;

  const profileRef = raw.profileId ?? raw.profile_id ?? raw.profile;
  const profileId =
    typeof profileRef === 'string'
      ? profileRef
      : profileRef && typeof profileRef === 'object'
        ? String((profileRef as Record<string, unknown>)._id ?? (profileRef as Record<string, unknown>).id ?? '') || null
        : null;

  const usernameRaw = raw.username ?? raw.handle ?? null;
  const username =
    typeof usernameRaw === 'string' && usernameRaw.trim()
      ? usernameRaw.trim().replace(/^@/, '')
      : null;

  const displayName =
    typeof raw.displayName === 'string' && raw.displayName.trim()
      ? raw.displayName.trim()
      : typeof raw.name === 'string' && raw.name.trim()
        ? raw.name.trim()
        : username;

  const picRaw =
    raw.profilePicture ??
    raw.profilePictureUrl ??
    raw.avatarUrl ??
    raw.avatar ??
    (raw.metadata && typeof raw.metadata === 'object'
      ? (raw.metadata as Record<string, unknown>).profilePicture ??
        (raw.metadata as Record<string, unknown>).avatarUrl
      : null);
  const profilePictureUrl =
    typeof picRaw === 'string' && /^https?:\/\//i.test(picRaw.trim()) ? picRaw.trim() : null;

  const isActive = raw.isActive !== undefined ? Boolean(raw.isActive) : raw.status !== 'disconnected';
  const expiresRaw = raw.tokenExpiresAt ?? raw.token_expires_at ?? raw.expiresAt ?? null;
  const tokenExpiresAt = typeof expiresRaw === 'string' && expiresRaw.trim() ? expiresRaw.trim() : null;

  const permissions = normalizeStringArray(
    raw.permissions ?? raw.grantedPermissions ?? raw.scopes ?? raw.capabilities
  );

  const meta = raw.metadata && typeof raw.metadata === 'object' ? (raw.metadata as Record<string, unknown>) : {};
  const profileData =
    meta.profileData && typeof meta.profileData === 'object'
      ? (meta.profileData as Record<string, unknown>)
      : {};
  const extraData =
    profileData.extraData && typeof profileData.extraData === 'object'
      ? (profileData.extraData as Record<string, unknown>)
      : {};

  // Parse actual account type (crucial for TikTok Personal vs Business Account verification!)
  const rawTikTokType = typeof raw.tiktokAccountType === 'string' ? raw.tiktokAccountType.trim().toLowerCase() : '';
  const rawExtraType = typeof extraData.accountType === 'string' ? extraData.accountType.trim().toLowerCase() : '';
  const isBusinessAccount =
    typeof extraData.isBusinessAccount === 'boolean'
      ? extraData.isBusinessAccount
      : rawTikTokType === 'business' || rawExtraType === 'business'
        ? true
        : rawTikTokType === 'personal' || rawExtraType === 'personal'
          ? false
          : null;

  let accountType: ZernioAccountDTO['accountType'] = 'unknown';
  if (rawTikTokType === 'business' || rawExtraType === 'business' || isBusinessAccount === true) {
    accountType = 'business';
  } else if (rawTikTokType === 'personal' || rawExtraType === 'personal' || isBusinessAccount === false) {
    accountType = 'personal';
  } else if (rawTikTokType === 'creator' || rawExtraType === 'creator') {
    accountType = 'creator';
  }

  const rawLane = String(raw.integrationLane ?? meta.apiFlavor ?? '').trim().toLowerCase();
  const integrationLane: ZernioAccountDTO['integrationLane'] =
    rawLane === 'business' ? 'business' : rawLane === 'developer' ? 'developer' : 'unknown';

  const platformUserId =
    typeof raw.platformUserId === 'string' && raw.platformUserId.trim()
      ? raw.platformUserId.trim()
      : typeof profileData.id === 'string' && profileData.id.trim()
        ? profileData.id.trim()
        : null;

  const profileUrl =
    typeof raw.profileUrl === 'string' && raw.profileUrl.trim()
      ? raw.profileUrl.trim()
      : typeof profileData.profileUrl === 'string' && profileData.profileUrl.trim()
        ? profileData.profileUrl.trim()
        : null;

  const instagramScopedId =
    typeof meta.instagramScopedId === 'string' && meta.instagramScopedId.trim()
      ? meta.instagramScopedId.trim()
      : typeof extraData.instagramScopedId === 'string' && extraData.instagramScopedId.trim()
        ? extraData.instagramScopedId.trim()
        : null;

  const tiktokCommentAuthorId =
    typeof meta.tiktokCommentAuthorId === 'string' && meta.tiktokCommentAuthorId.trim()
      ? meta.tiktokCommentAuthorId.trim()
      : null;

  const messagingRestriction =
    typeof raw.messagingRestriction === 'string' && raw.messagingRestriction.trim()
      ? raw.messagingRestriction.trim()
      : raw.messagingRestriction && typeof raw.messagingRestriction === 'object'
        ? JSON.stringify(raw.messagingRestriction)
        : null;

  return {
    id,
    profileId,
    platform,
    username,
    displayName,
    profilePictureUrl,
    isActive,
    health: isActive ? 'connected' : 'disconnected',
    healthDetails: null,
    tokenExpiresAt,
    grantedPermissions: permissions,
    accountType,
    integrationLane,
    platformUserId,
    profileUrl,
    instagramScopedId,
    tiktokCommentAuthorId,
    messagingRestriction,
    isBusinessAccount,
  };
}

function parseHealthResponse(raw: Record<string, unknown>): SocialAccountHealthDetailsDTO {
  const tokenObj = (raw.tokenStatus ?? raw.token_status ?? {}) as Record<string, unknown>;
  const permObj = (raw.permissions ?? {}) as Record<string, unknown>;

  const rawStatus =
    typeof raw.status === 'string' && raw.status.trim() ? raw.status.trim() : null;
  const tokenValid =
    typeof tokenObj.valid === 'boolean' ? tokenObj.valid : null;
  const tokenExpiresAt =
    typeof tokenObj.expiresAt === 'string' && tokenObj.expiresAt.trim()
      ? tokenObj.expiresAt.trim()
      : typeof tokenObj.expires_at === 'string' && tokenObj.expires_at.trim()
        ? tokenObj.expires_at.trim()
        : null;
  const tokenExpiresIn =
    typeof tokenObj.expiresIn === 'number' && Number.isFinite(tokenObj.expiresIn)
      ? tokenObj.expiresIn
      : typeof tokenObj.expires_in === 'number' && Number.isFinite(tokenObj.expires_in)
        ? tokenObj.expires_in
        : null;
  const needsRefresh = Boolean(tokenObj.needsRefresh ?? tokenObj.needs_refresh ?? raw.needsRefresh);

  const canPost =
    typeof permObj.canPost === 'boolean'
      ? permObj.canPost
      : typeof permObj.can_post === 'boolean'
        ? permObj.can_post
        : null;
  const canFetchAnalytics =
    typeof permObj.canFetchAnalytics === 'boolean'
      ? permObj.canFetchAnalytics
      : typeof permObj.can_fetch_analytics === 'boolean'
        ? permObj.can_fetch_analytics
        : null;

  const missingPermissions = normalizeStringArray(
    permObj.missingRequired ?? permObj.missing_required ?? permObj.missing
  );
  const issues = normalizeStringArray(raw.issues);
  const recommendations = normalizeStringArray(raw.recommendations);

  const integrationLane =
    typeof raw.integrationLane === 'string' && raw.integrationLane.trim()
      ? raw.integrationLane.trim().toLowerCase()
      : null;

  const messagingRestriction =
    typeof raw.messagingRestriction === 'string' && raw.messagingRestriction.trim()
      ? raw.messagingRestriction.trim()
      : raw.messagingRestriction && typeof raw.messagingRestriction === 'object'
        ? JSON.stringify(raw.messagingRestriction)
        : null;

  const inboundRaw =
    raw.inboundActivity && typeof raw.inboundActivity === 'object'
      ? (raw.inboundActivity as Record<string, unknown>)
      : null;
  const inboundActivity = inboundRaw
    ? {
        firstMessageAt: typeof inboundRaw.firstMessageAt === 'string' ? inboundRaw.firstMessageAt : null,
        lastMessageAt: typeof inboundRaw.lastMessageAt === 'string' ? inboundRaw.lastMessageAt : null,
        firstCommentAt: typeof inboundRaw.firstCommentAt === 'string' ? inboundRaw.firstCommentAt : null,
        lastCommentAt: typeof inboundRaw.lastCommentAt === 'string' ? inboundRaw.lastCommentAt : null,
      }
    : null;

  return {
    rawStatus,
    tokenValid,
    tokenExpiresAt,
    tokenExpiresIn,
    needsRefresh,
    canPost,
    canFetchAnalytics,
    missingPermissions,
    issues,
    recommendations,
    checkedAt: new Date().toISOString(),
    integrationLane,
    messagingRestriction,
    inboundActivity,
  };
}

/**
 * Safely fetches a remote social avatar URL in the main process (no Referer, strict size & MIME cap)
 * and encodes it as a `data:<mime>;base64,...` URI so it loads cleanly under strict `img-src 'self' data:`
 * CSP and remains available even after short-lived CDN signed URLs expire.
 */
export async function fetchSafeAvatarDataUrl(
  rawUrl: string | null | undefined,
  allowLocalhost = false
): Promise<string | null> {
  if (!rawUrl || !rawUrl.trim()) return null;
  if (rawUrl.startsWith('data:image/')) return rawUrl;

  const guard = validateOutboundUrl(rawUrl, { allowLocalhost });
  if (!guard.valid || !guard.normalizedUrl) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(guard.normalizedUrl, {
      method: 'GET',
      referrerPolicy: 'no-referrer',
      headers: {
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!contentType.startsWith('image/') || contentType === 'image/svg+xml') {
      return null;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > 256 * 1024) {
      return null;
    }
    return `data:${contentType};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Official Zernio REST API v1 client (https://docs.zernio.com/, https://zernio.com/api/v1).
 * Supports read-only profile/account discovery, live `GET /v1/accounts/{accountId}/health`
 * verification, and official browser OAuth URL generation.
 */
export class ZernioClient {
  private readonly baseUrl: string;
  private readonly inFlightGets = new Map<string, Promise<unknown>>();
  private readonly lastInboxMeta = new Map<string, ZernioInboxResponseMeta>();
  private activeRequests = 0;
  private readonly maxConcurrent = 2;
  private readonly waitQueue: Array<{ priority: ZernioRequestPriority; resolve: () => void }> = [];
  private rateLimit: ZernioRateLimitState = {
    limitPerWindow: 60,
    remaining: 60,
    resetAt: null,
    cooldownUntil: null,
    cooldownSecondsRemaining: 0,
    last429At: null,
    lastError: null,
    requestsThisSession: 0,
  };
  private onRateLimitChange?: (state: ZernioRateLimitState) => void;

  constructor(baseUrl = ZERNIO_DEFAULT_API_BASE_URL, private readonly timeoutMs = 15_000) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  setRateLimitListener(listener: (state: ZernioRateLimitState) => void): void {
    this.onRateLimitChange = listener;
  }

  hydrateRateLimitState(persisted: Partial<ZernioRateLimitState>): void {
    if (persisted.limitPerWindow && persisted.limitPerWindow > 0) {
      this.rateLimit.limitPerWindow = persisted.limitPerWindow;
    }
    if (typeof persisted.remaining === 'number' && persisted.remaining >= 0) {
      this.rateLimit.remaining = persisted.remaining;
    }
    if (persisted.resetAt !== undefined) this.rateLimit.resetAt = persisted.resetAt;
    if (persisted.cooldownUntil !== undefined) this.rateLimit.cooldownUntil = persisted.cooldownUntil;
    if (persisted.last429At !== undefined) this.rateLimit.last429At = persisted.last429At;
    if (persisted.lastError !== undefined) this.rateLimit.lastError = persisted.lastError;
    if (typeof persisted.requestsThisSession === 'number') {
      this.rateLimit.requestsThisSession = persisted.requestsThisSession;
    }
  }

  getRateLimitState(): ZernioRateLimitState {
    const now = Date.now();
    const cdMs = this.rateLimit.cooldownUntil ? Date.parse(this.rateLimit.cooldownUntil) : 0;
    const cooldownSecondsRemaining = cdMs > now ? Math.ceil((cdMs - now) / 1000) : 0;
    return {
      ...this.rateLimit,
      cooldownSecondsRemaining,
      cooldownUntil: cooldownSecondsRemaining > 0 ? this.rateLimit.cooldownUntil : null,
    };
  }

  private async acquireSlot(priority: ZernioRequestPriority): Promise<void> {
    if (this.activeRequests < this.maxConcurrent) {
      this.activeRequests += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waitQueue.push({ priority, resolve });
      this.waitQueue.sort((a, b) => a.priority - b.priority);
    });
    this.activeRequests += 1;
  }

  private releaseSlot(): void {
    this.activeRequests = Math.max(0, this.activeRequests - 1);
    const next = this.waitQueue.shift();
    if (next) next.resolve();
  }

  private updateHeadersFromResponse(headers: Headers, status: number, errMsg?: string): void {
    const limitRaw = headers.get('x-ratelimit-limit');
    const remRaw = headers.get('x-ratelimit-remaining');
    const resetRaw = headers.get('x-ratelimit-reset');
    const retryRaw = headers.get('retry-after');

    if (limitRaw && Number.isFinite(Number(limitRaw))) {
      this.rateLimit.limitPerWindow = Number(limitRaw);
    }
    if (remRaw && Number.isFinite(Number(remRaw))) {
      this.rateLimit.remaining = Number(remRaw);
    }
    if (resetRaw && Number.isFinite(Number(resetRaw))) {
      const n = Number(resetRaw);
      // Unix seconds vs relative seconds
      const resetMs = n > 1_700_000_000 ? n * 1000 : Date.now() + n * 1000;
      this.rateLimit.resetAt = new Date(resetMs).toISOString();
    }

    if (status === 429) {
      const retrySec =
        retryRaw && Number.isFinite(Number(retryRaw))
          ? Math.max(5, Math.ceil(Number(retryRaw)))
          : 60;
      this.rateLimit.remaining = 0;
      this.rateLimit.last429At = new Date().toISOString();
      this.rateLimit.cooldownUntil = new Date(Date.now() + retrySec * 1000).toISOString();
      this.rateLimit.lastError = errMsg || `Rate limit exceeded. Retry after ${retrySec}s.`;
    } else if (status >= 200 && status < 300) {
      if (this.rateLimit.cooldownUntil && Date.parse(this.rateLimit.cooldownUntil) <= Date.now()) {
        this.rateLimit.cooldownUntil = null;
        this.rateLimit.lastError = null;
      }
    }
    this.onRateLimitChange?.(this.getRateLimitState());
  }

  private assertNotInCooldown(priority: ZernioRequestPriority): void {
    const st = this.getRateLimitState();
    if (st.cooldownSecondsRemaining > 0) {
      throw new ZernioApiError(
        `Zernio cooldown active (${st.cooldownSecondsRemaining}s remaining). Priority ${priority} request queued/deferred.`,
        'RATE_LIMITED',
        429,
        st.cooldownSecondsRemaining
      );
    }
    // Reserve last 3 requests of window for Priority 1-2 customer replies & urgent sync
    if (st.remaining <= 3 && priority > 2) {
      const waitSec = st.resetAt ? Math.max(5, Math.ceil((Date.parse(st.resetAt) - Date.now()) / 1000)) : 20;
      throw new ZernioApiError(
        `Preserving remaining Zernio quota (${st.remaining}/${st.limitPerWindow}) for customer replies.`,
        'RATE_LIMITED',
        429,
        waitSec
      );
    }
  }

  private async requestJson<T>(
    apiKey: string,
    endpointPath: string,
    query?: Record<string, string | undefined>,
    priority: ZernioRequestPriority = 3
  ): Promise<T> {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      throw new ZernioApiError('Zernio API key is required.', 'AUTH_ERROR', 401);
    }

    this.assertNotInCooldown(priority);

    const url = new URL(`${this.baseUrl}${endpointPath}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v.trim() !== '') {
          url.searchParams.set(k, v.trim());
        }
      }
    }
    const cacheKey = url.toString();
    const existing = this.inFlightGets.get(cacheKey);
    if (existing) {
      return existing as Promise<T>;
    }

    const exec = (async (): Promise<T> => {
      await this.acquireSlot(priority);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        this.rateLimit.requestsThisSession += 1;
        const res = await fetch(cacheKey, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${trimmedKey}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        });

        const bodyText = await res.text();
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : null;
        } catch {
          parsed = null;
        }

        const errMsg =
          (parsed?.error && typeof parsed.error === 'object'
            ? String((parsed.error as Record<string, unknown>).message ?? '')
            : typeof parsed?.error === 'string'
              ? parsed.error
              : typeof parsed?.message === 'string'
                ? parsed.message
                : '') || `Zernio API returned HTTP ${res.status}`;

        const errCode =
          typeof parsed?.code === 'string'
            ? parsed.code
            : parsed?.error && typeof parsed.error === 'object' && typeof (parsed.error as Record<string, unknown>).code === 'string'
              ? String((parsed.error as Record<string, unknown>).code)
              : undefined;

        this.updateHeadersFromResponse(res.headers, res.status, res.ok ? undefined : errMsg);

        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            throw new ZernioApiError(
              `Zernio rejected your API key (${res.status}): ${errMsg}`,
              'AUTH_ERROR',
              res.status,
              undefined,
              errCode
            );
          }
          if (res.status === 429) {
            const retryRaw = res.headers.get('retry-after');
            const retrySec = retryRaw && Number.isFinite(Number(retryRaw)) ? Number(retryRaw) : 60;
            throw new ZernioApiError(
              `Zernio rate limit reached (429): ${errMsg}`,
              'RATE_LIMITED',
              429,
              retrySec,
              errCode
            );
          }
          throw new ZernioApiError(errMsg, 'API_ERROR', res.status, undefined, errCode);
        }

        return (parsed ?? {}) as T;
      } catch (err) {
        if (err instanceof ZernioApiError) throw err;
        throw new ZernioApiError(
          `Could not reach Zernio API: ${err instanceof Error ? err.message : 'network error'}`,
          'NETWORK_ERROR'
        );
      } finally {
        clearTimeout(timer);
        this.releaseSlot();
      }
    })().finally(() => {
      this.inFlightGets.delete(cacheKey);
    });

    this.inFlightGets.set(cacheKey, exec);
    return exec;
  }

  async listProfiles(apiKey: string): Promise<ZernioProfileDTO[]> {
    const raw = await this.requestJson<unknown>(apiKey, '/profiles');
    const arr = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).profiles)
        ? ((raw as Record<string, unknown>).profiles as unknown[])
        : raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).data)
          ? ((raw as Record<string, unknown>).data as unknown[])
          : [];
    return arr
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map(parseProfile)
      .filter((p): p is ZernioProfileDTO => p !== null);
  }

  async listAccounts(apiKey: string, profileId?: string): Promise<ZernioAccountDTO[]> {
    const raw = await this.requestJson<unknown>(apiKey, '/accounts', {
      profileId,
    });
    const arr = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).accounts)
        ? ((raw as Record<string, unknown>).accounts as unknown[])
        : raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).data)
          ? ((raw as Record<string, unknown>).data as unknown[])
          : [];
    return arr
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map(parseAccount)
      .filter((a): a is ZernioAccountDTO => a !== null);
  }

  async getAccountHealth(apiKey: string, accountId: string): Promise<SocialAccountHealthDetailsDTO> {
    const raw = await this.requestJson<Record<string, unknown>>(
      apiKey,
      `/accounts/${encodeURIComponent(accountId)}/health`
    );
    return parseHealthResponse(raw);
  }

  async verifyApiKey(apiKey: string): Promise<{
    profiles: ZernioProfileDTO[];
    accounts: ZernioAccountDTO[];
  }> {
    const [profiles, rawAccounts] = await Promise.all([
      this.listProfiles(apiKey),
      this.listAccounts(apiKey),
    ]);

    const allowLocalhostAvatars = /^http:\/\/(127\.0\.0\.1|localhost)/i.test(this.baseUrl);

    // Enrich each account with official GET /v1/accounts/{accountId}/health and cached avatar
    const accounts = await Promise.all(
      rawAccounts.map(async (acc): Promise<ZernioAccountDTO> => {
        let healthDetails: SocialAccountHealthDetailsDTO | null = null;
        let health: SocialConnectionHealthState = acc.isActive ? 'unable_to_verify' : 'disconnected';
        try {
          healthDetails = await this.getAccountHealth(apiKey, acc.id);
          health = classifyZernioHealth(acc.isActive, healthDetails);
        } catch (err) {
          // If health endpoint returns 401/403 for the API key itself, let outer verify fail
          if (err instanceof ZernioApiError && err.code === 'AUTH_ERROR') {
            throw err;
          }
          health = acc.isActive ? 'unable_to_verify' : 'disconnected';
        }

        const cachedAvatar = await fetchSafeAvatarDataUrl(
          acc.profilePictureUrl,
          allowLocalhostAvatars
        );

        return {
          ...acc,
          profilePictureUrl: cachedAvatar,
          health,
          healthDetails,
          tokenExpiresAt: healthDetails?.tokenExpiresAt ?? acc.tokenExpiresAt,
        };
      })
    );

    return { profiles, accounts };
  }

  private async postJson<T>(
    apiKey: string,
    endpointPath: string,
    body: Record<string, unknown>,
    query?: Record<string, string | undefined>,
    priority: ZernioRequestPriority = 1
  ): Promise<T> {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      throw new ZernioApiError('Zernio API key is required.', 'AUTH_ERROR', 401);
    }
    this.assertNotInCooldown(priority);
    const url = new URL(`${this.baseUrl}${endpointPath}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v.trim() !== '') {
          url.searchParams.set(k, v.trim());
        }
      }
    }
    await this.acquireSlot(priority);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      this.rateLimit.requestsThisSession += 1;
      const res = await fetch(url.toString(), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${trimmedKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const bodyText = await res.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : null;
      } catch {
        parsed = null;
      }
      const errMsg =
        (parsed?.error && typeof parsed.error === 'object'
          ? String((parsed.error as Record<string, unknown>).message ?? '')
          : typeof parsed?.error === 'string'
            ? parsed.error
            : typeof parsed?.message === 'string'
              ? parsed.message
              : '') || `Zernio API returned HTTP ${res.status}`;
      this.updateHeadersFromResponse(res.headers, res.status, res.ok ? undefined : errMsg);
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          throw new ZernioApiError(`Zernio permission or auth error (${res.status}): ${errMsg}`, 'AUTH_ERROR', res.status);
        }
        if (res.status === 429) {
          const retryRaw = res.headers.get('retry-after');
          const retrySec = retryRaw && Number.isFinite(Number(retryRaw)) ? Number(retryRaw) : 60;
          throw new ZernioApiError(`Zernio rate limit reached (429): ${errMsg}`, 'RATE_LIMITED', 429, retrySec);
        }
        throw new ZernioApiError(errMsg, 'API_ERROR', res.status);
      }
      return (parsed ?? {}) as T;
    } catch (err) {
      if (err instanceof ZernioApiError) throw err;
      throw new ZernioApiError(
        `Could not reach Zernio API: ${err instanceof Error ? err.message : String(err)}`,
        'NETWORK_ERROR'
      );
    } finally {
      clearTimeout(timer);
      this.releaseSlot();
    }
  }

  getLastInboxMeta(kind: 'conversations' | 'comments', platform?: string): ZernioInboxResponseMeta | null {
    return this.lastInboxMeta.get(`${kind}:${platform ?? 'all'}`) ?? null;
  }

  async listInboxConversationsWithMeta(
    apiKey: string,
    query: { profileId?: string; accountId?: string; platform?: string; limit?: number; cursor?: string } = {}
  ): Promise<{
    items: Array<Record<string, unknown>>;
    meta: ZernioInboxResponseMeta;
    pagination: { hasMore: boolean; nextCursor: string | null };
  }> {
    const raw = await this.requestJson<Record<string, unknown>>(
      apiKey,
      '/inbox/conversations',
      {
        profileId: query.profileId,
        accountId: query.accountId,
        platform: query.platform,
        limit: query.limit ? String(query.limit) : undefined,
        cursor: query.cursor,
      },
      2
    );
    const list = (raw.conversations ?? raw.data ?? raw.items ?? []) as unknown[];
    const items = Array.isArray(list)
      ? list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      : [];
    const pag = raw.pagination && typeof raw.pagination === 'object' ? (raw.pagination as Record<string, unknown>) : {};
    const meta = parseInboxMeta(raw.meta);
    this.lastInboxMeta.set(`conversations:${query.platform ?? 'all'}`, meta);
    return {
      items,
      meta,
      pagination: {
        hasMore: Boolean(pag.hasMore),
        nextCursor: typeof pag.nextCursor === 'string' ? pag.nextCursor : null,
      },
    };
  }

  async listInboxConversations(
    apiKey: string,
    query: { profileId?: string; accountId?: string; platform?: string; limit?: number } = {}
  ): Promise<Array<Record<string, unknown>>> {
    const res = await this.listInboxConversationsWithMeta(apiKey, query);
    return res.items;
  }

  async getConversationDetail(
    apiKey: string,
    conversationId: string,
    accountId: string
  ): Promise<Record<string, unknown> | null> {
    const raw = await this.requestJson<Record<string, unknown>>(
      apiKey,
      `/inbox/conversations/${encodeURIComponent(conversationId)}`,
      { accountId },
      3
    );
    const data = raw.data ?? raw.conversation ?? raw;
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  }

  async getConversationMessages(
    apiKey: string,
    conversationId: string,
    accountId: string
  ): Promise<Array<Record<string, unknown>>> {
    const raw = await this.requestJson<Record<string, unknown>>(
      apiKey,
      `/inbox/conversations/${encodeURIComponent(conversationId)}/messages`,
      { accountId },
      3
    );
    const list = (raw.messages ?? raw.data ?? raw.items ?? []) as unknown[];
    return Array.isArray(list) ? list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')) : [];
  }

  async sendConversationMessage(
    apiKey: string,
    conversationId: string,
    input: { accountId: string; message: string }
  ): Promise<Record<string, unknown>> {
    return this.postJson<Record<string, unknown>>(
      apiKey,
      `/inbox/conversations/${encodeURIComponent(conversationId)}/messages`,
      { accountId: input.accountId, message: input.message },
      undefined,
      1
    );
  }

  async listInboxCommentedPostsWithMeta(
    apiKey: string,
    query: { profileId?: string; accountId?: string; platform?: string; limit?: number } = {}
  ): Promise<{
    items: Array<Record<string, unknown>>;
    meta: ZernioInboxResponseMeta;
  }> {
    const raw = await this.requestJson<Record<string, unknown>>(
      apiKey,
      '/inbox/comments',
      {
        profileId: query.profileId,
        accountId: query.accountId,
        platform: query.platform,
        limit: query.limit ? String(query.limit) : undefined,
      },
      2
    );
    const list = (raw.posts ?? raw.comments ?? raw.data ?? raw.items ?? []) as unknown[];
    const items = Array.isArray(list)
      ? list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      : [];
    const meta = parseInboxMeta(raw.meta);
    this.lastInboxMeta.set(`comments:${query.platform ?? 'all'}`, meta);
    return { items, meta };
  }

  async listInboxCommentedPosts(
    apiKey: string,
    query: { profileId?: string; accountId?: string; platform?: string; limit?: number } = {}
  ): Promise<Array<Record<string, unknown>>> {
    const res = await this.listInboxCommentedPostsWithMeta(apiKey, query);
    return res.items;
  }

  async getPostComments(
    apiKey: string,
    postId: string,
    accountId: string
  ): Promise<Array<Record<string, unknown>>> {
    const raw = await this.requestJson<Record<string, unknown>>(
      apiKey,
      `/inbox/comments/${encodeURIComponent(postId)}`,
      { accountId },
      3
    );
    const list = (raw.comments ?? raw.data ?? raw.items ?? []) as unknown[];
    return Array.isArray(list) ? list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')) : [];
  }

  async replyToPostComment(
    apiKey: string,
    postId: string,
    input: { accountId: string; message: string; commentId?: string }
  ): Promise<Record<string, unknown>> {
    return this.postJson<Record<string, unknown>>(
      apiKey,
      `/inbox/comments/${encodeURIComponent(postId)}`,
      {
        accountId: input.accountId,
        message: input.message,
        ...(input.commentId ? { commentId: input.commentId } : {}),
      },
      undefined,
      4
    );
  }

  async registerWebhookSettings(
    apiKey: string,
    input: { url: string; events: string[]; secret?: string }
  ): Promise<Record<string, unknown>> {
    return this.postJson<Record<string, unknown>>(
      apiKey,
      '/webhooks/settings',
      {
        url: input.url,
        events: input.events,
        ...(input.secret ? { secret: input.secret } : {}),
      },
      undefined,
      6
    );
  }

  async getWebhookSettings(apiKey: string): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>(apiKey, '/webhooks/settings', undefined, 6);
  }

  async getConnectUrl(
    apiKey: string,
    input: {
      platform: string;
      profileId: string;
      redirectUrl?: string;
      reconnectAccountId?: string;
    }
  ): Promise<{ authUrl: string }> {
    const safePlatform = input.platform.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!safePlatform) {
      throw new ZernioApiError('Invalid social platform for OAuth connect.', 'API_ERROR', 400);
    }
    const raw = await this.requestJson<Record<string, unknown>>(
      apiKey,
      `/connect/${encodeURIComponent(safePlatform)}`,
      {
        profileId: input.profileId,
        redirect_url: input.redirectUrl,
        reconnectAccountId: input.reconnectAccountId,
      }
    );

    const authUrl = String(raw.authUrl ?? raw.url ?? '').trim();
    if (!authUrl) {
      throw new ZernioApiError('Zernio did not return an OAuth authorization URL.', 'API_ERROR');
    }
    const guard = validateOutboundUrl(authUrl, { allowLocalhost: false });
    if (!guard.valid || !guard.normalizedUrl) {
      throw new ZernioApiError(`Blocked unsafe OAuth URL returned by Zernio: ${guard.reason}`, 'API_ERROR');
    }
    return { authUrl: guard.normalizedUrl };
  }
}
