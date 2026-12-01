import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { createAppRuntime } from '@core/container';
import { createDatabase } from '@core/database/client';
import { safeRemoveDir } from './helpers';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'socialscout-ws-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await safeRemoveDir(tempDirs.pop()!);
  }
});

describe('Full-System Audit & One-Click Daily Workflow (PostgreSQL)', () => {
  it('Test A & B — fresh launch stays idle (0 active agents/tasks) and persists in PostgreSQL', async () => {
    const dataDir = makeTempDir();
    const schema = `test_fresh_${Date.now()}`;
    const rt1 = await createAppRuntime({
      dataDir,
      dbSchema: schema,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      seedDefaultCampaign: true,
      migrateLegacySqlite: false,
    });

    try {
      const snap = await rt1.workSession.getSnapshot();
      expect(snap.status).toBe('idle');
      expect(snap.statusMessage).toBe('Ready to start your day');
      expect(snap.activeAgents).toBe(0);
      expect(snap.activeTasks).toBe(0);

      const health = await rt1.dbCtx.checkHealth();
      expect(health.ok).toBe(true);
      expect(health.engine).toBe('PostgreSQL');
      expect(health.databaseName).toBe('SocialScout');
      expect(health.tableCount).toBeGreaterThanOrEqual(30);
      expect(health.migrationStatus).toBe('up_to_date');

      const campaigns = await rt1.analytics.listCampaigns();
      expect(campaigns.length).toBe(1);
      expect(campaigns[0].status).toBe('active');
      await rt1.shutdown();

      // Restart against same PostgreSQL schema: data persists and stays idle
      const rt2 = await createAppRuntime({
        dataDir,
        dbSchema: schema,
        silentLogs: true,
        startInternalApi: false,
        autoStartOrchestrator: false,
        seedDefaultCampaign: true,
        migrateLegacySqlite: false,
      });
      try {
        const snap2 = await rt2.workSession.getSnapshot();
        expect(snap2.status).toBe('idle');
        const campaigns2 = await rt2.analytics.listCampaigns();
        expect(campaigns2.length).toBe(1);
      } finally {
        await rt2.dbCtx.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
        await rt2.shutdown();
      }
    } catch (err) {
      await rt1.dbCtx.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
      await rt1.shutdown().catch(() => {});
      throw err;
    }
  });

  it('Test H — controlled failures: invalid campaign blocks preflight, PG disconnect fails honestly (no SQLite fallback), emergency stop requires acknowledgement', async () => {
    // 1. PostgreSQL disconnection fails honestly without SQLite fallback
    const badDb = await createDatabase({
      databaseUrl: 'postgresql://postgres:wrongpass@127.0.0.1:5432/NonExistentSocialScoutDb',
      schemaName: 'public',
    });
    const badHealth = await badDb.checkHealth();
    expect(badHealth.ok).toBe(false);
    expect(badHealth.engine).toBe('PostgreSQL');
    expect(badHealth.error).toBeTruthy();
    await badDb.close();

    // 2. Missing active campaign -> preflight blocks cleanly with recovery instructions
    const dataDir = makeTempDir();
    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      seedDefaultCampaign: false,
      migrateLegacySqlite: false,
    });
    try {
      await rt.workSession.start();
      // Wait briefly for preflight to finish
      let snap = await rt.workSession.getSnapshot();
      for (let i = 0; i < 30 && snap.status === 'starting'; i++) {
        await new Promise((r) => setTimeout(r, 100));
        snap = await rt.workSession.getSnapshot();
      }
      expect(snap.status).toBe('blocked');
      expect(snap.errorMessage).toContain('Campaign configuration');

      // 3. Reset, activate campaign with missing local Parquet -> discovery fails honestly, never fakes businesses
      await rt.workSession.startNewSession();
      await rt.analytics.ensureDefaultCampaign();
      await rt.workSession.updateConfig({ maxSlices: 1, maxBusinessesPerDay: 3 });

      const rtFailSrc = await createAppRuntime({
        dataDir: makeTempDir(),
        silentLogs: true,
        startInternalApi: false,
        autoStartOrchestrator: false,
        seedDefaultCampaign: true,
        migrateLegacySqlite: false,
        discoveryParquetPath: path.join(dataDir, 'does-not-exist.parquet'),
      });
      try {
        await rtFailSrc.workSession.updateConfig({ maxSlices: 1, maxBusinessesPerDay: 3 });
        await rtFailSrc.workSession.start();
        let s2 = await rtFailSrc.workSession.getSnapshot();
        for (let i = 0; i < 60 && !['completed', 'blocked', 'error'].includes(s2.status); i++) {
          await new Promise((r) => setTimeout(r, 150));
          s2 = await rtFailSrc.workSession.getSnapshot();
        }
        expect(s2.status).toBe('completed');
        const discStage = s2.stages.find((st) => st.id === 'discovery');
        expect(discStage?.status).toBe('failed');
        expect(s2.counters.businessesDiscovered).toBe(0);

        // 4. Emergency stop requires explicit acknowledgement before restart
        await rtFailSrc.workSession.startNewSession();
        await rtFailSrc.workSession.start();
        await rtFailSrc.workSession.emergencyStop();
        const em = await rtFailSrc.workSession.getSnapshot();
        expect(em.status).toBe('emergency_stopped');
        await expect(rtFailSrc.workSession.start()).rejects.toThrow(/Emergency stop/i);
        await rtFailSrc.workSession.acknowledgeEmergencyStop();
        expect((await rtFailSrc.workSession.getSnapshot()).status).toBe('idle');
      } finally {
        await rtFailSrc.shutdown();
      }
    } finally {
      await rt.shutdown();
    }
  });
});
