import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseContext } from '../database/client';
import type { PlatformProgressDTO, ActiveWorkerDTO, DailyReportRecord } from './work-session-service';

export interface WorkHistorySessionSummaryDTO {
  id: string;
  batchDateKey: string;
  batchDateLabel: string;
  sessionNumber: number;
  sessionLabel: string;
  status: string;
  campaignId: string | null;
  campaignName: string;
  startedAt: string | null;
  completedAt: string | null;
  durationSeconds: number;
  instagramDiscovered: number;
  instagramVerified: number;
  instagramQualified: number;
  instagramTarget: number;
  tiktokDiscovered: number;
  tiktokVerified: number;
  tiktokQualified: number;
  tiktokTarget: number;
  noWebsiteQualified: number;
  poorWebsiteQualified: number;
  websitesInvestigated: number;
  rejectedCount: number;
  engagementDraftsPrepared: number;
  confirmedInteractions: number;
  errorsCount: number;
}

export interface WorkHistoryDateGroupDTO {
  dateKey: string;
  dateLabel: string;
  sessions: WorkHistorySessionSummaryDTO[];
}

export interface SessionBusinessItemDTO {
  id: string;
  sessionId: string;
  businessId: string;
  businessName: string;
  platform: 'instagram' | 'tiktok';
  handle: string | null;
  profileUrl: string | null;
  country: string;
  city: string | null;
  industry: string;
  websiteUrl: string | null;
  discoveryStatus: string;
  isNewBusiness: boolean;
  isPreviouslyQualified: boolean;
  websiteClassification: string | null;
  websiteConfidence: number | null;
  websiteQualityScore: number | null;
  opportunityScore: number | null;
  verificationConfidence: number | null;
  qualificationReason: string | null;
  rejectionReason: string | null;
  websiteAuditId: string | null;
  desktopScreenshotDataUrl: string | null;
  mobileScreenshotDataUrl: string | null;
  engagementDraftsCount: number;
  discoveredAt: string;
}

export interface WorkHistorySessionDetailDTO {
  summary: WorkHistorySessionSummaryDTO;
  instagram: PlatformProgressDTO | null;
  tiktok: PlatformProgressDTO | null;
  activeWorkers: ActiveWorkerDTO[];
  report: DailyReportRecord | null;
  items: SessionBusinessItemDTO[];
  engagementDrafts: Array<{
    id: string;
    leadId: string;
    businessName: string;
    platform: string;
    targetUrl: string | null;
    contentContext: string;
    draftText: string;
    status: string;
    createdAt: string;
  }>;
  activity: Array<{
    id: string;
    level: string;
    category: string;
    message: string;
    createdAt: string;
  }>;
}

export type BatchExportFormat = 'csv' | 'excel' | 'json' | 'pdf';
export type BatchExportFilter = 'all' | 'instagram' | 'tiktok' | 'no_website' | 'poor_website' | 'qualified';

