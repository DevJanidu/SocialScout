import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Globe, RefreshCw, Search, ShieldCheck, Users } from 'lucide-react';
import { getApi } from '@renderer/lib/api';
import { formatRelativeTime } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import { ProviderGlyph } from '@renderer/components/ui/brand-icons';
import { InstagramDiscoveryPanels } from '@renderer/components/instagram/InstagramDiscoveryPanels';
import {
  Badge,
  Button,
  Collapsible,
  EmptyState,
  GroupedList,
  Input,
  Modal,
  PageContainer,
  PageHeader,
  Select,
  type BadgeTone,
} from '@renderer/components/ui/primitives';

type LeadViewTab =
  | 'all'
  | 'instagram'
  | 'tiktok'
  | 'no_website'
  | 'redesign'
  | 'engagement_ready'
  | 'contacted'
  | 'interested'
  | 'rejected';

const VIEW_TABS: Array<{ id: LeadViewTab; label: string }> = [
  { id: 'all', label: 'All leads' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'no_website', label: 'No verified website' },
  { id: 'redesign', label: 'Website redesign' },
  { id: 'engagement_ready', label: 'Engagement ready' },
  { id: 'contacted', label: 'Contacted' },
  { id: 'interested', label: 'Interested' },
  { id: 'rejected', label: 'Rejected' },
];

const CRM_STAGES = [
  'discovered',
  'verified',
  'qualified',
  'engagement_prepared',
  'engagement_confirmed',
  'outreach_prepared',
  'contacted',
  'replied',
  'interested',
  'demo_requested',
  'proposal_sent',
  'client_acquired',
  'not_interested',
  'do_not_contact',
] as const;

function websiteBadge(status: string, qualityScore: number | null): { label: string; tone: BadgeTone } {
  if (status === 'no_verified_website') return { label: 'No Verified Website', tone: 'warning' };
  if (status === 'social_media_only') return { label: 'Social Media Only', tone: 'warning' };
  if (status === 'third_party_booking_only') return { label: 'Booking Page Only', tone: 'info' };
  if (status === 'inaccessible_or_unverified') return { label: 'Inaccessible', tone: 'danger' };
  if (status === 'professional_website') {
    return { label: `Strong (${qualityScore ?? '-'})`, tone: 'success' };
  }
  return { label: qualityScore !== null ? `Upgrade (${qualityScore}/100)` : 'Upgrade Opportunity', tone: 'info' };
}

