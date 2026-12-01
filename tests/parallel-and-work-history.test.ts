import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppRuntime, type AppRuntime } from '@core/container';
import { validateAndNormalizeBusinessIdentity } from '@core/discovery/social-first-discovery';
import { formatLocalBatchMeta } from '@core/workflow/work-session-service';

describe('Parallel Pipelines, Identity Filter & Daily Work History (PostgreSQL)', () => {
  const schema = `test_parallel_wh_${Date.now()}`;
  const tmpDir = path.join(os.tmpdir(), `socialscout-${schema}`);
  let rt: AppRuntime;

  beforeAll(async () => {
    fs.mkdirSync(tmpDir, { recursive: true });
    rt = await createAppRuntime({
      dataDir: tmpDir,
      dbSchema: schema,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      seedDefaultCampaign: true,
      migrateLegacySqlite: false,
    });
  });

  afterAll(async () => {
    await rt.dbCtx.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
    await rt.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects generic platform names, video/article titles, and non-profile URLs', () => {
    const r1 = validateAndNormalizeBusinessIdentity({
      rawTitle: 'TikTok - Make Your Day',
      handle: 'tiktok',
      snippet: 'Watch videos',
      profileUrl: 'https://www.tiktok.com/',
      industry: 'hair salon',
    });
    expect(r1.valid).toBe(false);

    const r2 = validateAndNormalizeBusinessIdentity({
      rawTitle: 'Managing Oily Roots and Dry Ends for Healthy Hair',
      handle: 'randomcreator99',
      snippet: 'Daily routine tips',
      profileUrl: 'https://www.tiktok.com/@randomcreator99',
      industry: 'hair salon',
    });
    expect(r2.valid).toBe(false);

    const r3 = validateAndNormalizeBusinessIdentity({
      rawTitle: 'Luxe Hair Salon Dubai (@luxe_hair_dubai) | Instagram',
      handle: 'luxe_hair_dubai',
      snippet: 'Luxury hair salon in Dubai Marina. Book via WhatsApp.',
      profileUrl: 'https://www.instagram.com/luxe_hair_dubai/',
      industry: 'hair salon',
    });
    expect(r3.valid).toBe(true);
    expect(r3.businessName).toBe('Luxe Hair Salon Dubai');
  });

  it('formats daily batch names in Asia/Colombo workspace timezone', () => {
    const meta = formatLocalBatchMeta(new Date('2026-12-01T10:00:00Z'), 'Asia/Colombo');
    expect(meta.batchDateKey).toBe('2026-12-01');
    expect(meta.batchDateLabel).toContain('December 1, 2026');
  });

  it('preserves multiple same-day sessions independently and exports CSV, Excel, JSON, and PDF reports', async () => {
    const now = new Date().toISOString();
    // Seed two sessions on the same Asia/Colombo date
    await rt.dbCtx.pool.query(
      `INSERT INTO daily_work_sessions (id, status, status_message, started_at, completed_at, elapsed_seconds, batch_date_key, batch_date_label, session_number, session_label, instagram_progress_json, tiktok_progress_json, created_at, updated_at)
       VALUES
       ('sess-1', 'completed', 'Completed', $1, $1, 120, '2026-12-01', 'Tuesday, December 1, 2026', 1, 'Session 01 — Morning session', '{"dailyTarget":30,"businessesQualified":2,"noWebsiteQualified":2,"poorWebsiteQualified":0}', '{"dailyTarget":30,"businessesQualified":1,"noWebsiteQualified":1,"poorWebsiteQualified":0}', $1, $1),
       ('sess-2', 'completed', 'Completed', $1, $1, 95, '2026-12-01', 'Tuesday, December 1, 2026', 2, 'Session 02 — Evening session', '{"dailyTarget":30,"businessesQualified":3,"noWebsiteQualified":2,"poorWebsiteQualified":1}', '{"dailyTarget":30,"businessesQualified":2,"noWebsiteQualified":2,"poorWebsiteQualified":0}', $1, $1)`,
      [now]
    );

    await rt.dbCtx.pool.query(
      `INSERT INTO businesses (id, name, normalized_name, dedupe_key, country, city, industry, discovery_source, discovered_at, created_at, updated_at)
       VALUES ('biz-1', 'Velvet Hair Studio', 'velvet hair studio', 'ae:dubai:velvet-hair-studio', 'AE', 'Dubai', 'hair salon', 'tavily_basic:search_index', $1, $1, $1)`,
      [now]
    );
    await rt.dbCtx.pool.query(
      `INSERT INTO session_business_items (id, session_id, business_id, platform, discovery_status, website_classification, website_quality_score, opportunity_score, qualification_reason, discovered_at, updated_at)
       VALUES ('sbi-1', 'sess-1', 'biz-1', 'instagram', 'qualified', 'no_verified_website', NULL, 88, 'Priority A: No verified independent website', $1, $1)`,
      [now]
    );

    const batches = await rt.workHistory.listBatches(20);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.dateKey).toBe('2026-12-01');
    expect(batches[0]?.sessions).toHaveLength(2);
    expect(batches[0]?.sessions.map((s) => s.sessionNumber)).toEqual([2, 1]);

    const detail = await rt.workHistory.getSessionDetail('sess-1');
    expect(detail).not.toBeNull();
    expect(detail?.items).toHaveLength(1);
    expect(detail?.items[0]?.businessName).toBe('Velvet Hair Studio');
    expect(detail?.items[0]?.websiteQualityScore).toBeNull();

    for (const fmt of ['csv', 'excel', 'json', 'pdf'] as const) {
      const exp = await rt.workHistory.exportBatch({ sessionId: 'sess-1', format: fmt, filter: 'no_website' });
      expect(exp.recordCount).toBe(1);
      expect(fs.existsSync(exp.filePath)).toBe(true);
      const content = fs.readFileSync(exp.filePath, 'utf8');
      expect(content).toContain('Velvet Hair Studio');
      expect(content).toContain('No Verified Independent Website');
      fs.unlinkSync(exp.filePath);
    }
  });
});
