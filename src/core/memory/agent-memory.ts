import crypto from 'node:crypto';
import { eq, and, lt, isNotNull } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import { agentMemory } from '../database/schema';

export interface AgentMemoryEntry<T = unknown> {
  key: string;
  value: T;
  expiresAt: string | null;
  updatedAt: string;
}

/**
 * Persistent long-term agent memory stored in SQLite (`agent_memory`).
 * Enables agents to persist compact structured state across restarts (e.g. learned
 * domain blocks, campaign cursors, preferences) without sending full histories to LLMs.
 */
export class AgentMemoryService {
  constructor(private readonly db: AppDatabase) {}

  async set<T>(
    agentId: string,
    memoryKey: string,
    value: T,
    options: { ttlSeconds?: number } = {}
  ): Promise<void> {
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = options.ttlSeconds
      ? new Date(now.getTime() + options.ttlSeconds * 1000).toISOString()
      : null;

    const existing = await this.db
      .select()
      .from(agentMemory)
      .where(and(eq(agentMemory.agentId, agentId), eq(agentMemory.memoryKey, memoryKey)))
      .limit(1);

    if (existing.length > 0) {
      await this.db
        .update(agentMemory)
        .set({
          valueJson: JSON.stringify(value),
          expiresAt,
          updatedAt: nowIso,
        })
        .where(eq(agentMemory.id, existing[0].id));
    } else {
      await this.db.insert(agentMemory).values({
        id: crypto.randomUUID(),
        agentId,
        memoryKey,
        valueJson: JSON.stringify(value),
        expiresAt,
        updatedAt: nowIso,
      });
    }
  }

  async get<T = unknown>(agentId: string, memoryKey: string): Promise<T | null> {
    const rows = await this.db
      .select()
      .from(agentMemory)
      .where(and(eq(agentMemory.agentId, agentId), eq(agentMemory.memoryKey, memoryKey)))
      .limit(1);

    const row = rows[0];
    if (!row) return null;
    if (row.expiresAt && row.expiresAt <= new Date().toISOString()) {
      await this.db.delete(agentMemory).where(eq(agentMemory.id, row.id));
      return null;
    }
    return JSON.parse(row.valueJson) as T;
  }

  async list(agentId: string): Promise<AgentMemoryEntry[]> {
    const nowIso = new Date().toISOString();
    const rows = await this.db
      .select()
      .from(agentMemory)
      .where(eq(agentMemory.agentId, agentId));

    return rows
      .filter((r) => !r.expiresAt || r.expiresAt > nowIso)
      .map((r) => ({
        key: r.memoryKey,
        value: JSON.parse(r.valueJson),
        expiresAt: r.expiresAt,
        updatedAt: r.updatedAt,
      }));
  }

  async delete(agentId: string, memoryKey: string): Promise<void> {
    await this.db
      .delete(agentMemory)
      .where(and(eq(agentMemory.agentId, agentId), eq(agentMemory.memoryKey, memoryKey)));
  }

  async pruneExpired(): Promise<number> {
    const nowIso = new Date().toISOString();
    const expired = await this.db
      .select({ id: agentMemory.id })
      .from(agentMemory)
      .where(and(isNotNull(agentMemory.expiresAt), lt(agentMemory.expiresAt, nowIso)));
    if (expired.length > 0) {
      await this.db
        .delete(agentMemory)
        .where(and(isNotNull(agentMemory.expiresAt), lt(agentMemory.expiresAt, nowIso)));
    }
    return expired.length;
  }
}
