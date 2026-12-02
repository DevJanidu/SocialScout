import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import { socialAccounts } from '../database/schema';
import type { AppLogger } from '../logging/logger';
import type { SocialPlatform } from '../../shared/constants/domain';
import type { SocialAccountDTO } from '../../shared/types';
import { upsertSocialAccountSchema, type UpsertSocialAccountInput } from '../../shared/schemas';

const PLATFORM_OPERATIONS: Record<SocialPlatform, SocialAccountDTO['supportedOperations']> = {
  instagram: [
    {
      operation: 'Manage own Business/Creator account insights & publishing (Instagram Graph API)',
      support: 'authorization_required',
      note: 'Requires official Meta Developer App + Instagram Graph API OAuth.',
    },
    {
      operation: 'User-assisted comment draft preparation',
      support: 'supported',
      note: 'Drafts are stored in your local Engagement queue for manual review and posting.',
    },
    {
      operation: 'Automated third-party likes, comments, or auto-following',
      support: 'unsupported',
      note: 'Intentionally disabled to comply with platform rules and avoid account bans.',
    },
  ],
  tiktok: [
    {
      operation: 'Official Content Posting API & own account analytics',
      support: 'authorization_required',
      note: 'Requires approved TikTok Developer App + Login Kit OAuth credentials.',
    },
    {
      operation: 'User-assisted comment draft preparation',
      support: 'supported',
      note: 'Prepares genuine engagement drafts for manual review in the Engagement queue.',
    },
    {
      operation: 'Automated third-party commenting, liking, or auto-following',
      support: 'unsupported',
      note: 'Not supported by TikTok API and intentionally excluded.',
    },
  ],
  facebook: [
    {
      operation: 'Facebook Pages Graph API (Phase Three)',
      support: 'authorization_required',
      note: 'Extensible adapter slot prepared for future Meta Pages OAuth integration.',
    },
  ],
  linkedin: [
    {
      operation: 'LinkedIn Marketing / Organization API (Phase Three)',
      support: 'authorization_required',
      note: 'Extensible adapter slot prepared for future official LinkedIn OAuth integration.',
    },
  ],
};

export class SocialAccountService {
  constructor(
    private readonly db: AppDatabase,
    private readonly logger: AppLogger
  ) {}

  private mapRow(row: typeof socialAccounts.$inferSelect): SocialAccountDTO {
    const platform = row.platform as SocialPlatform;
    const isZernio = row.externalProvider === 'zernio';
    const isMeta = row.externalProvider === 'meta';
    let healthDetails: SocialAccountDTO['healthDetails'] = null;
    if (row.healthDetailsJson) {
      try {
        healthDetails = JSON.parse(row.healthDetailsJson) as SocialAccountDTO['healthDetails'];
      } catch {
        healthDetails = null;
      }
    }

    let supportedOperations: SocialAccountDTO['supportedOperations'];
    if (isMeta && platform === 'instagram') {
      supportedOperations = [
        {
          operation: 'Publish content (Meta Instagram Graph API)',
          support: healthDetails?.canPost === false ? 'authorization_required' : row.status === 'verified' ? 'supported' : 'authorization_required',
          note: 'Managed directly via Meta Instagram API with Unified Login (graph.facebook.com).',
        },
        {
          operation: 'Comments & 24-hour inbound DMs (Meta Webhooks + Graph API)',
          support: row.status === 'verified' ? 'supported' : 'authorization_required',
          note: 'Verified Meta webhooks and official Graph API replies within platform messaging rules.',
        },
        {
          operation: 'Account & post insights',
          support: healthDetails?.canFetchAnalytics === false ? 'authorization_required' : 'supported',
          note: 'Available when instagram_manage_insights is granted.',
        },
        {
          operation: 'Automated third-party prospect likes, follows, comments, or cold DMs',
          support: 'unsupported',
          note: 'Removed to comply with Meta Platform Terms. Open Instagram manually to act on research drafts.',
        },
      ];
    } else if (isZernio) {
      supportedOperations = [
        {
          operation: 'Publish content',
          support:
            healthDetails?.canPost === true
              ? 'supported'
              : healthDetails?.canPost === false
                ? 'authorization_required'
                : row.status === 'verified'
                  ? 'supported'
                  : 'authorization_required',
          note:
            healthDetails?.canPost === true
              ? 'Verified by Zernio account health.'
              : healthDetails?.canPost === false
                ? 'Publishing permission not granted on this Zernio connection.'
                : 'Managed through Zernio official OAuth.',
        },
        {
          operation: 'Retrieve account analytics',
          support:
            healthDetails?.canFetchAnalytics === true
              ? 'supported'
              : healthDetails?.canFetchAnalytics === false
                ? 'authorization_required'
                : 'supported',
          note:
            healthDetails?.canFetchAnalytics === true
              ? 'Analytics access verified by Zernio.'
              : healthDetails?.canFetchAnalytics === false
                ? 'Analytics permission not granted on this Zernio connection.'
                : 'Available when analytics scopes are granted.',
        },
        {
          operation: 'User-assisted comment draft preparation',
          support: 'supported',
          note: 'Drafts stay in your local Engagement review queue.',
        },
        {
          operation: 'Automated third-party likes, comments, or auto-following',
          support: 'unsupported',
          note: 'Intentionally disabled to keep your accounts safe.',
        },
      ];
    } else {
      supportedOperations = PLATFORM_OPERATIONS[platform] ?? [];
    }

    return {
      id: row.id,
      platform,
      accountIdentifier: row.accountIdentifier,
      username: row.username,
      displayName: row.displayName,
      profilePictureUrl: row.profilePictureUrl ?? null,
      externalProvider: (row.externalProvider as 'meta' | 'zernio' | null) ?? null,
      externalProfileId: row.externalProfileId ?? null,
      connectionHealth: (row.connectionHealth || 'unknown') as SocialAccountDTO['connectionHealth'],
      healthDetails,
      connectionType: row.connectionType as SocialAccountDTO['connectionType'],
      grantedPermissions: JSON.parse(row.grantedPermissionsJson) as string[],
      status: row.status as SocialAccountDTO['status'],
      lastVerifiedAt: row.lastVerifiedAt,
      authExpiresAt: row.authExpiresAt,
      supportedOperations,
    };
  }

