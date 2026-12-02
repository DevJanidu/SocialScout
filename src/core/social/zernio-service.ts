import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { SocialPlatform } from '../../shared/constants/domain';
import type {
  ZernioAccountDTO,
  ZernioProfileDTO,
  ZernioStatusDTO,
} from '../../shared/types';
import type { AppDatabase } from '../database/client';
import { settings, socialAccounts } from '../database/schema';
import type { AppLogger } from '../logging/logger';
import { maskSecretHint, type SecretStore } from '../security/secret-store';
import { ZernioApiError, ZernioClient } from './zernio-client';

const ZERNIO_SECRET_REF = 'integration:zernio:api_key';
const ZERNIO_META_KEY = 'zernio_integration';
// Instagram has migrated to Meta's official Instagram API with Unified Login.
// Zernio continues to power TikTok and other non-Instagram platforms.
const SUPPORTED_SYNC_PLATFORMS = new Set<SocialPlatform>([
  'tiktok',
  'facebook',
  'linkedin',
]);

interface PersistedZernioMeta {
  status: ZernioStatusDTO['status'];
  apiKeyHint: string | null;
  profiles: ZernioProfileDTO[];
  accounts: ZernioAccountDTO[];
  syncedSocialCount: number;
  lastSyncedAt: string | null;
  lastError: string | null;
}

const DEFAULT_META: PersistedZernioMeta = {
  status: 'not_configured',
  apiKeyHint: null,
  profiles: [],
  accounts: [],
  syncedSocialCount: 0,
  lastSyncedAt: null,
  lastError: null,
};

export interface ZernioServiceOptions {
  apiBaseUrl?: string;
  openExternalUrl?: (url: string) => Promise<void>;
}

/**
 * Manages the Zernio API connection, OS-backed API key storage, read-only profile & account
 * discovery, official browser OAuth initiation, and synchronization into `social_accounts`.
 */
export class ZernioService {
  private readonly client: ZernioClient;
  private openExternalUrl?: (url: string) => Promise<void>;

  constructor(
    private readonly db: AppDatabase,
    private readonly secrets: SecretStore,
    private readonly logger: AppLogger,
    options: ZernioServiceOptions = {}
  ) {
    this.client = new ZernioClient(options.apiBaseUrl);
    this.openExternalUrl = options.openExternalUrl;
  }

  setExternalUrlOpener(opener: (url: string) => Promise<void>): void {
    this.openExternalUrl = opener;
  }

  private async readMeta(): Promise<PersistedZernioMeta> {
    const rows = await this.db
      .select()
      .from(settings)
      .where(eq(settings.key, ZERNIO_META_KEY))
      .limit(1);
    if (rows.length === 0) return { ...DEFAULT_META };
    try {
      const parsed = JSON.parse(rows[0].valueJson) as Partial<PersistedZernioMeta>;
      return {
        status: parsed.status ?? 'not_configured',
        apiKeyHint: parsed.apiKeyHint ?? null,
        profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
        syncedSocialCount: typeof parsed.syncedSocialCount === 'number' ? parsed.syncedSocialCount : 0,
        lastSyncedAt: parsed.lastSyncedAt ?? null,
        lastError: parsed.lastError ?? null,
      };
    } catch {
      return { ...DEFAULT_META };
    }
  }

  private async writeMeta(meta: PersistedZernioMeta): Promise<void> {
    const now = new Date().toISOString();
    await this.db
      .insert(settings)
      .values({
        key: ZERNIO_META_KEY,
        valueJson: JSON.stringify(meta),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: settings.key,
        set: {
          valueJson: JSON.stringify(meta),
          updatedAt: now,
        },
      });
  }

  async getStatus(): Promise<ZernioStatusDTO> {
    const [meta, key] = await Promise.all([
      this.readMeta(),
      this.secrets.getSecret(ZERNIO_SECRET_REF),
    ]);
    const hasKey = Boolean(key && key.trim());
    const status = !hasKey ? 'not_configured' : meta.status;
    return {
      connected: hasKey && status === 'connected',
      status,
      apiKeyHint: hasKey ? meta.apiKeyHint : null,
      profiles: hasKey ? meta.profiles : [],
      accounts: hasKey ? meta.accounts : [],
      syncedSocialCount: hasKey ? meta.syncedSocialCount : 0,
      lastSyncedAt: hasKey ? meta.lastSyncedAt : null,
      lastError: meta.lastError,
    };
  }

