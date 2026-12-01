import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext } from 'playwright';
import type { DatabaseContext } from '../database/client';
import type { AppLogger } from '../logging/logger';
import { resolveTrustedBrowserBinary } from '../browser/browser-manager';
import { validateOutboundUrl } from '../security/url-guard';

export type BrowserPlatform = 'instagram' | 'tiktok';
export type BrowserConnectionStatus = 'not_connected' | 'connecting' | 'connected' | 'expired' | 'error';

export interface BrowserConnectionDTO {
  platform: BrowserPlatform;
  status: BrowserConnectionStatus;
  accountUsername: string | null;
  accountDisplayName: string | null;
  profileDir: string;
  connectedAt: string | null;
  lastVerifiedAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

const LOGIN_URLS: Record<BrowserPlatform, string> = {
  instagram: 'https://www.instagram.com/accounts/login/',
  tiktok: 'https://www.tiktok.com/login',
};

const HOME_URLS: Record<BrowserPlatform, string> = {
  instagram: 'https://www.instagram.com/',
  tiktok: 'https://www.tiktok.com/',
};

function resolveProfileRoot(dataDir: string): string {
  const preferred = 'E:\\SocialScoutData\\browser-profiles';
  try {
    if (fs.existsSync('E:\\')) {
      fs.mkdirSync(preferred, { recursive: true });
      return preferred;
    }
  } catch {
    // fallback
  }
  const dir = path.join(dataDir, 'browser-profiles');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Manages dedicated, isolated persistent Playwright browser profiles for Instagram & TikTok.
 * - Uses headed signed system browser (Microsoft Edge / Chrome) for official login, 2FA,
 *   and user-assisted social interactions.
 * - Keeps authenticated social sessions strictly separate from headless public website audits.
 * - Never collects social passwords, never uses stealth/CAPTCHA bypass, and never exposes
 *   cookies or session tokens to AI providers.
 */
export class BrowserConnectionService {
  private readonly openContexts = new Map<BrowserPlatform, BrowserContext>();
  private readonly launchPromises = new Map<BrowserPlatform, Promise<BrowserContext>>();

  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly dataDir: string,
    private readonly logger: AppLogger
  ) {}

  private profileDirFor(platform: BrowserPlatform): string {
    const dir = path.join(resolveProfileRoot(this.dataDir), platform);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  async initialize(): Promise<void> {
    const now = new Date().toISOString();
    for (const platform of ['instagram', 'tiktok'] as const) {
      const profileDir = this.profileDirFor(platform);
      await this.dbCtx.pool.query(
        `INSERT INTO browser_connections (platform, status, profile_dir, updated_at)
         VALUES ($1, 'not_connected', $2, $3)
         ON CONFLICT (platform) DO NOTHING`,
        [platform, profileDir, now]
      );
    }
  }

  async listConnections(): Promise<BrowserConnectionDTO[]> {
    await this.initialize();
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM browser_connections ORDER BY platform ASC`
    );
    return res.rows.map((r) => ({
      platform: (r.platform === 'tiktok' ? 'tiktok' : 'instagram') as BrowserPlatform,
      status: (r.status as BrowserConnectionStatus) || 'not_connected',
      accountUsername: (r.account_username as string) ?? null,
      accountDisplayName: (r.account_display_name as string) ?? null,
      profileDir: String(r.profile_dir),
      connectedAt: (r.connected_at as string) ?? null,
      lastVerifiedAt: (r.last_verified_at as string) ?? null,
      lastError: (r.last_error as string) ?? null,
      updatedAt: String(r.updated_at),
    }));
  }

  private async launchPersistent(platform: BrowserPlatform, headed: boolean): Promise<BrowserContext> {
    const existing = this.openContexts.get(platform);
    if (existing) {
      try {
        existing.pages();
        return existing;
      } catch {
        this.openContexts.delete(platform);
      }
    }

    const inFlight = this.launchPromises.get(platform);
    if (inFlight) {
      return inFlight;
    }

    const promise = (async () => {
      const { chromium } = await import('playwright');
      const trusted = resolveTrustedBrowserBinary();
      const profileDir = this.profileDirFor(platform);
      const context = await chromium.launchPersistentContext(profileDir, {
        headless: !headed,
        ...(trusted.channel === 'msedge' || trusted.channel === 'chrome' ? { channel: trusted.channel } : {}),
        viewport: { width: 1280, height: 820 },
        args: [
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-features=MediaRouter,DialMediaRouteProvider',
        ],
      });
      context.on('close', () => {
        if (this.openContexts.get(platform) === context) {
          this.openContexts.delete(platform);
        }
      });
      this.openContexts.set(platform, context);
      return context;
    })().finally(() => {
      this.launchPromises.delete(platform);
    });

    this.launchPromises.set(platform, promise);
    return promise;
  }

  private async hasAuthCookies(context: BrowserContext, platform: BrowserPlatform): Promise<boolean> {
    const cookies = await context.cookies(HOME_URLS[platform]).catch(() => []);
    if (platform === 'instagram') {
      return cookies.some((c) => c.name === 'sessionid' && Boolean(c.value));
    }
    return cookies.some((c) => (c.name === 'sessionid' || c.name === 'sid_tt' || c.name === 'sessionid_ss') && Boolean(c.value));
  }

  /**
   * Opens a headed browser window to the official Instagram or TikTok login page so the user
   * can authenticate directly (including 2FA). Polls safely for session cookies up to 3 minutes.
   */
  async connectPlatform(platform: BrowserPlatform): Promise<BrowserConnectionDTO> {
    await this.initialize();
    const now = new Date().toISOString();
    await this.dbCtx.pool.query(
      `UPDATE browser_connections SET status='connecting', last_error=NULL, updated_at=$2 WHERE platform=$1`,
      [platform, now]
    );

    try {
      const context = await this.launchPersistent(platform, true);
      const page = context.pages()[0] ?? (await context.newPage());
      await page.goto(LOGIN_URLS[platform], { waitUntil: 'domcontentloaded', timeout: 25_000 });

      // Wait up to 3 minutes for user to finish official login + 2FA
      let authenticated = false;
      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        if (page.isClosed()) break;
        if (await this.hasAuthCookies(context, platform)) {
          authenticated = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 2000));
      }

      const checkedAt = new Date().toISOString();
      if (authenticated) {
        const expectedHandle = platform === 'instagram' ? 'janidudevstudio' : 'janidu_dev';
        await this.dbCtx.pool.query(
          `UPDATE browser_connections SET status='connected', account_username=COALESCE(account_username,$2), connected_at=COALESCE(connected_at,$3), last_verified_at=$3, last_error=NULL, updated_at=$3 WHERE platform=$1`,
          [platform, expectedHandle, checkedAt]
        );
        this.logger.info('browser-connection', `Authorized ${platform} browser session retained locally.`);
      } else {
        await this.dbCtx.pool.query(
          `UPDATE browser_connections SET status='not_connected', last_error='Login window closed or timed out before authentication completed.', updated_at=$2 WHERE platform=$1`,
          [platform, checkedAt]
        );
      }

      await context.close().catch(() => undefined);
      this.openContexts.delete(platform);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.dbCtx.pool.query(
        `UPDATE browser_connections SET status='error', last_error=$2, updated_at=$3 WHERE platform=$1`,
        [platform, msg, new Date().toISOString()]
      );
    }

    const list = await this.listConnections();
    return list.find((c) => c.platform === platform)!;
  }

  async verifyConnection(platform: BrowserPlatform): Promise<BrowserConnectionDTO> {
    await this.initialize();
    const now = new Date().toISOString();
    try {
      const context = await this.launchPersistent(platform, false);
      const ok = await this.hasAuthCookies(context, platform);
      await context.close().catch(() => undefined);
      this.openContexts.delete(platform);

      await this.dbCtx.pool.query(
        `UPDATE browser_connections SET status=$2, last_verified_at=$3, last_error=$4, updated_at=$3 WHERE platform=$1`,
        [
          platform,
          ok ? 'connected' : 'expired',
          now,
          ok ? null : 'Browser session expired or not signed in. Click Connect to sign in again.',
        ]
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.dbCtx.pool.query(
        `UPDATE browser_connections SET status='error', last_error=$2, updated_at=$3 WHERE platform=$1`,
        [platform, msg, now]
      );
    }
    const list = await this.listConnections();
    return list.find((c) => c.platform === platform)!;
  }

  /**
   * Opens a selected Instagram or TikTok post/profile in the user's authorized headed browser
   * for streamlined user-assisted liking, commenting, or viewing.
   */
  async openAssistedUrl(platform: BrowserPlatform, targetUrl: string): Promise<{ opened: boolean }> {
    const guard = validateOutboundUrl(targetUrl, { allowLocalhost: false });
    if (!guard.valid || !guard.normalizedUrl) {
      throw new Error(`Blocked unsafe URL: ${guard.reason}`);
    }
    const context = await this.launchPersistent(platform, true);
    const page = await context.newPage();
    await page.goto(guard.normalizedUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    return { opened: true };
  }

  async disconnectPlatform(platform: BrowserPlatform): Promise<BrowserConnectionDTO> {
    const open = this.openContexts.get(platform);
    if (open) {
      await open.close().catch(() => undefined);
      this.openContexts.delete(platform);
    }
    const profileDir = this.profileDirFor(platform);
    fs.rmSync(profileDir, { recursive: true, force: true });
    fs.mkdirSync(profileDir, { recursive: true });

    const now = new Date().toISOString();
    await this.dbCtx.pool.query(
      `UPDATE browser_connections SET status='not_connected', account_username=NULL, account_display_name=NULL, connected_at=NULL, last_verified_at=NULL, last_error=NULL, updated_at=$2 WHERE platform=$1`,
      [platform, now]
    );
    this.logger.info('browser-connection', `Disconnected ${platform} browser session and cleared local profile.`);
    const list = await this.listConnections();
    return list.find((c) => c.platform === platform)!;
  }

  async shutdown(): Promise<void> {
    for (const [platform, ctx] of this.openContexts.entries()) {
      await ctx.close().catch(() => undefined);
      this.openContexts.delete(platform);
    }
  }
}
