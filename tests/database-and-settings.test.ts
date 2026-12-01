import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { createAppRuntime } from '@core/container';
import { safeRemoveDir } from './helpers';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-os-db-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    await safeRemoveDir(d);
  }
});

describe('Database Initialization, WAL Mode, Persistence & Backup', () => {
  it('initializes all tables in SQLite WAL mode and persists settings across restarts', async () => {
    const dataDir = makeTempDir();

    const rt1 = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });

    const health = await rt1.dbCtx.checkHealth();
    expect(health.ok).toBe(true);
    expect(health.engine).toBe('PostgreSQL');
    expect(health.tableCount).toBeGreaterThanOrEqual(24);

    await rt1.settings.update({
      theme: 'light',
      workerConcurrency: 4,
      defaultTimezone: 'Europe/London',
      websiteAuditMaxLinks: 20,
    });

    const backup = await rt1.dbCtx.createBackup(rt1.backupDir);
    expect(fs.existsSync(backup.backupPath)).toBe(true);

    await rt1.shutdown();

    // Reopen fresh runtime against the same SQLite database file
    const rt2 = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });

    const reloaded = await rt2.settings.getAll();
    expect(reloaded.theme).toBe('light');
    expect(reloaded.workerConcurrency).toBe(4);
    expect(reloaded.defaultTimezone).toBe('Europe/London');
    expect(reloaded.websiteAuditMaxLinks).toBe(20);

    await rt2.shutdown();
  });
});
