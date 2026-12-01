import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseContext } from './client';
import type { AppLogger } from '../logging/logger';

export type SelectiveDataCategory =
  | 'businesses_and_leads'
  | 'engagement'
  | 'inbox'
  | 'work_history'
  | 'ai_memory'
  | 'screenshots_and_caches'
  | 'logs';

export interface WorkspaceStorageOverviewDTO {
  databaseSizePretty: string;
  businessesCount: number;
  qualifiedLeadsCount: number;
  conversationsCount: number;
  messagesCount: number;
  workSessionsCount: number;
  reportsCount: number;
  engagementItemsCount: number;
  cacheRowsCount: number;
  logsCount: number;
  screenshotsCount: number;
  screenshotsSizeMb: number;
  lastBackupName: string | null;
  lastBackupAt: string | null;
}

export interface DataManagementHooks {
  stopActiveWork: () => Promise<void>;
  closeBrowsers: () => Promise<void>;
  pauseInboxPoller: () => void;
  clearSecrets?: () => Promise<void>;
  reinitializeDefaults?: () => Promise<void>;
}

function measureDir(dirPath: string): { fileCount: number; totalBytes: number } {
  if (!fs.existsSync(dirPath)) return { fileCount: 0, totalBytes: 0 };
  let fileCount = 0;
  let totalBytes = 0;
  try {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        const sub = measureDir(full);
        fileCount += sub.fileCount;
        totalBytes += sub.totalBytes;
      } else if (entry.isFile()) {
        fileCount += 1;
        totalBytes += fs.statSync(full).size;
      }
    }
  } catch {
    // ignore read permission issues
  }
  return { fileCount, totalBytes };
}

function emptyDirContents(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let removed = 0;
  try {
    for (const entry of fs.readdirSync(dirPath)) {
      const full = path.join(dirPath, entry);
      fs.rmSync(full, { recursive: true, force: true });
      removed += 1;
    }
  } catch {
    // ignore
  }
  return removed;
}

