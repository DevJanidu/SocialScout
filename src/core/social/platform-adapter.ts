import type { SocialPlatform } from '../../shared/constants/domain';
import type { SocialConnectionHealthState, ZernioAccountDTO } from '../../shared/types';

export type SupportedInstagramFormat = 'post' | 'reel' | 'story' | 'carousel';
export type SupportedTikTokFormat = 'video' | 'photo';
export type PublishingFormat = SupportedInstagramFormat | SupportedTikTokFormat;

export interface PlatformDomainCapability {
  supported: boolean;
  executionMode: 'official_api' | 'user_assisted' | 'unsupported';
  requiredPermissions: string[];
  reason: string;
}

export interface PlatformPublishingCapability extends PlatformDomainCapability {
  supportedFormats: PublishingFormat[];
  maxCarouselItems?: number;
  requiresConsentFlags?: boolean;
}

export interface PlatformAdapterCapabilities {
  platform: SocialPlatform;
  displayName: string;
  publishing: PlatformPublishingCapability;
  contentDiscovery: PlatformDomainCapability;
  incomingEngagement: PlatformDomainCapability & {
    supportsOwnPostComments: boolean;
    supportsDirectMessages: boolean;
    dmWindowHours: number | null;
  };
  thirdPartyEngagement: PlatformDomainCapability & {
    supportsAutoComment: false;
    supportsAutoLike: false;
    supportsAutoFollow: false;
  };
  analytics: PlatformDomainCapability;
  accountManagement: PlatformDomainCapability;
}

export interface PlatformAccountStatusSnapshot {
  platform: SocialPlatform;
  connected: boolean;
  accountId: string | null;
  username: string | null;
  health: SocialConnectionHealthState;
  grantedPermissions: string[];
  missingPermissions: string[];
  canPublish: boolean;
  canReplyOwnComments: boolean;
  canReplyDirectMessages: boolean;
  canFetchAnalytics: boolean;
}

export interface FormatEligibilityCheck {
  eligible: boolean;
  reason: string;
}

export interface SocialPlatformAdapter {
  readonly platform: SocialPlatform;
  getCapabilities(): PlatformAdapterCapabilities;
  evaluateAccountStatus(account: ZernioAccountDTO | null): PlatformAccountStatusSnapshot;
  validatePublishFormat(params: {
    format: PublishingFormat;
    mediaUrls: string[];
    caption: string;
    account: PlatformAccountStatusSnapshot;
    tiktokConsentConfirmed?: boolean;
  }): FormatEligibilityCheck;
}

function hasAnyPermission(granted: string[], candidates: string[]): boolean {
  if (granted.length === 0) return false;
  const lower = new Set(granted.map((g) => g.toLowerCase()));
  return candidates.some((c) => lower.has(c.toLowerCase()));
}

function isAccountHealthyForWrite(account: ZernioAccountDTO | null): boolean {
  if (!account || !account.isActive) return false;
  return (
    account.health !== 'disconnected' &&
    account.health !== 'reconnection_required' &&
    account.health !== 'missing_permissions'
  );
}

export class InstagramPlatformAdapter implements SocialPlatformAdapter {
  readonly platform: SocialPlatform = 'instagram';

  getCapabilities(): PlatformAdapterCapabilities {
    return {
      platform: 'instagram',
      displayName: 'Instagram',
      publishing: {
        supported: true,
        executionMode: 'official_api',
        requiredPermissions: ['instagram_content_publish', 'publish'],
        supportedFormats: ['post', 'reel', 'story', 'carousel'],
        maxCarouselItems: 20,
        reason: 'Instagram Business/Creator publishing supported via Zernio official API.',
      },
      contentDiscovery: {
        supported: true,
        executionMode: 'official_api',
        requiredPermissions: ['instagram_basic'],
        reason: 'Authorized handle lookup and own-media reads only; arbitrary city scraping is unsupported.',
      },
      incomingEngagement: {
        supported: true,
        executionMode: 'official_api',
        requiredPermissions: ['instagram_manage_comments', 'instagram_manage_messages'],
        supportsOwnPostComments: true,
        supportsDirectMessages: true,
        dmWindowHours: 24,
        reason: 'Own-post comment replies and 24-hour messaging-window DM replies supported via Zernio.',
      },
      thirdPartyEngagement: {
        supported: false,
        executionMode: 'user_assisted',
        requiredPermissions: [],
        supportsAutoComment: false,
        supportsAutoLike: false,
        supportsAutoFollow: false,
        reason:
          'Meta APIs prohibit automated third-party commenting, liking, and following. Routed to user-assisted workflow.',
      },
      analytics: {
        supported: true,
        executionMode: 'official_api',
        requiredPermissions: ['instagram_manage_insights', 'analytics'],
        reason: 'Account and post insights available when analytics permission is granted.',
      },
      accountManagement: {
        supported: true,
        executionMode: 'official_api',
        requiredPermissions: ['instagram_basic'],
        reason: 'Identity, avatar sync, and health checks supported via Zernio.',
      },
    };
  }

