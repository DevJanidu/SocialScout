import crypto from 'node:crypto';
import { eq, and, sql } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import { aiConnections, aiUsage } from '../database/schema';
import type { AIProviderType, AITaskCategory } from '../../shared/constants/domain';
import type { AIUsageSummaryDTO } from '../../shared/types';

export function getUtcDateKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function getUtcMonthKey(date = new Date()): string {
  return date.toISOString().slice(0, 7);
}

export class AIUsageTracker {
  constructor(private readonly db: AppDatabase) {}

  async recordUsage(entry: {
    connectionId: string | null;
    providerType: AIProviderType | 'cache' | 'deterministic';
    modelId: string;
    taskCategory: AITaskCategory;
    taskId?: string | null;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    latencyMs: number;
    cached: boolean;
    success: boolean;
    errorCode?: string | null;
  }): Promise<void> {
    const now = new Date();
    await this.db.insert(aiUsage).values({
      id: crypto.randomUUID(),
      connectionId: entry.connectionId,
      providerType: entry.providerType,
      modelId: entry.modelId,
      taskCategory: entry.taskCategory,
      taskId: entry.taskId ?? null,
      promptTokens: entry.promptTokens,
      completionTokens: entry.completionTokens,
      totalTokens: entry.totalTokens,
      latencyMs: entry.latencyMs,
      cached: entry.cached,
      success: entry.success,
      errorCode: entry.errorCode ?? null,
      dateKey: getUtcDateKey(now),
      monthKey: getUtcMonthKey(now),
      createdAt: now.toISOString(),
    });
  }

  async checkConnectionBudget(
    connectionId: string,
    dailyRequestBudget: number,
    monthlyTokenBudget: number,
    estimatedTokens = 0
  ): Promise<{
    allowed: boolean;
    reason?: string;
    todayRequests: number;
    monthTokens: number;
  }> {
    const dateKey = getUtcDateKey();
    const monthKey = getUtcMonthKey();

    const [todayAgg, monthAgg] = await Promise.all([
      this.db
        .select({
          todayRequests: sql<number>`count(*)`,
        })
        .from(aiUsage)
        .where(
          and(
            eq(aiUsage.connectionId, connectionId),
            eq(aiUsage.dateKey, dateKey),
            eq(aiUsage.cached, false)
          )
        ),
      this.db
        .select({
          monthTokens: sql<number>`coalesce(sum(${aiUsage.totalTokens}), 0)`,
        })
        .from(aiUsage)
        .where(and(eq(aiUsage.connectionId, connectionId), eq(aiUsage.monthKey, monthKey))),
    ]);

    const todayRequests = Number(todayAgg[0]?.todayRequests ?? 0);
    const monthTokens = Number(monthAgg[0]?.monthTokens ?? 0);

    if (todayRequests >= dailyRequestBudget) {
      return {
        allowed: false,
        reason: `Daily request budget exhausted (${todayRequests}/${dailyRequestBudget})`,
        todayRequests,
        monthTokens,
      };
    }

    if (monthTokens + estimatedTokens > monthlyTokenBudget) {
      return {
        allowed: false,
        reason: `Monthly token budget exhausted (${monthTokens}/${monthlyTokenBudget})`,
        todayRequests,
        monthTokens,
      };
    }

    return { allowed: true, todayRequests, monthTokens };
  }

  async getSummary(): Promise<AIUsageSummaryDTO> {
    const dateKey = getUtcDateKey();
    const monthKey = getUtcMonthKey();

    const [monthRows, connections] = await Promise.all([
      this.db.select().from(aiUsage).where(eq(aiUsage.monthKey, monthKey)),
      this.db.select().from(aiConnections),
    ]);

    let todayRequests = 0;
    let todayTokens = 0;
    let monthRequests = 0;
    let monthTokens = 0;
    let cacheHits = 0;

    const connStats = new Map<
      string,
      { todayRequests: number; todayTokens: number; monthRequests: number; monthTokens: number }
    >();
    const catStats = new Map<string, { requests: number; totalTokens: number }>();

    for (const row of monthRows) {
      if (row.cached) {
        cacheHits += 1;
      } else {
        monthRequests += 1;
        monthTokens += row.totalTokens;
        if (row.dateKey === dateKey) {
          todayRequests += 1;
          todayTokens += row.totalTokens;
        }
      }

      if (row.connectionId && !row.cached) {
        const cur = connStats.get(row.connectionId) ?? {
          todayRequests: 0,
          todayTokens: 0,
          monthRequests: 0,
          monthTokens: 0,
        };
        cur.monthRequests += 1;
        cur.monthTokens += row.totalTokens;
        if (row.dateKey === dateKey) {
          cur.todayRequests += 1;
          cur.todayTokens += row.totalTokens;
        }
        connStats.set(row.connectionId, cur);
      }

      const catCur = catStats.get(row.taskCategory) ?? { requests: 0, totalTokens: 0 };
      catCur.requests += 1;
      catCur.totalTokens += row.totalTokens;
      catStats.set(row.taskCategory, catCur);
    }

    return {
      todayRequests,
      todayTokens,
      monthRequests,
      monthTokens,
      cacheHits,
      byConnection: connections.map((c) => {
        const stat = connStats.get(c.id) ?? {
          todayRequests: 0,
          todayTokens: 0,
          monthRequests: 0,
          monthTokens: 0,
        };
        return {
          connectionId: c.id,
          connectionName: c.name,
          providerType: c.providerType as AIProviderType,
          todayRequests: stat.todayRequests,
          todayTokens: stat.todayTokens,
          monthRequests: stat.monthRequests,
          monthTokens: stat.monthTokens,
          dailyRequestBudget: c.dailyRequestBudget,
          monthlyTokenBudget: c.monthlyTokenBudget,
        };
      }),
      byCategory: Array.from(catStats.entries()).map(([category, stat]) => ({
        category: category as AITaskCategory,
        requests: stat.requests,
        totalTokens: stat.totalTokens,
      })),
    };
  }
}
