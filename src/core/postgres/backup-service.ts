import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Pool } from 'pg';
import { resolvePgBinary } from './client';

const execFileAsync = promisify(execFile);

export interface PgBackupResult {
  backupPath: string;
  sizeBytes: number;
  createdAt: string;
  prunedBackups: number;
  integrityVerified: boolean;
}

export interface PgRestoreTestResult {
  ok: boolean;
  testDbName: string;
  restoredTableCount: number;
  verifiedRowCount: number;
  durationMs: number;
  error?: string;
}

/**
 * Automated PostgreSQL backup (`pg_dump -Fc`), retention manager, integrity verifier,
 * and isolated restore-to-test-database verifier.
 * NEVER overwrites the primary database during routine restore verification.
 */
export class PgBackupService {
  constructor(
    private readonly connectionUrl: string,
    private readonly backupDir: string,
    private readonly maxRetainedBackups = 14
  ) {}

  async createBackup(): Promise<PgBackupResult> {
    fs.mkdirSync(this.backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(this.backupDir, `socialscout-pg-${stamp}.dump`);
    const pgDump = resolvePgBinary('pg_dump');

    await execFileAsync(pgDump, [
      '--format=custom',
      '--no-owner',
      '--no-privileges',
      '--file',
      backupPath,
      this.connectionUrl,
    ]);

    const stat = fs.statSync(backupPath);
    const integrityVerified = await this.verifyDumpArchive(backupPath);
    const prunedBackups = this.pruneOldBackups();

    return {
      backupPath,
      sizeBytes: stat.size,
      createdAt: new Date().toISOString(),
      prunedBackups,
      integrityVerified,
    };
  }

  async verifyDumpArchive(backupPath: string): Promise<boolean> {
    if (!fs.existsSync(backupPath)) return false;
    const pgRestore = resolvePgBinary('pg_restore');
    try {
      const { stdout } = await execFileAsync(pgRestore, ['--list', backupPath]);
      return stdout.includes('TABLE DATA') || stdout.includes('TABLE public');
    } catch {
      return false;
    }
  }

  /**
   * Restores a backup dump into a brand-new temporary test database, verifies schema
   * and row counts, and drops the temporary test database cleanly.
   * Never touches the primary production database.
   */
  async verifyRestoreInSeparateTestDb(
    backupPath: string,
    adminBaseUrl: string
  ): Promise<PgRestoreTestResult> {
    const start = Date.now();
    const testDbName = `socialscout_restore_test_${Date.now()}`;
    const adminPool = new Pool({ connectionString: adminBaseUrl, max: 2 });

    try {
      await adminPool.query(`CREATE DATABASE "${testDbName}"`);

      const testUrl = new URL(adminBaseUrl);
      testUrl.pathname = `/${testDbName}`;
      const pgRestore = resolvePgBinary('pg_restore');

      await execFileAsync(pgRestore, [
        '--no-owner',
        '--no-privileges',
        '--dbname',
        testUrl.toString(),
        backupPath,
      ]);

      const testPool = new Pool({ connectionString: testUrl.toString(), max: 2 });
      try {
        const tablesRes = await testPool.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM information_schema.tables WHERE table_schema = 'public'"
        );
        const wsRes = await testPool.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM "workspaces"'
        );
        return {
          ok: true,
          testDbName,
          restoredTableCount: Number(tablesRes.rows[0]?.count ?? 0),
          verifiedRowCount: Number(wsRes.rows[0]?.count ?? 0),
          durationMs: Date.now() - start,
        };
      } finally {
        await testPool.end();
      }
    } catch (err) {
      return {
        ok: false,
        testDbName,
        restoredTableCount: 0,
        verifiedRowCount: 0,
        durationMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      await adminPool
        .query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [testDbName]
        )
        .catch(() => undefined);
      await adminPool.query(`DROP DATABASE IF EXISTS "${testDbName}"`).catch(() => undefined);
      await adminPool.end();
    }
  }

  listBackups(): Array<{ path: string; sizeBytes: number; mtimeIso: string }> {
    if (!fs.existsSync(this.backupDir)) return [];
    return fs
      .readdirSync(this.backupDir)
      .filter((f) => f.endsWith('.dump'))
      .map((f) => {
        const full = path.join(this.backupDir, f);
        const st = fs.statSync(full);
        return { path: full, sizeBytes: st.size, mtimeIso: st.mtime.toISOString() };
      })
      .sort((a, b) => b.mtimeIso.localeCompare(a.mtimeIso));
  }

  private pruneOldBackups(): number {
    const all = this.listBackups();
    let pruned = 0;
    for (const old of all.slice(this.maxRetainedBackups)) {
      try {
        fs.unlinkSync(old.path);
        pruned += 1;
      } catch {
        // ignore deletion failure
      }
    }
    return pruned;
  }
}
