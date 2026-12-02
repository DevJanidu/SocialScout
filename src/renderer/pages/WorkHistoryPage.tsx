import { Suspense, lazy, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  Folder,
  Search,
  Trash2,
} from 'lucide-react';
import type { BatchExportFilter, BatchExportFormat } from '@core/workflow/work-history-service';
import { getApi } from '@renderer/lib/api';
import { humanizeMessage } from '@renderer/lib/human-language';
import { useUIStore } from '@renderer/stores/ui-store';
import { ProviderGlyph } from '@renderer/components/ui/brand-icons';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Modal,
  PageContainer,
  PageHeader,
  Select,
  StatusDot,
  type BadgeTone,
} from '@renderer/components/ui/primitives';

type BatchTab =
  | 'overview'
  | 'instagram'
  | 'tiktok'
  | 'no_website'
  | 'redesign'
  | 'engagement'
  | 'rejected'
  | 'activity';

const AnalyticsPage = lazy(() =>
  import('@renderer/pages/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage }))
);

function formatDuration(sec: number): string {
  if (sec <= 0) return '0s';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function sessionStatusBadge(status: string): { label: string; tone: BadgeTone } {
  if (status === 'completed') return { label: 'Day completed', tone: 'success' };
  if (status === 'running' || status === 'starting') return { label: 'Working', tone: 'info' };
  if (status === 'paused' || status === 'on_break' || status === 'interrupted') return { label: 'Paused', tone: 'warning' };
  if (status === 'error' || status === 'blocked') return { label: 'Stopped with issue', tone: 'danger' };
  return { label: status, tone: 'neutral' };
}

function BatchDetailView({
  sessionId,
  onBack,
}: {
  sessionId: string;
  onBack: () => void;
}) {
  const { pushToast } = useUIStore();
  const [tab, setTab] = useState<BatchTab>('overview');
  const [exportFilter, setExportFilter] = useState<BatchExportFilter>('all');

  const detailQ = useQuery({
    queryKey: ['work-history-detail', sessionId],
    queryFn: () => getApi().workHistory.getSessionDetail(sessionId),
  });

  const exportMut = useMutation({
    mutationFn: (format: BatchExportFormat) =>
      getApi().workHistory.exportBatch({ sessionId, format, filter: exportFilter }),
    onSuccess: (res) => {
      pushToast('success', `Exported ${res.recordCount} record(s) to ${res.filePath}`);
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const detail = detailQ.data;

  if (detailQ.isLoading) {
    return (
      <PageContainer size="wide">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" />
          Back to Work History
        </Button>
        <Card className="p-6 text-[13.5px] text-[var(--text-secondary)]">
          Loading daily batch details...
        </Card>
      </PageContainer>
    );
  }

  if (!detail) {
    return (
      <PageContainer size="wide">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" />
          Back to Work History
        </Button>
        <EmptyState
          icon={Folder}
          title="Session not found"
          description="This daily batch could not be loaded."
        />
      </PageContainer>
    );
  }

  const { summary, items, engagementDrafts, activity, report } = detail;
  const st = sessionStatusBadge(summary.status);

  const igItems = items.filter((i) => i.platform === 'instagram');
  const ttItems = items.filter((i) => i.platform === 'tiktok');
  const noWebsiteItems = items.filter(
    (i) =>
      i.discoveryStatus === 'qualified' &&
      (i.websiteClassification === 'no_verified_website' ||
        i.websiteClassification === 'social_media_only' ||
        i.websiteClassification === 'third_party_booking_only')
  );
  const redesignItems = items.filter(
    (i) => i.discoveryStatus === 'qualified' && i.websiteClassification === 'upgrade_opportunity'
  );
  const rejectedItems = items.filter((i) => i.discoveryStatus === 'rejected');

  const tabs: Array<{ id: BatchTab; label: string; count?: number }> = [
    { id: 'overview', label: 'Overview' },
    { id: 'instagram', label: 'Instagram', count: igItems.length },
    { id: 'tiktok', label: 'TikTok', count: ttItems.length },
    { id: 'no_website', label: 'No Website', count: noWebsiteItems.length },
    { id: 'redesign', label: 'Website Redesign', count: redesignItems.length },
    { id: 'engagement', label: 'Engagement', count: engagementDrafts.length },
    { id: 'rejected', label: 'Rejected Businesses', count: rejectedItems.length },
    { id: 'activity', label: 'Activity', count: activity.length },
  ];

  const renderBusinessList = (list: typeof items, showScreenshots = false) => {
    if (list.length === 0) {
      return (
        <Card className="p-6 text-[13.5px] text-[var(--text-muted)]">
          No businesses in this category for this session.
        </Card>
      );
    }
    return (
      <div className="space-y-2.5">
        {list.map((item) => (
          <Card key={item.id} className="p-4 space-y-2.5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <ProviderGlyph provider={item.platform} className="h-4 w-4" />
                  <span className="text-[15px] font-semibold text-[var(--text-primary)]">
                    {item.businessName}
                  </span>
                  {item.handle && (
                    <span className="text-[12.5px] text-[var(--text-muted)]">@{item.handle}</span>
                  )}
                  <Badge
                    tone={
                      item.discoveryStatus === 'qualified'
                        ? 'success'
                        : item.discoveryStatus === 'rejected'
                          ? 'neutral'
                          : 'info'
                    }
                  >
                    {item.discoveryStatus}
                  </Badge>
                  {item.isPreviouslyQualified && (
                    <Badge tone="warning">Previously qualified</Badge>
                  )}
                </div>
                <div className="text-[12.5px] text-[var(--text-secondary)]">
                  {item.industry} · {item.city ? `${item.city}, ` : ''}
                  {item.country}
                </div>
                <div className="text-[12.5px] text-[var(--text-primary)]">
                  {item.qualificationReason || item.rejectionReason || 'Evaluated during session.'}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Badge tone={item.websiteQualityScore === null ? 'warning' : 'info'}>
                  {item.websiteQualityScore !== null
                    ? `Website Quality: ${item.websiteQualityScore}/100`
                    : 'No Verified Independent Website'}
                </Badge>
                {item.profileUrl && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void getApi().window.openExternal(item.profileUrl!)}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Profile
                  </Button>
                )}
                {item.websiteUrl && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void getApi().window.openExternal(item.websiteUrl!)}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Website
                  </Button>
                )}
              </div>
            </div>

            {showScreenshots && (item.desktopScreenshotDataUrl || item.mobileScreenshotDataUrl) && (
              <div className="grid grid-cols-1 gap-3 pt-2 md:grid-cols-2">
                {item.desktopScreenshotDataUrl && (
                  <div className="space-y-1">
                    <div className="text-[11.5px] text-[var(--text-muted)]">Desktop screenshot</div>
                    <img
                      src={item.desktopScreenshotDataUrl}
                      alt={`${item.businessName} desktop`}
                      className="max-h-48 w-full rounded-lg border border-[var(--border-subtle)] object-cover object-top"
                    />
                  </div>
                )}
                {item.mobileScreenshotDataUrl && (
                  <div className="space-y-1">
                    <div className="text-[11.5px] text-[var(--text-muted)]">Mobile screenshot</div>
                    <img
                      src={item.mobileScreenshotDataUrl}
                      alt={`${item.businessName} mobile`}
                      className="max-h-48 rounded-lg border border-[var(--border-subtle)] object-cover object-top"
                    />
                  </div>
                )}
              </div>
            )}
          </Card>
        ))}
      </div>
    );
  };

  return (
    <PageContainer size="wide">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" />
          Back to Work History
        </Button>

        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={exportFilter}
            onChange={(e) => setExportFilter(e.target.value as BatchExportFilter)}
          >
            <option value="all">Export: All session records</option>
            <option value="qualified">Export: Qualified only</option>
            <option value="instagram">Export: Instagram only</option>
            <option value="tiktok">Export: TikTok only</option>
            <option value="no_website">Export: No Website only</option>
            <option value="poor_website">Export: Website Redesign only</option>
          </Select>
          {(['csv', 'excel', 'json', 'pdf'] as BatchExportFormat[]).map((fmt) => (
            <Button
              key={fmt}
              size="sm"
              variant="secondary"
              disabled={exportMut.isPending}
              onClick={() => exportMut.mutate(fmt)}
            >
              <Download className="h-3.5 w-3.5" />
              {fmt.toUpperCase()}
            </Button>
          ))}
        </div>
      </div>

      <PageHeader
        title={summary.batchDateLabel}
        subtitle={`${summary.sessionLabel} · Campaign: ${summary.campaignName} · Duration: ${formatDuration(summary.durationSeconds)}`}
        actions={<Badge tone={st.tone}>{st.label}</Badge>}
      />

      {/* 8-Tab Navigation */}
      <div className="flex flex-wrap gap-1.5 border-b border-[var(--border-subtle)] pb-3">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer ${
              tab === t.id
                ? 'bg-[var(--accent)] text-white'
                : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
            }`}
          >
            {t.label}
            {t.count !== undefined ? ` (${t.count})` : ''}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Card className="p-4">
              <div className="text-[12.5px] text-[var(--text-secondary)]">Instagram Qualified</div>
              <div className="mt-1 text-[24px] font-semibold tabular-nums text-pink-400">
                {summary.instagramQualified} / {summary.instagramTarget}
              </div>
              <div className="text-[11.5px] text-[var(--text-muted)]">
                {summary.instagramVerified} verified profiles
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-[12.5px] text-[var(--text-secondary)]">TikTok Qualified</div>
              <div className="mt-1 text-[24px] font-semibold tabular-nums text-cyan-400">
                {summary.tiktokQualified} / {summary.tiktokTarget}
              </div>
              <div className="text-[11.5px] text-[var(--text-muted)]">
                {summary.tiktokVerified} verified profiles
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-[12.5px] text-[var(--text-secondary)]">No Verified Website</div>
              <div className="mt-1 text-[24px] font-semibold tabular-nums text-amber-400">
                {summary.noWebsiteQualified}
              </div>
              <div className="text-[11.5px] text-[var(--text-muted)]">Priority A opportunities</div>
            </Card>
            <Card className="p-4">
              <div className="text-[12.5px] text-[var(--text-secondary)]">Poor Website Redesign</div>
              <div className="mt-1 text-[24px] font-semibold tabular-nums text-emerald-400">
                {summary.poorWebsiteQualified}
              </div>
              <div className="text-[11.5px] text-[var(--text-muted)]">
                {summary.websitesInvestigated} websites checked · {summary.rejectedCount} rejected
              </div>
            </Card>
          </div>

          <Card className="p-5 space-y-2">
            <div className="text-[15px] font-semibold">Daily Batch Summary</div>
            <p className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
              {report?.summaryText
                ? humanizeMessage(report.summaryText)
                : `Session recorded ${summary.instagramQualified} Instagram and ${summary.tiktokQualified} TikTok qualified businesses, with ${summary.noWebsiteQualified} businesses without verified websites and ${summary.poorWebsiteQualified} website redesign opportunities.`}
            </p>
          </Card>
        </div>
      )}

      {tab === 'instagram' && renderBusinessList(igItems)}
      {tab === 'tiktok' && renderBusinessList(ttItems)}
      {tab === 'no_website' && renderBusinessList(noWebsiteItems)}
      {tab === 'redesign' && renderBusinessList(redesignItems, true)}
      {tab === 'rejected' && renderBusinessList(rejectedItems)}

      {tab === 'engagement' && (
        <div className="space-y-2.5">
          {engagementDrafts.length === 0 ? (
            <Card className="p-6 text-[13.5px] text-[var(--text-muted)]">
              No engagement drafts were prepared during this session.
            </Card>
          ) : (
            engagementDrafts.map((d) => (
              <Card key={d.id} className="p-4 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[14px] font-semibold">{d.businessName}</span>
                  <Badge tone="info">{d.status}</Badge>
                </div>
                <div className="text-[13px] text-[var(--text-primary)]">{d.draftText}</div>
                <div className="text-[12px] text-[var(--text-muted)]">{d.contentContext}</div>
              </Card>
            ))
          )}
        </div>
      )}

      {tab === 'activity' && (
        <Card className="divide-y divide-[var(--border-subtle)]">
          {activity.length === 0 ? (
            <div className="p-6 text-[13.5px] text-[var(--text-muted)]">No activity recorded.</div>
          ) : (
            activity.map((a) => (
              <div key={a.id} className="flex items-start justify-between gap-3 px-4 py-3 text-[13px]">
                <div className="space-y-0.5">
                  <div className="text-[var(--text-primary)]">{humanizeMessage(a.message)}</div>
                  <div className="text-[11.5px] text-[var(--text-muted)]">{a.category}</div>
                </div>
                <span className="shrink-0 text-[11.5px] text-[var(--text-muted)]">
                  {new Date(a.createdAt).toLocaleTimeString()}
                </span>
              </div>
            ))
          )}
        </Card>
      )}
    </PageContainer>
  );
}

export function WorkHistoryPage() {
  const qc = useQueryClient();
  const { pushToast } = useUIStore();
  const [search, setSearch] = useState('');
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [historyView, setHistoryView] = useState<'batches' | 'reports'>('batches');
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [confirmDeleteSessionId, setConfirmDeleteSessionId] = useState<string | null>(null);

  const batchesQ = useQuery({
    queryKey: ['work-history-batches'],
    queryFn: () => getApi().workHistory.listBatches(90),
    refetchInterval: 8000,
  });

  const invalidateHistory = () => {
    void qc.invalidateQueries({ queryKey: ['work-history-batches'] });
    void qc.invalidateQueries({ queryKey: ['work-history-detail'] });
    void qc.invalidateQueries({ queryKey: ['work-session'] });
    void qc.invalidateQueries({ queryKey: ['daily-reports'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  };

  const deleteSessionMut = useMutation({
    mutationFn: (sessionId: string) => getApi().workHistory.deleteSession(sessionId),
    onSuccess: () => {
      setConfirmDeleteSessionId(null);
      if (selectedSessionId === confirmDeleteSessionId) {
        setSelectedSessionId(null);
      }
      invalidateHistory();
      pushToast('success', 'Work session deleted.');
    },
    onError: (err) => pushToast('error', err instanceof Error ? err.message : String(err)),
  });

  const clearAllMut = useMutation({
    mutationFn: () => getApi().workHistory.clearAll(),
    onSuccess: (res) => {
      setConfirmClearAll(false);
      setSelectedSessionId(null);
      invalidateHistory();
      pushToast(
        'success',
        `Cleared work history (${res.deletedSessions} session${res.deletedSessions === 1 ? '' : 's'}, ${res.deletedReports} report${res.deletedReports === 1 ? '' : 's'}).`
      );
    },
    onError: (err) => pushToast('error', err instanceof Error ? err.message : String(err)),
  });

  const filteredGroups = useMemo(() => {
    const groups = batchesQ.data ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((g) => ({
        ...g,
        sessions: g.sessions.filter(
          (s) =>
            g.dateLabel.toLowerCase().includes(q) ||
            g.dateKey.includes(q) ||
            s.sessionLabel.toLowerCase().includes(q) ||
            s.campaignName.toLowerCase().includes(q)
        ),
      }))
      .filter((g) => g.sessions.length > 0);
  }, [batchesQ.data, search]);

  if (selectedSessionId) {
    return (
      <BatchDetailView
        sessionId={selectedSessionId}
        onBack={() => setSelectedSessionId(null)}
      />
    );
  }

  return (
    <PageContainer size="wide">
      <PageHeader
        title="Work History & Reports"
        subtitle="Browse saved daily work batches by date and review your plain-English daily reports."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
              <button
                type="button"
                onClick={() => setHistoryView('batches')}
                className={`rounded-md px-3 py-1 text-[12.5px] font-medium transition-colors cursor-pointer ${
                  historyView === 'batches'
                    ? 'bg-[var(--accent)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Daily Batches
              </button>
              <button
                type="button"
                onClick={() => setHistoryView('reports')}
                className={`rounded-md px-3 py-1 text-[12.5px] font-medium transition-colors cursor-pointer ${
                  historyView === 'reports'
                    ? 'bg-[var(--accent)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Daily Reports
              </button>
            </div>
            {(batchesQ.data?.length ?? 0) > 0 && (
              <Button
                variant="dangerOutline"
                size="sm"
                onClick={() => setConfirmClearAll(true)}
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear History
              </Button>
            )}
          </div>
        }
      />

      {historyView === 'reports' ? (
        <Suspense fallback={<div className="p-8 text-center text-[13px] text-[var(--text-muted)]">Loading reports...</div>}>
          <AnalyticsPage embedded />
        </Suspense>
      ) : (
        <>

      <div className="relative">
        <Search className="pointer-events-none absolute left-3.5 top-2.5 h-4 w-4 text-[var(--text-muted)]" />
        <Input
          className="pl-10"
          placeholder="Search by date, session name, or campaign..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {filteredGroups.length === 0 ? (
        <EmptyState
          icon={Folder}
          title="No saved work batches yet"
          description="Press Start Day on the Home page. Each workday will automatically appear here as a dated batch."
        />
      ) : (
        <div className="space-y-4">
          {filteredGroups.map((group) => (
            <div key={group.dateKey} className="space-y-2.5">
              {group.sessions.map((s) => {
                const st = sessionStatusBadge(s.status);
                return (
                  <Card
                    key={s.id}
                    className="p-5 hover:border-[var(--border-strong)] transition-colors cursor-pointer"
                  >
                    <div className="flex flex-col gap-4" onClick={() => setSelectedSessionId(s.id)}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3">
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-400">
                            <Folder className="h-5 w-5" />
                          </div>
                          <div>
                            <div className="text-[16px] font-semibold text-[var(--text-primary)]">
                              {group.dateLabel}
                            </div>
                            <div className="text-[12.5px] text-[var(--text-secondary)]">
                              {s.sessionLabel} · {s.campaignName} ·{' '}
                              <span className="inline-flex items-center gap-1">
                                <Clock className="h-3 w-3" />
                                {formatDuration(s.durationSeconds)}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          {s.status === 'completed' ? (
                            <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                          ) : (
                            <StatusDot tone={st.tone} />
                          )}
                          <button
                            type="button"
                            title="Delete session"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteSessionId(s.id);
                            }}
                            className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-400 transition-colors cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 border-y border-[var(--border-subtle)] py-3 text-[13.5px]">
                        <div className="flex items-center gap-2 font-medium">
                          <ProviderGlyph provider="instagram" className="h-4 w-4" />
                          <span>
                            {s.instagramQualified} / {s.instagramTarget} Instagram
                          </span>
                        </div>
                        <div className="flex items-center gap-2 font-medium">
                          <ProviderGlyph provider="tiktok" className="h-4 w-4" />
                          <span>
                            {s.tiktokQualified} / {s.tiktokTarget} TikTok
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-4 text-[13px]">
                        <div>
                          <div className="text-[var(--text-muted)]">No website</div>
                          <div className="mt-0.5 text-[18px] font-semibold tabular-nums text-[var(--text-primary)]">
                            {s.noWebsiteQualified}
                          </div>
                        </div>
                        <div>
                          <div className="text-[var(--text-muted)]">Poor website</div>
                          <div className="mt-0.5 text-[18px] font-semibold tabular-nums text-[var(--text-primary)]">
                            {s.poorWebsiteQualified}
                          </div>
                        </div>
                        <div>
                          <div className="text-[var(--text-muted)]">Drafts</div>
                          <div className="mt-0.5 text-[18px] font-semibold tabular-nums text-[var(--text-primary)]">
                            {s.engagementDraftsPrepared}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between pt-1">
                        <Badge tone={st.tone}>{st.label}</Badge>
                        <span className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--accent)]">
                          View session
                          <ChevronRight className="h-4 w-4" />
                        </span>
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          ))}
        </div>
      )}
        </>
      )}

      <Modal
        open={confirmClearAll}
        onOpenChange={(open) => setConfirmClearAll(open)}
        title="Delete all work history"
      >
        <div className="space-y-4">
          <p className="text-[13px] text-[var(--text-secondary)]">
            Permanently delete all saved daily work batches, session reports, task runs, and exported batch files?
            Your connected Instagram account, Inbox conversations, and Potential Clients will be preserved.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setConfirmClearAll(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={clearAllMut.isPending}
              onClick={() => clearAllMut.mutate()}
            >
              {clearAllMut.isPending ? 'Deleting...' : 'Delete All Work History'}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(confirmDeleteSessionId)}
        onOpenChange={(open) => {
          if (!open) setConfirmDeleteSessionId(null);
        }}
        title="Delete work session"
      >
        <div className="space-y-4">
          <p className="text-[13px] text-[var(--text-secondary)]">
            Permanently delete this work session and its daily report? Your Potential Clients and Inbox messages will not be affected.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setConfirmDeleteSessionId(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={deleteSessionMut.isPending}
              onClick={() => confirmDeleteSessionId && deleteSessionMut.mutate(confirmDeleteSessionId)}
            >
              {deleteSessionMut.isPending ? 'Deleting...' : 'Delete Session'}
            </Button>
          </div>
        </div>
      </Modal>
    </PageContainer>
  );
}
