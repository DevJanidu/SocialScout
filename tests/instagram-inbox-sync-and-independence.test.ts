import { describe, it, expect, afterAll, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase, type DatabaseContext } from '../src/core/database/client';
import { createAppLogger } from '../src/core/logging/logger';
import { EncryptedFileSecretStore } from '../src/core/security/secret-store';
import { AIProviderRegistry } from '../src/core/ai/registry';
import { AIRequestCache } from '../src/core/ai/cache';
import { AIUsageTracker } from '../src/core/ai/usage';
import { IntelligenceRouter } from '../src/core/ai/router';
import { SettingsService } from '../src/core/settings/settings-service';
import { ZernioService } from '../src/core/social/zernio-service';
import { MetaInstagramService } from '../src/core/social/meta-instagram-service';
import { UnifiedInboxService } from '../src/core/social/unified-inbox-service';
import { encryptMetaToken } from '../src/core/social/meta-instagram-client';

const cleanup: Array<{ dbCtx?: DatabaseContext; dir: string }> = [];

afterAll(async () => {
  for (const item of cleanup) {
    await item.dbCtx?.close().catch(() => undefined);
    fs.rmSync(item.dir, { recursive: true, force: true });
  }
});

const TEST_ENV: Record<string, string> = {
  META_APP_ID: '2259147478337140',
  META_APP_SECRET: '0123456789abcdef0123456789abcdef',
  META_CONFIG_ID: '1207944735322378',
  META_REDIRECT_URI: 'https://socialscout.janidudev.com/api/auth/meta/instagram/callback',
  META_WEBHOOK_VERIFY_TOKEN: 'verify_tok_sync_test',
  META_TOKEN_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  META_API_VERSION: 'v22.0',
  META_INSTAGRAM_WORKSPACE_ID: 'ws_sync',
};

function sign(raw: string): string {
  return `sha256=${crypto.createHmac('sha256', TEST_ENV.META_APP_SECRET).update(raw, 'utf8').digest('hex')}`;
}

