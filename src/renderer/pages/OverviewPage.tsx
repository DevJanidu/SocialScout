import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Coffee,
  FileText,
  OctagonAlert,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Wand2,
} from 'lucide-react';
import { getApi } from '@renderer/lib/api';
import { formatRelativeTime } from '@renderer/lib/utils';
import {
  buildAttentionItems,
  describeCurrentActivity,
  humanizeMessage,
} from '@renderer/lib/human-language';
import { useUIStore } from '@renderer/stores/ui-store';
import { ProviderGlyph } from '@renderer/components/ui/brand-icons';
import { SetupWizardModal } from '@renderer/components/onboarding/SetupWizardModal';
import {
  Badge,
  Button,
  Card,
  Modal,
  PageContainer,
  StatusDot,
  type BadgeTone,
} from '@renderer/components/ui/primitives';

function formatSeconds(totalSec: number): string {
  if (totalSec <= 0) return '0s';
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

const INTERNAL_NOISE_REGEX =
  /\b(pid|sqlite|wal|migration|heartbeat|watchdog|lease|prune|vacuum|checkpoint|backup|fastify|eaddrinuse|persistent scheduler|agent orchestrator started|workspace ready|page\.goto|call log|playwright fallback)\b/i;

function statusBadge(status: string): { label: string; tone: BadgeTone } {
  switch (status) {
    case 'running':
      return { label: 'Working', tone: 'success' };
    case 'starting':
      return { label: 'Preparing', tone: 'info' };
    case 'resuming':
      return { label: 'Resuming', tone: 'info' };
    case 'ending':
      return { label: 'Wrapping up', tone: 'info' };
    case 'paused':
      return { label: 'Paused', tone: 'warning' };
    case 'on_break':
      return { label: 'On a break', tone: 'warning' };
    case 'interrupted':
      return { label: 'Paused unexpectedly', tone: 'warning' };
    case 'completed':
      return { label: 'Day completed', tone: 'success' };
    case 'blocked':
      return { label: 'Needs attention', tone: 'warning' };
    case 'error':
      return { label: 'Needs attention', tone: 'danger' };
    case 'emergency_stopped':
      return { label: 'Stopped', tone: 'danger' };
    default:
      return { label: 'Ready to start', tone: 'neutral' };
  }
}

function humanStageStatus(
  rawStatus: string,
  sessionStatus: string
): { label: string; tone: BadgeTone } {
  if (rawStatus === 'done') return { label: 'Completed', tone: 'success' };
  if (rawStatus === 'running') {
    if (sessionStatus === 'paused' || sessionStatus === 'on_break') {
      return { label: 'Paused', tone: 'warning' };
    }
    return { label: 'Working', tone: 'info' };
  }
  if (rawStatus === 'blocked') return { label: 'Blocked', tone: 'warning' };
  if (rawStatus === 'failed') return { label: 'Failed', tone: 'danger' };
  if (rawStatus === 'skipped') return { label: 'Skipped', tone: 'neutral' };
  return { label: 'Waiting', tone: 'neutral' };
}

const TIMELINE_LABELS: Record<string, string> = {
  preflight: '1. Preparing for work',
  discovery: '2. Finding Instagram and TikTok businesses',
  verification: '3. Verifying business profiles',
  audit: '4. Investigating websites',
  qualification: '5. Identifying qualified clients',
  engagement: '6. Preparing engagement opportunities',
  report: '7. Preparing the daily report',
};

export function OverviewPage() {
  const qc = useQueryClient();
  const setRoute = useUIStore((s) => s.setRoute);
  const openSettings = useUIStore((s) => s.openSettings);
  const pushToast = useUIStore((s) => s.pushToast);

  const [now, setNow] = useState(() => Date.now());
  const [breakPickerOpen, setBreakPickerOpen] = useState(false);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [expandedStage, setExpandedStage] = useState<string | null>(null);

  const sessionQ = useQuery({
    queryKey: ['work-session'],
    queryFn: () => getApi().workSession.get(),
    refetchInterval: (query) => {
      const st = query.state.data?.status;
      return st && ['starting', 'running', 'resuming', 'ending'].includes(st) ? 1500 : 4000;
    },
  });

  const dashboardQ = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => getApi().dashboard.get(),
    refetchInterval: 4500,
  });

  const dbHealthQ = useQuery({
    queryKey: ['db-health'],
    queryFn: () => getApi().dashboard.dbHealth(),
    refetchInterval: 10000,
  });

  const campaignsQ = useQuery({
    queryKey: ['campaigns'],
    queryFn: () => getApi().campaigns.list(),
    refetchInterval: 10000,
  });

  const searchProvidersQ = useQuery({
    queryKey: ['search-providers'],
    queryFn: () => getApi().searchProviders.list(),
    refetchInterval: 10000,
  });

  const socialQ = useQuery({
    queryKey: ['social-accounts'],
    queryFn: () => getApi().social.list(),
    refetchInterval: 10000,
  });

  const draftsQ = useQuery({
    queryKey: ['engagement-drafts'],
    queryFn: () => getApi().engagement.listDrafts(),
    refetchInterval: 8000,
  });

  const inboxOverviewQ = useQuery({
    queryKey: ['inbox-overview'],
    queryFn: () => getApi().inbox.getOverview(),
    refetchInterval: 8000,
  });

  const reportsQ = useQuery({
    queryKey: ['daily-reports'],
    queryFn: () => getApi().workSession.listReports(10),
    enabled: reportModalOpen || sessionQ.data?.status === 'completed',
  });

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ['work-session'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
    void qc.invalidateQueries({ queryKey: ['agents'] });
    void qc.invalidateQueries({ queryKey: ['tasks'] });
    void qc.invalidateQueries({ queryKey: ['businesses'] });
    void qc.invalidateQueries({ queryKey: ['social-leads'] });
    void qc.invalidateQueries({ queryKey: ['audits'] });
    void qc.invalidateQueries({ queryKey: ['daily-reports'] });
  };

  const sessionAction = useMutation({
    mutationFn: async (
      action:
        | { type: 'start' }
        | { type: 'pause' }
        | { type: 'resume' }
        | { type: 'takeBreak'; minutes: number }
        | { type: 'endDay' }
        | { type: 'emergencyStop' }
        | { type: 'acknowledgeEmergency' }
        | { type: 'startNew' }
    ) => {
      if (action.type === 'takeBreak') return getApi().workSession.takeBreak(action.minutes);
      return getApi().workSession[action.type]();
    },
    onSuccess: (_snap, action) => {
      invalidateAll();
      if (action.type === 'start') pushToast('success', 'Day started! SocialScout is now working.');
      else if (action.type === 'pause') pushToast('info', 'Work paused safely.');
      else if (action.type === 'resume') pushToast('success', 'Work resumed.');
      else if (action.type === 'takeBreak') pushToast('info', `On a ${action.minutes}-minute break.`);
      else if (action.type === 'endDay') pushToast('info', 'Wrapping up and saving your daily report.');
      else if (action.type === 'emergencyStop') pushToast('error', 'All work stopped immediately.');
      else if (action.type === 'acknowledgeEmergency') pushToast('info', 'Ready to start again.');
      else if (action.type === 'startNew') pushToast('info', 'Ready for a new workday.');
    },
    onError: (err: Error) => pushToast('error', humanizeMessage(err.message)),
  });

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const s = sessionQ.data;
  const d = dashboardQ.data;
  const db = dbHealthQ.data;
  const status = s?.status ?? 'idle';
  const badge = statusBadge(status);

  const isActive = ['starting', 'running', 'resuming', 'ending'].includes(status);
  const isPaused = status === 'paused';
  const isOnBreak = status === 'on_break';
  const isInterrupted = status === 'interrupted';
  const isCompleted = status === 'completed';
  const isEmergency = status === 'emergency_stopped';
  const isIdle = status === 'idle' || status === 'blocked' || status === 'error';

  const activeCampaign =
    (campaignsQ.data ?? []).find((c) => c.status === 'active') ?? (campaignsQ.data ?? [])[0] ?? null;

  const breakRemainingSec =
    isOnBreak && s?.breakEndsAt
      ? Math.max(0, Math.floor((Date.parse(s.breakEndsAt) - now) / 1000))
      : null;

  const pendingDraftsCount = (draftsQ.data ?? []).filter((draft) => draft.status === 'draft').length;
  const connectedSocialCount = (socialQ.data ?? []).filter((acc) => acc.status === 'verified').length;

  const narration = useMemo(() => describeCurrentActivity(s), [s]);

  const attentionItems = useMemo(
    () =>
      buildAttentionItems({
        dbHealthy: db ? db.ok : true,
        hasActiveCampaign: Boolean(activeCampaign && activeCampaign.status === 'active'),
        searchProviders: searchProvidersQ.data ?? [],
        connectedSocialCount,
        pendingDraftsCount,
        sessionStatus: status,
        sessionError: s?.errorMessage ?? null,
      }),
    [db, activeCampaign, searchProvidersQ.data, connectedSocialCount, pendingDraftsCount, status, s?.errorMessage]
  );

  const recentUpdates = useMemo(() => {
    const raw = d?.recentActivity ?? [];
    return raw
      .filter((item) => !INTERNAL_NOISE_REGEX.test(item.message))
      .slice(0, 6)
      .map((item) => ({ ...item, friendly: humanizeMessage(item.message) }));
  }, [d?.recentActivity]);

  const latestReport = (reportsQ.data ?? [])[0] ?? null;

  const ig = s?.instagram;
  const tt = s?.tiktok;
  const totalQualifiedToday = (ig?.businessesQualified ?? 0) + (tt?.businessesQualified ?? 0);

  return (
    <PageContainer size="wide">
      {/* 1. Prominent Daily Control Header */}
      <Card className="p-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <Badge tone={badge.tone}>
                <StatusDot tone={badge.tone} />
                <span className="ml-1.5">{badge.label}</span>
              </Badge>
              {activeCampaign && (
                <span className="text-[13px] text-[var(--text-secondary)]">
                  Campaign: <strong className="text-[var(--text-primary)]">{activeCampaign.name}</strong>
                </span>
              )}
              {(isActive || isPaused || isOnBreak || isCompleted) && s && (
                <span className="inline-flex items-center gap-1 text-[12.5px] text-[var(--text-muted)]">
                  <Clock className="h-3.5 w-3.5" />
                  {formatSeconds(s.elapsedSeconds)}
                </span>
              )}
            </div>

            <h1 className="text-[24px] font-semibold tracking-tight text-[var(--text-primary)]">
              {narration.headline}
            </h1>
            <p className="max-w-2xl text-[14px] leading-relaxed text-[var(--text-secondary)]">
              {narration.now}
            </p>
          </div>

          {/* State-aware One-Click Controls */}
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {isIdle && (
              <>
                <Button
                  variant="default"
                  size="lg"
                  disabled={sessionAction.isPending}
                  onClick={() => sessionAction.mutate({ type: 'start' })}
                >
                  <Play className="h-4 w-4" />
                  Start Day
                </Button>
                <Button variant="secondary" size="md" onClick={() => setWizardOpen(true)}>
                  <Wand2 className="h-4 w-4" />
                  Setup Guide
                </Button>
              </>
            )}

            {isActive && (
              <>
                <Button
                  variant="secondary"
                  size="md"
                  disabled={sessionAction.isPending}
                  onClick={() => sessionAction.mutate({ type: 'pause' })}
                >
                  <Pause className="h-4 w-4" />
                  Pause Work
                </Button>
                <Button
                  variant="ghost"
                  size="md"
                  disabled={sessionAction.isPending}
                  onClick={() => setBreakPickerOpen(true)}
                >
                  <Coffee className="h-4 w-4" />
                  Break
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  disabled={sessionAction.isPending}
                  onClick={() => sessionAction.mutate({ type: 'endDay' })}
                >
                  <Square className="h-4 w-4" />
                  End Day
                </Button>
              </>
            )}

            {(isPaused || isOnBreak || isInterrupted) && (
              <>
                <Button
                  variant="default"
                  size="lg"
                  disabled={sessionAction.isPending}
                  onClick={() => sessionAction.mutate({ type: 'resume' })}
                >
                  <Play className="h-4 w-4" />
                  Resume Work
                  {breakRemainingSec !== null && ` (${formatSeconds(breakRemainingSec)})`}
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  disabled={sessionAction.isPending}
                  onClick={() => sessionAction.mutate({ type: 'endDay' })}
                >
                  <Square className="h-4 w-4" />
                  End Day
                </Button>
              </>
            )}

            {isCompleted && (
              <>
                <Button variant="default" size="md" onClick={() => setRoute('work-history')}>
                  <FileText className="h-4 w-4" />
                  Open Completed Session
                </Button>
                <Button variant="secondary" size="md" onClick={() => setReportModalOpen(true)}>
                  View Daily Report
                </Button>
                <Button
                  variant="ghost"
                  size="md"
                  disabled={sessionAction.isPending}
                  onClick={() => sessionAction.mutate({ type: 'startNew' })}
                >
                  <RotateCcw className="h-4 w-4" />
                  Start New Day
                </Button>
              </>
            )}

            {isEmergency && (
              <Button
                variant="default"
                size="md"
                disabled={sessionAction.isPending}
                onClick={() => sessionAction.mutate({ type: 'acknowledgeEmergency' })}
              >
                <OctagonAlert className="h-4 w-4" />
                Clear Emergency Stop
              </Button>
            )}
          </div>
        </div>

        {/* Just Finished / Up Next Strip */}
        {(narration.justCompleted || narration.upNext) && (
          <div className="mt-5 grid grid-cols-1 gap-3 border-t border-[var(--border-subtle)] pt-4 md:grid-cols-2">
            <div className="rounded-lg bg-[var(--bg-elevated)]/45 px-3.5 py-2.5 text-[13px]">
              <span className="font-medium text-[var(--text-primary)]">Just finished: </span>
              <span className="text-[var(--text-secondary)]">
                {narration.justCompleted ?? 'Waiting to start today’s session.'}
              </span>
            </div>
            <div className="rounded-lg bg-[var(--bg-elevated)]/45 px-3.5 py-2.5 text-[13px]">
              <span className="font-medium text-[var(--text-primary)]">Up next: </span>
              <span className="text-[var(--text-secondary)]">
                {narration.upNext ?? 'Daily report will be saved when work completes.'}
              </span>
            </div>
          </div>
        )}
      </Card>

      {/* 2. Needs Your Attention Section */}
      {attentionItems.length > 0 && (
        <Card className="p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-400" />
              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                Needs Your Attention ({attentionItems.length})
              </h2>
            </div>
            <span className="text-[12.5px] text-[var(--text-muted)]">
              Independent tasks continue running wherever possible.
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {attentionItems.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-4 py-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <StatusDot tone={item.severity} />
                    <span className="text-[13.5px] font-medium text-[var(--text-primary)]">
                      {item.title}
                    </span>
                  </div>
                  <p className="pl-4 text-[12.5px] text-[var(--text-secondary)]">
                    {item.description}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  className="shrink-0"
                  onClick={() => {
                    if (item.actionRoute) setRoute(item.actionRoute);
                    else if (item.actionSettingsTab) openSettings(item.actionSettingsTab);
                  }}
                >
                  {item.actionLabel}
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* 3. Independent Parallel Instagram & TikTok Progress Cards (Matching Daily Control Center) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {(
          [
            {
              key: 'instagram' as const,
              title: 'Instagram',
              glyph: 'instagram' as const,
              data: ig,
              fallbackTarget: activeCampaign?.instagramDailyTarget ?? 30,
              accentClass: 'bg-pink-500',
            },
            {
              key: 'tiktok' as const,
              title: 'TikTok',
              glyph: 'tiktok' as const,
              data: tt,
              fallbackTarget: activeCampaign?.tiktokDailyTarget ?? 30,
              accentClass: 'bg-cyan-400',
            },
          ] as const
        ).map((plat) => {
          const target = plat.data?.dailyTarget ?? plat.fallbackTarget;
          const qualified = plat.data?.businessesQualified ?? 0;
          const candidates = plat.data?.candidatesDiscovered ?? plat.data?.profilesDiscovered ?? 0;
          const verified = plat.data?.profilesVerified ?? 0;
          const noWeb = plat.data?.noWebsiteQualified ?? 0;
          const poorWeb = plat.data?.poorWebsiteQualified ?? 0;
          const rejected = plat.data?.businessesRejected ?? 0;
          const inFlightWeb = plat.data?.websitesInProgress ?? 0;
          const pct = target > 0 ? Math.min(100, Math.round((qualified / target) * 100)) : 0;
          const op = plat.data?.currentSearchOperation
            ? humanizeMessage(plat.data.currentSearchOperation)
            : humanizeMessage(plat.data?.currentAgentStatus) || 'Ready to start';

          return (
            <Card key={plat.key} className="p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
                    <ProviderGlyph provider={plat.glyph} className="h-5 w-5" />
                  </div>
                  <div className="text-[16px] font-semibold text-[var(--text-primary)]">
                    {plat.title}
                  </div>
                </div>
                {isActive && plat.data?.currentAgentStatus !== 'Completed' && plat.data?.currentAgentStatus !== 'Daily target reached' ? (
                  <Sparkles className="h-4 w-4 text-[var(--accent)] animate-pulse" />
                ) : (
                  <Badge tone={qualified >= target && target > 0 ? 'success' : 'neutral'}>
                    {pct}%
                  </Badge>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex items-baseline gap-2">
                  <span className="text-[28px] font-semibold tabular-nums text-[var(--text-primary)]">
                    {qualified}/{target}
                  </span>
                  <span className="text-[13.5px] text-[var(--text-secondary)]">qualified today</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${plat.accentClass}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>

              <div className="space-y-1.5 border-y border-[var(--border-subtle)] py-3 text-[13px]">
                <div className="flex justify-between">
                  <span className="text-[var(--text-secondary)]">Candidates found</span>
                  <span className="font-semibold tabular-nums text-[var(--text-primary)]">{candidates}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--text-secondary)]">Verified profiles</span>
                  <span className="font-semibold tabular-nums text-[var(--text-primary)]">{verified}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--text-secondary)]">No verified website</span>
                  <span className="font-semibold tabular-nums text-amber-400">{noWeb}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--text-secondary)]">Poor website</span>
                  <span className="font-semibold tabular-nums text-emerald-400">{poorWeb}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--text-secondary)]">Rejected</span>
                  <span className="font-semibold tabular-nums text-[var(--text-muted)]">{rejected}</span>
                </div>
              </div>

              <div className="space-y-0.5 text-[12.5px]">
                <div className="font-medium text-[var(--accent)]">
                  {isActive ? 'Currently working' : 'Status'}
                </div>
                <div className="text-[var(--text-primary)]">{op}</div>
                {inFlightWeb > 0 && (
                  <div className="text-[var(--text-secondary)]">
                    Checking {inFlightWeb} website{inFlightWeb === 1 ? '' : 's'}
                  </div>
                )}
              </div>

              {plat.data?.shortfallReason && (
                <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-300">
                  {humanizeMessage(plat.data.shortfallReason)}
                </div>
              )}
            </Card>
          );
        })}
      </div>

      {/* Active Concurrent Workers Strip */}
      {s?.activeWorkers && s.activeWorkers.length > 0 && (
        <Card className="p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
              Active Workers
            </h2>
            <span className="text-[12.5px] text-[var(--text-muted)]">
              Instagram, TikTok, Website Investigation & Qualification run simultaneously
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-5">
            {s.activeWorkers.map((w) => (
              <div
                key={w.id}
                className="flex flex-col justify-between gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                    {w.label}
                  </span>
                  <Badge
                    tone={
                      w.status === 'active'
                        ? 'success'
                        : w.status === 'completed'
                          ? 'info'
                          : w.status === 'paused'
                            ? 'warning'
                            : 'neutral'
                    }
                  >
                    {w.status === 'active'
                      ? 'Active'
                      : w.status === 'completed'
                        ? 'Done'
                        : w.status === 'paused'
                          ? 'Paused'
                          : 'Idle'}
                  </Badge>
                </div>
                <div className="text-[12px] text-[var(--text-secondary)] line-clamp-2">
                  {humanizeMessage(w.detail)}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Communication Overview (Zernio Unified Inbox) */}
      {inboxOverviewQ.data && (
        <Card className="p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <h2 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
                Communication Overview
              </h2>
              <Badge
                tone={
                  inboxOverviewQ.data.monitoringStatus === 'active'
                    ? 'success'
                    : inboxOverviewQ.data.monitoringStatus === 'paused'
                      ? 'warning'
                      : 'neutral'
                }
              >
                Monitoring: {inboxOverviewQ.data.monitoringStatus}
              </Badge>
            </div>
            <Button size="sm" variant="secondary" onClick={() => setRoute('inbox')}>
              Open Unified Inbox
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 text-[12.5px]">
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3">
              <div className="text-[var(--text-muted)]">Unread IG DMs</div>
              <div className="mt-0.5 text-[18px] font-semibold tabular-nums">{inboxOverviewQ.data.unreadInstagramMessages}</div>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3">
              <div className="text-[var(--text-muted)]">Unread TikTok DMs</div>
              <div className="mt-0.5 text-[18px] font-semibold tabular-nums">{inboxOverviewQ.data.unreadTikTokMessages}</div>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3">
              <div className="text-[var(--text-muted)]">New Comments</div>
              <div className="mt-0.5 text-[18px] font-semibold tabular-nums">{inboxOverviewQ.data.newComments}</div>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3">
              <div className="text-[var(--text-muted)]">Client Enquiries</div>
              <div className="mt-0.5 text-[18px] font-semibold tabular-nums text-emerald-400">
                {inboxOverviewQ.data.potentialClientEnquiries + inboxOverviewQ.data.interestedBusinesses}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3">
              <div className="text-[var(--text-muted)]">Demo Requests</div>
              <div className="mt-0.5 text-[18px] font-semibold tabular-nums text-[var(--accent)]">
                {inboxOverviewQ.data.demoRequests}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3">
              <div className="text-[var(--text-muted)]">Needs Attention</div>
              <div className="mt-0.5 text-[18px] font-semibold tabular-nums text-amber-400">
                {inboxOverviewQ.data.needsAttention}
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* 4. Interactive 8-Stage Live Workflow Timeline + Today's Highlights */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
              Today’s Workflow Timeline
            </h2>
            <span className="text-[12.5px] text-[var(--text-muted)]">
              Click any step to inspect details
            </span>
          </div>

          <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/25">
            {(s?.stages ?? []).map((stage) => {
              const st = humanStageStatus(stage.status, status);
              const isOpen = expandedStage === stage.id;
              return (
                <div key={stage.id}>
                  <button
                    type="button"
                    onClick={() => setExpandedStage(isOpen ? null : stage.id)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-[var(--bg-hover)]/60 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {stage.status === 'done' ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                      ) : stage.status === 'running' ? (
                        <Sparkles className="h-4 w-4 shrink-0 text-[var(--accent)] animate-pulse" />
                      ) : (
                        <StatusDot tone={st.tone} />
                      )}
                      <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                        {TIMELINE_LABELS[stage.id] ?? stage.label}
                      </span>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      {stage.total > 0 && (
                        <span className="text-[12px] tabular-nums text-[var(--text-muted)]">
                          {stage.processed}/{stage.total}
                        </span>
                      )}
                      <Badge tone={st.tone}>{st.label}</Badge>
                      {isOpen ? (
                        <ChevronDown className="h-4 w-4 text-[var(--text-muted)]" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
                      )}
                    </div>
                  </button>
                  {isOpen && (
                    <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3 text-[12.5px] text-[var(--text-secondary)] space-y-1">
                      <div>
                        <strong className="text-[var(--text-primary)]">Status: </strong>
                        {humanizeMessage(stage.detail) || 'Waiting for earlier steps to finish.'}
                      </div>
                      {stage.total > 0 && (
                        <div>
                          <strong className="text-[var(--text-primary)]">Progress: </strong>
                          {stage.processed} of {stage.total} completed
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Step 8: Day Completed */}
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex items-center gap-3">
                {isCompleted ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <StatusDot tone="neutral" />
                )}
                <span className="text-[13.5px] font-medium text-[var(--text-primary)]">
                  8. Day completed
                </span>
              </div>
              <Badge tone={isCompleted ? 'success' : 'neutral'}>
                {isCompleted ? 'Completed' : 'Waiting'}
              </Badge>
            </div>
          </div>
        </Card>

        {/* Right Column: Quick Summary & Recent Plain-English Updates */}
        <div className="space-y-4">
          <Card className="p-5 space-y-3">
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              Quick Actions
            </h2>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setRoute('leads')}
                className="flex w-full items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-3.5 py-2.5 text-left hover:border-[var(--border-strong)] transition-colors cursor-pointer"
              >
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    View Today’s Results
                  </div>
                  <div className="text-[12px] text-[var(--text-muted)]">
                    {totalQualifiedToday} qualified today · {d?.qualifiedLeads ?? 0} historical total
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
              </button>

              <button
                type="button"
                onClick={() => setRoute('work-history')}
                className="flex w-full items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-3.5 py-2.5 text-left hover:border-[var(--border-strong)] transition-colors cursor-pointer"
              >
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    View Work History
                  </div>
                  <div className="text-[12px] text-[var(--text-muted)]">
                    Browse saved daily batches & export reports
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
              </button>

              <button
                type="button"
                onClick={() => setRoute('engagement')}
                className="flex w-full items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-3.5 py-2.5 text-left hover:border-[var(--border-strong)] transition-colors cursor-pointer"
              >
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Engagement Drafts
                  </div>
                  <div className="text-[12px] text-[var(--text-muted)]">
                    {pendingDraftsCount} draft{pendingDraftsCount === 1 ? '' : 's'} ready for review
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
              </button>

              <button
                type="button"
                onClick={() => setRoute('analytics')}
                className="flex w-full items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-3.5 py-2.5 text-left hover:border-[var(--border-strong)] transition-colors cursor-pointer"
              >
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Open Daily Reports
                  </div>
                  <div className="text-[12px] text-[var(--text-muted)]">
                    Plain-English summaries & next steps
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
              </button>
            </div>
          </Card>

          <Card className="p-5 space-y-3">
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              Recent Updates
            </h2>
            {recentUpdates.length === 0 ? (
              <p className="text-[13px] text-[var(--text-muted)]">
                Updates will appear here once you press Start Day.
              </p>
            ) : (
              <div className="space-y-2.5">
                {recentUpdates.map((ev) => (
                  <div key={ev.id} className="text-[12.5px] leading-snug">
                    <div className="text-[var(--text-primary)]">{ev.friendly}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {formatRelativeTime(ev.createdAt)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>

      {/* Break Picker Modal */}
      <Modal
        open={breakPickerOpen}
        onOpenChange={setBreakPickerOpen}
        title="Take a break"
        description="SocialScout will pause safely and resume automatically after your break."
      >
        <div className="grid grid-cols-3 gap-2.5">
          {[15, 30, 60].map((mins) => (
            <Button
              key={mins}
              variant="secondary"
              onClick={() => {
                setBreakPickerOpen(false);
                sessionAction.mutate({ type: 'takeBreak', minutes: mins });
              }}
            >
              {mins} min
            </Button>
          ))}
        </div>
      </Modal>

      {/* Daily Report Modal */}
      <Modal
        open={reportModalOpen}
        onOpenChange={setReportModalOpen}
        title="Today’s Daily Report"
        description="Summary of what SocialScout accomplished today."
      >
        {latestReport ? (
          <div className="space-y-3 text-[13.5px]">
            <p className="text-[var(--text-secondary)]">
              {latestReport.summaryText || 'Daily workflow summary saved to PostgreSQL.'}
            </p>
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-3.5 text-[12.5px]">
              <div>
                <div className="text-[var(--text-muted)]">Instagram qualified</div>
                <div className="text-[16px] font-semibold">
                  {latestReport.instagramMetrics?.businessesQualified ?? 0} /{' '}
                  {latestReport.instagramMetrics?.dailyTarget ?? 30}
                </div>
              </div>
              <div>
                <div className="text-[var(--text-muted)]">TikTok qualified</div>
                <div className="text-[16px] font-semibold">
                  {latestReport.tiktokMetrics?.businessesQualified ?? 0} /{' '}
                  {latestReport.tiktokMetrics?.dailyTarget ?? 30}
                </div>
              </div>
              <div>
                <div className="text-[var(--text-muted)]">Websites checked</div>
                <div className="text-[16px] font-semibold">{latestReport.websitesAudited}</div>
              </div>
              <div>
                <div className="text-[var(--text-muted)]">Engagement drafts</div>
                <div className="text-[16px] font-semibold">{latestReport.engagementDraftsPrepared}</div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setReportModalOpen(false)}>
                Close
              </Button>
              <Button
                variant="default"
                onClick={() => {
                  setReportModalOpen(false);
                  setRoute('analytics');
                }}
              >
                Open Full Reports
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-[13px] text-[var(--text-muted)]">
            No daily report has been generated yet. Complete or end a workday to generate one.
          </p>
        )}
      </Modal>

      {/* First-Time Setup Wizard */}
      <SetupWizardModal
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        onStartDay={() => sessionAction.mutate({ type: 'start' })}
      />
    </PageContainer>
  );
}
