import { describe, it, expect, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase, type DatabaseContext } from '../src/core/database/client';
import { createAppLogger } from '../src/core/logging/logger';
import { EncryptedFileSecretStore } from '../src/core/security/secret-store';
import { ZernioService } from '../src/core/social/zernio-service';
import { BrowserConnectionService } from '../src/core/social/browser-connection-service';
import { UnifiedInboxService } from '../src/core/social/unified-inbox-service';
import { AIProviderRegistry } from '../src/core/ai/registry';
import { AIRequestCache } from '../src/core/ai/cache';
import { AIUsageTracker } from '../src/core/ai/usage';
import { IntelligenceRouter } from '../src/core/ai/router';
import {
  META_INSTAGRAM_REQUIRED_PERMISSIONS,
  decryptMetaToken,
  encryptMetaToken,
} from '../src/core/social/meta-instagram-client';
import { MetaInstagramService } from '../src/core/social/meta-instagram-service';

const TEST_META_ENV: Record<string, string> = {
  META_APP_ID: '123456789012345',
  META_APP_SECRET: 'test_meta_app_secret_do_not_expose',
  META_INSTAGRAM_LOGIN_CONFIG_ID: '998877665544332',
  META_INSTAGRAM_REDIRECT_URI: 'https://app.socialscout.example/api/auth/meta/instagram/callback',
  META_WEBHOOK_VERIFY_TOKEN: 'verify_tok_socialscout_test',
  META_TOKEN_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  META_GRAPH_API_VERSION: 'v22.0',
  META_INSTAGRAM_WORKSPACE_ID: 'ws_alpha',
};

function signMetaBody(rawBody: string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}

