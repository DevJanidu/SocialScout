import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import { socialAccounts } from '../database/schema';
import type { SocialPlatform } from '../../shared/constants/domain';

export type PlatformOperation =
  | 'draft_comment_user_assisted'
  | 'publish_own_post'
  | 'read_own_insights'
  | 'public_website_audit'
  | 'auto_follow'
  | 'automated_third_party_comment'
  | 'automated_third_party_like';

export type ExecutionChannel = 'official_api' | 'authorized_playwright' | 'user_assisted';

export interface CapabilityCheckResult {
  allowed: boolean;
  channel: ExecutionChannel | null;
  outcomeCategory:
    | 'allowed'
    | 'auth_required'
    | 'auth_expired'
    | 'unsupported_platform_action';
  reason: string;
}

const UNSUPPORTED_GLOBAL_ACTIONS = new Set<PlatformOperation>([
  'auto_follow',
  'automated_third_party_comment',
  'automated_third_party_like',
]);

/**
 * Explicit hybrid platform capability validator governing Official API vs Authorized Playwright
 * vs User-Assisted operations. Prevents unauthorized or policy-violating actions BEFORE execution
 * and classifies them separately from internal application failures.
 */
export class PlatformCapabilityValidator {
  constructor(private readonly db: AppDatabase) {}

  async validateAction(params: {
    platform: SocialPlatform | 'public_web';
    operation: PlatformOperation;
  }): Promise<CapabilityCheckResult> {
    const { platform, operation } = params;

    // 1. Explicitly block forbidden / unsupported automation actions everywhere
    if (UNSUPPORTED_GLOBAL_ACTIONS.has(operation)) {
      return {
        allowed: false,
        channel: null,
        outcomeCategory: 'unsupported_platform_action',
        reason: `Operation "${operation}" is intentionally unsupported to protect user accounts and respect platform terms.`,
      };
    }

    // 2. Public website audits via Authorized Playwright / deterministic HTTP
    if (platform === 'public_web' && operation === 'public_website_audit') {
      return {
        allowed: true,
        channel: 'authorized_playwright',
        outcomeCategory: 'allowed',
        reason: 'Permitted public business website auditing is supported.',
      };
    }

    // 3. User-assisted local engagement drafting is always supported without OAuth
    if (operation === 'draft_comment_user_assisted') {
      return {
        allowed: true,
        channel: 'user_assisted',
        outcomeCategory: 'allowed',
        reason: 'User-assisted comment drafting is supported locally.',
      };
    }

    // 4. Future platforms (Facebook / LinkedIn) are explicitly flagged unsupported until Phase 3
    if (platform === 'facebook' || platform === 'linkedin') {
      return {
        allowed: false,
        channel: null,
        outcomeCategory: 'unsupported_platform_action',
        reason: `${platform} official API integration is staged for a future phase.`,
      };
    }

    // 5. Official API actions on Instagram / TikTok require verified, non-expired authorization
    const rows = await this.db
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.platform, platform))
      .limit(1);
    const acc = rows[0];

    if (!acc || acc.status === 'not_configured' || acc.status === 'authorization_required') {
      return {
        allowed: false,
        channel: 'official_api',
        outcomeCategory: 'auth_required',
        reason: `${platform} requires verified official OAuth authorization before executing "${operation}".`,
      };
    }

    if (
      acc.status === 'expired' ||
      (acc.authExpiresAt && Date.parse(acc.authExpiresAt) <= Date.now())
    ) {
      await this.db
        .update(socialAccounts)
        .set({ status: 'expired', updatedAt: new Date().toISOString() })
        .where(eq(socialAccounts.id, acc.id));

      return {
        allowed: false,
        channel: 'official_api',
        outcomeCategory: 'auth_expired',
        reason: `${platform} authentication has expired. Reconnect your account before retrying "${operation}".`,
      };
    }

    if (acc.status !== 'verified') {
      return {
        allowed: false,
        channel: 'official_api',
        outcomeCategory: 'auth_required',
        reason: `${platform} account status is "${acc.status}"; verified official OAuth is required.`,
      };
    }

    return {
      allowed: true,
      channel: 'official_api',
      outcomeCategory: 'allowed',
      reason: `Authorized official API operation "${operation}" permitted on ${platform}.`,
    };
  }
}
