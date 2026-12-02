import crypto from 'node:crypto';
import type { DatabaseContext } from '../database/client';
import type { AppLogger } from '../logging/logger';
import type { SecretStore } from '../security/secret-store';
import type { SettingsService } from '../settings/settings-service';
import {
  META_INSTAGRAM_REQUIRED_PERMISSIONS,
  MetaGraphApiError,
  MetaInstagramGraphClient,
  decryptMetaToken,
  encryptMetaToken,
  loadMetaInstagramConfig,
  verifyMetaWebhookSignature,
  type MetaAuthorizedInstagramAccount,
  type MetaInstagramClientOptions,
  type MetaInstagramConfig,
} from './meta-instagram-client';

const SETTINGS_KEY_META = 'meta_instagram_config';
const SECRET_KEY_APP_SECRET = 'meta_instagram:app_secret';
const SECRET_KEY_WEBHOOK_VERIFY = 'meta_instagram:webhook_verify_token';
const SECRET_KEY_TOKEN_ENC = 'meta_instagram:token_encryption_key';

interface StoredMetaSettingsRecord {
  appId?: string;
  loginConfigId?: string;
  publicHostname?: string;
  redirectUri?: string;
  graphApiVersion?: string;
  lastWebhookVerifiedAt?: string | null;
  lastWebhookEventAt?: string | null;
  lastWebhookReceivedAt?: string | null;
  lastIncomingMessageAt?: string | null;
  lastWebhookError?: string | null;
  webhookTotalReceived?: number;
  webhookProcessedCount?: number;
  webhookFailedCount?: number;
  webhookSubscribedFields?: string[];
}

export interface MetaInstagramSettingsViewDTO {
  appId: string;
  hasAppSecret: boolean;
  loginConfigId: string;
  publicHostname: string;
  redirectUri: string;
  webhookCallbackUrl: string;
  hasWebhookVerifyToken: boolean;
  webhookVerifyTokenMasked: string | null;
  graphApiVersion: string;
  localServerPort: number;
  localServerRunning: boolean;
  localServerAddress: string | null;
  lastWebhookVerifiedAt: string | null;
  lastWebhookEventAt: string | null;
  lastWebhookReceivedAt: string | null;
  lastIncomingMessageAt: string | null;
  lastWebhookError: string | null;
  webhookTotalReceived: number;
  webhookProcessedCount: number;
  webhookFailedCount: number;
  webhookSubscribedFields: string[];
}

export interface SaveMetaInstagramSettingsInput {
  appId?: string;
  appSecret?: string;
  loginConfigId?: string;
  publicHostname?: string;
  redirectUri?: string;
  webhookVerifyToken?: string;
  graphApiVersion?: string;
  localServerPort?: number;
}

export interface MetaConnectivityCheckItem {
  name: string;
  ok: boolean;
  statusCode: number | null;
  detail: string;
}

export interface MetaConnectivityTestResult {
  ok: boolean;
  target: string;
  checkedAt: string;
  checks: MetaConnectivityCheckItem[];
}

export type MetaConnectionStatus =
  | 'connected'
  | 'expired'
  | 'revoked'
  | 'missing_permissions'
  | 'disconnected'
  | 'paused';

export interface MetaInstagramConnectionDTO {
  id: string;
  workspaceId: string;
  metaBusinessId: string;
  metaBusinessName: string | null;
  instagramAccountId: string;
  username: string | null;
  displayName: string | null;
  profilePictureUrl: string | null;
  accountType: 'business' | 'creator' | 'unknown';
  tokenGroupId: string;
  grantedPermissions: string[];
  missingPermissions: string[];
  webhookSubscribed: boolean;
  status: MetaConnectionStatus;
  lastError: string | null;
  pausedReason: string | null;
  lastVerifiedAt: string | null;
  updatedAt: string;
}

export interface MetaPendingSelectionDTO {
  selectionId: string;
  workspaceId: string;
  accounts: MetaAuthorizedInstagramAccount[];
  expiresAt: string;
}

export interface MetaInstagramStatusDTO {
  configured: boolean;
  setupRequired: boolean;
  missingConfigKeys: string[];
  graphApiVersion: string;
  redirectUriConfigured: boolean;
  webhookConfigured: boolean;
  requiredPermissions: string[];
  legacyZernioCutoverRequired: boolean;
  legacyZernioUsername: string | null;
  connectedAccounts: MetaInstagramConnectionDTO[];
  pendingSelection: MetaPendingSelectionDTO | null;
}

export interface MetaWebhookNormalizedEvent {
  eventId: string;
  workspaceId: string;
  instagramAccountId: string;
  accountUsername: string | null;
  eventType: 'messages' | 'comments';
  conversationId: string;
  senderId: string;
  senderUsername: string | null;
  mediaId: string | null;
  commentId: string | null;
  parentCommentId: string | null;
  text: string;
  timestampIso: string;
}

export interface MetaInstagramServiceOptions {
  env?: Record<string, string | undefined>;
  clientOptions?: MetaInstagramClientOptions;
  openExternalUrl?: (url: string) => Promise<void>;
  settings?: SettingsService;
  secretStore?: SecretStore;
  getLocalServerStatus?: () => { running: boolean; port: number | null; address: string | null };
  restartLocalServer?: (port: number) => Promise<string | null>;
}

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const ACCOUNT_SELECTION_TTL_MS = 15 * 60 * 1000;
const META_DM_WINDOW_MS = 24 * 60 * 60 * 1000;

function normalizeHostname(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .trim();
}

function maskToken(token: string | undefined): string | null {
  if (!token || token.length < 8) return token ? '••••••••' : null;
  return `${token.slice(0, 4)}••••••••${token.slice(-4)}`;
}

