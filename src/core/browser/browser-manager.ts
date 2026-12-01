import fs from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import type { AppLogger } from '../logging/logger';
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
  channel: 'msedge' | 'chrome' | 'chromium';
  executablePath: string | null;
  signedSystemBrowser: boolean;
}

/**
 * Resolves a stable, digitally signed system browser on Windows (Microsoft Edge -> Google Chrome)
 * so headless investigations never repeatedly launch unsigned Playwright `chrome-headless-shell.exe`
 * binaries from versioned temp/AppData paths that trigger Windows Firewall / Defender prompts.
 */
export function resolveTrustedBrowserBinary(): ResolvedBrowserBinary {
  if (process.platform === 'win32') {
    const edgeCandidates = [
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
    for (const exe of edgeCandidates) {
      if (fs.existsSync(exe)) {
        return { channel: 'msedge', executablePath: exe, signedSystemBrowser: true };
      }
    }
    const chromeCandidates = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ];
    for (const exe of chromeCandidates) {
      if (fs.existsSync(exe)) {
        return { channel: 'chrome', executablePath: exe, signedSystemBrowser: true };
      }
    }
  }
  return { channel: 'chromium', executablePath: null, signedSystemBrowser: false };
}

/**
 * Safe, sandbox-preserving Chromium launch arguments that prevent mDNS/Cast/SSDP local network
 * listening sockets (which trigger Windows Firewall alerts) while keeping full Chromium sandboxing
 * and Windows security protections intact.
 */
const SAFE_QUIET_BROWSER_ARGS: string[] = [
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
    private readonly idleReapMs = 600_000
  ) {}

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
      const trusted = resolveTrustedBrowserBinary();
      if (trusted.signedSystemBrowser && trusted.executablePath) {
        this.resolvedBinary = trusted;
        this.chromiumAvailableCache = true;
        return true;
      }
      const { chromium } = await import('playwright');
      const exePath = chromium.executablePath();
      this.resolvedBinary = { channel: 'chromium', executablePath: exePath || null, signedSystemBrowser: false };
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
      const trusted = this.resolvedBinary ?? resolveTrustedBrowserBinary();
      this.resolvedBinary = trusted;
      try {
        const launchOptions: Parameters<typeof chromium.launch>[0] = {
          headless: !headed,
          args: SAFE_QUIET_BROWSER_ARGS,
          ...(trusted.channel === 'msedge' || trusted.channel === 'chrome'
            ? { channel: trusted.channel }
            : {}),
        };
        const browser = await chromium.launch(launchOptions);
        this.logger.info(
          'browser',
          `Launched reusable ${headed ? 'headed' : 'headless'} browser (${trusted.channel}${trusted.signedSystemBrowser ? ', signed system binary' : ''}) under normal user privileges`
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