function makeMockFetch(handlers: Record<string, (url: URL, init?: RequestInit) => Response | Promise<Response>>): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(urlStr);
    const method = (init?.method ?? 'GET').toUpperCase();
    const key = `${method} ${url.pathname}`;
    const handler = handlers[key] ?? handlers[url.pathname];
    if (!handler) {
      return new Response(JSON.stringify({ error: { message: `Unhandled mock route: ${key}`, code: 404 } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return handler(url, init);
  }) as typeof fetch;
}

describe('Meta Official Instagram API with Unified Login Migration (Mocked)', () => {
  const tempDirs: string[] = [];
  const dbContexts: DatabaseContext[] = [];

  async function setupDb(): Promise<{ dbCtx: DatabaseContext; tmpDir: string }> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-meta-ig-test-'));
    tempDirs.push(tmpDir);
    const dbCtx = await createDatabase(path.join(tmpDir, 'test.db'));
    dbContexts.push(dbCtx);
    await dbCtx.runMigrations();
    return { dbCtx, tmpDir };
  }

  afterAll(async () => {
    for (const ctx of dbContexts) {
      await ctx.close().catch(() => undefined);
    }
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports Meta setup required when env vars are missing and keeps live Instagram actions disabled', async () => {
    const { dbCtx } = await setupDb();
    const logger = createAppLogger({ db: dbCtx.db, silent: true });
    const svc = new MetaInstagramService(dbCtx, logger, { env: {} });

    const status = await svc.getStatus();
    expect(status.configured).toBe(false);
    expect(status.setupRequired).toBe(true);
    expect(status.missingConfigKeys).toContain('META_APP_ID');
    expect(status.missingConfigKeys).toContain('META_APP_SECRET');
    expect(status.missingConfigKeys).toContain('META_INSTAGRAM_LOGIN_CONFIG_ID');
    expect(status.missingConfigKeys).toContain('META_INSTAGRAM_REDIRECT_URI');
    expect(status.missingConfigKeys).toContain('META_WEBHOOK_VERIFY_TOKEN');
    expect(status.missingConfigKeys).toContain('META_TOKEN_ENCRYPTION_KEY');
    expect(status.requiredPermissions).toEqual([...META_INSTAGRAM_REQUIRED_PERMISSIONS]);
    expect(status.requiredPermissions).not.toContain('ads_management');
    expect(status.requiredPermissions).not.toContain('ads_read');

    await expect(svc.startOAuth()).rejects.toThrow(/Meta setup required/i);
  });

  it('validates single-use OAuth state, encrypts tokens server-side, supports multi-account selection, and enforces workspace isolation', async () => {
    const { dbCtx } = await setupDb();
    const logger = createAppLogger({ db: dbCtx.db, silent: true });

    const rawSystemToken = 'EAAG_MOCK_BUSINESS_INTEGRATION_SYSTEM_USER_TOKEN_SECRET';
    const mockFetch = makeMockFetch({
      'POST /v22.0/oauth/access_token': () =>
        new Response(JSON.stringify({ access_token: rawSystemToken, token_type: 'bearer' }), { status: 200 }),
      'GET /v22.0/debug_token': () =>
        new Response(
          JSON.stringify({
            data: {
              is_valid: true,
              scopes: [...META_INSTAGRAM_REQUIRED_PERMISSIONS],
              granular_scopes: [
                { scope: 'instagram_basic', target_ids: ['17841400001', '17841400002'] },
              ],
            },
          }),
          { status: 200 }
        ),
      'GET /v22.0/me/businesses': () =>
        new Response(JSON.stringify({ data: [{ id: 'biz_999', name: 'JaniduDev Studio Portfolio' }] }), { status: 200 }),
      'GET /v22.0/biz_999/owned_instagram_accounts': () =>
        new Response(
          JSON.stringify({
            data: [
              { id: '17841400001', username: 'janidudevstudio', name: 'JaniduDev Studio', account_type: 'BUSINESS' },
              { id: '17841400002', username: 'janidudev_lab', name: 'JaniduDev Lab', account_type: 'CREATOR' },
            ],
          }),
          { status: 200 }
        ),
      'GET /v22.0/biz_999/client_instagram_accounts': () =>
        new Response(JSON.stringify({ data: [] }), { status: 200 }),
      'POST /v22.0/17841400001/subscribed_apps': () =>
        new Response(JSON.stringify({ success: true }), { status: 200 }),
    });

    const svc = new MetaInstagramService(dbCtx, logger, {
      env: TEST_META_ENV,
      clientOptions: { fetchImpl: mockFetch },
    });

    // 1. Start OAuth -> verify Unified Login URL parameters
    const started = await svc.startOAuth({ workspaceId: 'ws_alpha', userId: 'user_1', openBrowser: false });
    const parsedUrl = new URL(started.authUrl);
    expect(parsedUrl.hostname).toBe('www.facebook.com');
    expect(parsedUrl.searchParams.get('config_id')).toBe(TEST_META_ENV.META_INSTAGRAM_LOGIN_CONFIG_ID);
    expect(parsedUrl.searchParams.get('response_type')).toBe('code');
    expect(parsedUrl.searchParams.get('override_default_response_type')).toBe('true');
    expect(parsedUrl.searchParams.get('state')).toBe(started.state);

    // 2. Wrong workspace or wrong user on callback must fail!
    await expect(
      svc.handleOAuthCallback({ code: 'auth_code_1', state: started.state, workspaceId: 'ws_other', userId: 'user_1' })
    ).rejects.toThrow(/Workspace mismatch/i);

    // 3. Valid callback returns multi-account selection (2 IG professional accounts)
    const cb = await svc.handleOAuthCallback({
      code: 'auth_code_1',
      state: started.state,
      workspaceId: 'ws_alpha',
      userId: 'user_1',
    });
    expect(cb.requiresAccountSelection).toBe(true);
    if (!cb.requiresAccountSelection) throw new Error('Expected selection');
    expect(cb.accounts).toHaveLength(2);

    // 4. Replaying the same OAuth state MUST fail!
    await expect(
      svc.handleOAuthCallback({ code: 'auth_code_1', state: started.state, workspaceId: 'ws_alpha', userId: 'user_1' })
    ).rejects.toThrow(/already been used/i);

    // 5. Cross-workspace account selection MUST fail!
    await expect(
      svc.completeAccountSelection({
        selectionId: cb.selectionId,
        instagramAccountId: '17841400001',
        workspaceId: 'ws_other',
        userId: 'user_1',
      })
    ).rejects.toThrow(/Workspace ownership/i);

    // 6. Complete selection in ws_alpha -> connects @janidudevstudio
    const connected = await svc.completeAccountSelection({
      selectionId: cb.selectionId,
      instagramAccountId: '17841400001',
      workspaceId: 'ws_alpha',
      userId: 'user_1',
    });
    expect(connected.username).toBe('janidudevstudio');
    expect(connected.metaBusinessId).toBe('biz_999');
    expect(connected.webhookSubscribed).toBe(true);
    expect(connected.status).toBe('connected');

    // 7. Ensure raw token & app secret NEVER appear in status DTO and DB token is AES-256-GCM encrypted
    const statusJson = JSON.stringify(await svc.getStatus('ws_alpha'));
    expect(statusJson).not.toContain(rawSystemToken);
    expect(statusJson).not.toContain(TEST_META_ENV.META_APP_SECRET);

    const dbRow = await dbCtx.pool.query<{ encrypted_access_token: string }>(
      `SELECT encrypted_access_token FROM meta_instagram_connections WHERE instagram_account_id = '17841400001'`
    );
    expect(dbRow.rows[0].encrypted_access_token.startsWith('v1:')).toBe(true);
    expect(dbRow.rows[0].encrypted_access_token).not.toContain(rawSystemToken);
    expect(decryptMetaToken(dbRow.rows[0].encrypted_access_token, TEST_META_ENV.META_TOKEN_ENCRYPTION_KEY)).toBe(
      rawSystemToken
    );

    // 8. Workspace isolation on live operations (ws_other cannot access ws_alpha's account)
    await expect(
      svc.verifyConnection({ workspaceId: 'ws_other', instagramAccountId: '17841400001' })
    ).rejects.toThrow(/not found in workspace/i);
  });

  it('verifies Meta webhook signatures against raw body, deduplicates replays, enforces 24h DM window, and reconciles write timeouts', async () => {
    const { dbCtx, tmpDir } = await setupDb();
    const logger = createAppLogger({ db: dbCtx.db, silent: true });
    const secrets = new EncryptedFileSecretStore(tmpDir);
    const zernio = new ZernioService(dbCtx.db, secrets, logger);
    const registry = new AIProviderRegistry(dbCtx.db, secrets, logger);
    const router = new IntelligenceRouter(registry, new AIRequestCache(dbCtx.db), new AIUsageTracker(dbCtx.db), logger);

    let publishCalls = 0;
    const mockFetch = makeMockFetch({
      'POST /v22.0/17841400001/media': () =>
        new Response(JSON.stringify({ id: 'creation_101' }), { status: 200 }),
      'POST /v22.0/17841400001/media_publish': () => {
        publishCalls += 1;
        const abortErr = new Error('The operation was aborted due to timeout');
        abortErr.name = 'AbortError';
        throw abortErr;
      },
      'GET /v22.0/17841400001/media': () =>
        new Response(
          JSON.stringify({
            data: [{ id: 'ig_media_reconciled_99', caption: 'Launching our new studio site!' }],
          }),
          { status: 200 }
        ),
    });

    const svc = new MetaInstagramService(dbCtx, logger, {
      env: TEST_META_ENV,
      clientOptions: { fetchImpl: mockFetch },
    });
    const inbox = new UnifiedInboxService(dbCtx, zernio, router, logger, svc);
    await inbox.initialize();

    const now = new Date().toISOString();
    const enc = encryptMetaToken('mock_tok_1', TEST_META_ENV.META_TOKEN_ENCRYPTION_KEY);
    await dbCtx.pool.query(
      `INSERT INTO meta_instagram_connections (
         id, workspace_id, meta_business_id, instagram_account_id, username, token_group_id,
         encrypted_access_token, granted_permissions_json, status, created_at, updated_at
       ) VALUES ('c1','ws_alpha','biz_999','17841400001','janidudevstudio','grp_1',$1,$2,'connected',$3,$3)`,
      [enc, JSON.stringify([...META_INSTAGRAM_REQUIRED_PERMISSIONS]), now]
    );

    // 1. Webhook GET challenge handshake
    expect(
      svc.verifyWebhookChallenge({
        mode: 'subscribe',
        verifyToken: TEST_META_ENV.META_WEBHOOK_VERIFY_TOKEN,
        challenge: '987654321',
      })
    ).toEqual({ ok: true, challenge: '987654321' });
    expect(
      svc.verifyWebhookChallenge({ mode: 'subscribe', verifyToken: 'wrong', challenge: '987654321' }).ok
    ).toBe(false);

    // 2. Webhook POST signature verification & deduplication
    const webhookPayload = {
      object: 'instagram',
      entry: [
        {
          id: '17841400001',
          messaging: [
            {
              sender: { id: 'customer_ig_55' },
              recipient: { id: '17841400001' },
              timestamp: Date.now(),
              message: { mid: 'mid_unique_001', text: 'Hi! Do you build booking websites?' },
            },
          ],
        },
        {
          id: '17841499999_unauthorized',
          messaging: [
            {
              sender: { id: 'other_user' },
              timestamp: Date.now(),
              message: { mid: 'mid_unauth', text: 'Should be ignored' },
            },
          ],
        },
      ],
    };
    const rawBody = JSON.stringify(webhookPayload);
    const validSig = signMetaBody(rawBody, TEST_META_ENV.META_APP_SECRET);

    // Bad signature rejected
    const badRes = await svc.handleWebhookEvent({
      rawBody,
      signatureHeader: 'sha256=0000000000000000000000000000000000000000000000000000000000000000',
      payload: webhookPayload,
    });
    expect(badRes.accepted).toBe(false);

    // First valid delivery processes 1 authorized message & ignores 1 unauthorized account
    const firstDelivery = await svc.handleWebhookEvent({
      rawBody,
      signatureHeader: validSig,
      payload: webhookPayload,
    });
    expect(firstDelivery).toEqual({
      accepted: true,
      processed: 1,
      duplicates: 0,
      ignoredUnauthorized: 1,
    });

    // Replay of exact same webhook is deduplicated!
    const replayDelivery = await svc.handleWebhookEvent({
      rawBody,
      signatureHeader: validSig,
      payload: webhookPayload,
    });
    expect(replayDelivery.processed).toBe(0);
    expect(replayDelivery.duplicates).toBe(1);

    const msgs = await dbCtx.pool.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM inbox_messages`);
    expect(Number(msgs.rows[0].cnt)).toBe(1);

    // 3. Enforce Meta 24-hour messaging window
    const thirtyHoursAgo = new Date(Date.now() - 30 * 3600 * 1000).toISOString();
    await expect(
      svc.sendDirectMessageReply({
        workspaceId: 'ws_alpha',
        instagramAccountId: '17841400001',
        recipientId: 'customer_ig_55',
        message: 'Following up!',
        lastInboundAt: thirtyHoursAgo,
      })
    ).rejects.toThrow(/24-hour messaging window/i);

    // 4. Write timeout reconciliation prevents duplicate publish!
    const pub = await svc.publishMedia({
      workspaceId: 'ws_alpha',
      instagramAccountId: '17841400001',
      mediaType: 'IMAGE',
      imageUrl: 'https://cdn.example.com/photo.jpg',
      caption: 'Launching our new studio site!',
      idempotencyKey: 'pub_key_1',
    });
    expect(pub).toEqual({ published: true, mediaId: 'ig_media_reconciled_99', reconciled: true });
    // Calling again with same idempotency key returns reconciled result without hitting Meta again
    const pubRetry = await svc.publishMedia({
      workspaceId: 'ws_alpha',
      instagramAccountId: '17841400001',
      mediaType: 'IMAGE',
      imageUrl: 'https://cdn.example.com/photo.jpg',
      caption: 'Launching our new studio site!',
      idempotencyKey: 'pub_key_1',
    });
    expect(pubRetry.reconciled).toBe(true);
    expect(publishCalls).toBe(1);
  });

  it('pauses Instagram jobs on token revocation, cuts over Zernio IG without breaking TikTok, and handles shared-token disconnect safely', async () => {
    const { dbCtx, tmpDir } = await setupDb();
    const logger = createAppLogger({ db: dbCtx.db, silent: true });
    const secrets = new EncryptedFileSecretStore(tmpDir);
    const zernio = new ZernioService(dbCtx.db, secrets, logger);
    const browserConns = new BrowserConnectionService(dbCtx, tmpDir, logger);

    const now = new Date().toISOString();

    // Seed legacy Zernio Instagram + active Zernio TikTok + Instagram & TikTok scheduled jobs
    await dbCtx.pool.query(
      `INSERT INTO social_accounts (id, platform, account_identifier, username, external_provider, connection_health, connection_type, granted_permissions_json, status, supported_operations_json, created_at, updated_at)
       VALUES
         ('sa_ig_legacy', 'instagram', 'zernio_ig_1', 'janidudevstudio', 'zernio', 'reconnection_required', 'zernio_managed', '[]', 'expired', '[]', $1, $1),
         ('sa_tt_active', 'tiktok', 'zernio_tt_1', 'janidu_dev', 'zernio', 'connected', 'zernio_managed', '[]', 'verified', '[]', $1, $1)`,
      [now]
    );
    await dbCtx.pool.query(
      `INSERT INTO scheduled_jobs (id, name, job_type, schedule_type, enabled, payload_json, created_at, updated_at)
       VALUES
         ('job_ig', 'IG Daily Sync', 'instagram.sync', 'recurring', TRUE, '{"platform":"instagram"}', $1, $1),
         ('job_tt', 'TikTok Daily Sync', 'tiktok.sync', 'recurring', TRUE, '{"platform":"tiktok"}', $1, $1)`,
      [now]
    );

    // 1. Zernio rejects Instagram OAuth while TikTok remains untouched; IG Playwright is disabled!
    await expect(zernio.startOAuthConnect({ platform: 'instagram' })).rejects.toThrow(/Meta.*Unified Login/i);
    await expect(browserConns.connectPlatform('instagram')).rejects.toThrow(/removed|Meta/i);

    let revokedPermissionsCount = 0;
    const mockFetch = makeMockFetch({
      'GET /v22.0/debug_token': () =>
        new Response(JSON.stringify({ data: { is_valid: false, scopes: [] } }), { status: 200 }),
      'DELETE /v22.0/17841400001/subscribed_apps': () =>
        new Response(JSON.stringify({ success: true }), { status: 200 }),
      'DELETE /v22.0/17841400002/subscribed_apps': () =>
        new Response(JSON.stringify({ success: true }), { status: 200 }),
      'DELETE /v22.0/me/permissions': () => {
        revokedPermissionsCount += 1;
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      },
    });

    const svc = new MetaInstagramService(dbCtx, logger, {
      env: TEST_META_ENV,
      clientOptions: { fetchImpl: mockFetch },
    });

    // Legacy Zernio Instagram account shows Reconnect with Meta before cutover
    const statusBefore = await svc.getStatus('ws_alpha');
    expect(statusBefore.legacyZernioCutoverRequired).toBe(true);
    expect(statusBefore.legacyZernioUsername).toBe('janidudevstudio');

    // Insert 2 IG accounts sharing ONE Meta System User token_group_id
    const enc = encryptMetaToken('shared_suat_tok', TEST_META_ENV.META_TOKEN_ENCRYPTION_KEY);
    await dbCtx.pool.query(
      `INSERT INTO meta_instagram_connections (
         id, workspace_id, meta_business_id, instagram_account_id, username, token_group_id,
         encrypted_access_token, granted_permissions_json, status, created_at, updated_at
       ) VALUES
         ('c1','ws_alpha','biz_999','17841400001','janidudevstudio','shared_grp',$1,'[]','connected',$2,$2),
         ('c2','ws_alpha','biz_999','17841400002','janidudev_lab','shared_grp',$1,'[]','connected',$2,$2)`,
      [enc, now]
    );

    // 2. Token revocation pauses IG account & IG job ONLY — TikTok job stays enabled!
    const verified = await svc.verifyConnection({ workspaceId: 'ws_alpha', instagramAccountId: '17841400001' });
    expect(verified.status).toBe('revoked');

    const jobsAfter = await dbCtx.pool.query<{ id: string; enabled: boolean }>(
      `SELECT id, enabled FROM scheduled_jobs WHERE id IN ('job_ig', 'job_tt') ORDER BY id`
    );
    expect(jobsAfter.rows.find((j) => j.id === 'job_ig')?.enabled).toBe(false);
    expect(jobsAfter.rows.find((j) => j.id === 'job_tt')?.enabled).toBe(true);

    // 3. Shared-token disconnect: disconnecting account #1 preserves shared token for account #2!
    const disc1 = await svc.disconnectAccount({
      workspaceId: 'ws_alpha',
      instagramAccountId: '17841400001',
      deleteLocalData: true,
    });
    expect(disc1.revokedSharedToken).toBe(false);
    expect(disc1.remainingSharedAccounts).toBe(1);
    expect(revokedPermissionsCount).toBe(0);

    // Disconnecting the LAST account in the shared group revokes System User permissions!
    const disc2 = await svc.disconnectAccount({
      workspaceId: 'ws_alpha',
      instagramAccountId: '17841400002',
      deleteLocalData: true,
    });
    expect(disc2.revokedSharedToken).toBe(true);
    expect(disc2.remainingSharedAccounts).toBe(0);
    expect(revokedPermissionsCount).toBe(1);

    // Confirm TikTok social_account is still 100% intact on Zernio!
    const ttAcc = await dbCtx.pool.query<{ external_provider: string; status: string }>(
      `SELECT external_provider, status FROM social_accounts WHERE id = 'sa_tt_active'`
    );
    expect(ttAcc.rows[0]).toEqual({ external_provider: 'zernio', status: 'verified' });
  });
});
