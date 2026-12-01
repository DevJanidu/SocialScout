import crypto from 'node:crypto';
import { eq, desc } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import { businesses, engagementDrafts, engagementHistory, leads } from '../database/schema';
import type { IntelligenceRouter } from '../ai/router';
import type { AppLogger } from '../logging/logger';
import type { SocialPlatform } from '../../shared/constants/domain';
import type { EngagementDraftDTO } from '../../shared/types';
import {
  createEngagementDraftSchema,
  type CreateEngagementDraftInput,
} from '../../shared/schemas';

export class EngagementService {
  constructor(
    private readonly db: AppDatabase,
    private readonly router: IntelligenceRouter,
    private readonly logger: AppLogger
  ) {}

  async listDrafts(): Promise<EngagementDraftDTO[]> {
    const [draftRows, leadRows, bizRows] = await Promise.all([
      this.db.select().from(engagementDrafts).orderBy(desc(engagementDrafts.createdAt)),
      this.db.select().from(leads),
      this.db.select().from(businesses),
    ]);
    const leadToBizId = new Map(leadRows.map((l) => [l.id, l.businessId]));
    const bizMap = new Map(bizRows.map((b) => [b.id, b.name]));

    return draftRows.map((d) => ({
      id: d.id,
      leadId: d.leadId,
      businessName: bizMap.get(leadToBizId.get(d.leadId) ?? '') ?? 'Unknown business',
      platform: d.platform as SocialPlatform,
      targetUrl: d.targetUrl,
      contentContext: d.contentContext,
      draftText: d.draftText,
      status: d.status as EngagementDraftDTO['status'],
      generatedBy: d.generatedBy as EngagementDraftDTO['generatedBy'],
      createdAt: d.createdAt,
    }));
  }

  async createDraft(rawInput: CreateEngagementDraftInput): Promise<EngagementDraftDTO> {
    const input = createEngagementDraftSchema.parse(rawInput);

    const leadRows = await this.db
      .select()
      .from(leads)
      .where(eq(leads.id, input.leadId))
      .limit(1);
    const lead = leadRows[0];
    if (!lead) throw new Error(`Lead not found: ${input.leadId}`);

    const bizRows = await this.db
      .select()
      .from(businesses)
      .where(eq(businesses.id, lead.businessId))
      .limit(1);
    const biz = bizRows[0];

    const dedupeHash = crypto
      .createHash('sha256')
      .update(`${input.leadId}|${input.platform}|${input.contentContext.trim().toLowerCase()}`)
      .digest('hex')
      .slice(0, 32);

    const existing = await this.db
      .select()
      .from(engagementDrafts)
      .where(eq(engagementDrafts.dedupeHash, dedupeHash))
      .limit(1);
    if (existing.length > 0) {
      throw new Error('A draft for this lead and post context already exists (duplicate prevented)');
    }

    let draftText = `Really appreciate the craftsmanship here, ${biz?.name ?? 'team'}! Clear presentation like this stands out in ${biz?.city ?? 'your area'}.`;
    let generatedBy: EngagementDraftDTO['generatedBy'] = 'deterministic';

    if (input.useAi) {
      const routed = await this.router.route({
        category: 'comment_drafting',
        systemPrompt:
          'Write one short, genuine, respectful comment (max 25 words) from a freelance web developer praising a local business post. Never impersonate a customer, never fabricate visiting the business, and do not hard-sell.',
        prompt: `Business: ${biz?.name ?? 'Local business'} (${biz?.industry ?? 'service'}, ${biz?.city ?? biz?.country ?? ''}). Post context: ${input.contentContext}`,
        maxOutputTokens: 80,
      });
      if (routed.success && routed.outputText?.trim()) {
        draftText = routed.outputText.trim().replace(/^["']|["']$/g, '');
        generatedBy = 'ai';
      }
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    await this.db.insert(engagementDrafts).values({
      id,
      leadId: input.leadId,
      platform: input.platform,
      targetUrl: input.targetUrl ?? null,
      contentContext: input.contentContext,
      draftText,
      status: 'draft',
      generatedBy,
      dedupeHash,
      createdAt: now,
      updatedAt: now,
    });

    this.logger.info(
      'engagement',
      `Created user-assisted ${input.platform} engagement draft for "${biz?.name ?? input.leadId}" (${generatedBy})`,
      { draftId: id, leadId: input.leadId }
    );

    return {
      id,
      leadId: input.leadId,
      businessName: biz?.name ?? 'Unknown business',
      platform: input.platform,
      targetUrl: input.targetUrl ?? null,
      contentContext: input.contentContext,
      draftText,
      status: 'draft',
      generatedBy,
      createdAt: now,
    };
  }

  async updateDraftStatus(
    id: string,
    status: EngagementDraftDTO['status']
  ): Promise<EngagementDraftDTO> {
    const now = new Date().toISOString();
    const existing = await this.db
      .select()
      .from(engagementDrafts)
      .where(eq(engagementDrafts.id, id))
      .limit(1);
    const row = existing[0];
    if (!row) throw new Error(`Engagement draft not found: ${id}`);

    await this.db
      .update(engagementDrafts)
      .set({ status, updatedAt: now })
      .where(eq(engagementDrafts.id, id));

    if (status === 'user_completed') {
      await this.db.insert(engagementHistory).values({
        id: crypto.randomUUID(),
        leadId: row.leadId,
        draftId: row.id,
        platform: row.platform,
        actionType: 'comment',
        executionMode: 'user_assisted',
        targetUrl: row.targetUrl,
        contentText: row.draftText,
        outcome: 'completed_by_user',
        executedAt: now,
      });
      await this.db
        .update(leads)
        .set({ stage: 'engaged', updatedAt: now })
        .where(eq(leads.id, row.leadId));
    }

    const list = await this.listDrafts();
    return list.find((d) => d.id === id)!;
  }
}
