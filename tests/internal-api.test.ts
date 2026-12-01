import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { createAppRuntime } from '@core/container';
import { safeRemoveDir } from './helpers';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe('Internal Fastify Service', () => {
  it('serves localhost-only /health and /api/v1/dashboard backed by AppRuntime', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-os-api-test-'));
    cleanups.push(() => safeRemoveDir(dataDir));

    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanups.push(() => rt.shutdown());

    const addr = await rt.internalApi.start(0);
    expect(addr).toBeTruthy();

    const healthRes = await fetch(`${addr}/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { status: string; database: { ok: boolean } };
    expect(healthJson.status).toBe('ok');
    expect(healthJson.database.ok).toBe(true);

    // Unauthorized local probe to /api/v1/* must be rejected with 401
    const unauthRes = await fetch(`${addr}/api/v1/dashboard`);
    expect(unauthRes.status).toBe(401);

    const dashRes = await fetch(`${addr}/api/v1/dashboard`, {
      headers: { Authorization: `Bearer ${rt.internalApi.authToken}` },
    });
    expect(dashRes.status).toBe(200);
    const dashJson = (await dashRes.json()) as { totalAgents: number; databaseHealthy: boolean };
    expect(dashJson.totalAgents).toBe(7);
    expect(dashJson.databaseHealthy).toBe(true);
  });
});
