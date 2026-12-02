import crypto from 'node:crypto';

/**
 * Minimal Meta permissions required for SocialScout's implemented Instagram features
 * via Instagram API with Unified Login (Facebook Login for Business).
 * Optional advertising permissions (ads_management, ads_read) are intentionally excluded.
 */
export const META_INSTAGRAM_REQUIRED_PERMISSIONS = [
  'instagram_basic',
  'instagram_content_publish',
  'instagram_manage_comments',
  'instagram_manage_messages',
  'instagram_manage_insights',
] as const;

export type MetaInstagramPermission = (typeof META_INSTAGRAM_REQUIRED_PERMISSIONS)[number];

export interface MetaInstagramConfig {
  configured: boolean;
  missingKeys: string[];
  appId: string;
  appSecret: string;
  loginConfigId: string;
  redirectUri: string;
  webhookVerifyToken: string;
  tokenEncryptionKey: string;
  graphApiVersion: string;
  workspaceId: string;
  publicContentAccessApproved: boolean;
}

export function loadMetaInstagramConfig(
  env: Record<string, string | undefined> = process.env
): MetaInstagramConfig {
  const appId = (env.META_APP_ID ?? '').trim();
  const appSecret = (env.META_APP_SECRET ?? '').trim();
  const loginConfigId = (env.META_INSTAGRAM_LOGIN_CONFIG_ID ?? env.META_CONFIG_ID ?? '').trim();
  const publicHostname = (env.META_PUBLIC_HOSTNAME ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const redirectUri = (
    env.META_INSTAGRAM_REDIRECT_URI ??
    env.META_REDIRECT_URI ??
    (publicHostname ? `https://${publicHostname}/api/auth/meta/instagram/callback` : '')
  ).trim();
  const webhookVerifyToken = (env.META_WEBHOOK_VERIFY_TOKEN ?? '').trim();
  const tokenEncryptionKey = (env.META_TOKEN_ENCRYPTION_KEY ?? '').trim();
  const graphApiVersion = (env.META_GRAPH_API_VERSION ?? env.META_API_VERSION ?? 'v22.0').trim() || 'v22.0';
  const workspaceId = (env.META_INSTAGRAM_WORKSPACE_ID ?? 'default').trim() || 'default';
  const publicContentAccessApproved = (env.META_INSTAGRAM_PUBLIC_CONTENT_ACCESS ?? '').trim().toLowerCase() === 'true';

  const missingKeys: string[] = [];
  if (!appId) missingKeys.push('META_APP_ID');
  if (!appSecret) missingKeys.push('META_APP_SECRET');
  if (!loginConfigId) missingKeys.push('META_INSTAGRAM_LOGIN_CONFIG_ID');
  if (!redirectUri) {
    missingKeys.push('META_INSTAGRAM_REDIRECT_URI');
  } else if (!/^https:\/\/.+/i.test(redirectUri)) {
    missingKeys.push('META_INSTAGRAM_REDIRECT_URI (must be HTTPS)');
  }
  if (!webhookVerifyToken) missingKeys.push('META_WEBHOOK_VERIFY_TOKEN');
  if (!tokenEncryptionKey) missingKeys.push('META_TOKEN_ENCRYPTION_KEY');

  return {
    configured: missingKeys.length === 0,
    missingKeys,
    appId,
    appSecret,
    loginConfigId,
    redirectUri,
    webhookVerifyToken,
    tokenEncryptionKey,
    graphApiVersion,
    workspaceId,
    publicContentAccessApproved,
  };
}

function deriveAes256Key(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  try {
    const b64 = Buffer.from(trimmed, 'base64');
    if (b64.length === 32) return b64;
  } catch {
    // fall through to SHA-256 derivation
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

/**
 * Encrypts a Meta Business Integration System User Access Token server-side using AES-256-GCM.
 */
export function encryptMetaToken(plaintext: string, keyMaterial: string): string {
  if (!keyMaterial || !keyMaterial.trim()) {
    throw new Error('META_TOKEN_ENCRYPTION_KEY is required to encrypt Meta access tokens.');
  }
  const key = deriveAes256Key(keyMaterial);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptMetaToken(ciphertext: string, keyMaterial: string): string {
  if (!keyMaterial || !keyMaterial.trim()) {
    throw new Error('META_TOKEN_ENCRYPTION_KEY is required to decrypt Meta access tokens.');
  }
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Unsupported encrypted Meta token format.');
  }
  const key = deriveAes256Key(keyMaterial);
  const iv = Buffer.from(parts[1], 'hex');
  const authTag = Buffer.from(parts[2], 'hex');
  const data = Buffer.from(parts[3], 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

/**
 * Verifies Meta's X-Hub-Signature-256 header against the exact raw UTF-8 request body.
 */
export function verifyMetaWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader: string | undefined,
  appSecret: string
): boolean {
  if (!signatureHeader || !appSecret) return false;
  const trimmed = signatureHeader.trim();
  if (!trimmed.startsWith('sha256=')) return false;
  const providedHex = trimmed.slice('sha256='.length).trim();
  if (!/^[0-9a-fA-F]{64}$/.test(providedHex)) return false;

  const expectedHex = crypto
    .createHmac('sha256', appSecret)
    .update(rawBody)
    .digest('hex');

  const a = Buffer.from(providedHex, 'hex');
  const b = Buffer.from(expectedHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export class MetaGraphApiError extends Error {
  readonly httpStatus: number;
  readonly metaCode: number | null;
  readonly metaSubcode: number | null;
  readonly metaType: string | null;
  readonly isAuthError: boolean;
  readonly isRateLimit: boolean;
  readonly isTransient: boolean;
  readonly isTimeout: boolean;

  constructor(params: {
    message: string;
    httpStatus: number;
    metaCode?: number | null;
    metaSubcode?: number | null;
    metaType?: string | null;
    isTimeout?: boolean;
  }) {
    super(params.message);
    this.name = 'MetaGraphApiError';
    this.httpStatus = params.httpStatus;
    this.metaCode = params.metaCode ?? null;
    this.metaSubcode = params.metaSubcode ?? null;
    this.metaType = params.metaType ?? null;
    this.isTimeout = Boolean(params.isTimeout);
    this.isAuthError =
      params.httpStatus === 401 ||
      this.metaCode === 190 ||
      this.metaCode === 10 ||
      this.metaCode === 200 ||
      this.metaCode === 102;
    this.isRateLimit =
      params.httpStatus === 429 ||
      this.metaCode === 4 ||
      this.metaCode === 17 ||
      this.metaCode === 32 ||
      this.metaCode === 613;
    this.isTransient = this.isTimeout || this.isRateLimit || params.httpStatus >= 500 || params.httpStatus === 0;
  }
}

export interface MetaAuthorizedInstagramAccount {
  metaBusinessId: string;
  metaBusinessName: string | null;
  instagramAccountId: string;
  username: string | null;
  displayName: string | null;
  profilePictureUrl: string | null;
  accountType: 'business' | 'creator' | 'unknown';
}

export interface MetaDebugTokenResult {
  isValid: boolean;
  scopes: string[];
  granularTargetIds: string[];
  expiresAt: number | null;
  userId: string | null;
}

export interface MetaInstagramClientOptions {
  graphBaseUrl?: string;
  oauthDialogBaseUrl?: string;
  graphApiVersion?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_APP_RATE_LIMIT_COOLDOWN_MS = 5 * 60_000;

function retryAfterMs(value: string | null, now: number): number {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now) : 0;
}

/**
 * Official Meta Instagram API with Unified Login (graph.facebook.com) HTTP client.
 * - Uses Business Integration System User Access Tokens via Authorization Bearer header
 *   so access tokens never appear in URLs or server access logs.
 * - Implements exponential backoff for transient GET failures & Meta rate limits.
 * - Never retries ambiguous write timeouts blindly (callers reconcile first).
 */
export class MetaInstagramGraphClient {
  private readonly graphBaseUrl: string;
  private readonly oauthDialogBaseUrl: string;
  private readonly graphApiVersion: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private appRateLimitedUntil = 0;

  constructor(options: MetaInstagramClientOptions = {}) {
    this.graphBaseUrl = (options.graphBaseUrl ?? 'https://graph.facebook.com').replace(/\/+$/, '');
    this.oauthDialogBaseUrl = (options.oauthDialogBaseUrl ?? 'https://www.facebook.com').replace(/\/+$/, '');
    this.graphApiVersion = options.graphApiVersion ?? 'v22.0';
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  buildUnifiedLoginUrl(params: {
    appId: string;
    configId: string;
    redirectUri: string;
    state: string;
  }): string {
    const qs = new URLSearchParams({
      client_id: params.appId,
      config_id: params.configId,
      redirect_uri: params.redirectUri,
      response_type: 'code',
      override_default_response_type: 'true',
      state: params.state,
    });
    return `${this.oauthDialogBaseUrl}/${this.graphApiVersion}/dialog/oauth?${qs.toString()}`;
  }

  private async requestJson<T>(
    method: 'GET' | 'POST' | 'DELETE',
    endpointPath: string,
    options: {
      accessToken?: string;
      query?: Record<string, string | undefined>;
      body?: Record<string, unknown>;
      retryOnTransient?: boolean;
      maxRetries?: number;
    } = {}
  ): Promise<T> {
    const cleanPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
    const url = new URL(`${this.graphBaseUrl}/${this.graphApiVersion}${cleanPath}`);
    if (options.query) {
      for (const [k, v] of Object.entries(options.query)) {
        if (v !== undefined && v !== '') url.searchParams.set(k, v);
      }
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (options.accessToken) {
      headers.Authorization = `Bearer ${options.accessToken}`;
    }
    let bodyStr: string | undefined;
    if (options.body && method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      bodyStr = JSON.stringify(options.body);
    }

    const maxRetries = options.retryOnTransient ? (options.maxRetries ?? 2) : 0;
    let attempt = 0;

    while (true) {
      const remainingMs = this.appRateLimitedUntil - Date.now();
      if (remainingMs > 0) {
        throw new MetaGraphApiError({
          message: `Meta application request limit reached. Sync can retry in ${Math.ceil(remainingMs / 60_000)} min.`,
          httpStatus: 429,
          metaCode: 4,
        });
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(url.toString(), {
          method,
          headers,
          body: bodyStr,
          signal: controller.signal,
        });
        const text = await res.text();
        let parsed: Record<string, unknown> = {};
        if (text) {
          try {
            parsed = JSON.parse(text) as Record<string, unknown>;
          } catch {
            parsed = { raw: text };
          }
        }

        if (!res.ok || parsed.error) {
          const errObj = (parsed.error && typeof parsed.error === 'object' ? parsed.error : {}) as Record<
            string,
            unknown
          >;
          const apiErr = new MetaGraphApiError({
            message: String(errObj.message ?? `Meta Graph API HTTP ${res.status}`),
            httpStatus: res.status,
            metaCode: typeof errObj.code === 'number' ? errObj.code : null,
            metaSubcode: typeof errObj.error_subcode === 'number' ? errObj.error_subcode : null,
            metaType: typeof errObj.type === 'string' ? errObj.type : null,
          });
          if (apiErr.metaCode === 4) {
            const now = Date.now();
            this.appRateLimitedUntil = Math.max(
              this.appRateLimitedUntil,
              now + Math.max(DEFAULT_APP_RATE_LIMIT_COOLDOWN_MS, retryAfterMs(res.headers.get('Retry-After'), now))
            );
          }
          if (apiErr.isTransient && !apiErr.isRateLimit && attempt < maxRetries) {
            attempt += 1;
            const backoffMs = Math.min(4000, 350 * 2 ** attempt);
            await new Promise((r) => setTimeout(r, backoffMs));
            continue;
          }
          throw apiErr;
        }

        return parsed as T;
      } catch (err) {
        if (err instanceof MetaGraphApiError) throw err;
        const isAbort = err instanceof Error && (err.name === 'AbortError' || /timeout|aborted/i.test(err.message));
        const wrapped = new MetaGraphApiError({
          message: isAbort
            ? `Meta Graph API request timed out after ${this.timeoutMs}ms`
            : err instanceof Error
              ? err.message
              : String(err),
          httpStatus: 0,
          isTimeout: isAbort,
        });
        if (wrapped.isTransient && attempt < maxRetries) {
          attempt += 1;
          const backoffMs = Math.min(4000, 350 * 2 ** attempt);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        throw wrapped;
      } finally {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Server-side authorization code exchange for a Business Integration System User Access Token.
   */
  async exchangeCodeForToken(params: {
    appId: string;
    appSecret: string;
    redirectUri: string;
    code: string;
  }): Promise<{ accessToken: string; tokenType: string; expiresIn: number | null }> {
    const res = await this.requestJson<{
      access_token?: string;
      token_type?: string;
      expires_in?: number;
    }>('POST', '/oauth/access_token', {
      body: {
        client_id: params.appId,
        client_secret: params.appSecret,
        redirect_uri: params.redirectUri,
        code: params.code,
      },
      retryOnTransient: false,
    });
    if (!res.access_token) {
      throw new MetaGraphApiError({
        message: 'Meta OAuth token exchange succeeded without returning an access_token.',
        httpStatus: 502,
      });
    }
    return {
      accessToken: res.access_token,
      tokenType: res.token_type ?? 'bearer',
      expiresIn: typeof res.expires_in === 'number' ? res.expires_in : null,
    };
  }

  /**
   * Inspects token validity and granted permissions/granular_scopes via Meta /debug_token.
   */
  async debugToken(params: {
    accessToken: string;
    appId: string;
    appSecret: string;
  }): Promise<MetaDebugTokenResult> {
    const appAccessToken = `${params.appId}|${params.appSecret}`;
    const res = await this.requestJson<{
      data?: {
        is_valid?: boolean;
        scopes?: string[];
        granular_scopes?: Array<{ scope?: string; target_ids?: string[] }>;
        expires_at?: number;
        user_id?: string;
      };
    }>('GET', '/debug_token', {
      accessToken: appAccessToken,
      query: { input_token: params.accessToken },
      retryOnTransient: true,
    });

    const data = res.data ?? {};
    const scopeSet = new Set<string>(Array.isArray(data.scopes) ? data.scopes : []);
    const targetIds = new Set<string>();
    if (Array.isArray(data.granular_scopes)) {
      for (const gs of data.granular_scopes) {
        if (gs.scope) scopeSet.add(gs.scope);
        if (Array.isArray(gs.target_ids)) {
          for (const id of gs.target_ids) targetIds.add(String(id));
        }
      }
    }

    return {
      isValid: Boolean(data.is_valid),
      scopes: Array.from(scopeSet),
      granularTargetIds: Array.from(targetIds),
      expiresAt: typeof data.expires_at === 'number' && data.expires_at > 0 ? data.expires_at : null,
      userId: data.user_id ? String(data.user_id) : null,
    };
  }

  /**
   * Discovers Instagram Professional accounts authorized under the Business Integration System User Token.
   */
  async listAuthorizedInstagramAccounts(accessToken: string): Promise<MetaAuthorizedInstagramAccount[]> {
    const found = new Map<string, MetaAuthorizedInstagramAccount>();

    const addAccount = (
      bizId: string,
      bizName: string | null,
      raw: Record<string, unknown>
    ) => {
      const id = String(raw.id ?? '').trim();
      if (!id) return;
      const acctTypeRaw = String(raw.account_type ?? '').toLowerCase();
      const accountType: 'business' | 'creator' | 'unknown' =
        acctTypeRaw.includes('creator') || acctTypeRaw.includes('media_creator')
          ? 'creator'
          : acctTypeRaw.includes('business')
            ? 'business'
            : 'business';
      found.set(id, {
        metaBusinessId: bizId,
        metaBusinessName: bizName,
        instagramAccountId: id,
        username: typeof raw.username === 'string' ? raw.username.replace(/^@/, '') : null,
        displayName: typeof raw.name === 'string' ? raw.name : null,
        profilePictureUrl: typeof raw.profile_picture_url === 'string' ? raw.profile_picture_url : null,
        accountType,
      });
    };

    // 1. Primary Unified Login path: /me/businesses -> owned_instagram_accounts + client_instagram_accounts
    try {
      const bizRes = await this.requestJson<{
        data?: Array<{ id?: string; name?: string }>;
      }>('GET', '/me/businesses', {
        accessToken,
        query: { fields: 'id,name' },
        retryOnTransient: true,
      });
      for (const biz of bizRes.data ?? []) {
        if (!biz.id) continue;
        const bizId = String(biz.id);
        const bizName = biz.name ? String(biz.name) : null;
        for (const edge of ['owned_instagram_accounts', 'client_instagram_accounts'] as const) {
          try {
            const igRes = await this.requestJson<{ data?: Array<Record<string, unknown>> }>(
              'GET',
              `/${bizId}/${edge}`,
              {
                accessToken,
                query: { fields: 'id,username,name,profile_picture_url,account_type' },
                retryOnTransient: true,
              }
            );
            for (const ig of igRes.data ?? []) {
              addAccount(bizId, bizName, ig);
            }
          } catch {
            // Continue to next edge if one is empty or not granted
          }
        }
      }
    } catch {
      // Fallback below
    }

    // 2. Fallback Unified Login edge: /me/assigned_instagram_accounts
    if (found.size === 0) {
      try {
        const assignedRes = await this.requestJson<{ data?: Array<Record<string, unknown>> }>(
          'GET',
          '/me/assigned_instagram_accounts',
          {
            accessToken,
            query: { fields: 'id,username,name,profile_picture_url,account_type' },
            retryOnTransient: true,
          }
        );
        for (const ig of assignedRes.data ?? []) {
          const bizId = String((ig.business as { id?: string } | undefined)?.id ?? 'meta_portfolio');
          const bizName = (ig.business as { name?: string } | undefined)?.name ?? null;
          addAccount(bizId, bizName, ig);
        }
      } catch {
        // Ignore if unsupported
      }
    }

    // 3. Fallback: /me/accounts (Facebook Pages with linked instagram_business_account)
    if (found.size === 0) {
      try {
        const pagesRes = await this.requestJson<{
          data?: Array<{
            id?: string;
            name?: string;
            instagram_business_account?: Record<string, unknown>;
          }>;
        }>('GET', '/me/accounts', {
          accessToken,
          query: { fields: 'id,name,instagram_business_account{id,username,name,profile_picture_url}' },
          retryOnTransient: true,
        });
        for (const page of pagesRes.data ?? []) {
          if (page.instagram_business_account && page.instagram_business_account.id) {
            addAccount(
              String(page.id ?? 'meta_page'),
              page.name ? String(page.name) : null,
              page.instagram_business_account
            );
          }
        }
      } catch {
        // Ignore if pages_show_list not granted
      }
    }

    return Array.from(found.values());
  }

  async subscribeAccountWebhooks(
    instagramAccountId: string,
    accessToken: string,
    fields: string[] = ['messages', 'comments', 'mentions']
  ): Promise<{ success: boolean; subscribedFields: string[]; error?: string }> {
    const attempts: string[][] = [fields];
    const core = fields.filter((f) => f === 'messages' || f === 'comments');
    if (core.length > 0 && core.length < fields.length) attempts.push(core);
    if (fields.includes('messages') && (core.length !== 1 || core[0] !== 'messages')) {
      attempts.push(['messages']);
    }

    let lastErr: unknown = null;
    for (const fieldSet of attempts) {
      try {
        const res = await this.requestJson<{ success?: boolean }>(
          'POST',
          `/${instagramAccountId}/subscribed_apps`,
          {
            accessToken,
            query: { subscribed_fields: fieldSet.join(',') },
            retryOnTransient: true,
          }
        );
        if (res.success === true) {
          return { success: true, subscribedFields: fieldSet };
        }
        lastErr = new Error(`Meta subscribed_apps returned success=${String(res.success)} for [${fieldSet.join(',')}]`);
      } catch (err) {
        lastErr = err;
      }
    }
    return {
      success: false,
      subscribedFields: [],
      error: lastErr instanceof Error ? lastErr.message : String(lastErr ?? 'Subscription failed'),
    };
  }

  async unsubscribeAccountWebhooks(instagramAccountId: string, accessToken: string): Promise<void> {
    await this.requestJson('DELETE', `/${instagramAccountId}/subscribed_apps`, {
      accessToken,
      retryOnTransient: false,
    }).catch(() => undefined);
  }

  async revokeSystemUserPermissions(accessToken: string): Promise<void> {
    await this.requestJson('DELETE', '/me/permissions', {
      accessToken,
      retryOnTransient: false,
    }).catch(() => undefined);
  }

  // --- Publishing ---
  async createMediaContainer(params: {
    instagramAccountId: string;
    accessToken: string;
    mediaType: 'IMAGE' | 'VIDEO' | 'REELS' | 'STORIES' | 'CAROUSEL';
    imageUrl?: string;
    videoUrl?: string;
    caption?: string;
    children?: string[];
    isCarouselItem?: boolean;
  }): Promise<{ id: string }> {
    const body: Record<string, unknown> = {};
    if (params.caption && !params.isCarouselItem) body.caption = params.caption;
    if (params.isCarouselItem) body.is_carousel_item = true;
    if (params.mediaType === 'IMAGE') {
      body.image_url = params.imageUrl;
    } else if (params.mediaType === 'VIDEO') {
      body.media_type = 'REELS';
      body.video_url = params.videoUrl;
    } else if (params.mediaType === 'REELS') {
      body.media_type = 'REELS';
      body.video_url = params.videoUrl;
    } else if (params.mediaType === 'STORIES') {
      body.media_type = 'STORIES';
      if (params.videoUrl) body.video_url = params.videoUrl;
      else body.image_url = params.imageUrl;
    } else if (params.mediaType === 'CAROUSEL') {
      body.media_type = 'CAROUSEL';
      body.children = params.children ?? [];
    }
    return this.requestJson<{ id: string }>('POST', `/${params.instagramAccountId}/media`, {
      accessToken: params.accessToken,
      body,
      retryOnTransient: false,
    });
  }

  async getContainerStatus(
    containerId: string,
    accessToken: string
  ): Promise<{ id: string; status_code?: string; status?: string }> {
    return this.requestJson<{ id: string; status_code?: string; status?: string }>('GET', `/${containerId}`, {
      accessToken,
      query: { fields: 'id,status_code,status' },
      retryOnTransient: true,
    });
  }

  async publishMediaContainer(params: {
    instagramAccountId: string;
    accessToken: string;
    creationId: string;
  }): Promise<{ id: string }> {
    return this.requestJson<{ id: string }>('POST', `/${params.instagramAccountId}/media_publish`, {
      accessToken: params.accessToken,
      body: { creation_id: params.creationId },
      retryOnTransient: false,
    });
  }

  async listRecentMedia(
    instagramAccountId: string,
    accessToken: string,
    limit = 15
  ): Promise<
    Array<{
      id: string;
      caption?: string;
      permalink?: string;
      timestamp?: string;
      media_type?: string;
      like_count?: number;
      comments_count?: number;
    }>
  > {
    const res = await this.requestJson<{
      data?: Array<{
        id: string;
        caption?: string;
        permalink?: string;
        timestamp?: string;
        media_type?: string;
        like_count?: number;
        comments_count?: number;
      }>;
    }>('GET', `/${instagramAccountId}/media`, {
      accessToken,
      query: { fields: 'id,caption,permalink,timestamp,media_type,like_count,comments_count', limit: String(limit) },
      retryOnTransient: true,
    });
    return res.data ?? [];
  }

  // --- Comments & Mentions ---
  async listMediaComments(
    mediaId: string,
    accessToken: string,
    limit = 25
  ): Promise<Array<{ id: string; text?: string; username?: string; hidden?: boolean; timestamp?: string; from?: { id?: string; username?: string } }>> {
    const res = await this.requestJson<{
      data?: Array<{ id: string; text?: string; username?: string; hidden?: boolean; timestamp?: string; from?: { id?: string; username?: string } }>;
    }>('GET', `/${mediaId}/comments`, {
      accessToken,
      query: { fields: 'id,text,username,hidden,timestamp,from', limit: String(limit) },
      retryOnTransient: true,
    });
    return res.data ?? [];
  }

  async listCommentReplies(
    commentId: string,
    accessToken: string,
    limit = 20
  ): Promise<Array<{ id: string; text?: string; username?: string; timestamp?: string }>> {
    const res = await this.requestJson<{
      data?: Array<{ id: string; text?: string; username?: string; timestamp?: string }>;
    }>('GET', `/${commentId}/replies`, {
      accessToken,
      query: { fields: 'id,text,username,timestamp', limit: String(limit) },
      retryOnTransient: true,
    });
    return res.data ?? [];
  }

  async replyToComment(params: {
    commentId: string;
    accessToken: string;
    message: string;
  }): Promise<{ id: string }> {
    return this.requestJson<{ id: string }>('POST', `/${params.commentId}/replies`, {
      accessToken: params.accessToken,
      body: { message: params.message },
      retryOnTransient: false,
    });
  }

  async setCommentHidden(params: {
    commentId: string;
    accessToken: string;
    hide: boolean;
  }): Promise<{ success: boolean }> {
    const res = await this.requestJson<{ success?: boolean }>('POST', `/${params.commentId}`, {
      accessToken: params.accessToken,
      body: { hide: params.hide },
      retryOnTransient: false,
    });
    return { success: Boolean(res.success ?? true) };
  }

  async deleteComment(params: {
    commentId: string;
    accessToken: string;
  }): Promise<{ success: boolean }> {
    const res = await this.requestJson<{ success?: boolean }>('DELETE', `/${params.commentId}`, {
      accessToken: params.accessToken,
      retryOnTransient: false,
    });
    return { success: Boolean(res.success ?? true) };
  }

  async listTaggedMedia(
    instagramAccountId: string,
    accessToken: string,
    limit = 20
  ): Promise<Array<{ id: string; caption?: string; permalink?: string; timestamp?: string; username?: string; media_type?: string }>> {
    const res = await this.requestJson<{
      data?: Array<{ id: string; caption?: string; permalink?: string; timestamp?: string; username?: string; media_type?: string }>;
    }>('GET', `/${instagramAccountId}/tags`, {
      accessToken,
      query: { fields: 'id,caption,permalink,timestamp,username,media_type', limit: String(limit) },
      retryOnTransient: true,
    });
    return res.data ?? [];
  }

  // --- Direct Messaging & Private Replies (Comment-to-DM) ---
  async sendPrivateReply(params: {
    instagramAccountId: string;
    accessToken: string;
    commentId: string;
    message: string;
  }): Promise<{ recipient_id?: string; message_id?: string; id?: string }> {
    return this.requestJson<{ recipient_id?: string; message_id?: string; id?: string }>(
      'POST',
      `/${params.instagramAccountId}/messages`,
      {
        accessToken: params.accessToken,
        body: {
          recipient: { comment_id: params.commentId },
          message: { text: params.message },
        },
        retryOnTransient: false,
      }
    );
  }

  async listConversations(
    instagramAccountId: string,
    accessToken: string,
    limit = 20,
    maxPages = 5
  ): Promise<
    Array<{
      id: string;
      updated_time?: string;
      unread_count?: number;
      participants?: { data?: Array<{ id?: string; username?: string; name?: string }> };
    }>
  > {
    type ConvItem = {
      id: string;
      updated_time?: string;
      unread_count?: number;
      participants?: { data?: Array<{ id?: string; username?: string; name?: string }> };
    };
    type ConvPage = { data?: ConvItem[]; paging?: { next?: string; cursors?: { after?: string } } };

    const collectPages = async (path: string, fields: string): Promise<ConvItem[]> => {
      const items: ConvItem[] = [];
      let afterCursor: string | undefined;
      for (let page = 0; page < maxPages; page++) {
        const res = await this.requestJson<ConvPage>('GET', path, {
          accessToken,
          query: {
            platform: 'instagram',
            fields,
            limit: String(limit),
            ...(afterCursor ? { after: afterCursor } : {}),
          },
          retryOnTransient: page === 0,
        });
        if (Array.isArray(res.data)) {
          items.push(...res.data);
        }
        const nextAfter = res.paging?.cursors?.after;
        if (!res.paging?.next || !nextAfter || nextAfter === afterCursor) break;
        afterCursor = nextAfter;
      }
      return items;
    };

    try {
      return await collectPages(`/${instagramAccountId}/conversations`, 'id,updated_time,unread_count,participants');
    } catch (err) {
      // Fallback if unread_count field is unsupported on this Graph version
      if (err instanceof MetaGraphApiError && err.metaCode === 100) {
        return await collectPages(`/${instagramAccountId}/conversations`, 'id,updated_time,participants');
      }
      throw err;
    }
  }

  async listConversationMessages(
    conversationId: string,
    accessToken: string,
    limit = 25,
    maxPages = 5
  ): Promise<
    Array<{
      id: string;
      message?: string;
      created_time?: string;
      from?: { id?: string; username?: string; name?: string };
      to?: { data?: Array<{ id?: string; username?: string; name?: string }> };
      attachments?: {
        data?: Array<{
          mime_type?: string;
          name?: string;
          file_url?: string;
          image_data?: { url?: string };
          video_data?: { url?: string };
        }>;
      };
    }>
  > {
    type MsgItem = {
      id: string;
      message?: string;
      created_time?: string;
      from?: { id?: string; username?: string; name?: string };
      to?: { data?: Array<{ id?: string; username?: string; name?: string }> };
      attachments?: {
        data?: Array<{
          mime_type?: string;
          name?: string;
          file_url?: string;
          image_data?: { url?: string };
          video_data?: { url?: string };
        }>;
      };
    };
    type MsgPage = { data?: MsgItem[]; paging?: { next?: string; cursors?: { after?: string } } };

    const collectPages = async (fields: string): Promise<MsgItem[]> => {
      const items: MsgItem[] = [];
      let afterCursor: string | undefined;
      for (let page = 0; page < maxPages; page++) {
        const res = await this.requestJson<MsgPage>('GET', `/${conversationId}/messages`, {
          accessToken,
          query: {
            fields,
            limit: String(limit),
            ...(afterCursor ? { after: afterCursor } : {}),
          },
          retryOnTransient: page === 0,
        });
        if (Array.isArray(res.data)) {
          items.push(...res.data);
        }
        const nextAfter = res.paging?.cursors?.after;
        if (!res.paging?.next || !nextAfter || nextAfter === afterCursor) break;
        afterCursor = nextAfter;
      }
      // Return in chronological order (oldest -> newest)
      return items.sort((a, b) => (Date.parse(a.created_time ?? '') || 0) - (Date.parse(b.created_time ?? '') || 0));
    };

    try {
      return await collectPages('id,message,created_time,from,to,attachments{mime_type,name,file_url,image_data,video_data}');
    } catch (err) {
      if (err instanceof MetaGraphApiError && err.metaCode === 100) {
        return await collectPages('id,message,created_time,from');
      }
      throw err;
    }
  }

  async sendDirectMessage(params: {
    instagramAccountId: string;
    accessToken: string;
    recipientId: string;
    message: string;
  }): Promise<{ recipient_id?: string; message_id?: string; id?: string }> {
    return this.requestJson<{ recipient_id?: string; message_id?: string; id?: string }>(
      'POST',
      `/${params.instagramAccountId}/messages`,
      {
        accessToken: params.accessToken,
        body: {
          recipient: { id: params.recipientId },
          message: { text: params.message },
        },
        retryOnTransient: false,
      }
    );
  }

  async getSubscribedApps(
    instagramAccountId: string,
    accessToken: string
  ): Promise<Array<{ id?: string; name?: string; subscribed_fields?: string[] }>> {
    const res = await this.requestJson<{
      data?: Array<{ id?: string; name?: string; subscribed_fields?: string[] }>;
    }>('GET', `/${instagramAccountId}/subscribed_apps`, {
      accessToken,
      retryOnTransient: true,
    });
    return res.data ?? [];
  }

  async getAppWebhookSubscriptions(params: {
    appId: string;
    appSecret: string;
  }): Promise<
    Array<{
      object?: string;
      callback_url?: string;
      active?: boolean;
      fields?: Array<{ name?: string; version?: string }>;
    }>
  > {
    const appAccessToken = `${params.appId}|${params.appSecret}`;
    const res = await this.requestJson<{
      data?: Array<{
        object?: string;
        callback_url?: string;
        active?: boolean;
        fields?: Array<{ name?: string; version?: string }>;
      }>;
    }>('GET', `/${params.appId}/subscriptions`, {
      accessToken: appAccessToken,
      retryOnTransient: true,
    });
    return res.data ?? [];
  }

  // --- Insights & Analytics ---
  async getAccountProfileSummary(
    instagramAccountId: string,
    accessToken: string
  ): Promise<{ id: string; username?: string; name?: string; followers_count?: number; follows_count?: number; media_count?: number }> {
    return this.requestJson('GET', `/${instagramAccountId}`, {
      accessToken,
      query: { fields: 'id,username,name,followers_count,follows_count,media_count' },
      retryOnTransient: true,
    });
  }

  async getAccountInsights(params: {
    instagramAccountId: string;
    accessToken: string;
    period?: 'day' | 'week' | 'days_28';
    metrics?: string[];
  }): Promise<Array<{ name: string; period?: string; total_value?: { value?: number }; values?: Array<{ value: number; end_time?: string }> }>> {
    const res = await this.requestJson<{
      data?: Array<{ name: string; period?: string; total_value?: { value?: number }; values?: Array<{ value: number; end_time?: string }> }>;
    }>('GET', `/${params.instagramAccountId}/insights`, {
      accessToken: params.accessToken,
      query: {
        metric: (params.metrics ?? ['reach', 'views', 'follower_count', 'likes', 'comments', 'shares', 'saves']).join(','),
        period: params.period ?? 'day',
        metric_type: 'total_value',
      },
      retryOnTransient: true,
    });
    return res.data ?? [];
  }

  async getMediaInsights(
    mediaId: string,
    accessToken: string
  ): Promise<Array<{ name: string; values?: Array<{ value: number }> }>> {
    const res = await this.requestJson<{
      data?: Array<{ name: string; values?: Array<{ value: number }> }>;
    }>('GET', `/${mediaId}/insights`, {
      accessToken,
      query: { metric: 'reach,views,likes,comments,shares,saved' },
      retryOnTransient: true,
    });
    return res.data ?? [];
  }

  async getAudienceDemographics(
    instagramAccountId: string,
    accessToken: string,
    breakdown: 'city' | 'country' | 'age' | 'gender' = 'country'
  ): Promise<Array<{ name: string; total_value?: { breakdowns?: Array<{ results?: Array<{ dimension_values: string[]; value: number }> }> } }>> {
    const res = await this.requestJson<{
      data?: Array<{ name: string; total_value?: { breakdowns?: Array<{ results?: Array<{ dimension_values: string[]; value: number }> }> } }>;
    }>('GET', `/${instagramAccountId}/insights`, {
      accessToken,
      query: {
        metric: 'follower_demographics',
        period: 'lifetime',
        metric_type: 'total_value',
        breakdown,
      },
      retryOnTransient: true,
    });
    return res.data ?? [];
  }

  // --- Business Discovery (Public Professional Handle Lookup) ---
  async lookupBusinessDiscovery(params: {
    instagramAccountId: string;
    accessToken: string;
    targetUsername: string;
  }): Promise<{
    id: string;
    username: string;
    name?: string;
    biography?: string;
    website?: string;
    profile_picture_url?: string;
    followers_count?: number;
    follows_count?: number;
    media_count?: number;
    media?: {
      data?: Array<{
        id: string;
        caption?: string;
        media_type?: string;
        media_url?: string;
        permalink?: string;
        timestamp?: string;
        like_count?: number;
        comments_count?: number;
      }>;
    };
  } | null> {
    const clean = params.targetUsername.trim().replace(/^@/, '');
    if (!/^[a-zA-Z0-9._]{1,35}$/.test(clean)) {
      throw new Error(`Invalid Instagram username "${params.targetUsername}".`);
    }
    const res = await this.requestJson<{
      business_discovery?: {
        id: string;
        username: string;
        name?: string;
        biography?: string;
        website?: string;
        profile_picture_url?: string;
        followers_count?: number;
        follows_count?: number;
        media_count?: number;
        media?: {
          data?: Array<{
            id: string;
            caption?: string;
            media_type?: string;
            media_url?: string;
            permalink?: string;
            timestamp?: string;
            like_count?: number;
            comments_count?: number;
          }>;
        };
      };
    }>('GET', `/${params.instagramAccountId}`, {
      accessToken: params.accessToken,
      query: {
        fields: `business_discovery.username(${clean}){id,username,name,biography,website,profile_picture_url,followers_count,follows_count,media_count,media.limit(6){id,caption,media_type,media_url,permalink,timestamp,like_count,comments_count}}`,
      },
      retryOnTransient: true,
    });
    return res.business_discovery ?? null;
  }

  // --- Hashtag Search (Requires Instagram Public Content Access approval) ---
  async searchHashtagId(params: {
    instagramAccountId: string;
    accessToken: string;
    hashtag: string;
  }): Promise<string | null> {
    const clean = params.hashtag.trim().replace(/^#/, '').toLowerCase();
    const res = await this.requestJson<{ data?: Array<{ id?: string }> }>('GET', '/ig_hashtag_search', {
      accessToken: params.accessToken,
      query: { user_id: params.instagramAccountId, q: clean },
      retryOnTransient: true,
    });
    return res.data?.[0]?.id ? String(res.data[0].id) : null;
  }

  async getHashtagMedia(params: {
    hashtagId: string;
    instagramAccountId: string;
    accessToken: string;
    edge: 'recent_media' | 'top_media';
    limit?: number;
  }): Promise<
    Array<{
      id: string;
      caption?: string;
      media_type?: string;
      permalink?: string;
      timestamp?: string;
      like_count?: number;
      comments_count?: number;
    }>
  > {
    const res = await this.requestJson<{
      data?: Array<{
        id: string;
        caption?: string;
        media_type?: string;
        permalink?: string;
        timestamp?: string;
        like_count?: number;
        comments_count?: number;
      }>;
    }>('GET', `/${params.hashtagId}/${params.edge}`, {
      accessToken: params.accessToken,
      query: {
        user_id: params.instagramAccountId,
        fields: 'id,caption,media_type,permalink,timestamp,like_count,comments_count',
        limit: String(params.limit ?? 15),
      },
      retryOnTransient: true,
    });
    return res.data ?? [];
  }
}
