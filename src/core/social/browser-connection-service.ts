import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type { DatabaseContext } from '../database/client';
import type { AppLogger } from '../logging/logger';
import type { SettingsService } from '../settings/settings-service';
import {
  resolveTrustedBrowserBinary,
  SAFE_QUIET_BROWSER_ARGS,
  type ResolvedBrowserBinary,
} from '../browser/browser-manager';
import { validateOutboundUrl } from '../security/url-guard';

export type BrowserPlatform = 'instagram' | 'tiktok';
export type BrowserConnectionStatus = 'not_connected' | 'connecting' | 'connected' | 'expired' | 'error';
export type BrowserVerificationState = 'ok' | 'verification_required' | 'login_required';

export type SocialPageClassification =
  | 'ok'
  | 'verification_challenge'
  | 'auth_required'
  | 'deleted_or_renamed'
  | 'private_profile'
  | 'temporary_error';

export interface SocialPageStateResult {
  classification: SocialPageClassification;
  reason: string | null;
}

export interface BrowserConnectionDTO {
  platform: BrowserPlatform;
  status: BrowserConnectionStatus;
  accountUsername: string | null;
  accountDisplayName: string | null;
  profileDir: string;
  browserChannel: string | null;
  verificationState: BrowserVerificationState;
  verificationReason: string | null;
  pausedAt: string | null;
  lastUrl: string | null;
  profileExistsOnDisk: boolean;
  connectedAt: string | null;
  lastVerifiedAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

export interface VerifyAndResumeResult {
  resumed: boolean;
  restoredTasks: number;
  message: string;
  connection: BrowserConnectionDTO;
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
  if (process.env.VITEST !== 'true') {
    const preferred = 'E:\\SocialScoutData\\browser-profiles';
    try {
      if (fs.existsSync('E:\\')) {
        fs.mkdirSync(preferred, { recursive: true });
        return preferred;
      }
    } catch {
      // fallback to app dataDir
    }
  }
  const dir = path.join(dataDir, 'browser-profiles');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Deterministic, read-only classifier for social profile / feed page states.
 * Detects verification challenges (TikTok slider/CAPTCHA, IG checkpoint), login walls,
 * deleted/renamed profiles, private accounts, and temporary platform errors.
 * Never automates or bypasses verification challenges.
 */
export function classifySocialPageState(input: {
  platform: BrowserPlatform;
  url: string;
  title: string;
  bodyText: string;
  hasChallengeDom?: boolean;
}): SocialPageStateResult {
  const url = (input.url || '').toLowerCase();
  const title = (input.title || '').toLowerCase();
  const body = (input.bodyText || '').slice(0, 6000).toLowerCase();

  // 1. Verification / CAPTCHA challenge (highest priority — must pause immediately)
  if (input.hasChallengeDom) {
    return {
      classification: 'verification_challenge',
      reason:
        input.platform === 'tiktok'
          ? 'TikTok verification challenge (slider or puzzle) detected. Complete verification manually in the browser before resuming.'
          : 'Instagram security verification challenge detected. Complete verification manually in the browser before resuming.',
    };
  }

  if (input.platform === 'tiktok') {
    if (
      /captcha|verify|secsdk|tiktok_verify|puzzle/i.test(url) ||
      /\b(drag the slider|slide to complete|verify to continue|select two objects|security verification|fit the puzzle|verify you are human|too many attempts)\b/i.test(
        body
      ) ||
      /\b(captcha|verify)\b/i.test(title)
    ) {
      return {
        classification: 'verification_challenge',
        reason: 'TikTok verification required. Please complete the slider or security check in the browser window.',
      };
    }
  } else {
    if (
      /\/challenge\/|\/checkpoint\/|\/auth_platform\/(codeentry|challenge)|two_factor|suspicious_login/i.test(url) ||
      /\b(confirm it's you|help us confirm you own this account|enter the security code|we detected unusual activity|verify your account|suspicious login attempt)\b/i.test(
        body
      )
    ) {
      return {
        classification: 'verification_challenge',
        reason: 'Instagram verification challenge detected. Please complete verification manually in the browser.',
      };
    }
  }

  // 2. Unavailable / deleted / renamed profile
  if (input.platform === 'instagram') {
    if (
      /sorry, this page isn['’]t available|the link you followed may be broken|page isn['’]t available|profile isn['’]t available/i.test(
        body
      ) ||
      /page not found/i.test(title)
    ) {
      return {
        classification: 'deleted_or_renamed',
        reason: 'Instagram displayed "Sorry, this page isn\'t available." The account may be deleted, renamed, or invalid.',
      };
    }
  } else {
    if (
      /couldn['’]t find this account|user not found|account doesn['’]t exist|this account cannot be found|page not available|couldn['’]t find this page/i.test(
        body
      )
    ) {
      return {
        classification: 'deleted_or_renamed',
        reason: 'TikTok displayed "Couldn\'t find this account." The profile may have been deleted, renamed, or mistyped.',
      };
    }
  }

  // 3. Private account
  if (/\b(this account is private|private account|follow to see their photos and videos|follow to see their videos)\b/i.test(body)) {
    return {
      classification: 'private_profile',
      reason: `This ${input.platform === 'instagram' ? 'Instagram' : 'TikTok'} account is private.`,
    };
  }

  // 4. Authentication required / login wall
  if (
    /\/accounts\/login|\/auth_platform\/|\/login\b|\/signup\b/i.test(url) ||
    (input.platform === 'instagram' &&
      /\blog in to instagram\b/i.test(body) &&
      !/\b(followers|following|posts)\b/i.test(body)) ||
    (input.platform === 'tiktok' &&
      /\blog in to tiktok\b/i.test(body) &&
      !/\b(followers|following|likes)\b/i.test(body))
  ) {
    return {
      classification: 'auth_required',
      reason: `Sign-in or security verification required in the ${input.platform === 'instagram' ? 'Instagram' : 'TikTok'} browser session.`,
    };
  }

  // 5. Temporary platform error
  if (
    /\b(something went wrong|please wait a few minutes before you try again|temporarily unavailable|try again later|couldn['’]t load)\b/i.test(
      body
    ) &&
    !/\b(followers|following|posts|videos)\b/i.test(body)
  ) {
    return {
      classification: 'temporary_error',
      reason: `${input.platform === 'instagram' ? 'Instagram' : 'TikTok'} returned a temporary loading or rate-limit page.`,
    };
  }

  return { classification: 'ok', reason: null };
}

interface ActiveContextEntry {
  context: BrowserContext;
  headed: boolean;
  channel: string;
  lastUsedAt: number;
}

/**
 * Manages dedicated, isolated persistent Playwright browser profiles for Instagram & TikTok.
 * - Preserves existing valid authentication sessions across app restarts without recreating profiles.
 * - Uses per-platform locking and context reuse to prevent duplicate browser instances & profile locks.
 * - Respects user Browser Preferences (Microsoft Edge, Google Chrome, Playwright Chromium, optional Brave)
 *   without ever accessing or modifying the user's personal browser profiles.
 * - Detects TikTok/Instagram verification challenges cleanly, pauses affected platform tasks without
 *   interfering with the other platform or Zernio inbox, and lets the user manually verify & resume.
 * - Never automates or bypasses CAPTCHAs, never uses stealth plugins, never exposes raw cookies/passwords.
 */
export class BrowserConnectionService {
  private readonly openContexts = new Map<BrowserPlatform, ActiveContextEntry>();
  private readonly launchPromises = new Map<BrowserPlatform, Promise<BrowserContext>>();
  private readonly platformLocks = new Map<BrowserPlatform, Promise<void>>();
  private readonly idleTimers = new Map<BrowserPlatform, ReturnType<typeof setTimeout>>();
  private readonly backgroundIdleMs = 5 * 60 * 1000;

  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly dataDir: string,
    private readonly logger: AppLogger,
    private readonly settings?: SettingsService
  ) {}

  private profileDirFor(platform: BrowserPlatform): string {
    const dir = path.join(resolveProfileRoot(this.dataDir), platform);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private hasExistingProfileData(profileDir: string): boolean {
    try {
      if (!fs.existsSync(profileDir)) return false;
      const entries = fs.readdirSync(profileDir);
      return entries.some((name) => name === 'Default' || name === 'Local State' || name === 'Network');
    } catch {
      return false;
    }
  }

  private async withPlatformLock<T>(platform: BrowserPlatform, fn: () => Promise<T>): Promise<T> {
    const prev = this.platformLocks.get(platform) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    this.platformLocks.set(platform, chained);
    await prev.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (this.platformLocks.get(platform) === chained) {
        this.platformLocks.delete(platform);
      }
    }
  }

  private async resolveBrowserTarget(): Promise<ResolvedBrowserBinary> {
    const appSettings = this.settings ? await this.settings.getAll().catch(() => null) : null;
    const pref = appSettings?.browserPreference ?? 'auto';
    const bravePath = appSettings?.braveExecutablePath ?? null;
    const resolved = resolveTrustedBrowserBinary(pref, bravePath);
    if (resolved.fallbackReason) {
      this.logger.warn('browser-connection', resolved.fallbackReason, {
        requestedPreference: pref,
        resolved: resolved.channel,
      });
    }
    return resolved;
  }

  private clearIdleTimer(platform: BrowserPlatform): void {
    const t = this.idleTimers.get(platform);
    if (t) {
      clearTimeout(t);
      this.idleTimers.delete(platform);
    }
  }

  private scheduleBackgroundIdleClose(platform: BrowserPlatform): void {
    this.clearIdleTimer(platform);
    const entry = this.openContexts.get(platform);
    // Never auto-close a headed window the user is interacting with!
    if (!entry || entry.headed) return;
    const timer = setTimeout(() => {
      this.idleTimers.delete(platform);
      const current = this.openContexts.get(platform);
      if (current && !current.headed && Date.now() - current.lastUsedAt >= this.backgroundIdleMs - 5000) {
        this.logger.info('browser-connection', `Closing idle ${platform} background browser context to conserve RAM.`);
        this.openContexts.delete(platform);
        void current.context.close().catch(() => undefined);
      }
    }, this.backgroundIdleMs);
    timer.unref?.();
    this.idleTimers.set(platform, timer);
  }

  async initialize(): Promise<void> {
    const now = new Date().toISOString();
    for (const platform of ['instagram', 'tiktok'] as const) {
      const profileDir = this.profileDirFor(platform);
      await this.dbCtx.pool.query(
        `INSERT INTO browser_connections (platform, status, profile_dir, verification_state, updated_at)
         VALUES ($1, 'not_connected', $2, 'ok', $3)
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
    return res.rows.map((r) => {
      const profileDir = String(r.profile_dir);
      return {
        platform: (r.platform === 'tiktok' ? 'tiktok' : 'instagram') as BrowserPlatform,
        status: (r.status as BrowserConnectionStatus) || 'not_connected',
        accountUsername: (r.account_username as string) ?? null,
        accountDisplayName: (r.account_display_name as string) ?? null,
        profileDir,
        browserChannel: (r.browser_channel as string) ?? null,
        verificationState: ((r.verification_state as BrowserVerificationState) || 'ok') as BrowserVerificationState,
        verificationReason: (r.verification_reason as string) ?? null,
        pausedAt: (r.paused_at as string) ?? null,
        lastUrl: (r.last_url as string) ?? null,
        profileExistsOnDisk: this.hasExistingProfileData(profileDir),
        connectedAt: (r.connected_at as string) ?? null,
        lastVerifiedAt: (r.last_verified_at as string) ?? null,
        lastError: (r.last_error as string) ?? null,
        updatedAt: String(r.updated_at),
      };
    });
  }

  async getConnection(platform: BrowserPlatform): Promise<BrowserConnectionDTO> {
    const list = await this.listConnections();
    return list.find((c) => c.platform === platform)!;
  }

  async isVerificationRequired(platform: BrowserPlatform): Promise<boolean> {
    const conn = await this.getConnection(platform);
    return conn.verificationState === 'verification_required';
  }

  /**
   * Launches or reuses the isolated persistent browser context for Instagram or TikTok.
   * - Never deletes or recreates an existing authenticated profile directory.
   * - Reuses an already-open context whenever compatible (if a headed context is open,
   *   reuses it for background checks too instead of closing/relaunching headless!).
   * - If caller explicitly needs headed mode and only a headless context is running,
   *   cleanly closes the headless context first so Chromium never hits profile-lock errors.
   */
  private async launchPersistent(platform: BrowserPlatform, headed: boolean): Promise<BrowserContext> {
    this.clearIdleTimer(platform);
    const existing = this.openContexts.get(platform);
    if (existing) {
      try {
        existing.context.pages();
        // Reuse open context if headed matches OR if a headed window is already open
        if (existing.headed === headed || existing.headed) {
          existing.lastUsedAt = Date.now();
          return existing.context;
        }
        // Caller needs headed window, currently running headless -> close headless cleanly first
        this.openContexts.delete(platform);
        await existing.context.close().catch(() => undefined);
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
      const target = await this.resolveBrowserTarget();
      const profileDir = this.profileDirFor(platform);

      const launchArgs = [
        ...SAFE_QUIET_BROWSER_ARGS,
        '--window-size=1280,840',
      ];

      const launchOptions: Parameters<typeof chromium.launchPersistentContext>[1] = {
        headless: !headed,
        ...(target.playwrightChannel
          ? { channel: target.playwrightChannel }
          : target.channel === 'brave' && target.executablePath
            ? { executablePath: target.executablePath }
            : {}),
        viewport: headed ? null : { width: 1280, height: 840 },
        args: launchArgs,
      };

      const context = await chromium.launchPersistentContext(profileDir, launchOptions);
      const entry: ActiveContextEntry = {
        context,
        headed,
        channel: target.channel,
        lastUsedAt: Date.now(),
      };
      context.on('close', () => {
        if (this.openContexts.get(platform)?.context === context) {
          this.openContexts.delete(platform);
          this.clearIdleTimer(platform);
        }
      });
      this.openContexts.set(platform, entry);

      await this.dbCtx.pool
        .query(`UPDATE browser_connections SET browser_channel = $2, updated_at = $3 WHERE platform = $1`, [
          platform,
          target.channel,
          new Date().toISOString(),
        ])
        .catch(() => undefined);

      this.logger.info(
        'browser-connection',
        `Opened persistent ${platform} ${headed ? 'headed' : 'background'} browser context (${target.displayName}) using isolated profile.`,
        { platform, channel: target.channel, headed }
      );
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
    return cookies.some(
      (c) => (c.name === 'sessionid' || c.name === 'sid_tt' || c.name === 'sessionid_ss') && Boolean(c.value)
    );
  }

  /**
   * Inspects a loaded Playwright page for challenge/CAPTCHA modals, login walls, or unavailable profiles.
   * Strictly read-only — never clicks or automates verification elements.
   */
  async inspectPageState(page: Page, platform: BrowserPlatform): Promise<SocialPageStateResult> {
    const url = page.url();
    const title = await page.title().catch(() => '');
    const inspection = await page
      .evaluate((plat) => {
        const bodyText = (document.body?.innerText || '').slice(0, 6000);
        let hasChallengeDom = false;
        if (plat === 'tiktok') {
          hasChallengeDom = Boolean(
            document.querySelector(
              '#captcha_container, .captcha_verify_container, [id*="captcha"], [class*="captcha-verify"], [class*="secsdk-captcha"], iframe[src*="captcha"], iframe[src*="verify"]'
            )
          );
        } else {
          hasChallengeDom = Boolean(
            document.querySelector('form[action*="/challenge/"], iframe[src*="recaptcha"], iframe[src*="captcha"]')
          );
        }
        return { bodyText, hasChallengeDom };
      }, platform)
      .catch(() => ({ bodyText: '', hasChallengeDom: false }));

    return classifySocialPageState({
      platform,
      url,
      title,
      bodyText: inspection.bodyText,
      hasChallengeDom: inspection.hasChallengeDom,
    });
  }

  /**
   * Records that a platform (e.g. TikTok) requires manual verification, saves pending task state,
   * and pauses ONLY that platform's queued engagement items (never affecting Instagram or inbox monitoring).
   */
  async markVerificationRequired(
    platform: BrowserPlatform,
    reason: string,
    lastUrl?: string | null
  ): Promise<BrowserConnectionDTO> {
    await this.initialize();
    const now = new Date().toISOString();
    await this.dbCtx.pool.query(
      `UPDATE browser_connections
       SET verification_state = 'verification_required',
           verification_reason = $2,
           paused_at = COALESCE(paused_at, $3),
           last_url = COALESCE($4, last_url),
           last_error = $2,
           updated_at = $3
       WHERE platform = $1`,
      [platform, reason, now, lastUrl ?? HOME_URLS[platform]]
    );

    // Pause pending engagement queue items for this platform only, preserving completed work
    const pausedRes = await this.dbCtx.pool.query(
      `UPDATE engagement_queue_items
       SET workflow_state = 'awaiting_verification',
           error_message = $2,
           updated_at = $3
       WHERE platform = $1
         AND status = 'prepared'
         AND workflow_state <> 'awaiting_verification'`,
      [platform, reason, now]
    );

    this.logger.warn(
      'browser-connection',
      `${platform === 'tiktok' ? 'TikTok' : 'Instagram'} verification required: paused ${pausedRes.rowCount ?? 0} pending task(s). Other platforms remain unaffected.`,
      { platform, lastUrl: lastUrl ?? null, pausedTasks: pausedRes.rowCount ?? 0 }
    );

    return this.getConnection(platform);
  }

  /**
   * Opens the authenticated headed browser directly to the verification page (or last URL)
   * so the user can manually complete the platform verification challenge.
   */
  async openBrowserForVerification(platform: BrowserPlatform): Promise<{ opened: boolean; url: string }> {
    const conn = await this.getConnection(platform);
    const targetUrl = conn.lastUrl && validateOutboundUrl(conn.lastUrl).valid ? conn.lastUrl : HOME_URLS[platform];
    const context = await this.launchPersistent(platform, true);
    const existingPages = context.pages();
    const page = existingPages[0] ?? (await context.newPage());
    await page.bringToFront().catch(() => undefined);
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => undefined);
    this.logger.info('browser-connection', `Opened ${platform} browser window for manual user verification.`, {
      platform,
      targetUrl,
    });
    return { opened: true, url: targetUrl };
  }

  /**
   * Verifies that normal access has been restored after manual verification and resumes
   * ONLY permitted pending tasks for this platform.
   */
  async verifyAndResumePlatform(platform: BrowserPlatform): Promise<VerifyAndResumeResult> {
    return this.withPlatformLock(platform, async () => {
      await this.initialize();
      const conn = await this.getConnection(platform);
      const now = new Date().toISOString();

      try {
        // Reuse open headed context if available so we verify the exact session the user just completed
        const hasOpenHeaded = Boolean(this.openContexts.get(platform)?.headed);
        const context = await this.launchPersistent(platform, hasOpenHeaded);
        const authOk = await this.hasAuthCookies(context, platform);
        if (!authOk) {
          await this.dbCtx.pool.query(
            `UPDATE browser_connections
             SET status = 'expired',
                 verification_state = 'login_required',
                 verification_reason = 'Sign-in is required before resuming tasks.',
                 last_verified_at = $2,
                 updated_at = $2
             WHERE platform = $1`,
            [platform, now]
          );
          const updated = await this.getConnection(platform);
          return {
            resumed: false,
            restoredTasks: 0,
            message: `${platform === 'tiktok' ? 'TikTok' : 'Instagram'} session is not signed in. Click Connect to sign in first.`,
            connection: updated,
          };
        }

        const checkUrl = conn.lastUrl && validateOutboundUrl(conn.lastUrl).valid ? conn.lastUrl : HOME_URLS[platform];
        const pages = context.pages();
        const reusePage = hasOpenHeaded && pages.length > 0 ? pages[0] : null;
        const page = reusePage ?? (await context.newPage());
        let state: SocialPageStateResult;
        try {
          // If the user already has the page open, inspect it directly first without forcing a reload
          if (reusePage && page.url() && page.url() !== 'about:blank') {
            state = await this.inspectPageState(page, platform);
            if (state.classification === 'verification_challenge') {
              // Give it one clean navigation check only if it looks stale on an old challenge URL
              if (/captcha|verify|challenge/i.test(page.url())) {
                await page.goto(HOME_URLS[platform], { waitUntil: 'domcontentloaded', timeout: 25_000 });
                await page.waitForTimeout(1200);
                state = await this.inspectPageState(page, platform);
              }
            }
          } else {
            await page.goto(checkUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
            await page.waitForTimeout(1200);
            state = await this.inspectPageState(page, platform);
          }
        } finally {
          if (!reusePage) {
            await page.close().catch(() => undefined);
          }
        }

        if (state.classification === 'verification_challenge') {
          const msg =
            platform === 'tiktok'
              ? 'TikTok verification challenge is still active. Complete the check in the browser window, or if challenges continue repeatedly, contact official TikTok account support.'
              : 'Instagram verification challenge is still active. Complete the check in the browser window before resuming.';
          await this.markVerificationRequired(platform, msg, checkUrl);
          return {
            resumed: false,
            restoredTasks: 0,
            message: msg,
            connection: await this.getConnection(platform),
          };
        }

        if (state.classification === 'auth_required') {
          const msg = `${platform === 'tiktok' ? 'TikTok' : 'Instagram'} requested sign-in. Please complete login in the browser window.`;
          await this.dbCtx.pool.query(
            `UPDATE browser_connections
             SET verification_state = 'login_required',
                 verification_reason = $2,
                 last_verified_at = $3,
                 updated_at = $3
             WHERE platform = $1`,
            [platform, msg, now]
          );
          return {
            resumed: false,
            restoredTasks: 0,
            message: msg,
            connection: await this.getConnection(platform),
          };
        }

        // Normal access restored! Clear verification pause and restore awaiting_verification queue items
        await this.dbCtx.pool.query(
          `UPDATE browser_connections
           SET status = 'connected',
               verification_state = 'ok',
               verification_reason = NULL,
               paused_at = NULL,
               last_verified_at = $2,
               last_error = NULL,
               updated_at = $2
           WHERE platform = $1`,
          [platform, now]
        );

        const restored = await this.dbCtx.pool.query(
          `UPDATE engagement_queue_items
           SET workflow_state = CASE
                 WHEN action_type = 'profile_review' THEN 'profile_review_required'
                 WHEN action_type = 'comment' AND suggested_text IS NOT NULL AND trim(suggested_text) <> '' THEN 'comment_prepared'
                 WHEN action_type = 'like' THEN 'like_opportunity'
                 ELSE 'ready_for_assisted'
               END,
               error_message = NULL,
               updated_at = $2
           WHERE platform = $1
             AND status = 'prepared'
             AND workflow_state = 'awaiting_verification'`,
          [platform, now]
        );

        this.scheduleBackgroundIdleClose(platform);
        const restoredCount = restored.rowCount ?? 0;
        const updated = await this.getConnection(platform);
        this.logger.info(
          'browser-connection',
          `${platform === 'tiktok' ? 'TikTok' : 'Instagram'} access verified and restored. Resumed ${restoredCount} pending task(s).`
        );
        return {
          resumed: true,
          restoredTasks: restoredCount,
          message: `Normal ${platform === 'tiktok' ? 'TikTok' : 'Instagram'} access confirmed. ${restoredCount > 0 ? `Resumed ${restoredCount} pending task(s).` : 'Ready for tasks.'}`,
          connection: updated,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn('browser-connection', `Verification check failed for ${platform}: ${msg}`);
        return {
          resumed: false,
          restoredTasks: 0,
          message: `Could not verify ${platform} access: ${msg}`,
          connection: await this.getConnection(platform),
        };
      }
    });
  }

  /**
   * Runs a serialized read-only page task inside the platform's persistent authenticated browser.
   * - Never retries when verification is required.
   * - Reuses the persistent context so Chromium isn't repeatedly restarted.
   * - Closes only its temporary tab afterward.
   */
  async withAuthenticatedPage<T>(
    platform: BrowserPlatform,
    fn: (ctx: { page: Page; context: BrowserContext; inspectState: () => Promise<SocialPageStateResult> }) => Promise<T>
  ): Promise<
    | { ok: true; value: T }
    | { ok: false; reason: 'not_connected' | 'verification_required' | 'error'; error: string }
  > {
    if (platform === 'instagram') {
      return {
        ok: false,
        reason: 'not_connected',
        error:
          'Instagram Playwright automation has been removed. Use Meta’s official Instagram API with Unified Login for connected account actions, or open Instagram manually in your browser to review drafts.',
      };
    }
    const conn = await this.getConnection(platform);
    if (conn.verificationState === 'verification_required') {
      return {
        ok: false,
        reason: 'verification_required',
        error: conn.verificationReason || `${platform} verification required before continuing.`,
      };
    }
    if (conn.status !== 'connected') {
      return {
        ok: false,
        reason: 'not_connected',
        error: `${platform} browser session is not connected.`,
      };
    }

    return this.withPlatformLock(platform, async () => {
      // Re-check verification state inside lock in case an earlier task triggered a pause
      const latest = await this.getConnection(platform);
      if (latest.verificationState === 'verification_required') {
        return {
          ok: false as const,
          reason: 'verification_required' as const,
          error: latest.verificationReason || `${platform} verification required.`,
        };
      }

      let page: Page | null = null;
      try {
        const existingHeaded = Boolean(this.openContexts.get(platform)?.headed);
        const context = await this.launchPersistent(platform, existingHeaded);
        const authOk = await this.hasAuthCookies(context, platform);
        if (!authOk) {
          const now = new Date().toISOString();
          await this.dbCtx.pool.query(
            `UPDATE browser_connections
             SET status = 'expired',
                 verification_state = 'login_required',
                 verification_reason = 'Authenticated session expired. Please sign in again.',
                 last_verified_at = $2,
                 updated_at = $2
             WHERE platform = $1`,
            [platform, now]
          );
          return {
            ok: false as const,
            reason: 'not_connected' as const,
            error: `${platform} session is not signed in.`,
          };
        }

        page = await context.newPage();
        const value = await fn({
          page,
          context,
          inspectState: () => this.inspectPageState(page!, platform),
        });
        const entry = this.openContexts.get(platform);
        if (entry) entry.lastUsedAt = Date.now();
        this.scheduleBackgroundIdleClose(platform);
        return { ok: true as const, value };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false as const, reason: 'error' as const, error: msg };
      } finally {
        if (page && !page.isClosed()) {
          await page.close().catch(() => undefined);
        }
      }
    });
  }

  /**
   * Opens a headed browser window to the official Instagram or TikTok login page so the user
   * can authenticate directly (including 2FA). Polls safely for session cookies up to 3 minutes.
   * Preserves the existing persistent profile directory without recreating it.
   */
  async connectPlatform(platform: BrowserPlatform): Promise<BrowserConnectionDTO> {
    if (platform === 'instagram') {
      throw new Error(
        'Instagram Playwright login has been removed. Connect Instagram via Meta’s official Instagram API with Unified Login in Social Accounts settings.'
      );
    }
    return this.withPlatformLock(platform, async () => {
      await this.initialize();
      const now = new Date().toISOString();
      await this.dbCtx.pool.query(
        `UPDATE browser_connections SET status='connecting', last_error=NULL, updated_at=$2 WHERE platform=$1`,
        [platform, now]
      );

      try {
        const context = await this.launchPersistent(platform, true);
        const page = context.pages()[0] ?? (await context.newPage());
        // If already authenticated in persistent profile, do not force login page reload
        let authenticated = await this.hasAuthCookies(context, platform);
        if (!authenticated) {
          await page.goto(LOGIN_URLS[platform], { waitUntil: 'domcontentloaded', timeout: 25_000 });
          const deadline = Date.now() + 180_000;
          while (Date.now() < deadline) {
            if (page.isClosed()) break;
            if (await this.hasAuthCookies(context, platform)) {
              authenticated = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 2000));
          }
        } else {
          await page.goto(HOME_URLS[platform], { waitUntil: 'domcontentloaded', timeout: 25_000 }).catch(() => undefined);
        }

        const checkedAt = new Date().toISOString();
        if (authenticated) {
          const expectedHandle = 'janidu_dev';
          await this.dbCtx.pool.query(
            `UPDATE browser_connections
             SET status='connected',
                 verification_state='ok',
                 verification_reason=NULL,
                 paused_at=NULL,
                 account_username=COALESCE(account_username,$2),
                 connected_at=COALESCE(connected_at,$3),
                 last_verified_at=$3,
                 last_error=NULL,
                 updated_at=$3
             WHERE platform=$1`,
            [platform, expectedHandle, checkedAt]
          );
          this.logger.info('browser-connection', `Authorized ${platform} browser session retained in persistent profile.`);
        } else {
          await this.dbCtx.pool.query(
            `UPDATE browser_connections SET status='not_connected', last_error='Login window closed or timed out before authentication completed.', updated_at=$2 WHERE platform=$1`,
            [platform, checkedAt]
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.dbCtx.pool.query(
          `UPDATE browser_connections SET status='error', last_error=$2, updated_at=$3 WHERE platform=$1`,
          [platform, msg, new Date().toISOString()]
        );
      }

      return this.getConnection(platform);
    });
  }

  /**
   * Verifies session persistence without destroying an open headed window or invalidating
   * an authenticated profile on transient lock/network errors.
   */
  async verifyConnection(platform: BrowserPlatform): Promise<BrowserConnectionDTO> {
    return this.withPlatformLock(platform, async () => {
      await this.initialize();
      const existing = await this.getConnection(platform);
      const now = new Date().toISOString();
      try {
        const open = this.openContexts.get(platform);
        const context = open ? open.context : await this.launchPersistent(platform, false);
        const ok = await this.hasAuthCookies(context, platform);
        if (!open) {
          this.scheduleBackgroundIdleClose(platform);
        }

        await this.dbCtx.pool.query(
          `UPDATE browser_connections
           SET status = $2,
               verification_state = CASE WHEN $2 = 'connected' AND verification_state = 'login_required' THEN 'ok' ELSE verification_state END,
               last_verified_at = $3,
               last_error = $4,
               updated_at = $3
           WHERE platform = $1`,
          [
            platform,
            ok ? 'connected' : 'expired',
            now,
            ok ? null : 'Browser session expired or not signed in. Click Connect to sign in again.',
          ]
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // If Chromium profile is locked by an already-running browser window, preserve existing 'connected' state instead of falsely invalidating it
        if (/SingletonLock|Target page, context or browser has been closed|user data directory is already in use/i.test(msg) && existing.status === 'connected') {
          this.logger.warn(
            'browser-connection',
            `Preserved existing connected state for ${platform} because persistent profile is currently in use.`
          );
        } else {
          await this.dbCtx.pool.query(
            `UPDATE browser_connections SET status='error', last_error=$2, updated_at=$3 WHERE platform=$1`,
            [platform, msg, now]
          );
        }
      }
      return this.getConnection(platform);
    });
  }

  /**
   * Opens a selected Instagram or TikTok post/profile in the user's authorized headed browser
   * for streamlined user-assisted liking, commenting, or viewing.
   * Detects verification challenges cleanly without automating or bypassing them.
   */
  async openAssistedUrl(
    platform: BrowserPlatform,
    targetUrl: string
  ): Promise<{ opened: boolean; verificationRequired?: boolean; message?: string }> {
    const guard = validateOutboundUrl(targetUrl, { allowLocalhost: false });
    if (!guard.valid || !guard.normalizedUrl) {
      throw new Error(`Blocked unsafe URL: ${guard.reason}`);
    }
    if (platform === 'instagram') {
      throw new Error(
        'Instagram Playwright browser execution is disabled. Open Instagram URLs directly in your regular browser.'
      );
    }
    return this.withPlatformLock(platform, async () => {
      const context = await this.launchPersistent(platform, true);
      const page = await context.newPage();
      await page.bringToFront().catch(() => undefined);
      await page.goto(guard.normalizedUrl!, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      await page.waitForTimeout(800);
      const state = await this.inspectPageState(page, platform);
      if (state.classification === 'verification_challenge') {
        await this.markVerificationRequired(
          platform,
          state.reason || `${platform === 'tiktok' ? 'TikTok' : 'Instagram'} verification required.`,
          guard.normalizedUrl
        );
        return {
          opened: true,
          verificationRequired: true,
          message: state.reason || 'Verification required. Please complete verification in the browser window.',
        };
      }
      return { opened: true };
    });
  }

  async disconnectPlatform(platform: BrowserPlatform): Promise<BrowserConnectionDTO> {
    return this.withPlatformLock(platform, async () => {
      this.clearIdleTimer(platform);
      const open = this.openContexts.get(platform);
      if (open) {
        await open.context.close().catch(() => undefined);
        this.openContexts.delete(platform);
      }
      const profileDir = this.profileDirFor(platform);
      fs.rmSync(profileDir, { recursive: true, force: true });
      fs.mkdirSync(profileDir, { recursive: true });

      const now = new Date().toISOString();
      await this.dbCtx.pool.query(
        `UPDATE browser_connections
         SET status='not_connected',
             verification_state='ok',
             verification_reason=NULL,
             paused_at=NULL,
             last_url=NULL,
             account_username=NULL,
             account_display_name=NULL,
             connected_at=NULL,
             last_verified_at=NULL,
             last_error=NULL,
             updated_at=$2
         WHERE platform=$1`,
        [platform, now]
      );
      this.logger.info('browser-connection', `Disconnected ${platform} browser session and cleared local profile.`);
      return this.getConnection(platform);
    });
  }

  async shutdown(): Promise<void> {
    for (const platform of ['instagram', 'tiktok'] as const) {
      this.clearIdleTimer(platform);
      const entry = this.openContexts.get(platform);
      if (entry) {
        await entry.context.close().catch(() => undefined);
        this.openContexts.delete(platform);
      }
    }
  }
}
