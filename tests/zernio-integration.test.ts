import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { createAppRuntime, type AppRuntime } from '../src/core/container';
import { safeRemoveDir } from './helpers';

const cleanupDirs: string[] = [];
const cleanupRuntimes: AppRuntime[] = [];
const cleanupServers: http.Server[] = [];

// Minimal valid 1x1 PNG buffer for testing safe avatar data-URL caching
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  cleanupDirs.push(dir);
  return dir;
}

async function startMockZernioServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ rootUrl: string; apiUrl: string; server: http.Server }> {
  const server = http.createServer(handler);
  cleanupServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock Zernio server');
  const rootUrl = `http://127.0.0.1:${addr.port}`;
  return { rootUrl, apiUrl: `${rootUrl}/api/v1`, server };
}

afterEach(async () => {
  while (cleanupRuntimes.length > 0) {
    const rt = cleanupRuntimes.pop()!;
    await rt.shutdown().catch(() => {});
  }
  while (cleanupServers.length > 0) {
    const srv = cleanupServers.pop()!;
    srv.closeAllConnections?.();
    await new Promise<void>((r) => srv.close(() => r()));
  }
  while (cleanupDirs.length > 0) {
    await safeRemoveDir(cleanupDirs.pop()!);
  }
});

describe('Phase 2.1 — Zernio Connection, Health Endpoint & Avatar Caching (Read-Only)', () => {
  it('verifies GET /v1/accounts/{id}/health, prevents false TikTok expiring-soon on 24h tokens, caches avatars as data URLs, maps real capabilities, and handles genuine errors', async () => {
    const dir = createTempDir('zernio-health-e2e');
    const VALID_KEY = 'zernio_live_test_secret_987654321';
    const requestLog: Array<{ method: string; url: string }> = [];
    let tiktokHealthMode: 'healthy_24h' | 'expired' | 'missing_perms' = 'healthy_24h';
    let mockRoot = '';

    const mock = await startMockZernioServer((req, res) => {
      requestLog.push({ method: req.method || 'GET', url: req.url || '' });
      const u = new URL(req.url || '/', 'http://127.0.0.1');

      if (u.pathname === '/avatars/ig.png') {
        res.setHeader('Content-Type', 'image/png');
        res.end(TINY_PNG);
        return;
      }
      if (u.pathname === '/avatars/broken.png') {
        res.statusCode = 404;
        res.end('Not found');
        return;
      }

      if (req.headers.authorization !== `Bearer ${VALID_KEY}`) {
        res.statusCode = 401;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: { message: 'Invalid Zernio API key' } }));
        return;
      }

      if (u.pathname === '/api/v1/profiles') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            profiles: [
              {
                _id: 'prof_default_01',
                name: 'SocialScout Brand',
                isDefault: true,
              },
            ],
          })
        );
        return;
      }

      if (u.pathname === '/api/v1/accounts') {
        const in24h = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
        const in45d = new Date(Date.now() + 45 * 86400 * 1000).toISOString();
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            accounts: [
              {
                _id: 'acc_ig_01',
                profileId: 'prof_default_01',
                platform: 'instagram',
                username: 'janidudevstudio',
                displayName: 'JaniduDev Studio',
                profilePicture: `${mockRoot}/avatars/ig.png`,
                isActive: true,
                tokenExpiresAt: in45d,
                permissions: ['instagram_basic', 'instagram_content_publish'],
              },
              {
                _id: 'acc_tt_01',
                profileId: 'prof_default_01',
                platform: 'tiktok',
                username: 'janidu_dev',
                displayName: 'Janidu Dev',
                // Broken CDN URL -> should fall back to null (platform logo), never broken <img>
                profilePicture: `${mockRoot}/avatars/broken.png`,
                isActive: true,
                // TikTok 24h access token (auto-refreshed by Zernio!)
                tokenExpiresAt: in24h,
                permissions: ['user.info.basic', 'video.publish'],
              },
            ],
          })
        );
        return;
      }

      if (u.pathname === '/api/v1/accounts/acc_ig_01/health') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            status: 'healthy',
            tokenStatus: { valid: true, expiresIn: 3888000, needsRefresh: false },
            permissions: { canPost: true, canFetchAnalytics: true, missingRequired: [] },
            issues: [],
            recommendations: [],
          })
        );
        return;
      }

      if (u.pathname === '/api/v1/accounts/acc_tt_01/health') {
        res.setHeader('Content-Type', 'application/json');
        if (tiktokHealthMode === 'healthy_24h') {
          res.end(
            JSON.stringify({
              status: 'healthy',
              tokenStatus: {
                valid: true,
                expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
                expiresIn: 86400,
                needsRefresh: false,
              },
              permissions: { canPost: true, canFetchAnalytics: false, missingRequired: [] },
              issues: [],
              recommendations: [],
            })
          );
          return;
        }
        if (tiktokHealthMode === 'missing_perms') {
          res.end(
            JSON.stringify({
              status: 'warning',
              tokenStatus: { valid: true, needsRefresh: false },
              permissions: { canPost: false, canFetchAnalytics: true, missingRequired: ['video.publish'] },
              issues: ['Missing video.publish scope'],
              recommendations: ['Reconnect TikTok to grant publishing scope'],
            })
          );
          return;
        }
        res.end(
          JSON.stringify({
            status: 'error',
            tokenStatus: { valid: false, needsRefresh: true },
            permissions: { canPost: false, canFetchAnalytics: false, missingRequired: [] },
            issues: ['TikTok refresh token expired'],
            recommendations: ['Reconnect your TikTok account via OAuth'],
          })
        );
        return;
      }

      if (u.pathname.startsWith('/api/v1/connect/')) {
        const platform = u.pathname.split('/').pop();
        const profileId = u.searchParams.get('profileId');
        const reconnect = u.searchParams.get('reconnectAccountId');
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            authUrl: `https://zernio.com/oauth/redirect/${platform}?profileId=${profileId}${
              reconnect ? `&reconnect=${reconnect}` : ''
            }`,
          })
        );
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: { message: 'Not found' } }));
    });
    mockRoot = mock.rootUrl;

    const openedUrls: string[] = [];
    const rt = await createAppRuntime({
      dataDir: dir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      zernioApiBaseUrl: mock.apiUrl,
      openExternalUrl: async (url) => {
        openedUrls.push(url);
      },
    });

    // 1. Reject invalid API key
    await expect(rt.zernio.connect('zernio_invalid_key')).rejects.toThrow(/401|Invalid Zernio API key/i);
    expect((await rt.zernio.getStatus()).connected).toBe(false);

    // 2. Connect valid key -> calls GET /v1/accounts/{id}/health for IG & TikTok!
    const connected = await rt.zernio.connect(VALID_KEY);
    expect(connected.connected).toBe(true);
    expect(JSON.stringify(connected)).not.toContain(VALID_KEY);

    const socialList = await rt.socialAccounts.list();
    const ig = socialList.find((a) => a.platform === 'instagram');
    const tt = socialList.find((a) => a.platform === 'tiktok');

    // Instagram avatar cached as data:image/png;base64,... (works under strict CSP!)
    expect(ig?.profilePictureUrl?.startsWith('data:image/png;base64,')).toBe(true);
    expect(ig?.connectionHealth).toBe('connected');
    expect(ig?.healthDetails?.canPost).toBe(true);
    expect(ig?.healthDetails?.canFetchAnalytics).toBe(true);
    expect(ig?.supportedOperations.find((o) => o.operation === 'Publish content')?.support).toBe('supported');

    // TikTok 24h access token with healthy Zernio status MUST be 'connected' (NEVER false 'expiring_soon'!)
    expect(tt?.profilePictureUrl).toBeNull(); // Broken 404 avatar gracefully falls back to null (platform icon)!
    expect(tt?.connectionHealth).toBe('connected');
    expect(tt?.status).toBe('verified');
    expect(tt?.healthDetails?.canPost).toBe(true);
    expect(tt?.healthDetails?.canFetchAnalytics).toBe(false);
    expect(tt?.supportedOperations.find((o) => o.operation === 'Retrieve account analytics')?.support).toBe(
      'authorization_required'
    );

    // 3. Missing permissions detected accurately
    tiktokHealthMode = 'missing_perms';
    await rt.zernio.refresh();
    const ttMissing = (await rt.socialAccounts.list()).find((a) => a.platform === 'tiktok');
    expect(ttMissing?.connectionHealth).toBe('missing_permissions');
    expect(ttMissing?.healthDetails?.missingPermissions).toContain('video.publish');

    // 4. Genuine expired/invalid token -> reconnection_required with issues & recommendations
    tiktokHealthMode = 'expired';
    await rt.zernio.refresh();
    const ttExpired = (await rt.socialAccounts.list()).find((a) => a.platform === 'tiktok');
    expect(ttExpired?.connectionHealth).toBe('reconnection_required');
    expect(ttExpired?.status).toBe('expired');
    expect(ttExpired?.healthDetails?.issues).toContain('TikTok refresh token expired');

    // 5. OAuth reconnect URL works cleanly
    const oauthReconnect = await rt.zernio.startOAuthConnect({
      platform: 'tiktok',
      reconnectAccountId: 'acc_tt_01',
    });
    expect(oauthReconnect.authUrl).toContain('reconnect=acc_tt_01');
    expect(openedUrls).toContain(oauthReconnect.authUrl);

    // 6. Restart persistence & clean disconnect
    await rt.shutdown();
    const rt2 = await createAppRuntime({
      dataDir: dir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      zernioApiBaseUrl: mock.apiUrl,
    });
    cleanupRuntimes.push(rt2);
    expect((await rt2.zernio.getStatus()).connected).toBe(true);
    await rt2.zernio.disconnect();
    expect((await rt2.zernio.getStatus()).connected).toBe(false);

    // 7. Strictly read-only HTTP (GET only, zero /posts!)
    expect(requestLog.every((r) => r.method === 'GET')).toBe(true);
    expect(requestLog.some((r) => r.url.includes('/accounts/acc_tt_01/health'))).toBe(true);
    expect(requestLog.some((r) => r.url.includes('/posts'))).toBe(false);
  }, 20_000);
});
