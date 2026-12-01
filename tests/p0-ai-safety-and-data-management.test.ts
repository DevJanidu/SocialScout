import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAppRuntime, type AppRuntime } from '@core/container';
import {
  extractAndValidateAiReply,
  stripThinkingTags,
  validateCustomerReplyText,
} from '@core/social/reply-validator';

describe('P0 AI Reply Leakage Protection, Self-Reply Guard & Workspace Data Management (PostgreSQL)', () => {
  const schema = `test_p0_safety_${Date.now()}`;
  const tmpDir = path.join(os.tmpdir(), `socialscout-${schema}`);
  let rt: AppRuntime;

  beforeAll(async () => {
    fs.mkdirSync(tmpDir, { recursive: true });
    rt = await createAppRuntime({
      dataDir: tmpDir,
      dbSchema: schema,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
      seedDefaultCampaign: false,
      migrateLegacySqlite: false,
    });
  });

  afterAll(async () => {
    await rt.dbCtx.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
    await rt.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('blocks leaked thinking/instructions, numbered rule lists, malformed JSON, errors, and secrets', () => {
    const exactIncidentLeak =
      'The user wants me to act as a B2B sales assistant for JaniduDev. I need to follow specific brand tone and rules:\n1. Never mention being an AI.\n2. Keep replies under 3 sentences.';
    expect(validateCustomerReplyText(exactIncidentLeak).valid).toBe(false);
    expect(extractAndValidateAiReply(exactIncidentLeak).valid).toBe(false);

    // Stripping <think> tags leaves valid JSON extractable
    const withThink =
      '<think>The user wants a friendly reply about pricing. Let me draft one.</think>\n{"final_reply": "Thanks for reaching out! Our websites start at an affordable range depending on what you need — would you like a free concept preview?"}';
    expect(stripThinkingTags(withThink)).toContain('"final_reply"');
    const extracted = extractAndValidateAiReply(withThink);
    expect(extracted.valid).toBe(true);
    expect(extracted.replyText).toContain('Thanks for reaching out!');
    expect(extracted.replyText).not.toContain('The user wants');

    // Malformed JSON rejected
    expect(extractAndValidateAiReply('{"final_reply": "unterminated').valid).toBe(false);
    expect(validateCustomerReplyText('{"final_reply": "raw json leak"}').valid).toBe(false);

    // Provider error & secret leaks rejected
    expect(validateCustomerReplyText('Error 429: rate_limit_exceeded on provider FreeLLMAPI').valid).toBe(false);
    expect(validateCustomerReplyText('Here is my key sk-1234567890abcdefghijklmnop').valid).toBe(false);
    expect(validateCustomerReplyText('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef.123456').valid).toBe(false);

    // Clean customer-facing message passes
    const clean = validateCustomerReplyText('Thanks so much! Glad you liked the design.');
    expect(clean.valid).toBe(true);
  });

  it('blocks leaked AI output in draftReply() and enforces hard pre-send gate in sendReply()', async () => {
    const ingested = await rt.unifiedInbox.ingestInboundMessage({
      externalConversationId: 'tt_p0_conv_1',
      externalMessageId: 'tt_p0_msg_1',
      platform: 'tiktok',
      accountId: 'tt_acc_p0',
      accountUsername: 'janidu_dev',
      kind: 'comment_thread',
      postId: 'post_p0_1',
      senderHandle: 'happy_viewer_99',
      senderName: 'Happy Viewer',
      bodyText: 'Nice work!!!',
    });
    expect(ingested.imported).toBe(true);

    // Compliment must NOT be escalated to potential_client
    const conv = await rt.unifiedInbox.getConversationById(ingested.conversationId);
    expect(conv).toBeTruthy();
    expect(conv?.relationshipStatus).toBe('general');

    const history = await rt.unifiedInbox.getConversationMessages(ingested.conversationId);

    // Mock AI router returning leaked reasoning text -> draftReply MUST reject it
    const spy = vi.spyOn(rt.aiRouter, 'route').mockResolvedValueOnce({
      success: true,
      outputText:
        'The user wants me to act as a B2B sales assistant for JaniduDev. I need to follow specific brand tone and rules: 1. Be concise.',
      connectionId: 'conn_test',
      modelId: 'auto',
      latencyMs: 250,
      resolvedVia: 'budget_api',
      reason: 'ok',
    });

    const blockedDraft = await rt.unifiedInbox.draftReply({
      conversation: conv!,
      history,
      incomingText: 'Nice work!!!',
      category: 'compliment',
    });
    expect(blockedDraft.draftText).toBe('');
    expect(blockedDraft.isAiGenerated).toBe(false);
    spy.mockRestore();

    // Mock AI router returning valid JSON with <think> wrapper -> draftReply extracts clean reply
    const spyOk = vi.spyOn(rt.aiRouter, 'route').mockResolvedValueOnce({
      success: true,
      outputText:
        '<think>Short warm thank-you for a compliment.</think>{"final_reply": "Thank you so much! Really glad you liked it."}',
      connectionId: 'conn_test',
      modelId: 'auto',
      latencyMs: 180,
      resolvedVia: 'budget_api',
      reason: 'ok',
    });

    const okDraft = await rt.unifiedInbox.draftReply({
      conversation: conv!,
      history,
      incomingText: 'Nice work!!!',
      category: 'compliment',
    });
    expect(okDraft.draftText).toBe('Thank you so much! Really glad you liked it.');
    expect(okDraft.isAiGenerated).toBe(true);
    spyOk.mockRestore();

    // Pre-send gate in sendReply() MUST block leaked instructions and never deliver
    const blockedSend = await rt.unifiedInbox.sendReply({
      conversationId: ingested.conversationId,
      replyText: 'The user wants me to act as a B2B sales assistant for JaniduDev. 1. Follow these rules.',
      isAiGenerated: true,
    });
    expect(blockedSend.sent).toBe(false);
    expect(blockedSend.error).toMatch(/Blocked by reply safety validator/i);
  });

  it('prevents self-replies by username, displayName (Janidu__Web_Developer), accountId, and outbound echo guard', async () => {
    // Seed connected TikTok account matching the real incident profile
    await rt.dbCtx.pool.query(
      `INSERT INTO social_accounts
         (id, platform, account_identifier, username, display_name, external_provider, status, created_at, updated_at)
       VALUES
         ('sa_tt_p0', 'tiktok', 'tt_acc_live_1', 'janidu_dev', 'Janidu | Web Developer', 'zernio', 'verified', NOW(), NOW())
       ON CONFLICT (id) DO NOTHING`
    );

    // 1. Exact incident display_name echo: Janidu__Web_Developer
    const selfByDisplayName = await rt.unifiedInbox.ingestInboundMessage({
      externalConversationId: 'tt_self_conv_1',
      externalMessageId: 'tt_self_msg_1',
      platform: 'tiktok',
      accountId: 'tt_acc_live_1',
      accountUsername: 'janidu_dev',
      kind: 'comment_thread',
      postId: 'post_self_1',
      senderHandle: 'Janidu__Web_Developer',
      senderName: 'Janidu | Web Developer',
      bodyText: 'Really appreciate that, thank you!',
    });
    expect(selfByDisplayName.imported).toBe(false);
    expect(selfByDisplayName.autoReplied).toBe(false);

    // 2. Direct username match
    const selfByUsername = await rt.unifiedInbox.ingestInboundMessage({
      externalConversationId: 'tt_self_conv_1',
      externalMessageId: 'tt_self_msg_2',
      platform: 'tiktok',
      accountId: 'tt_acc_live_1',
      accountUsername: 'janidu_dev',
      kind: 'comment_thread',
      postId: 'post_self_1',
      senderHandle: '@janidu_dev',
      bodyText: 'Another self comment',
    });
    expect(selfByUsername.imported).toBe(false);

    // 3. Outbound Echo Guard: record an outbound reply, then re-ingest identical text under a different alias
    const customerConv = await rt.unifiedInbox.ingestInboundMessage({
      externalConversationId: 'tt_echo_conv_1',
      externalMessageId: 'tt_echo_msg_1',
      platform: 'tiktok',
      accountId: 'tt_acc_live_1',
      accountUsername: 'janidu_dev',
      kind: 'comment_thread',
      postId: 'post_echo_1',
      senderHandle: 'real_client_1',
      bodyText: 'How much for a business website?',
    });
    expect(customerConv.imported).toBe(true);

    const uniqueOutboundText = 'We build tailored business websites with a free concept preview first — happy to share details!';
    await rt.dbCtx.pool.query(
      `INSERT INTO inbox_messages
         (id, conversation_id, external_message_id, platform, account_id, message_type, direction, sender_handle, body_text, delivery_status, created_at)
       VALUES
         ('msg_out_echo_1', $1, 'ext_out_echo_1', 'tiktok', 'tt_acc_live_1', 'comment_reply', 'outbound', 'janidu_dev', $2, 'sent', NOW())`,
      [customerConv.conversationId, uniqueOutboundText]
    );

    const echoAttempt = await rt.unifiedInbox.ingestInboundMessage({
      externalConversationId: 'tt_echo_conv_1',
      externalMessageId: 'tt_echo_msg_reingested',
      platform: 'tiktok',
      accountId: 'tt_acc_live_1',
      accountUsername: 'janidu_dev',
      kind: 'comment_thread',
      postId: 'post_echo_1',
      senderHandle: 'some_unknown_alias',
      bodyText: uniqueOutboundText,
    });
    expect(echoAttempt.imported).toBe(false);
    expect(echoAttempt.autoReplied).toBe(false);
  });

  it('DataManagementService: storage overview, cache clear, Clear Workspace Data (preserves creds/accounts/KB), and Full Factory Reset', async () => {
    // Seed operational + config records
    await rt.dbCtx.pool.query(
      `INSERT INTO businesses
         (id, name, normalized_name, country, industry, discovery_source, discovered_at, dedupe_key, created_at, updated_at)
       VALUES
         ('biz_dm_1', 'Test Cafe', 'test cafe', 'Sri Lanka', 'Cafe', 'exa', NOW(), 'dedupe_test_cafe_1', NOW(), NOW())
       ON CONFLICT (id) DO NOTHING`
    );
    await rt.dbCtx.pool.query(
      `INSERT INTO leads (id, business_id, score, stage, created_at, updated_at)
       VALUES ('lead_dm_1', 'biz_dm_1', 85, 'qualified', NOW(), NOW())
       ON CONFLICT (id) DO NOTHING`
    );
    await rt.dbCtx.pool.query(
      `INSERT INTO ai_connections (id, provider_type, name, auth_method, enabled, status, created_at, updated_at)
       VALUES ('ai_conn_keep', 'freellmapi', 'FreeLLMAPI Keep', 'api_key', true, 'connected', NOW(), NOW())
       ON CONFLICT (id) DO NOTHING`
    );

    // Create a temporary screenshot file
    const shotsDir = path.join(tmpDir, 'screenshots');
    fs.mkdirSync(shotsDir, { recursive: true });
    fs.writeFileSync(path.join(shotsDir, 'temp-shot.png'), 'fake-png-bytes');

    const overviewBefore = await rt.dataManagement.getStorageOverview();
    expect(overviewBefore.businessesCount).toBeGreaterThanOrEqual(1);
    expect(overviewBefore.qualifiedLeadsCount).toBeGreaterThanOrEqual(1);
    expect(overviewBefore.conversationsCount).toBeGreaterThanOrEqual(1);
    expect(overviewBefore.screenshotsCount).toBe(1);

    // 1. Clear temporary caches removes screenshots without deleting DB rows
    const cacheRes = await rt.dataManagement.clearTemporaryCaches();
    expect(cacheRes.deletedFiles).toBe(1);
    expect(fs.existsSync(path.join(shotsDir, 'temp-shot.png'))).toBe(false);

    // 2. Clear Workspace Data (start_fresh) removes operational data while preserving ALL connections & config
    const clearRes = await rt.dataManagement.clearWorkspaceData({ inboxMode: 'start_fresh' });
    expect(clearRes.ok).toBe(true);
    expect(clearRes.inboxSyncBoundary).toBeTruthy();

    const overviewAfterClear = await rt.dataManagement.getStorageOverview();
    expect(overviewAfterClear.businessesCount).toBe(0);
    expect(overviewAfterClear.qualifiedLeadsCount).toBe(0);
    expect(overviewAfterClear.conversationsCount).toBe(0);
    expect(overviewAfterClear.messagesCount).toBe(0);

    // Verify preserved tables are still intact
    const [sa, ai, kb] = await Promise.all([
      rt.dbCtx.pool.query(`SELECT COUNT(*)::int AS c FROM social_accounts`),
      rt.dbCtx.pool.query(`SELECT COUNT(*)::int AS c FROM ai_connections`),
      rt.dbCtx.pool.query(`SELECT COUNT(*)::int AS c FROM business_knowledge_base`),
    ]);
    expect(sa.rows[0].c).toBeGreaterThanOrEqual(1);
    expect(ai.rows[0].c).toBeGreaterThanOrEqual(1);
    expect(kb.rows[0].c).toBeGreaterThanOrEqual(1);

    // 3. Full Factory Reset requires exact phrase 'RESET SOCIALSCOUT'
    await expect(rt.dataManagement.fullFactoryReset('wrong phrase')).rejects.toThrow(/RESET SOCIALSCOUT/);

    const resetRes = await rt.dataManagement.fullFactoryReset('RESET SOCIALSCOUT');
    expect(resetRes.ok).toBe(true);

    const [saAfter, aiAfter, migrationsAfter] = await Promise.all([
      rt.dbCtx.pool.query(`SELECT COUNT(*)::int AS c FROM social_accounts WHERE status = 'verified'`),
      rt.dbCtx.pool.query(`SELECT COUNT(*)::int AS c FROM ai_connections`),
      rt.dbCtx.pool.query(`SELECT COUNT(*)::int AS c FROM _schema_migrations`),
    ]);
    expect(saAfter.rows[0].c).toBe(0);
    expect(aiAfter.rows[0].c).toBe(0);
    expect(migrationsAfter.rows[0].c).toBeGreaterThan(0);
  });
});
