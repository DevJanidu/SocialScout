import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppRuntime } from '../src/core/container';

/**
 * Mandatory 5 Instagram + 5 TikTok Real-World Pilot Test (Section 18).
 * - Uses REAL Overture Maps 2026-11-18.0 social links & public business homepage social-link extraction.
 * - Uses REAL Playwright Desktop (1280x800) & Mobile (390x844) screenshot capture + 7-category quality scoring.
 * - Persists all records into live PostgreSQL `SocialScout` (public schema).
 * - Never fabricates profiles, followers, posts, or audits.
 */
async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socialscout-pilot-5x5-'));
  const rt = await createAppRuntime({
    dataDir,
    silentLogs: true,
    startInternalApi: false,
    autoStartOrchestrator: false,
    seedDefaultCampaign: true,
    migrateLegacySqlite: false,
  });

  try {
    // Configure 5 IG + 5 TikTok pilot targets
    await rt.workSession.updateConfig({
      instagramDailyTarget: 5,
      tiktokDailyTarget: 5,
      perSliceLimit: 5,
      maxSlices: 6,
      maxAuditsPerDay: 12,
      minQualifiedScore: 55,
      captureScreenshots: true,
    });

    console.log('[pilot] Starting 5 Instagram + 5 TikTok pilot via one-click workSession.start()...');
    await rt.workSession.start();

    const t0 = Date.now();
    let last = '';
    for (;;) {
      const s = await rt.workSession.getSnapshot();
      const line = `[${Math.round((Date.now() - t0) / 1000)}s] ${s.status} (${s.overallProgress}%) | IG: disc=${s.instagram.profilesDiscovered} aud=${s.instagram.websiteInvestigationsCompleted} qual=${s.instagram.businessesQualified}/${s.instagram.dailyTarget} | TT: disc=${s.tiktok.profilesDiscovered} aud=${s.tiktok.websiteInvestigationsCompleted} qual=${s.tiktok.businessesQualified}/${s.tiktok.dailyTarget} | task=${s.currentTask ?? '-'}`;
      if (line !== last) console.log(line);
      last = line;
      if (['completed', 'blocked', 'error'].includes(s.status)) break;
      if (Date.now() - t0 > 300_000) throw new Error('Pilot timed out after 5 min');
      await new Promise((r) => setTimeout(r, 2500));
    }

    const fin = await rt.workSession.getSnapshot();
    console.log('\n=== PILOT FINAL SNAPSHOT ===');
    console.log('Status:', fin.status, '| Message:', fin.statusMessage);
    console.log('Instagram:', JSON.stringify(fin.instagram, null, 2));
    console.log('TikTok:', JSON.stringify(fin.tiktok, null, 2));

    // Query persisted social profiles + audits + leads directly from PostgreSQL SocialScout
    const leads = await rt.socialQualifier.listSocialLeads();
    const igLeads = leads.filter((l) => l.primaryPlatform === 'instagram' || l.primaryPlatform === 'both');
    const ttLeads = leads.filter((l) => l.primaryPlatform === 'tiktok' || l.primaryPlatform === 'both');

    console.log(`\n=== POSTGRESQL VERIFIED SOCIAL LEADS (IG=${igLeads.length}, TikTok=${ttLeads.length}) ===`);
    for (const l of [...igLeads.slice(0, 6), ...ttLeads.slice(0, 6)]) {
      const detail = await rt.socialQualifier.getBusinessDetail(l.businessId);
      console.log(
        JSON.stringify({
          business: l.businessName,
          platform: l.primaryPlatform,
          instagram: l.instagramUrl,
          tiktok: l.tiktokUrl,
          location: `${l.city ?? ''}, ${l.country}`,
          industry: l.industry,
          websiteUrl: l.websiteUrl,
          websiteStatus: l.websiteStatus,
          websiteQualityScore: l.websiteQualityScore,
          auditCoveragePct: detail?.latestAudit?.coveragePct ?? 0,
          desktopScreenshot: Boolean(detail?.latestAudit?.desktopScreenshotDataUrl),
          mobileScreenshot: Boolean(detail?.latestAudit?.mobileScreenshotDataUrl),
          opportunityScore: l.opportunityScore,
          recommendedService: l.recommendedService,
          crmStage: l.crmStage,
          rejectionReason: l.rejectionReason,
        })
      );
    }

    // Restore default 30/30 daily targets after pilot verification!
    await rt.workSession.updateConfig({
      instagramDailyTarget: 30,
      tiktokDailyTarget: 30,
      maxBusinessesPerDay: 60,
      maxAuditsPerDay: 60,
    });
    const restored = await rt.workSession.getConfig();
    console.log('\n[config restored] IG target =', restored.instagramDailyTarget, '| TikTok target =', restored.tiktokDailyTarget);

    const health = await rt.dbCtx.checkHealth();
    console.log('[db health]', JSON.stringify(health.recordCounts));
  } finally {
    await rt.shutdown();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('PILOT FAILED:', err);
  process.exit(1);
});
