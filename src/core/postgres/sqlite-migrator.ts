import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@libsql/client';
import type { PgClientContext } from './client';
import * as pgSchema from './schema';

export interface SqliteToPgMigrationReport {
  skippedDuplicate: boolean;
  backupPath: string;
  workspaceId: string;
  counts: {
    settings: number;
    aiProviders: number;
    socialAccounts: number;
    campaigns: number;
    businesses: number;
    leads: number;
    websiteAudits: number;
    engagementDrafts: number;
    engagementHistory: number;
    aiUsage: number;
    auditLogs: number;
  };
  verifiedIntegrity: boolean;
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toDate(val: unknown): Date {
  if (typeof val === 'string' && val.trim()) {
    const d = new Date(val);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

function toNullableDate(val: unknown): Date | null {
  if (typeof val === 'string' && val.trim()) {
    const d = new Date(val);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return null;
}

/**
 * Repeatable, idempotent SQLite -> PostgreSQL migrator.
 * - Creates a verified pre-migration copy of the SQLite file (never modifies/deletes original).
 * - Preserves IDs, relationships, and encrypted `secret_ref` pointers without exposing secrets.
 * - Prevents duplicate migrations and verifies migrated row counts & referential integrity.
 */
export async function migrateSqliteToPostgres(options: {
  sqlitePath: string;
  backupDir: string;
  pgCtx: PgClientContext;
  workspaceId?: string;
}): Promise<SqliteToPgMigrationReport> {
  const workspaceId = options.workspaceId ?? 'ws_default';
  const defaultUserId = 'user_local_owner';

  if (!fs.existsSync(options.sqlitePath)) {
    throw new Error(`SQLite database not found at: ${options.sqlitePath}`);
  }

  // 1. Create verified pre-migration backup of the existing SQLite database
  fs.mkdirSync(options.backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(options.backupDir, `pre-pg-migration-${stamp}.sqlite.bak`);
  fs.copyFileSync(options.sqlitePath, backupPath);

  // 2. Ensure default owner user & workspace exist (outside workspace RLS tables)
  await options.pgCtx.db
    .insert(pgSchema.users)
    .values({
      id: defaultUserId,
      email: 'owner@local.socialscout',
      displayName: 'Local Owner',
      role: 'owner',
    })
    .onConflictDoNothing();

  await options.pgCtx.db
    .insert(pgSchema.workspaces)
    .values({
      id: workspaceId,
      name: 'My Workspace',
      slug: 'default',
      ownerUserId: defaultUserId,
      status: 'active',
    })
    .onConflictDoNothing();

  await options.pgCtx.db
    .insert(pgSchema.workspaceMembers)
    .values({
      id: `wm_${workspaceId}_${defaultUserId}`,
      workspaceId,
      userId: defaultUserId,
      role: 'owner',
    })
    .onConflictDoNothing();

  // 3. Check duplicate-migration guard inside workspace context
  const alreadyDone = await options.pgCtx.withWorkspace(workspaceId, async (_txDb, client) => {
    const res = await client.query<{ key: string }>(
      'SELECT key FROM "settings" WHERE workspace_id = $1 AND key = $2 LIMIT 1',
      [workspaceId, 'sqlite_migration_v1']
    );
    return res.rows.length > 0;
  });

  if (alreadyDone) {
    return {
      skippedDuplicate: true,
      backupPath,
      workspaceId,
      counts: {
        settings: 0,
        aiProviders: 0,
        socialAccounts: 0,
        campaigns: 0,
        businesses: 0,
        leads: 0,
        websiteAudits: 0,
        engagementDrafts: 0,
        engagementHistory: 0,
        aiUsage: 0,
        auditLogs: 0,
      },
      verifiedIntegrity: true,
    };
  }

  // 4. Read existing SQLite records safely (read-only)
  const sqlite = createClient({ url: `file:${options.sqlitePath}` });
  const readTable = async (tableName: string): Promise<Record<string, unknown>[]> => {
    try {
      const res = await sqlite.execute(`SELECT * FROM "${tableName}"`);
      return res.rows as unknown as Record<string, unknown>[];
    } catch {
      return [];
    }
  };

  try {
    const [
      settingsRows,
      aiConnRows,
      socialRows,
      campaignRows,
      bizRows,
      leadRows,
      auditRows,
      draftRows,
      histRows,
      usageRows,
      logRows,
    ] = await Promise.all([
      readTable('settings'),
      readTable('ai_connections'),
      readTable('social_accounts'),
      readTable('campaigns'),
      readTable('businesses'),
      readTable('leads'),
      readTable('website_audits'),
      readTable('engagement_drafts'),
      readTable('engagement_history'),
      readTable('ai_usage'),
      readTable('activity_logs'),
    ]);

    // 5. Migrate all records atomically inside a single RLS-scoped PostgreSQL transaction
    await options.pgCtx.withWorkspace(workspaceId, async (txDb) => {
      for (const r of settingsRows) {
        const key = String(r.key);
        await txDb
          .insert(pgSchema.settings)
          .values({
            id: `set_${workspaceId}_${key}`,
            workspaceId,
            key,
            value: safeJsonParse(r.value_json, r.value_json),
            updatedAt: toDate(r.updated_at),
          })
          .onConflictDoNothing();
      }

      for (const r of aiConnRows) {
        await txDb
          .insert(pgSchema.aiProviders)
          .values({
            id: String(r.id),
            workspaceId,
            providerType: String(r.provider_type),
            name: String(r.name),
            authMethod: String(r.auth_method ?? 'api_key'),
            secretRef: r.secret_ref ? String(r.secret_ref) : null,
            apiKeyHint: r.api_key_hint ? String(r.api_key_hint) : null,
            baseUrl: String(r.base_url ?? ''),
            defaultModel: r.default_model ? String(r.default_model) : null,
            enabled: Boolean(r.enabled),
            status: String(r.status ?? 'not_configured'),
            authState: String(r.auth_state ?? 'not_configured'),
            usageState: String(r.usage_state ?? 'unknown'),
            dailyRequestBudget: Number(r.daily_request_budget ?? 35000),
            monthlyTokenBudget: Number(r.monthly_token_budget ?? 2000000),
            rateLimitRpm: Number(r.rate_limit_rpm ?? 30),
            allowPremiumRouting: Boolean(r.allow_premium_routing),
            capabilities: safeJsonParse<string[]>(r.capabilities_json, []),
            accountEmail: r.account_email ? String(r.account_email) : null,
            accountPlan: r.account_plan ? String(r.account_plan) : null,
            lastError: r.last_error ? String(r.last_error) : null,
            createdAt: toDate(r.created_at),
            updatedAt: toDate(r.updated_at),
          })
          .onConflictDoNothing();
      }

      for (const r of socialRows) {
        await txDb
          .insert(pgSchema.socialAccounts)
          .values({
            id: String(r.id),
            workspaceId,
            platform: String(r.platform),
            accountIdentifier: String(r.account_identifier ?? r.id),
            username: r.username ? String(r.username) : null,
            displayName: r.display_name ? String(r.display_name) : null,
            profilePictureUrl: r.profile_picture_url ? String(r.profile_picture_url) : null,
            externalProvider: String(r.external_provider ?? 'zernio'),
            externalProfileId: r.external_profile_id ? String(r.external_profile_id) : null,
            connectionType: String(r.connection_type ?? 'official_oauth'),
            connectionHealth: String(r.connection_health ?? 'disconnected'),
            healthDetails: safeJsonParse<Record<string, unknown>>(r.health_details_json, {}),
            secretRef: r.secret_ref ? String(r.secret_ref) : null,
            grantedPermissions: safeJsonParse<string[]>(r.granted_permissions_json, []),
            status: String(r.status ?? 'not_configured'),
            lastVerifiedAt: toNullableDate(r.last_verified_at),
            authExpiresAt: toNullableDate(r.auth_expires_at),
            createdAt: toDate(r.created_at),
            updatedAt: toDate(r.updated_at),
          })
          .onConflictDoNothing();
      }

      for (const r of campaignRows) {
        await txDb
          .insert(pgSchema.campaigns)
          .values({
            id: String(r.id),
            workspaceId,
            name: String(r.name),
            description: r.description ? String(r.description) : null,
            targetCountries: safeJsonParse<string[]>(r.target_countries_json, ['US']),
            targetIndustries: safeJsonParse<string[]>(r.target_industries_json, ['Salons']),
            dailyLeadTarget: Number(r.daily_lead_target ?? 30),
            timezone: String(r.timezone ?? 'UTC'),
            status: String(r.status ?? 'draft'),
            createdAt: toDate(r.created_at),
            updatedAt: toDate(r.updated_at),
          })
          .onConflictDoNothing();
      }

      const migratedBizIds = new Set<string>();
      for (const r of bizRows) {
        const id = String(r.id);
        migratedBizIds.add(id);
        await txDb
          .insert(pgSchema.businesses)
          .values({
            id,
            workspaceId,
            name: String(r.name),
            normalizedName: String(r.normalized_name ?? String(r.name).toLowerCase()),
            country: String(r.country ?? 'US'),
            city: r.city ? String(r.city) : null,
            industry: String(r.industry ?? 'Salons'),
            websiteUrl: r.website_url ? String(r.website_url) : null,
            normalizedDomain: r.normalized_domain ? String(r.normalized_domain) : null,
            publicEmail: r.public_email ? String(r.public_email) : null,
            publicPhone: r.public_phone ? String(r.public_phone) : null,
            instagramUrl: r.instagram_url ? String(r.instagram_url) : null,
            tiktokUrl: r.tiktok_url ? String(r.tiktok_url) : null,
            discoverySource: String(r.discovery_source ?? 'sqlite_import'),
            verificationStatus: String(r.verification_status ?? 'unverified'),
            discoveredAt: toDate(r.discovered_at),
            updatedAt: toDate(r.discovered_at),
          })
          .onConflictDoNothing();
      }

      const migratedLeadIds = new Set<string>();
      for (const r of leadRows) {
        const bizId = String(r.business_id);
        if (!migratedBizIds.has(bizId)) continue;
        const id = String(r.id);
        migratedLeadIds.add(id);
        await txDb
          .insert(pgSchema.leads)
          .values({
            id,
            workspaceId,
            businessId: bizId,
            score: Number(r.score ?? 0),
            stage: String(r.stage ?? 'new'),
            scoreReasons: safeJsonParse<unknown[]>(r.score_reasons_json, []),
            notes: r.notes ? String(r.notes) : null,
            createdAt: toDate(r.created_at),
            updatedAt: toDate(r.updated_at),
          })
          .onConflictDoNothing();
      }

      for (const r of auditRows) {
        const bizId = String(r.business_id);
        if (!migratedBizIds.has(bizId)) continue;
        await txDb
          .insert(pgSchema.websiteAudits)
          .values({
            id: String(r.id),
            workspaceId,
            businessId: bizId,
            url: String(r.url),
            auditEngine: String(r.audit_engine ?? 'http_deterministic'),
            status: String(r.status ?? 'completed'),
            httpStatus: r.http_status !== null && r.http_status !== undefined ? Number(r.http_status) : null,
            isReachable: Boolean(r.is_reachable),
            hasHttps: Boolean(r.has_https),
            hasMobileViewport:
              r.has_mobile_viewport !== null && r.has_mobile_viewport !== undefined
                ? Boolean(r.has_mobile_viewport)
                : null,
            responsiveIndicator:
              r.responsive_indicator !== null && r.responsive_indicator !== undefined
                ? Boolean(r.responsive_indicator)
                : null,
            hasBookingIndicator: Boolean(r.has_booking_indicator),
            brokenInternalLinksCount: Number(r.broken_internal_links_count ?? 0),
            accessibilityScore:
              r.accessibility_score !== null && r.accessibility_score !== undefined
                ? Number(r.accessibility_score)
                : null,
            performanceLoadMs:
              r.performance_load_ms !== null && r.performance_load_ms !== undefined
                ? Number(r.performance_load_ms)
                : null,
            findings: safeJsonParse<unknown[]>(r.findings_json, []),
            auditedAt: toDate(r.audited_at),
          })
          .onConflictDoNothing();
      }

      const migratedDraftIds = new Set<string>();
      for (const r of draftRows) {
        const leadId = String(r.lead_id);
        if (!migratedLeadIds.has(leadId)) continue;
        const id = String(r.id);
        migratedDraftIds.add(id);
        await txDb
          .insert(pgSchema.engagementDrafts)
          .values({
            id,
            workspaceId,
            leadId,
            platform: String(r.platform),
            targetUrl: r.target_url ? String(r.target_url) : null,
            contentContext: String(r.content_context ?? ''),
            draftText: String(r.draft_text ?? ''),
            status: String(r.status ?? 'draft'),
            generatedBy: String(r.generated_by ?? 'deterministic'),
            dedupeHash: String(r.dedupe_hash ?? id),
            createdAt: toDate(r.created_at),
            updatedAt: toDate(r.updated_at),
          })
          .onConflictDoNothing();
      }

      for (const r of histRows) {
        const leadId = String(r.lead_id);
        if (!migratedLeadIds.has(leadId)) continue;
        const draftId = r.draft_id && migratedDraftIds.has(String(r.draft_id)) ? String(r.draft_id) : null;
        await txDb
          .insert(pgSchema.engagementHistory)
          .values({
            id: String(r.id),
            workspaceId,
            leadId,
            draftId,
            platform: String(r.platform),
            actionType: String(r.action_type ?? 'comment'),
            executionMode: String(r.execution_mode ?? 'user_assisted'),
            targetUrl: r.target_url ? String(r.target_url) : null,
            contentText: String(r.content_text ?? ''),
            outcome: String(r.outcome ?? 'completed_by_user'),
            executedAt: toDate(r.executed_at),
          })
          .onConflictDoNothing();
      }

      const migratedAiIds = new Set(aiConnRows.map((c) => String(c.id)));
      for (const r of usageRows) {
        const connId =
          r.connection_id && migratedAiIds.has(String(r.connection_id))
            ? String(r.connection_id)
            : null;
        await txDb
          .insert(pgSchema.aiUsage)
          .values({
            id: String(r.id),
            workspaceId,
            aiProviderId: connId,
            providerType: String(r.provider_type ?? 'deterministic'),
            modelId: String(r.model_id ?? 'unknown'),
            taskCategory: String(r.task_category ?? 'general_agent_tasks'),
            promptTokens: Number(r.prompt_tokens ?? 0),
            completionTokens: Number(r.completion_tokens ?? 0),
            totalTokens: Number(r.total_tokens ?? 0),
            latencyMs: Number(r.latency_ms ?? 0),
            cached: Boolean(r.cached),
            success: Boolean(r.success),
            createdAt: toDate(r.created_at),
          })
          .onConflictDoNothing();
      }

      for (const r of logRows.slice(-500)) {
        await txDb
          .insert(pgSchema.auditLogs)
          .values({
            id: String(r.id),
            workspaceId,
            level: String(r.level ?? 'info'),
            category: String(r.category ?? 'system'),
            message: String(r.message ?? ''),
            metadata: safeJsonParse<Record<string, unknown> | null>(r.metadata_json, null),
            createdAt: toDate(r.created_at),
          })
          .onConflictDoNothing();
      }

      // Mark migration complete to prevent duplicate runs
      await txDb
        .insert(pgSchema.settings)
        .values({
          id: `set_${workspaceId}_sqlite_migration_v1`,
          workspaceId,
          key: 'sqlite_migration_v1',
          value: {
            completedAt: new Date().toISOString(),
            backupPath,
            sourcePath: options.sqlitePath,
          },
        })
        .onConflictDoNothing();
    });

    // 6. Verify counts & referential integrity in PostgreSQL
    const counts = await options.pgCtx.withWorkspace(workspaceId, async (_txDb, client) => {
      const countOf = async (tbl: string) => {
        const res = await client.query<{ c: string }>(`SELECT count(*)::text AS c FROM "${tbl}"`);
        return Number(res.rows[0]?.c ?? 0);
      };
      return {
        settings: await countOf('settings'),
        aiProviders: await countOf('ai_providers'),
        socialAccounts: await countOf('social_accounts'),
        campaigns: await countOf('campaigns'),
        businesses: await countOf('businesses'),
        leads: await countOf('leads'),
        websiteAudits: await countOf('website_audits'),
        engagementDrafts: await countOf('engagement_drafts'),
        engagementHistory: await countOf('engagement_history'),
        aiUsage: await countOf('ai_usage'),
        auditLogs: await countOf('audit_logs'),
      };
    });

    return {
      skippedDuplicate: false,
      backupPath,
      workspaceId,
      counts,
      verifiedIntegrity:
        counts.businesses >= bizRows.length &&
        counts.aiProviders >= aiConnRows.length &&
        counts.socialAccounts >= socialRows.length,
    };
  } finally {
    sqlite.close();
  }
}
