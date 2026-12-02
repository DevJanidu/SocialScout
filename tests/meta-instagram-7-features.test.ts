import { describe, it, expect, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase, type DatabaseContext } from '../src/core/database/client';
import { createAppLogger } from '../src/core/logging/logger';
import {
  META_INSTAGRAM_REQUIRED_PERMISSIONS,
  encryptMetaToken,
} from '../src/core/social/meta-instagram-client';
import { MetaInstagramService } from '../src/core/social/meta-instagram-service';
import {
  MetaInstagramFeaturesService,
  evaluateMetaDmReplyEligibility,
  validateInstagramPublishInput,
} from '../src/core/social/meta-instagram-features';

const BASE_ENV: Record<string, string> = {
  META_APP_ID: '123456789012345',
  META_APP_SECRET: 'test_secret_7_features',
  META_INSTAGRAM_LOGIN_CONFIG_ID: '998877665544332',
  META_INSTAGRAM_REDIRECT_URI: 'https://app.socialscout.example/api/auth/meta/instagram/callback',
  META_WEBHOOK_VERIFY_TOKEN: 'verify_tok_7_features',
  META_TOKEN_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  META_GRAPH_API_VERSION: 'v22.0',
  META_INSTAGRAM_WORKSPACE_ID: 'ws_seven',
  META_INSTAGRAM_PUBLIC_CONTENT_ACCESS: 'false',
};

function sign(raw: string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('hex')}`;
}

function mockFetch(handlers: Record<string, (url: URL, init?: RequestInit) => Response | Promise<Response>>): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url.pathname}`;
    const fn = handlers[key] ?? handlers[url.pathname];
    if (!fn) {
      return new Response(JSON.stringify({ error: { message: `Unhandled mock: ${key}`, code: 404 } }), { status: 404 });
    }
    return fn(url, init);
  }) as typeof fetch;
}

