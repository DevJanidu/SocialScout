import { describe, it, expect, afterAll } from 'vitest';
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
import { detectAvailableBrowsers, resolveTrustedBrowserBinary } from '../src/core/browser/browser-manager';
import { BrowserConnectionService, classifySocialPageState } from '../src/core/social/browser-connection-service';
import {
  RelationshipEngagementService,
  isGenericComment,
  isLikelyBusinessProfileMatch,
  parseAiCommentResponse,
  validateSocialProfileUrl,
} from '../src/core/social/relationship-engagement-service';
import { sanitizeBusinessName, validateAndNormalizeBusinessIdentity } from '../src/core/discovery/social-first-discovery';
import { validateCustomerReplyText } from '../src/core/social/reply-validator';

describe('Post-qualification intelligence, profile validation & browser reliability', () => {
  const tempDirs: string[] = [];
  const dbContexts: DatabaseContext[] = [];

  afterAll(async () => {
    for (const ctx of dbContexts) {
      await ctx.close().catch(() => undefined);
    }
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects generic TikTok/Instagram titles and video titles as business names', () => {
    expect(sanitizeBusinessName('TikTok - Make Your Day')).toBeNull();
    expect(sanitizeBusinessName('Make Your Day')).toBeNull();
    expect(sanitizeBusinessName("Sorry, this page isn't available.")).toBeNull();
    expect(sanitizeBusinessName('Mastering the Graduation Haircut Technique')).toBeNull();
    expect(sanitizeBusinessName('Disrespectful Milano Nail Salon Experience in Houston')).toBeNull();
    expect(sanitizeBusinessName('Glow Aesthetics & MedSpa | Instagram')).toBe('Glow Aesthetics & MedSpa');

    const badIdentity = validateAndNormalizeBusinessIdentity({
      rawTitle: 'TikTok - Make Your Day',
      handle: 'randomcreator99',
      snippet: 'Watch trending videos on TikTok',
      profileUrl: 'https://www.tiktok.com/@randomcreator99',
      industry: 'Hair Salon',
    });
    expect(badIdentity.valid).toBe(false);
  });

  it('validates real social profile URLs and detects identity mismatches without guessing handles', () => {
    expect(validateSocialProfileUrl('https://www.instagram.com/serenitybeautybar/', 'instagram')).toEqual({
      valid: true,
      handle: 'serenitybeautybar',
      canonicalUrl: 'https://www.instagram.com/serenitybeautybar/',
    });
    expect(validateSocialProfileUrl('https://www.instagram.com/explore/tags/hair/', 'instagram').valid).toBe(false);
    expect(validateSocialProfileUrl('https://www.tiktok.com/discover/salon', 'tiktok').valid).toBe(false);
    expect(validateSocialProfileUrl('https://www.tiktok.com/@glowstudio', 'tiktok')).toEqual({
      valid: true,
      handle: 'glowstudio',
      canonicalUrl: 'https://www.tiktok.com/@glowstudio',
    });

    const mismatch = isLikelyBusinessProfileMatch({
      businessName: 'Permanent Cosmetics by Nancy',
      industry: 'Beauty Salon',
      city: 'Houston',
      handle: 'megaone',
      displayName: 'MegaOne Gaming',
      bio: 'Daily gaming clips and highlights',
    });
    expect(mismatch.matches).toBe(false);

    const matched = isLikelyBusinessProfileMatch({
      businessName: 'Serenity Beauty Bar',
      industry: 'Beauty Salon',
      city: 'Austin',
      handle: 'serenitybeautybar',
      displayName: 'Serenity Beauty Bar',
      bio: 'Lashes, brows & facials in Austin',
    });
    expect(matched.matches).toBe(true);
  });

  it('classifies TikTok slider verification challenges, deleted IG/TikTok pages, private profiles, and auth walls', () => {
    const ttCaptcha = classifySocialPageState({
      platform: 'tiktok',
      url: 'https://www.tiktok.com/@somebiz',
      title: 'TikTok',
      bodyText: 'Drag the slider to fit the puzzle and verify to continue',
      hasChallengeDom: true,
    });
    expect(ttCaptcha.classification).toBe('verification_challenge');

    const igDeleted = classifySocialPageState({
      platform: 'instagram',
      url: 'https://www.instagram.com/deadaccount/',
      title: 'Page not found • Instagram',
      bodyText: "Sorry, this page isn't available. The link you followed may be broken.",
    });
    expect(igDeleted.classification).toBe('deleted_or_renamed');

    const ttDeleted = classifySocialPageState({
      platform: 'tiktok',
      url: 'https://www.tiktok.com/@ghostshop',
      title: 'TikTok',
      bodyText: "Couldn't find this account. Looking for videos? Try browsing our trending creators.",
    });
    expect(ttDeleted.classification).toBe('deleted_or_renamed');

    const igPrivate = classifySocialPageState({
      platform: 'instagram',
      url: 'https://www.instagram.com/privatebiz/',
      title: 'Private Biz (@privatebiz)',
      bodyText: 'This account is private. Follow to see their photos and videos.',
    });
    expect(igPrivate.classification).toBe('private_profile');
  });

  it('detects available browsers cleanly and falls back safely when Brave executable is missing', async () => {
    const detected = await detectAvailableBrowsers(null);
    expect(detected.map((d) => d.id)).toEqual(['msedge', 'chrome', 'chromium', 'brave']);
    const braveOpt = detected.find((d) => d.id === 'brave')!;
    expect(braveOpt.officialSupport).toBe(false);
    expect(braveOpt.note.toLowerCase()).toContain('does not prevent');

    const resolvedBrave = resolveTrustedBrowserBinary('brave', 'C:\\NonExistent\\brave.exe');
    if (braveOpt.available) {
      expect(resolvedBrave.channel).toBe('brave');
      expect(resolvedBrave.executablePath).toBe(braveOpt.executablePath);
    } else {
      expect(['msedge', 'chrome', 'chromium']).toContain(resolvedBrave.channel);
      expect(resolvedBrave.fallbackReason).toBeTruthy();
    }
  });

  it('parses AI comment JSON cleanly, blocks generic praise, and removes em/en dashes', () => {
    const parsed = parseAiCommentResponse(
      '{"analysisSummary":"Shows a balayage color refresh — warm honey tones.","comment":"Those warm honey balayage tones look super natural — love how soft the blend came out!"}'
    );
    expect(parsed.analysisSummary).not.toContain('—');
    expect(parsed.comment).toBeTruthy();

    const validated = validateCustomerReplyText(parsed.comment!, { kind: 'comment_thread', maxLength: 220 });
    expect(validated.valid).toBe(true);
    expect(validated.replyText).not.toMatch(/[—–]/);
    expect(isGenericComment(validated.replyText)).toBe(false);

    expect(isGenericComment('Amazing work!')).toBe(true);
    expect(isGenericComment('Love this!')).toBe(true);
    expect(isGenericComment('Great attention to detail here — really clean work!')).toBe(true);
  });

  it('separates profile reviews from confirmed social interactions, pauses only TikTok on verification, and prevents AI flapping', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-postqual-test-'));
    tempDirs.push(tmpDir);

    const dbCtx = await createDatabase(path.join(tmpDir, 'test.db'));
    dbContexts.push(dbCtx);
    await dbCtx.runMigrations();

    const logger = createAppLogger({ db: dbCtx.db, silent: true });
    const secrets = new EncryptedFileSecretStore(tmpDir);
    const registry = new AIProviderRegistry(dbCtx.db, secrets, logger);
    const cache = new AIRequestCache(dbCtx.db);
    const usage = new AIUsageTracker(dbCtx.db);
    const router = new IntelligenceRouter(registry, cache, usage, logger);
    const browserConns = new BrowserConnectionService(dbCtx, tmpDir, logger);
    const rels = new RelationshipEngagementService(dbCtx, router, logger, { browserConnections: browserConns });

    const now = new Date().toISOString();
    const bizId = crypto.randomUUID();
    const leadId = crypto.randomUUID();
    await dbCtx.pool.query(
      `INSERT INTO businesses (id, name, normalized_name, dedupe_key, country, city, industry, instagram_url, tiktok_url, discovery_source, verification_status, discovered_at, created_at, updated_at)
       VALUES ($1,'Luxe Brow Studio','luxe brow studio','luxe_brow_studio:us:austin','US','Austin','Beauty Salon','https://www.instagram.com/luxebrowstudio/','https://www.tiktok.com/@luxebrowstudio','test','verified',$2,$2,$2)`,
      [bizId, now]
    );
    await dbCtx.pool.query(
      `INSERT INTO leads (id, business_id, score, stage, crm_stage, primary_platform, website_status, created_at, updated_at)
       VALUES ($1,$2,88,'qualified','qualified','both','no_verified_website',$3,$3)`,
      [leadId, bizId, now]
    );

    // Seed one profile_review, one IG comment, and one TikTok like item
    const reviewId = crypto.randomUUID();
    const igCommentId = crypto.randomUUID();
    const ttLikeId = crypto.randomUUID();
    await dbCtx.pool.query(
      `INSERT INTO engagement_queue_items (id, business_id, lead_id, platform, action_type, workflow_state, profile_url, status, dedupe_key, created_at, updated_at)
       VALUES ($1,$2,$3,'instagram','profile_review','profile_review_required','https://www.instagram.com/luxebrowstudio/','prepared','k1',$4,$4)`,
      [reviewId, bizId, leadId, now]
    );
    await dbCtx.pool.query(
      `INSERT INTO engagement_queue_items (id, business_id, lead_id, platform, action_type, workflow_state, post_url, suggested_text, status, dedupe_key, created_at, updated_at)
       VALUES ($1,$2,$3,'instagram','comment','comment_prepared','https://www.instagram.com/p/abc123/','Really crisp brow lamination results on that before and after.','prepared','k2',$4,$4)`,
      [igCommentId, bizId, leadId, now]
    );
    await dbCtx.pool.query(
      `INSERT INTO engagement_queue_items (id, business_id, lead_id, platform, action_type, workflow_state, post_url, status, dedupe_key, created_at, updated_at)
       VALUES ($1,$2,$3,'tiktok','like','like_opportunity','https://www.tiktok.com/@luxebrowstudio/video/123456','prepared','k3',$4,$4)`,
      [ttLikeId, bizId, leadId, now]
    );

    // 1. Confirming a profile_review MUST NOT count as a confirmed social interaction!
    const reviewed = await rels.confirmQueueItem(reviewId);
    expect(reviewed.status).toBe('reviewed');
    expect(reviewed.confirmationSource).toBe('review_only');
    expect(reviewed.previousInteractionsCount).toBe(0);

    // 2. Marking TikTok verification required pauses ONLY TikTok items, leaving Instagram untouched!
    await browserConns.markVerificationRequired('tiktok', 'TikTok slider verification required', 'https://www.tiktok.com/@luxebrowstudio');
    const queueAfterPause = await rels.listQueue();
    const ttItem = queueAfterPause.find((i) => i.id === ttLikeId)!;
    const igItem = queueAfterPause.find((i) => i.id === igCommentId)!;
    expect(ttItem.workflowState).toBe('awaiting_verification');
    expect(igItem.workflowState).toBe('comment_prepared');

    // 3. Confirming a real comment DOES increment confirmed interactions & records user_confirmed!
    const confirmedComment = await rels.confirmQueueItem(igCommentId, undefined, 'user_confirmed');
    expect(confirmedComment.status).toBe('confirmed');
    expect(confirmedComment.workflowState).toBe('confirmed');
    expect(confirmedComment.confirmationSource).toBe('user_confirmed');
    expect(confirmedComment.previousInteractionsCount).toBe(1);

    // 4. Single transient AI timeout does NOT flip an authenticated AI connection to 'offline'!
    const aiConn = await registry.createConnection({
      providerType: 'freellmapi',
      name: 'Test FreeLLMAPI',
      authMethod: 'none',
      baseUrl: 'http://127.0.0.1:31415/v1',
      defaultModel: 'auto',
      enabled: true,
    });
    await dbCtx.pool.query(
      `UPDATE ai_connections SET status='ready', auth_state='authenticated' WHERE id=$1`,
      [aiConn.id]
    );
    await registry.recordHealthFailure(aiConn.id, 'offline', 'Request timed out after 30000ms', undefined, {
      transient: true,
    });
    const afterOneTimeout = await registry.getConnection(aiConn.id);
    expect(afterOneTimeout?.status).toBe('ready');
    expect(afterOneTimeout?.health?.consecutiveFailures).toBe(1);

    await registry.recordHealthFailure(aiConn.id, 'offline', 'Request timed out after 30000ms', undefined, {
      transient: true,
    });
    const afterTwoTimeouts = await registry.getConnection(aiConn.id);
    expect(afterTwoTimeouts?.status).toBe('ready');

    // 3rd consecutive failure opens circuit cleanly
    await registry.recordHealthFailure(aiConn.id, 'offline', 'Request timed out after 30000ms', undefined, {
      transient: true,
    });
    const afterThreeTimeouts = await registry.getConnection(aiConn.id);
    expect(afterThreeTimeouts?.status).toBe('offline');
    expect(afterThreeTimeouts?.health?.circuitState).toBe('open');
    expect(afterThreeTimeouts?.health?.retryAfterAt).toBeTruthy();
  }, 25_000);
});
