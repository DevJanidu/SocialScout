import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAppRuntime, type AppRuntime } from '../src/core/container';
import {
  analyzeEmojiMessage,
  classifyIncomingComment,
  extractParticipantIdentity,
  isValidPlatformUsername,
} from '../src/core/social/inbox-classifier';
import {
  extractAndValidateAiReply,
  normalizeCustomerPunctuation,
  validateCustomerReplyText,
} from '../src/core/social/reply-validator';

describe('Unified Inbox Reliability, Identity, Natural Communication & Management (PostgreSQL)', () => {
  let rt: AppRuntime;
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socialscout-inbox-upgrade-'));
    rt = await createAppRuntime({
      dataDir: tmpDir,
      silentLogs: true,
      startInternalApi: false,
      enableWatchdog: false,
      autoStartOrchestrator: false,
    });
  }, 30_000);

  afterAll(async () => {
    await rt.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('extracts verified Instagram usernames and never fabricates "@_" or display-name handles', () => {
    const convPayload = {
      id: '1148079681332301',
      accountId: '6b0ea00f7f09f854bbd20ddf',
      accountUsername: 'janidudevstudio',
      platform: 'instagram',
      participantId: '1148079681332301',
      participantName: '𝖣𝗁𝖺𝗄𝗌𝗁𝗂𝗍𝗁𝖺 🐳🔥',
      participantUsername: 'dhakshitha.y',
      participantPicture: 'https://example.com/pic.jpg',
      url: 'https://www.instagram.com/direct/t/123/',
    };

    const convId = extractParticipantIdentity(
      convPayload,
      { username: 'janidudevstudio', accountId: '6b0ea00f7f09f854bbd20ddf' },
      'instagram'
    );
    expect(convId.username).toBe('dhakshitha.y');
    expect(convId.displayName).toBe('𝖣𝗁𝖺𝗄𝗌𝗁𝗂𝗍𝗁𝖺 🐳🔥');
    expect(convId.participantId).toBe('1148079681332301');
    expect(convId.profileUrl).toBe('https://www.instagram.com/dhakshitha.y/');
    expect(convId.conversationUrl).toBe('https://www.instagram.com/direct/t/123/');

    // Message payload with ONLY stylized Unicode senderName must NOT fabricate "_"
    const msgOnlyPayload = {
      id: 'msg_1',
      senderId: '1148079681332301',
      senderName: '𝖣𝗁𝖺𝗄𝗌𝗁𝗂𝗍𝗁𝖺 🐳🔥',
      message: 'Website',
    };
    const msgId = extractParticipantIdentity(
      msgOnlyPayload,
      { username: 'janidudevstudio', accountId: '6b0ea00f7f09f854bbd20ddf' },
      'instagram'
    );
    expect(msgId.username).toBeNull();
    expect(msgId.displayName).toBe('𝖣𝗁𝖺𝗄𝗌𝗁𝗂𝗍𝗁𝖺 🐳🔥');

    // Placeholder & malformed handle checks
    expect(isValidPlatformUsername('_')).toBe(false);
    expect(isValidPlatformUsername('contact')).toBe(false);
    expect(isValidPlatformUsername('commenter')).toBe(false);
    expect(isValidPlatformUsername('__deleted__abc')).toBe(false);
    expect(isValidPlatformUsername('_hasmaliiiii_')).toBe(true);
    expect(isValidPlatformUsername('dhakshitha.y')).toBe(true);
  });

  it('enforces strict natural punctuation (zero em/en dashes, preserves URLs and legitimate hyphens)', () => {
    const fixed1 = normalizeCustomerPunctuation("Thanks for reaching out — I'd be happy to help!");
    expect(fixed1).not.toMatch(/[—–]/);
    expect(fixed1).toContain('Thanks for reaching out!');

    const fixed2 = normalizeCustomerPunctuation(
      'Absolutely — we build mobile-first websites. Check https://janidudev.com/my-work-demo — let me know!'
    );
    expect(fixed2).not.toMatch(/[—–]/);
    expect(fixed2).toContain('mobile-first');
    expect(fixed2).toContain('https://janidudev.com/my-work-demo');

    // Bullet-point essays are rejected for ordinary conversational replies
    const bulletCheck = validateCustomerReplyText('Sure! Here are options:\n- Basic site\n- Pro site', {
      kind: 'dm',
      allowBullets: false,
    });
    expect(bulletCheck.valid).toBe(false);
    expect(bulletCheck.failureKind).toBe('formatting');

    // JSON extraction + normalization succeeds cleanly
    const jsonExtracted = extractAndValidateAiReply(
      '{"final_reply":"Absolutely — we can build your portfolio with a private admin dashboard!"}',
      { kind: 'dm' }
    );
    expect(jsonExtracted.valid).toBe(true);
    expect(jsonExtracted.replyText).not.toMatch(/[—–]/);
  });

  it('understands emoji-only comments & messages without misclassifying as empty or purchase intent', () => {
    for (const emoji of ['🔥🔥🔥', '❤️', '😍😍', '👏👏👏', '😂']) {
      const c = classifyIncomingComment(emoji);
      expect(c.isEmojiOnly).toBe(true);
      expect(c.category).toBe('compliment');
      expect(c.shouldReply).toBe(true);
      expect(c.relationshipHint).toBe('general'); // NEVER purchase intent!
    }

    const wave = classifyIncomingComment('👋');
    expect(wave.isEmojiOnly).toBe(true);
    expect(wave.emojiIntent).toBe('greeting');
    expect(wave.shouldReply).toBe(true);

    const thumb = analyzeEmojiMessage('👍');
    expect(thumb.isEmojiOnly).toBe(true);
    expect(thumb.intent).toBe('acknowledgement');

    // Angry / offensive emojis must escalate and NOT auto-reply
    const angry = classifyIncomingComment('😡👎');
    expect(angry.requiresAttention).toBe(true);
    expect(angry.shouldReply).toBe(false);
  });

  it('regenerates overly long AI replies safely instead of failing immediately', async () => {
    const ing = await rt.unifiedInbox.ingestInboundMessage({
      externalConversationId: 'ig_regen_test_1',
      externalMessageId: 'ig_regen_msg_1',
      platform: 'instagram',
      accountId: 'acc_ig_regen',
      accountUsername: 'janidudevstudio',
      kind: 'dm',
      senderId: 'cust_101',
      senderUsername: 'dhakshitha.y',
      senderName: 'Dhakshitha',
      bodyText: 'How much for a portfolio with an admin dashboard that I can update my image gallery and projects?',
      allowAutoReply: false,
    });
    const conv = (await rt.unifiedInbox.getConversationById(ing.conversationId))!;
    const history = await rt.unifiedInbox.getConversationMessages(ing.conversationId);

    const routeSpy = vi
      .spyOn(rt.aiRouter, 'route')
      .mockResolvedValueOnce({
        success: true,
        outputText: JSON.stringify({ final_reply: 'A '.repeat(500) + 'way too long essay.' }),
        connectionId: 'conn_1',
        modelId: 'auto',
        latencyMs: 120,
        resolvedVia: 'budget_api',
        reason: 'ok',
      })
      .mockResolvedValueOnce({
        success: true,
        outputText: JSON.stringify({
          final_reply:
            "Absolutely! We can build a portfolio with a private admin dashboard so you can update your gallery and projects easily. We'd love to prepare a free demo too. What type of work do you want to showcase?",
        }),
        connectionId: 'conn_1',
        modelId: 'auto',
        latencyMs: 110,
        resolvedVia: 'budget_api',
        reason: 'ok',
      });

    const res = await rt.unifiedInbox.draftReply({
      conversation: conv,
      history,
      incomingText: conv.latestMessageText!,
      category: 'pricing_question',
    });

    expect(res.isAiGenerated).toBe(true);
    expect(res.regenerationAttempts).toBe(1);
    expect(res.draftText).toContain('admin dashboard');
    expect(res.draftText).not.toMatch(/[—–]/);
    routeSpy.mockRestore();
  });

  it('keeps read state independent from answer state, supports archive/restore, and enforces local deletion checkpoints', async () => {
    const t1 = '2026-12-01T18:00:00.000Z';
    const ing = await rt.unifiedInbox.ingestInboundMessage({
      externalConversationId: 'ig_mgmt_conv_1',
      externalMessageId: 'ig_mgmt_msg_1',
      platform: 'instagram',
      accountId: 'acc_ig_1',
      accountUsername: 'janidudevstudio',
      kind: 'dm',
      senderId: 'user_55',
      senderUsername: 'maya_designs',
      senderName: 'Maya',
      bodyText: 'Hi! Do you build portfolio websites?',
      createdAt: t1,
      allowAutoReply: false,
    });
    expect(ing.imported).toBe(true);

    // Initially unread AND awaiting reply
    let conv = (await rt.unifiedInbox.getConversationById(ing.conversationId))!;
    expect(conv.isRead).toBe(false);
    expect(conv.answerState).toBe('awaiting_ai');

    // Marking as read MUST NOT change answerState!
    conv = await rt.unifiedInbox.updateConversation(conv.id, { isRead: true, unreadCount: 0 });
    expect(conv.isRead).toBe(true);
    expect(conv.answerState).toBe('awaiting_ai');

    // Archive removes from active inbox and shows under archived tab
    await rt.unifiedInbox.updateConversation(conv.id, { archived: true });
    const activeList = await rt.unifiedInbox.listConversations({ tab: 'all' });
    expect(activeList.some((c) => c.id === conv.id)).toBe(false);
    const archivedList = await rt.unifiedInbox.listConversations({ tab: 'archived' });
    expect(archivedList.some((c) => c.id === conv.id)).toBe(true);

    // Restore brings it back to active inbox
    await rt.unifiedInbox.updateConversation(conv.id, { archived: false });
    const restoredList = await rt.unifiedInbox.listConversations({ tab: 'all' });
    expect(restoredList.some((c) => c.id === conv.id)).toBe(true);

    // Local Delete prevents historical message from reappearing during sync
    const delRes = await rt.unifiedInbox.deleteConversation(conv.id, { ignoreFutureMessages: false });
    expect(delRes.deleted).toBe(true);
    expect(await rt.unifiedInbox.getConversationById(conv.id)).toBeNull();

    const replayOld = await rt.unifiedInbox.ingestInboundMessage({
      externalConversationId: 'ig_mgmt_conv_1',
      externalMessageId: 'ig_mgmt_msg_old_replay',
      platform: 'instagram',
      accountId: 'acc_ig_1',
      accountUsername: 'janidudevstudio',
      kind: 'dm',
      senderId: 'user_55',
      senderUsername: 'maya_designs',
      bodyText: 'Old historical message',
      createdAt: t1,
      allowAutoReply: false,
    });
    expect(replayOld.imported).toBe(false);

    // Genuinely new message AFTER deletion timestamp reopens the conversation!
    const futureTs = new Date(Date.now() + 60_000).toISOString();
    const newMsg = await rt.unifiedInbox.ingestInboundMessage({
      externalConversationId: 'ig_mgmt_conv_1',
      externalMessageId: 'ig_mgmt_msg_new_future',
      platform: 'instagram',
      accountId: 'acc_ig_1',
      accountUsername: 'janidudevstudio',
      kind: 'dm',
      senderId: 'user_55',
      senderUsername: 'maya_designs',
      bodyText: 'Hey, following up on my website!',
      createdAt: futureTs,
      allowAutoReply: false,
    });
    expect(newMsg.imported).toBe(true);
  });

  it('reports honest TikTok capabilities (Personal Account -> business_account_required, Comments -> available)', async () => {
    await rt.dbCtx.pool.query(
      `INSERT INTO social_accounts (
         id, platform, external_provider, account_identifier, username, display_name, status,
         connection_health, connection_type, granted_permissions_json, account_type, integration_lane,
         account_metadata_json, created_at, updated_at
       ) VALUES (
         'tt_cap_test', 'tiktok', 'zernio', 'acc_tt_personal', 'janidu_dev', 'Janidu | Web Developer', 'verified',
         'connected', 'zernio_managed', '["comment.list","comment.list.manage","message.list.read","message.list.send"]',
         'personal', 'business', '{"isBusinessAccount":false}', NOW()::text, NOW()::text
       ) ON CONFLICT (id) DO UPDATE SET account_type='personal', integration_lane='business', account_metadata_json='{"isBusinessAccount":false}'`
    );

    const overview = await rt.unifiedInbox.getOverviewStats();
    const tt = overview.connectedAccounts.find((a) => a.platform === 'tiktok');
    expect(tt).toBeDefined();
    expect(tt?.commentsCapability).toBe('available');
    expect(tt?.dmsCapability).toBe('business_account_required');
    expect(tt?.canReplyMessages).toBe(false);
    expect(tt?.dmsReason).toContain('Personal Account');
  });
});