export class MetaInstagramService {
  private graphClient?: { appId: string; version: string; client: MetaInstagramGraphClient };
  private readonly envSource?: Record<string, string | undefined>;
  private readonly clientOptions: MetaInstagramClientOptions;
  private openExternalUrl?: (url: string) => Promise<void>;
  private readonly settingsService?: SettingsService;
  private readonly secretStore?: SecretStore;
  private getLocalServerStatusFn?: () => { running: boolean; port: number | null; address: string | null };
  private restartLocalServerFn?: (port: number) => Promise<string | null>;
  private storedSettings: StoredMetaSettingsRecord = {};
  private storedSecrets: {
    appSecret?: string;
    webhookVerifyToken?: string;
    tokenEncryptionKey?: string;
  } = {};
  private webhookListeners: Array<(ev: MetaWebhookNormalizedEvent) => Promise<void> | void> = [];

  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly logger: AppLogger,
    options: MetaInstagramServiceOptions = {}
  ) {
    this.envSource = options.env;
    this.clientOptions = options.clientOptions ?? {};
    this.openExternalUrl = options.openExternalUrl;
    this.settingsService = options.settings;
    this.secretStore = options.secretStore;
    this.getLocalServerStatusFn = options.getLocalServerStatus;
    this.restartLocalServerFn = options.restartLocalServer;
  }

  setLocalServerControls(controls: {
    getLocalServerStatus: () => { running: boolean; port: number | null; address: string | null };
    restartLocalServer: (port: number) => Promise<string | null>;
  }): void {
    this.getLocalServerStatusFn = controls.getLocalServerStatus;
    this.restartLocalServerFn = controls.restartLocalServer;
  }

  setExternalUrlOpener(opener: (url: string) => Promise<void>): void {
    this.openExternalUrl = opener;
  }

  onWebhookEvent(listener: (ev: MetaWebhookNormalizedEvent) => Promise<void> | void): () => void {
    this.webhookListeners.push(listener);
    return () => {
      this.webhookListeners = this.webhookListeners.filter((l) => l !== listener);
    };
  }

  /**
   * Hydrates persisted Meta settings & encrypted secrets into memory on startup.
   * Also auto-provisions an AES-256-GCM token encryption key in SecretStore if absent from .env.
   */
  async loadStoredConfiguration(): Promise<void> {
    if (this.envSource) return;
    if (this.settingsService) {
      this.storedSettings = await this.settingsService.getRaw<StoredMetaSettingsRecord>(SETTINGS_KEY_META, {});
    }
    if (this.secretStore) {
      const [appSecret, verifyToken, encKey] = await Promise.all([
        this.secretStore.getSecret(SECRET_KEY_APP_SECRET).catch(() => null),
        this.secretStore.getSecret(SECRET_KEY_WEBHOOK_VERIFY).catch(() => null),
        this.secretStore.getSecret(SECRET_KEY_TOKEN_ENC).catch(() => null),
      ]);
      let resolvedEncKey = encKey || process.env.META_TOKEN_ENCRYPTION_KEY?.trim() || '';
      if (!resolvedEncKey) {
        resolvedEncKey = crypto.randomBytes(32).toString('hex');
        await this.secretStore.setSecret(SECRET_KEY_TOKEN_ENC, resolvedEncKey).catch(() => undefined);
      }
      this.storedSecrets = {
        appSecret: appSecret || undefined,
        webhookVerifyToken: verifyToken || undefined,
        tokenEncryptionKey: resolvedEncKey || undefined,
      };
    }
  }

  getConfig(): MetaInstagramConfig {
    if (this.envSource) {
      return loadMetaInstagramConfig(this.envSource);
    }
    const hostname = normalizeHostname(this.storedSettings.publicHostname || '');
    const derivedRedirect = hostname ? `https://${hostname}/api/auth/meta/instagram/callback` : '';
    const mergedEnv: Record<string, string | undefined> = {
      ...process.env,
      META_APP_ID: this.storedSettings.appId?.trim() || process.env.META_APP_ID,
      META_APP_SECRET: this.storedSecrets.appSecret?.trim() || process.env.META_APP_SECRET,
      META_INSTAGRAM_LOGIN_CONFIG_ID:
        this.storedSettings.loginConfigId?.trim() || process.env.META_INSTAGRAM_LOGIN_CONFIG_ID,
      META_INSTAGRAM_REDIRECT_URI:
        this.storedSettings.redirectUri?.trim() || derivedRedirect || process.env.META_INSTAGRAM_REDIRECT_URI,
      META_WEBHOOK_VERIFY_TOKEN:
        this.storedSecrets.webhookVerifyToken?.trim() || process.env.META_WEBHOOK_VERIFY_TOKEN,
      META_TOKEN_ENCRYPTION_KEY:
        this.storedSecrets.tokenEncryptionKey?.trim() || process.env.META_TOKEN_ENCRYPTION_KEY,
      META_GRAPH_API_VERSION:
        this.storedSettings.graphApiVersion?.trim() || process.env.META_GRAPH_API_VERSION || 'v22.0',
    };
    return loadMetaInstagramConfig(mergedEnv);
  }

  private getClient(cfg: MetaInstagramConfig): MetaInstagramGraphClient {
    if (this.graphClient?.appId !== cfg.appId || this.graphClient.version !== cfg.graphApiVersion) {
      this.graphClient = {
        appId: cfg.appId,
        version: cfg.graphApiVersion,
        client: new MetaInstagramGraphClient({ graphApiVersion: cfg.graphApiVersion, ...this.clientOptions }),
      };
    }
    return this.graphClient.client;
  }

  private resolveWorkspaceId(workspaceId?: string): string {
    const trimmed = workspaceId?.trim();
    return trimmed || this.getConfig().workspaceId;
  }

  private mapConnectionRow(row: Record<string, unknown>): MetaInstagramConnectionDTO {
    return {
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      metaBusinessId: String(row.meta_business_id),
      metaBusinessName: (row.meta_business_name as string) ?? null,
      instagramAccountId: String(row.instagram_account_id),
      username: (row.username as string) ?? null,
      displayName: (row.display_name as string) ?? null,
      profilePictureUrl: (row.profile_picture_url as string) ?? null,
      accountType: ((row.account_type as string) === 'creator' ? 'creator' : 'business') as 'business' | 'creator' | 'unknown',
      tokenGroupId: String(row.token_group_id),
      grantedPermissions: JSON.parse(String(row.granted_permissions_json || '[]')) as string[],
      missingPermissions: JSON.parse(String(row.missing_permissions_json || '[]')) as string[],
      webhookSubscribed: Boolean(row.webhook_subscribed),
      status: ((row.status as MetaConnectionStatus) || 'disconnected') as MetaConnectionStatus,
      lastError: (row.last_error as string) ?? null,
      pausedReason: (row.paused_reason as string) ?? null,
      lastVerifiedAt: (row.last_verified_at as string) ?? null,
      updatedAt: String(row.updated_at),
    };
  }

  async getStatus(workspaceId?: string): Promise<MetaInstagramStatusDTO> {
    const cfg = this.getConfig();
    const wsId = this.resolveWorkspaceId(workspaceId);
    const nowIso = new Date().toISOString();

    const [connsRes, selRes, legacyRes] = await Promise.all([
      this.dbCtx.pool.query<Record<string, unknown>>(
        `SELECT id, workspace_id, meta_business_id, meta_business_name, instagram_account_id,
                username, display_name, profile_picture_url, account_type, token_group_id,
                granted_permissions_json, missing_permissions_json, webhook_subscribed,
                status, last_error, paused_reason, last_verified_at, updated_at
         FROM meta_instagram_connections
         WHERE workspace_id = $1 AND status <> 'disconnected'
         ORDER BY updated_at DESC`,
        [wsId]
      ),
      this.dbCtx.pool.query<Record<string, unknown>>(
        `SELECT selection_id, workspace_id, accounts_json, expires_at
         FROM meta_pending_account_selections
         WHERE workspace_id = $1 AND expires_at > $2
         ORDER BY created_at DESC LIMIT 1`,
        [wsId, nowIso]
      ),
      this.dbCtx.pool.query<{ username: string | null }>(
        `SELECT username FROM social_accounts
         WHERE platform = 'instagram' AND external_provider = 'zernio'
         LIMIT 1`
      ),
    ]);

    const connectedAccounts = connsRes.rows.map((r) => this.mapConnectionRow(r));
    const hasActiveMeta = connectedAccounts.some((a) => a.status === 'connected');
    const legacyRow = legacyRes.rows[0] ?? null;

    const pendingSelection: MetaPendingSelectionDTO | null = selRes.rows[0]
      ? {
          selectionId: String(selRes.rows[0].selection_id),
          workspaceId: String(selRes.rows[0].workspace_id),
          accounts: JSON.parse(String(selRes.rows[0].accounts_json || '[]')) as MetaAuthorizedInstagramAccount[],
          expiresAt: String(selRes.rows[0].expires_at),
        }
      : null;

    return {
      configured: cfg.configured,
      setupRequired: !cfg.configured,
      missingConfigKeys: cfg.missingKeys,
      graphApiVersion: cfg.graphApiVersion,
      redirectUriConfigured: Boolean(cfg.redirectUri && /^https:\/\//i.test(cfg.redirectUri)),
      webhookConfigured: Boolean(cfg.webhookVerifyToken && cfg.appSecret),
      requiredPermissions: [...META_INSTAGRAM_REQUIRED_PERMISSIONS],
      legacyZernioCutoverRequired: Boolean(legacyRow && !hasActiveMeta),
      legacyZernioUsername: legacyRow?.username ?? null,
      connectedAccounts,
      pendingSelection,
    };
  }

  /**
   * Starts Meta's official Instagram API with Unified Login (Facebook Login for Business) flow.
   * Generates a short-lived, single-use OAuth state bound to the signed-in user and workspace.
   */
  async startOAuth(params: {
    workspaceId?: string;
    userId?: string;
    openBrowser?: boolean;
  } = {}): Promise<{ authUrl: string; state: string; expiresAt: string }> {
    const cfg = this.getConfig();
    if (!cfg.configured) {
      throw new Error(
        `Meta setup required. Missing environment configuration: ${cfg.missingKeys.join(', ')}.`
      );
    }

    const wsId = this.resolveWorkspaceId(params.workspaceId);
    const userId = (params.userId ?? 'local_owner').trim() || 'local_owner';
    const state = crypto.randomBytes(32).toString('hex');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + OAUTH_STATE_TTL_MS).toISOString();

    await this.dbCtx.pool.query(
      `INSERT INTO meta_oauth_states (state, workspace_id, user_id, redirect_uri, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [state, wsId, userId, cfg.redirectUri, expiresAt, now.toISOString()]
    );

    const client = this.getClient(cfg);
    const authUrl = client.buildUnifiedLoginUrl({
      appId: cfg.appId,
      configId: cfg.loginConfigId,
      redirectUri: cfg.redirectUri,
      state,
    });

    if (params.openBrowser !== false && this.openExternalUrl) {
      await this.openExternalUrl(authUrl);
    }

    this.logger.info('meta-instagram', 'Started Meta Instagram Unified Login OAuth flow.', {
      workspaceId: wsId,
      graphApiVersion: cfg.graphApiVersion,
    });

    return { authUrl, state, expiresAt };
  }

  /**
   * Server-side OAuth callback handler:
   * 1. Atomically validates & consumes the single-use OAuth state for the user & workspace.
   * 2. Exchanges authorization code server-side for Business Integration System User Access Token.
   * 3. Inspects granted permissions and discovers authorized Instagram Professional accounts.
   * 4. Connects immediately if 1 account, or returns selection list if >1 accounts.
   */
  async handleOAuthCallback(params: {
    code: string;
    state: string;
    workspaceId?: string;
    userId?: string;
  }): Promise<
    | { connected: true; requiresAccountSelection: false; account: MetaInstagramConnectionDTO }
    | { connected: false; requiresAccountSelection: true; selectionId: string; accounts: MetaAuthorizedInstagramAccount[] }
  > {
    const cfg = this.getConfig();
    if (!cfg.configured) {
      throw new Error(`Meta setup required. Missing: ${cfg.missingKeys.join(', ')}.`);
    }

    const code = (params.code ?? '').trim();
    const state = (params.state ?? '').trim();
    if (!code || !state) {
      throw new Error('Missing OAuth code or state parameter.');
    }

    const nowIso = new Date().toISOString();
    const stateRes = await this.dbCtx.pool.query<{
      state: string;
      workspace_id: string;
      user_id: string;
      redirect_uri: string;
      expires_at: string;
      used_at: string | null;
    }>(`SELECT * FROM meta_oauth_states WHERE state = $1 LIMIT 1`, [state]);

    const stateRow = stateRes.rows[0];
    if (!stateRow) {
      throw new Error('Invalid OAuth state. Start the Connect Instagram flow again.');
    }
    if (stateRow.used_at) {
      throw new Error('OAuth state has already been used (replay rejected).');
    }
    if (Date.parse(stateRow.expires_at) <= Date.now()) {
      throw new Error('OAuth state has expired. Please start Connect Instagram again.');
    }
    if (params.workspaceId && stateRow.workspace_id !== params.workspaceId) {
      throw new Error('Workspace mismatch on OAuth state.');
    }
    if (params.userId && stateRow.user_id !== params.userId) {
      throw new Error('User mismatch on OAuth state.');
    }

    // Atomically mark state as used (prevents race/replay)
    const consumeRes = await this.dbCtx.pool.query(
      `UPDATE meta_oauth_states SET used_at = $2 WHERE state = $1 AND used_at IS NULL RETURNING state`,
      [state, nowIso]
    );
    if (consumeRes.rows.length === 0) {
      throw new Error('OAuth state has already been consumed.');
    }

    const client = this.getClient(cfg);
    const exchanged = await client.exchangeCodeForToken({
      appId: cfg.appId,
      appSecret: cfg.appSecret,
      redirectUri: stateRow.redirect_uri,
      code,
    });

    const debug = await client.debugToken({
      accessToken: exchanged.accessToken,
      appId: cfg.appId,
      appSecret: cfg.appSecret,
    });
    if (!debug.isValid) {
      throw new Error('Meta returned an invalid access token during Unified Login verification.');
    }

    const accounts = await client.listAuthorizedInstagramAccounts(exchanged.accessToken);
    if (accounts.length === 0) {
      throw new Error(
        '[Account Eligibility] No Instagram Professional (Business or Creator) accounts were authorized in Meta Login. Ensure your Instagram account is switched to a Professional account and assigned to your Meta Business Portfolio.'
      );
    }

    const encryptedToken = encryptMetaToken(exchanged.accessToken, cfg.tokenEncryptionKey);
    const tokenGroupId = crypto.randomUUID();

    if (accounts.length > 1) {
      const selectionId = crypto.randomUUID();
      const selExpires = new Date(Date.now() + ACCOUNT_SELECTION_TTL_MS).toISOString();
      await this.dbCtx.pool.query(
        `INSERT INTO meta_pending_account_selections (
           selection_id, workspace_id, user_id, token_group_id, encrypted_access_token, accounts_json, expires_at, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          selectionId,
          stateRow.workspace_id,
          stateRow.user_id,
          tokenGroupId,
          encryptedToken,
          JSON.stringify(accounts),
          selExpires,
          nowIso,
        ]
      );
      return {
        connected: false,
        requiresAccountSelection: true,
        selectionId,
        accounts,
      };
    }

    const saved = await this.persistConnectedAccount({
      workspaceId: stateRow.workspace_id,
      account: accounts[0],
      grantedPermissions: debug.scopes,
      tokenGroupId,
      encryptedToken,
      rawAccessToken: exchanged.accessToken,
      cfg,
    });

    return {
      connected: true,
      requiresAccountSelection: false,
      account: saved,
    };
  }

  /**
   * Completes connection after user selects one Instagram professional account from multiple authorized accounts.
   */
  async completeAccountSelection(params: {
    selectionId: string;
    instagramAccountId: string;
    workspaceId?: string;
    userId?: string;
  }): Promise<MetaInstagramConnectionDTO> {
    const cfg = this.getConfig();
    if (!cfg.configured) {
      throw new Error(`Meta setup required. Missing: ${cfg.missingKeys.join(', ')}.`);
    }
    const wsId = this.resolveWorkspaceId(params.workspaceId);

    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM meta_pending_account_selections WHERE selection_id = $1 LIMIT 1`,
      [params.selectionId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error('Pending Instagram account selection not found or already completed.');
    }
    if (String(row.workspace_id) !== wsId) {
      throw new Error('Workspace ownership check failed for account selection.');
    }
    if (params.userId && String(row.user_id) !== params.userId) {
      throw new Error('User ownership check failed for account selection.');
    }
    if (Date.parse(String(row.expires_at)) <= Date.now()) {
      await this.dbCtx.pool.query(`DELETE FROM meta_pending_account_selections WHERE selection_id = $1`, [
        params.selectionId,
      ]);
      throw new Error('Account selection expired. Please click Connect Instagram again.');
    }

    const accounts = JSON.parse(String(row.accounts_json || '[]')) as MetaAuthorizedInstagramAccount[];
    const selected = accounts.find((a) => a.instagramAccountId === params.instagramAccountId);
    if (!selected) {
      throw new Error('Selected Instagram account was not part of the authorized Meta session.');
    }

    const encryptedToken = String(row.encrypted_access_token);
    const rawAccessToken = decryptMetaToken(encryptedToken, cfg.tokenEncryptionKey);
    const client = this.getClient(cfg);
    const debug = await client.debugToken({
      accessToken: rawAccessToken,
      appId: cfg.appId,
      appSecret: cfg.appSecret,
    });

    const saved = await this.persistConnectedAccount({
      workspaceId: wsId,
      account: selected,
      grantedPermissions: debug.scopes,
      tokenGroupId: String(row.token_group_id),
      encryptedToken,
      rawAccessToken,
      cfg,
    });

    await this.dbCtx.pool.query(`DELETE FROM meta_pending_account_selections WHERE selection_id = $1`, [
      params.selectionId,
    ]);

    return saved;
  }

  private async persistConnectedAccount(params: {
    workspaceId: string;
    account: MetaAuthorizedInstagramAccount;
    grantedPermissions: string[];
    tokenGroupId: string;
    encryptedToken: string;
    rawAccessToken: string;
    cfg: MetaInstagramConfig;
  }): Promise<MetaInstagramConnectionDTO> {
    const nowIso = new Date().toISOString();
    const grantedLower = new Set(params.grantedPermissions.map((p) => p.toLowerCase()));
    const missingPermissions = META_INSTAGRAM_REQUIRED_PERMISSIONS.filter(
      (req) => !grantedLower.has(req.toLowerCase())
    );
    const status: MetaConnectionStatus =
      missingPermissions.length > 0 ? 'missing_permissions' : 'connected';

    // Subscribe IG account to Meta webhooks (messages, comments, mentions)
    let webhookSubscribed = false;
    try {
      const client = this.getClient(params.cfg);
      const sub = await client.subscribeAccountWebhooks(
        params.account.instagramAccountId,
        params.rawAccessToken,
        ['messages', 'comments', 'mentions']
      );
      webhookSubscribed = sub.success;
    } catch (err) {
      this.logger.warn(
        'meta-instagram',
        `Webhook subscription deferred for @${params.account.username ?? params.account.instagramAccountId}: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    const connId = `meta_ig_${crypto.randomUUID().slice(0, 12)}`;
    await this.dbCtx.pool.query(
      `INSERT INTO meta_instagram_connections (
         id, workspace_id, meta_business_id, meta_business_name, instagram_account_id,
         username, display_name, profile_picture_url, account_type, token_group_id,
         encrypted_access_token, granted_permissions_json, missing_permissions_json,
         webhook_subscribed, status, last_error, paused_reason, last_verified_at, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,NULL,$17,$17,$17)
       ON CONFLICT (workspace_id, instagram_account_id) DO UPDATE SET
         meta_business_id = EXCLUDED.meta_business_id,
         meta_business_name = EXCLUDED.meta_business_name,
         username = EXCLUDED.username,
         display_name = EXCLUDED.display_name,
         profile_picture_url = EXCLUDED.profile_picture_url,
         account_type = EXCLUDED.account_type,
         token_group_id = EXCLUDED.token_group_id,
         encrypted_access_token = EXCLUDED.encrypted_access_token,
         granted_permissions_json = EXCLUDED.granted_permissions_json,
         missing_permissions_json = EXCLUDED.missing_permissions_json,
         webhook_subscribed = EXCLUDED.webhook_subscribed,
         status = EXCLUDED.status,
         last_error = EXCLUDED.last_error,
         paused_reason = NULL,
         last_verified_at = EXCLUDED.last_verified_at,
         updated_at = EXCLUDED.updated_at`,
      [
        connId,
        params.workspaceId,
        params.account.metaBusinessId,
        params.account.metaBusinessName,
        params.account.instagramAccountId,
        params.account.username,
        params.account.displayName,
        params.account.profilePictureUrl,
        params.account.accountType,
        params.tokenGroupId,
        params.encryptedToken,
        JSON.stringify(params.grantedPermissions),
        JSON.stringify(missingPermissions),
        webhookSubscribed,
        status,
        missingPermissions.length > 0
          ? `Missing required Meta permissions: ${missingPermissions.join(', ')}`
          : null,
        nowIso,
      ]
    );

    // Sync into social_accounts so the rest of SocialScout sees Instagram on official Meta Unified Login
    // Note: NEVER auto-resumes legacy paused Zernio replies or scheduled jobs!
    await this.syncMetaAccountToSocialAccounts({
      account: params.account,
      grantedPermissions: params.grantedPermissions,
      missingPermissions,
      status,
      nowIso,
    });

    const rowRes = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT id, workspace_id, meta_business_id, meta_business_name, instagram_account_id,
              username, display_name, profile_picture_url, account_type, token_group_id,
              granted_permissions_json, missing_permissions_json, webhook_subscribed,
              status, last_error, paused_reason, last_verified_at, updated_at
       FROM meta_instagram_connections
       WHERE workspace_id = $1 AND instagram_account_id = $2 LIMIT 1`,
      [params.workspaceId, params.account.instagramAccountId]
    );

    this.logger.info(
      'meta-instagram',
      `Connected Instagram professional account @${params.account.username ?? params.account.instagramAccountId} via Meta Unified Login.`,
      {
        workspaceId: params.workspaceId,
        metaBusinessId: params.account.metaBusinessId,
        instagramAccountId: params.account.instagramAccountId,
        webhookSubscribed,
      }
    );

    return this.mapConnectionRow(rowRes.rows[0]);
  }

  private async syncMetaAccountToSocialAccounts(params: {
    account: MetaAuthorizedInstagramAccount;
    grantedPermissions: string[];
    missingPermissions: string[];
    status: MetaConnectionStatus;
    nowIso: string;
  }): Promise<void> {
    const health =
      params.status === 'connected'
        ? 'connected'
        : params.status === 'missing_permissions'
          ? 'missing_permissions'
          : 'reconnection_required';
    const mappedStatus = params.status === 'connected' ? 'verified' : 'expired';
    const healthDetailsJson = JSON.stringify({
      provider: 'meta_unified_login',
      metaBusinessId: params.account.metaBusinessId,
      canPost: !params.missingPermissions.includes('instagram_content_publish'),
      canFetchAnalytics: !params.missingPermissions.includes('instagram_manage_insights'),
      needsReconnect: params.status !== 'connected',
      missingPermissions: params.missingPermissions,
      issues:
        params.missingPermissions.length > 0
          ? [`Missing Meta permissions: ${params.missingPermissions.join(', ')}`]
          : [],
    });
    const metadataJson = JSON.stringify({
      metaBusinessId: params.account.metaBusinessId,
      metaBusinessName: params.account.metaBusinessName,
      isBusinessAccount: params.account.accountType === 'business',
      instagramScopedId: params.account.instagramAccountId,
    });
    const profileUrl = params.account.username
      ? `https://www.instagram.com/${encodeURIComponent(params.account.username)}/`
      : null;

    const existing = await this.dbCtx.pool.query<{ id: string }>(
      `SELECT id FROM social_accounts WHERE platform = 'instagram' ORDER BY updated_at DESC LIMIT 1`
    );

    if (existing.rows[0]) {
      await this.dbCtx.pool.query(
        `UPDATE social_accounts
         SET account_identifier = $2,
             username = $3,
             display_name = $4,
             profile_picture_url = COALESCE($5, profile_picture_url),
             external_provider = 'meta',
             external_profile_id = $6,
             connection_health = $7,
             health_details_json = $8,
             connection_type = 'official_oauth',
             granted_permissions_json = $9,
             account_type = $10,
             integration_lane = 'business',
             platform_user_id = $2,
             profile_url = $11,
             account_metadata_json = $12,
             status = $13,
             last_verified_at = $14,
             updated_at = $14
         WHERE id = $1`,
        [
          existing.rows[0].id,
          params.account.instagramAccountId,
          params.account.username,
          params.account.displayName,
          params.account.profilePictureUrl,
          params.account.metaBusinessId,
          health,
          healthDetailsJson,
          JSON.stringify(params.grantedPermissions),
          params.account.accountType,
          profileUrl,
          metadataJson,
          mappedStatus,
          params.nowIso,
        ]
      );
    } else {
      await this.dbCtx.pool.query(
        `INSERT INTO social_accounts (
           id, platform, account_identifier, username, display_name, profile_picture_url,
           external_provider, external_profile_id, connection_health, health_details_json,
           connection_type, granted_permissions_json, account_type, integration_lane,
           platform_user_id, profile_url, account_metadata_json, status, last_verified_at,
           supported_operations_json, created_at, updated_at
         ) VALUES ($1,'instagram',$2,$3,$4,$5,'meta',$6,$7,$8,'official_oauth',$9,$10,'business',$2,$11,$12,$13,$14,'[]',$14,$14)`,
        [
          `social_meta_ig_${crypto.randomUUID().slice(0, 8)}`,
          params.account.instagramAccountId,
          params.account.username,
          params.account.displayName,
          params.account.profilePictureUrl,
          params.account.metaBusinessId,
          health,
          healthDetailsJson,
          JSON.stringify(params.grantedPermissions),
          params.account.accountType,
          profileUrl,
          metadataJson,
          mappedStatus,
          params.nowIso,
        ]
      );
    }
  }

  /**
   * Server-side helper for sibling Meta feature modules (publishing, analytics, discovery, hashtags).
   * Never expose accessToken to IPC, renderer, URLs, or logs.
   */
  async resolveServerExecutionContext(params: {
    workspaceId?: string;
    instagramAccountId?: string;
  } = {}): Promise<{
    conn: MetaInstagramConnectionDTO;
    accessToken: string;
    cfg: MetaInstagramConfig;
    client: MetaInstagramGraphClient;
  }> {
    const ctx = await this.getAuthorizedConnectionWithToken(params);
    return { ...ctx, client: this.getClient(ctx.cfg) };
  }

  async handleServerAuthError(
    workspaceId: string,
    instagramAccountId: string,
    err: unknown
  ): Promise<void> {
    if (err instanceof MetaGraphApiError && err.isAuthError) {
      await this.pauseAccountOnAuthFailure(workspaceId, instagramAccountId, err);
    }
  }

  /**
   * Loads an authorized connection for the given workspace and decrypts its token server-side ONLY.
   */
  private async getAuthorizedConnectionWithToken(params: {
    workspaceId?: string;
    instagramAccountId?: string;
  }): Promise<{ conn: MetaInstagramConnectionDTO; accessToken: string; cfg: MetaInstagramConfig }> {
    const cfg = this.getConfig();
    if (!cfg.configured) {
      throw new Error(`Meta setup required. Missing: ${cfg.missingKeys.join(', ')}.`);
    }
    const wsId = this.resolveWorkspaceId(params.workspaceId);

    const res = params.instagramAccountId
      ? await this.dbCtx.pool.query<Record<string, unknown>>(
          `SELECT * FROM meta_instagram_connections
           WHERE workspace_id = $1 AND instagram_account_id = $2 AND status <> 'disconnected'
           LIMIT 1`,
          [wsId, params.instagramAccountId]
        )
      : await this.dbCtx.pool.query<Record<string, unknown>>(
          `SELECT * FROM meta_instagram_connections
           WHERE workspace_id = $1 AND status = 'connected'
           ORDER BY updated_at DESC LIMIT 1`,
          [wsId]
        );

    const row = res.rows[0];
    if (!row) {
      throw new Error(
        params.instagramAccountId
          ? `Instagram account ${params.instagramAccountId} is not authorized in workspace "${wsId}".`
          : `No active Meta Instagram connection found in workspace "${wsId}".`
      );
    }
    const conn = this.mapConnectionRow(row);
    if (conn.status === 'revoked' || conn.status === 'expired' || conn.status === 'paused') {
      throw new Error(
        `Instagram account @${conn.username ?? conn.instagramAccountId} requires Meta reconnection (${conn.status}).`
      );
    }
    const accessToken = decryptMetaToken(String(row.encrypted_access_token), cfg.tokenEncryptionKey);
    return { conn, accessToken, cfg };
  }

  /**
   * Pauses an Instagram account and its scheduled jobs / pending replies on Meta authorization failure
   * without touching TikTok jobs or other workspaces.
   */
  private async pauseAccountOnAuthFailure(
    workspaceId: string,
    instagramAccountId: string,
    err: MetaGraphApiError
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const nextStatus: MetaConnectionStatus =
      err.metaCode === 10 || err.metaCode === 200 ? 'missing_permissions' : 'revoked';
    const reason = `Meta authorization failed (${err.metaCode ?? err.httpStatus}): ${err.message}. Reconnect with Meta to resume.`;

    await this.dbCtx.pool.query(
      `UPDATE meta_instagram_connections
       SET status = $3, last_error = $4, paused_reason = $4, updated_at = $5
       WHERE workspace_id = $1 AND instagram_account_id = $2`,
      [workspaceId, instagramAccountId, nextStatus, reason, nowIso]
    );

    await this.dbCtx.pool.query(
      `UPDATE social_accounts
       SET status = 'expired',
           connection_health = $2::text,
           health_details_json = json_build_object('needsReconnect', true, 'issues', json_build_array($3::text))::text,
           updated_at = $4::text
       WHERE platform = 'instagram' AND external_provider = 'meta' AND account_identifier = $1::text`,
      [instagramAccountId, nextStatus === 'missing_permissions' ? 'missing_permissions' : 'reconnection_required', reason, nowIso]
    );

    await this.dbCtx.pool.query(
      `UPDATE inbox_pending_replies pr
       SET status = 'paused_for_review', last_error = $2, updated_at = $3
       FROM inbox_conversations c
       WHERE pr.conversation_id = c.id
         AND pr.platform = 'instagram'
         AND c.account_id = $1
         AND pr.status = 'pending'`,
      [instagramAccountId, reason, nowIso]
    );

    await this.dbCtx.pool.query(
      `UPDATE scheduled_jobs
       SET enabled = FALSE, updated_at = $1
       WHERE enabled = TRUE
         AND (lower(job_type) LIKE '%instagram%' OR (payload_json ILIKE '%"platform":"instagram"%' AND payload_json NOT ILIKE '%tiktok%'))`,
      [nowIso]
    );

    this.logger.warn('meta-instagram', `Paused Instagram account ${instagramAccountId} due to Meta auth error.`, {
      workspaceId,
      instagramAccountId,
      nextStatus,
      metaCode: err.metaCode,
    });
  }

  /**
   * Verifies token validity and granted permissions against Meta /debug_token.
   */
  async verifyConnection(params: {
    workspaceId?: string;
    instagramAccountId: string;
  }): Promise<MetaInstagramConnectionDTO> {
    const cfg = this.getConfig();
    if (!cfg.configured) {
      throw new Error(`Meta setup required. Missing: ${cfg.missingKeys.join(', ')}.`);
    }
    const wsId = this.resolveWorkspaceId(params.workspaceId);
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM meta_instagram_connections WHERE workspace_id = $1 AND instagram_account_id = $2 LIMIT 1`,
      [wsId, params.instagramAccountId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error(`Instagram connection ${params.instagramAccountId} not found in workspace "${wsId}".`);
    }

    const nowIso = new Date().toISOString();
    const accessToken = decryptMetaToken(String(row.encrypted_access_token), cfg.tokenEncryptionKey);
    const client = this.getClient(cfg);

    try {
      const debug = await client.debugToken({
        accessToken,
        appId: cfg.appId,
        appSecret: cfg.appSecret,
      });

      if (!debug.isValid) {
        const authErr = new MetaGraphApiError({
          message: 'Access token has expired or been revoked by the user or Meta Business Portfolio.',
          httpStatus: 401,
          metaCode: 190,
        });
        await this.pauseAccountOnAuthFailure(wsId, params.instagramAccountId, authErr);
      } else {
        const grantedLower = new Set(debug.scopes.map((s) => s.toLowerCase()));
        const missing = META_INSTAGRAM_REQUIRED_PERMISSIONS.filter((p) => !grantedLower.has(p.toLowerCase()));
        const nextStatus: MetaConnectionStatus = missing.length > 0 ? 'missing_permissions' : 'connected';
        await this.dbCtx.pool.query(
          `UPDATE meta_instagram_connections
           SET status = $3,
               granted_permissions_json = $4,
               missing_permissions_json = $5,
               last_error = $6,
               paused_reason = CASE WHEN $3 = 'connected' THEN NULL ELSE paused_reason END,
               last_verified_at = $7,
               updated_at = $7
           WHERE workspace_id = $1 AND instagram_account_id = $2`,
          [
            wsId,
            params.instagramAccountId,
            nextStatus,
            JSON.stringify(debug.scopes),
            JSON.stringify(missing),
            missing.length > 0 ? `Missing permissions: ${missing.join(', ')}` : null,
            nowIso,
          ]
        );
      }
    } catch (err) {
      if (err instanceof MetaGraphApiError && err.isAuthError) {
        await this.pauseAccountOnAuthFailure(wsId, params.instagramAccountId, err);
      } else {
        throw err;
      }
    }

    const updated = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT id, workspace_id, meta_business_id, meta_business_name, instagram_account_id,
              username, display_name, profile_picture_url, account_type, token_group_id,
              granted_permissions_json, missing_permissions_json, webhook_subscribed,
              status, last_error, paused_reason, last_verified_at, updated_at
       FROM meta_instagram_connections WHERE workspace_id = $1 AND instagram_account_id = $2 LIMIT 1`,
      [wsId, params.instagramAccountId]
    );
    return this.mapConnectionRow(updated.rows[0]);
  }

  // =========================================================================
  // Official Meta Graph API Operations (with Write-Timeout Reconciliation)
  // =========================================================================

  private hashPayload(payload: unknown): string {
    return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 32);
  }

  async publishMedia(params: {
    workspaceId?: string;
    instagramAccountId?: string;
    mediaType: 'IMAGE' | 'REELS' | 'STORIES' | 'CAROUSEL';
    imageUrl?: string;
    videoUrl?: string;
    caption?: string;
    children?: string[];
    idempotencyKey?: string;
  }): Promise<{ published: boolean; mediaId: string; reconciled?: boolean }> {
    const { conn, accessToken, cfg } = await this.getAuthorizedConnectionWithToken({
      workspaceId: params.workspaceId,
      instagramAccountId: params.instagramAccountId,
    });
    const client = this.getClient(cfg);
    const idempKey = params.idempotencyKey ?? `pub:${conn.workspaceId}:${conn.instagramAccountId}:${crypto.randomUUID()}`;
    const payloadHash = this.hashPayload({
      mediaType: params.mediaType,
      imageUrl: params.imageUrl,
      videoUrl: params.videoUrl,
      caption: params.caption,
    });
    const nowIso = new Date().toISOString();

    const prev = await this.dbCtx.pool.query<{ status: string; external_id: string | null }>(
      `SELECT status, external_id FROM meta_write_reconciliation WHERE idempotency_key = $1 LIMIT 1`,
      [idempKey]
    );
    if (prev.rows[0]?.status === 'reconciled_sent' && prev.rows[0].external_id) {
      return { published: true, mediaId: prev.rows[0].external_id, reconciled: true };
    }

    await this.dbCtx.pool.query(
      `INSERT INTO meta_write_reconciliation (
         idempotency_key, workspace_id, instagram_account_id, operation_type, target_id, payload_hash, status, created_at, updated_at
       ) VALUES ($1,$2,$3,'publish_media',NULL,$4,'submitted',$5,$5)
       ON CONFLICT (idempotency_key) DO UPDATE SET status='submitted', updated_at=$5`,
      [idempKey, conn.workspaceId, conn.instagramAccountId, payloadHash, nowIso]
    );

    try {
      const container = await client.createMediaContainer({
        instagramAccountId: conn.instagramAccountId,
        accessToken,
        mediaType: params.mediaType,
        imageUrl: params.imageUrl,
        videoUrl: params.videoUrl,
        caption: params.caption,
        children: params.children,
      });
      const published = await client.publishMediaContainer({
        instagramAccountId: conn.instagramAccountId,
        accessToken,
        creationId: container.id,
      });
      await this.dbCtx.pool.query(
        `UPDATE meta_write_reconciliation SET status='reconciled_sent', external_id=$2, updated_at=$3 WHERE idempotency_key=$1`,
        [idempKey, published.id, new Date().toISOString()]
      );
      return { published: true, mediaId: published.id };
    } catch (err) {
      if (err instanceof MetaGraphApiError && err.isAuthError) {
        await this.pauseAccountOnAuthFailure(conn.workspaceId, conn.instagramAccountId, err);
        throw err;
      }
      // If publish timed out after submission, reconcile against recent media BEFORE allowing another write!
      if (err instanceof MetaGraphApiError && err.isTimeout && params.caption) {
        const recent = await client.listRecentMedia(conn.instagramAccountId, accessToken, 10).catch(() => []);
        const match = recent.find((m) => (m.caption ?? '').trim() === params.caption!.trim());
        if (match) {
          await this.dbCtx.pool.query(
            `UPDATE meta_write_reconciliation SET status='reconciled_sent', external_id=$2, updated_at=$3 WHERE idempotency_key=$1`,
            [idempKey, match.id, new Date().toISOString()]
          );
          return { published: true, mediaId: match.id, reconciled: true };
        }
      }
      await this.dbCtx.pool.query(
        `UPDATE meta_write_reconciliation SET status='failed', error_message=$2, updated_at=$3 WHERE idempotency_key=$1`,
        [idempKey, err instanceof Error ? err.message : String(err), new Date().toISOString()]
      );
      throw err;
    }
  }

  async replyToComment(params: {
    workspaceId?: string;
    instagramAccountId?: string;
    commentId: string;
    message: string;
    idempotencyKey?: string;
  }): Promise<{ sent: boolean; replyId: string; reconciled?: boolean }> {
    const { conn, accessToken, cfg } = await this.getAuthorizedConnectionWithToken({
      workspaceId: params.workspaceId,
      instagramAccountId: params.instagramAccountId,
    });
    const client = this.getClient(cfg);
    const idempKey = params.idempotencyKey ?? `cmt:${conn.workspaceId}:${params.commentId}:${this.hashPayload(params.message)}`;
    const nowIso = new Date().toISOString();

    const prev = await this.dbCtx.pool.query<{ status: string; external_id: string | null }>(
      `SELECT status, external_id FROM meta_write_reconciliation WHERE idempotency_key = $1 LIMIT 1`,
      [idempKey]
    );
    if (prev.rows[0]?.status === 'reconciled_sent' && prev.rows[0].external_id) {
      return { sent: true, replyId: prev.rows[0].external_id, reconciled: true };
    }

    await this.dbCtx.pool.query(
      `INSERT INTO meta_write_reconciliation (
         idempotency_key, workspace_id, instagram_account_id, operation_type, target_id, payload_hash, status, created_at, updated_at
       ) VALUES ($1,$2,$3,'comment_reply',$4,$5,'submitted',$6,$6)
       ON CONFLICT (idempotency_key) DO UPDATE SET status='submitted', updated_at=$6`,
      [idempKey, conn.workspaceId, conn.instagramAccountId, params.commentId, this.hashPayload(params.message), nowIso]
    );

    try {
      const res = await client.replyToComment({
        commentId: params.commentId,
        accessToken,
        message: params.message,
      });
      await this.dbCtx.pool.query(
        `UPDATE meta_write_reconciliation SET status='reconciled_sent', external_id=$2, updated_at=$3 WHERE idempotency_key=$1`,
        [idempKey, res.id, new Date().toISOString()]
      );
      return { sent: true, replyId: res.id };
    } catch (err) {
      if (err instanceof MetaGraphApiError && err.isAuthError) {
        await this.pauseAccountOnAuthFailure(conn.workspaceId, conn.instagramAccountId, err);
        throw err;
      }
      if (err instanceof MetaGraphApiError && err.isTimeout) {
        const replies = await client.listCommentReplies(params.commentId, accessToken, 15).catch(() => []);
        const match = replies.find((r) => (r.text ?? '').trim() === params.message.trim());
        if (match) {
          await this.dbCtx.pool.query(
            `UPDATE meta_write_reconciliation SET status='reconciled_sent', external_id=$2, updated_at=$3 WHERE idempotency_key=$1`,
            [idempKey, match.id, new Date().toISOString()]
          );
          return { sent: true, replyId: match.id, reconciled: true };
        }
      }
      await this.dbCtx.pool.query(
        `UPDATE meta_write_reconciliation SET status='failed', error_message=$2, updated_at=$3 WHERE idempotency_key=$1`,
        [idempKey, err instanceof Error ? err.message : String(err), new Date().toISOString()]
      );
      throw err;
    }
  }

  private formatMetaMessagingError(err: unknown): {
    message: string;
    httpStatus: number | null;
    metaCode: number | null;
    metaSubcode: number | null;
  } {
    if (err instanceof MetaGraphApiError) {
      const code = err.metaCode;
      const subcode = err.metaSubcode;
      const raw = err.message || `Meta Graph API HTTP ${err.httpStatus}`;
      let hint = '';
      if (subcode === 2534022 || /outside of allowed window|24[\s-]?hour/i.test(raw)) {
        hint = 'Meta 24-hour messaging window has closed. The recipient must send a new message first.';
      } else if (subcode === 2534068 || /allow access to messages|connected tools/i.test(raw)) {
        hint =
          'Enable "Allow access to messages" in the Instagram mobile app (Settings → Messages and story replies → Message controls → Connected tools).';
      } else if (subcode === 2534014 || subcode === 2018001 || /no matching user|invalid recipient|cannot find user/i.test(raw)) {
        hint =
          'Recipient ID is not a valid Instagram-Scoped ID (IGSID) for this connected Meta account (or the user has not messaged this account yet).';
      } else if (code === 10 || code === 200 || /permission|development mode|tester/i.test(raw)) {
        hint =
          'Meta rejected the request due to permissions or Development Mode restrictions. In Development Mode, only App Admins, Developers, and Testers can receive messages.';
      } else if (code === 190 || err.httpStatus === 401) {
        hint = 'Meta access token expired or was revoked. Reconnect Instagram in Social Accounts settings.';
      }
      const metaTag =
        code !== null
          ? ` [HTTP ${err.httpStatus}, Meta code ${code}${subcode !== null ? `, subcode ${subcode}` : ''}]`
          : err.httpStatus
            ? ` [HTTP ${err.httpStatus}]`
            : '';
      return {
        message: hint ? `${hint} (${raw}${metaTag})` : `${raw}${metaTag}`,
        httpStatus: err.httpStatus || null,
        metaCode: code,
        metaSubcode: subcode,
      };
    }
    return {
      message: err instanceof Error ? err.message : String(err),
      httpStatus: null,
      metaCode: null,
      metaSubcode: null,
    };
  }

  async sendDirectMessageReply(params: {
    workspaceId?: string;
    instagramAccountId?: string;
    recipientId: string;
    conversationId?: string;
    message: string;
    lastInboundAt?: string | null;
    idempotencyKey?: string;
  }): Promise<{ sent: boolean; messageId: string; endpoint: string; httpStatus: number; reconciled?: boolean }> {
    // Enforce Meta's 24-hour standard messaging window
    if (params.lastInboundAt) {
      const inboundMs = Date.parse(params.lastInboundAt);
      if (Number.isFinite(inboundMs) && Date.now() - inboundMs > META_DM_WINDOW_MS) {
        throw new Error(
          'Meta 24-hour messaging window has expired for this Instagram conversation. Cold or out-of-window DMs are blocked.'
        );
      }
    }

    const { conn, accessToken, cfg } = await this.getAuthorizedConnectionWithToken({
      workspaceId: params.workspaceId,
      instagramAccountId: params.instagramAccountId,
    });
    const client = this.getClient(cfg);
    const endpoint = `https://graph.facebook.com/${cfg.graphApiVersion}/${conn.instagramAccountId}/messages`;
    const idempKey = params.idempotencyKey ?? `dm:${conn.workspaceId}:${params.recipientId}:${this.hashPayload(params.message)}`;
    const nowIso = new Date().toISOString();

    const prev = await this.dbCtx.pool.query<{ status: string; external_id: string | null }>(
      `SELECT status, external_id FROM meta_write_reconciliation WHERE idempotency_key = $1 LIMIT 1`,
      [idempKey]
    );
    if (prev.rows[0]?.status === 'reconciled_sent' && prev.rows[0].external_id) {
      return { sent: true, messageId: prev.rows[0].external_id, endpoint, httpStatus: 200, reconciled: true };
    }

    await this.dbCtx.pool.query(
      `INSERT INTO meta_write_reconciliation (
         idempotency_key, workspace_id, instagram_account_id, operation_type, target_id, payload_hash, status, created_at, updated_at
       ) VALUES ($1,$2,$3,'dm_reply',$4,$5,'submitted',$6,$6)
       ON CONFLICT (idempotency_key) DO UPDATE SET status='submitted', error_message=NULL, updated_at=$6`,
      [idempKey, conn.workspaceId, conn.instagramAccountId, params.recipientId, this.hashPayload(params.message), nowIso]
    );

    try {
      const res = await client.sendDirectMessage({
        instagramAccountId: conn.instagramAccountId,
        accessToken,
        recipientId: params.recipientId,
        message: params.message,
      });
      const extId = String(res.message_id ?? res.id ?? '').trim();
      if (!extId) {
        throw new MetaGraphApiError({
          message: 'Meta Graph API returned HTTP 200 without a valid message_id; delivery cannot be confirmed.',
          httpStatus: 502,
        });
      }
      await this.dbCtx.pool.query(
        `UPDATE meta_write_reconciliation SET status='reconciled_sent', external_id=$2, error_message=NULL, updated_at=$3 WHERE idempotency_key=$1`,
        [idempKey, extId, new Date().toISOString()]
      );
      this.logger.info('meta-instagram', 'Meta accepted outbound Instagram DM.', {
        endpoint,
        httpStatus: 200,
        instagramAccountId: conn.instagramAccountId,
        hasMessageId: true,
      });
      return { sent: true, messageId: extId, endpoint, httpStatus: 200 };
    } catch (err) {
      if (err instanceof MetaGraphApiError && err.isAuthError) {
        await this.pauseAccountOnAuthFailure(conn.workspaceId, conn.instagramAccountId, err);
      }
      if (err instanceof MetaGraphApiError && err.isTimeout && params.conversationId) {
        const msgs = await client.listConversationMessages(params.conversationId, accessToken, 10).catch(() => []);
        const match = msgs.find((m) => (m.message ?? '').trim() === params.message.trim());
        if (match?.id) {
          await this.dbCtx.pool.query(
            `UPDATE meta_write_reconciliation SET status='reconciled_sent', external_id=$2, error_message=NULL, updated_at=$3 WHERE idempotency_key=$1`,
            [idempKey, match.id, new Date().toISOString()]
          );
          return { sent: true, messageId: match.id, endpoint, httpStatus: 200, reconciled: true };
        }
      }
      const formatted = this.formatMetaMessagingError(err);
      this.logger.warn('meta-instagram', `Outbound Instagram DM rejected by Meta: ${formatted.message}`, {
        endpoint,
        httpStatus: formatted.httpStatus,
        metaCode: formatted.metaCode,
        metaSubcode: formatted.metaSubcode,
      });
      await this.dbCtx.pool.query(
        `UPDATE meta_write_reconciliation SET status='failed', error_message=$2, updated_at=$3 WHERE idempotency_key=$1`,
        [idempKey, formatted.message, new Date().toISOString()]
      );
      throw new Error(formatted.message);
    }
  }

  async fetchInboxSnapshot(params: { workspaceId?: string; instagramAccountId?: string; background?: boolean } = {}): Promise<{
    account: MetaInstagramConnectionDTO;
    conversations: Array<{
      id: string;
      updatedTime: string | null;
      unreadCount: number | null;
      participants: Array<{ id: string; username: string | null; name: string | null }>;
      messages: Array<{ id: string; text: string; createdTime: string | null; senderId: string | null; senderUsername: string | null; senderName: string | null }>;
    }>;
    mediaComments: Array<{
      mediaId: string;
      mediaCaption: string | null;
      permalink: string | null;
      comments: Array<{ id: string; text: string; username: string | null; senderId: string | null; timestamp: string | null }>;
    }>;
  }> {
    const { conn, accessToken, cfg } = await this.getAuthorizedConnectionWithToken(params);
    const client = this.getClient(cfg);

    try {
      const pageCount = params.background ? 1 : 5;
      const rawConvs = await client.listConversations(conn.instagramAccountId, accessToken, params.background ? 4 : 20, pageCount);
      const conversations = [];
      for (const c of rawConvs) {
        const msgs = await client.listConversationMessages(c.id, accessToken, params.background ? 20 : 25, pageCount);
        conversations.push({
          id: c.id,
          updatedTime: c.updated_time ?? null,
          unreadCount: typeof c.unread_count === 'number' ? c.unread_count : null,
          participants: (c.participants?.data ?? []).map((p) => ({
            id: String(p.id ?? ''),
            username: p.username ?? null,
            name: p.name ?? null,
          })),
          messages: msgs.map((m) => {
            const rawText = (m.message ?? '').trim();
            const att = m.attachments?.data?.[0];
            const attFallback = att
              ? att.image_data?.url || (att.mime_type ?? '').startsWith('image/')
                ? '[Image]'
                : att.video_data?.url || (att.mime_type ?? '').startsWith('video/')
                  ? '[Video]'
                  : `[Attachment${att.name ? `: ${att.name}` : ''}]`
              : '';
            return {
              id: m.id,
              text: rawText || attFallback,
              createdTime: m.created_time ?? null,
              senderId: m.from?.id ?? null,
              senderUsername: m.from?.username ?? null,
              senderName: m.from?.name ?? null,
            };
          }),
        });
      }

      const rawMedia = await client.listRecentMedia(conn.instagramAccountId, accessToken, params.background ? 2 : 10).catch(() => []);
      const mediaComments = [];
      for (const m of rawMedia) {
        const comments = await client.listMediaComments(m.id, accessToken, 20).catch(() => []);
        if (comments.length === 0) continue;
        mediaComments.push({
          mediaId: m.id,
          mediaCaption: m.caption ?? null,
          permalink: m.permalink ?? null,
          comments: comments.map((cm) => ({
            id: cm.id,
            text: cm.text ?? '',
            username: cm.username ?? cm.from?.username ?? null,
            senderId: cm.from?.id ?? null,
            timestamp: cm.timestamp ?? null,
          })),
        });
      }

      return { account: conn, conversations, mediaComments };
    } catch (err) {
      if (err instanceof MetaGraphApiError && err.isAuthError) {
        await this.pauseAccountOnAuthFailure(conn.workspaceId, conn.instagramAccountId, err);
      }
      throw err;
    }
  }

  async getAccountInsights(params: {
    workspaceId?: string;
    instagramAccountId?: string;
    period?: 'day' | 'week' | 'days_28';
  } = {}): Promise<
    Array<{
      name: string;
      period?: string;
      values?: Array<{ value: number; end_time?: string }>;
      total_value?: { value?: number };
    }>
  > {
    const { conn, accessToken, cfg } = await this.getAuthorizedConnectionWithToken(params);
    const client = this.getClient(cfg);
    try {
      return await client.getAccountInsights({
        instagramAccountId: conn.instagramAccountId,
        accessToken,
        period: params.period,
      });
    } catch (err) {
      if (err instanceof MetaGraphApiError && err.isAuthError) {
        await this.pauseAccountOnAuthFailure(conn.workspaceId, conn.instagramAccountId, err);
      }
      throw err;
    }
  }

  // =========================================================================
  // Meta Webhooks (GET Challenge + POST X-Hub-Signature-256 + Deduplication)
  // =========================================================================

  verifyWebhookChallenge(params: {
    mode?: string;
    verifyToken?: string;
    challenge?: string;
  }): { ok: boolean; challenge?: string } {
    const cfg = this.getConfig();
    if (!cfg.webhookVerifyToken) {
      void this.recordWebhookStatus({ error: 'Webhook verify token is not configured in SocialScout.' });
      return { ok: false };
    }
    if (params.mode !== 'subscribe' || !params.verifyToken || !params.challenge) {
      void this.recordWebhookStatus({ error: 'Invalid webhook verification query parameters.' });
      return { ok: false };
    }
    const a = Buffer.from(params.verifyToken, 'utf8');
    const b = Buffer.from(cfg.webhookVerifyToken, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      void this.recordWebhookStatus({ error: 'Webhook verify token mismatch (HTTP 403).' });
      this.logger.warn('meta-instagram', 'Rejected Meta webhook verification challenge: token mismatch.');
      return { ok: false };
    }
    const nowIso = new Date().toISOString();
    void this.recordWebhookStatus({ verifiedAt: nowIso, error: null });
    this.logger.info('meta-instagram', 'Verified Meta Instagram webhook handshake challenge (HTTP 200).');
    return { ok: true, challenge: params.challenge };
  }

  async handleWebhookEvent(params: {
    rawBody: string | Buffer;
    signatureHeader?: string;
    payload: Record<string, unknown>;
  }): Promise<{
    accepted: boolean;
    processed: number;
    duplicates: number;
    ignoredUnauthorized: number;
    reason?: string;
  }> {
    const nowIso = new Date().toISOString();
    const cfg = this.getConfig();
    if (!cfg.appSecret) {
      await this.recordWebhookStatus({
        receivedAt: nowIso,
        incReceived: 1,
        incFailed: 1,
        error: 'META_APP_SECRET not configured',
      });
      this.logger.warn('meta-instagram', 'Rejected Meta webhook POST: META_APP_SECRET not configured.');
      return { accepted: false, processed: 0, duplicates: 0, ignoredUnauthorized: 0, reason: 'META_APP_SECRET not configured' };
    }

    if (!verifyMetaWebhookSignature(params.rawBody, params.signatureHeader, cfg.appSecret)) {
      await this.recordWebhookStatus({
        receivedAt: nowIso,
        incReceived: 1,
        incFailed: 1,
        error: 'Invalid X-Hub-Signature-256 signature on incoming webhook POST.',
      });
      this.logger.warn('meta-instagram', 'Rejected Meta webhook POST: Invalid X-Hub-Signature-256 signature.', {
        hasSignatureHeader: Boolean(params.signatureHeader),
      });
      return { accepted: false, processed: 0, duplicates: 0, ignoredUnauthorized: 0, reason: 'Invalid X-Hub-Signature-256' };
    }

    await this.recordWebhookStatus({ receivedAt: nowIso, incReceived: 1 });

    if (params.payload.object !== 'instagram') {
      this.logger.info('meta-instagram', 'Ignored non-instagram Meta webhook POST.', {
        object: String(params.payload.object ?? 'unknown'),
      });
      return { accepted: true, processed: 0, duplicates: 0, ignoredUnauthorized: 0, reason: 'Ignored non-instagram webhook object' };
    }

    const entries = Array.isArray(params.payload.entry)
      ? (params.payload.entry as Array<Record<string, unknown>>)
      : [];

    let processed = 0;
    let duplicates = 0;
    let ignoredUnauthorized = 0;
    let incomingMessageReceived = false;

    for (const entry of entries) {
      const entryId = String(entry.id ?? '').trim();
      const messagingArr = Array.isArray(entry.messaging)
        ? (entry.messaging as Array<Record<string, unknown>>)
        : [];
      const recipientCandidates = new Set<string>();
      if (entryId) recipientCandidates.add(entryId);
      for (const m of messagingArr) {
        const recId = String((m.recipient as { id?: string } | undefined)?.id ?? '').trim();
        if (recId) recipientCandidates.add(recId);
      }
      if (recipientCandidates.size === 0) continue;

      // Route strictly to authorized account + workspace (matching entry.id or messaging.recipient.id)
      const connRes = await this.dbCtx.pool.query<{
        workspace_id: string;
        instagram_account_id: string;
        username: string | null;
        status: string;
      }>(
        `SELECT workspace_id, instagram_account_id, username, status FROM meta_instagram_connections
         WHERE instagram_account_id = ANY($1::text[]) AND status = 'connected'
         LIMIT 1`,
        [Array.from(recipientCandidates)]
      );
      const conn = connRes.rows[0];
      if (!conn) {
        ignoredUnauthorized += 1;
        this.logger.warn('meta-instagram', 'Ignored incoming Meta webhook: entry/recipient ID did not match any connected Instagram account.', {
          candidateIds: Array.from(recipientCandidates),
        });
        continue;
      }
      const igAccountId = conn.instagram_account_id;

      // 1. Messaging events (Direct Messages + delivery/read receipts)
      const messaging = messagingArr;
      for (const m of messaging) {
        const senderId = String((m.sender as { id?: string } | undefined)?.id ?? '').trim();

        // 1a. Delivery receipt -> mark matching outbound messages as 'delivered'
        const deliveryObj = (m.delivery && typeof m.delivery === 'object' ? m.delivery : null) as {
          mids?: string[];
          watermark?: number;
        } | null;
        if (deliveryObj) {
          const mids = Array.isArray(deliveryObj.mids) ? deliveryObj.mids.filter((x) => typeof x === 'string' && x.trim()) : [];
          if (mids.length > 0) {
            await this.dbCtx.pool.query(
              `UPDATE inbox_messages
               SET delivery_status = 'delivered'
               WHERE platform = 'instagram' AND direction = 'outbound'
                 AND external_message_id = ANY($1::text[])
                 AND delivery_status IN ('sending', 'accepted', 'sent')`,
              [mids]
            );
            processed += 1;
          }
          continue;
        }

        // 1b. Read/seen receipt -> mark outbound messages up to watermark as 'seen'
        const readObj = (m.read && typeof m.read === 'object' ? m.read : null) as {
          mid?: string;
          watermark?: number;
        } | null;
        if (readObj) {
          if (readObj.mid) {
            await this.dbCtx.pool.query(
              `UPDATE inbox_messages
               SET delivery_status = 'seen'
               WHERE platform = 'instagram' AND direction = 'outbound'
                 AND external_message_id = $1
                 AND delivery_status IN ('sending', 'accepted', 'sent', 'delivered')`,
              [readObj.mid]
            );
            processed += 1;
          } else if (typeof readObj.watermark === 'number' && senderId) {
            const wmIso = new Date(readObj.watermark > 1e12 ? readObj.watermark : readObj.watermark * 1000).toISOString();
            await this.dbCtx.pool.query(
              `UPDATE inbox_messages m
               SET delivery_status = 'seen'
               FROM inbox_conversations c
               WHERE m.conversation_id = c.id
                 AND c.platform = 'instagram'
                 AND c.sender_id = $1
                 AND m.direction = 'outbound'
                 AND m.created_at <= $2
                 AND m.delivery_status IN ('sending', 'accepted', 'sent', 'delivered')`,
              [senderId, wmIso]
            );
            processed += 1;
          }
          continue;
        }

        const msgObj = (m.message && typeof m.message === 'object' ? m.message : null) as Record<string, unknown> | null;
        if (!msgObj || msgObj.is_echo) continue; // Ignore echoes of our own outbound messages
        const mid = String(msgObj.mid ?? '').trim();
        const rawText = String(msgObj.text ?? '').trim();
        const hasAttachments = Array.isArray(msgObj.attachments) && msgObj.attachments.length > 0;
        const text = rawText || (hasAttachments ? '[Attachment]' : '');
        if (!mid || !senderId || !text) continue;

        const eventId = `meta_dm:${igAccountId}:${mid}`;
        const already = await this.dbCtx.pool.query(
          `SELECT event_id FROM meta_webhook_events WHERE event_id = $1 LIMIT 1`,
          [eventId]
        );
        if (already.rows.length > 0) {
          duplicates += 1;
          continue;
        }

        const tsMs = typeof m.timestamp === 'number' ? m.timestamp : Date.now();
        const normalized: MetaWebhookNormalizedEvent = {
          eventId: mid,
          workspaceId: conn.workspace_id,
          instagramAccountId: igAccountId,
          accountUsername: conn.username,
          eventType: 'messages',
          conversationId: `meta_dm_${igAccountId}_${senderId}`,
          senderId,
          senderUsername: null,
          mediaId: null,
          commentId: null,
          parentCommentId: null,
          text,
          timestampIso: new Date(tsMs > 1e12 ? tsMs : tsMs * 1000).toISOString(),
        };
        try {
          for (const listener of this.webhookListeners) {
            await listener(normalized);
          }
          // Mark processed ONLY AFTER durable persistence succeeds so failed ingestions can be retried!
          await this.dbCtx.pool.query(
            `INSERT INTO meta_webhook_events (event_id, workspace_id, instagram_account_id, event_type, processed_at)
             VALUES ($1, $2, $3, 'messages', $4)
             ON CONFLICT (event_id) DO NOTHING`,
            [eventId, conn.workspace_id, igAccountId, nowIso]
          );
          incomingMessageReceived = true;
          processed += 1;
        } catch (ingestErr) {
          const msg = ingestErr instanceof Error ? ingestErr.message : String(ingestErr);
          await this.recordWebhookStatus({ incFailed: 1, error: `Failed to persist incoming DM: ${msg}` });
          this.logger.warn('meta-instagram', `Incoming Meta DM ingestion failed (retryable): ${msg}`);
          throw ingestErr;
        }
      }

      // 2. Comment & Mention change events
      const changes = Array.isArray(entry.changes)
        ? (entry.changes as Array<Record<string, unknown>>)
        : [];
      for (const ch of changes) {
        if (ch.field === 'mentions') {
          const val = (ch.value && typeof ch.value === 'object' ? ch.value : null) as Record<string, unknown> | null;
          if (!val) continue;
          const mediaId = String(val.media_id ?? '').trim();
          const commentId = String(val.comment_id ?? '').trim();
          if (!mediaId && !commentId) continue;
          const eventId = `meta_mention:${igAccountId}:${mediaId}:${commentId}`;
          const dedupe = await this.dbCtx.pool.query(
            `INSERT INTO meta_webhook_events (event_id, workspace_id, instagram_account_id, event_type, processed_at)
             VALUES ($1, $2, $3, 'mentions', $4)
             ON CONFLICT (event_id) DO NOTHING
             RETURNING event_id`,
            [eventId, conn.workspace_id, igAccountId, nowIso]
          );
          if (dedupe.rows.length === 0) {
            duplicates += 1;
            continue;
          }
          await this.dbCtx.pool
            .query(
              `INSERT INTO meta_instagram_mentions (
                 id, workspace_id, instagram_account_id, mention_type, external_media_id, external_comment_id,
                 text, mentioned_at, created_at
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)
               ON CONFLICT (workspace_id, instagram_account_id, external_media_id, external_comment_id) DO NOTHING`,
              [
                crypto.randomUUID(),
                conn.workspace_id,
                igAccountId,
                commentId ? 'comment' : 'media',
                mediaId,
                commentId,
                typeof val.text === 'string' ? val.text : null,
                nowIso,
              ]
            )
            .catch(() => undefined);
          processed += 1;
          continue;
        }
        if (ch.field !== 'comments') continue;
        const val = (ch.value && typeof ch.value === 'object' ? ch.value : null) as Record<string, unknown> | null;
        if (!val) continue;
        const commentId = String(val.id ?? '').trim();
        const text = String(val.text ?? '').trim();
        const from = (val.from && typeof val.from === 'object' ? val.from : {}) as Record<string, unknown>;
        const senderId = String(from.id ?? '').trim();
        const senderUsername = typeof from.username === 'string' ? from.username : null;
        const mediaId = String((val.media as { id?: string } | undefined)?.id ?? '').trim() || null;
        const parentId = val.parent_id ? String(val.parent_id) : null;
        if (!commentId || !text || senderId === igAccountId) continue;

        const eventId = `meta_cmt:${igAccountId}:${commentId}`;
        const dedupe = await this.dbCtx.pool.query(
          `INSERT INTO meta_webhook_events (event_id, workspace_id, instagram_account_id, event_type, processed_at)
           VALUES ($1, $2, $3, 'comments', $4)
           ON CONFLICT (event_id) DO NOTHING
           RETURNING event_id`,
          [eventId, conn.workspace_id, igAccountId, nowIso]
        );
        if (dedupe.rows.length === 0) {
          duplicates += 1;
          continue;
        }

        const normalized: MetaWebhookNormalizedEvent = {
          eventId,
          workspaceId: conn.workspace_id,
          instagramAccountId: igAccountId,
          accountUsername: conn.username,
          eventType: 'comments',
          conversationId: `meta_cmt_${igAccountId}_${mediaId ?? commentId}`,
          senderId: senderId || commentId,
          senderUsername,
          mediaId,
          commentId,
          parentCommentId: parentId,
          text,
          timestampIso: nowIso,
        };
        for (const listener of this.webhookListeners) {
          await listener(normalized);
        }
        incomingMessageReceived = true;
        processed += 1;
      }
    }

    if (processed > 0 || duplicates > 0) {
      await this.recordWebhookStatus({
        eventAt: nowIso,
        incomingMessageAt: incomingMessageReceived ? nowIso : undefined,
        incProcessed: processed,
        error: null,
      });
      this.logger.info('meta-instagram', 'Processed Meta Instagram webhook delivery.', {
        processed,
        duplicates,
        ignoredUnauthorized,
        incomingMessageReceived,
      });
    } else if (ignoredUnauthorized > 0) {
      await this.recordWebhookStatus({
        error: `Received webhook for unmatched Instagram account ID (${ignoredUnauthorized} entry ignored).`,
      });
    }

    return { accepted: true, processed, duplicates, ignoredUnauthorized };
  }

  // =========================================================================
  // Disconnect & Data Deletion (Shared-Authorization Safe!)
  // =========================================================================

  async disconnectAccount(params: {
    workspaceId?: string;
    instagramAccountId: string;
    deleteLocalData?: boolean;
  }): Promise<{
    disconnected: boolean;
    revokedSharedToken: boolean;
    remainingSharedAccounts: number;
    deletedLocalData: boolean;
  }> {
    const cfg = this.getConfig();
    const wsId = this.resolveWorkspaceId(params.workspaceId);
    const nowIso = new Date().toISOString();

    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM meta_instagram_connections
       WHERE workspace_id = $1 AND instagram_account_id = $2
       LIMIT 1`,
      [wsId, params.instagramAccountId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error(`Instagram account ${params.instagramAccountId} not found in workspace "${wsId}".`);
    }

    const tokenGroupId = String(row.token_group_id);
    // Check if OTHER active Instagram connections share the same Meta System User token group
    const peersRes = await this.dbCtx.pool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM meta_instagram_connections
       WHERE token_group_id = $1
         AND NOT (workspace_id = $2 AND instagram_account_id = $3)
         AND status <> 'disconnected'`,
      [tokenGroupId, wsId, params.instagramAccountId]
    );
    const remainingSharedAccounts = Number(peersRes.rows[0]?.cnt ?? 0);
    let revokedSharedToken = false;

    if (cfg.configured && row.encrypted_access_token) {
      try {
        const accessToken = decryptMetaToken(String(row.encrypted_access_token), cfg.tokenEncryptionKey);
        const client = this.getClient(cfg);
        await client.unsubscribeAccountWebhooks(params.instagramAccountId, accessToken);
        // ONLY revoke the System User permissions if NO other active IG account shares this authorization!
        if (remainingSharedAccounts === 0) {
          await client.revokeSystemUserPermissions(accessToken);
          revokedSharedToken = true;
        }
      } catch {
        // Best-effort remote cleanup; always complete local disconnect
      }
    }

    // Remove the connection record (wipes encrypted token completely)
    await this.dbCtx.pool.query(
      `DELETE FROM meta_instagram_connections WHERE workspace_id = $1 AND instagram_account_id = $2`,
      [wsId, params.instagramAccountId]
    );

    // Pause/cancel pending Instagram replies & scheduled jobs (TikTok untouched!)
    await this.dbCtx.pool.query(
      `UPDATE inbox_pending_replies pr
       SET status = 'cancelled', last_error = 'Instagram account disconnected.', updated_at = $2
       FROM inbox_conversations c
       WHERE pr.conversation_id = c.id
         AND pr.platform = 'instagram'
         AND c.account_id = $1
         AND pr.status IN ('pending', 'paused_for_review')`,
      [params.instagramAccountId, nowIso]
    );

    await this.dbCtx.pool.query(
      `UPDATE social_accounts
       SET status = 'not_configured',
           connection_health = 'disconnected',
           external_provider = NULL,
           account_identifier = NULL,
           username = NULL,
           display_name = NULL,
           granted_permissions_json = '[]',
           updated_at = $2
       WHERE platform = 'instagram' AND account_identifier = $1`,
      [params.instagramAccountId, nowIso]
    );

    let deletedLocalData = false;
    if (params.deleteLocalData) {
      await this.dbCtx.pool.query(
        `DELETE FROM inbox_conversations WHERE platform = 'instagram' AND account_id = $1`,
        [params.instagramAccountId]
      );
      await this.dbCtx.pool.query(
        `DELETE FROM meta_webhook_events WHERE workspace_id = $1 AND instagram_account_id = $2`,
        [wsId, params.instagramAccountId]
      );
      await this.dbCtx.pool.query(
        `DELETE FROM meta_write_reconciliation WHERE workspace_id = $1 AND instagram_account_id = $2`,
        [wsId, params.instagramAccountId]
      );
      deletedLocalData = true;
    }

    this.logger.info('meta-instagram', `Disconnected Meta Instagram account ${params.instagramAccountId}.`, {
      workspaceId: wsId,
      revokedSharedToken,
      remainingSharedAccounts,
      deletedLocalData,
    });

    return {
      disconnected: true,
      revokedSharedToken,
      remainingSharedAccounts,
      deletedLocalData,
    };
  }

  // =========================================================================
  // Settings, Encrypted Secret Management, and Local/Public Connectivity Tests
  // =========================================================================

  private async recordWebhookStatus(patch: {
    verifiedAt?: string;
    eventAt?: string;
    receivedAt?: string;
    incomingMessageAt?: string;
    incReceived?: number;
    incProcessed?: number;
    incFailed?: number;
    subscribedFields?: string[];
    error?: string | null;
  }): Promise<void> {
    if (patch.verifiedAt !== undefined) this.storedSettings.lastWebhookVerifiedAt = patch.verifiedAt;
    if (patch.eventAt !== undefined) this.storedSettings.lastWebhookEventAt = patch.eventAt;
    if (patch.receivedAt !== undefined) this.storedSettings.lastWebhookReceivedAt = patch.receivedAt;
    if (patch.incomingMessageAt !== undefined) this.storedSettings.lastIncomingMessageAt = patch.incomingMessageAt;
    if (patch.incReceived) {
      this.storedSettings.webhookTotalReceived = (this.storedSettings.webhookTotalReceived ?? 0) + patch.incReceived;
    }
    if (patch.incProcessed) {
      this.storedSettings.webhookProcessedCount = (this.storedSettings.webhookProcessedCount ?? 0) + patch.incProcessed;
    }
    if (patch.incFailed) {
      this.storedSettings.webhookFailedCount = (this.storedSettings.webhookFailedCount ?? 0) + patch.incFailed;
    }
    if (patch.subscribedFields !== undefined) {
      this.storedSettings.webhookSubscribedFields = patch.subscribedFields;
    }
    if (patch.error !== undefined) this.storedSettings.lastWebhookError = patch.error;
    if (this.settingsService && !this.envSource) {
      await this.settingsService.setRaw(SETTINGS_KEY_META, this.storedSettings).catch(() => undefined);
    }
  }

  /**
   * Explicitly subscribes (or re-subscribes) the connected Instagram Professional account
   * to Meta webhooks via POST /{ig-user-id}/subscribed_apps and verifies via GET /{ig-user-id}/subscribed_apps.
   */
  async resubscribeWebhooks(params: { workspaceId?: string; instagramAccountId?: string } = {}): Promise<{
    subscribed: boolean;
    subscribedFields: string[];
    verifiedAppsCount: number;
    error?: string;
  }> {
    const { conn, accessToken, cfg } = await this.getAuthorizedConnectionWithToken(params);
    const client = this.getClient(cfg);
    const sub = await client.subscribeAccountWebhooks(conn.instagramAccountId, accessToken, [
      'messages',
      'comments',
      'mentions',
    ]);
    let verifiedFields = sub.subscribedFields;
    let verifiedAppsCount = 0;
    try {
      const apps = await client.getSubscribedApps(conn.instagramAccountId, accessToken);
      verifiedAppsCount = apps.length;
      const fromMeta = apps.flatMap((a) => (Array.isArray(a.subscribed_fields) ? a.subscribed_fields : []));
      if (fromMeta.length > 0) {
        verifiedFields = Array.from(new Set(fromMeta));
      }
    } catch {
      // GET subscribed_apps may be unavailable on some app configurations; rely on POST result
    }

    const subscribed = sub.success || verifiedFields.includes('messages');
    const nowIso = new Date().toISOString();
    await this.dbCtx.pool.query(
      `UPDATE meta_instagram_connections
       SET webhook_subscribed = $3, updated_at = $4
       WHERE workspace_id = $1 AND instagram_account_id = $2`,
      [conn.workspaceId, conn.instagramAccountId, subscribed, nowIso]
    );
    await this.recordWebhookStatus({
      subscribedFields: verifiedFields,
      error: subscribed ? null : sub.error ?? 'Webhook subscription failed',
    });

    this.logger.info('meta-instagram', `Re-subscribed Instagram webhooks for @${conn.username ?? conn.instagramAccountId}.`, {
      subscribed,
      subscribedFields: verifiedFields,
      verifiedAppsCount,
    });

    return {
      subscribed,
      subscribedFields: verifiedFields,
      verifiedAppsCount,
      error: subscribed ? undefined : sub.error,
    };
  }

  /**
   * Read-only live diagnostic of Meta App-level webhook subscriptions, Account-level
   * subscriptions, and Conversations API visibility (never exposes tokens or secrets).
   */
  async inspectUpstreamWebhookState(instagramAccountId?: string): Promise<{
    graphApiVersion: string;
    appSubscriptions: Array<{ object: string; callbackUrl: string; active: boolean; fields: string[] }>;
    appSubscriptionsError: string | null;
    accountSubscribedApps: Array<{ id: string; name: string; fields: string[] }>;
    accountSubscriptionsError: string | null;
    conversationsFound: number;
    conversationsError: string | null;
  }> {
    const cfg = this.getConfig();
    const client = this.getClient(cfg);

    let appSubscriptions: Array<{ object: string; callbackUrl: string; active: boolean; fields: string[] }> = [];
    let appSubscriptionsError: string | null = null;
    if (cfg.appId && cfg.appSecret) {
      try {
        const subs = await client.getAppWebhookSubscriptions({ appId: cfg.appId, appSecret: cfg.appSecret });
        appSubscriptions = subs.map((s) => ({
          object: String(s.object ?? ''),
          callbackUrl: String(s.callback_url ?? ''),
          active: Boolean(s.active),
          fields: (s.fields ?? []).map((f) => String(f.name ?? '')).filter(Boolean),
        }));
      } catch (err) {
        appSubscriptionsError = err instanceof Error ? err.message : String(err);
      }
    }

    let accountSubscribedApps: Array<{ id: string; name: string; fields: string[] }> = [];
    let accountSubscriptionsError: string | null = null;
    let conversationsFound = 0;
    let conversationsError: string | null = null;
    try {
      const { conn, accessToken } = await this.getAuthorizedConnectionWithToken({ instagramAccountId });
      try {
        const apps = await client.getSubscribedApps(conn.instagramAccountId, accessToken);
        accountSubscribedApps = apps.map((a) => ({
          id: String(a.id ?? ''),
          name: String(a.name ?? ''),
          fields: Array.isArray(a.subscribed_fields) ? a.subscribed_fields : [],
        }));
      } catch (err) {
        accountSubscriptionsError = err instanceof Error ? err.message : String(err);
      }
      try {
        const convs = await client.listConversations(conn.instagramAccountId, accessToken, 10);
        conversationsFound = convs.length;
      } catch (err) {
        conversationsError = err instanceof Error ? err.message : String(err);
      }
    } catch (err) {
      accountSubscriptionsError = err instanceof Error ? err.message : String(err);
      conversationsError = accountSubscriptionsError;
    }

    return {
      graphApiVersion: cfg.graphApiVersion,
      appSubscriptions,
      appSubscriptionsError,
      accountSubscribedApps,
      accountSubscriptionsError,
      conversationsFound,
      conversationsError,
    };
  }

  async getSettingsView(): Promise<MetaInstagramSettingsViewDTO> {
    const cfg = this.getConfig();
    const appSettings = this.settingsService ? await this.settingsService.getAll() : null;
    const localServer = this.getLocalServerStatusFn
      ? this.getLocalServerStatusFn()
      : { running: false, port: null, address: null };
    const localPort = localServer.port ?? appSettings?.internalApiPort ?? 47831;

    let publicHostname = normalizeHostname(this.storedSettings.publicHostname || '');
    if (!publicHostname && cfg.redirectUri) {
      try {
        publicHostname = new URL(cfg.redirectUri).host;
      } catch {
        publicHostname = '';
      }
    }
    const redirectUri =
      cfg.redirectUri || (publicHostname ? `https://${publicHostname}/api/auth/meta/instagram/callback` : '');
    const webhookCallbackUrl = publicHostname ? `https://${publicHostname}/api/webhooks/instagram` : '';

    return {
      appId: cfg.appId,
      hasAppSecret: Boolean(cfg.appSecret),
      loginConfigId: cfg.loginConfigId,
      publicHostname,
      redirectUri,
      webhookCallbackUrl,
      hasWebhookVerifyToken: Boolean(cfg.webhookVerifyToken),
      webhookVerifyTokenMasked: maskToken(cfg.webhookVerifyToken),
      graphApiVersion: cfg.graphApiVersion,
      localServerPort: localPort,
      localServerRunning: localServer.running,
      localServerAddress: localServer.address,
      lastWebhookVerifiedAt: this.storedSettings.lastWebhookVerifiedAt ?? null,
      lastWebhookEventAt: this.storedSettings.lastWebhookEventAt ?? null,
      lastWebhookReceivedAt: this.storedSettings.lastWebhookReceivedAt ?? null,
      lastIncomingMessageAt: this.storedSettings.lastIncomingMessageAt ?? null,
      lastWebhookError: this.storedSettings.lastWebhookError ?? null,
      webhookTotalReceived: this.storedSettings.webhookTotalReceived ?? 0,
      webhookProcessedCount: this.storedSettings.webhookProcessedCount ?? 0,
      webhookFailedCount: this.storedSettings.webhookFailedCount ?? 0,
      webhookSubscribedFields: this.storedSettings.webhookSubscribedFields ?? [],
    };
  }

  async saveSettings(input: SaveMetaInstagramSettingsInput): Promise<MetaInstagramSettingsViewDTO> {
    const next: StoredMetaSettingsRecord = { ...this.storedSettings };
    if (input.appId !== undefined) next.appId = input.appId.trim();
    if (input.loginConfigId !== undefined) next.loginConfigId = input.loginConfigId.trim();
    if (input.graphApiVersion !== undefined && input.graphApiVersion.trim()) {
      next.graphApiVersion = input.graphApiVersion.trim();
    }
    if (input.publicHostname !== undefined) {
      const host = normalizeHostname(input.publicHostname);
      next.publicHostname = host;
      if (host && (input.redirectUri === undefined || !input.redirectUri.trim())) {
        next.redirectUri = `https://${host}/api/auth/meta/instagram/callback`;
      }
    }
    if (input.redirectUri !== undefined) {
      const r = input.redirectUri.trim();
      if (r && !/^https:\/\/.+/i.test(r)) {
        throw new Error('OAuth Redirect URL must start with https://');
      }
      next.redirectUri = r;
    }

    this.storedSettings = next;
    if (this.settingsService) {
      await this.settingsService.setRaw(SETTINGS_KEY_META, next);
    }

    if (this.secretStore) {
      if (input.appSecret !== undefined && input.appSecret.trim().length > 0) {
        const trimmed = input.appSecret.trim();
        if (/^(EAA|IGAA|IGQ)/i.test(trimmed) && trimmed.length > 64) {
          this.logger.warn('meta-instagram', 'Rejected invalid Meta App Secret: looks like an access token.', {
            length: trimmed.length,
          });
          throw new Error(
            `That value (${trimmed.length} chars) looks like a Meta Access Token, not your Meta App Secret. Copy the 32-character App Secret from Meta App Dashboard → App Settings → Basic → App Secret → Show.`
          );
        }
        if (/\s/.test(trimmed)) {
          this.logger.warn('meta-instagram', 'Rejected invalid Meta App Secret: contains whitespace.', {
            length: trimmed.length,
          });
          throw new Error(
            'Meta App Secret cannot contain spaces or line breaks. Copy only the 32-character App Secret from Meta App Dashboard → App Settings → Basic.'
          );
        }
        if (trimmed.length < 16 || trimmed.length > 128) {
          this.logger.warn('meta-instagram', 'Rejected invalid Meta App Secret: unexpected length.', {
            length: trimmed.length,
          });
          throw new Error(
            `Meta App Secret length (${trimmed.length} chars) is invalid. A Meta App Secret is 32 hexadecimal characters from Meta App Dashboard → App Settings → Basic.`
          );
        }
        await this.secretStore.setSecret(SECRET_KEY_APP_SECRET, trimmed);
        this.storedSecrets.appSecret = trimmed;
      }
      if (input.webhookVerifyToken !== undefined && input.webhookVerifyToken.trim().length > 0) {
        const trimmed = input.webhookVerifyToken.trim();
        await this.secretStore.setSecret(SECRET_KEY_WEBHOOK_VERIFY, trimmed);
        this.storedSecrets.webhookVerifyToken = trimmed;
      }
      if (!this.storedSecrets.tokenEncryptionKey && !process.env.META_TOKEN_ENCRYPTION_KEY?.trim()) {
        const generated = crypto.randomBytes(32).toString('hex');
        await this.secretStore.setSecret(SECRET_KEY_TOKEN_ENC, generated);
        this.storedSecrets.tokenEncryptionKey = generated;
      }
    }

    if (
      typeof input.localServerPort === 'number' &&
      Number.isInteger(input.localServerPort) &&
      input.localServerPort >= 1024 &&
      input.localServerPort <= 65535 &&
      this.settingsService
    ) {
      const current = await this.settingsService.getAll();
      if (current.internalApiPort !== input.localServerPort) {
        await this.settingsService.update({ internalApiPort: input.localServerPort });
        if (this.restartLocalServerFn) {
          await this.restartLocalServerFn(input.localServerPort);
        }
      }
    }

    this.logger.info('meta-instagram', 'Saved Meta Instagram integration settings (secrets encrypted).');
    return this.getSettingsView();
  }

  async generateWebhookVerifyToken(): Promise<{ verifyToken: string; masked: string }> {
    const token = `ss_meta_${crypto.randomBytes(24).toString('base64url')}`;
    if (this.secretStore) {
      await this.secretStore.setSecret(SECRET_KEY_WEBHOOK_VERIFY, token);
    }
    this.storedSecrets.webhookVerifyToken = token;
    this.logger.info('meta-instagram', 'Generated new cryptographically secure Meta webhook verify token.');
    return {
      verifyToken: token,
      masked: maskToken(token) ?? '••••••••',
    };
  }

  async getWebhookVerifyTokenForCopy(): Promise<{ verifyToken: string | null }> {
    const cfg = this.getConfig();
    return { verifyToken: cfg.webhookVerifyToken || null };
  }

  async testLocalServer(): Promise<MetaConnectivityTestResult> {
    const view = await this.getSettingsView();
    const baseUrl = `http://127.0.0.1:${view.localServerPort}`;
    return this.runConnectivityChecks(baseUrl, true);
  }

  async testPublicCallback(): Promise<MetaConnectivityTestResult> {
    const view = await this.getSettingsView();
    if (!view.publicHostname) {
      return {
        ok: false,
        target: '(not configured)',
        checkedAt: new Date().toISOString(),
        checks: [
          {
            name: 'Public Hostname',
            ok: false,
            statusCode: null,
            detail: 'Enter your public hostname (e.g. socialscout.janidudev.com) and save settings first.',
          },
        ],
      };
    }
    return this.runConnectivityChecks(`https://${view.publicHostname}`, false);
  }

  private async runConnectivityChecks(baseUrl: string, isLocal: boolean): Promise<MetaConnectivityTestResult> {
    const cfg = this.getConfig();
    const checks: MetaConnectivityCheckItem[] = [];
    const fetchWithTimeout = async (url: string) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        return await fetch(url, { method: 'GET', signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
    };

    // 1. Health endpoint
    try {
      const res = await fetchWithTimeout(`${baseUrl}/health`);
      checks.push({
        name: 'GET /health',
        ok: res.status === 200,
        statusCode: res.status,
        detail: res.status === 200 ? 'Integration server healthy (HTTP 200).' : `Unexpected HTTP ${res.status}.`,
      });
    } catch (err) {
      checks.push({
        name: 'GET /health',
        ok: false,
        statusCode: null,
        detail: isLocal
          ? `Could not reach ${baseUrl}/health (${err instanceof Error ? err.message : String(err)}).`
          : `Could not reach ${baseUrl}/health — verify Cloudflare Tunnel is running and pointed to http://127.0.0.1:${(await this.getSettingsView()).localServerPort}.`,
      });
    }

    // 2. Webhook GET challenge with valid verify token
    if (!cfg.webhookVerifyToken) {
      checks.push({
        name: 'GET /api/webhooks/instagram (valid token)',
        ok: false,
        statusCode: null,
        detail: 'Generate and save a Webhook Verify Token first.',
      });
    } else {
      const challenge = `challenge_${crypto.randomBytes(6).toString('hex')}`;
      const qs = new URLSearchParams({
        'hub.mode': 'subscribe',
        'hub.verify_token': cfg.webhookVerifyToken,
        'hub.challenge': challenge,
      });
      try {
        const res = await fetchWithTimeout(`${baseUrl}/api/webhooks/instagram?${qs.toString()}`);
        const text = (await res.text()).trim();
        const ok = res.status === 200 && text === challenge;
        checks.push({
          name: 'GET /api/webhooks/instagram (valid token)',
          ok,
          statusCode: res.status,
          detail: ok
            ? 'HTTP 200 returned exact hub.challenge as plain text.'
            : `Expected HTTP 200 + exact challenge, got HTTP ${res.status}.`,
        });
      } catch (err) {
        checks.push({
          name: 'GET /api/webhooks/instagram (valid token)',
          ok: false,
          statusCode: null,
          detail: err instanceof Error ? err.message : String(err),
        });
      }

      // 3. Negative check: invalid token must return HTTP 403
      try {
        const badQs = new URLSearchParams({
          'hub.mode': 'subscribe',
          'hub.verify_token': 'invalid_token_probe',
          'hub.challenge': 'should_reject',
        });
        const res = await fetchWithTimeout(`${baseUrl}/api/webhooks/instagram?${badQs.toString()}`);
        const ok = res.status === 403;
        checks.push({
          name: 'GET /api/webhooks/instagram (invalid token)',
          ok,
          statusCode: res.status,
          detail: ok ? 'Correctly rejected invalid token with HTTP 403.' : `Expected HTTP 403, got HTTP ${res.status}.`,
        });
      } catch (err) {
        checks.push({
          name: 'GET /api/webhooks/instagram (invalid token)',
          ok: false,
          statusCode: null,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      ok: checks.length > 0 && checks.every((c) => c.ok),
      target: baseUrl,
      checkedAt: new Date().toISOString(),
      checks,
    };
  }
}