function toDataUrl(filePath: string | null): string | null {
  if (!filePath) return null;
  try {
    if (!fs.existsSync(filePath)) return null;
    const buf = fs.readFileSync(filePath);
    return `data:image/png;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

function csvEscape(val: unknown): string {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function resolveExportDir(fallbackDir: string): string {
  const preferred = 'E:\\SocialScoutData\\exports';
  try {
    if (fs.existsSync('E:\\')) {
      fs.mkdirSync(preferred, { recursive: true });
      return preferred;
    }
  } catch {
    // fallback
  }
  const dir = path.join(fallbackDir, 'exports');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export class WorkHistoryService {
  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly dataDir: string
  ) {}

  async listBatches(limit = 60): Promise<WorkHistoryDateGroupDTO[]> {
    const res = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT s.*, c.name AS campaign_name
       FROM daily_work_sessions s
       LEFT JOIN campaigns c ON c.id = s.campaign_id
       ORDER BY COALESCE(s.batch_date_key, SUBSTRING(s.created_at FROM 1 FOR 10)) DESC, s.session_number DESC, s.created_at DESC
       LIMIT $1`,
      [limit]
    );

    const groups = new Map<string, WorkHistoryDateGroupDTO>();

    for (const r of res.rows) {
      const ig = r.instagram_progress_json && String(r.instagram_progress_json) !== '{}'
        ? (JSON.parse(String(r.instagram_progress_json)) as Partial<PlatformProgressDTO>)
        : {};
      const tt = r.tiktok_progress_json && String(r.tiktok_progress_json) !== '{}'
        ? (JSON.parse(String(r.tiktok_progress_json)) as Partial<PlatformProgressDTO>)
        : {};
      const counters = r.completed_workload_json && String(r.completed_workload_json) !== '{}'
        ? (JSON.parse(String(r.completed_workload_json)) as Record<string, number>)
        : {};

      const dateKey = String(r.batch_date_key || String(r.created_at).slice(0, 10));
      const dateLabel = String(r.batch_date_label || dateKey);
      const sessionNumber = Number(r.session_number ?? 1);
      const sessionLabel = String(r.session_label || `Session ${String(sessionNumber).padStart(2, '0')}`);

      const noWeb = Number(ig.noWebsiteQualified ?? 0) + Number(tt.noWebsiteQualified ?? 0) || Number(counters.businessesWithoutWebsite ?? 0);
      const poorWeb = Number(ig.poorWebsiteQualified ?? 0) + Number(tt.poorWebsiteQualified ?? 0) || Number(counters.businessesWithOpportunity ?? 0);

      const summary: WorkHistorySessionSummaryDTO = {
        id: String(r.id),
        batchDateKey: dateKey,
        batchDateLabel: dateLabel,
        sessionNumber,
        sessionLabel,
        status: String(r.status),
        campaignId: (r.campaign_id as string) ?? null,
        campaignName: String(r.campaign_name || 'International Website Client Acquisition'),
        startedAt: (r.started_at as string) ?? null,
        completedAt: (r.completed_at as string) ?? (r.ended_at as string) ?? null,
        durationSeconds: Number(r.elapsed_seconds ?? 0),
        instagramDiscovered: Number(ig.profilesDiscovered ?? 0),
        instagramVerified: Number(ig.profilesVerified ?? 0),
        instagramQualified: Number(ig.businessesQualified ?? 0),
        instagramTarget: Number(ig.dailyTarget ?? 30),
        tiktokDiscovered: Number(tt.profilesDiscovered ?? 0),
        tiktokVerified: Number(tt.profilesVerified ?? 0),
        tiktokQualified: Number(tt.businessesQualified ?? 0),
        tiktokTarget: Number(tt.dailyTarget ?? 30),
        noWebsiteQualified: noWeb,
        poorWebsiteQualified: poorWeb,
        websitesInvestigated: Number(counters.websitesAudited ?? 0) || (Number(ig.websiteInvestigationsCompleted ?? 0) + Number(tt.websiteInvestigationsCompleted ?? 0)),
        rejectedCount: Number(ig.businessesRejected ?? 0) + Number(tt.businessesRejected ?? 0),
        engagementDraftsPrepared: Number(counters.engagementDraftsPrepared ?? 0),
        confirmedInteractions: Number(ig.confirmedEngagementActions ?? 0) + Number(tt.confirmedEngagementActions ?? 0),
        errorsCount: Number(counters.tasksFailed ?? 0) + (Array.isArray(ig.errors) ? ig.errors.length : 0) + (Array.isArray(tt.errors) ? tt.errors.length : 0),
      };

      let g = groups.get(dateKey);
      if (!g) {
        g = { dateKey, dateLabel, sessions: [] };
        groups.set(dateKey, g);
      }
      g.sessions.push(summary);
    }

    return Array.from(groups.values());
  }

  async getSessionDetail(sessionId: string): Promise<WorkHistorySessionDetailDTO | null> {
    const sRes = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT s.*, c.name AS campaign_name
       FROM daily_work_sessions s
       LEFT JOIN campaigns c ON c.id = s.campaign_id
       WHERE s.id = $1 LIMIT 1`,
      [sessionId]
    );
    const r = sRes.rows[0];
    if (!r) return null;

    const batches = await this.listBatches(200);
    let summary: WorkHistorySessionSummaryDTO | null = null;
    for (const g of batches) {
      const found = g.sessions.find((s) => s.id === sessionId);
      if (found) {
        summary = found;
        break;
      }
    }
    if (!summary) return null;

    const instagram = r.instagram_progress_json && String(r.instagram_progress_json) !== '{}'
      ? (JSON.parse(String(r.instagram_progress_json)) as PlatformProgressDTO)
      : null;
    const tiktok = r.tiktok_progress_json && String(r.tiktok_progress_json) !== '{}'
      ? (JSON.parse(String(r.tiktok_progress_json)) as PlatformProgressDTO)
      : null;
    const activeWorkers = r.worker_states_json
      ? (JSON.parse(String(r.worker_states_json)) as ActiveWorkerDTO[])
      : [];

    const repRes = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT * FROM daily_reports WHERE session_id = $1 ORDER BY generated_at DESC LIMIT 1`,
      [sessionId]
    );
    const repRow = repRes.rows[0];
    const report: DailyReportRecord | null = repRow
      ? {
          id: String(repRow.id),
          sessionId: (repRow.session_id as string) ?? null,
          dateKey: String(repRow.date_key),
          businessesDiscovered: Number(repRow.businesses_discovered),
          businessesVerified: Number(repRow.businesses_verified),
          qualifiedLeads: Number(repRow.qualified_leads),
          businessesWithoutWebsite: Number(repRow.businesses_without_website),
          businessesWithOpportunity: Number(repRow.businesses_with_opportunity),
          websitesAudited: Number(repRow.websites_audited),
          relevantPostsIdentified: Number(repRow.relevant_posts_identified),
          engagementDraftsPrepared: Number(repRow.engagement_drafts_prepared),
          confirmedEngagementActions: Number(repRow.confirmed_engagement_actions),
          failedOrSkippedTasks: Number(repRow.failed_or_skipped_tasks),
          aiRequests: Number(repRow.ai_requests),
          aiTokens: Number(repRow.ai_tokens),
          providerErrors: Number(repRow.provider_errors),
          sessionDurationSeconds: Number(repRow.session_duration_seconds),
          remainingOpportunities: Number(repRow.remaining_opportunities),
          summaryText: (repRow.summary_text as string) ?? null,
          instagramMetrics: instagram,
          tiktokMetrics: tiktok,
          report: JSON.parse(String(repRow.report_json || '{}')) as Record<string, unknown>,
          generatedAt: String(repRow.generated_at),
        }
      : null;

    const itemRes = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT sbi.*, b.name AS business_name, b.country, b.city, b.industry, b.website_url,
              sp.handle, sp.profile_url,
              wa.desktop_screenshot_path, wa.mobile_screenshot_path
       FROM session_business_items sbi
       JOIN businesses b ON b.id = sbi.business_id
       LEFT JOIN social_profiles sp ON sp.business_id = sbi.business_id AND sp.platform = sbi.platform
       LEFT JOIN website_audits wa ON wa.id = sbi.website_audit_id
       WHERE sbi.session_id = $1
       ORDER BY sbi.discovered_at DESC`,
      [sessionId]
    );

    const items: SessionBusinessItemDTO[] = itemRes.rows.map((row) => ({
      id: String(row.id),
      sessionId: String(row.session_id),
      businessId: String(row.business_id),
      businessName: String(row.business_name),
      platform: (row.platform === 'tiktok' ? 'tiktok' : 'instagram') as 'instagram' | 'tiktok',
      handle: (row.handle as string) ?? null,
      profileUrl: (row.profile_url as string) ?? null,
      country: String(row.country),
      city: (row.city as string) ?? null,
      industry: String(row.industry),
      websiteUrl: (row.website_url as string) ?? null,
      discoveryStatus: String(row.discovery_status),
      isNewBusiness: Boolean(row.is_new_business),
      isPreviouslyQualified: Boolean(row.is_previously_qualified),
      websiteClassification: (row.website_classification as string) ?? null,
      websiteConfidence: row.website_confidence !== null ? Number(row.website_confidence) : null,
      websiteQualityScore: row.website_quality_score !== null ? Number(row.website_quality_score) : null,
      opportunityScore: row.opportunity_score !== null ? Number(row.opportunity_score) : null,
      verificationConfidence: row.verification_confidence !== null ? Number(row.verification_confidence) : null,
      qualificationReason: (row.qualification_reason as string) ?? null,
      rejectionReason: (row.rejection_reason as string) ?? null,
      websiteAuditId: (row.website_audit_id as string) ?? null,
      desktopScreenshotDataUrl: toDataUrl((row.desktop_screenshot_path as string) ?? null),
      mobileScreenshotDataUrl: toDataUrl((row.mobile_screenshot_path as string) ?? null),
      engagementDraftsCount: Number(row.engagement_drafts_count ?? 0),
      discoveredAt: String(row.discovered_at),
    }));

    const startWindow = String(r.started_at || r.created_at);
    const endWindow = String(r.completed_at || r.ended_at || new Date().toISOString());

    const draftRes = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT d.id, d.lead_id, b.name AS business_name, d.platform, d.target_url, d.content_context, d.draft_text, d.status, d.created_at
       FROM engagement_drafts d
       JOIN leads l ON l.id = d.lead_id
       JOIN businesses b ON b.id = l.business_id
       WHERE d.session_id = $1 OR (d.created_at >= $2 AND d.created_at <= $3)
       ORDER BY d.created_at DESC LIMIT 100`,
      [sessionId, startWindow, endWindow]
    );

    const actRes = await this.dbCtx.pool.query<Record<string, unknown>>(
      `SELECT id, level, category, message, created_at
       FROM activity_logs
       WHERE session_id = $1 OR (created_at >= $2 AND created_at <= $3 AND level IN ('info','warn','error'))
       ORDER BY created_at DESC LIMIT 80`,
      [sessionId, startWindow, endWindow]
    );

    return {
      summary,
      instagram,
      tiktok,
      activeWorkers,
      report,
      items,
      engagementDrafts: draftRes.rows.map((d) => ({
        id: String(d.id),
        leadId: String(d.lead_id),
        businessName: String(d.business_name),
        platform: String(d.platform),
        targetUrl: (d.target_url as string) ?? null,
        contentContext: String(d.content_context),
        draftText: String(d.draft_text),
        status: String(d.status),
        createdAt: String(d.created_at),
      })),
      activity: actRes.rows.map((a) => ({
        id: String(a.id),
        level: String(a.level),
        category: String(a.category),
        message: String(a.message),
        createdAt: String(a.created_at),
      })),
    };
  }

  async exportBatch(input: {
    sessionId: string;
    format: BatchExportFormat;
    filter?: BatchExportFilter;
  }): Promise<{ filePath: string; format: BatchExportFormat; recordCount: number }> {
    const detail = await this.getSessionDetail(input.sessionId);
    if (!detail) throw new Error(`Work session not found: ${input.sessionId}`);

    const filter = input.filter ?? 'all';
    const filtered = detail.items.filter((item) => {
      if (filter === 'instagram') return item.platform === 'instagram';
      if (filter === 'tiktok') return item.platform === 'tiktok';
      if (filter === 'qualified') return item.discoveryStatus === 'qualified';
      if (filter === 'no_website') {
        return (
          item.discoveryStatus === 'qualified' &&
          (item.websiteClassification === 'no_verified_website' ||
            item.websiteClassification === 'social_media_only' ||
            item.websiteClassification === 'third_party_booking_only')
        );
      }
      if (filter === 'poor_website') {
        return item.discoveryStatus === 'qualified' && item.websiteClassification === 'upgrade_opportunity';
      }
      return true;
    });

    const outDir = resolveExportDir(this.dataDir);
    const safeDate = detail.summary.batchDateKey.replace(/[^0-9-]/g, '');
    const baseName = `SocialScout_${safeDate}_S${String(detail.summary.sessionNumber).padStart(2, '0')}_${filter}`;

    if (input.format === 'json') {
      const filePath = path.join(outDir, `${baseName}.json`);
      const sanitized = {
        exportedAt: new Date().toISOString(),
        batch: detail.summary,
        filter,
        recordCount: filtered.length,
        businesses: filtered.map((i) => ({
          businessName: i.businessName,
          platform: i.platform,
          handle: i.handle,
          profileUrl: i.profileUrl,
          country: i.country,
          city: i.city,
          industry: i.industry,
          websiteUrl: i.websiteUrl,
          status: i.discoveryStatus,
          websiteClassification: i.websiteClassification,
          websiteQualityScore: i.websiteQualityScore ?? 'No Verified Independent Website',
          opportunityScore: i.opportunityScore,
          qualificationReason: i.qualificationReason,
          rejectionReason: i.rejectionReason,
        })),
      };
      fs.writeFileSync(filePath, JSON.stringify(sanitized, null, 2), 'utf8');
      return { filePath, format: 'json', recordCount: filtered.length };
    }

    const headers = [
      'Business Name',
      'Platform',
      'Handle',
      'Profile URL',
      'City',
      'Country',
      'Industry',
      'Status',
      'Website Classification',
      'Website URL',
      'Website Quality',
      'Opportunity Score',
      'Qualification / Rejection Reason',
    ];
    const rows = filtered.map((i) => [
      i.businessName,
      i.platform,
      i.handle ?? '',
      i.profileUrl ?? '',
      i.city ?? '',
      i.country,
      i.industry,
      i.discoveryStatus,
      i.websiteClassification ?? '',
      i.websiteUrl ?? '',
      i.websiteQualityScore !== null ? `${i.websiteQualityScore}/100` : 'No Verified Independent Website',
      i.opportunityScore ?? '',
      i.qualificationReason || i.rejectionReason || '',
    ]);

    if (input.format === 'csv' || input.format === 'excel') {
      const ext = input.format === 'excel' ? 'xls.csv' : 'csv';
      const filePath = path.join(outDir, `${baseName}.${ext}`);
      const bom = input.format === 'excel' ? '\uFEFF' : '';
      const csv = bom + [headers.map(csvEscape).join(','), ...rows.map((r) => r.map(csvEscape).join(','))].join('\r\n');
      fs.writeFileSync(filePath, csv, 'utf8');
      return { filePath, format: input.format, recordCount: filtered.length };
    }

    // Printable PDF-ready HTML report
    const filePath = path.join(outDir, `${baseName}_report.html`);
    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>SocialScout Daily Report — ${detail.summary.batchDateLabel}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 32px; color: #111827; }
  h1 { margin: 0 0 6px; font-size: 22px; }
  .meta { color: #6b7280; font-size: 13px; margin-bottom: 20px; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 24px; }
  .card { border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px; }
  .card .lbl { font-size: 12px; color: #6b7280; }
  .card .val { font-size: 20px; font-weight: 600; margin-top: 4px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { border: 1px solid #e5e7eb; padding: 8px; text-align: left; }
  th { background: #f9fafb; }
</style>
</head>
<body>
  <h1>SocialScout Daily Batch Report — ${detail.summary.batchDateLabel}</h1>
  <div class="meta">${detail.summary.sessionLabel} · Campaign: ${detail.summary.campaignName} · Filter: ${filter}</div>
  <div class="grid">
    <div class="card"><div class="lbl">Instagram Qualified</div><div class="val">${detail.summary.instagramQualified} / ${detail.summary.instagramTarget}</div></div>
    <div class="card"><div class="lbl">TikTok Qualified</div><div class="val">${detail.summary.tiktokQualified} / ${detail.summary.tiktokTarget}</div></div>
    <div class="card"><div class="lbl">No Verified Website</div><div class="val">${detail.summary.noWebsiteQualified}</div></div>
    <div class="card"><div class="lbl">Poor Website Redesign</div><div class="val">${detail.summary.poorWebsiteQualified}</div></div>
  </div>
  <table>
    <thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>
      ${rows.map((r) => `<tr>${r.map((c) => `<td>${String(c).replace(/</g, '&lt;')}</td>`).join('')}</tr>`).join('\n')}
    </tbody>
  </table>
</body>
</html>`;
    fs.writeFileSync(filePath, html, 'utf8');
    return { filePath, format: 'pdf', recordCount: filtered.length };
  }

  /**
   * Deletes a single daily work session and its associated batch items & report.
   * Preserves all Instagram connections, Inbox messages, and Potential Clients.
   */
  async deleteSession(sessionId: string): Promise<{ deleted: boolean }> {
    const client = await this.dbCtx.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM session_business_items WHERE session_id = $1`, [sessionId]);
      await client.query(`DELETE FROM daily_reports WHERE session_id = $1`, [sessionId]);
      const res = await client.query(`DELETE FROM daily_work_sessions WHERE id = $1`, [sessionId]);
      await client.query('COMMIT');
      return { deleted: (res.rowCount ?? 0) > 0 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Fully deletes all work history (daily sessions, batch items, daily reports, task runs,
   * and exported batch files) without touching Instagram connections, Inbox conversations, or Leads.
   */
  async clearAllHistory(): Promise<{
    deletedSessions: number;
    deletedReports: number;
    deletedItems: number;
    deletedExports: number;
  }> {
    const client = await this.dbCtx.pool.connect();
    let deletedSessions = 0;
    let deletedReports = 0;
    let deletedItems = 0;
    try {
      await client.query('BEGIN');
      deletedItems = (await client.query(`DELETE FROM session_business_items`)).rowCount ?? 0;
      deletedReports = (await client.query(`DELETE FROM daily_reports`)).rowCount ?? 0;
      deletedSessions = (await client.query(`DELETE FROM daily_work_sessions`)).rowCount ?? 0;
      await client.query(`DELETE FROM task_attempts`);
      await client.query(`DELETE FROM task_checkpoints`);
      await client.query(`DELETE FROM task_queue`);
      await client.query(`DELETE FROM agent_runs`);
      await client.query(`DELETE FROM action_dedupe_ledger`);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    let deletedExports = 0;
    const exportDir = path.join(this.dataDir, 'exports');
    if (fs.existsSync(exportDir)) {
      for (const entry of fs.readdirSync(exportDir)) {
        const full = path.join(exportDir, entry);
        try {
          fs.rmSync(full, { recursive: true, force: true });
          deletedExports += 1;
        } catch {
          // ignore locked export files
        }
      }
    }

    return { deletedSessions, deletedReports, deletedItems, deletedExports };
  }
}