export class DataManagementService {
  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly dataDir: string,
    private readonly backupDir: string,
    private readonly logger: AppLogger,
    private readonly hooks: DataManagementHooks
  ) {}

  async getStorageOverview(): Promise<WorkspaceStorageOverviewDTO> {
    const q = async (sql: string): Promise<number> => {
      try {
        const r = await this.dbCtx.pool.query<{ cnt: string }>(sql);
        return Number(r.rows[0]?.cnt ?? 0);
      } catch {
        return 0;
      }
    };

    const [
      szRes,
      businessesCount,
      qualifiedLeadsCount,
      conversationsCount,
      messagesCount,
      workSessionsCount,
      reportsCount,
      engagementItemsCount,
      searchCache,
      aiCache,
      logsCount,
    ] = await Promise.all([
      this.dbCtx.pool
        .query<{ sz: string }>(`SELECT pg_size_pretty(pg_database_size(current_database())) AS sz`)
        .catch(() => ({ rows: [{ sz: 'N/A' }] })),
      q(`SELECT count(*)::text cnt FROM businesses`),
      q(`SELECT count(*)::text cnt FROM leads WHERE stage='qualified' OR crm_stage='qualified'`),
      q(`SELECT count(*)::text cnt FROM inbox_conversations`),
      q(`SELECT count(*)::text cnt FROM inbox_messages`),
      q(`SELECT count(*)::text cnt FROM daily_work_sessions`),
      q(`SELECT count(*)::text cnt FROM daily_reports`),
      q(`SELECT count(*)::text cnt FROM engagement_queue_items`),
      q(`SELECT count(*)::text cnt FROM search_provider_cache`),
      q(`SELECT count(*)::text cnt FROM ai_request_cache`),
      q(`SELECT count(*)::text cnt FROM activity_logs`),
    ]);

    const shotStats = measureDir(path.join(this.dataDir, 'screenshots'));

    let lastBackupName: string | null = null;
    let lastBackupAt: string | null = null;
    if (fs.existsSync(this.backupDir)) {
      const files = fs
        .readdirSync(this.backupDir)
        .map((name) => {
          const st = fs.statSync(path.join(this.backupDir, name));
          return { name, mtime: st.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime);
      if (files[0]) {
        lastBackupName = files[0].name;
        lastBackupAt = new Date(files[0].mtime).toISOString();
      }
    }

    return {
      databaseSizePretty: szRes.rows[0]?.sz ?? 'N/A',
      businessesCount,
      qualifiedLeadsCount,
      conversationsCount,
      messagesCount,
      workSessionsCount,
      reportsCount,
      engagementItemsCount,
      cacheRowsCount: searchCache + aiCache,
      logsCount,
      screenshotsCount: shotStats.fileCount,
      screenshotsSizeMb: Number((shotStats.totalBytes / (1024 * 1024)).toFixed(2)),
      lastBackupName,
      lastBackupAt,
    };
  }

  async clearTemporaryCaches(): Promise<{ deletedRows: number; deletedFiles: number }> {
    const r1 = await this.dbCtx.pool.query(`DELETE FROM search_provider_cache`).catch(() => ({ rowCount: 0 }));
    const r2 = await this.dbCtx.pool.query(`DELETE FROM ai_request_cache`).catch(() => ({ rowCount: 0 }));
    const deletedFiles = emptyDirContents(path.join(this.dataDir, 'screenshots'));
    return {
      deletedRows: (r1.rowCount ?? 0) + (r2.rowCount ?? 0),
      deletedFiles,
    };
  }

  private async safeStopAll(): Promise<void> {
    this.hooks.pauseInboxPoller();
    await this.hooks.stopActiveWork().catch(() => undefined);
    await this.hooks.closeBrowsers().catch(() => undefined);
  }

  async deleteSelective(
    categories: SelectiveDataCategory[],
    options: { inboxMode?: 'start_fresh' | 'reimport' } = {}
  ): Promise<{ cleared: SelectiveDataCategory[]; inboxSyncBoundary: string | null }> {
    if (categories.length === 0) return { cleared: [], inboxSyncBoundary: null };
    await this.safeStopAll();

    const now = new Date().toISOString();
    let inboxSyncBoundary: string | null = null;
    const client = await this.dbCtx.pool.connect();
    try {
      await client.query('BEGIN');

      if (categories.includes('engagement')) {
        await client.query(`DELETE FROM engagement_queue_items`);
        await client.query(`DELETE FROM engagement_drafts`);
        await client.query(`DELETE FROM engagement_history`);
        await client.query(`DELETE FROM social_posts`);
        await client.query(`DELETE FROM business_relationships`);
        await client.query(`DELETE FROM outreach_records`);
      }

      if (categories.includes('businesses_and_leads')) {
        await client.query(`DELETE FROM session_business_items`);
        await client.query(`DELETE FROM engagement_queue_items`);
        await client.query(`DELETE FROM engagement_drafts`);
        await client.query(`DELETE FROM engagement_history`);
        await client.query(`DELETE FROM business_relationships`);
        await client.query(`DELETE FROM outreach_records`);
        await client.query(`DELETE FROM lead_scores`);
        await client.query(`DELETE FROM website_audits`);
        await client.query(`DELETE FROM social_posts`);
        await client.query(`DELETE FROM social_profiles`);
        await client.query(`DELETE FROM business_contacts`);
        await client.query(`DELETE FROM leads`);
        await client.query(`DELETE FROM businesses`);
      }

      if (categories.includes('inbox')) {
        await client.query(`DELETE FROM inbox_pending_replies`);
        await client.query(`DELETE FROM inbox_messages`);
        await client.query(`DELETE FROM inbox_conversations`);
        await client.query(`DELETE FROM inbox_webhook_events`);
        if ((options.inboxMode ?? 'start_fresh') === 'start_fresh') {
          inboxSyncBoundary = now;
          await client.query(
            `UPDATE communication_preferences SET last_polled_at=$1, updated_at=$1`,
            [now]
          );
        }
      }

      if (categories.includes('work_history')) {
        await client.query(`DELETE FROM session_business_items`);
        await client.query(`DELETE FROM daily_reports`);
        await client.query(`DELETE FROM daily_work_sessions`);
        await client.query(`DELETE FROM task_attempts`);
        await client.query(`DELETE FROM task_checkpoints`);
        await client.query(`DELETE FROM task_queue`);
        await client.query(`DELETE FROM agent_runs`);
        await client.query(`DELETE FROM action_dedupe_ledger`);
      }

      if (categories.includes('ai_memory')) {
        await client.query(`DELETE FROM agent_memory`);
        await client.query(`UPDATE inbox_conversations SET memory_json='{}', updated_at=$1`, [now]);
      }

      if (categories.includes('screenshots_and_caches')) {
        await client.query(`DELETE FROM search_provider_cache`);
        await client.query(`DELETE FROM ai_request_cache`);
      }

      if (categories.includes('logs')) {
        await client.query(`DELETE FROM activity_logs`);
        await client.query(`DELETE FROM reliability_events`);
        await client.query(`DELETE FROM analytics_events`);
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    if (categories.includes('screenshots_and_caches')) {
      emptyDirContents(path.join(this.dataDir, 'screenshots'));
    }

    this.logger.info('system', `Selective workspace cleanup completed: ${categories.join(', ')}`);
    return { cleared: categories, inboxSyncBoundary };
  }

  /**
   * Clears ALL accumulated operational data while 100% preserving:
   * API keys, Zernio/Exa/Tavily/AI connections, IG & TikTok accounts,
   * Playwright browser sessions, Business Knowledge Base, Campaigns, Preferences, and Migrations.
   */
  async clearWorkspaceData(options: {
    inboxMode: 'start_fresh' | 'reimport';
  }): Promise<{ ok: true; inboxSyncBoundary: string | null }> {
    const allCategories: SelectiveDataCategory[] = [
      'engagement',
      'businesses_and_leads',
      'inbox',
      'work_history',
      'ai_memory',
      'screenshots_and_caches',
      'logs',
    ];
    const res = await this.deleteSelective(allCategories, { inboxMode: options.inboxMode });
    this.logger.info('system', `Workspace operational data cleared (connections & credentials preserved; inboxMode=${options.inboxMode}).`);
    return { ok: true, inboxSyncBoundary: res.inboxSyncBoundary };
  }

  /**
   * Destructive Full Factory Reset: removes operational data AND local connections,
   * campaigns, preferences, credentials, and Playwright browser profiles inside dataDir.
   * Requires exact confirmation phrase "RESET SOCIALSCOUT".
   */
  async fullFactoryReset(confirmationPhrase: string): Promise<{ ok: true }> {
    if (confirmationPhrase.trim() !== 'RESET SOCIALSCOUT') {
      throw new Error('Invalid confirmation phrase. Type RESET SOCIALSCOUT to confirm Full Factory Reset.');
    }

    await this.safeStopAll();
    const client = await this.dbCtx.pool.connect();
    try {
      await client.query('BEGIN');
      const tables = [
        'engagement_queue_items',
        'engagement_drafts',
        'engagement_history',
        'business_relationships',
        'outreach_records',
        'session_business_items',
        'lead_scores',
        'website_audits',
        'social_posts',
        'social_profiles',
        'business_contacts',
        'leads',
        'businesses',
        'inbox_pending_replies',
        'inbox_messages',
        'inbox_conversations',
        'inbox_webhook_events',
        'zernio_rate_limit_state',
        'daily_reports',
        'daily_work_sessions',
        'task_attempts',
        'task_checkpoints',
        'task_queue',
        'agent_runs',
        'agent_memory',
        'action_dedupe_ledger',
        'search_provider_cache',
        'ai_request_cache',
        'ai_usage',
        'activity_logs',
        'reliability_events',
        'analytics_events',
        'campaigns',
        'social_accounts',
        'browser_connections',
        'ai_models',
        'ai_connections',
        'search_providers',
        'business_knowledge_base',
        'communication_preferences',
        'settings',
      ];
      for (const t of tables) {
        await client.query(`DELETE FROM ${t}`);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    // Clear encrypted secret store and local Playwright profiles/screenshots
    await this.hooks.clearSecrets?.().catch(() => undefined);
    emptyDirContents(path.join(this.dataDir, 'screenshots'));
    emptyDirContents(path.join(this.dataDir, 'browser-profiles'));
    const secretFile = path.join(this.dataDir, 'os-secrets.json');
    if (fs.existsSync(secretFile)) {
      fs.rmSync(secretFile, { force: true });
    }

    await this.hooks.reinitializeDefaults?.().catch(() => undefined);
    this.logger.warn('system', 'Full Factory Reset completed. All local data, connections, and credentials cleared.');
    return { ok: true };
  }
}