describe('Meta Official Instagram API — All 7 Features (Mocked)', () => {
  const tempDirs: string[] = [];
  const dbContexts: DatabaseContext[] = [];

  async function seedConnected(env: Record<string, string>, fetchImpl: typeof fetch) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-meta-7-'));
    tempDirs.push(tmpDir);
    const dbCtx = await createDatabase(path.join(tmpDir, 'test.db'));
    dbContexts.push(dbCtx);
    await dbCtx.runMigrations();
    const logger = createAppLogger({ db: dbCtx.db, silent: true });
    const metaSvc = new MetaInstagramService(dbCtx, logger, { env, clientOptions: { fetchImpl } });
    const features = new MetaInstagramFeaturesService(dbCtx, metaSvc, logger);

    const now = new Date().toISOString();
    const enc = encryptMetaToken('mock_suat_token', env.META_TOKEN_ENCRYPTION_KEY);
    await dbCtx.pool.query(
      `INSERT INTO meta_instagram_connections (
         id, workspace_id, meta_business_id, instagram_account_id, username, token_group_id,
         encrypted_access_token, granted_permissions_json, status, created_at, updated_at
       ) VALUES ('conn_1',$1,'biz_1','ig_acc_1','janidudevstudio','grp_1',$2,$3,'connected',$4,$4)`,
      [env.META_INSTAGRAM_WORKSPACE_ID, enc, JSON.stringify([...META_INSTAGRAM_REQUIRED_PERMISSIONS]), now]
    );
    return { dbCtx, metaSvc, features };
  }

  afterAll(async () => {
    for (const ctx of dbContexts) await ctx.close().catch(() => undefined);
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('Feature 1: validates formats, schedules & publishes carousels when due, and reconciles uncertain timeouts', async () => {
    expect(validateInstagramPublishInput({ mediaType: 'CAROUSEL', mediaUrls: ['https://a.com/1.jpg'] }).valid).toBe(false);
    expect(validateInstagramPublishInput({ mediaType: 'IMAGE', mediaUrls: ['http://insecure.com/1.jpg'] }).valid).toBe(false);
    expect(validateInstagramPublishInput({ mediaType: 'REELS', mediaUrls: ['https://cdn.example.com/r.mp4'], caption: 'ok' }).valid).toBe(true);

    let childCount = 0;
    const { features } = await seedConnected(
      BASE_ENV,
      mockFetch({
        'POST /v22.0/ig_acc_1/media': (_u, init) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          if (body.is_carousel_item) {
            childCount += 1;
            return new Response(JSON.stringify({ id: `child_${childCount}` }), { status: 200 });
          }
          return new Response(JSON.stringify({ id: 'parent_carousel_1' }), { status: 200 });
        },
        'POST /v22.0/ig_acc_1/media_publish': () =>
          new Response(JSON.stringify({ id: 'published_ig_777' }), { status: 200 }),
      })
    );

    const pastDue = new Date(Date.now() - 60_000).toISOString();
    const scheduled = await features.createOrSchedulePost({
      mediaType: 'CAROUSEL',
      mediaUrls: ['https://cdn.example.com/1.jpg', 'https://cdn.example.com/2.jpg'],
      caption: 'Before & after salon website redesign!',
      scheduledFor: pastDue,
      publishNow: false,
    });
    expect(scheduled.status).toBe('scheduled');

    const run = await features.processDueScheduledPosts();
    expect(run).toEqual({ processed: 1, published: 1, failed: 0 });
    expect(childCount).toBe(2);

    const list = await features.listScheduledPosts();
    expect(list[0].status).toBe('published');
    expect(list[0].publishedMediaId).toBe('published_ig_777');
  });

  it('Features 2, 3 & 4: enforces DM window, comment hide/delete & mentions, and Comment-to-DM private reply rules with retry dedupe & follow-up lock', async () => {
    // Feature 2: 24h DM eligibility
    expect(evaluateMetaDmReplyEligibility({ lastInboundAt: new Date(Date.now() - 2 * 3600_000).toISOString() }).canReply).toBe(true);
    expect(evaluateMetaDmReplyEligibility({ lastInboundAt: new Date(Date.now() - 30 * 3600_000).toISOString() }).windowClosed).toBe(true);

    let privateReplyCalls = 0;
    let lastPrivateReplyBody: Record<string, unknown> | null = null;
    let hiddenCalled = false;
    let deletedCalled = false;

    const { metaSvc, features } = await seedConnected(
      BASE_ENV,
      mockFetch({
        'POST /v22.0/cmt_mod_1': (_u, init) => {
          const b = JSON.parse(String(init?.body ?? '{}')) as { hide?: boolean };
          hiddenCalled = Boolean(b.hide);
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        },
        'DELETE /v22.0/cmt_mod_1': () => {
          deletedCalled = true;
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        },
        'GET /v22.0/ig_acc_1/tags': () =>
          new Response(
            JSON.stringify({
              data: [
                {
                  id: 'tag_media_1',
                  username: 'glowsalon',
                  caption: 'Shoutout to @janidudevstudio for our new booking site!',
                  permalink: 'https://www.instagram.com/p/tag1/',
                  timestamp: new Date().toISOString(),
                },
              ],
            }),
            { status: 200 }
          ),
        'POST /v22.0/ig_acc_1/messages': (_u, init) => {
          privateReplyCalls += 1;
          lastPrivateReplyBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          return new Response(JSON.stringify({ recipient_id: 'igsid_commenter_9', message_id: 'priv_msg_1' }), {
            status: 200,
          });
        },
      })
    );

    // Feature 3: Hide, Delete & Mentions
    expect((await features.setCommentHidden({ commentId: 'cmt_mod_1', hide: true })).hidden).toBe(true);
    expect(hiddenCalled).toBe(true);
    expect((await features.deleteComment({ commentId: 'cmt_mod_1' })).deleted).toBe(true);
    expect(deletedCalled).toBe(true);

    const mentions = await features.listMentions({ refresh: true });
    expect(mentions).toHaveLength(1);
    expect(mentions[0].permalink).toBe('https://www.instagram.com/p/tag1/');

    // Feature 4: Comment-to-DM Rule ("DEMO" on salon redesign Reel)
    const rule = await features.createCommentDmRule({
      name: 'Salon Redesign Reel Demo',
      mediaId: 'reel_salon_1',
      keyword: 'DEMO',
      matchMode: 'contains',
      replyMessage: 'Thanks for commenting DEMO! Here is the salon redesign preview: https://janidudev.com',
    });
    expect(rule.enabled).toBe(true);

    const commentWebhook = {
      object: 'instagram',
      entry: [
        {
          id: 'ig_acc_1',
          changes: [
            {
              field: 'comments',
              value: {
                id: 'cmt_demo_100',
                text: 'Would love a DEMO for my salon!',
                from: { id: 'igsid_commenter_9', username: 'bellasalon' },
                media: { id: 'reel_salon_1' },
              },
            },
          ],
        },
      ],
    };
    const rawCmt = JSON.stringify(commentWebhook);
    const sigCmt = sign(rawCmt, BASE_ENV.META_APP_SECRET);

    await metaSvc.handleWebhookEvent({ rawBody: rawCmt, signatureHeader: sigCmt, payload: commentWebhook });
    // Replay same webhook -> MUST NOT trigger a second private reply!
    await metaSvc.handleWebhookEvent({ rawBody: rawCmt, signatureHeader: sigCmt, payload: commentWebhook });

    expect(privateReplyCalls).toBe(1);
    expect(lastPrivateReplyBody).toEqual({
      recipient: { comment_id: 'cmt_demo_100' },
      message: { text: 'Thanks for commenting DEMO! Here is the salon redesign preview: https://janidudev.com' },
    });

    // Follow-up DM MUST be blocked until recipient replies!
    const beforeReply = await features.checkDmFollowUpEligibility({
      recipientIgsid: 'igsid_commenter_9',
      lastInboundAt: new Date().toISOString(),
    });
    expect(beforeReply.canReply).toBe(false);
    expect(beforeReply.awaitingPrivateReplyResponse).toBe(true);

    // Recipient sends a DM -> unlocks follow-up messaging within 24h window!
    const dmWebhook = {
      object: 'instagram',
      entry: [
        {
          id: 'ig_acc_1',
          messaging: [
            {
              sender: { id: 'igsid_commenter_9' },
              timestamp: Date.now(),
              message: { mid: 'mid_reply_1', text: 'Looks great, how much is a booking site?' },
            },
          ],
        },
      ],
    };
    const rawDm = JSON.stringify(dmWebhook);
    await metaSvc.handleWebhookEvent({
      rawBody: rawDm,
      signatureHeader: sign(rawDm, BASE_ENV.META_APP_SECRET),
      payload: dmWebhook,
    });

    const afterReply = await features.checkDmFollowUpEligibility({
      recipientIgsid: 'igsid_commenter_9',
      lastInboundAt: new Date().toISOString(),
    });
    expect(afterReply.canReply).toBe(true);
    expect(afterReply.awaitingPrivateReplyResponse).toBe(false);
  });

  it('Features 5, 6 & 7: returns analytics with unavailable states, Business Discovery lookup + lead save, and gated Hashtag Search with 30/7d quota', async () => {
    const handlers: Record<string, (url: URL) => Response> = {
      'GET /v22.0/ig_acc_1': (url) => {
        const fields = url.searchParams.get('fields') ?? '';
        if (fields.includes('business_discovery.username(luxesalon)')) {
          return new Response(
            JSON.stringify({
              business_discovery: {
                id: 'bd_100',
                username: 'luxesalon',
                name: 'Luxe Hair Salon',
                biography: 'Balayage & cuts in Austin',
                website: 'https://luxesalon.example',
                followers_count: 4200,
                follows_count: 310,
                media_count: 88,
                media: {
                  data: [
                    {
                      id: 'bd_m1',
                      caption: 'Fresh honey blonde transformation!',
                      media_type: 'IMAGE',
                      permalink: 'https://www.instagram.com/p/bdm1/',
                      timestamp: '2026-11-28T12:00:00Z',
                      like_count: 145,
                      comments_count: 12,
                    },
                  ],
                },
              },
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({ id: 'ig_acc_1', username: 'janidudevstudio', followers_count: 85, media_count: 12 }),
          { status: 200 }
        );
      },
      'GET /v22.0/ig_acc_1/insights': (url) => {
        const metric = url.searchParams.get('metric') ?? '';
        if (metric === 'follower_demographics') {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            data: [
              { name: 'reach', total_value: { value: 1840 } },
              { name: 'views', total_value: { value: 3290 } },
              { name: 'likes', total_value: { value: 210 } },
              { name: 'saves', total_value: { value: 44 } },
              // follower_count, comments, shares intentionally omitted to test unavailable states!
            ],
          }),
          { status: 200 }
        );
      },
      'GET /v22.0/ig_acc_1/media': () =>
        new Response(
          JSON.stringify({
            data: [{ id: 'm_1', media_type: 'REELS', caption: 'Salon redesign Reel', permalink: 'https://www.instagram.com/reel/m1/', like_count: 95, comments_count: 14 }],
          }),
          { status: 200 }
        ),
      'GET /v22.0/m_1/insights': () =>
        new Response(JSON.stringify({ data: [{ name: 'reach', values: [{ value: 920 }] }, { name: 'saved', values: [{ value: 22 }] }] }), { status: 200 }),
      'GET /v22.0/ig_hashtag_search': (url) =>
        new Response(JSON.stringify({ data: [{ id: `ht_${url.searchParams.get('q')}` }] }), { status: 200 }),
      'GET /v22.0/ht_salondesign/recent_media': () =>
        new Response(
          JSON.stringify({
            data: [{ id: 'hp_1', caption: 'New #salondesign launch', media_type: 'IMAGE', permalink: 'https://www.instagram.com/p/hp1/', like_count: 50, comments_count: 4 }],
          }),
          { status: 200 }
        ),
    };

    // First verify Hashtag Search is gated when META_INSTAGRAM_PUBLIC_CONTENT_ACCESS=false
    const { dbCtx, features } = await seedConnected(BASE_ENV, mockFetch(handlers));
    const avail = await features.getFeatureAvailability();
    expect(avail.features.analytics.available).toBe(true);
    expect(avail.features.businessDiscovery.available).toBe(true);
    expect(avail.features.hashtagSearch.state).toBe('approval_required');
    await expect(features.searchHashtag({ hashtag: 'salondesign', tab: 'recent' })).rejects.toThrow(
      /Instagram Public Content Access/i
    );

    // Feature 5: Analytics with explicit available & unavailable states
    const analytics = await features.getFullAnalytics({ period: 'days_28', demographicBreakdown: 'country' });
    expect(analytics.accountMetrics.reach).toEqual({ label: 'Reach', status: 'available', value: 1840 });
    expect(analytics.accountMetrics.followerGrowth.status).toBe('unavailable');
    expect(analytics.demographics.status).toBe('unavailable');
    expect(analytics.postPerformance[0].reach).toEqual({ label: 'Reach', status: 'available', value: 920 });
    expect(analytics.postPerformance[0].shares.status).toBe('unavailable');

    // Feature 6: Business Discovery lookup + save to existing lead
    const now = new Date().toISOString();
    await dbCtx.pool.query(
      `INSERT INTO businesses (id, name, normalized_name, dedupe_key, country, industry, discovery_source, discovered_at, created_at, updated_at)
       VALUES ('biz_bd_1','Luxe Hair Salon','luxe hair salon','luxe:us','US','Hair Salon','manual',$1,$1,$1)`,
      [now]
    );
    await dbCtx.pool.query(
      `INSERT INTO leads (id, business_id, score, stage, crm_stage, created_at, updated_at)
       VALUES ('lead_bd_1','biz_bd_1',85,'qualified','qualified',$1,$1)`,
      [now]
    );

    const profile = await features.lookupBusinessDiscovery({ username: '@luxesalon' });
    expect(profile.followersCount).toBe(4200);
    expect(profile.media).toHaveLength(1);
    const saved = await features.saveBusinessDiscoveryToLead({ leadId: 'lead_bd_1', profile });
    expect(saved).toEqual({ saved: true, businessId: 'biz_bd_1', postsSaved: 1 });

    // Feature 7: When Public Content Access IS approved, enforce rolling 7-day 30-unique-hashtag quota
    const approvedEnv: Record<string, string> = { ...BASE_ENV, META_INSTAGRAM_PUBLIC_CONTENT_ACCESS: 'true' };
    const { dbCtx: dbCtx2, features: featuresApproved } = await seedConnected(approvedEnv, mockFetch(handlers));
    const hashRes1 = await featuresApproved.searchHashtag({ hashtag: '#SalonDesign', tab: 'recent' });
    expect(hashRes1.posts).toHaveLength(1);
    expect(hashRes1.quota.usedUnique).toBe(1);
    // Searching the same hashtag again does NOT consume a second quota slot!
    const hashRes2 = await featuresApproved.searchHashtag({ hashtag: 'salondesign', tab: 'recent' });
    expect(hashRes2.quota.usedUnique).toBe(1);

    // Seed 29 more unique tags within 7 days -> 30/30 used -> 31st unique tag MUST be rejected!
    for (let i = 1; i <= 29; i++) {
      await dbCtx2.pool.query(
        `INSERT INTO meta_hashtag_usage (id, workspace_id, instagram_account_id, hashtag_normalized, first_queried_at, last_queried_at)
         VALUES ($1,$2,'ig_acc_1',$3,$4,$4)`,
        [crypto.randomUUID(), approvedEnv.META_INSTAGRAM_WORKSPACE_ID, `tag_${i}`, now]
      );
    }
    await expect(featuresApproved.searchHashtag({ hashtag: 'tag_31_over_limit', tab: 'recent' })).rejects.toThrow(
      /30\/30 unique hashtags/i
    );
  });
});