describe('Instagram Paginated History Sync, Retryable Webhooks & Feature Independence', () => {
  it('stops retrying Graph calls at the app limit until Meta’s Retry-After has elapsed', async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [{
        workspace_id: 'ws_sync',
        instagram_account_id: 'ig_selected',
        status: 'connected',
        encrypted_access_token: encryptMetaToken('test-token', TEST_ENV.META_TOKEN_ENCRYPTION_KEY),
      }],
    });
    const dbCtx = { pool: { query } } as unknown as DatabaseContext;
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ data: [] }));
    fetchImpl.mockResolvedValueOnce(Response.json({ error: { code: 4, message: 'Application request limit reached' } }, {
      status: 403,
      headers: { 'Retry-After': '600' },
    }));
    const service = new MetaInstagramService(dbCtx, createAppLogger({ silent: true }), {
      env: TEST_ENV,
      clientOptions: { fetchImpl },
    });

    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const limited = await service.inspectUpstreamWebhookState('ig_selected');
      expect(limited.appSubscriptionsError).toBe('Application request limit reached');
      expect(fetchImpl).toHaveBeenCalledTimes(1);

      clock.mockReturnValue(now + 5 * 60_000);
      await expect(service.fetchInboxSnapshot({ instagramAccountId: 'ig_selected' })).rejects.toMatchObject({ metaCode: 4 });
      expect(fetchImpl).toHaveBeenCalledTimes(1);

      clock.mockReturnValue(now + 10 * 60_000);
      await expect(service.fetchInboxSnapshot({ instagramAccountId: 'ig_selected' })).resolves.toMatchObject({ conversations: [] });
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    } finally {
      clock.mockRestore();
    }
  });

  it('checks the selected account and distinguishes an unavailable inbox from an empty Meta response', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const dbCtx = { pool: { query } } as unknown as DatabaseContext;
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ data: [] }));
    const service = new MetaInstagramService(dbCtx, createAppLogger({ silent: true }), {
      env: TEST_ENV,
      clientOptions: { fetchImpl },
    });

    const missing = await service.inspectUpstreamWebhookState('ig_selected');
    expect(missing.conversationsError).toContain('ig_selected');
    expect(missing.accountSubscriptionsError).toBe(missing.conversationsError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[1]).toEqual(['ws_sync', 'ig_selected']);

    query.mockResolvedValue({
      rows: [{
        workspace_id: 'ws_sync',
        instagram_account_id: 'ig_selected',
        status: 'connected',
        encrypted_access_token: encryptMetaToken('test-token', TEST_ENV.META_TOKEN_ENCRYPTION_KEY),
      }],
    });
    const empty = await service.inspectUpstreamWebhookState('ig_selected');
    expect(empty.conversationsError).toBeNull();
    expect(empty.conversationsFound).toBe(0);
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes('/ig_selected/conversations?'))).toBe(true);
  });

  it('imports paginated conversations/messages with attachments & direction, deduplicates overlap with webhooks, retries failed ingestion, and runs independently of WorkSession', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-ig-sync-'));
    const schemaName = `test_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const dbCtx = await createDatabase({ schemaName, dropSchemaOnClose: true });
    cleanup.push({ dbCtx, dir: tmpDir });
    await dbCtx.runMigrations();

    const logger = createAppLogger({ db: dbCtx.db, silent: true });
    const secretStore = new EncryptedFileSecretStore(tmpDir);
    const settings = new SettingsService(dbCtx.db);
    const aiReg = new AIProviderRegistry(dbCtx.db, secretStore, logger);
    const aiRouter = new IntelligenceRouter(aiReg, new AIRequestCache(dbCtx.db), new AIUsageTracker(dbCtx.db), logger, settings);
    const zernio = new ZernioService(dbCtx.db, secretStore, logger);

    let convFetchCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      // Paginated conversations (2 pages)
      if (url.includes('/ig_acc_1/conversations')) {
        convFetchCalls += 1;
        if (!url.includes('after=cursor_p2')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'conv_meta_1',
                  updated_time: '2026-12-02T10:05:00Z',
                  participants: {
                    data: [
                      { id: 'ig_acc_1', username: 'janidudevstudio' },
                      { id: 'cust_igsid_1', username: 'sarahstudio', name: 'Sarah' },
                    ],
                  },
                },
              ],
              paging: { next: 'https://graph.facebook.com/v22.0/ig_acc_1/conversations?after=cursor_p2', cursors: { after: 'cursor_p2' } },
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'conv_meta_2',
                updated_time: '2026-12-02T09:00:00Z',
                unread_count: 1,
                participants: {
                  data: [
                    { id: 'ig_acc_1', username: 'janidudevstudio' },
                    { id: 'cust_igsid_2', username: 'alexsalon', name: 'Alex' },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      // Paginated messages for conv_meta_1 (2 pages, including attachment-only & outbound from IG app)
      if (url.includes('/conv_meta_1/messages')) {
        if (!url.includes('after=msg_p2')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'mid_overlap_1',
                  message: '',
                  created_time: '2026-12-02T10:05:00Z',
                  from: { id: 'cust_igsid_1', username: 'sarahstudio' },
                  attachments: { data: [{ mime_type: 'image/jpeg', image_data: { url: 'https://cdn.example/img.jpg' } }] },
                },
                {
                  id: 'mid_outbound_from_ig_app',
                  message: 'Happy to help — sent from Instagram mobile app!',
                  created_time: '2026-12-02T10:02:00Z',
                  from: { id: 'ig_acc_1', username: 'janidudevstudio' },
                },
              ],
              paging: { next: 'https://graph.facebook.com/v22.0/conv_meta_1/messages?after=msg_p2', cursors: { after: 'msg_p2' } },
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'mid_oldest_1',
                message: 'Hi! Saw your salon website work.',
                created_time: '2026-12-02T10:00:00Z',
                from: { id: 'cust_igsid_1', username: 'sarahstudio' },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.includes('/conv_meta_2/messages')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'mid_c2_1',
                message: 'Do you build booking sites?',
                created_time: '2026-12-02T09:00:00Z',
                from: { id: 'cust_igsid_2', username: 'alexsalon' },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.includes('/ig_acc_1/media')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }

      if (url.includes('/ig_acc_1/messages')) {
        return new Response(JSON.stringify({ recipient_id: 'cust_igsid_1', message_id: 'mid_reply_accepted_1' }), { status: 200 });
      }

      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    };

    const metaIg = new MetaInstagramService(dbCtx, logger, { env: TEST_ENV, clientOptions: { fetchImpl: mockFetch } });
    const nowIso = new Date().toISOString();
    await dbCtx.pool.query(
      `INSERT INTO meta_instagram_connections (
         id, workspace_id, meta_business_id, instagram_account_id, username, account_type,
         token_group_id, encrypted_access_token, granted_permissions_json, missing_permissions_json,
         webhook_subscribed, status, created_at, updated_at
       ) VALUES ('conn_sync_1','ws_sync','biz_1','ig_acc_1','janidudevstudio','business','tg_1',$1,'["instagram_manage_messages"]','[]',TRUE,'connected',$2,$2)`,
      [encryptMetaToken('tok_sync_1', TEST_ENV.META_TOKEN_ENCRYPTION_KEY), nowIso]
    );

    const inbox = new UnifiedInboxService(dbCtx, zernio, aiRouter, logger, metaIg);

    // 1. Single-flight concurrent syncs (no overlapping Meta calls) + paginated history import
    const [sync1, sync2] = await Promise.all([inbox.syncFromZernio(), inbox.syncFromZernio()]);
    expect(sync1.instagram.error).toBeNull();
    expect(sync1.instagram.conversationsChecked).toBe(2);
    expect(sync1.instagram.newMessagesImported).toBe(3); // 2 inbound on conv1 + 1 inbound on conv2
    expect(sync2.instagram.conversationsChecked).toBe(2);
    expect(convFetchCalls).toBe(2); // Exactly 2 pages fetched once (single-flight!)

    // Verify chronological order, attachment fallback, outbound IG-app recovery, and explicit unread behavior
    const convs = await inbox.listConversations({ tab: 'instagram' });
    expect(convs).toHaveLength(2);
    const c1 = convs.find((c) => c.senderId === 'cust_igsid_1')!;
    const c2 = convs.find((c) => c.senderId === 'cust_igsid_2')!;
    expect(c1.isRead).toBe(true); // Historical sync without remote unread_count does NOT mark old history unread
    expect(c1.unreadCount).toBe(0);
    expect(c2.unreadCount).toBe(1); // Respects Meta remote unread_count when provided!

    const c1Msgs = await inbox.getConversationMessages(c1.id);
    expect(c1Msgs.map((m) => m.externalMessageId)).toEqual(['mid_oldest_1', 'mid_outbound_from_ig_app', 'mid_overlap_1']);
    expect(c1Msgs[1].direction).toBe('outbound');
    expect(c1Msgs[2].bodyText).toBe('[Image]');

    // 2. Repeated sync produces ZERO duplicates
    const repeatSync = await inbox.syncFromZernio();
    expect(repeatSync.instagram.newMessagesImported).toBe(0);

    // 3. Webhook overlapping already-synced mid_overlap_1 produces ZERO duplicate messages
    const overlapPayload = {
      object: 'instagram',
      entry: [
        {
          id: 'ig_acc_1',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'cust_igsid_1' },
              recipient: { id: 'ig_acc_1' },
              timestamp: Date.now(),
              message: { mid: 'mid_overlap_1', attachments: [{ type: 'image' }] },
            },
          ],
        },
      ],
    };
    const overlapRaw = JSON.stringify(overlapPayload);
    await metaIg.handleWebhookEvent({ rawBody: overlapRaw, signatureHeader: sign(overlapRaw), payload: overlapPayload });
    expect((await inbox.getConversationMessages(c1.id)).length).toBe(3);

    // 4. Failed webhook ingestion is NOT marked processed and succeeds cleanly on retry!
    let shouldFailOnce = true;
    const unsubFail = metaIg.onWebhookEvent(async () => {
      if (shouldFailOnce) {
        shouldFailOnce = false;
        throw new Error('Simulated transient DB failure');
      }
    });
    const retryPayload = {
      object: 'instagram',
      entry: [
        {
          id: 'ig_acc_1',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'cust_igsid_1' },
              recipient: { id: 'ig_acc_1' },
              timestamp: Date.now(),
              message: { mid: 'mid_retryable_live_1', text: 'Live message after retry!' },
            },
          ],
        },
      ],
    };
    const retryRaw = JSON.stringify(retryPayload);
    await expect(
      metaIg.handleWebhookEvent({ rawBody: retryRaw, signatureHeader: sign(retryRaw), payload: retryPayload })
    ).rejects.toThrow(/Simulated transient DB failure/);
    unsubFail();

    // Retry the exact same webhook -> MUST succeed and mark conversation unread!
    const retryOk = await metaIg.handleWebhookEvent({
      rawBody: retryRaw,
      signatureHeader: sign(retryRaw),
      payload: retryPayload,
    });
    expect(retryOk.processed).toBe(1);
    const updatedC1 = (await inbox.listConversations({ tab: 'instagram' })).find((c) => c.senderId === 'cust_igsid_1')!;
    expect(updatedC1.isRead).toBe(false);
    expect(updatedC1.unreadCount).toBeGreaterThanOrEqual(1);

    // 5. Manual reply works independently (no Discovery/WorkSession or Engagement automation required!)
    const replyRes = await inbox.sendReply({ conversationId: c1.id, replyText: 'Thanks Sarah! Here are our packages.' });
    expect(replyRes.sent).toBe(true);
    expect(replyRes.externalMessageId).toBe('mid_reply_accepted_1');
    expect(replyRes.deliveryStatus).toBe('accepted');
  });
});
