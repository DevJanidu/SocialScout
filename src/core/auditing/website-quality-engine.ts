import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseContext } from '../database/client';
import type { BrowserRuntimeManager } from '../browser/browser-manager';
import type { AppLogger } from '../logging/logger';
import { validateOutboundUrl } from '../security/url-guard';

export type WebsiteClassification =
  | 'no_verified_website'
  | 'social_media_only'
  | 'third_party_booking_only'
  | 'upgrade_opportunity'
  | 'professional_website'
  | 'inaccessible_or_unverified';

export interface WebsiteQualityCategoryScore {
  category:
    | 'visual_design'
    | 'mobile_responsiveness'
    | 'performance'
    | 'business_functionality'
    | 'seo'
    | 'accessibility'
    | 'security_reliability';
  label: string;
  weight: number; // percentage summing to 100
  score: number | null; // 0-100 or null when unavailable
  available: boolean;
  subjective: boolean;
  method: string;
  findings: string[];
  evidence: Record<string, unknown>;
  confidence: 'high' | 'medium' | 'low' | 'unavailable';
  assessedAt: string;
  recommendations: string[];
}

export interface WebsiteInvestigationResult {
  auditId: string;
  businessId: string;
  originalUrl: string | null;
  finalUrl: string | null;
  websiteClassification: WebsiteClassification;
  qualityScore: number | null; // null when no_verified_website or inaccessible
  coveragePct: number; // % of total weight actually measured
  auditEngine: 'playwright' | 'http_deterministic' | 'none';
  status: 'completed' | 'unreachable' | 'blocked' | 'failed' | 'no_website';
  httpStatus: number | null;
  isReachable: boolean;
  hasHttps: boolean;
  hasMobileViewport: boolean | null;
  responsiveIndicator: boolean | null;
  horizontalOverflowMobile: boolean | null;
  pageTitle: string | null;
  metaDescription: string | null;
  brokenInternalLinksCount: number;
  checkedInternalLinksCount: number;
  hasContactInfo: boolean;
  hasBookingIndicator: boolean;
  accessibilityScore: number | null;
  performanceLoadMs: number | null;
  desktopScreenshotPath: string | null;
  mobileScreenshotPath: string | null;
  categories: WebsiteQualityCategoryScore[];
  auditedAt: string;
}

const THIRD_PARTY_BOOKING_HOSTS = [
  'fresha.com',
  'booksy.com',
  'vagaro.com',
  'square.site',
  'squareup.com',
  'calendly.com',
  'acuityscheduling.com',
  'mindbodyonline.com',
  'glossgenius.com',
  'schedulicity.com',
  'setmore.com',
  'simplybook.me',
  'styleseat.com',
  'treatwell.co.uk',
  'linktr.ee',
  'beacons.ai',
  'bio.site',
  'taplink.cc',
];

const SOCIAL_ONLY_HOSTS = [
  'instagram.com',
  'tiktok.com',
  'facebook.com',
  'fb.com',
  'twitter.com',
  'x.com',
  'youtube.com',
  'wa.me',
  'whatsapp.com',
];

const BOOKING_REGEX =
  /(calendly\.com|squareup\.com\/appointments|fresha\.com|vagaro\.com|mindbodyonline|booksy\.com|opentable\.com|resy\.com|acuityscheduling|setmore\.com|simplybook|glossgenius|book\s+now|book\s+online|book\s+an?\s+appointment|schedule\s+appointment|reserve\s+a\s+table)/i;
