import { useQuery } from '@tanstack/react-query';
import { Gauge, RefreshCw } from 'lucide-react';
import { getApi } from '@renderer/lib/api';
import { formatNumber } from '@renderer/lib/utils';
import {
  Button,
  Card,
  GroupedList,
  PageHeader,
} from '@renderer/components/ui/primitives';

export function UsageLimitsPage({ embedded = false }: { embedded?: boolean }) {
  const usageQ = useQuery({
    queryKey: ['usage'],
    queryFn: () => getApi().ai.getUsageSummary(),
    refetchInterval: 5000,
  });

  const data = usageQ.data;

  return (
    <div className={embedded ? 'space-y-5' : 'mx-auto w-full max-w-[1380px] space-y-7 animate-page'}>
      {embedded ? (
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[22px] font-semibold">Usage & Limits</h2>
            <p className="mt-1 text-[13.5px] text-[var(--text-secondary)]">
              Track daily requests, monthly tokens, and cache savings
            </p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void usageQ.refetch()}>
            <RefreshCw className="h-4 w-4" />
            Refresh
          </Button>
        </div>
      ) : (
        <PageHeader
          title="Usage & Limits"
          subtitle="Track AI requests, token consumption, and cache savings across providers."
          actions={
            <Button size="md" variant="secondary" onClick={() => void usageQ.refetch()}>
              <RefreshCw className="h-4 w-4" />
              Refresh
            </Button>
          }
        />
      )}

      <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-4">
        <Card className="p-4">
          <div className="text-[12.5px] text-[var(--text-secondary)]">Requests today</div>
          <div className="mt-1.5 text-[22px] font-semibold">
            {formatNumber(data?.todayRequests ?? 0)}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-[12.5px] text-[var(--text-secondary)]">Tokens today</div>
          <div className="mt-1.5 text-[22px] font-semibold">
            {formatNumber(data?.todayTokens ?? 0)}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-[12.5px] text-[var(--text-secondary)]">Tokens this month</div>
          <div className="mt-1.5 text-[22px] font-semibold">
            {formatNumber(data?.monthTokens ?? 0)}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-[12.5px] text-[var(--text-secondary)]">Cache hits saved</div>
          <div className="mt-1.5 text-[22px] font-semibold text-emerald-400">
            {formatNumber(data?.cacheHits ?? 0)}
          </div>
        </Card>
      </div>

      <GroupedList>
        {(data?.byConnection ?? []).length === 0 ? (
          <div className="px-6 py-10 text-center text-[13.5px] text-[var(--text-muted)]">
            <Gauge className="mx-auto mb-2.5 h-6 w-6 opacity-60" />
            No AI connections configured yet.
          </div>
        ) : (
          data!.byConnection.map((c) => {
            const dayPct = Math.min(
              100,
              Math.round((c.todayRequests / Math.max(1, c.dailyRequestBudget)) * 100)
            );
            const monthPct = Math.min(
              100,
              Math.round((c.monthTokens / Math.max(1, c.monthlyTokenBudget)) * 100)
            );
            return (
              <div key={c.connectionId} className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[15px] font-medium">{c.connectionName}</span>
                  <span className="font-mono-code text-[12.5px] text-[var(--text-muted)]">
                    {formatNumber(c.todayRequests)}/{formatNumber(c.dailyRequestBudget)} req today ·{' '}
                    {formatNumber(c.monthTokens)}/{formatNumber(c.monthlyTokenBudget)} tokens/mo
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="h-2 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                    <div className="h-full bg-emerald-500" style={{ width: `${dayPct}%` }} />
                  </div>
                  <div className="h-2 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                    <div className="h-full bg-[var(--accent)]" style={{ width: `${monthPct}%` }} />
                  </div>
                </div>
              </div>
            );
          })
        )}
      </GroupedList>
    </div>
  );
}
