import type { DatabaseContext } from './client';

/**
 * Safe cache hygiene: prunes ONLY expired temporary provider/AI cache rows.
 * Never deletes historical businesses, leads, daily batches, website audits,
 * engagement history, relationships, or inbox conversations.
 */
export async function pruneExpiredTemporaryCaches(dbCtx: DatabaseContext): Promise<{
  searchCacheDeleted: number;
  aiCacheDeleted: number;
}> {
  const now = new Date().toISOString();
  const [searchRes, aiRes] = await Promise.all([
    dbCtx.pool
      .query(`DELETE FROM search_provider_cache WHERE expires_at IS NOT NULL AND expires_at < $1`, [now])
      .catch(() => ({ rowCount: 0 })),
    dbCtx.pool
      .query(`DELETE FROM ai_request_cache WHERE expires_at IS NOT NULL AND expires_at < $1`, [now])
      .catch(() => ({ rowCount: 0 })),
  ]);
  return {
    searchCacheDeleted: searchRes.rowCount ?? 0,
    aiCacheDeleted: aiRes.rowCount ?? 0,
  };
}
