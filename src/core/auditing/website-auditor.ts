import crypto from 'node:crypto';
import { eq, desc } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import { businesses, websiteAudits } from '../database/schema';
import type { BrowserRuntimeManager } from '../browser/browser-manager';
import type { SettingsService } from '../settings/settings-service';
import type { AppLogger } from '../logging/logger';
import { validateOutboundUrl } from '../security/url-guard';
import type { WebsiteAuditDTO, WebsiteAuditFinding } from '../../shared/types';

const BOOKING_REGEX =
  /(calendly\.com|squareup\.com\/appointments|fresha\.com|vagaro\.com|mindbodyonline|booksy\.com|opentable\.com|resy\.com|acuityscheduling|setmore\.com|simplybook|book\s+now|book\s+online|book\s+an?\s+appointment|schedule\s+appointment|reserve\s+a\s+table)/i;

const EMAIL_REGEX = /\b[a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]{1,120}\.[a-zA-Z]{2,12}\b/;
const PHONE_REGEX = /(\+?\d[\d\s().-]{7,20}\d|tel:)/i;

function extractTagContent(html: string, regex: RegExp): string | null {
  const m = html.match(regex);
  if (!m?.[1]) return null;
  return m[1].replace(/\s+/g, ' ').trim().slice(0, 300) || null;
}

