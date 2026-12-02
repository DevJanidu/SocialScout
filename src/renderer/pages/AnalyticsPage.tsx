import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, CheckCircle2, FileText, Globe, MessageSquare, Sparkles } from 'lucide-react';
import { getApi } from '@renderer/lib/api';
import { formatNumber } from '@renderer/lib/utils';
import { humanizeMessage } from '@renderer/lib/human-language';
import { useUIStore } from '@renderer/stores/ui-store';
import { InstagramAnalyticsSection } from '@renderer/components/instagram/InstagramAnalyticsSection';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  PageContainer,
  PageHeader,
} from '@renderer/components/ui/primitives';

export function AnalyticsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { setRoute } = useUIStore();
  const [showEmptyRuns, setShowEmptyRuns] = useState(false);
  const reportsQ = useQuery({
    queryKey: ['daily-reports-full'],
    queryFn: () => getApi().workSession.listReports(20),
  });
  const socialLeadsQ = useQuery({
    queryKey: ['social-leads'],
    queryFn: () => getApi().socialLeads.list(),
  });
  const bizQ = useQuery({
    queryKey: ['businesses'],
    queryFn: () => getApi().businesses.list(),
  });
  const relsQ = useQuery({
    queryKey: ['business-relationships-funnel'],
    queryFn: () => getApi().relationships.list('all'),
  });
  const inboxQ = useQuery({
    queryKey: ['inbox-overview-funnel'],
    queryFn: () => getApi().inbox.getOverview(),
  });

  const allReports = reportsQ.data ?? [];
  const reports = showEmptyRuns
    ? allReports
    : allReports.filter((r) => {
        const ig = r.instagramMetrics;
        const tt = r.tiktokMetrics;
        return (ig?.businessesQualified ?? 0) + (tt?.businessesQualified ?? 0) + (ig?.profilesDiscovered ?? 0) + (tt?.profilesDiscovered ?? 0) > 0;
      });
  const emptyRunsCount = allReports.length - reports.length;
  const leads = socialLeadsQ.data ?? [];
  const businesses = bizQ.data ?? [];
  const rels = relsQ.data ?? [];
  const inbox = inboxQ.data;

  const funnelCounts = {
    qualified: leads.filter((l) => !l.rejectionReason).length,
    engaged: rels.filter((r) => ['engaged', 'responded', 'outreach_ready', 'contacted', 'interested', 'demo_requested', 'proposal_sent', 'client_acquired'].includes(r.stage)).length,
    replied: rels.filter((r) => ['responded', 'interested', 'demo_requested', 'proposal_sent', 'client_acquired'].includes(r.stage)).length + (inbox?.potentialClientEnquiries ?? 0),
    demoRequested: Math.max(rels.filter((r) => r.stage === 'demo_requested').length, inbox?.demoRequests ?? 0),
    proposalSent: rels.filter((r) => r.stage === 'proposal_sent').length,
    clientAcquired: rels.filter((r) => r.stage === 'client_acquired').length,
  };
  const estimatedHoursSaved = ((businesses.length * 4) / 60).toFixed(1);

  const igQualified = leads.filter(
    (l) => (l.primaryPlatform === 'instagram' || l.primaryPlatform === 'both') && !l.rejectionReason
  ).length;
  const ttQualified = leads.filter(
    (l) => (l.primaryPlatform === 'tiktok' || l.primaryPlatform === 'both') && !l.rejectionReason
  ).length;
  const noWebsiteCount = leads.filter(
    (l) => l.websiteStatus === 'no_verified_website' || l.websiteStatus === 'social_media_only'
  ).length;
  const upgradeCount = leads.filter(
    (l) => l.websiteStatus === 'upgrade_opportunity' || l.websiteStatus === 'third_party_booking_only'
  ).length;

  const byCountry = new Map<string, number>();
  const byIndustry = new Map<string, number>();
  for (const b of businesses) {
    byCountry.set(b.country, (byCountry.get(b.country) ?? 0) + 1);
    byIndustry.set(b.industry, (byIndustry.get(b.industry) ?? 0) + 1);
  }

  const content = (
    <div className="space-y-5">
      {!embedded && (
        <PageHeader
          title="Reports"
          subtitle="Plain-English daily summaries of Instagram and TikTok clients discovered, website opportunities found, and conversion outcomes."
          actions={
            <Button variant="secondary" size="md" onClick={() => setRoute('leads')}>
              Review Potential Clients
            </Button>
          }
        />
      )}

      {/* Client Acquisition Conversion Funnel (Confirmed Events Only) */}
      <InstagramAnalyticsSection />

      <Card className="p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">Client Acquisition Funnel</h3>
            <p className="text-[12.5px] text-[var(--text-muted)]">
              Real confirmed pipeline progress across Instagram & TikTok. Estimated research time saved:{' '}
              <strong className="text-[var(--text-primary)]">~{estimatedHoursSaved} hrs</strong> (est. 4 min per verified business).
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => setRoute('leads')}>
            Review Potential Clients
          </Button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          {[
            ['Qualified', funnelCounts.qualified],
            ['Engaged', funnelCounts.engaged],
            ['Replied', funnelCounts.replied],
            ['Demo Requested', funnelCounts.demoRequested],
            ['Proposal Sent', funnelCounts.proposalSent],
            ['Client Acquired', funnelCounts.clientAcquired],
          ].map(([label, val]) => (
            <div key={String(label)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 px-3 py-2.5">
              <div className="text-[11.5px] text-[var(--text-muted)]">{label}</div>
              <div className="mt-1 text-[20px] font-semibold tabular-nums text-[var(--text-primary)]">{val}</div>
            </div>
          ))}
        </div>
      </Card>

      {/* Top Plain-English KPIs */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card className="p-5">
          <div className="text-[13px] text-[var(--text-secondary)]">Instagram Qualified Clients</div>
          <div className="mt-2 text-[28px] font-semibold tabular-nums text-pink-400">
            {formatNumber(igQualified)}
          </div>
          <div className="mt-1 text-[12px] text-[var(--text-muted)]">Verified Instagram profiles</div>
        </Card>
        <Card className="p-5">
          <div className="text-[13px] text-[var(--text-secondary)]">TikTok Qualified Clients</div>
          <div className="mt-2 text-[28px] font-semibold tabular-nums text-cyan-400">
            {formatNumber(ttQualified)}
          </div>
          <div className="mt-1 text-[12px] text-[var(--text-muted)]">Verified TikTok profiles</div>
        </Card>
        <Card className="p-5">
          <div className="text-[13px] text-[var(--text-secondary)]">No Verified Website</div>
          <div className="mt-2 text-[28px] font-semibold tabular-nums text-amber-400">
            {formatNumber(noWebsiteCount)}
          </div>
          <div className="mt-1 text-[12px] text-[var(--text-muted)]">New website build opportunities</div>
        </Card>
        <Card className="p-5">
          <div className="text-[13px] text-[var(--text-secondary)]">Website Upgrade Opportunities</div>
          <div className="mt-2 text-[28px] font-semibold tabular-nums text-emerald-400">
            {formatNumber(upgradeCount)}
          </div>
          <div className="mt-1 text-[12px] text-[var(--text-muted)]">Redesign or booking upgrades</div>
        </Card>
      </div>

      {/* Daily Work Reports */}
      <Card>
        <CardHeader
          title="Daily Work Reports"
          description="What SocialScout accomplished in each workday, including targets achieved or missed and recommended next steps."
          actions={
            emptyRunsCount > 0 ? (
              <Button variant="ghost" size="sm" onClick={() => setShowEmptyRuns((v) => !v)}>
                {showEmptyRuns ? 'Hide empty runs' : `Show ${emptyRunsCount} empty run${emptyRunsCount === 1 ? '' : 's'}`}
              </Button>
            ) : undefined
          }
        />
        <div className="p-5">
          {reports.length === 0 ? (
            <EmptyState
              icon={FileText}
              title="No daily reports yet"
              description="Press Start Day on the Home page. When today’s workflow finishes (or when you press End Day), your plain-English report will appear here."
              action={
                <Button variant="default" size="md" onClick={() => setRoute('overview')}>
                  Go to Home
                </Button>
              }
            />
          ) : (
            <div className="space-y-4">
              {reports.map((r) => {
                const ig = r.instagramMetrics;
                const tt = r.tiktokMetrics;
                const igTarget = ig?.dailyTarget ?? 30;
                const ttTarget = tt?.dailyTarget ?? 30;
                const igQual = ig?.businessesQualified ?? 0;
                const ttQual = tt?.businessesQualified ?? 0;
                const targetsHit = igQual >= igTarget && ttQual >= ttTarget;

                return (
                  <div
                    key={r.id}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                        <span className="text-[15px] font-semibold text-[var(--text-primary)]">
                          Workday Report · {r.dateKey}
                        </span>
                        <Badge tone={targetsHit ? 'success' : 'info'}>
                          {targetsHit ? 'Daily targets achieved' : 'Partial progress saved'}
                        </Badge>
                      </div>
                      <span className="text-[12px] text-[var(--text-muted)]">
                        {new Date(r.generatedAt).toLocaleString()}
                      </span>
                    </div>

                    {r.summaryText && (
                      <p className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                        {humanizeMessage(r.summaryText)}
                      </p>
                    )}

                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-[12.5px]">
                      <div className="rounded-lg bg-[var(--bg-card)] p-3 border border-[var(--border-subtle)]">
                        <div className="text-[var(--text-muted)]">Instagram</div>
                        <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                          {igQual} / {igTarget} qualified
                        </div>
                        <div className="text-[11.5px] text-[var(--text-muted)]">
                          {ig?.profilesDiscovered ?? 0} discovered · {ig?.profilesVerified ?? 0} verified
                        </div>
                      </div>

                      <div className="rounded-lg bg-[var(--bg-card)] p-3 border border-[var(--border-subtle)]">
                        <div className="text-[var(--text-muted)]">TikTok</div>
                        <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                          {ttQual} / {ttTarget} qualified
                        </div>
                        <div className="text-[11.5px] text-[var(--text-muted)]">
                          {tt?.profilesDiscovered ?? 0} discovered · {tt?.profilesVerified ?? 0} verified
                        </div>
                      </div>

                      <div className="rounded-lg bg-[var(--bg-card)] p-3 border border-[var(--border-subtle)]">
                        <div className="flex items-center gap-1 text-[var(--text-muted)]">
                          <Globe className="h-3.5 w-3.5" /> Websites
                        </div>
                        <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                          {r.websitesAudited} checked
                        </div>
                        <div className="text-[11.5px] text-[var(--text-muted)]">
                          {r.businessesWithoutWebsite} no site · {r.businessesWithOpportunity} upgrade
                        </div>
                      </div>

                      <div className="rounded-lg bg-[var(--bg-card)] p-3 border border-[var(--border-subtle)]">
                        <div className="flex items-center gap-1 text-[var(--text-muted)]">
                          <MessageSquare className="h-3.5 w-3.5" /> Engagement
                        </div>
                        <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                          {r.engagementDraftsPrepared} drafts
                        </div>
                        <div className="text-[11.5px] text-[var(--text-muted)]">
                          {r.confirmedEngagementActions} confirmed actions
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--bg-card)]/70 px-3.5 py-2.5 text-[12.5px] text-[var(--text-secondary)]">
                      <Sparkles className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                      <span>
                        <strong className="text-[var(--text-primary)]">Recommended next step: </strong>
                        {r.qualifiedLeads > 0
                          ? `Open Potential Clients to review ${r.qualifiedLeads} qualified ${r.qualifiedLeads === 1 ? 'opportunity' : 'opportunities'} and send your best website proposals.`
                          : 'Connect Exa Lite & Tavily Basic in Settings or widen your campaign cities/industries for tomorrow’s run.'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Card>

      {/* Market Breakdown */}
      {businesses.length > 0 && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card>
            <CardHeader title="Businesses by Country" />
            <div className="p-5 space-y-3">
              {Array.from(byCountry.entries()).map(([country, count]) => (
                <div key={country} className="space-y-1.5">
                  <div className="flex justify-between text-[13.5px]">
                    <span>{country}</span>
                    <span className="text-[var(--text-secondary)]">{count}</span>
                  </div>
                  <div className="h-2 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                    <div
                      className="h-full bg-[var(--accent)]"
                      style={{ width: `${Math.round((count / businesses.length) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <CardHeader title="Businesses by Industry" />
            <div className="p-5 space-y-3">
              {Array.from(byIndustry.entries())
                .sort((a, b) => b[1] - a[1])
                .slice(0, 8)
                .map(([ind, count]) => (
                  <div key={ind} className="space-y-1.5">
                    <div className="flex justify-between text-[13.5px]">
                      <span>{ind}</span>
                      <span className="text-[var(--text-secondary)]">{count}</span>
                    </div>
                    <div className="h-2 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                      <div
                        className="h-full bg-emerald-500"
                        style={{ width: `${Math.round((count / businesses.length) * 100)}%` }}
                      />
                    </div>
                  </div>
                ))}
            </div>
          </Card>
        </div>
      )}
    </div>
  );

  return embedded ? content : <PageContainer size="wide">{content}</PageContainer>;
}