  private async syncAccountsIntoSocialTable(zernioAccounts: ZernioAccountDTO[]): Promise<number> {
    const nowIso = new Date().toISOString();
    const existingRows = await this.db.select().from(socialAccounts);
    const seenExternalIds = new Set<string>();
    let syncedCount = 0;

    for (const acc of zernioAccounts) {
      if (!SUPPORTED_SYNC_PLATFORMS.has(acc.platform as SocialPlatform)) {
        continue;
      }
      const platform = acc.platform as SocialPlatform;
      seenExternalIds.add(acc.id);
      syncedCount += 1;

      const mappedStatus =
        acc.health === 'reconnection_required'
          ? 'expired'
          : acc.health === 'disconnected'
            ? 'authorization_required'
            : acc.isActive
              ? 'verified'
              : 'authorization_required';

      // Match existing row by external accountIdentifier first, else reuse unconfigured platform slot
      const exactMatch = existingRows.find(
        (r) => r.externalProvider === 'zernio' && r.accountIdentifier === acc.id
      );
      const placeholderMatch = !exactMatch
        ? existingRows.find(
            (r) =>
              r.platform === platform &&
              (r.status === 'not_configured' ||
                (r.externalProvider === 'zernio' && !seenExternalIds.has(r.accountIdentifier ?? '')))
          )
        : undefined;

      const target = exactMatch ?? placeholderMatch;

      // Preserve existing cached data-URL avatar if CDN URL temporarily expired
      const effectiveAvatar =
        acc.profilePictureUrl ??
        (target?.profilePictureUrl?.startsWith('data:image/') ? target.profilePictureUrl : null);

      const resolvedLane =
        acc.integrationLane && acc.integrationLane !== 'unknown'
          ? acc.integrationLane
          : acc.healthDetails?.integrationLane === 'business' || acc.healthDetails?.integrationLane === 'developer'
            ? acc.healthDetails.integrationLane
            : 'unknown';

      const accountMetadataJson = JSON.stringify({
        isBusinessAccount: acc.isBusinessAccount ?? null,
        instagramScopedId: acc.instagramScopedId ?? null,
        tiktokCommentAuthorId: acc.tiktokCommentAuthorId ?? null,
        messagingRestriction: acc.messagingRestriction ?? acc.healthDetails?.messagingRestriction ?? null,
        inboundActivity: acc.healthDetails?.inboundActivity ?? null,
      });

      if (target) {
        await this.db
          .update(socialAccounts)
          .set({
            accountIdentifier: acc.id,
            username: acc.username,
            displayName: acc.displayName,
            profilePictureUrl: effectiveAvatar,
            externalProvider: 'zernio',
            externalProfileId: acc.profileId,
            connectionHealth: acc.health,
            healthDetailsJson: acc.healthDetails ? JSON.stringify(acc.healthDetails) : null,
            connectionType: 'zernio_managed',
            grantedPermissionsJson: JSON.stringify(acc.grantedPermissions),
            accountType: acc.accountType ?? 'unknown',
            integrationLane: resolvedLane,
            platformUserId: acc.platformUserId ?? null,
            profileUrl: acc.profileUrl ?? null,
            accountMetadataJson,
            status: mappedStatus,
            lastVerifiedAt: nowIso,
            authExpiresAt: acc.tokenExpiresAt,
            updatedAt: nowIso,
          })
          .where(eq(socialAccounts.id, target.id));
        // Update in-memory copy so another account on the same platform won't reuse the same row
        target.accountIdentifier = acc.id;
        target.status = mappedStatus;
        target.externalProvider = 'zernio';
      } else {
        const newId = `social_zernio_${crypto.randomUUID().slice(0, 8)}`;
        await this.db.insert(socialAccounts).values({
          id: newId,
          platform,
          accountIdentifier: acc.id,
          username: acc.username,
          displayName: acc.displayName,
          profilePictureUrl: effectiveAvatar,
          externalProvider: 'zernio',
          externalProfileId: acc.profileId,
          connectionHealth: acc.health,
          healthDetailsJson: acc.healthDetails ? JSON.stringify(acc.healthDetails) : null,
          connectionType: 'zernio_managed',
          grantedPermissionsJson: JSON.stringify(acc.grantedPermissions),
          accountType: acc.accountType ?? 'unknown',
          integrationLane: resolvedLane,
          platformUserId: acc.platformUserId ?? null,
          profileUrl: acc.profileUrl ?? null,
          accountMetadataJson,
          status: mappedStatus,
          lastVerifiedAt: nowIso,
          authExpiresAt: acc.tokenExpiresAt,
          supportedOperationsJson: '[]',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
    }

    // Mark previously Zernio-synced accounts that are no longer returned by Zernio as disconnected/not_configured
    for (const row of existingRows) {
      if (
        row.externalProvider === 'zernio' &&
        row.accountIdentifier &&
        !seenExternalIds.has(row.accountIdentifier)
      ) {
        await this.db
          .update(socialAccounts)
          .set({
            status: 'not_configured',
            connectionHealth: 'disconnected',
            updatedAt: nowIso,
          })
          .where(eq(socialAccounts.id, row.id));
      }
    }

    return syncedCount;
  }

  async connect(rawApiKey: string): Promise<ZernioStatusDTO> {
    const apiKey = rawApiKey.trim();
    if (!apiKey) {
      throw new Error('Please enter your Zernio API key.');
    }

    // Verify with read-only API call BEFORE saving credentials!
    try {
      const { profiles, accounts } = await this.client.verifyApiKey(apiKey);
      await this.secrets.setSecret(ZERNIO_SECRET_REF, apiKey);
      const syncedSocialCount = await this.syncAccountsIntoSocialTable(accounts);
      const nowIso = new Date().toISOString();

      const meta: PersistedZernioMeta = {
        status: 'connected',
        apiKeyHint: maskSecretHint(apiKey),
        profiles,
        accounts,
        syncedSocialCount,
        lastSyncedAt: nowIso,
        lastError: null,
      };
      await this.writeMeta(meta);

      this.logger.info(
        'zernio',
        `Connected Zernio (${profiles.length} profile(s), ${accounts.length} account(s), ${syncedSocialCount} synced to Social Accounts)`,
        { profilesCount: profiles.length, accountsCount: accounts.length }
      );
      return this.getStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn('zernio', `Zernio API key verification failed: ${msg}`);
      throw err;
    }
  }

  async refresh(): Promise<ZernioStatusDTO> {
    const apiKey = await this.secrets.getSecret(ZERNIO_SECRET_REF);
    if (!apiKey || !apiKey.trim()) {
      return this.getStatus();
    }

    const prevMeta = await this.readMeta();
    try {
      const { profiles, accounts } = await this.client.verifyApiKey(apiKey);
      const syncedSocialCount = await this.syncAccountsIntoSocialTable(accounts);
      const nowIso = new Date().toISOString();

      await this.writeMeta({
        status: 'connected',
        apiKeyHint: prevMeta.apiKeyHint ?? maskSecretHint(apiKey),
        profiles,
        accounts,
        syncedSocialCount,
        lastSyncedAt: nowIso,
        lastError: null,
      });

      this.logger.info(
        'zernio',
        `Refreshed Zernio (${profiles.length} profile(s), ${accounts.length} account(s))`
      );
      return this.getStatus();
    } catch (err) {
      const isAuthErr = err instanceof ZernioApiError && err.code === 'AUTH_ERROR';
      const isRateLimit = err instanceof ZernioApiError && err.code === 'RATE_LIMITED';
      const msg = err instanceof Error ? err.message : String(err);
      await this.writeMeta({
        ...prevMeta,
        // Temporary 429 rate limits must NEVER disconnect or expire a saved connection!
        status: isAuthErr ? 'auth_expired' : isRateLimit ? 'connected' : 'error',
        lastError: msg,
      });
      this.logger.warn('zernio', `Zernio refresh notice: ${msg}`);
      return this.getStatus();
    }
  }

  async startOAuthConnect(input: {
    platform: string;
    profileId?: string;
    reconnectAccountId?: string;
  }): Promise<{ authUrl: string; profileId: string }> {
    if (input.platform.trim().toLowerCase() === 'instagram') {
      throw new Error(
        'Instagram has migrated from Zernio to Meta’s official Instagram API with Unified Login. Use Connect Instagram (Meta) in Social Accounts settings.'
      );
    }
    const apiKey = await this.secrets.getSecret(ZERNIO_SECRET_REF);
    if (!apiKey || !apiKey.trim()) {
      throw new Error('Connect your Zernio API key first before adding social accounts.');
    }

    const meta = await this.readMeta();
    let profileId = input.profileId?.trim() || '';
    if (!profileId) {
      const defaultProf = meta.profiles.find((p) => p.isDefault) ?? meta.profiles[0];
      if (defaultProf) {
        profileId = defaultProf.id;
      } else {
        const freshProfiles = await this.client.listProfiles(apiKey);
        const pick = freshProfiles.find((p) => p.isDefault) ?? freshProfiles[0];
        if (!pick) {
          throw new Error('No Zernio profile found. Create a profile in your Zernio dashboard first.');
        }
        profileId = pick.id;
      }
    }

    const { authUrl } = await this.client.getConnectUrl(apiKey, {
      platform: input.platform,
      profileId,
      reconnectAccountId: input.reconnectAccountId,
    });

    if (this.openExternalUrl) {
      await this.openExternalUrl(authUrl);
    }

    this.logger.info('zernio', `Initiated Zernio browser OAuth for ${input.platform}`, {
      platform: input.platform,
      reconnect: Boolean(input.reconnectAccountId),
    });

    return { authUrl, profileId };
  }

  async getApiKey(): Promise<string | null> {
    const key = await this.secrets.getSecret(ZERNIO_SECRET_REF);
    return key && key.trim() ? key.trim() : null;
  }

  getClient(): ZernioClient {
    return this.client;
  }

  async disconnect(): Promise<ZernioStatusDTO> {
    await this.secrets.deleteSecret(ZERNIO_SECRET_REF);
    await this.writeMeta({ ...DEFAULT_META });

    const nowIso = new Date().toISOString();
    await this.db
      .update(socialAccounts)
      .set({
        status: 'not_configured',
        connectionType: 'not_configured',
        connectionHealth: 'disconnected',
        healthDetailsJson: null,
        externalProvider: null,
        externalProfileId: null,
        accountIdentifier: null,
        profilePictureUrl: null,
        lastVerifiedAt: null,
        authExpiresAt: null,
        updatedAt: nowIso,
      })
      .where(eq(socialAccounts.externalProvider, 'zernio'));

    this.logger.info('zernio', 'Disconnected Zernio integration and cleared stored credentials');
    return this.getStatus();
  }
}
