import { useQuery } from '@tanstack/react-query';
import { Bell, RefreshCw } from 'lucide-react';
import { getApi } from '@renderer/lib/api';
import { formatRelativeTime } from '@renderer/lib/utils';
import {
  Button,
  EmptyState,
  GroupedList,
  PageContainer,
  PageHeader,
  StatusDot,
} from '@renderer/components/ui/primitives';

export function ActivityPage() {
  const logsQ = useQuery({
    queryKey: ['activity-feed'],
    queryFn: () => getApi().logs.list({ limit: 80 }),
    refetchInterval: 4500,
  });

  const rows = logsQ.data ?? [];

  return (
    <PageContainer size="wide">
      <PageHeader
        title="Activity"
        subtitle="A live timeline of business discoveries, website checks, lead updates, and background automation."
        actions={
          <Button variant="secondary" size="md" onClick={() => void logsQ.refetch()}>
            <RefreshCw className="h-4 w-4" />
            Refresh
          </Button>
        }
      />

      {rows.length === 0 ? (
        <EmptyState
          icon={Bell}
          title="No activity yet"
          description="Updates will show up here whenever you import businesses, check websites, or run automations."
        />
      ) : (
        <GroupedList>
          {rows.map((ev) => (
            <div key={ev.id} className="flex items-start justify-between gap-4 px-5 py-3.5">
              <div className="flex items-start gap-3 min-w-0">
                <StatusDot
                  className="mt-2"
                  tone={
                    ev.level === 'error'
                      ? 'danger'
                      : ev.level === 'warn'
                        ? 'warning'
                        : 'success'
                  }
                />
                <span className="text-[14px] text-[var(--text-primary)]">{ev.message}</span>
              </div>
              <span className="shrink-0 text-[12.5px] text-[var(--text-muted)]">
                {formatRelativeTime(ev.createdAt)}
              </span>
            </div>
          ))}
        </GroupedList>
      )}
    </PageContainer>
  );
}