export function LeadsPage() {
  const qc = useQueryClient();
  const { pushToast, setRoute } = useUIStore();
  const [viewTab, setViewTab] = useState<LeadViewTab>('all');
  const [dateRange, setDateRange] = useState<'today' | 'yesterday' | '7d' | '30d' | 'all'>('all');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'opportunity' | 'quality_asc' | 'newest'>('opportunity');
  const [selectedBizId, setSelectedBizId] = useState<string | null>(null);

  const leadsQ = useQuery({
    queryKey: ['social-leads'],
    queryFn: () => getApi().socialLeads.list(),
    refetchInterval: 6000,
  });

  const detailQ = useQuery({
    queryKey: ['social-lead-detail', selectedBizId],
    queryFn: () => getApi().socialLeads.detail(selectedBizId!),
    enabled: Boolean(selectedBizId),
  });

  const investigateMut = useMutation({
    mutationFn: (businessId: string) => getApi().socialLeads.investigateWebsite(businessId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['social-leads'] });
      void qc.invalidateQueries({ queryKey: ['social-lead-detail', selectedBizId] });
      pushToast('success', 'Website investigation & screenshots updated.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const crmStageMut = useMutation({
    mutationFn: ({ leadId, crmStage }: { leadId: string; crmStage: (typeof CRM_STAGES)[number] }) =>
      getApi().socialLeads.updateCrmStage(leadId, crmStage),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['social-leads'] });
      void qc.invalidateQueries({ queryKey: ['social-lead-detail', selectedBizId] });
      pushToast('success', 'CRM stage updated.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const allLeads = leadsQ.data ?? [];

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const nowMs = Date.now();
    const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date(nowMs));
    const yesterdayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date(nowMs - 86_400_000));

    const list = allLeads.filter((l) => {
      if (dateRange !== 'all') {
        const updatedMs = Date.parse(l.updatedAt);
        const leadKey = Number.isFinite(updatedMs)
          ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date(updatedMs))
          : '';
        if (dateRange === 'today' && leadKey !== todayKey) return false;
        if (dateRange === 'yesterday' && leadKey !== yesterdayKey) return false;
        if (dateRange === '7d' && (!Number.isFinite(updatedMs) || nowMs - updatedMs > 7 * 86_400_000)) return false;
        if (dateRange === '30d' && (!Number.isFinite(updatedMs) || nowMs - updatedMs > 30 * 86_400_000)) return false;
      }
      if (viewTab === 'instagram' && l.primaryPlatform !== 'instagram' && l.primaryPlatform !== 'both') return false;
      if (viewTab === 'tiktok' && l.primaryPlatform !== 'tiktok' && l.primaryPlatform !== 'both') return false;
      if (viewTab === 'no_website' && l.websiteStatus !== 'no_verified_website' && l.websiteStatus !== 'social_media_only') return false;
      if (viewTab === 'redesign' && l.websiteStatus !== 'upgrade_opportunity' && l.websiteStatus !== 'third_party_booking_only') return false;
      if (viewTab === 'engagement_ready' && (!l.primaryPlatform || l.rejectionReason || l.doNotContact)) return false;
      if (viewTab === 'contacted' && l.crmStage !== 'contacted' && l.crmStage !== 'replied') return false;
      if (viewTab === 'interested' && !['interested', 'demo_requested', 'proposal_sent', 'client_acquired'].includes(l.crmStage)) return false;
      if (viewTab === 'rejected' && !l.rejectionReason && l.crmStage !== 'not_interested' && l.crmStage !== 'do_not_contact') return false;
      if (q) {
        return (
          l.businessName.toLowerCase().includes(q) ||
          (l.instagramHandle ?? '').toLowerCase().includes(q) ||
          (l.tiktokHandle ?? '').toLowerCase().includes(q) ||
          l.industry.toLowerCase().includes(q) ||
          (l.city ?? '').toLowerCase().includes(q) ||
          l.country.toLowerCase().includes(q)
        );
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'newest') return b.updatedAt.localeCompare(a.updatedAt);
      if (sortBy === 'quality_asc') return (a.websiteQualityScore ?? -1) - (b.websiteQualityScore ?? -1);
      return b.opportunityScore - a.opportunityScore;
    });
  }, [allLeads, viewTab, dateRange, search, sortBy]);

  const openExternal = (url: string | null) => {
    if (!url) return;
    void getApi().window.openExternal(url);
  };

  const detail = detailQ.data;

  return (
    <PageContainer size="wide">
      <PageHeader
        title="Potential Clients"
        subtitle="Real Instagram and TikTok businesses that need a new or improved website, with plain-English findings and screenshots."
        actions={
          <Button variant="secondary" size="md" onClick={() => void leadsQ.refetch()}>
            <RefreshCw className="h-4 w-4" />
            Refresh
          </Button>
        }
      />

      <InstagramDiscoveryPanels
        leads={allLeads.map((l) => ({ id: l.id, businessName: l.businessName }))}
      />

      {/* Date Window Quick Filters */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'today', label: 'Today' },
              { id: 'yesterday', label: 'Yesterday' },
              { id: '7d', label: 'Last 7 days' },
              { id: '30d', label: 'Last 30 days' },
              { id: 'all', label: 'All time' },
            ] as const
          ).map((dr) => (
            <button
              key={dr.id}
              type="button"
              onClick={() => setDateRange(dr.id)}
              className={`rounded-lg px-3 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                dateRange === dr.id
                  ? 'bg-[var(--text-primary)] text-[var(--bg-canvas)]'
                  : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {dr.label}
            </button>
          ))}
        </div>
        <Button variant="ghost" size="sm" onClick={() => setRoute('work-history')}>
          Browse by Daily Batch →
        </Button>
      </div>

      {/* Platform & Pipeline View Tabs */}
      <div className="flex flex-wrap items-center gap-1.5">
        {VIEW_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setViewTab(t.id)}
            className={`rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer ${
              viewTab === t.id
                ? 'bg-[var(--accent)] text-white'
                : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Search & Sort */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="pointer-events-none absolute left-3.5 top-2.5 h-4 w-4 text-[var(--text-muted)]" />
          <Input
            className="pl-10"
            placeholder="Search by business name, @username, city, or industry..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Select value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)}>
          <option value="opportunity">Highest opportunity score</option>
          <option value="quality_asc">Lowest website quality first</option>
          <option value="newest">Most recently updated</option>
        </Select>
        <span className="text-[12.5px] text-[var(--text-muted)] tabular-nums">
          {filtered.length} lead{filtered.length === 1 ? '' : 's'}
        </span>
      </div>

      {/* Leads List */}
      {filtered.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No matching potential clients yet"
          description="Press Start Day on the Home page and SocialScout will find active Instagram and TikTok businesses that need website help."
          action={
            <Button variant="default" size="md" onClick={() => setRoute('overview')}>
              Go to Home
            </Button>
          }
        />
      ) : (
        <GroupedList>
          {filtered.map((lead) => {
            const wb = websiteBadge(lead.websiteStatus, lead.websiteQualityScore);
            return (
              <div
                key={lead.id}
                onClick={() => setSelectedBizId(lead.businessId)}
                className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--bg-hover)]/50 transition-colors cursor-pointer"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    {lead.primaryPlatform === 'instagram' || lead.primaryPlatform === 'both' ? (
                      <ProviderGlyph provider="instagram" className="h-4 w-4 shrink-0" />
                    ) : null}
                    {lead.primaryPlatform === 'tiktok' || lead.primaryPlatform === 'both' ? (
                      <ProviderGlyph provider="tiktok" className="h-4 w-4 shrink-0" />
                    ) : null}
                    <span className="text-[15px] font-semibold text-[var(--text-primary)]">
                      {lead.businessName}
                    </span>
                    {lead.instagramHandle && (
                      <span className="font-mono-code text-[12.5px] text-[var(--text-secondary)]">
                        IG @{lead.instagramHandle}
                      </span>
                    )}
                    {lead.tiktokHandle && (
                      <span className="font-mono-code text-[12.5px] text-[var(--text-secondary)]">
                        TT @{lead.tiktokHandle}
                      </span>
                    )}
                    {lead.doNotContact && <Badge tone="danger">Do Not Contact</Badge>}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-[var(--text-muted)]">
                    <span>
                      {lead.industry} · {lead.city ? `${lead.city}, ` : ''}
                      {lead.country}
                    </span>
                    <span>Verification: {lead.verificationStatus.replace(/_/g, ' ')}</span>
                    <span>Activity: {lead.activityStatus.replace(/_/g, ' ')}</span>
                    <span>CRM: {lead.crmStage.replace(/_/g, ' ')}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <Badge tone={wb.tone}>{wb.label}</Badge>
                  <div className="text-right">
                    <div className="text-[11px] text-[var(--text-muted)]">Opportunity</div>
                    <div className="font-mono-code text-[15px] font-bold text-[var(--text-primary)] tabular-nums">
                      {lead.opportunityScore}/100
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </GroupedList>
      )}

      {/* Comprehensive Business Detail Modal */}
      <Modal
        open={Boolean(selectedBizId)}
        onOpenChange={(o) => !o && setSelectedBizId(null)}
        title={detail?.business.name ?? 'Business Details'}
        description={
          detail
            ? `${detail.business.industry} · ${detail.business.city ? `${detail.business.city}, ` : ''}${detail.business.country} · Recommended: ${detail.lead.recommendedService}`
            : 'Loading business evidence...'
        }
      >
        {detail ? (
          <div className="space-y-5 max-h-[72vh] overflow-y-auto pr-1 text-[13px]">
            {/* Direct Action Links */}
            <div className="flex flex-wrap items-center gap-2">
              {detail.socialProfiles.map((p) => (
                <Button key={p.id} size="sm" variant="secondary" onClick={() => openExternal(p.profileUrl)}>
                  <ProviderGlyph provider={p.platform} className="h-3.5 w-3.5" />
                  @{p.handle}
                  <ExternalLink className="h-3 w-3" />
                </Button>
              ))}
              {detail.business.websiteUrl && (
                <Button size="sm" variant="secondary" onClick={() => openExternal(detail.business.websiteUrl)}>
                  <Globe className="h-3.5 w-3.5" />
                  Website
                  <ExternalLink className="h-3 w-3" />
                </Button>
              )}
              <Button
                size="sm"
                variant="default"
                disabled={investigateMut.isPending}
                onClick={() => investigateMut.mutate(detail.business.id)}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {investigateMut.isPending ? 'Investigating...' : 'Run Website Audit + Screenshots'}
              </Button>
            </div>

            {/* Scores Side by Side */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-lg bg-[var(--bg-input)] p-3">
                <div className="text-[11.5px] text-[var(--text-muted)]">Lead Opportunity</div>
                <div className="mt-0.5 font-mono-code text-[18px] font-bold text-[var(--text-primary)]">
                  {detail.lead.opportunityScore}/100
                </div>
              </div>
              <div className="rounded-lg bg-[var(--bg-input)] p-3">
                <div className="text-[11.5px] text-[var(--text-muted)]">Website Quality</div>
                <div className="mt-0.5 font-mono-code text-[18px] font-bold text-[var(--text-primary)]">
                  {detail.latestAudit?.qualityScore !== null && detail.latestAudit?.qualityScore !== undefined
                    ? `${detail.latestAudit.qualityScore}/100`
                    : 'No Verified Site'}
                </div>
              </div>
              <div className="rounded-lg bg-[var(--bg-input)] p-3">
                <div className="text-[11.5px] text-[var(--text-muted)]">Audit Coverage</div>
                <div className="mt-0.5 font-mono-code text-[18px] font-bold text-[var(--text-primary)]">
                  {detail.latestAudit?.coveragePct ?? 0}%
                </div>
              </div>
              <div className="rounded-lg bg-[var(--bg-input)] p-3">
                <div className="text-[11.5px] text-[var(--text-muted)]">Confidence</div>
                <div className="mt-0.5 font-mono-code text-[18px] font-bold text-[var(--text-primary)]">
                  {detail.lead.verificationConfidence}%
                </div>
              </div>
            </div>

            {/* Real Desktop & Mobile Screenshots */}
            {(detail.latestAudit?.desktopScreenshotDataUrl || detail.latestAudit?.mobileScreenshotDataUrl) && (
              <div className="space-y-2">
                <div className="font-medium text-[var(--text-primary)]">Captured Website Screenshots</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {detail.latestAudit.desktopScreenshotDataUrl && (
                    <div className="sm:col-span-2 rounded-lg border border-[var(--border-subtle)] overflow-hidden bg-black/20">
                      <div className="px-2.5 py-1 text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                        Desktop (1280x800)
                      </div>
                      <img
                        src={detail.latestAudit.desktopScreenshotDataUrl}
                        alt="Desktop website screenshot"
                        className="w-full h-auto block"
                      />
                    </div>
                  )}
                  {detail.latestAudit.mobileScreenshotDataUrl && (
                    <div className="rounded-lg border border-[var(--border-subtle)] overflow-hidden bg-black/20">
                      <div className="px-2.5 py-1 text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                        Mobile (390x844) {detail.latestAudit.horizontalOverflowMobile ? '· Overflow detected' : '· Fits width'}
                      </div>
                      <img
                        src={detail.latestAudit.mobileScreenshotDataUrl}
                        alt="Mobile website screenshot"
                        className="w-full h-auto block"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 7-Category Transparent Website Quality Evidence */}
            {detail.latestAudit && detail.latestAudit.categories.length > 0 && (
              <Collapsible label={`Website Quality Breakdown (${detail.latestAudit.categories.length} categories)`}>
                <div className="space-y-2 pt-2">
                  {detail.latestAudit.categories.map((cat) => (
                    <div key={cat.category} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[var(--text-primary)]">
                          {cat.label} ({cat.weight}%)
                        </span>
                        <Badge tone={!cat.available ? 'neutral' : (cat.score ?? 0) >= 80 ? 'success' : (cat.score ?? 0) >= 55 ? 'warning' : 'danger'}>
                          {cat.score !== null ? `${cat.score}/100` : 'Unavailable'}
                        </Badge>
                      </div>
                      <div className="text-[11.5px] text-[var(--text-muted)]">
                        Method: {cat.method} · Confidence: {cat.confidence}
                      </div>
                      {cat.findings.map((f, i) => (
                        <div key={i} className="text-[12px] text-[var(--text-secondary)]">• {f}</div>
                      ))}
                      {cat.recommendations.length > 0 && (
                        <div className="text-[12px] text-amber-300">
                          Recommended: {cat.recommendations.join(' ')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </Collapsible>
            )}

            {/* Qualification Reasons */}
            <div className="space-y-1.5">
              <div className="font-medium text-[var(--text-primary)]">Why this business qualified</div>
              <div className="space-y-1">
                {detail.lead.reasons.map((r, i) => (
                  <div key={i} className="flex items-start justify-between gap-3 rounded-md bg-[var(--bg-input)] px-3 py-2 text-[12px]">
                    <span className="text-[var(--text-secondary)]">{r.reason}</span>
                    <span className="font-mono-code font-semibold text-[var(--text-primary)] shrink-0">
                      +{r.points}/{r.maxPoints}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* 14-Stage Client Relationship Pipeline & History */}
            <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="font-medium text-[var(--text-primary)]">Client Relationship Stage</span>
                <Select
                  value={detail.lead.crmStage}
                  onChange={(e) =>
                    crmStageMut.mutate({
                      leadId: detail.lead.id,
                      crmStage: e.target.value as (typeof CRM_STAGES)[number],
                    })
                  }
                >
                  {CRM_STAGES.map((st) => (
                    <option key={st} value={st}>
                      {st.replace(/_/g, ' ')}
                    </option>
                  ))}
                </Select>
              </div>
              {detail.outreachHistory.length > 0 && (
                <div className="space-y-1">
                  {detail.outreachHistory.slice(0, 8).map((ev) => (
                    <div key={ev.id} className="flex items-center justify-between gap-2 text-[12px] text-[var(--text-secondary)]">
                      <span>
                        <strong className="text-[var(--text-primary)]">{ev.eventType.replace(/_/g, ' ')}</strong>
                        {ev.notes ? ` — ${ev.notes}` : ''}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                        {formatRelativeTime(ev.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="py-8 text-center text-[13px] text-[var(--text-muted)]">Loading business details...</div>
        )}
      </Modal>
    </PageContainer>
  );
}
