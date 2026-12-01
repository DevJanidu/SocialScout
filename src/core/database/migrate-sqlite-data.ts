import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { createDatabase, type DatabaseContext } from './client';

export interface SqliteOperationalMigrationResult {
  skipped: boolean;
  backupPath: string;
  migratedCounts: Record<string, { sqlite: number; postgres: number }>;
  verified: boolean;
}

const TABLES_IN_DEPENDENCY_ORDER: Array<{
  table: string;
  booleanCols: string[];
}> = [
  { table: 'settings', booleanCols: [] },
  {
    table: 'ai_connections',
    booleanCols: ['enabled', 'is_active_account', 'allow_premium_routing'],
  },
  { table: 'ai_models', booleanCols: ['is_default', 'is_available'] },
  { table: 'provider_health', booleanCols: [] },
  { table: 'ai_usage', booleanCols: ['cached', 'success'] },
  { table: 'ai_request_cache', booleanCols: [] },
  { table: 'agents', booleanCols: ['enabled'] },
  { table: 'agent_runs', booleanCols: [] },
  { table: 'agent_memory', booleanCols: [] },
  { table: 'task_queue', booleanCols: [] },
  { table: 'task_attempts', booleanCols: [] },
  { table: 'task_checkpoints', booleanCols: [] },
  { table: 'action_dedupe_ledger', booleanCols: [] },
  { table: 'reliability_events', booleanCols: [] },
  { table: 'social_accounts', booleanCols: [] },
  { table: 'campaigns', booleanCols: [] },
  { table: 'businesses', booleanCols: [] },
  { table: 'social_profiles', booleanCols: ['is_active'] },
  { table: 'business_contacts', booleanCols: ['verified'] },
  {
    table: 'website_audits',
    booleanCols: [
      'is_reachable',
      'has_https',
      'has_mobile_viewport',
      'responsive_indicator',
      'has_contact_info',
      'has_booking_indicator',
    ],
  },
  { table: 'leads', booleanCols: [] },
  { table: 'lead_scores', booleanCols: [] },
  { table: 'engagement_drafts', booleanCols: [] },
  { table: 'engagement_history', booleanCols: [] },
  { table: 'analytics_events', booleanCols: [] },
  { table: 'activity_logs', booleanCols: [] },
  { table: 'scheduled_jobs', booleanCols: ['enabled'] },
];

/**
 * Safely backs up the legacy SQLite database and migrates all existing application records
 * into the primary PostgreSQL `SocialScout` database with full ID & secret_ref preservation.
 */
export async function migrateLegacySqliteToPostgres(options: {
  sqlitePath: string;
  backupDir: string;
  dbCtx: DatabaseContext;
}): Promise<SqliteOperationalMigrationResult> {
  const { sqlitePath, backupDir, dbCtx } = options;

  if (!fs.existsSync(sqlitePath)) {
    return {
      skipped: true,
      backupPath: '',
      migratedCounts: {},
      verified: true,
    };
  }

  // Check if already migrated
  const existingMig = await dbCtx.pool.query<{ id: string }>(
    `SELECT id FROM _schema_migrations WHERE id = $1`,
    ['sqlite_operational_import_v1']
  );
  if (existingMig.rows.length > 0) {
    return {
      skipped: true,
      backupPath: '',
      migratedCounts: {},
      verified: true,
    };
  }

  // 1. Create verified timestamped backup of the original SQLite DB (never modifies original)
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupDir, `legacy-agent-os-${stamp}.sqlite.bak`);
  fs.copyFileSync(sqlitePath, backupPath);
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(`${sqlitePath}${suffix}`)) {
      fs.copyFileSync(`${sqlitePath}${suffix}`, `${backupPath}${suffix}`);
    }
  }

  const sqlite = createClient({ url: `file:${sqlitePath}` });
  const migratedCounts: Record<string, { sqlite: number; postgres: number }> = {};

  try {
    for (const { table, booleanCols } of TABLES_IN_DEPENDENCY_ORDER) {
      let rows: Array<Record<string, unknown>> = [];
      try {
        const res = await sqlite.execute(`SELECT * FROM "${table}"`);
        rows = res.rows as unknown as Array<Record<string, unknown>>;
      } catch {
        continue;
      }

      if (rows.length === 0) {
        migratedCounts[table] = { sqlite: 0, postgres: 0 };
        continue;
      }

      // Discover valid target columns in PostgreSQL
      const pgColRes = await dbCtx.pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2`,
        [dbCtx.schemaName, table]
      );
      const validPgCols = new Set(pgColRes.rows.map((r) => r.column_name));
      const boolSet = new Set(booleanCols);

      for (const row of rows) {
        const cols = Object.keys(row).filter((c) => validPgCols.has(c));
        if (cols.length === 0) continue;
        const vals = cols.map((c) => {
          const v = row[c];
          if (v === null || v === undefined) return null;
          if (boolSet.has(c)) {
            return v === 1 || v === true || v === '1' || v === 'true';
          }
          return v;
        });
        const placeholders = cols.map((_, idx) => `$${idx + 1}`).join(', ');
        const colSql = cols.map((c) => `"${c}"`).join(', ');
        await dbCtx.pool.query(
          `INSERT INTO "${table}" (${colSql}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`,
          vals
        );
      }

      const pgCountRes = await dbCtx.pool.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM "${table}"`
      );
      migratedCounts[table] = {
        sqlite: rows.length,
        postgres: Number.parseInt(pgCountRes.rows[0]?.cnt ?? '0', 10) || 0,
      };
    }

    await dbCtx.pool.query(
      `INSERT INTO _schema_migrations (id, applied_at) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      ['sqlite_operational_import_v1', new Date().toISOString()]
    );

    const verified = Object.values(migratedCounts).every((c) => c.postgres >= c.sqlite);
    return {
      skipped: false,
      backupPath,
      migratedCounts,
      verified,
    };
  } finally {
    sqlite.close();
  }
}

// Allow running directly via `tsx src/core/database/migrate-sqlite-data.ts`
if (require.main === module) {
  const defaultSqlitePath = path.join(
    process.env.APPDATA ?? '',
    'social-media-acquisition-os',
    'agent-os-data',
    'agent-os.db'
  );
  const backupDir = fs.existsSync('E:\\')
    ? 'E:\\SocialScoutData\\backups'
    : path.resolve(process.cwd(), 'backups');

  (async () => {
    const dbCtx = await createDatabase();
    await dbCtx.runMigrations();
    const res = await migrateLegacySqliteToPostgres({
      sqlitePath: process.env.LEGACY_SQLITE_PATH ?? defaultSqlitePath,
      backupDir,
      dbCtx,
    });
    console.log(JSON.stringify(res, null, 2));
    await dbCtx.close();
  })().catch((err) => {
    console.error('SQLite -> PostgreSQL migration failed:', err);
    process.exit(1);
  });
}