  async initialize(): Promise<void> {
    const existing = await this.db.select().from(socialAccounts);
    const existingPlatforms = new Set(existing.map((a) => a.platform));
    const now = new Date().toISOString();

    for (const platform of ['instagram', 'tiktok', 'facebook', 'linkedin'] as const) {
      if (existingPlatforms.has(platform)) continue;
      await this.db.insert(socialAccounts).values({
        id: `social_${platform}`,
        platform,
        connectionType: 'not_configured',
        grantedPermissionsJson: '[]',
        status: 'not_configured',
        supportedOperationsJson: JSON.stringify(PLATFORM_OPERATIONS[platform]),
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  async list(): Promise<SocialAccountDTO[]> {
    const rows = await this.db.select().from(socialAccounts);
    const order: Record<string, number> = { instagram: 0, tiktok: 1, facebook: 2, linkedin: 3 };
    return rows
      .map((r) => this.mapRow(r))
      .sort((a, b) => (order[a.platform] ?? 99) - (order[b.platform] ?? 99));
  }

  async upsert(rawInput: UpsertSocialAccountInput): Promise<SocialAccountDTO> {
    const input = upsertSocialAccountSchema.parse(rawInput);
    const now = new Date().toISOString();
    const existing = await this.db
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.platform, input.platform))
      .limit(1);

    // IMPORTANT: Never mark an account as 'verified' merely because username was entered!
    const nextStatus =
      input.connectionType === 'not_configured' ? 'not_configured' : 'authorization_required';

    if (existing.length > 0) {
      await this.db
        .update(socialAccounts)
        .set({
          username: input.username ?? null,
          displayName: input.displayName ?? null,
          connectionType: input.connectionType,
          status: nextStatus,
          lastVerifiedAt: null,
          updatedAt: now,
        })
        .where(eq(socialAccounts.id, existing[0].id));
    } else {
      await this.db.insert(socialAccounts).values({
        id: crypto.randomUUID(),
        platform: input.platform,
        username: input.username ?? null,
        displayName: input.displayName ?? null,
        connectionType: input.connectionType,
        grantedPermissionsJson: '[]',
        status: nextStatus,
        supportedOperationsJson: JSON.stringify(PLATFORM_OPERATIONS[input.platform]),
        createdAt: now,
        updatedAt: now,
      });
    }

    this.logger.info(
      'social',
      `Updated ${input.platform} account configuration (status: ${nextStatus} — official OAuth verification required)`,
      { platform: input.platform }
    );

    const updated = await this.db
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.platform, input.platform))
      .limit(1);
    return this.mapRow(updated[0]);
  }

  async verify(id: string): Promise<{
    verified: boolean;
    message: string;
    account: SocialAccountDTO;
  }> {
    const rows = await this.db
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, id))
      .limit(1);
    const row = rows[0];
    if (!row) throw new Error(`Social account not found: ${id}`);

    // Honest verification: without an authorized OAuth access token stored & validated against
    // the official platform API, we NEVER report verified=true.
    const message =
      row.status === 'not_configured'
        ? `No OAuth app credentials or authorized session configured for ${row.platform}. Configure official API credentials in Phase Two before verifying.`
        : `${row.platform} requires completing the official OAuth authorization flow before this account can be marked Verified.`;

    this.logger.warn('social', `Verification checked for ${row.platform}: not verified (${message})`);

    return {
      verified: false,
      message,
      account: this.mapRow(row),
    };
  }

  async disconnect(id: string): Promise<{ disconnected: boolean }> {
    const now = new Date().toISOString();
    const res = await this.db
      .update(socialAccounts)
      .set({
        username: null,
        displayName: null,
        accountIdentifier: null,
        connectionType: 'not_configured',
        grantedPermissionsJson: '[]',
        status: 'not_configured',
        lastVerifiedAt: null,
        authExpiresAt: null,
        updatedAt: now,
      })
      .where(eq(socialAccounts.id, id))
      .returning();

    if (res.length > 0) {
      this.logger.info('social', `Disconnected ${res[0].platform} account configuration`);
      return { disconnected: true };
    }
    return { disconnected: false };
  }
}
