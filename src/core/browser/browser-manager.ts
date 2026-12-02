import fs from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import type { AppLogger } from '../logging/logger';
import type { SettingsService } from '../settings/settings-service';
import type { BrowserPreferenceChannel, DetectedBrowserOptionDTO } from '../../shared/types';
import { validateOutboundUrl } from '../security/url-guard';

export interface BrowserSessionOptions {
  headed?: boolean;
  sessionKey?: string;
  timeoutMs?: number;
  allowLocalhost?: boolean;
}

export interface BrowserHealthStatus {
  available: boolean;
  headlessRunning: boolean;
  headedRunning: boolean;
  activeContexts: number;
  crashRecoveryCount: number;
  browserChannel: string | null;
  executablePath: string | null;
  lastError: string | null;
}

export interface ResolvedBrowserBinary {
  channel: 'msedge' | 'chrome' | 'chromium' | 'brave';
  playwrightChannel?: 'msedge' | 'chrome';
  executablePath: string | null;
  signedSystemBrowser: boolean;
  displayName: string;
  fallbackReason?: string;
}

function findFirstExisting(candidates: string[]): string | null {
  for (const exe of candidates) {
    if (exe && fs.existsSync(exe)) return exe;
  }
  return null;
}

function getWindowsBrowserCandidates(id: 'msedge' | 'chrome' | 'brave', customPath?: string | null): string[] {
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA || '';
  if (id === 'msedge') {
    return [
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
  }
  if (id === 'chrome') {
    return [
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ...(localAppData ? [path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
    ];
  }
  return [
    ...(customPath?.trim() ? [customPath.trim()] : []),
    path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    path.join(pf86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    ...(localAppData ? [path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')] : []),
  ];
}

/**
 * Inspects locally installed browsers supported by SocialScout without ever reading or
 * modifying the user's personal browser profiles.
 */
export async function detectAvailableBrowsers(customBravePath?: string | null): Promise<DetectedBrowserOptionDTO[]> {
  const isWin = process.platform === 'win32';
  const edgePath = isWin ? findFirstExisting(getWindowsBrowserCandidates('msedge')) : null;
  const chromePath = isWin ? findFirstExisting(getWindowsBrowserCandidates('chrome')) : null;
  const bravePath = isWin
    ? findFirstExisting(getWindowsBrowserCandidates('brave', customBravePath))
    : customBravePath && fs.existsSync(customBravePath)
      ? customBravePath
      : null;

  let chromiumPath: string | null = null;
  try {
    const { chromium } = await import('playwright');
    const exe = chromium.executablePath();
    if (exe && fs.existsSync(exe)) chromiumPath = exe;
  } catch {
    chromiumPath = null;
  }

  return [
    {
      id: 'msedge',
      name: 'Microsoft Edge',
      available: Boolean(edgePath),
      executablePath: edgePath,
      playwrightChannel: 'msedge',
      officialSupport: true,
      note: 'Officially supported Playwright channel on Windows. Recommended default using SocialScout isolated profiles.',
    },
    {
      id: 'chrome',
      name: 'Google Chrome',
      available: Boolean(chromePath),
      executablePath: chromePath,
      playwrightChannel: 'chrome',
      officialSupport: true,
      note: 'Officially supported Playwright channel using SocialScout isolated profiles (never accesses your personal Chrome profile).',
    },
    {
      id: 'chromium',
      name: 'Playwright Chromium',
      available: Boolean(chromiumPath),
      executablePath: chromiumPath,
      playwrightChannel: 'chromium',
      officialSupport: true,
      note: 'Bundled Playwright Chromium runtime with isolated SocialScout profiles.',
    },
    {
      id: 'brave',
      name: 'Brave Browser',
      available: Boolean(bravePath),
      executablePath: bravePath,
      playwrightChannel: null,
      officialSupport: false,
      note: 'Optional Chromium-compatible browser for supported workflows. Uses isolated SocialScout profiles and does not prevent platform verification challenges.',
    },
  ];
}

/**
 * Resolves a stable, digitally signed system browser on Windows (Microsoft Edge -> Google Chrome -> Playwright Chromium).
 * Respects explicit user preference (Edge, Chrome, Playwright Chromium, or optional Brave) while
 * falling back cleanly to officially supported Playwright channels if a requested binary is unavailable.
 */
export function resolveTrustedBrowserBinary(
  preference: BrowserPreferenceChannel = 'auto',
  customBravePath?: string | null
): ResolvedBrowserBinary {
  const isWin = process.platform === 'win32';
  const edgePath = isWin ? findFirstExisting(getWindowsBrowserCandidates('msedge')) : null;
  const chromePath = isWin ? findFirstExisting(getWindowsBrowserCandidates('chrome')) : null;
  const bravePath = isWin
    ? findFirstExisting(getWindowsBrowserCandidates('brave', customBravePath))
    : customBravePath && fs.existsSync(customBravePath)
      ? customBravePath
      : null;

  if (preference === 'msedge') {
    if (edgePath) {
      return {
        channel: 'msedge',
        playwrightChannel: 'msedge',
        executablePath: edgePath,
        signedSystemBrowser: true,
        displayName: 'Microsoft Edge',
      };
    }
    return fallbackDefaultBinary('Microsoft Edge was not found; falling back to available Playwright browser.');
  }

  if (preference === 'chrome') {
    if (chromePath) {
      return {
        channel: 'chrome',
        playwrightChannel: 'chrome',
        executablePath: chromePath,
        signedSystemBrowser: true,
        displayName: 'Google Chrome',
      };
    }
    return fallbackDefaultBinary('Google Chrome was not found; falling back to available Playwright browser.');
  }

  if (preference === 'chromium') {
    return {
      channel: 'chromium',
      executablePath: null,
      signedSystemBrowser: false,
      displayName: 'Playwright Chromium',
    };
  }

  if (preference === 'brave') {
    if (bravePath) {
      return {
        channel: 'brave',
        executablePath: bravePath,
        signedSystemBrowser: true,
        displayName: 'Brave Browser',
      };
    }
    return fallbackDefaultBinary('Brave executable was not found; falling back to officially supported Playwright channel.');
  }

  return fallbackDefaultBinary();

  function fallbackDefaultBinary(fallbackReason?: string): ResolvedBrowserBinary {
    if (edgePath) {
      return {
        channel: 'msedge',
        playwrightChannel: 'msedge',
        executablePath: edgePath,
        signedSystemBrowser: true,
        displayName: 'Microsoft Edge',
        fallbackReason,
      };
    }
    if (chromePath) {
      return {
        channel: 'chrome',
        playwrightChannel: 'chrome',
        executablePath: chromePath,
        signedSystemBrowser: true,
        displayName: 'Google Chrome',
        fallbackReason,
      };
    }
    return {
      channel: 'chromium',
      executablePath: null,
      signedSystemBrowser: false,
      displayName: 'Playwright Chromium',
      fallbackReason,
    };
  }
}

/**
 * Safe, sandbox-preserving Chromium launch arguments that prevent mDNS/Cast/SSDP local network
 * listening sockets (which trigger Windows Firewall alerts) while keeping full Chromium sandboxing
 * and Windows security protections intact.
 */
export const SAFE_QUIET_BROWSER_ARGS: string[] = [
  '--disable-dev-shm-usage',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-default-apps',
  '--disable-extensions',
  '--disable-sync',
  '--mute-audio',
  '--disable-features=MediaRouter,DialMediaRouteProvider,OptimizationHints,Translate',
];

/**
 * Reusable Playwright Chromium runtime manager.
 * Enforces URL validation, isolated browser contexts, navigation timeouts,
 * crash recovery, memory shedding, and safe resource cleanup.
 * Never uses stealth plugins or anti-bot bypasses.
 */
export class BrowserRuntimeManager {
  private headlessBrowser: Browser | null = null;
  private headedBrowser: Browser | null = null;
  private headlessLaunchPromise: Promise<Browser> | null = null;
  private headedLaunchPromise: Promise<Browser> | null = null;
  private idleReapTimer: ReturnType<typeof setTimeout> | null = null;
  private activeContexts = 0;
  private crashRecoveryCount = 0;
  private readonly maxConcurrentContexts = 3;
  private lastError: string | null = null;
  private chromiumAvailableCache: boolean | null = null;
  private resolvedBinary: ResolvedBrowserBinary | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly logger: AppLogger,
    private readonly idleReapMs = 600_000,
    private readonly settings?: SettingsService
  ) {}

  async detectBrowsers(): Promise<DetectedBrowserOptionDTO[]> {
    const appSettings = this.settings ? await this.settings.getAll().catch(() => null) : null;
    return detectAvailableBrowsers(appSettings?.braveExecutablePath);
  }

  private async resolveCurrentBinary(): Promise<ResolvedBrowserBinary> {
    const appSettings = this.settings ? await this.settings.getAll().catch(() => null) : null;
    const pref = appSettings?.browserPreference ?? 'auto';
    const bravePath = appSettings?.braveExecutablePath ?? null;
    const resolved = resolveTrustedBrowserBinary(pref, bravePath);
    if (resolved.fallbackReason) {
      this.logger.warn('browser', resolved.fallbackReason, { requestedPreference: pref, resolved: resolved.channel });
    }
    this.resolvedBinary = resolved;
    return resolved;
  }

  private getSessionsDir(): string {
    const dir = path.join(this.dataDir, 'browser-sessions');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private getScreenshotsDir(): string {
    const dir = path.join(this.dataDir, 'screenshots');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  async isChromiumAvailable(): Promise<boolean> {
    if (this.chromiumAvailableCache !== null) return this.chromiumAvailableCache;
    try {
      const trusted = await this.resolveCurrentBinary();
      if (trusted.signedSystemBrowser && trusted.executablePath) {
        this.chromiumAvailableCache = true;
        return true;
      }
      const { chromium } = await import('playwright');
      const exePath = chromium.executablePath();
      this.resolvedBinary = {
        channel: 'chromium',
        executablePath: exePath || null,
        signedSystemBrowser: false,
        displayName: 'Playwright Chromium',
      };
      this.chromiumAvailableCache = Boolean(exePath && fs.existsSync(exePath));
      return this.chromiumAvailableCache;
    } catch {
      this.chromiumAvailableCache = false;
      return false;
    }
  }

  private scheduleIdleReap(): void {
    this.clearIdleReapTimer();
    if (this.activeContexts > 0 || !this.headlessBrowser) return;
    this.idleReapTimer = setTimeout(() => {
      this.idleReapTimer = null;
      if (this.activeContexts === 0 && this.headlessBrowser) {
        this.logger.info('browser', 'Closing idle headless browser to conserve RAM');
        void this.releaseIdleBrowsers(false);
      }
    }, this.idleReapMs);
    this.idleReapTimer.unref?.();
  }

  private clearIdleReapTimer(): void {
    if (this.idleReapTimer) {
      clearTimeout(this.idleReapTimer);
      this.idleReapTimer = null;
    }
  }

  private async getOrLaunchBrowser(headed: boolean): Promise<Browser> {
    this.clearIdleReapTimer();
    const existing = headed ? this.headedBrowser : this.headlessBrowser;
    if (existing && existing.isConnected()) {
      return existing;
    }

    // Deduplicate concurrent browser launches so two tasks never spawn & leak an orphaned Chromium process
    const inFlight = headed ? this.headedLaunchPromise : this.headlessLaunchPromise;
    if (inFlight) {
      return inFlight;
    }

    const launchPromise = (async () => {
      const { chromium } = await import('playwright');
      const trusted = await this.resolveCurrentBinary();
      try {
        const launchOptions: Parameters<typeof chromium.launch>[0] = {
          headless: !headed,
          args: SAFE_QUIET_BROWSER_ARGS,
          ...(trusted.playwrightChannel
            ? { channel: trusted.playwrightChannel }
            : trusted.channel === 'brave' && trusted.executablePath
              ? { executablePath: trusted.executablePath }
              : {}),
        };
        const browser = await chromium.launch(launchOptions);
        this.logger.info(
          'browser',
          `Launched reusable ${headed ? 'headed' : 'headless'} browser (${trusted.displayName}${trusted.signedSystemBrowser ? ', signed binary' : ''}) under normal user privileges`
        );
        browser.on('disconnected', () => {
          if (headed) {
            if (this.headedBrowser === browser) this.headedBrowser = null;
          } else {
            if (this.headlessBrowser === browser) this.headlessBrowser = null;
          }
          this.logger.warn('browser', `Playwright ${headed ? 'headed' : 'headless'} browser disconnected`);
        });

        if (headed) {
          this.headedBrowser = browser;
        } else {
          this.headlessBrowser = browser;
        }
        this.lastError = null;
        return browser;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.lastError = msg;
        this.chromiumAvailableCache = false;
        throw new Error(`Chromium launch unavailable: ${msg}`);
      } finally {
        if (headed) {
          this.headedLaunchPromise = null;
        } else {
          this.headlessLaunchPromise = null;
        }
      }
    })();

    if (headed) {
      this.headedLaunchPromise = launchPromise;
    } else {
      this.headlessLaunchPromise = launchPromise;
    }
    return launchPromise;
  }

  async withIsolatedPage<T>(
    targetUrl: string,
    options: BrowserSessionOptions,
    fn: (page: Page, context: BrowserContext) => Promise<T>
  ): Promise<T> {
    const check = validateOutboundUrl(targetUrl, {
      allowLocalhost: options.allowLocalhost ?? false,
    });
    if (!check.valid || !check.normalizedUrl) {
      throw new Error(`Blocked unsafe browser URL: ${check.reason}`);
    }

    if (this.activeContexts >= this.maxConcurrentContexts) {
      throw new Error('Browser concurrency limit reached; try again shortly');
    }

    const headed = options.headed ?? false;
    const storageStatePath = options.sessionKey
      ? path.join(this.getSessionsDir(), `${options.sessionKey.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`)
      : undefined;

    for (let attempt = 1; attempt <= 2; attempt++) {
      const browser = await this.getOrLaunchBrowser(headed);
      this.activeContexts += 1;
      let context: BrowserContext | null = null;

      try {
        context = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          storageState:
            storageStatePath && fs.existsSync(storageStatePath) ? storageStatePath : undefined,
          ignoreHTTPSErrors: false,
        });

        const page = await context.newPage();
        page.setDefaultNavigationTimeout(options.timeoutMs ?? 15_000);
        page.setDefaultTimeout(options.timeoutMs ?? 15_000);

        // Guard against unsafe redirects to file:// or private network ranges
        await page.route('**/*', async (route) => {
          const reqUrl = route.request().url();
          if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
            await route.continue();
            return;
          }
          const validation = validateOutboundUrl(reqUrl, {
            allowLocalhost: options.allowLocalhost ?? false,
          });
          if (!validation.valid) {
            await route.abort('blockedbyclient');
            return;
          }
          await route.continue();
        });

        const result = await fn(page, context);

        if (storageStatePath) {
          await context.storageState({ path: storageStatePath }).catch(() => {});
        }
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isCrash =
          /Target closed|Browser closed|Page crashed|BROWSER_CRASH|disconnected/i.test(msg);
        if (isCrash && attempt === 1) {
          this.crashRecoveryCount += 1;
          this.lastError = msg;
          this.logger.warn(
            'browser',
            `Detected browser crash ("${msg}"); resetting browser instance and recovering (attempt 2)`
          );
          if (headed) {
            await this.headedBrowser?.close().catch(() => {});
            this.headedBrowser = null;
          } else {
            await this.headlessBrowser?.close().catch(() => {});
            this.headlessBrowser = null;
          }
          continue;
        }
        throw err;
      } finally {
        await context?.close().catch(() => {});
        this.activeContexts = Math.max(0, this.activeContexts - 1);
        if (this.activeContexts === 0 && !headed) {
          this.scheduleIdleReap();
        }
      }
    }

    throw new Error('Browser session exhausted recovery attempts');
  }

  /**
   * Releases idle (or all, when force=true) browser instances during memory pressure or E-Stop.
   */
  async releaseIdleBrowsers(force = false): Promise<void> {
    if (!force && this.activeContexts > 0) return;
    if (this.headlessBrowser) {
      await this.headlessBrowser.close().catch(() => {});
      this.headlessBrowser = null;
    }
    if (force && this.headedBrowser) {
      await this.headedBrowser.close().catch(() => {});
      this.headedBrowser = null;
    }
  }

  recordRecoveredCrash(reason: string): void {
    this.crashRecoveryCount += 1;
    this.lastError = reason;
  }

  async captureDebugScreenshot(page: Page, prefix: string): Promise<string> {
    const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
    const filename = `${safePrefix}-${Date.now()}.png`;
    const filePath = path.join(this.getScreenshotsDir(), filename);
    await page.screenshot({ path: filePath, fullPage: false });
    return filePath;
  }

  async getHealth(): Promise<BrowserHealthStatus> {
    const available = await this.isChromiumAvailable();
    return {
      available,
      headlessRunning: Boolean(this.headlessBrowser?.isConnected()),
      headedRunning: Boolean(this.headedBrowser?.isConnected()),
      activeContexts: this.activeContexts,
      crashRecoveryCount: this.crashRecoveryCount,
      browserChannel: this.resolvedBinary?.channel ?? null,
      executablePath: this.resolvedBinary?.executablePath ?? null,
      lastError: this.lastError,
    };
  }

  async shutdown(): Promise<void> {
    this.clearIdleReapTimer();
    if (this.headlessBrowser) {
      await this.headlessBrowser.close().catch(() => {});
      this.headlessBrowser = null;
    }
    if (this.headedBrowser) {
      await this.headedBrowser.close().catch(() => {});
      this.headedBrowser = null;
    }
  }
}