function analyzeHtmlDeterministically(rawHtml: string, baseUrl: string): {
  pageTitle: string | null;
  metaDescription: string | null;
  hasMobileViewport: boolean;
  responsiveIndicator: boolean;
  hasContactInfo: boolean;
  hasBookingIndicator: boolean;
  accessibilityScore: number;
  internalLinks: string[];
  findings: WebsiteAuditFinding[];
} {
  // Bound analyzed HTML & strip inline scripts/base64 payloads to guarantee linear-time parsing
  const html = rawHtml
    .slice(0, 512_000)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/data:[a-z0-9/+.-]+;base64,[a-zA-Z0-9+/=]{100,}/gi, 'data:stripped');
  const findings: WebsiteAuditFinding[] = [];
  const pageTitle = extractTagContent(html, /<title[^>]*>([\s\S]*?)<\/title>/i);
  const metaDescMatch =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) ??
    html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
  const metaDescription = metaDescMatch?.[1]?.trim().slice(0, 300) || null;

  const hasMobileViewport = /<meta[^>]+name=["']viewport["'][^>]*width=device-width/i.test(html);
  const responsiveIndicator =
    hasMobileViewport &&
    (/@media\s*\(/i.test(html) ||
      /\b(flex|grid|container|sm:|md:|lg:|col-md-|col-sm-)\b/i.test(html));

  const hasContactInfo =
    EMAIL_REGEX.test(html) ||
    PHONE_REGEX.test(html) ||
    /href=["']mailto:|href=["']tel:|contact\s*us/i.test(html);

  const hasBookingIndicator = BOOKING_REGEX.test(html);

  // Basic accessibility indicators
  let a11yPoints = 0;
  const hasHtmlLang = /<html[^>]+lang=["'][a-zA-Z-]+["']/i.test(html);
  const hasH1 = /<h1[\s>]/i.test(html);
  const imgTags = html.match(/<img\b[^>]*>/gi) ?? [];
  const imgsWithAlt = imgTags.filter((tag) => /\balt=["'][^"']*["']/i.test(tag)).length;
  const imgAltRatio = imgTags.length === 0 ? 1 : imgsWithAlt / imgTags.length;
  const hasMainOrNav = /<(main|nav|header|footer)\b/i.test(html);

  if (hasHtmlLang) a11yPoints += 25;
  if (hasH1) a11yPoints += 25;
  a11yPoints += Math.round(imgAltRatio * 30);
  if (hasMainOrNav) a11yPoints += 20;

  // Extract internal links
  const parsedBase = new URL(baseUrl);
  const hrefMatches = html.matchAll(/<a[^>]+href=["']([^"'#]+)["']/gi);
  const internalSet = new Set<string>();
  for (const match of hrefMatches) {
    const rawHref = match[1]?.trim();
    if (!rawHref || /^(mailto:|tel:|javascript:)/i.test(rawHref)) continue;
    try {
      const resolved = new URL(rawHref, parsedBase);
      if (resolved.origin === parsedBase.origin && resolved.pathname !== parsedBase.pathname) {
        internalSet.add(resolved.toString());
      }
    } catch {
      // ignore invalid href
    }
  }

  findings.push({
    check: 'page_title',
    status: pageTitle ? 'pass' : 'fail',
    certainty: 'confirmed',
    summary: pageTitle ? `Title found: "${pageTitle.slice(0, 80)}"` : 'Missing <title> tag',
  });
  findings.push({
    check: 'meta_description',
    status: metaDescription ? 'pass' : 'warn',
    certainty: 'confirmed',
    summary: metaDescription ? 'Meta description present' : 'Missing meta description tag',
  });
  findings.push({
    check: 'mobile_viewport',
    status: hasMobileViewport ? 'pass' : 'fail',
    certainty: 'confirmed',
    summary: hasMobileViewport
      ? 'Mobile viewport meta tag configured'
      : 'Missing mobile viewport meta tag (width=device-width)',
  });
  findings.push({
    check: 'responsive_layout',
    status: responsiveIndicator ? 'pass' : 'warn',
    certainty: 'heuristic',
    summary: responsiveIndicator
      ? 'Responsive CSS/layout signals detected'
      : 'No strong responsive layout signals detected in HTML/inline styles',
  });
  findings.push({
    check: 'contact_info',
    status: hasContactInfo ? 'pass' : 'warn',
    certainty: 'heuristic',
    summary: hasContactInfo
      ? 'Public contact cues (email, phone, or contact link) detected'
      : 'No obvious contact details detected on landing page',
  });
  findings.push({
    check: 'booking_functionality',
    status: hasBookingIndicator ? 'pass' : 'warn',
    certainty: 'heuristic',
    summary: hasBookingIndicator
      ? 'Booking/appointment functionality cue detected'
      : 'No online booking widget or appointment CTA detected',
  });
  findings.push({
    check: 'accessibility_basics',
    status: a11yPoints >= 75 ? 'pass' : a11yPoints >= 50 ? 'warn' : 'fail',
    certainty: 'heuristic',
    summary: `Basic accessibility heuristic score: ${a11yPoints}/100 (lang=${hasHtmlLang}, h1=${hasH1}, imgAlt=${imgsWithAlt}/${imgTags.length})`,
  });

  return {
    pageTitle,
    metaDescription,
    hasMobileViewport,
    responsiveIndicator,
    hasContactInfo,
    hasBookingIndicator,
    accessibilityScore: a11yPoints,
    internalLinks: Array.from(internalSet),
    findings,
  };
}

const MAX_HTML_BYTES = 1_500_000;
const MAX_REDIRECT_HOPS = 5;

async function readBoundedText(res: Response, maxBytes = MAX_HTML_BYTES): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    return text.slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let totalBytes = 0;
  let result = '';
  try {
    while (totalBytes < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      result += decoder.decode(value, { stream: true });
      if (totalBytes >= maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
    result += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  return result.slice(0, maxBytes);
}

async function fetchWithSafeRedirects(
  initialUrl: string,
  options: {
    method: 'GET' | 'HEAD';
    signal: AbortSignal;
    headers?: Record<string, string>;
    allowLocalhost: boolean;
  }
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const check = validateOutboundUrl(currentUrl, { allowLocalhost: options.allowLocalhost });
    if (!check.valid || !check.normalizedUrl) {
      throw new Error(`Blocked unsafe redirect URL: ${check.reason}`);
    }
    const res = await fetch(check.normalizedUrl, {
      method: options.method,
      redirect: 'manual',
      signal: options.signal,
      headers: options.headers,
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        return { response: res, finalUrl: check.normalizedUrl };
      }
      await res.body?.cancel().catch(() => {});
      currentUrl = new URL(location, check.normalizedUrl).toString();
      continue;
    }
    return { response: res, finalUrl: check.normalizedUrl };
  }
  throw new Error(`Exceeded maximum redirect hops (${MAX_REDIRECT_HOPS})`);
}

export class WebsiteAuditEngine {
  private onAuditSavedHook?: (businessId: string) => Promise<void>;

  constructor(
    private readonly db: AppDatabase,
    private readonly browserManager: BrowserRuntimeManager,
    private readonly settings: SettingsService,
    private readonly logger: AppLogger
  ) {}

  setOnAuditSaved(hook: (businessId: string) => Promise<void>): void {
    this.onAuditSavedHook = hook;
  }

  async listAudits(limit = 200): Promise<WebsiteAuditDTO[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 500);
    const rows = await this.db
      .select()
      .from(websiteAudits)
      .orderBy(desc(websiteAudits.auditedAt))
      .limit(safeLimit);
    return rows.map((a) => ({
      id: a.id,
      businessId: a.businessId,
      url: a.url,
      auditEngine: a.auditEngine as WebsiteAuditDTO['auditEngine'],
      status: a.status as WebsiteAuditDTO['status'],
      httpStatus: a.httpStatus,
      isReachable: a.isReachable,
      hasHttps: a.hasHttps,
      hasMobileViewport: a.hasMobileViewport,
      responsiveIndicator: a.responsiveIndicator,
      pageTitle: a.pageTitle,
      metaDescription: a.metaDescription,
      brokenInternalLinksCount: a.brokenInternalLinksCount,
      checkedInternalLinksCount: a.checkedInternalLinksCount,
      hasContactInfo: a.hasContactInfo,
      hasBookingIndicator: a.hasBookingIndicator,
      accessibilityScore: a.accessibilityScore,
      performanceLoadMs: a.performanceLoadMs,
      findings: JSON.parse(a.findingsJson) as WebsiteAuditFinding[],
      screenshotPath: a.screenshotPath,
      auditedAt: a.auditedAt,
    }));
  }

  async auditBusinessWebsite(
    businessId: string,
    options: { allowLocalhost?: boolean; preferPlaywright?: boolean } = {}
  ): Promise<WebsiteAuditDTO> {
    const bizRows = await this.db
      .select()
      .from(businesses)
      .where(eq(businesses.id, businessId))
      .limit(1);
    const biz = bizRows[0];
    if (!biz) throw new Error(`Business not found: ${businessId}`);
    if (!biz.websiteUrl) {
      throw new Error(`Business "${biz.name}" has no website URL configured to audit`);
    }

    const appSettings = await this.settings.getAll();
    const allowLocalhost = options.allowLocalhost ?? false;
    const urlCheck = validateOutboundUrl(biz.websiteUrl, { allowLocalhost });
    if (!urlCheck.valid || !urlCheck.normalizedUrl) {
      throw new Error(`Unsafe website URL blocked: ${urlCheck.reason}`);
    }

    const targetUrl = urlCheck.normalizedUrl;
    const timeoutMs = appSettings.websiteAuditTimeoutMs;
    const maxLinks = appSettings.websiteAuditMaxLinks;
    const startMs = Date.now();

    let auditEngine: WebsiteAuditDTO['auditEngine'] = 'http_deterministic';
    let finalUrl = targetUrl;
    let httpStatus: number | null = null;
    let html = '';
    let isReachable = false;
    let status: WebsiteAuditDTO['status'] = 'completed';
    let performanceLoadMs: number | null = null;
    let screenshotPath: string | null = null;
    let playwrightOverflowResponsive: boolean | null = null;
    const topFindings: WebsiteAuditFinding[] = [];

    const canUsePlaywright =
      (options.preferPlaywright ?? true) && (await this.browserManager.isChromiumAvailable());

    if (canUsePlaywright) {
      try {
        auditEngine = 'playwright';
        await this.browserManager.withIsolatedPage(
          targetUrl,
          { headed: false, timeoutMs, allowLocalhost },
          async (page) => {
            const response = await page.goto(targetUrl, {
              waitUntil: 'domcontentloaded',
              timeout: timeoutMs,
            });
            httpStatus = response?.status() ?? null;
            finalUrl = page.url();
            isReachable = httpStatus !== null && httpStatus < 500;
            performanceLoadMs = Date.now() - startMs;
            html = await page.content();

            // Check horizontal overflow at mobile width (390px)
            await page.setViewportSize({ width: 390, height: 844 });
            const hasHorizontalOverflow = await page.evaluate(() => {
              return document.documentElement.scrollWidth > window.innerWidth + 16;
            });
            playwrightOverflowResponsive = !hasHorizontalOverflow;

            screenshotPath = await this.browserManager
              .captureDebugScreenshot(page, `audit-${businessId.slice(0, 8)}`)
              .catch(() => null);
          }
        );
      } catch (err) {
        this.logger.warn(
          'website-audit',
          `Playwright audit failed for ${targetUrl}, falling back to deterministic HTTP audit: ${err instanceof Error ? err.message : String(err)}`
        );
        auditEngine = 'http_deterministic';
      }
    }

    if (!html) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const { response: res, finalUrl: resolvedFinalUrl } = await fetchWithSafeRedirects(
          targetUrl,
          {
            method: 'GET',
            signal: controller.signal,
            allowLocalhost,
            headers: {
              'User-Agent': 'SocialMediaAcquisitionAuditBot/1.0 (Authorized Public Audit)',
              Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
            },
          }
        );
        httpStatus = res.status;
        finalUrl = resolvedFinalUrl;
        performanceLoadMs = Date.now() - startMs;
        isReachable = res.status >= 200 && res.status < 500;
        if (res.status === 403 || res.status === 429) {
          status = 'blocked';
        }
        html = await readBoundedText(res);
      } catch (err) {
        status = 'unreachable';
        isReachable = false;
        performanceLoadMs = Date.now() - startMs;
        topFindings.push({
          check: 'availability',
          status: 'fail',
          certainty: 'confirmed',
          summary: `Website unreachable: ${err instanceof Error ? err.message : 'connection error'}`,
        });
      } finally {
        clearTimeout(timer);
      }
    }

    const hasHttps = finalUrl.toLowerCase().startsWith('https://');
    topFindings.push({
      check: 'availability',
      status: isReachable ? 'pass' : 'fail',
      certainty: 'confirmed',
      summary: isReachable
        ? `Website responded with HTTP ${httpStatus} in ${performanceLoadMs}ms`
        : `Website unreachable (HTTP ${httpStatus ?? 'none'})`,
    });
    topFindings.push({
      check: 'https',
      status: hasHttps ? 'pass' : 'fail',
      certainty: 'confirmed',
      summary: hasHttps ? 'Website served over HTTPS' : 'Website does not redirect to HTTPS',
    });

    let pageTitle: string | null = null;
    let metaDescription: string | null = null;
    let hasMobileViewport: boolean | null = null;
    let responsiveIndicator: boolean | null = null;
    let hasContactInfo = false;
    let hasBookingIndicator = false;
    let accessibilityScore: number | null = null;
    let brokenInternalLinksCount = 0;
    let checkedInternalLinksCount = 0;

    if (html && isReachable) {
      const parsed = analyzeHtmlDeterministically(html, finalUrl);
      pageTitle = parsed.pageTitle;
      metaDescription = parsed.metaDescription;
      hasMobileViewport = parsed.hasMobileViewport;
      responsiveIndicator =
        playwrightOverflowResponsive !== null
          ? playwrightOverflowResponsive && parsed.hasMobileViewport
          : parsed.responsiveIndicator;
      hasContactInfo = parsed.hasContactInfo;
      hasBookingIndicator = parsed.hasBookingIndicator;
      accessibilityScore = parsed.accessibilityScore;
      topFindings.push(...parsed.findings);

      // Check bounded internal links
      const toCheck = parsed.internalLinks.slice(0, maxLinks);
      for (const link of toCheck) {
        const linkGuard = validateOutboundUrl(link, { allowLocalhost });
        if (!linkGuard.valid) continue;
        checkedInternalLinksCount += 1;
        const linkCtrl = new AbortController();
        const linkTimer = setTimeout(() => linkCtrl.abort(), 5_000);
        try {
          const { response: linkRes } = await fetchWithSafeRedirects(link, {
            method: 'HEAD',
            signal: linkCtrl.signal,
            allowLocalhost,
          });
          if (linkRes.status >= 400 && linkRes.status !== 405) {
            brokenInternalLinksCount += 1;
          }
        } catch {
          brokenInternalLinksCount += 1;
        } finally {
          clearTimeout(linkTimer);
        }
      }

      if (checkedInternalLinksCount > 0) {
        topFindings.push({
          check: 'internal_links',
          status: brokenInternalLinksCount === 0 ? 'pass' : 'fail',
          certainty: 'confirmed',
          summary: `Checked ${checkedInternalLinksCount} internal link(s); ${brokenInternalLinksCount} broken.`,
        });
      }
    }

    if (performanceLoadMs !== null && isReachable) {
      topFindings.push({
        check: 'performance',
        status: performanceLoadMs < 2000 ? 'pass' : performanceLoadMs < 4500 ? 'warn' : 'fail',
        certainty: 'confirmed',
        summary: `Initial document load took ${performanceLoadMs}ms (${auditEngine})`,
      });
    }

    const id = crypto.randomUUID();
    const auditedAt = new Date().toISOString();

    await this.db.insert(websiteAudits).values({
      id,
      businessId,
      url: finalUrl,
      auditEngine,
      status,
      httpStatus,
      isReachable,
      hasHttps,
      hasMobileViewport,
      responsiveIndicator,
      pageTitle,
      metaDescription,
      brokenInternalLinksCount,
      checkedInternalLinksCount,
      hasContactInfo,
      hasBookingIndicator,
      accessibilityScore,
      performanceLoadMs,
      findingsJson: JSON.stringify(topFindings),
      screenshotPath,
      auditedAt,
    });

    if (this.onAuditSavedHook) {
      await this.onAuditSavedHook(businessId);
    }

    this.logger.info(
      'website-audit',
      `Audited "${biz.name}" (${finalUrl}) via ${auditEngine}: status=${status}, HTTPS=${hasHttps}, mobile=${hasMobileViewport}`,
      { businessId, auditId: id, httpStatus, performanceLoadMs },
      { type: 'website_audit', id }
    );

    return {
      id,
      businessId,
      url: finalUrl,
      auditEngine,
      status,
      httpStatus,
      isReachable,
      hasHttps,
      hasMobileViewport,
      responsiveIndicator,
      pageTitle,
      metaDescription,
      brokenInternalLinksCount,
      checkedInternalLinksCount,
      hasContactInfo,
      hasBookingIndicator,
      accessibilityScore,
      performanceLoadMs,
      findings: topFindings,
      screenshotPath,
      auditedAt,
    };
  }
}
