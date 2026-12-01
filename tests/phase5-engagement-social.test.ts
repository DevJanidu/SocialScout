import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { createAppRuntime } from '@core/container';
import { PlatformAdapterRegistry } from '@core/social/platform-adapter';
import {
  SmartEngagementEngine,
  computeCommentSimilarity,
  selectRelevantPostsForBusiness,
  type CandidateSocialPost,
  type QualifiedBusinessForEngagement,
} from '@core/engagement/smart-engagement-engine';
import {
  AmbiguousPublishError,
  IncomingEngagementService,
  ZernioPublishingService,
  type ZernioIncomingReplyTransport,
  type ZernioPublishingTransport,
} from '@core/social/zernio-manager';
import type { ZernioAccountDTO } from '@shared/types';
import { safeRemoveDir } from './helpers';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function startServer(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanups.push(close);
  return { url: `http://127.0.0.1:${addr.port}`, close };
}

describe('Phase 05 — Smart Engagement Engine & Zernio Social Management', () => {
  it('verifies platform adapters, 0/1/2-post selection, duplicate comment blocking, assisted workflow, Zernio publishing reconciliation, permissions, and incoming automation', async () => {
    // 1. Platform Adapter Abstraction & Capability Separation
    const registry = new PlatformAdapterRegistry();
    const igCaps = registry.get('instagram').getCapabilities();
    const ttCaps = registry.get('tiktok').getCapabilities();
    const fbCaps = registry.get('facebook').getCapabilities();
    const liCaps = registry.get('linkedin').getCapabilities();

    expect(igCaps.publishing.supportedFormats).toEqual(['post', 'reel', 'story', 'carousel']);
    expect(igCaps.thirdPartyEngagement.supported).toBe(false);
    expect(igCaps.thirdPartyEngagement.executionMode).toBe('user_assisted');
    expect(igCaps.thirdPartyEngagement.supportsAutoFollow).toBe(false);
    expect(ttCaps.publishing.supportedFormats).toEqual(['video', 'photo']);
    expect(ttCaps.thirdPartyEngagement.supported).toBe(false);
    expect(fbCaps.publishing.supported).toBe(false);
    expect(liCaps.publishing.supported).toBe(false);

    // 2. Smart Post Selection: 0-post, 1-post, missing data, and 2-post maximum (meaningful > viral giveaway)
    const nowIso = new Date().toISOString();
    const salonBiz: QualifiedBusinessForEngagement = {
      businessId: 'biz-aura',
      leadId: 'lead-aura',
      businessName: 'Aura Hair Studio',
      handle: 'aurahairaustin',
      industry: 'Salons',
      city: 'Austin',
      country: 'US',
      qualificationScore: 91,
      platform: 'instagram',
    };

    // Zero-post scenario
    const zeroRes = selectRelevantPostsForBusiness(salonBiz, [], new Set());
    expect(zeroRes.selected).toHaveLength(0);

    // Missing post data scenario (short caption & invalid URL)
    const missingDataPosts: CandidateSocialPost[] = [
      {
        canonicalPostId: 'ig_bad_1',
        platform: 'instagram',
        postUrl: 'https://instagram.com/p/bad1',
        caption: 'Hi',
        publishedAt: nowIso,
      },
      {
        canonicalPostId: 'ig_bad_2',
        platform: 'instagram',
        postUrl: 'not-a-valid-url',
        caption: 'Full balayage transformation in Austin salon today',
        publishedAt: nowIso,
      },
    ];
    expect(selectRelevantPostsForBusiness(salonBiz, missingDataPosts, new Set()).selected).toHaveLength(0);

    // One-post scenario (never fabricates a second post)
    const onePost: CandidateSocialPost[] = [
      {
        canonicalPostId: 'ig_only_1',
        platform: 'instagram',
        postUrl: 'https://www.instagram.com/p/only1/',
        caption: 'Warm honey balayage transformation for our Friday salon booking in Austin.',
        publishedAt: nowIso,
        likesCount: 42,
        commentsCount: 5,
      },
    ];
    const oneRes = selectRelevantPostsForBusiness(salonBiz, onePost, new Set());
    expect(oneRes.selected).toHaveLength(1);

    // Multi-post scenario -> strictly capped at 2 and prefers meaningful craft over viral giveaway
    const multiPosts: CandidateSocialPost[] = [
      {
        canonicalPostId: 'ig_giveaway',
        platform: 'instagram',
        postUrl: 'https://www.instagram.com/p/giveaway/',
        caption: 'HUGE GIVEAWAY! Tag 3 friends and repost to win free hair spray!',
        publishedAt: nowIso,
        likesCount: 9500,
        commentsCount: 1400,
      },
      {
        canonicalPostId: 'ig_craft_1',
        platform: 'instagram',
        postUrl: 'https://www.instagram.com/p/craft1/',
        caption: 'Before and after dimensional brunette color technique by our Austin salon team.',
        publishedAt: nowIso,
        contentCategory: 'Hair Color',
        likesCount: 85,
        commentsCount: 11,
      },
      {
        canonicalPostId: 'ig_craft_2',
        platform: 'instagram',
        postUrl: 'https://www.instagram.com/p/craft2/',
        caption: 'Behind the scenes preparing our new seasonal scalp treatment menu and weekend booking slots.',
        publishedAt: nowIso,
        contentCategory: 'Studio Update',
        likesCount: 64,
        commentsCount: 8,
      },
      {
        canonicalPostId: 'ig_craft_3',
        platform: 'instagram',
        postUrl: 'https://www.instagram.com/p/craft3/',
        caption: 'Quick salon tip on protecting colored hair during humid summer weeks.',
        publishedAt: nowIso,
        likesCount: 120,
        commentsCount: 14,
      },
    ];
    const twoRes = selectRelevantPostsForBusiness(salonBiz, multiPosts, new Set());
    expect(twoRes.selected).toHaveLength(2);
    expect(twoRes.selected.map((s) => s.post.canonicalPostId)).not.toContain('ig_giveaway');

    // 3. FreeLLMAPI-only Comment Generation, Duplicate Detection, Approval/Edit/Rejection & Assisted Workflow
    let premiumCalls = 0;
    let duplicateMode = false;
    let aiCallIndex = 0;

    const freeServer = await startServer((req, body, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'llama-3.3-70b-free' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        const parsed = JSON.parse(body || '{}') as { messages?: Array<{ role: string; content: string }> };
        const userMsg = parsed.messages?.find((m) => m.role === 'user')?.content ?? '';
        aiCallIndex += 1;

        let content: string;
        if (userMsg.includes('Platform: instagram. Kind:')) {
          content = 'Thanks for reaching out! We would be happy to share our upcoming availability.';
        } else if (duplicateMode) {
          content = JSON.stringify({
            comment: 'That dimensional brunette blend looks super clean and well balanced for summer.',
            relevanceScore: 90,
            safeToQueue: true,
            toneNote: 'Duplicate test',
          });
        } else if (userMsg.includes('dimensional brunette')) {
          content = JSON.stringify({
            comment: 'That dimensional brunette blend looks super clean and well balanced for summer.',
            relevanceScore: 93,
            safeToQueue: true,
            toneNote: 'Natural craft appreciation',
          });
        } else {
          content = JSON.stringify({
            comment: 'Love seeing the behind-the-scenes prep for the new seasonal scalp treatment menu.',
            relevanceScore: 91,
            safeToQueue: true,
            toneNote: 'Distinct studio update remark',
          });
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: `p5-${aiCallIndex}`,
            model: 'llama-3.3-70b-free',
            choices: [{ message: { role: 'assistant', content } }],
            usage: { prompt_tokens: 95, completion_tokens: 35, total_tokens: 130 },
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const trapPremium = await startServer((req, _body, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-4o' }] }));
        return;
      }
      premiumCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{}' } }] }));
    });

    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socialscout-p5-'));
    cleanups.push(() => safeRemoveDir(dataDir));

    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanups.push(() => rt.shutdown());

    const freeConn = await rt.aiRegistry.createConnection({
      providerType: 'freellmapi',
      name: 'FreeLLMAPI Desktop',
      authMethod: 'api_key',
      apiKey: 'p5-free-key',
      baseUrl: `${freeServer.url}/v1`,
      defaultModel: 'auto',
      enabled: true,
      requestTimeoutMs: 5000,
      maxOutputTokens: 256,
      dailyRequestBudget: 35000,
      monthlyTokenBudget: 2000000,
      rateLimitRpm: 60,
      quotaResetHourUtc: 0,
      allowPremiumRouting: false,
    });
    await rt.aiRegistry.testConnection(freeConn.id);

    const paidConn = await rt.aiRegistry.createConnection({
      providerType: 'chatgpt_api',
      name: 'Paid Trap',
      authMethod: 'api_key',
      apiKey: 'sk-trap',
      baseUrl: `${trapPremium.url}/v1`,
      defaultModel: 'gpt-4o',
      enabled: true,
      requestTimeoutMs: 5000,
      maxOutputTokens: 256,
      dailyRequestBudget: 100,
      monthlyTokenBudget: 100000,
      rateLimitRpm: 60,
      quotaResetHourUtc: 0,
      allowPremiumRouting: true,
    });
    await rt.aiRegistry.testConnection(paidConn.id);

    const engine = new SmartEngagementEngine(rt.freeIntelligence);
    const prep = await engine.prepareEngagementForBusiness(salonBiz, multiPosts);
    expect(prep.prepared).toHaveLength(2);
    expect(
      computeCommentSimilarity(prep.prepared[0].draftComment, prep.prepared[1].draftComment)
    ).toBeLessThan(0.55);

    // Duplicate comment detection blocks repeated template on another business
    duplicateMode = true;
    const secondBiz: QualifiedBusinessForEngagement = {
      ...salonBiz,
      businessId: 'biz-velvet',
      leadId: 'lead-velvet',
      businessName: 'Velvet Spa',
      handle: 'velvetspadubai',
      city: 'Dubai',
      country: 'AE',
    };
    const dupPrep = await engine.prepareEngagementForBusiness(secondBiz, [
      {
        canonicalPostId: 'ig_velvet_1',
        platform: 'instagram',
        postUrl: 'https://www.instagram.com/p/velvet1/',
        caption: 'New facial treatment and relaxing studio weekend booking in Dubai.',
        publishedAt: nowIso,
      },
    ]);
    expect(dupPrep.prepared).toHaveLength(0);
    expect(dupPrep.skippedReasons.some((r) => /similar/i.test(r))).toBe(true);
    duplicateMode = false;

    // Edit, Approve, Reject, Assisted Execution & User-Confirmed Completion
    const first = prep.prepared[0];
    const second = prep.prepared[1];

    const edited = engine.editDraft(
      first.id,
      'The dimensional brunette tones here turned out really clean and natural.'
    );
    expect(edited.draftComment).toContain('really clean and natural');

    const approved = engine.approveDraft(first.id);
    expect(approved.status).toBe('approved');
    expect(approved.approvedAt).toBeTruthy();

    // Approval MUST NOT authorize automated third-party commenting
    const execPlan = engine.requestExecution(first.id);
    expect(execPlan.executedViaApi).toBe(false);
    expect(execPlan.requiresUserAssisted).toBe(true);
    expect(execPlan.openPostUrl).toBe(first.verifiedPostUrl);
    expect(execPlan.copyCommentText).toBe(edited.draftComment);

    const completed = engine.markUserCompleted(first.id);
    expect(completed.item.status).toBe('user_completed');
    expect(completed.item.verificationMethod).toBe('user_confirmed');
    expect(completed.historyEntry.executionMethod).toBe('user_assisted');
    expect(completed.historyEntry.verificationMethod).toBe('user_confirmed');

    // Reject second draft
    const rejected = engine.rejectOrSkipDraft(second.id, 'rejected');
    expect(rejected.status).toBe('rejected');

    // Duplicate prevention for previously processed posts
    const repeatPrep = await engine.prepareEngagementForBusiness(salonBiz, [multiPosts[1]]);
    expect(repeatPrep.prepared).toHaveLength(0);

    // Declined communication permanently respected
    engine.recordBusinessOutcome(completed.historyEntry.id, {
      subsequentBusinessResponse: 'Please do not message us.',
      acquisitionOutcome: 'declined',
    });
    expect(engine.isBusinessDeclined(salonBiz.businessId)).toBe(true);
    const afterDecline = await engine.prepareEngagementForBusiness(salonBiz, [
      {
        canonicalPostId: 'ig_new_after_decline',
        platform: 'instagram',
        postUrl: 'https://www.instagram.com/p/newafterdecline/',
        caption: 'Fresh salon transformation and weekend booking slots in Austin.',
        publishedAt: nowIso,
      },
    ]);
    expect(afterDecline.prepared).toHaveLength(0);

    // 4. Zernio Publishing: Formats, Permission Changes & Ambiguous Failure Reconciliation (Zero Duplicates)
    const remotePublished = new Map<string, { externalPostId: string; status: 'published' | 'scheduled' }>();
    let failAmbiguouslyOnce = true;
    let remoteSubmitCalls = 0;

    const pubTransport: ZernioPublishingTransport = {
      async submitPost(params) {
        remoteSubmitCalls += 1;
        // Simulate server accepting the post, then connection dropping before response arrives
        if (failAmbiguouslyOnce) {
          failAmbiguouslyOnce = false;
          remotePublished.set(params.idempotencyKey, {
            externalPostId: 'zernio_post_001',
            status: params.scheduledForIso ? 'scheduled' : 'published',
          });
          throw new AmbiguousPublishError('Gateway timeout (504) after upload');
        }
        const id = `zernio_post_${remoteSubmitCalls}`;
        const status = params.scheduledForIso ? 'scheduled' : 'published';
        remotePublished.set(params.idempotencyKey, { externalPostId: id, status });
        return { externalPostId: id, externalPostUrl: `https://instagram.com/p/${id}`, status };
      },
      async reconcileByIdempotencyKey({ idempotencyKey }) {
        const existing = remotePublished.get(idempotencyKey);
        if (!existing) return { found: false };
        return {
          found: true,
          externalPostId: existing.externalPostId,
          externalPostUrl: `https://instagram.com/p/${existing.externalPostId}`,
          status: existing.status,
        };
      },
    };

    const igAccountHealthy: ZernioAccountDTO = {
      id: 'acc_ig_1',
      profileId: 'prof_1',
      platform: 'instagram',
      username: 'janidudevstudio',
      displayName: 'Janidu Dev Studio',
      profilePictureUrl: null,
      isActive: true,
      health: 'connected',
      healthDetails: {
        rawStatus: 'healthy',
        tokenValid: true,
        tokenExpiresAt: null,
        tokenExpiresIn: null,
        needsRefresh: false,
        canPost: true,
        canFetchAnalytics: true,
        missingPermissions: [],
        issues: [],
        recommendations: [],
        checkedAt: nowIso,
      },
      tokenExpiresAt: null,
      grantedPermissions: ['instagram_content_publish', 'instagram_manage_comments', 'instagram_manage_messages'],
    };

    const pubService = new ZernioPublishingService(pubTransport);
    const carouselDraft = pubService.createDraft({
      platform: 'instagram',
      accountId: igAccountHealthy.id,
      format: 'carousel',
      caption: 'Launching a clean new website showcase for local service brands.',
      mediaUrls: [
        { url: 'https://cdn.example.com/slide1.jpg', mimeType: 'image/jpeg' },
        { url: 'https://cdn.example.com/slide2.jpg', mimeType: 'image/jpeg' },
      ],
      scheduledForIso: new Date(Date.now() + 3600_000).toISOString(),
    });

    // First submit hits ambiguous 504 -> marked pending_reconciliation
    const firstAttempt = await pubService.submitPost(carouselDraft.id, igAccountHealthy);
    expect(firstAttempt.status).toBe('pending_reconciliation');
    expect(remoteSubmitCalls).toBe(1);

    // Retry reconciles by idempotencyKey -> resolves to scheduled WITHOUT calling submitPost a second time!
    const reconciled = await pubService.submitPost(carouselDraft.id, igAccountHealthy);
    expect(reconciled.status).toBe('scheduled');
    expect(reconciled.externalPostId).toBe('zernio_post_001');
    expect(remoteSubmitCalls).toBe(1);

    // Account permission revocation blocks publishing cleanly
    const igAccountRevoked: ZernioAccountDTO = {
      ...igAccountHealthy,
      health: 'missing_permissions',
      healthDetails: {
        ...igAccountHealthy.healthDetails!,
        canPost: false,
        missingPermissions: ['instagram_content_publish'],
      },
    };
    const blockedDraft = pubService.createDraft({
      platform: 'instagram',
      accountId: igAccountRevoked.id,
      format: 'reel',
      caption: 'Reel blocked due to revoked permission',
      mediaUrls: [{ url: 'https://cdn.example.com/reel.mp4', mimeType: 'video/mp4' }],
    });
    const blockedRes = await pubService.submitPost(blockedDraft.id, igAccountRevoked);
    expect(blockedRes.status).toBe('blocked_permissions');

    // TikTok consent requirement check
    const ttAccountHealthy: ZernioAccountDTO = {
      ...igAccountHealthy,
      id: 'acc_tt_1',
      platform: 'tiktok',
      username: 'janidu_dev',
      grantedPermissions: ['video.publish'],
    };
    const ttNoConsent = pubService.createDraft({
      platform: 'tiktok',
      accountId: ttAccountHealthy.id,
      format: 'video',
      caption: 'TikTok demo video',
      mediaUrls: [{ url: 'https://cdn.example.com/demo.mp4', mimeType: 'video/mp4' }],
      platformSettings: { tiktokConsentConfirmed: false },
    });
    expect((await pubService.submitPost(ttNoConsent.id, ttAccountHealthy)).status).toBe('blocked_permissions');

    // 5. Authorized Incoming Engagement Automation + Sensitive Escalation + 24h DM Window
    let apiRepliesSent = 0;
    const replyTransport: ZernioIncomingReplyTransport = {
      async sendReply() {
        apiRepliesSent += 1;
        return { externalReplyId: `reply_${apiRepliesSent}` };
      },
    };
    const incoming = new IncomingEngagementService(rt.aiRouter, replyTransport);

    // Authorized own-post comment with auto-reply enabled -> API-verified reply
    const autoReply = await incoming.handleIncomingEvent(
      {
        id: 'evt_comment_1',
        platform: 'instagram',
        kind: 'own_post_comment',
        senderHandle: 'local_owner',
        messageText: 'Love this layout! Do you work with hair salons?',
        receivedAt: nowIso,
      },
      igAccountHealthy,
      { autoReplyEnabled: true, requireApproval: false }
    );
    expect(autoReply.status).toBe('auto_replied');
    expect(autoReply.verificationMethod).toBe('api_verified');
    expect(apiRepliesSent).toBe(1);

    // Sensitive / refund message -> ALWAYS escalated to user (zero auto-replies)
    const escalated = await incoming.handleIncomingEvent(
      {
        id: 'evt_dm_sensitive',
        platform: 'instagram',
        kind: 'direct_message',
        senderHandle: 'unhappy_user',
        messageText: 'I want a refund and will file a dispute if not resolved.',
        receivedAt: nowIso,
        hasUserConsent: true,
      },
      igAccountHealthy,
      { autoReplyEnabled: true, requireApproval: false }
    );
    expect(escalated.status).toBe('escalated_to_user');
    expect(apiRepliesSent).toBe(1);

    // Out-of-window Instagram DM (> 24h) -> escalated to user
    const expiredDm = await incoming.handleIncomingEvent(
      {
        id: 'evt_dm_old',
        platform: 'instagram',
        kind: 'direct_message',
        senderHandle: 'past_lead',
        messageText: 'Hey, checking back in about a website.',
        receivedAt: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString(),
        hasUserConsent: true,
      },
      igAccountHealthy,
      { autoReplyEnabled: true, requireApproval: false }
    );
    expect(expiredDm.status).toBe('escalated_to_user');
    expect(expiredDm.escalationReason).toMatch(/24-hour/i);

    // Paid AI trap was NEVER called
    expect(premiumCalls).toBe(0);
  }, 30000);
});
