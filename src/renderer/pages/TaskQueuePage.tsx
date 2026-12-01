import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListTodo, Plus, RotateCcw, XCircle } from 'lucide-react';
import { AGENT_TYPES, type AgentType } from '@shared/constants/domain';
import { getApi } from '@renderer/lib/api';
import { formatRelativeTime } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import {
  Badge,
  Button,
  GroupedList,
  Input,
  Modal,
  PageHeader,
  Select,
  StatusDot,
  type BadgeTone,
} from '@renderer/components/ui/primitives';

function taskTone(status: string): BadgeTone {
  switch (status) {
    case 'completed':
      return 'success';
    case 'running':
      return 'info';
    case 'pending':
    case 'scheduled':
    case 'paused':
      return 'warning';
    case 'failed':
    case 'dead_letter':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function TaskQueuePage({ embedded = false }: { embedded?: boolean }) {
  const qc = useQueryClient();
  const { pushToast } = useUIStore();
  const [statusFilter, setStatusFilter] = useState('all');
  const [createTaskOpen, setCreateTaskOpen] = useState(false);

  const [newTaskType, setNewTaskType] = useState('system.health_check');
  const [newTaskAgent, setNewTaskAgent] = useState<AgentType>('system_supervisor');
  const [newTaskPriority, setNewTaskPriority] = useState(60);

  const tasksQ = useQuery({
    queryKey: ['tasks', statusFilter],
    queryFn: () => getApi().tasks.list({ status: statusFilter, limit: 100 }),
    refetchInterval: 3500,
  });

  const createTaskMut = useMutation({
    mutationFn: () =>
      getApi().tasks.create({
        taskType: newTaskType,
        assignedAgent: newTaskAgent,
        priority: Number(newTaskPriority),
        payload: {},
        maxRetries: 2,
        timeoutMs: 60000,
      }),
    onSuccess: () => {
      setCreateTaskOpen(false);
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast('success', 'Background job added to queue.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const cancelMut = useMutation({
    mutationFn: (id: string) => getApi().tasks.cancel(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      pushToast('info', 'Job cancelled.');
    },
  });

  const retryMut = useMutation({
    mutationFn: (id: string) => getApi().tasks.retry(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      pushToast('success', 'Job requeued.');
    },
  });

  const tasks = tasksQ.data ?? [];

  return (
    <div className={embedded ? 'space-y-5' : 'mx-auto w-full max-w-[1380px] space-y-7 animate-page'}>
      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[22px] font-semibold">Task Queue</h2>
            <p className="mt-1 text-[13.5px] text-[var(--text-secondary)]">
              PostgreSQL-backed job queue with retries, session isolation, and crash recovery
            </p>
          </div>
          <Button variant="default" size="sm" onClick={() => setCreateTaskOpen(true)}>
            <Plus className="h-4 w-4" />
            Enqueue job
          </Button>
        </div>
      ) : (
        <PageHeader
          title="Task Queue"
          subtitle="Operational and background jobs persisted in PostgreSQL (SocialScout)."
          actions={
            <Button variant="default" size="md" onClick={() => setCreateTaskOpen(true)}>
              <Plus className="h-4 w-4" />
              Enqueue job
            </Button>
          }
        />
      )}

      <div className="flex items-center justify-between gap-3">
        <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All statuses</option>
          <option value="pending">Pending</option>
          <option value="scheduled">Scheduled</option>
          <option value="running">Running</option>
          <option value="completed">Completed</option>
          <option value="failed">Failed</option>
          <option value="dead_letter">Dead-letter</option>
          <option value="cancelled">Cancelled</option>
        </Select>
        <span className="text-[13px] text-[var(--text-muted)]">{tasks.length} job(s)</span>
      </div>

      <GroupedList>
        {tasks.length === 0 ? (
          <div className="px-6 py-12 text-center text-[13.5px] text-[var(--text-muted)]">
            <ListTodo className="mx-auto mb-2.5 h-6 w-6 opacity-60" />
            No background tasks matching this filter.
          </div>
        ) : (
          tasks.map((t) => (
            <div key={t.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="font-mono-code text-[13.5px] font-medium text-[var(--text-primary)]">
                    {t.taskType}
                  </span>
                  <Badge tone={taskTone(t.status)}>
                    <StatusDot tone={taskTone(t.status)} />
                    {t.status}
                  </Badge>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-4 text-[12.5px] text-[var(--text-muted)]">
                  {t.assignedAgent && <span>Agent: {t.assignedAgent}</span>}
                  {t.sessionId && (
                    <span className="font-mono-code">Session {t.sessionId.slice(0, 8)}</span>
                  )}
                  <span>Priority {t.priority}</span>
                  <span>
                    Processed {t.recordsProcessed ?? 0} / Produced {t.resultsProduced ?? 0}
                  </span>
                  <span>
                    Retries {t.retryCount}/{t.maxRetries}
                  </span>
                  <span>Created {formatRelativeTime(t.createdAt)}</span>
                  {t.completedAt && <span>Finished {formatRelativeTime(t.completedAt)}</span>}
                </div>
                {t.zeroRecordsReason && (
                  <div className="mt-1 text-[12.5px] text-amber-400">{t.zeroRecordsReason}</div>
                )}
                {t.errorMessage && (
                  <div className="mt-1 text-[12.5px] text-red-400">{t.errorMessage}</div>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {(t.status === 'pending' ||
                  t.status === 'scheduled' ||
                  t.status === 'running') && (
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => cancelMut.mutate(t.id)}
                    title="Cancel"
                  >
                    <XCircle className="h-4 w-4 text-amber-400" />
                  </Button>
                )}
                {(t.status === 'failed' ||
                  t.status === 'dead_letter' ||
                  t.status === 'cancelled') && (
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => retryMut.mutate(t.id)}
                    title="Retry"
                  >
                    <RotateCcw className="h-4 w-4 text-emerald-400" />
                  </Button>
                )}
              </div>
            </div>
          ))
        )}
      </GroupedList>

      <Modal open={createTaskOpen} onOpenChange={setCreateTaskOpen} title="Enqueue background job">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            createTaskMut.mutate();
          }}
        >
          <div>
            <label className="mb-1.5 block text-[13.5px] font-medium">Job type</label>
            <Select
              className="w-full"
              value={newTaskType}
              onChange={(e) => setNewTaskType(e.target.value)}
            >
              <option value="system.health_check">system.health_check</option>
              <option value="leads.recalculate_all">leads.recalculate_all</option>
              <option value="audit.batch_pending">audit.batch_pending</option>
              <option value="analytics.daily_summary">analytics.daily_summary</option>
              <option value="system.db_backup">system.db_backup</option>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium">Agent</label>
              <Select
                className="w-full"
                value={newTaskAgent}
                onChange={(e) => setNewTaskAgent(e.target.value as AgentType)}
              >
                {AGENT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium">Priority (1-100)</label>
              <Input
                type="number"
                min={1}
                max={100}
                value={newTaskPriority}
                onChange={(e) => setNewTaskPriority(Number(e.target.value))}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setCreateTaskOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="default" disabled={createTaskMut.isPending}>
              Enqueue
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
