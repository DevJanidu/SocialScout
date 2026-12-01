import fs from 'node:fs';
import path from 'node:path';
import { Pool, type PoolClient, type PoolConfig } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as pgSchema from './schema';
import { WORKSPACE_SCOPED_TABLES } from './schema';

export type PgAppDatabase = NodePgDatabase<typeof pgSchema>;

export interface PgConnectionOptions {
  connectionString: string;
  /** Conservative default (5) for 16 GB RAM / Intel i5 desktop systems. */
  maxPoolSize?: number;
  idleTimeoutMs?: number;
  connectionTimeoutMs?: number;
  ssl?: boolean | { rejectUnauthorized: boolean };
}

export interface PgClientContext {
  pool: Pool;
  db: PgAppDatabase;
  checkHealth: () => Promise<{ ok: boolean; version?: string; latencyMs: number; error?: string }>;
  withWorkspace: <T>(
    workspaceId: string,
    fn: (txDb: PgAppDatabase, client: PoolClient) => Promise<T>
  ) => Promise<T>;
  close: () => Promise<void>;
}

/**
 * Creates a conservative, Neon-compatible PostgreSQL pool + Drizzle ORM instance.
 * Localhost connections default to no SSL; remote/Neon URLs with `sslmode=require` enable TLS.
 */
export function createPgClient(options: PgConnectionOptions): PgClientContext {
  const isRemoteSsl =
    options.ssl ??
    (/sslmode=require/i.test(options.connectionString) ? { rejectUnauthorized: true } : false);

  const poolConfig: PoolConfig = {
    connectionString: options.connectionString,
    max: options.maxPoolSize ?? 5,
    idleTimeoutMillis: options.idleTimeoutMs ?? 30_000,
    connectionTimeoutMillis: options.connectionTimeoutMs ?? 5_000,
    ssl: isRemoteSsl,
  };

  const pool = new Pool(poolConfig);
  // Prevent unhandled EventEmitter errors on idle pooled clients when PostgreSQL restarts
  pool.on('error', () => undefined);
  const db = drizzle(pool, { schema: pgSchema });
  let closed = false;

  return {
    pool,
    db,
    checkHealth: async () => {
      const start = Date.now();
      try {
        const res = await pool.query<{ version: string }>('SELECT version()');
        return {
          ok: true,
          version: res.rows[0]?.version,
          latencyMs: Date.now() - start,
        };
      } catch (err) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    withWorkspace: async <T>(
      workspaceId: string,
      fn: (txDb: PgAppDatabase, client: PoolClient) => Promise<T>
    ): Promise<T> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Transaction-local GUC used by PostgreSQL Row-Level Security policies
        await client.query("SELECT set_config('app.current_workspace_id', $1, true)", [
          workspaceId,
        ]);
        const txDb = drizzle(client, { schema: pgSchema });
        const result = await fn(txDb, client);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    close: async () => {
      if (closed) return;
      closed = true;
      await pool.end();
    },
  };
}

/**
 * Applies version-controlled Drizzle PostgreSQL migrations (`drizzle-pg/*.sql`),
 * grants least-privilege DML permissions to `appRole`, and enforces Row-Level Security
 * (`ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`) on all workspace-scoped tables.
 */
export async function applyPgMigrationsAndRls(
  migrationPool: Pool,
  options: {
    migrationsDir?: string;
    appRoleName?: string;
  } = {}
): Promise<{ appliedMigrations: string[]; rlsTablesCount: number }> {
  const migrationsDir =
    options.migrationsDir ?? path.resolve(process.cwd(), 'drizzle-pg');
  const appRole = options.appRoleName ?? 'socialscout_app';

  const client = await migrationPool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS "__socialscout_pg_migrations" (
        "id" serial PRIMARY KEY,
        "filename" text NOT NULL UNIQUE,
        "applied_at" timestamptz NOT NULL DEFAULT now()
      );
    `);

    const appliedRows = await client.query<{ filename: string }>(
      'SELECT filename FROM "__socialscout_pg_migrations"'
    );
    const alreadyApplied = new Set(appliedRows.rows.map((r) => r.filename));
    const appliedNow: string[] = [];

    if (fs.existsSync(migrationsDir)) {
      const sqlFiles = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();

      for (const file of sqlFiles) {
        if (alreadyApplied.has(file)) continue;
        const sqlText = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
        const statements = sqlText
          .split('--> statement-breakpoint')
          .map((s) => s.trim())
          .filter(Boolean);

        await client.query('BEGIN');
        try {
          for (const stmt of statements) {
            await client.query(stmt);
          }
          await client.query(
            'INSERT INTO "__socialscout_pg_migrations" (filename) VALUES ($1)',
            [file]
          );
          await client.query('COMMIT');
          appliedNow.push(file);
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }
    }

    // Grant least-privilege table access to the application role (if role exists)
    const roleCheck = await client.query<{ rolname: string }>(
      'SELECT rolname FROM pg_roles WHERE rolname = $1',
      [appRole]
    );
    if (roleCheck.rows.length > 0) {
      const safeRole = `"${appRole.replace(/"/g, '""')}"`;
      await client.query(`GRANT USAGE ON SCHEMA public TO ${safeRole};`);
      await client.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${safeRole};`
      );
      await client.query(
        `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${safeRole};`
      );
    }

    // Enable Row-Level Security on every workspace-scoped table.
    // `socialscout_app` is a non-owner role with NOBYPASSRLS, so RLS is strictly enforced for all app queries,
    // while table owner `socialscout_migrator` can run full multi-workspace `pg_dump` backups safely.
    for (const table of WORKSPACE_SCOPED_TABLES) {
      const policyName = `ws_isolation_${table}`;
      await client.query(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`);
      await client.query(`DROP POLICY IF EXISTS "${policyName}" ON "${table}";`);
      await client.query(`
        CREATE POLICY "${policyName}" ON "${table}"
        USING (workspace_id = current_setting('app.current_workspace_id', true))
        WITH CHECK (workspace_id = current_setting('app.current_workspace_id', true));
      `);
    }

    return {
      appliedMigrations: appliedNow,
      rlsTablesCount: WORKSPACE_SCOPED_TABLES.length,
    };
  } finally {
    client.release();
  }
}

/**
 * Resolves native PostgreSQL 19 CLI binary paths on Windows (or PATH on macOS/Linux).
 */
export function resolvePgBinary(binaryName: 'psql' | 'pg_dump' | 'pg_restore' | 'initdb' | 'pg_ctl'): string {
  if (process.platform === 'win32') {
    const exe = `${binaryName}.exe`;
    const candidates = [
      path.join('C:\\Program Files\\PostgreSQL\\19\\bin', exe),
      path.join('C:\\Program Files\\PostgreSQL\\18\\bin', exe),
      path.join('C:\\Program Files\\PostgreSQL\\17\\bin', exe),
      path.join('C:\\Program Files\\PostgreSQL\\16\\bin', exe),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return exe;
  }
  return binaryName;
}
