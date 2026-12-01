import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppRuntime, type AppRuntime } from '@core/container';

describe('Browser Connections, Engagement Queues & Relationship-Based Outreach (PostgreSQL)', () => {
  const schema = `test_rel_eng_${Date.now()}`;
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
      seedDefaultCampaign: false,
      migrateLegacySqlite: false,
    });
  });

  afterAll(async () => {
    await rt.dbCtx.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
    await rt.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('initializes separate Instagram and TikTok persistent browser profiles cleanly', async () => {
    const conns = await rt.browserConnections.listConnections();
    expect(conns.map((c) => c.platform)).toEqual(['instagram', 'tiktok']);
    expect(conns[0]?.profileDir).not.toBe(conns[1]?.profileDir);
    expect(conns.every((c) => c.status === 'not_connected')).toBe(true);
  });

  it('enforces max 2 likes & 2 comments per business, prevents duplicates, and requires strong signals before outreach', async () => {
    const now = new Date().toISOString();
    await rt.dbCtx.pool.query(
      `INSERT INTO businesses (id, name, normalized_name, dedupe_key, country, city, industry, instagram_url, discovery_source, discovered_at, created_at, updated_at)
       VALUES ('b1', 'Aura Hair Dubai', 'aura hair dubai', 'ae:dubai:aura-hair', 'AE', 'Dubai', 'hair salon', 'https://www.instagram.com/aurahairdubai/', 'tavily_basic:search_index', $1, $1, $1)`,
      [now]
    );
    await rt.dbCtx.pool.query(
      `INSERT INTO leads (id, business_id, score, stage, primary_platform, crm_stage, website_status, created_at, updated_at)
       VALUES ('l1', 'b1', 88, 'qualified', 'instagram', 'qualified', 'no_verified_website', $1, $1)`,
      [now]
    );
    // Insert 3 accessible posts — agent must cap at max 2 likes + 2 comments!
    for (let i = 1; i <= 3; i++) {
      await rt.dbCtx.pool.query(
        `INSERT INTO social_posts (id, business_id, platform, post_url, caption, fetched_at, created_at)
         VALUES ($1, 'b1', 'instagram', $2, $3, $4, $4)`,
        [`p${i}`, `https://www.instagram.com/p/post${i}/`, `Fresh balayage transformation #${i} in Dubai Marina`, now]
      );
    }

    const prep1 = await rt.relationships.prepareEngagementForBusiness({ businessId: 'b1', platform: 'instagram' });
    expect(prep1.likesPrepared).toBe(2);
    expect(prep1.commentsPrepared).toBe(2);

    // Re-running must produce 0 duplicates!
    const prep2 = await rt.relationships.prepareEngagementForBusiness({ businessId: 'b1', platform: 'instagram' });
    expect(prep2.likesPrepared).toBe(0);
    expect(prep2.commentsPrepared).toBe(0);

    // Confirming 1 like moves stage to 'engaged' (NOT 'outreach_ready' yet — 3-day review window)
    const queue = await rt.relationships.listQueue({ platform: 'instagram' });
    const likeItem = queue.find((q) => q.actionType === 'like')!;
    expect(likeItem.status).toBe('prepared');
    const confirmed = await rt.relationships.confirmQueueItem(likeItem.id);
    expect(confirmed.status).toBe('confirmed');

    const relAfterLike = (await rt.relationships.listRelationships()).find((r) => r.businessId === 'b1')!;
    expect(relAfterLike.stage).toBe('engaged');
    expect(relAfterLike.confirmedLikesCount).toBe(1);

    // Recording a strong signal (business replied!) promotes to 'outreach_ready'
    const relAfterReply = await rt.relationships.recordStrongSignal('b1', 'reply');
    expect(relAfterReply?.stage).toBe('outreach_ready');
    expect(relAfterReply?.strongSignalDetected).toBe(true);

    // Preparing personalized JaniduDev outreach succeeds once, and prevents cross-platform duplicate!
    const outreach = await rt.relationships.prepareOutreachDraft({ businessId: 'b1', platform: 'instagram' });
    expect(outreach.suggestedText).toContain('JaniduDev');
    expect(outreach.suggestedText).toContain('janidudev.com');

    await expect(
      rt.relationships.prepareOutreachDraft({ businessId: 'b1', platform: 'tiktok' })
    ).rejects.toThrow(/duplicate/i);
  });
});
