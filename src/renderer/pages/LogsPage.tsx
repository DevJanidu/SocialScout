import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw, ScrollText } from 'lucide-react';
import { getApi } from '@renderer/lib/api';
import {
  Badge,
  Button,
  GroupedList,
  PageHeader,
  Select,
} from '@renderer/components/ui/primitives';

export function LogsPage({ embedded = false }: { embedded?: boolean }) {
  const [level, setLevel] = useState('all');
  const [category, setCategory] = useState('all');

  const logsQ = useQuery({
    queryKey: ['logs', level, category],
    queryFn: () => getApi().logs.list({ level, category, limit: 200 }),
    refetchInterval: 4500,
  });

  const rows = logsQ.data ?? [];

  return (
    <div className={embedded ? 'space-y-4' : 'mx-auto w-full max-w-[1380px] space-y-7 animate-page'}>
      {embedded ? (
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[22px] font-semibold">System Logs</h2>
            <p className="mt-1 text-[13.5px] text-[var(--text-secondary)]">
              Secret-redacted diagnostic event logs
            </p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void logsQ.refetch()}>
            <RefreshCw className="h-4 w-4" />
            Refresh
          </Button>
        </div>
      ) : (
        <PageHeader
          title="System Logs"
          subtitle="Secret-redacted diagnostic logs for Advanced Mode troubleshooting."
          actions={
            <Button size="md" variant="secondary" onClick={() => void logsQ.refetch()}>
              <RefreshCw className="h-4 w-4" />
              Refresh
            </Button>
          }
        />
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Select value={level} onChange={(e) => setLevel(e.target.value)}>
          <option value="all">All levels</option>
          <option value="info">Info</option>
          <option value="warn">Warnings</option>
          <option value="error">Errors</option>
        </Select>
        <Select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="all">All categories</option>
          <option value="system">system</option>
          <option value="ai">ai</option>
          <option value="ai-router">ai-router</option>
          <option value="orchestrator">orchestrator</option>
          <option value="task-queue">task-queue</option>
          <option value="scheduler">scheduler</option>
          <option value="discovery">discovery</option>
          <option value="website-audit">website-audit</option>
          <option value="lead-scoring">lead-scoring</option>
        </Select>
      </div>

      <GroupedList className="max-h-[58vh] overflow-y-auto font-mono-code text-[12.5px]">
        {rows.length === 0 ? (
          <div className="p-10 text-center text-[var(--text-muted)]">
            <ScrollText className="mx-auto mb-2 h-6 w-6 opacity-60" />
            No log entries matching this filter.
          </div>
        ) : (
          rows.map((log) => (
            <div key={log.id} className="flex items-start gap-3 px-4 py-2.5">
              <span className="shrink-0 text-[var(--text-muted)]">
                {new Date(log.createdAt).toLocaleTimeString()}
              </span>
              <Badge
                tone={
                  log.level === 'error'
                    ? 'danger'
                    : log.level === 'warn'
                      ? 'warning'
                      : 'neutral'
                }
                className="uppercase text-[10.5px]"
              >
                {log.level}
              </Badge>
              <span className="shrink-0 text-[var(--accent)]">[{log.category}]</span>
              <span className="min-w-0 flex-1 break-words text-[var(--text-primary)]">
                {log.message}
              </span>
            </div>
          ))
        )}
      </GroupedList>
    </div>
  );
}
