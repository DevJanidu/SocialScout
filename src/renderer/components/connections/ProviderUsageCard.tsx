import { useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import type { AIConnectionDTO, ProviderUsageSnapshotDTO } from '@shared/types';
import { getApi } from '@renderer/lib/api';
import { cn, formatNumber, formatRelativeTime } from '@renderer/lib/utils';
import { ProviderGlyph } from '@renderer/components/ui/brand-icons';
import { Badge, Button, StatusDot } from '@renderer/components/ui/primitives';

interface ProviderUsageCardProps {
  connection: AIConnectionDTO;
  snapshot: ProviderUsageSnapshotDTO | null;
  onRefreshed: (next: ProviderUsageSnapshotDTO | null) => void;
}

function getUsageTone(status: ProviderUsageSnapshotDTO['usageStatus'] | undefined): 'success' | 'warning' | 'neutral' {
  if (status === 'available') return 'success';
  if (status === 'low' || status === 'exhausted') return 'warning';
  return 'neutral';
}

function getProgressBarColor(usedPercent: number): string {
  if (usedPercent >= 80) return 'bg-amber-400';
  return 'bg-emerald-400';
}

export function ProviderUsageCard({
  connection,
  snapshot,
  onRefreshed,
}: ProviderUsageCardProps) {
  const [refreshing, setRefreshing] = useState(false);

  const usageStatus = snapshot?.usageStatus ?? connection.usageState ?? 'unknown';
  const tone = getUsageTone(usageStatus);
  const windows = snapshot?.windows ?? [];
  const dashboardUrl = snapshot?.dashboardUrl ?? null;
  const local = snapshot?.localUsage;

  const statusHeadline =
    usageStatus === 'exhausted'
      ? 'Connected (Usage limit reached)'
      : usageStatus === 'low'
        ? 'Connected (Usage running low)'
        : usageStatus === 'available'
          ? 'Usage healthy'
          : 'Usage information unavailable';

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const next = await getApi().ai.refreshProviderUsage(connection.id);
      onRefreshed(next);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]/75 p-3.5 space-y-3">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <ProviderGlyph provider={connection.providerType} className="h-4 w-4 shrink-0" />
          <StatusDot tone={tone} />
          <span
            className={cn(
              'text-[13px] font-medium truncate',
              usageStatus === 'exhausted' || usageStatus === 'low'
                ? 'text-amber-600 dark:text-amber-300'
                : usageStatus === 'available'
                  ? 'text-emerald-600 dark:text-emerald-300'
                  : 'text-[var(--text-secondary)]'
            )}
          >
            {statusHeadline}
          </span>
          {snapshot?.planType && (
            <Badge tone="neutral">{snapshot.planType}</Badge>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {snapshot?.lastRefreshedAt && (
            <span className="text-[11.5px] text-[var(--text-muted)]">
              Updated {formatRelativeTime(snapshot.lastRefreshedAt)}
            </span>
          )}
          <Button
            size="xs"
            variant="ghost"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            title="Refresh live usage without sending inference requests"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            Refresh
          </Button>
          {dashboardUrl && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void getApi().window.openExternal(dashboardUrl)}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Usage dashboard
            </Button>
          )}
        </div>
      </div>

      {/* Dynamic Provider-Reported Quota Windows */}
      {windows.length > 0 ? (
        <div className="space-y-2.5">
          {windows.map((win) => (
            <div key={win.id} className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                <span className="font-medium text-[var(--text-primary)]">{win.label}</span>
                <span className="text-[var(--text-secondary)] tabular-nums">
                  {win.usedPercent}% used · {win.remainingPercent}% remaining
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-surface-2)]">
                <div
                  className={cn(
                    'h-full rounded-full transition-all duration-300',
                    getProgressBarColor(win.usedPercent)
                  )}
                  style={{ width: `${Math.min(100, Math.max(2, win.usedPercent))}%` }}
                />
              </div>
              {win.resetsAt && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--text-muted)]">
                  <span>
                    {win.resetsInText ? `Resets in ${win.resetsInText}` : 'Reset scheduled'}
                  </span>
                  <span>{new Date(win.resetsAt).toLocaleString()}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="text-[12.5px] text-[var(--text-muted)]">
          {snapshot?.message || 'Usage information unavailable.'}
        </div>
      )}

      {/* Provider Credits & Lifetime Metrics (when reported) */}
      {(snapshot?.credits?.hasCredits ||
        snapshot?.credits?.unlimited ||
        (snapshot?.credits?.availableResetCredits ?? 0) > 0 ||
        typeof snapshot?.lifetimeTokens === 'number') && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--text-secondary)] pt-1 border-t border-[var(--border-subtle)]">
          {snapshot?.credits && (
            <span>
              Credits:{' '}
              {snapshot.credits.unlimited
                ? 'Unlimited'
                : snapshot.credits.balance !== null
                  ? String(snapshot.credits.balance)
                  : snapshot.credits.availableResetCredits
                    ? `${snapshot.credits.availableResetCredits} reset credit(s)`
                    : 'None'}
            </span>
          )}
          {typeof snapshot?.lifetimeTokens === 'number' && snapshot.lifetimeTokens > 0 && (
            <span>Provider lifetime: {formatNumber(snapshot.lifetimeTokens)} tokens</span>
          )}
        </div>
      )}

      {/* Clearly Separated SocialScout Local Usage */}
      {local && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11.5px] text-[var(--text-muted)] pt-1.5 border-t border-[var(--border-subtle)]">
          <span className="font-medium text-[var(--text-secondary)]">SocialScout local usage</span>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
            <span>
              Today: {formatNumber(local.todayRequests)} / {formatNumber(local.dailyRequestBudget)} req
            </span>
            <span>
              Month: {formatNumber(local.monthTokens)} / {formatNumber(local.monthlyTokenBudget)} tok
            </span>
            <span>{local.rateLimitRpm} req/min</span>
          </div>
        </div>
      )}
    </div>
  );
}
