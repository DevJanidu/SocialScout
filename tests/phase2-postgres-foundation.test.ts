import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, it, expect, afterAll } from 'vitest';
import { Pool } from 'pg';
import { createAppRuntime } from '@core/container';
import {
  applyPgMigrationsAndRls,
  createPgClient,
  resolvePgBinary,
} from '@core/postgres/client';
import { PgBackupService } from '@core/postgres/backup-service';
import {
  PGBOSS_JOB_TYPES,
  SocialScoutPgWorker,
} from '@core/postgres/pg-boss-worker';
import { migrateSqliteToPostgres } from '@core/postgres/sqlite-migrator';
import * as pgSchema from '@core/postgres/schema';
import { safeRemoveDir } from './helpers';

const execFileAsync = promisify(execFile);

/** Runs pg_ctl with stdio ignored so child postgres.exe does not hold Node pipes open on Windows. */
async function runPgCtl(pgCtlBin: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(pgCtlBin, args, { stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`pg_ctl exited with code ${code} (${args.join(' ')})`));
    });
  });
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as { port: number };
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

describe('Phase 02 — Local PostgreSQL 19, RLS, pg-boss, SQLite Migration & Backup/Restore', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterAll(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it(
    'verifies clean PG 19 init, least-privilege RLS isolation, SQLite migration, pg-boss durability/idempotency/cancellation, pg_dump backup+restore, and PG restart',
    async () => {
      const initdb = resolvePgBinary('initdb');
      const pgCtl = resolvePgBinary('pg_ctl');
      const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'socialscout-pg19-test-'));
      const pgDataDir = path.join(tempRoot, 'pgdata');
      const pgLogFile = path.join(tempRoot, 'pg.log');
      const sqliteDir = path.join(tempRoot, 'sqlite');
      const backupDir = path.join(tempRoot, 'backups');
      const port = await getFreePort();

      cleanups.push(() => safeRemoveDir(tempRoot));

      // 1. Initialize & start a real isolated local PostgreSQL 19 cluster on localhost
      await execFileAsync(initdb, [
        '-D',
        pgDataDir,
        '-U',
        'pgadmin',
        '-A',
        'trust',
        '--encoding=UTF8',
        '--no-locale',
      ]);

      await runPgCtl(pgCtl, [
        '-D',
        pgDataDir,
        '-l',
        pgLogFile,
        '-o',
        `-p ${port} -h 127.0.0.1`,
        'start',
      ]);

      cleanups.push(async () => {
        await runPgCtl(pgCtl, ['-D', pgDataDir, '-m', 'fast', 'stop']).catch(() => undefined);
      });

      const adminBaseUrl = `postgresql://pgadmin@127.0.0.1:${port}/postgres`;
      const adminPool = new Pool({ connectionString: adminBaseUrl, max: 2 });
      adminPool.on('error', () => undefined);
      let adminClosed = false;
      cleanups.push(async () => {
        if (!adminClosed) {
          adminClosed = true;
          await adminPool.end();
        }
      });

      // Create dedicated database + separate migrator & least-privilege (non-superuser) app roles
      await adminPool.query(
        "CREATE ROLE socialscout_migrator LOGIN PASSWORD 'mig_pass_local'"
      );
      await adminPool.query(
        "CREATE ROLE socialscout_app LOGIN PASSWORD 'app_pass_local' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS"
      );
      await adminPool.query(
        'CREATE DATABASE socialscout OWNER socialscout_migrator'
      );

      const migratorUrl = `postgresql://socialscout_migrator:mig_pass_local@127.0.0.1:${port}/socialscout`;
      const appUrl = `postgresql://socialscout_app:app_pass_local@127.0.0.1:${port}/socialscout`;

      // 2. Apply version-controlled Drizzle PG migrations (24 tables) + FORCE Row-Level Security
      const migratorPool = new Pool({ connectionString: migratorUrl, max: 2 });
      migratorPool.on('error', () => undefined);
      let migratorClosed = false;
      cleanups.push(async () => {
        if (!migratorClosed) {
          migratorClosed = true;
          await migratorPool.end();
        }
      });

      const migResult = await applyPgMigrationsAndRls(migratorPool, {
        appRoleName: 'socialscout_app',
      });
      expect(migResult.appliedMigrations.length).toBeGreaterThanOrEqual(1);
      expect(migResult.rlsTablesCount).toBe(21);

      // Re-running migrations is idempotent (0 new applied)
      const migRepeat = await applyPgMigrationsAndRls(migratorPool, {
        appRoleName: 'socialscout_app',
      });
      expect(migRepeat.appliedMigrations.length).toBe(0);

      // 3. Connect using least-privilege `socialscout_app` role (NOT superuser!)
      const pgCtx = createPgClient({ connectionString: appUrl, maxPoolSize: 5 });
      cleanups.push(() => pgCtx.close());

      const health = await pgCtx.checkHealth();
      expect(health.ok).toBe(true);
      expect(health.version).toContain('PostgreSQL');

      // 4. Create real SQLite data via AppRuntime & migrate cleanly to PostgreSQL
      const rt = await createAppRuntime({
        dataDir: sqliteDir,
        silentLogs: true,
        startInternalApi: false,
        autoStartOrchestrator: false,
      });
      await rt.businessDiscovery.createBusiness({
        name: 'Velvet Studio Salon',
        country: 'AU',
        city: 'Melbourne',
        industry: 'Salons',
        websiteUrl: null,
        publicEmail: null,
        publicPhone: null,
        instagramUrl: 'https://instagram.com/velvetstudiosalon',
        tiktokUrl: null,
        discoverySource: 'manual',
      });
      await rt.aiRegistry.createConnection({
        providerType: 'freellmapi',
        name: 'FreeLLMAPI Desktop',
        authMethod: 'api_key',
        apiKey: 'freellmapi-secret-must-not-leak',
        baseUrl: 'http://127.0.0.1:31415/v1',
        defaultModel: 'auto',
        enabled: true,
        requestTimeoutMs: 5000,
        maxOutputTokens: 512,
        dailyRequestBudget: 35000,
        monthlyTokenBudget: 2000000,
        rateLimitRpm: 30,
        quotaResetHourUtc: 0,
        allowPremiumRouting: false,
      });
      await rt.shutdown();

      const sqlitePath = path.join(sqliteDir, 'agent-os.db');
      const migration = await migrateSqliteToPostgres({
        sqlitePath,
        backupDir,
        pgCtx,
        workspaceId: 'ws_default',
      });

      expect(migration.skippedDuplicate).toBe(false);
      expect(migration.verifiedIntegrity).toBe(true);
      expect(fs.existsSync(migration.backupPath)).toBe(true);
      expect(fs.existsSync(sqlitePath)).toBe(true); // Original SQLite preserved!
      expect(migration.counts.businesses).toBe(1);
      expect(migration.counts.leads).toBe(1);
      expect(migration.counts.aiProviders).toBe(1);

      // Duplicate migration prevention
      const repeatMig = await migrateSqliteToPostgres({
        sqlitePath,
        backupDir,
        pgCtx,
        workspaceId: 'ws_default',
      });
      expect(repeatMig.skippedDuplicate).toBe(true);

      // Credential protection check: plaintext secret must NEVER exist in ai_providers
      const secretCheck = await pgCtx.withWorkspace('ws_default', async (_txDb, client) => {
        const res = await client.query<{ secret_ref: string | null }>(
          'SELECT secret_ref FROM "ai_providers"'
        );
        return res.rows;
      });
      expect(secretCheck[0]?.secret_ref).toBeTruthy();
      expect(secretCheck[0]?.secret_ref).not.toContain('freellmapi-secret-must-not-leak');

      // 5. Row-Level Security (RLS) Workspace Isolation Verification
      await pgCtx.db
        .insert(pgSchema.workspaces)
        .values({
          id: 'ws_other_tenant',
          name: 'Other Tenant',
          slug: 'other-tenant',
          ownerUserId: 'user_local_owner',
          status: 'active',
        })
        .onConflictDoNothing();

      await pgCtx.withWorkspace('ws_other_tenant', async (txDb) => {
        await txDb.insert(pgSchema.businesses).values({
          id: 'biz_other_1',
          workspaceId: 'ws_other_tenant',
          name: 'Private Tenant Spa',
          normalizedName: 'private tenant spa',
          country: 'CA',
          city: 'Toronto',
          industry: 'Spas',
          discoverySource: 'manual',
        });
      });

      const wsDefaultBiz = await pgCtx.withWorkspace('ws_default', async (_txDb, client) => {
        return (await client.query<{ name: string }>('SELECT name FROM "businesses"')).rows;
      });
      const wsOtherBiz = await pgCtx.withWorkspace('ws_other_tenant', async (_txDb, client) => {
        return (await client.query<{ name: string }>('SELECT name FROM "businesses"')).rows;
      });
      expect(wsDefaultBiz.map((b) => b.name)).toEqual(['Velvet Studio Salon']);
      expect(wsOtherBiz.map((b) => b.name)).toEqual(['Private Tenant Spa']);

      // 6. pg-boss Persistent Job Queue: all 11 queues, idempotency, cancellation & execution
      // Grant pg-boss schema creation to migrator URL (or run pg-boss on migrator/app schema)
      const lockFile = path.join(tempRoot, 'worker.lock');
      const hbFile = path.join(tempRoot, 'worker-heartbeat.json');
      const worker = new SocialScoutPgWorker({
        connectionString: migratorUrl,
        lockFilePath: lockFile,
        heartbeatFilePath: hbFile,
        defaultConcurrency: 2,
      });
      await worker.start();
      cleanups.push(() => worker.stop());

      expect(PGBOSS_JOB_TYPES.length).toBe(11);
      expect(fs.existsSync(hbFile)).toBe(true);

      // Singleton idempotency: duplicate key returns null / prevents duplicate job
      const job1 = await worker.enqueue('business.discovery', {
        workspaceId: 'ws_default',
        payload: { country: 'US', industry: 'Salons' },
        idempotencyKey: 'discover-us-salons-2026-12-01',
        priority: 80,
      });
      const job1Dup = await worker.enqueue('business.discovery', {
        workspaceId: 'ws_default',
        payload: { country: 'US', industry: 'Salons' },
        idempotencyKey: 'discover-us-salons-2026-12-01',
        priority: 80,
      });
      expect(job1).toBeTruthy();
      expect(job1Dup).toBeNull();

      // Job cancellation
      const cancelId = await worker.enqueue('reporting.daily', {
        workspaceId: 'ws_default',
        payload: { date: '2026-12-01' },
      });
      expect(cancelId).toBeTruthy();
      await worker.cancelJob('reporting.daily', cancelId!);
      const cancelled = await worker.getJobById('reporting.daily', cancelId!);
      expect(cancelled?.state).toBe('cancelled');

      // Durable worker execution
      const executed: string[] = [];
      await worker.registerWorker('business.discovery', async (job) => {
        executed.push(job.id);
      });

      const deadline = Date.now() + 8000;
      while (executed.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 150));
      }
      expect(executed).toContain(job1!);

      // Graceful worker stop & restart
      await worker.stop();
      expect(fs.existsSync(lockFile)).toBe(false);

      // 7. pg_dump Backup + Integrity Check + Safe Restore into Separate Test DB
      const backupSvc = new PgBackupService(migratorUrl, backupDir, 5);
      const bk = await backupSvc.createBackup();
      expect(bk.integrityVerified).toBe(true);
      expect(bk.sizeBytes).toBeGreaterThan(500);

      const restoreVerify = await backupSvc.verifyRestoreInSeparateTestDb(
        bk.backupPath,
        adminBaseUrl
      );
      expect(restoreVerify.ok).toBe(true);
      expect(restoreVerify.restoredTableCount).toBeGreaterThanOrEqual(24);
      expect(restoreVerify.verifiedRowCount).toBeGreaterThanOrEqual(2);

      // 8. Real PostgreSQL Restart & Reconnection Recovery
      await pgCtx.close();
      if (!migratorClosed) {
        migratorClosed = true;
        await migratorPool.end();
      }
      if (!adminClosed) {
        adminClosed = true;
        await adminPool.end();
      }
      await runPgCtl(pgCtl, ['-D', pgDataDir, '-m', 'fast', 'restart']);
      const pgCtxAfterRestart = createPgClient({ connectionString: appUrl, maxPoolSize: 5 });
      cleanups.push(() => pgCtxAfterRestart.close());
      const healthAfterRestart = await pgCtxAfterRestart.checkHealth();
      expect(healthAfterRestart.ok).toBe(true);

      const persistedBiz = await pgCtxAfterRestart.withWorkspace(
        'ws_default',
        async (_txDb, client) => {
          return (await client.query<{ name: string }>('SELECT name FROM "businesses"')).rows;
        }
      );
      expect(persistedBiz.map((b) => b.name)).toEqual(['Velvet Studio Salon']);
    },
    60_000
  );
});
