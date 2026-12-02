import type { SocialAccountDTO } from '../../shared/types';

export type CapabilityStatus =
  | 'supported'
  | 'permission_required'
  | 'provider_required'
  | 'unsupported'
  | 'unavailable';

export interface PlatformCapabilityRow {
  capability: string;
  label: string;
  instagram: CapabilityStatus;
  tiktok: CapabilityStatus;
  instagramDetail: string;
  tiktokDetail: string;
  assistedAlternative?: string;
}

export interface PlatformCapabilityMatrixDTO {
  generatedAt: string;
  connectedAccounts: {
    instagram: { connected: boolean; username: string | null; health: string };
    tiktok: { connected: boolean; username: string | null; health: string };
  };
  rows: PlatformCapabilityRow[];
}

/**
 * Builds an honest, live-account-aware capability matrix for Instagram and TikTok.
 * Never claims unsupported third-party discovery, post scraping, or automated outbound commenting works.
 */
export function buildPlatformCapabilityMatrix(
  accounts: SocialAccountDTO[]
): PlatformCapabilityMatrixDTO {
  const igAcc = accounts.find((a) => a.platform === 'instagram');
  const ttAcc = accounts.find((a) => a.platform === 'tiktok');
  const igConnected = Boolean(igAcc && igAcc.status === 'verified' && igAcc.externalProvider === 'meta');
  const ttConnected = Boolean(ttAcc && ttAcc.status === 'verified');

  const rows: PlatformCapabilityRow[] = [
    {
      capability: 'account_authentication',
      label: 'Account authentication',
      instagram: igConnected ? 'supported' : 'permission_required',
      tiktok: ttConnected ? 'supported' : 'permission_required',
      instagramDetail: igConnected
        ? `Connected via Meta Instagram API with Unified Login (@${igAcc?.username ?? 'account'})`
        : igAcc?.externalProvider === 'zernio'
          ? 'Legacy Zernio connection detected. Reconnect with Meta (Instagram API with Unified Login).'
          : 'Connect Instagram Business/Creator account via Meta Unified Login (graph.facebook.com).',
      tiktokDetail: ttConnected
        ? `Connected via Zernio OAuth (@${ttAcc?.username ?? 'account'}) with auto-refreshing tokens`
        : 'Connect TikTok account via Zernio OAuth.',
    },
    {
      capability: 'business_profile_discovery',
      label: 'Business profile discovery',
      instagram: 'provider_required',
      tiktok: 'provider_required',
      instagramDetail:
        'Meta APIs do not provide city/niche search. SocialScout discovers verified IG handles via Overture Maps Places (CDLA-Permissive-2.0) and public business homepage links.',
      tiktokDetail:
        'TikTok provides no commercial business discovery API (Research API is non-commercial only). SocialScout discovers verified TikTok handles via Overture Maps Places and public business homepage links.',
      assistedAlternative: 'Overture Maps social-link discovery + public website link extraction + manual profile import.',
    },
    {
      capability: 'keyword_discovery',
      label: 'Keyword discovery',
      instagram: 'unsupported',
      tiktok: 'unsupported',
      instagramDetail: 'Official Instagram Graph API does not allow arbitrary keyword search of third-party business accounts.',
      tiktokDetail: 'TikTok has no commercially permitted keyword search API for third-party business accounts.',
      assistedAlternative: 'Use Overture Maps category + city filtering for profiles with verified social handles.',
    },
    {
      capability: 'hashtag_discovery',
      label: 'Hashtag discovery',
      instagram: 'permission_required',
      tiktok: 'unsupported',
      instagramDetail:
        'Instagram Hashtag Search API requires approved Meta Graph permissions (30 unique hashtags/7 days, no user PII/bio returned). Not exposed via Zernio.',
      tiktokDetail: 'TikTok hashtag search is restricted to non-commercial Research API only.',
      assistedAlternative: 'Manual hashtag exploration in Instagram/TikTok with one-click profile import into SocialScout.',
    },
    {
      capability: 'profile_information_retrieval',
      label: 'Profile information retrieval',
      instagram: 'permission_required',
      tiktok: 'unavailable',
      instagramDetail:
        'Meta Business Discovery API can read public bio/followers/media count for known IG Business handles with direct Meta Graph Business Discovery permission (not exposed via Zernio).',
      tiktokDetail: 'TikTok Display API exposes only the authenticated user’s own profile, not third-party business profiles.',
      assistedAlternative: 'Store verified handle/URL + business metadata from Overture/website; never fabricate follower counts or bios.',
    },
    {
      capability: 'public_post_retrieval',
      label: 'Public post retrieval (third-party)',
      instagram: 'permission_required',
      tiktok: 'unavailable',
      instagramDetail: 'Requires Meta Business Discovery Graph permission for known Business accounts; Zernio only reads own-account posts.',
      tiktokDetail: 'Not available for third-party accounts under commercial TikTok APIs.',
      assistedAlternative: 'Open the verified profile URL directly in browser and paste/link a real post into Engagement Queue.',
    },
    {
      capability: 'public_video_retrieval',
      label: 'Public video retrieval (third-party)',
      instagram: 'permission_required',
      tiktok: 'unavailable',
      instagramDetail: 'Same as IG public post retrieval (Reels require Meta Business Discovery permission).',
      tiktokDetail: 'TikTok provides no commercial third-party video feed API.',
      assistedAlternative: 'Open the verified TikTok profile URL and add a real video URL for assisted comment drafting.',
    },
    {
      capability: 'comment_retrieval',
      label: 'Comment retrieval',
      instagram: igConnected ? 'supported' : 'permission_required',
      tiktok: ttConnected ? 'permission_required' : 'permission_required',
      instagramDetail: 'Supported on your own connected Instagram posts via Zernio (/v1/comments). Third-party post comments are unavailable.',
      tiktokDetail: 'Own-post comment reading depends on granted Zernio/TikTok scopes. Third-party video comments are unavailable.',
    },
    {
      capability: 'supported_commenting',
      label: 'Outbound commenting on third-party posts',
      instagram: 'unsupported',
      tiktok: 'unsupported',
      instagramDetail: 'Prohibited by Meta Platform Terms for automated third-party commenting.',
      tiktokDetail: 'Prohibited by TikTok Platform Terms for automated third-party commenting.',
      assistedAlternative: 'Streamlined User-Assisted Engagement Queue: copy tailored draft, open exact profile/post, and mark User Confirmed.',
    },
    {
      capability: 'supported_messaging',
      label: 'Direct messaging / Outreach',
      instagram: 'permission_required',
      tiktok: 'unsupported',
      instagramDetail: 'Meta permits replies within 24h of user-initiated DM or Comment-to-DM on own posts; unsolicited cold DMs are prohibited.',
      tiktokDetail: 'TikTok does not provide a cold outbound DM API.',
      assistedAlternative: 'Prepare personalized outreach suggestions in CRM and use public business email/phone or user-assisted DM.',
    },
    {
      capability: 'own_account_publishing',
      label: 'Own-account publishing & scheduling',
      instagram: igConnected ? 'supported' : 'permission_required',
      tiktok: ttConnected ? 'supported' : 'permission_required',
      instagramDetail: 'Supported via Zernio POST /v1/posts (Feed, Carousel, Reel, Story).',
      tiktokDetail: 'Supported via Zernio POST /v1/posts (Video & Photo with privacy/consent flags).',
    },
  ];

  return {
    generatedAt: new Date().toISOString(),
    connectedAccounts: {
      instagram: {
        connected: igConnected,
        username: igAcc?.username ?? null,
        health: igAcc?.connectionHealth ?? 'disconnected',
      },
      tiktok: {
        connected: ttConnected,
        username: ttAcc?.username ?? null,
        health: ttAcc?.connectionHealth ?? 'disconnected',
      },
    },
    rows,
  };
}
