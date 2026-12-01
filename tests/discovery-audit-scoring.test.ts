import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { createAppRuntime } from '@core/container';
import { calculateDeterministicLeadScore } from '@core/scoring/lead-scorer';
import { safeRemoveDir } from './helpers';

const cleanupFns: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    await cleanupFns.pop()!();
  }
});

describe('Business Discovery, Deduplication, Deterministic Website Audit & Lead Scoring', () => {
  it('imports CSV, detects duplicates, runs real website audit, and calculates explainable lead scores', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-os-acq-test-'));
    cleanupFns.push(() => safeRemoveDir(dataDir));

    // Local test website representing a small salon site missing mobile viewport, HTTPS, and booking
    const siteServer = http.createServer((req, res) => {
      if (req.url === '/broken-menu') {
        res.writeHead(404).end('Not Found');
        return;
      }
      if (req.url === '/contact') {
        res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html><body>Contact</body></html>');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`
        <!doctype html>
        <html lang="en">
          <head>
            <title>Bella Hair Studio - Austin</title>
            <meta name="description" content="Hair styling and cuts in Austin TX" />
          </head>
          <body>
            <main>
              <h1>Bella Hair Studio</h1>
              <p>Email us at hello@bellahair.example or call +1-512-555-0199</p>
              <a href="/contact">Contact Us</a>
              <a href="/broken-menu">Services Menu</a>
              <img src="/logo.png" alt="Bella Logo" />
            </main>
          </body>
        </html>
      `);
    });

    await new Promise<void>((resolve) => siteServer.listen(0, '127.0.0.1', resolve));
    const port = (siteServer.address() as { port: number }).port;
    const siteUrl = `http://127.0.0.1:${port}`;
    cleanupFns.push(() => new Promise<void>((r) => siteServer.close(() => r())));

    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanupFns.push(() => rt.shutdown());

    // 1. CSV Import with an intentional duplicate row
    const csv = [
      'name,country,city,industry,website_url,public_email,public_phone,instagram_url,tiktok_url',
      `Bella Hair Studio,USA,Austin,Salons,${siteUrl},hello@bellahair.example,+1-512-555-0199,https://instagram.com/bellahair,https://tiktok.com/@bellahair`,
      `Bella Hair Studio,US,Austin,Salons,${siteUrl},hello@bellahair.example,+1-512-555-0199,,`,
      'Camden Pet Spa,UK,London,Pet grooming,,bookings@camdenpet.example,+44-20-7946-0192,https://instagram.com/camdenpet,',
    ].join('\n');

    const importRes = await rt.businessDiscovery.importCsv({
      csvText: csv,
      discoverySource: 'csv_import',
    });

    expect(importRes.imported).toBe(2);
    expect(importRes.duplicates).toBe(1);
    expect(importRes.invalid).toBe(0);

    const businesses = await rt.businessDiscovery.listBusinesses();
    expect(businesses.length).toBe(2);

    const bella = businesses.find((b) => b.name === 'Bella Hair Studio')!;
    expect(bella.country).toBe('US');

    // 2. Run deterministic website audit against our real test server
    const audit = await rt.websiteAuditor.auditBusinessWebsite(bella.id, {
      allowLocalhost: true,
      preferPlaywright: false,
    });

    expect(audit.status).toBe('completed');
    expect(audit.isReachable).toBe(true);
    expect(audit.httpStatus).toBe(200);
    expect(audit.hasHttps).toBe(false);
    expect(audit.hasMobileViewport).toBe(false);
    expect(audit.pageTitle).toBe('Bella Hair Studio - Austin');
    expect(audit.hasContactInfo).toBe(true);
    expect(audit.hasBookingIndicator).toBe(false);
    expect(audit.brokenInternalLinksCount).toBe(1);
    expect(audit.checkedInternalLinksCount).toBe(2);
    expect(audit.findings.some((f) => f.certainty === 'confirmed')).toBe(true);
    expect(audit.findings.some((f) => f.certainty === 'heuristic')).toBe(true);

    // 3. Verify lead scores updated with full reason breakdown and bounded <= 100
    const leads = await rt.leadScorer.listLeads();
    const bellaLead = leads.find((l) => l.businessId === bella.id)!;
    expect(bellaLead.score).toBeGreaterThanOrEqual(80);
    expect(bellaLead.score).toBeLessThanOrEqual(100);
    expect(bellaLead.reasons.length).toBe(6);

    // 4. Verify scoring engine never double-counts mutually exclusive conditions or exceeds 100
    const maxCheck = calculateDeterministicLeadScore({
      country: 'US',
      industry: 'Salons',
      websiteUrl: 'http://broken.example',
      publicEmail: 'a@b.com',
      publicPhone: '555-1234',
      instagramUrl: 'https://instagram.com/a',
      tiktokUrl: 'https://tiktok.com/@a',
      latestAudit: {
        isReachable: false,
        hasHttps: false,
        hasMobileViewport: false,
        responsiveIndicator: false,
        brokenInternalLinksCount: 5,
        hasBookingIndicator: false,
        performanceLoadMs: 8000,
        accessibilityScore: 10,
      },
    });
    expect(maxCheck.score).toBeLessThanOrEqual(100);
    const websiteFactors = maxCheck.reasons.filter((r) => r.factor === 'website_opportunity');
    expect(websiteFactors.length).toBe(1);

    // 5. Verify social accounts never report verified without OAuth
    const socials = await rt.socialAccounts.list();
    const ig = socials.find((s) => s.platform === 'instagram')!;
    const verifyRes = await rt.socialAccounts.verify(ig.id);
    expect(verifyRes.verified).toBe(false);

    // 6. Verify engagement draft creation & duplicate prevention
    await rt.engagement.createDraft({
      leadId: bellaLead.id,
      platform: 'instagram',
      contentContext: 'New balayage styling showcase reel',
      useAi: false,
    });
    await expect(
      rt.engagement.createDraft({
        leadId: bellaLead.id,
        platform: 'instagram',
        contentContext: 'New balayage styling showcase reel',
        useAi: false,
      })
    ).rejects.toThrow(/duplicate/i);
  });
});