const CTA_REGEX = /(book\s+now|get\s+a\s+quote|contact\s+us|call\s+now|schedule|reserve|appointment|enquire|inquire|free\s+consultation)/i;
const CONTACT_REGEX = /(\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}\b|href=["']mailto:|href=["']tel:|contact\s*us|\+?\d[\d\s().-]{7,20}\d)/i;

function resolveScreenshotDir(customDir?: string): string {
  const dir = customDir && customDir.trim()
    ? path.resolve(customDir)
    : path.resolve(process.cwd(), 'data', 'screenshots');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function hostMatches(hostname: string, list: string[]): boolean {
  const h = hostname.toLowerCase().replace(/^www\./, '');
  return list.some((d) => h === d || h.endsWith(`.${d}`));
}

/**
 * Agent 3 — Evidence-Based Website Investigation & 7-Category Quality Engine.
 * Captures real Desktop (1280x800) and Mobile (390x844) screenshots via Playwright where permitted,
 * measures deterministic technical criteria, never submits forms or creates bookings,
 * and never invents scores for unavailable categories.
 */
export class WebsiteQualityEngine {
  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly browserManager: BrowserRuntimeManager,
    private readonly logger: AppLogger,
    private readonly screenshotDir?: string
  ) {}

  async investigateBusiness(
    businessId: string,
    options: { captureScreenshots?: boolean; allowLocalhost?: boolean; sessionId?: string } = {}
  ): Promise<WebsiteInvestigationResult> {
    const res = await this.investigateBusinessInner(businessId, options);
    if (options.sessionId && res.auditId) {
      await this.dbCtx.pool
        .query(`UPDATE website_audits SET session_id = $2 WHERE id = $1`, [res.auditId, options.sessionId])
        .catch(() => undefined);
    }
    return res;
  }

  private async investigateBusinessInner(
    businessId: string,
    options: { captureScreenshots?: boolean; allowLocalhost?: boolean; sessionId?: string } = {}
  ): Promise<WebsiteInvestigationResult> {
    const bizRes = await this.dbCtx.pool.query<{
      id: string;
      name: string;
      website_url: string | null;
      instagram_url: string | null;
      tiktok_url: string | null;
    }>(`SELECT id, name, website_url, instagram_url, tiktok_url FROM businesses WHERE id = $1 LIMIT 1`, [
      businessId,
    ]);
    const biz = bizRes.rows[0];
    if (!biz) throw new Error(`Business not found: ${businessId}`);

    const now = new Date().toISOString();
    const auditId = crypto.randomUUID();
    const rawUrl = biz.website_url?.trim() || null;

    // Case 1: No website URL recorded
    if (!rawUrl) {
      const hasSocial = Boolean(biz.instagram_url || biz.tiktok_url);
      const classification: WebsiteClassification = hasSocial
        ? 'no_verified_website'
        : 'no_verified_website';
      await this.dbCtx.pool.query(
        `INSERT INTO website_audits (
           id, business_id, url, final_url, audit_engine, status, website_classification,
           quality_score, coverage_pct, is_reachable, has_https, findings_json, category_scores_json, audited_at
         ) VALUES ($1,$2,'',NULL,'none','no_website',$3,NULL,0,FALSE,FALSE,$4,'[]',$5)`,
        [
          auditId,
          businessId,
          classification,
          JSON.stringify([
            {
              check: 'website_presence',
              status: 'warn',
              certainty: 'heuristic',
              summary: 'No verified independent website URL found in discovery sources or social profile links.',
            },
          ]),
          now,
        ]
      );
      return {
        auditId,
        businessId,
        originalUrl: null,
        finalUrl: null,
        websiteClassification: classification,
        qualityScore: null,
        coveragePct: 0,
        auditEngine: 'none',
        status: 'no_website',
        httpStatus: null,
        isReachable: false,
        hasHttps: false,
        hasMobileViewport: null,
        responsiveIndicator: null,
        horizontalOverflowMobile: null,
        pageTitle: null,
        metaDescription: null,
        brokenInternalLinksCount: 0,
        checkedInternalLinksCount: 0,
        hasContactInfo: false,
        hasBookingIndicator: false,
        accessibilityScore: null,
        performanceLoadMs: null,
        desktopScreenshotPath: null,
        mobileScreenshotPath: null,
        categories: [],
        auditedAt: now,
      };
    }

    const guard = validateOutboundUrl(rawUrl, { allowLocalhost: options.allowLocalhost });
    if (!guard.valid || !guard.normalizedUrl) {
      return this.saveFailedAudit(auditId, businessId, rawUrl, 'blocked', 'inaccessible_or_unverified', guard.reason ?? 'Blocked URL', now);
    }

    const targetUrl = guard.normalizedUrl;
    const parsedHost = new URL(targetUrl).hostname;

    // Check if the listed URL is itself a social-media-only link or a third-party booking page
    if (hostMatches(parsedHost, SOCIAL_ONLY_HOSTS)) {
      return this.saveNonDedicatedAudit(auditId, businessId, targetUrl, 'social_media_only', now);
    }
    const isThirdPartyBookingHost = hostMatches(parsedHost, THIRD_PARTY_BOOKING_HOSTS);

    // Run real Playwright assessment (desktop + mobile screenshots + DOM metrics), fallback to HTTP
    let auditEngine = 'http_deterministic' as 'playwright' | 'http_deterministic';
    let finalUrl = targetUrl;
    let httpStatus: number | null = null;
    let isReachable = false;
    let loadMs: number | null = null;
    let html = '';
    let desktopScreenshotPath: string | null = null;
    let mobileScreenshotPath: string | null = null;
    let horizontalOverflowMobile: boolean | null = null;
    let brokenImagesCount = 0;
    let navLinksCount = 0;
    let h1Count = 0;
    let h2Count = 0;
    let totalImages = 0;
    let imagesWithAlt = 0;
    let hasHtmlLang = false;
    let hasLandmarks = false;

    const captureScreenshots = options.captureScreenshots ?? true;

    try {
      await this.browserManager.withIsolatedPage(
        targetUrl,
        { headed: false, allowLocalhost: options.allowLocalhost, timeoutMs: 18_000 },
        async (page) => {
          const t0 = Date.now();
          const response = await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 18_000 });
          loadMs = Date.now() - t0;
          httpStatus = response?.status() ?? null;
          finalUrl = page.url() || targetUrl;
          isReachable = httpStatus !== null && httpStatus >= 200 && httpStatus < 400;
          auditEngine = 'playwright';

          await page.waitForTimeout(800);
          html = (await page.content()).slice(0, 512_000);

          const domMetrics = await page.evaluate(() => {
            const imgs = Array.from(document.querySelectorAll('img'));
            const brokenImgs = imgs.filter((i) => i.complete && i.naturalWidth === 0).length;
            const withAlt = imgs.filter((i) => (i.getAttribute('alt') ?? '').trim().length > 0).length;
            const navLinks = document.querySelectorAll('nav a, header a').length;
            const h1 = document.querySelectorAll('h1').length;
            const h2 = document.querySelectorAll('h2').length;
            const lang = Boolean(document.documentElement.getAttribute('lang'));
            const landmarks = Boolean(document.querySelector('main, nav, header, footer'));
            return { brokenImgs, totalImgs: imgs.length, withAlt, navLinks, h1, h2, lang, landmarks };
          });
          brokenImagesCount = domMetrics.brokenImgs;
          totalImages = domMetrics.totalImgs;
          imagesWithAlt = domMetrics.withAlt;
          navLinksCount = domMetrics.navLinks;
          h1Count = domMetrics.h1;
          h2Count = domMetrics.h2;
          hasHtmlLang = domMetrics.lang;
          hasLandmarks = domMetrics.landmarks;

          if (captureScreenshots && isReachable) {
            const ssDir = resolveScreenshotDir(this.screenshotDir);
            desktopScreenshotPath = path.join(ssDir, `${auditId}-desktop.png`);
            await page.screenshot({ path: desktopScreenshotPath, fullPage: false }).catch(() => {
              desktopScreenshotPath = null;
            });
          }

          await page.setViewportSize({ width: 390, height: 844 });
          await page.waitForTimeout(450);
          horizontalOverflowMobile = await page.evaluate(() => {
            return document.documentElement.scrollWidth > window.innerWidth + 4;
          });

          if (captureScreenshots && isReachable) {
            const ssDir = resolveScreenshotDir(this.screenshotDir);
            mobileScreenshotPath = path.join(ssDir, `${auditId}-mobile.png`);
            await page.screenshot({ path: mobileScreenshotPath, fullPage: false }).catch(() => {
              mobileScreenshotPath = null;
            });
          }
        }
      );
    } catch (pwErr) {
      // Fallback to deterministic HTTP fetch if Playwright failed or SSL error occurred.
      // Log at debug level so raw Playwright call stacks stay in Advanced Logs, never Simple Mode.
      this.logger.debug('website-quality', `Playwright fallback to HTTP for ${targetUrl}: ${String(pwErr).slice(0, 160)}`);
      try {
        const t0 = Date.now();
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 12_000);
        try {
          const res = await fetch(targetUrl, {
            method: 'GET',
            redirect: 'follow',
            signal: ac.signal,
            headers: { 'User-Agent': 'SocialScoutAudit/1.0' },
          });
          loadMs = Date.now() - t0;
          httpStatus = res.status;
          finalUrl = res.url || targetUrl;
          isReachable = res.ok;
          html = (await res.text()).slice(0, 512_000);
        } finally {
          clearTimeout(timer);
        }
      } catch (httpErr) {
        return this.saveFailedAudit(
          auditId,
          businessId,
          targetUrl,
          'unreachable',
          'inaccessible_or_unverified',
          httpErr instanceof Error ? httpErr.message : String(httpErr),
          now
        );
      }
    }

    if (!isReachable) {
      return this.saveFailedAudit(
        auditId,
        businessId,
        targetUrl,
        'unreachable',
        'inaccessible_or_unverified',
        `HTTP ${httpStatus ?? 'unreachable'}`,
        now
      );
    }

    // Deterministic HTML analysis
    const cleanHtml = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ');
    const pageTitle = cleanHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim().slice(0, 240) || null;
    const metaDescription =
      (cleanHtml.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) ??
        cleanHtml.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i))?.[1]
        ?.trim()
        .slice(0, 300) || null;
    const hasHttps = finalUrl.toLowerCase().startsWith('https://');
    const hasMobileViewport = /<meta[^>]+name=["']viewport["'][^>]*width=device-width/i.test(cleanHtml);
    const responsiveIndicator =
      hasMobileViewport && horizontalOverflowMobile !== true;
    const hasBookingIndicator = BOOKING_REGEX.test(cleanHtml) || isThirdPartyBookingHost;
    const hasContactInfo = CONTACT_REGEX.test(cleanHtml);
    const hasCta = CTA_REGEX.test(cleanHtml);

    if (auditEngine === 'http_deterministic') {
      hasHtmlLang = /<html[^>]+lang=["'][a-zA-Z-]+["']/i.test(cleanHtml);
      h1Count = (cleanHtml.match(/<h1[\s>]/gi) ?? []).length;
      h2Count = (cleanHtml.match(/<h2[\s>]/gi) ?? []).length;
      const imgs = cleanHtml.match(/<img\b[^>]*>/gi) ?? [];
      totalImages = imgs.length;
      imagesWithAlt = imgs.filter((t) => /\balt=["'][^"']+["']/i.test(t)).length;
      hasLandmarks = /<(main|nav|header|footer)\b/i.test(cleanHtml);
      navLinksCount = (cleanHtml.match(/<nav[\s\S]*?<\/nav>/i)?.[0]?.match(/<a\b/gi) ?? []).length;
    }

    // Build transparent 7-category scoring (weights: 20 + 20 + 15 + 15 + 10 + 10 + 10 = 100)
    const categories: WebsiteQualityCategoryScore[] = [];

    // 1. Visual Design (20%) — subjective, NEVER invented without vision-capable AI
    categories.push({
      category: 'visual_design',
      label: 'Visual Design',
      weight: 20,
      score: null,
      available: false,
      subjective: true,
      method: desktopScreenshotPath
        ? 'Screenshots captured (awaiting vision-capable AI provider; not fabricated)'
        : 'Unavailable (no screenshots captured)',
      findings: desktopScreenshotPath
        ? ['Desktop (1280x800) and mobile (390x844) screenshots captured for visual inspection.']
        : ['Visual design could not be scored deterministically.'],
      evidence: { desktopScreenshotPath, mobileScreenshotPath },
      confidence: 'unavailable',
      assessedAt: now,
      recommendations: ['Inspect captured desktop and mobile screenshots in the lead detail view.'],
    });

    // 2. Mobile Responsiveness (20%)
    let mobileScore = 0;
    const mobileFindings: string[] = [];
    const mobileRecs: string[] = [];
    if (hasMobileViewport) {
      mobileScore += 50;
      mobileFindings.push('Mobile viewport meta tag configured.');
    } else {
      mobileFindings.push('Missing mobile viewport meta tag.');
      mobileRecs.push('Add <meta name="viewport" content="width=device-width, initial-scale=1">.');
    }
    if (horizontalOverflowMobile === false) {
      mobileScore += 50;
      mobileFindings.push('No horizontal overflow detected at 390px mobile width.');
    } else if (horizontalOverflowMobile === true) {
      mobileFindings.push('Horizontal overflow detected at 390px mobile width.');
      mobileRecs.push('Fix overflowing mobile containers and responsive breakpoints.');
    } else {
      mobileScore += 25;
      mobileFindings.push('Mobile overflow not measured (HTTP fallback mode).');
    }
    categories.push({
      category: 'mobile_responsiveness',
      label: 'Mobile Responsiveness',
      weight: 20,
      score: mobileScore,
      available: true,
      subjective: false,
      method: auditEngine === 'playwright' ? 'Playwright 390x844 viewport measurement' : 'Deterministic HTML viewport check',
      findings: mobileFindings,
      evidence: { hasMobileViewport, horizontalOverflowMobile },
      confidence: auditEngine === 'playwright' ? 'high' : 'medium',
      assessedAt: now,
      recommendations: mobileRecs,
    });

    // 3. Performance (15%)
    const perfScore =
      loadMs === null ? 50 : loadMs <= 1200 ? 95 : loadMs <= 2500 ? 80 : loadMs <= 4000 ? 60 : loadMs <= 6500 ? 40 : 20;
    categories.push({
      category: 'performance',
      label: 'Performance',
      weight: 15,
      score: perfScore,
      available: loadMs !== null,
      subjective: false,
      method: 'DOMContentLoaded navigation timing',
      findings: [loadMs !== null ? `Page loaded in ${loadMs}ms.` : 'Load time unavailable.'],
      evidence: { performanceLoadMs: loadMs, brokenImagesCount },
      confidence: 'high',
      assessedAt: now,
      recommendations:
        perfScore < 75 ? ['Optimize hero images, minify scripts, and enable caching to load under 2 seconds.'] : [],
    });

    // 4. Business Functionality (15%)
    let bizFuncScore = 0;
    const bizFuncFindings: string[] = [];
    const bizFuncRecs: string[] = [];
    if (hasBookingIndicator) {
      bizFuncScore += 40;
      bizFuncFindings.push('Online booking or appointment cue detected.');
    } else {
      bizFuncFindings.push('No online booking widget or appointment CTA detected.');
      bizFuncRecs.push('Add direct online booking/appointment scheduling.');
    }
    if (hasContactInfo) {
      bizFuncScore += 30;
      bizFuncFindings.push('Public contact functionality (phone, email, or contact link) detected.');
    } else {
      bizFuncFindings.push('No clear contact method found on homepage.');
      bizFuncRecs.push('Add prominent click-to-call phone, email, and enquiry section.');
    }
    if (hasCta) {
      bizFuncScore += 15;
      bizFuncFindings.push('Actionable CTA detected.');
    } else {
      bizFuncRecs.push('Add clear primary above-the-fold Call to Action.');
    }
    if (navLinksCount >= 2) {
      bizFuncScore += 15;
      bizFuncFindings.push(`Navigation menu detected (${navLinksCount} nav links).`);
    } else {
      bizFuncRecs.push('Add clear top-level navigation menu.');
    }
    categories.push({
      category: 'business_functionality',
      label: 'Business Functionality',
      weight: 15,
      score: bizFuncScore,
      available: true,
      subjective: false,
      method: 'Deterministic DOM & CTA inspection (non-destructive; no forms submitted)',
      findings: bizFuncFindings,
      evidence: { hasBookingIndicator, hasContactInfo, hasCta, navLinksCount, isThirdPartyBookingHost },
      confidence: 'high',
      assessedAt: now,
      recommendations: bizFuncRecs,
    });

    // 5. SEO (10%)
    let seoScore = 0;
    const seoFindings: string[] = [];
    const seoRecs: string[] = [];
    if (pageTitle) {
      seoScore += 40;
      seoFindings.push(`Title present: "${pageTitle.slice(0, 70)}"`);
    } else {
      seoFindings.push('Missing <title> tag.');
      seoRecs.push('Add a descriptive local-SEO page title.');
    }
    if (metaDescription) {
      seoScore += 30;
      seoFindings.push('Meta description present.');
    } else {
      seoFindings.push('Missing meta description.');
      seoRecs.push('Add a compelling meta description with city and service keywords.');
    }
    if (h1Count >= 1) {
      seoScore += 30;
      seoFindings.push(`Heading structure: ${h1Count} H1, ${h2Count} H2.`);
    } else {
      seoFindings.push('Missing H1 heading.');
      seoRecs.push('Add a single clear H1 heading describing the business and location.');
    }
    categories.push({
      category: 'seo',
      label: 'SEO',
      weight: 10,
      score: seoScore,
      available: true,
      subjective: false,
      method: 'Deterministic metadata & heading structure check',
      findings: seoFindings,
      evidence: { pageTitle, hasMetaDescription: Boolean(metaDescription), h1Count, h2Count },
      confidence: 'high',
      assessedAt: now,
      recommendations: seoRecs,
    });

    // 6. Accessibility (10%)
    const imgAltRatio = totalImages === 0 ? 1 : imagesWithAlt / totalImages;
    const a11yScore = Math.min(
      100,
      (hasHtmlLang ? 25 : 0) + (h1Count >= 1 ? 25 : 0) + Math.round(imgAltRatio * 30) + (hasLandmarks ? 20 : 0)
    );
    categories.push({
      category: 'accessibility',
      label: 'Accessibility',
      weight: 10,
      score: a11yScore,
      available: true,
      subjective: false,
      method: 'Deterministic HTML lang, landmarks, H1, and image alt coverage check',
      findings: [
        `lang=${hasHtmlLang}, landmarks=${hasLandmarks}, images with alt=${imagesWithAlt}/${totalImages}`,
      ],
      evidence: { hasHtmlLang, hasLandmarks, totalImages, imagesWithAlt },
      confidence: 'medium',
      assessedAt: now,
      recommendations:
        a11yScore < 80 ? ['Add missing image alt text, html lang attribute, and semantic landmarks.'] : [],
    });

    // 7. Security & Reliability (10%)
    let secScore = 0;
    const secFindings: string[] = [];
    const secRecs: string[] = [];
    if (hasHttps) {
      secScore += 60;
      secFindings.push('HTTPS enabled.');
    } else {
      secFindings.push('Website served over insecure HTTP (no HTTPS).');
      secRecs.push('Enable HTTPS with an SSL/TLS certificate and redirect HTTP to HTTPS.');
    }
    if (brokenImagesCount === 0) {
      secScore += 40;
      secFindings.push('No broken images detected.');
    } else {
      secScore += Math.max(0, 40 - brokenImagesCount * 10);
      secFindings.push(`${brokenImagesCount} broken image element(s) detected.`);
      secRecs.push('Repair broken image assets.');
    }
    categories.push({
      category: 'security_reliability',
      label: 'Security & Reliability',
      weight: 10,
      score: secScore,
      available: true,
      subjective: false,
      method: 'HTTPS, HTTP status & broken asset verification',
      findings: secFindings,
      evidence: { hasHttps, httpStatus, brokenImagesCount, redirected: finalUrl !== targetUrl },
      confidence: 'high',
      assessedAt: now,
      recommendations: secRecs,
    });

    // Compute weighted score ONLY over available categories and report exact coveragePct
    const measured = categories.filter((c) => c.available && c.score !== null);
    const totalWeightMeasured = measured.reduce((sum, c) => sum + c.weight, 0);
    const qualityScore =
      totalWeightMeasured > 0
        ? Math.round(measured.reduce((sum, c) => sum + (c.score! * c.weight), 0) / totalWeightMeasured)
        : null;

    let websiteClassification: WebsiteClassification;
    if (isThirdPartyBookingHost) {
      websiteClassification = 'third_party_booking_only';
    } else if (qualityScore !== null && qualityScore >= 78 && hasHttps && hasMobileViewport) {
      websiteClassification = 'professional_website';
    } else {
      websiteClassification = 'upgrade_opportunity';
    }

    const flatFindings = categories.flatMap((c) =>
      c.findings.map((f) => ({
        check: c.category,
        status: c.score === null ? 'unknown' : c.score >= 80 ? 'pass' : c.score >= 55 ? 'warn' : 'fail',
        certainty: c.subjective ? 'heuristic' : 'confirmed',
        summary: f,
      }))
    );

    await this.dbCtx.pool.query(
      `INSERT INTO website_audits (
         id, business_id, url, final_url, audit_engine, status, website_classification,
         quality_score, coverage_pct, http_status, is_reachable, has_https, has_mobile_viewport,
         responsive_indicator, horizontal_overflow_mobile, page_title, meta_description,
         broken_internal_links_count, checked_internal_links_count, has_contact_info,
         has_booking_indicator, accessibility_score, performance_load_ms, findings_json,
         category_scores_json, screenshot_path, desktop_screenshot_path, mobile_screenshot_path, audited_at
       ) VALUES ($1,$2,$3,$4,$5,'completed',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,0,0,$17,$18,$19,$20,$21,$22,$23,$23,$24,$25)`,
      [
        auditId,
        businessId,
        targetUrl,
        finalUrl,
        auditEngine,
        websiteClassification,
        qualityScore,
        totalWeightMeasured,
        httpStatus,
        isReachable,
        hasHttps,
        hasMobileViewport,
        responsiveIndicator,
        horizontalOverflowMobile,
        pageTitle,
        metaDescription,
        hasContactInfo,
        hasBookingIndicator,
        a11yScore,
        loadMs,
        JSON.stringify(flatFindings),
        JSON.stringify(categories),
        desktopScreenshotPath,
        mobileScreenshotPath,
        now,
      ]
    );

    return {
      auditId,
      businessId,
      originalUrl: targetUrl,
      finalUrl,
      websiteClassification,
      qualityScore,
      coveragePct: totalWeightMeasured,
      auditEngine,
      status: 'completed',
      httpStatus,
      isReachable,
      hasHttps,
      hasMobileViewport,
      responsiveIndicator,
      horizontalOverflowMobile,
      pageTitle,
      metaDescription,
      brokenInternalLinksCount: 0,
      checkedInternalLinksCount: 0,
      hasContactInfo,
      hasBookingIndicator,
      accessibilityScore: a11yScore,
      performanceLoadMs: loadMs,
      desktopScreenshotPath,
      mobileScreenshotPath,
      categories,
      auditedAt: now,
    };
  }

  private async saveNonDedicatedAudit(
    auditId: string,
    businessId: string,
    url: string,
    classification: WebsiteClassification,
    now: string
  ): Promise<WebsiteInvestigationResult> {
    await this.dbCtx.pool.query(
      `INSERT INTO website_audits (
         id, business_id, url, final_url, audit_engine, status, website_classification,
         quality_score, coverage_pct, is_reachable, has_https, findings_json, category_scores_json, audited_at
       ) VALUES ($1,$2,$3,$3,'http_deterministic','completed',$4,NULL,0,TRUE,$5,$6,'[]',$7)`,
      [
        auditId,
        businessId,
        url,
        classification,
        url.startsWith('https://'),
        JSON.stringify([
          {
            check: 'website_classification',
            status: 'warn',
            certainty: 'confirmed',
            summary: `Listed link points to a ${classification.replace(/_/g, ' ')} URL rather than a dedicated business website.`,
          },
        ]),
        now,
      ]
    );
    return {
      auditId,
      businessId,
      originalUrl: url,
      finalUrl: url,
      websiteClassification: classification,
      qualityScore: null,
      coveragePct: 0,
      auditEngine: 'http_deterministic',
      status: 'completed',
      httpStatus: null,
      isReachable: true,
      hasHttps: url.startsWith('https://'),
      hasMobileViewport: null,
      responsiveIndicator: null,
      horizontalOverflowMobile: null,
      pageTitle: null,
      metaDescription: null,
      brokenInternalLinksCount: 0,
      checkedInternalLinksCount: 0,
      hasContactInfo: false,
      hasBookingIndicator: false,
      accessibilityScore: null,
      performanceLoadMs: null,
      desktopScreenshotPath: null,
      mobileScreenshotPath: null,
      categories: [],
      auditedAt: now,
    };
  }

  private async saveFailedAudit(
    auditId: string,
    businessId: string,
    url: string,
    status: 'unreachable' | 'blocked' | 'failed',
    classification: WebsiteClassification,
    reason: string,
    now: string
  ): Promise<WebsiteInvestigationResult> {
    await this.dbCtx.pool.query(
      `INSERT INTO website_audits (
         id, business_id, url, final_url, audit_engine, status, website_classification,
         quality_score, coverage_pct, is_reachable, has_https, findings_json, category_scores_json, audited_at
       ) VALUES ($1,$2,$3,NULL,'http_deterministic',$4,$5,NULL,0,FALSE,$6,$7,'[]',$8)`,
      [
        auditId,
        businessId,
        url,
        status,
        classification,
        url.startsWith('https://'),
        JSON.stringify([
          {
            check: 'website_availability',
            status: 'fail',
            certainty: 'confirmed',
            summary: `Website unreachable or blocked: ${reason}`,
          },
        ]),
        now,
      ]
    );
    return {
      auditId,
      businessId,
      originalUrl: url,
      finalUrl: null,
      websiteClassification: classification,
      qualityScore: null,
      coveragePct: 0,
      auditEngine: 'http_deterministic',
      status,
      httpStatus: null,
      isReachable: false,
      hasHttps: url.startsWith('https://'),
      hasMobileViewport: null,
      responsiveIndicator: null,
      horizontalOverflowMobile: null,
      pageTitle: null,
      metaDescription: null,
      brokenInternalLinksCount: 0,
      checkedInternalLinksCount: 0,
      hasContactInfo: false,
      hasBookingIndicator: false,
      accessibilityScore: null,
      performanceLoadMs: null,
      desktopScreenshotPath: null,
      mobileScreenshotPath: null,
      categories: [],
      auditedAt: now,
    };
  }
}