  evaluateAccountStatus(account: ZernioAccountDTO | null): PlatformAccountStatusSnapshot {
    const missing = account?.healthDetails?.missingPermissions ?? [];
    const granted = account?.grantedPermissions ?? [];
    const writable = isAccountHealthyForWrite(account);
    const hasExplicitPerms = granted.length > 0;

    return {
      platform: 'instagram',
      connected: Boolean(account && account.isActive),
      accountId: account?.id ?? null,
      username: account?.username ?? null,
      health: account?.health ?? 'disconnected',
      grantedPermissions: granted,
      missingPermissions: missing,
      canPublish:
        writable &&
        (account?.healthDetails?.canPost !== false) &&
        (!hasExplicitPerms ||
          hasAnyPermission(granted, ['publish', 'content_publish', 'instagram_content_publish', 'posts:write'])),
      canReplyOwnComments:
        writable &&
        (!hasExplicitPerms ||
          hasAnyPermission(granted, ['comments', 'manage_comments', 'instagram_manage_comments', 'comments:write'])),
      canReplyDirectMessages:
        writable &&
        (!hasExplicitPerms ||
          hasAnyPermission(granted, ['messages', 'manage_messages', 'instagram_manage_messages', 'dm:write'])),
      canFetchAnalytics:
        writable &&
        (account?.healthDetails?.canFetchAnalytics === true ||
          hasAnyPermission(granted, ['analytics', 'insights', 'instagram_manage_insights'])),
    };
  }

  validatePublishFormat(params: {
    format: PublishingFormat;
    mediaUrls: string[];
    caption: string;
    account: PlatformAccountStatusSnapshot;
  }): FormatEligibilityCheck {
    if (!params.account.connected || !params.account.canPublish) {
      return {
        eligible: false,
        reason: `Instagram account is not authorized for publishing (health: ${params.account.health}).`,
      };
    }
    const allowed: PublishingFormat[] = ['post', 'reel', 'story', 'carousel'];
    if (!allowed.includes(params.format)) {
      return {
        eligible: false,
        reason: `Format "${params.format}" is not supported on Instagram.`,
      };
    }
    if (params.mediaUrls.length === 0) {
      return {
        eligible: false,
        reason: `Instagram ${params.format} requires at least one uploaded media asset.`,
      };
    }
    if (params.format === 'carousel' && (params.mediaUrls.length < 2 || params.mediaUrls.length > 20)) {
      return {
        eligible: false,
        reason: 'Instagram carousels require between 2 and 20 media items.',
      };
    }
    if (params.caption.length > 2200) {
      return {
        eligible: false,
        reason: 'Instagram caption exceeds the 2,200-character limit.',
      };
    }
    return { eligible: true, reason: `Instagram ${params.format} is eligible for Zernio submission.` };
  }
}

export class TikTokPlatformAdapter implements SocialPlatformAdapter {
  readonly platform: SocialPlatform = 'tiktok';

  getCapabilities(): PlatformAdapterCapabilities {
    return {
      platform: 'tiktok',
      displayName: 'TikTok',
      publishing: {
        supported: true,
        executionMode: 'official_api',
        requiredPermissions: ['video.publish', 'publish'],
        supportedFormats: ['video', 'photo'],
        requiresConsentFlags: true,
        reason: 'TikTok video and photo publishing supported via Zernio with explicit creator consent flags.',
      },
      contentDiscovery: {
        supported: false,
        executionMode: 'user_assisted',
        requiredPermissions: [],
        reason: 'TikTok does not offer a commercially permitted third-party business discovery API.',
      },
      incomingEngagement: {
        supported: true,
        executionMode: 'official_api',
        requiredPermissions: ['comment.list.manage', 'comments'],
        supportsOwnPostComments: true,
        supportsDirectMessages: false,
        dmWindowHours: null,
        reason: 'Permission-dependent own-post comment management via Zernio; automated DM replies unsupported.',
      },
      thirdPartyEngagement: {
        supported: false,
        executionMode: 'user_assisted',
        requiredPermissions: [],
        supportsAutoComment: false,
        supportsAutoLike: false,
        supportsAutoFollow: false,
        reason:
          'TikTok APIs prohibit automated third-party commenting, liking, and following. Routed to user-assisted workflow.',
      },
      analytics: {
        supported: true,
        executionMode: 'official_api',
        requiredPermissions: ['user.info.stats', 'analytics'],
        reason: 'Own-account analytics available when permitted on the connected account.',
      },
      accountManagement: {
        supported: true,
        executionMode: 'official_api',
        requiredPermissions: ['user.info.basic'],
        reason: 'Identity, avatar sync, and auto-refreshed token health checks supported via Zernio.',
      },
    };
  }

