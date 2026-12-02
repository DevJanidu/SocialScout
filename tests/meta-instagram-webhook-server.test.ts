import { describe, it, expect, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppRuntime, type AppRuntime } from '../src/core/container';

const cleanupDirs: string[] = [];
const runtimes: AppRuntime[] = [];

afterAll(async () => {
  for (const rt of runtimes) {
    await rt.shutdown().catch(() => undefined);
  }
  for (const dir of cleanupDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function signPayload(rawBody: string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}

describe('SocialScout Meta Instagram HTTP Webhook & OAuth Integration Server', () => {
  it('binds a stable local port, serves /health, verifies /api/webhooks/instagram, rejects bad signatures, processes valid events, exposes OAuth callback, and blocks internal APIs over tunnel', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-meta-http-'));
    cleanupDirs.push(tmpDir);

    const testPort = 47891;
    const appSecret = 'meta_test_app_secret_998877';

    const runtime = await createAppRuntime({
      dataDir: tmpDir,
      silentLogs: true,
      startInternalApi: false,
      enableWatchdog: false,
      autoStartOrchestrator: false,
      seedDefaultCampaign: false,
      migrateLegacySqlite: false,
    });
    runtimes.push(runtime);

    // Start integration server on fixed testPort
    const addr1 = await runtime.internalApi.start(testPort);
    expect(addr1).toBe(`http://127.0.0.1:${testPort}`);
    expect(runtime.internalApi.port).toBe(testPort);

    // Verify stable port across restart
    const addr2 = await runtime.internalApi.restart(testPort);
    expect(addr2).toBe(`http://127.0.0.1:${testPort}`);

    // Configure Meta settings via encrypted SecretStore + SettingsService (never exposes secrets)
    const generated = await runtime.metaInstagram.generateWebhookVerifyToken();
    expect(generated.verifyToken).toMatch(/^ss_meta_/);

    const view = await runtime.metaInstagram.saveSettings({
      appId: '2259147478337140',
      appSecret,
      loginConfigId: '1207944735322378',
      publicHostname: 'socialscout.janidudev.com',
      localServerPort: testPort,
    });
    expect(view.appId).toBe('2259147478337140');
    expect(view.hasAppSecret).toBe(true);
    expect(view.hasWebhookVerifyToken).toBe(true);
    expect(view.redirectUri).toBe('https://socialscout.janidudev.com/api/auth/meta/instagram/callback');
    expect(view.webhookCallbackUrl).toBe('https://socialscout.janidudev.com/api/webhooks/instagram');
    expect(JSON.stringify(view)).not.toContain(appSecret);
    expect(JSON.stringify(view)).not.toContain(generated.verifyToken);

    const baseUrl = `http://127.0.0.1:${testPort}`;

    // 1. GET /health returns minimal HTTP 200 without leaking secrets or DB internals
    const healthRes = await fetch(`${baseUrl}/health`, {
      headers: { 'cf-connecting-ip': '203.0.113.10' },
    });
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as Record<string, unknown>;
    expect(healthBody.status).toBe('ok');
    expect(healthBody.service).toBe('socialscout-integration');
    expect(healthBody.database).toBeUndefined();
    expect(JSON.stringify(healthBody)).not.toContain(appSecret);

    // 2. GET /api/webhooks/instagram with correct verify token returns HTTP 200 + exact plain-text challenge
    const challenge = 'meta_challenge_exact_987654321';
    const okVerifyRes = await fetch(
      `${baseUrl}/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(generated.verifyToken)}&hub.challenge=${encodeURIComponent(challenge)}`,
      { headers: { 'cf-connecting-ip': '173.252.87.10' } }
    );
    expect(okVerifyRes.status).toBe(200);
    expect(okVerifyRes.headers.get('content-type')).toContain('text/plain');
    expect(await okVerifyRes.text()).toBe(challenge);

    // 3. GET /api/webhooks/instagram with wrong verify token returns HTTP 403
    const badVerifyRes = await fetch(
      `${baseUrl}/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=wrong_token&hub.challenge=${encodeURIComponent(challenge)}`
    );
    expect(badVerifyRes.status).toBe(403);

    // 4. POST /api/webhooks/instagram rejects invalid X-Hub-Signature-256 with HTTP 403
    const dmPayloadObj = {
      object: 'instagram',
      entry: [
        {
          id: 'ig_connected_999',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'customer_igsid_1' },
              recipient: { id: 'ig_connected_999' },
              timestamp: Date.now(),
              message: { mid: 'mid.live_http_test_1', text: 'Hi, do you build salon websites?' },
            },
          ],
        },
      ],
    };
    const rawBody = JSON.stringify(dmPayloadObj);

    const badSigRes = await fetch(`${baseUrl}/api/webhooks/instagram`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64),
      },
      body: rawBody,
    });
    expect(badSigRes.status).toBe(403);

    // Seed a connected IG account so the signed webhook event is accepted & persisted
    const nowIso = new Date().toISOString();
    await runtime.dbCtx.pool.query(
      `INSERT INTO meta_instagram_connections (
         id, workspace_id, meta_business_id, instagram_account_id, username, account_type,
         token_group_id, encrypted_access_token, granted_permissions_json, missing_permissions_json,
         webhook_subscribed, status, created_at, updated_at
       ) VALUES ('conn_http_1','default','biz_1','ig_connected_999','socialscout_demo','business','tg_1','v1:00:00:00','[]','[]',TRUE,'connected',$1,$1)`,
      [nowIso]
    );

    // 5. POST /api/webhooks/instagram with valid signature returns HTTP 200 and processes event
    const validSig = signPayload(rawBody, appSecret);
    const validPostRes = await fetch(`${baseUrl}/api/webhooks/instagram`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': validSig,
        'cf-connecting-ip': '173.252.87.10',
      },
      body: rawBody,
    });
    expect(validPostRes.status).toBe(200);
    const postJson = (await validPostRes.json()) as { ok: boolean; processed: number; duplicates: number };
    expect(postJson.ok).toBe(true);
    expect(postJson.processed).toBe(1);
    expect(postJson.duplicates).toBe(0);

    // Replay of the exact same webhook event is deduplicated
    const replayRes = await fetch(`${baseUrl}/api/webhooks/instagram`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': validSig,
      },
      body: rawBody,
    });
    expect(replayRes.status).toBe(200);
    const replayJson = (await replayRes.json()) as { ok: boolean; processed: number; duplicates: number };
    expect(replayJson.processed).toBe(0);
    expect(replayJson.duplicates).toBe(1);

    // 6. OAuth callback route exists (returns 400 HTML on invalid state, NOT 404)
    const oauthRes = await fetch(`${baseUrl}/api/auth/meta/instagram/callback?code=fake&state=invalid_state`, {
      headers: { 'cf-connecting-ip': '203.0.113.10' },
    });
    expect(oauthRes.status).toBe(400);
    const oauthHtml = await oauthRes.text();
    expect(oauthHtml).toContain('Instagram Connection Error');

    // 7. Internal API routes are strictly blocked when tunneled via Cloudflare
    const tunneledInternal = await fetch(`${baseUrl}/api/v1/dashboard`, {
      headers: {
        'cf-connecting-ip': '203.0.113.10',
        Authorization: `Bearer ${runtime.internalApi.authToken}`,
      },
    });
    expect(tunneledInternal.status).toBe(403);

    // 8. Built-in testLocalServer() passes all 3 checks
    const selfTest = await runtime.metaInstagram.testLocalServer();
    expect(selfTest.ok).toBe(true);
    expect(selfTest.checks.every((c) => c.ok)).toBe(true);
  });
});
