import crypto from 'node:crypto';
import { eq, lt, sql } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import { aiRequestCache } from '../database/schema';
import type { AITaskCategory } from '../../shared/constants/domain';
import { redactSecretsInString } from '../security/url-guard';

export interface CachedAIResponse {
  responseText: string;
  responseJson: unknown | null;
  modelId: string;
}

/**
 * Compresses whitespace, trims noisy HTML/DOM artifacts, strips secrets,
 * and enforces strict character context budgets before calling any AI provider.
 */
export function compressPromptText(input: string, maxChars = 4000): string {
  const sanitized = redactSecretsInString(input)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (sanitized.length <= maxChars) return sanitized;
  return `${sanitized.slice(0, maxChars - 24)}\n...[truncated for budget]`;
}

export class AIRequestCache {
  private readonly inFlight = new Map<string, Promise<CachedAIResponse>>();

  constructor(private readonly db: AppDatabase) {}

  computeCacheKey(params: {
    category: AITaskCategory;
    systemPrompt?: string;
    prompt: string;
    requireJson: boolean;
  }): { cacheKey: string; promptHash: string } {
    const normalized = JSON.stringify({
      c: params.category,
      s: (params.systemPrompt ?? '').trim().toLowerCase(),
      p: params.prompt.trim().replace(/\s+/g, ' '),
      j: params.requireJson,
    });
    const promptHash = crypto.createHash('sha256').update(normalized).digest('hex');
    return {
      cacheKey: `${params.category}:${promptHash}`,
      promptHash,
    };
  }

  async get(cacheKey: string): Promise<CachedAIResponse | null> {
    const nowIso = new Date().toISOString();
    const rows = await this.db
      .select()
      .from(aiRequestCache)
      .where(eq(aiRequestCache.cacheKey, cacheKey))
      .limit(1);

    const row = rows[0];
    if (!row) return null;
    if (row.expiresAt <= nowIso) {
      await this.db.delete(aiRequestCache).where(eq(aiRequestCache.cacheKey, cacheKey));
      return null;
    }

    await this.db
      .update(aiRequestCache)
      .set({
        hitCount: sql`${aiRequestCache.hitCount} + 1`,
        lastAccessedAt: nowIso,
      })
      .where(eq(aiRequestCache.cacheKey, cacheKey));

    return {
      responseText: row.responseText,
      responseJson: row.responseJson ? JSON.parse(row.responseJson) : null,
      modelId: row.modelId,
    };
  }

  async set(params: {
    cacheKey: string;
    taskCategory: AITaskCategory;
    modelId: string;
    promptHash: string;
    responseText: string;
    responseJson?: unknown;
    ttlSeconds?: number;
  }): Promise<void> {
    const now = new Date();
    const ttl = params.ttlSeconds ?? 60 * 60 * 24 * 7; // 7 days default
    const expiresAt = new Date(now.getTime() + ttl * 1000).toISOString();
    const nowIso = now.toISOString();

    const serializedJson =
      params.responseJson !== undefined ? JSON.stringify(params.responseJson) : null;

    await this.db
      .insert(aiRequestCache)
      .values({
        cacheKey: params.cacheKey,
        taskCategory: params.taskCategory,
        modelId: params.modelId,
        promptHash: params.promptHash,
        responseText: params.responseText,
        responseJson: serializedJson,
        hitCount: 0,
        expiresAt,
        createdAt: nowIso,
        lastAccessedAt: nowIso,
      })
      .onConflictDoUpdate({
        target: aiRequestCache.cacheKey,
        set: {
          modelId: params.modelId,
          responseText: params.responseText,
          responseJson: serializedJson,
          expiresAt,
          lastAccessedAt: nowIso,
        },
      });
  }

  /**
   * Deduplicates simultaneous identical AI requests so parallel workers never pay twice.
   */
  async deduplicateInFlight<T extends CachedAIResponse>(
    cacheKey: string,
    producer: () => Promise<T>
  ): Promise<T> {
    const existing = this.inFlight.get(cacheKey);
    if (existing) {
      return (await existing) as T;
    }
    const promise = producer().finally(() => {
      this.inFlight.delete(cacheKey);
    });
    this.inFlight.set(cacheKey, promise);
    return promise;
  }

  async pruneExpired(): Promise<number> {
    const nowIso = new Date().toISOString();
    const expired = await this.db
      .select({ cacheKey: aiRequestCache.cacheKey })
      .from(aiRequestCache)
      .where(lt(aiRequestCache.expiresAt, nowIso));
    if (expired.length > 0) {
      await this.db.delete(aiRequestCache).where(lt(aiRequestCache.expiresAt, nowIso));
    }
    return expired.length;
  }
}