  evaluateAccountStatus(account: ZernioAccountDTO | null): PlatformAccountStatusSnapshot {
    const missing = account?.healthDetails?.missingPermissions ?? [];
    const granted = account?.grantedPermissions ?? [];
    const writable = isAccountHealthyForWrite(account);
    const hasExplicitPerms = granted.length > 0;

    return {
      platform: 'tiktok',
      connected: Boolean(account && account.isActive),
      accountId: account?.id ?? null,
      username: account?.username ?? null,
      health: account?.health ?? 'disconnected',
      grantedPermissions: granted,
      missingPermissions: missing,
      canPublish:
        writable &&
        (account?.healthDetails?.canPost !== false) &&
        (!hasExplicitPerms ||
          hasAnyPermission(granted, ['publish', 'video.publish', 'video.upload', 'posts:write'])),
      canReplyOwnComments:
        writable &&
        hasAnyPermission(granted, ['comments', 'comment.list.manage', 'comments:write']),
      canReplyDirectMessages: false,
      canFetchAnalytics:
        writable &&
        (account?.healthDetails?.canFetchAnalytics === true ||
          hasAnyPermission(granted, ['analytics', 'user.info.stats'])),
    };
  }

  validatePublishFormat(params: {
    format: PublishingFormat;
    mediaUrls: string[];
    caption: string;
    account: PlatformAccountStatusSnapshot;
    tiktokConsentConfirmed?: boolean;
  }): FormatEligibilityCheck {
    if (!params.account.connected || !params.account.canPublish) {
      return {
        eligible: false,
        reason: `TikTok account is not authorized for publishing (health: ${params.account.health}).`,
      };
    }
    const allowed: PublishingFormat[] = ['video', 'photo'];
    if (!allowed.includes(params.format)) {
      return {
        eligible: false,
        reason: `Format "${params.format}" is not supported on TikTok (use video or photo).`,
      };
    }
    if (params.mediaUrls.length === 0) {
      return {
        eligible: false,
        reason: `TikTok ${params.format} requires at least one uploaded media asset.`,
      };
    }
    if (params.tiktokConsentConfirmed === false) {
      return {
        eligible: false,
        reason: 'TikTok publishing requires explicit creator content consent confirmation.',
      };
    }
    if (params.caption.length > 2200) {
      return {
        eligible: false,
        reason: 'TikTok caption exceeds the 2,200-character limit.',
      };
    }
    return { eligible: true, reason: `TikTok ${params.format} is eligible for Zernio submission.` };
  }
}

export class PlannedPlatformAdapter implements SocialPlatformAdapter {
  constructor(
    public readonly platform: SocialPlatform,
    private readonly displayName: string
  ) {}

  getCapabilities(): PlatformAdapterCapabilities {
    const staged: PlatformDomainCapability = {
      supported: false,
      executionMode: 'unsupported',
      requiredPermissions: [],
      reason: `${this.displayName} adapter is architected for a future integration phase.`,
    };
    return {
      platform: this.platform,
      displayName: this.displayName,
      publishing: { ...staged, supportedFormats: [] },
      contentDiscovery: staged,
      incomingEngagement: {
        ...staged,
        supportsOwnPostComments: false,
        supportsDirectMessages: false,
        dmWindowHours: null,
      },
      thirdPartyEngagement: {
        supported: false,
        executionMode: 'user_assisted',
        requiredPermissions: [],
        supportsAutoComment: false,
        supportsAutoLike: false,
        supportsAutoFollow: false,
        reason: `${this.displayName} third-party engagement is user-assisted only.`,
      },
      analytics: staged,
      accountManagement: staged,
    };
  }

  evaluateAccountStatus(_account: ZernioAccountDTO | null): PlatformAccountStatusSnapshot {
    return {
      platform: this.platform,
      connected: false,
      accountId: null,
      username: null,
      health: 'disconnected',
      grantedPermissions: [],
      missingPermissions: [],
      canPublish: false,
      canReplyOwnComments: false,
      canReplyDirectMessages: false,
      canFetchAnalytics: false,
    };
  }

  validatePublishFormat(): FormatEligibilityCheck {
    return {
      eligible: false,
      reason: `${this.displayName} publishing is not enabled in this release.`,
    };
  }
}

export class PlatformAdapterRegistry {
  private readonly adapters = new Map<SocialPlatform, SocialPlatformAdapter>();

  constructor() {
    this.register(new InstagramPlatformAdapter());
    this.register(new TikTokPlatformAdapter());
    this.register(new PlannedPlatformAdapter('facebook', 'Facebook'));
    this.register(new PlannedPlatformAdapter('linkedin', 'LinkedIn'));
  }

  register(adapter: SocialPlatformAdapter): void {
    this.adapters.set(adapter.platform, adapter);
  }

  get(platform: SocialPlatform): SocialPlatformAdapter {
    const adapter = this.adapters.get(platform);
    if (!adapter) {
      throw new Error(`No platform adapter registered for "${platform}".`);
    }
    return adapter;
  }

  listCapabilities(): PlatformAdapterCapabilities[] {
    return Array.from(this.adapters.values()).map((a) => a.getCapabilities());
  }
}
