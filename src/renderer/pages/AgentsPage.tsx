import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, Play, Plus, Trash2 } from 'lucide-react';
import { getApi } from '@renderer/lib/api';
import { formatRelativeTime } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import { ProviderGlyph } from '@renderer/components/ui/brand-icons';
import { ModelSelectorPopover } from '@renderer/components/ui/model-selector';
import {
  Button,
  Collapsible,
  GroupedList,
  Input,
  Modal,
  PageContainer,
  PageHeader,
  SectionTitle,
  Select,
  StatusDot,
  Switch,
  type BadgeTone,
} from '@renderer/components/ui/primitives';

function statusTone(status: string): BadgeTone {
  if (status === 'running') return 'info';
  if (status === 'idle' || status === 'completed') return 'success';
  if (status === 'failed') return 'danger';
  return 'warning';
}

const FRIENDLY_AGENT_COPY: Record<string, { name: string; description: string }> = {
  business_discovery: {
    name: 'Business Discovery',
    description: 'Keeps your imported local businesses clean, organized, and free of duplicates.',
  },
  lead_qualification: {
    name: 'Lead Scoring',
    description: 'Ranks businesses from 0 to 100 based on who most needs a better website or online booking.',
  },
  website_audit: {
    name: 'Website Checker',
    description: 'Checks websites for mobile friendliness, HTTPS security, broken links, and booking tools.',
  },
  engagement_assistant: {
    name: 'Engagement Helper',
    description: 'Prepares genuine comment drafts for your review queue without spam or auto-following.',
  },
  content: {
    name: 'Outreach Writer',
    description: 'Drafts short campaign notes and daily pipeline briefs while keeping AI usage low.',
  },
  analytics: {
    name: 'Daily Progress Summary',
    description: 'Records daily snapshots of businesses found, top leads, and overall progress.',
  },
  system_supervisor: {
    name: 'Workspace Caretaker',
    description: 'Checks connected AI providers, cleans temporary files, and backs up your local data.',
  },
};

function friendlyStatus(status: string): string {
  switch (status) {
    case 'running':
      return 'Working now';
    case 'idle':
    case 'completed':
      return 'Ready';
    case 'paused':
      return 'Paused';
    case 'waiting_for_provider':
      return 'Waiting for AI provider';
    case 'waiting_for_authorization':
      return 'Needs your approval';
    case 'failed':
      return 'Needs attention';
    case 'stopped':
      return 'Stopped';
    default:
      return status;
  }
}

export function AgentsPage() {
  const qc = useQueryClient();
  const { pushToast, advancedMode } = useUIStore();
  const [newScheduleOpen, setNewScheduleOpen] = useState(false);

  const [schedName, setSchedName] = useState('');
  const [schedJobType, setSchedJobType] = useState('leads.recalculate_all');
  const [schedCron, setSchedCron] = useState('0 9 * * *');
  const [schedTz, setSchedTz] = useState('America/New_York');

  const agentsQ = useQuery({
    queryKey: ['agents'],
    queryFn: () => getApi().agents.list(),
    refetchInterval: 4500,
  });

  const schedQ = useQuery({
    queryKey: ['scheduler'],
    queryFn: () => getApi().scheduler.list(),
    refetchInterval: 10000,
  });

  const connsQ = useQuery({
    queryKey: ['ai-connections'],
    queryFn: () => getApi().ai.listConnections(),
  });

  const wfConfigQ = useQuery({
    queryKey: ['workflow-config'],
    queryFn: () => getApi().workSession.getConfig(),
  });

  const updateWfConfigMut = useMutation({
    mutationFn: (patch: {
      instagramDailyTarget?: number;
      tiktokDailyTarget?: number;
      maxBusinessesPerDay?: number;
      maxAuditsPerDay?: number;
      perSliceLimit?: number;
      maxSlices?: number;
      minQualifiedScore?: number;
    }) => getApi().workSession.updateConfig(patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['workflow-config'] });
      void qc.invalidateQueries({ queryKey: ['work-session'] });
      pushToast('success', 'Daily workload configuration saved.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const updateAgentMut = useMutation({
    mutationFn: (input: { id: string; enabled?: boolean; assignedConnectionId?: string | null }) =>
      getApi().agents.update(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['agents'] });
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const updateConnModelMut = useMutation({
    mutationFn: (input: { id: string; defaultModel: string }) =>
      getApi().ai.updateConnection(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['ai-connections'] });
      pushToast('success', 'Agent model updated.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const triggerAgentMut = useMutation({
    mutationFn: (agentId: string) => getApi().agents.trigger(agentId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['agents'] });
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast('success', 'Started automation job.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const toggleSchedMut = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      getApi().scheduler.toggle(id, enabled),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['scheduler'] }),
  });

  const createSchedMut = useMutation({
    mutationFn: () =>
      getApi().scheduler.create({
        name: schedName,
        jobType: schedJobType,
        agentType: 'system_supervisor',
        scheduleType: 'recurring',
        cronExpression: schedCron,
        timezone: schedTz,
        enabled: true,
        payload: {},
      }),
    onSuccess: () => {
      setNewScheduleOpen(false);
      setSchedName('');
      void qc.invalidateQueries({ queryKey: ['scheduler'] });
      pushToast('success', 'New scheduled automation created.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const deleteSchedMut = useMutation({
    mutationFn: (id: string) => getApi().scheduler.delete(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['scheduler'] });
      pushToast('info', 'Scheduled automation removed.');
    },
  });

  const agents = agentsQ.data ?? [];
  const schedules = schedQ.data ?? [];
  const connections = connsQ.data ?? [];

  return (
    <PageContainer size="automations">
      <PageHeader
        title="Automations"
        subtitle="Manage background workflows, schedules, and pacing."
        actions={
          <Button variant="default" size="md" onClick={() => setNewScheduleOpen(true)}>
            <Plus className="h-4 w-4" />
            New
          </Button>
        }
      />

      {/* Inspired directly by MausBot Screenshot 2 (clean stacked cards with blue toggles) */}
      <div>
        <SectionTitle title="Your assistants" />
        <GroupedList>
          {agents.map((agent) => (
            <div key={agent.id} className="px-5 py-4 space-y-2.5">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2.5">
                    <StatusDot tone={agent.enabled ? statusTone(agent.status) : 'neutral'} />
                    <span className="text-[15.5px] font-medium text-[var(--text-primary)]">
                      {advancedMode
                        ? agent.name
                        : FRIENDLY_AGENT_COPY[agent.agentType]?.name ?? agent.name}
                    </span>
                  </div>
                  <p className="mt-1 pl-[18px] text-[13.5px] text-[var(--text-secondary)]">
                    {advancedMode
                      ? agent.description
                      : FRIENDLY_AGENT_COPY[agent.agentType]?.description ?? agent.description}
                  </p>
                  <div className="mt-2 pl-[18px] flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-[var(--text-muted)]">
                    <span>{agent.enabled ? friendlyStatus(agent.status) : 'Off'}</span>
                    <span>Last run: {formatRelativeTime(agent.lastRunAt)}</span>
                    {agent.totalRuns > 0 && <span>{agent.successfulRuns} completed</span>}
                  </div>
                  {agent.lastError && (
                    <div className="mt-2 ml-[18px] text-[12.5px] text-amber-400">
                      Needs attention: {agent.lastError}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-3 shrink-0 pt-0.5">
                  <span className="text-[12.5px] text-[var(--text-secondary)]">
                    {agent.enabled ? 'Enabled' : 'Disabled'}
                  </span>
                  <Switch
                    checked={agent.enabled}
                    onCheckedChange={(enabled) => updateAgentMut.mutate({ id: agent.id, enabled })}
                  />
                </div>
              </div>

              {(advancedMode || connections.length > 0) && (
                <div className="pl-[18px]">
                  <Collapsible label="Options">
                    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 py-3 text-[13px]">
                      <span className="text-[var(--text-secondary)]">Preferred AI provider:</span>
                      <div className="flex items-center gap-2">
                        {agent.assignedConnectionId && (() => {
                          const assigned = connections.find((c) => c.id === agent.assignedConnectionId);
                          return assigned ? (
                            <ProviderGlyph provider={assigned.providerType} className="h-4 w-4 shrink-0" />
                          ) : null;
                        })()}
                        <Select
                          className="h-9 text-[13.5px]"
                          value={agent.assignedConnectionId ?? ''}
                          onChange={(e) =>
                            updateAgentMut.mutate({
                              id: agent.id,
                              assignedConnectionId: e.target.value || null,
                            })
                          }
                        >
                          <option value="">Automatic (Recommended)</option>
                          {connections
                            .filter((c) => c.authState === 'authenticated' || c.authState === 'usage_limit_reached')
                            .map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.accountEmail || c.name}
                              </option>
                            ))}
                        </Select>
                      </div>
                      {(() => {
                        const assigned = connections.find((c) => c.id === agent.assignedConnectionId);
                        if (!assigned || assigned.availableModels.length === 0) return null;
                        return (
                          <div className="flex items-center gap-2">
                            <span className="text-[var(--text-secondary)]">Model:</span>
                            <ModelSelectorPopover
                              className="min-w-[200px]"
                              models={assigned.availableModels}
                              providerType={assigned.providerType}
                              value={assigned.defaultModel ?? assigned.availableModels[0]?.modelId ?? ''}
                              onChange={(modelId) =>
                                updateConnModelMut.mutate({ id: assigned.id, defaultModel: modelId })
                              }
                            />
                          </div>
                        );
                      })()}
                      {advancedMode && (
                        <span className="ml-auto font-mono-code text-[12px] text-[var(--text-muted)]">
                          Daily limit: {agent.executionsToday}/{agent.executionBudgetDaily}
                        </span>
                      )}
                    </div>
                  </Collapsible>
                </div>
              )}
            </div>
          ))}
        </GroupedList>
      </div>

      {/* Scheduled Routines */}
      <div>
        <SectionTitle title="Scheduled routines" />
        <GroupedList>
          {schedules.map((job) => (
            <div key={job.id} className="flex items-center justify-between gap-4 px-5 py-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2.5">
                  <StatusDot tone={job.enabled ? 'success' : 'neutral'} />
                  <span className="text-[15px] font-medium text-[var(--text-primary)] truncate">
                    {job.name}
                  </span>
                </div>
                <div className="mt-1 pl-[18px] flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[var(--text-secondary)]">
                  <span className="flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    Next: {formatRelativeTime(job.nextRunAt)}
                  </span>
                  <span>· {job.timezone}</span>
                  {advancedMode && job.cronExpression && (
                    <span className="font-mono-code text-[12px] text-[var(--text-muted)]">
                      ({job.cronExpression})
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                {!job.id.startsWith('sys_') && (
                  <Button size="xs" variant="ghost" onClick={() => deleteSchedMut.mutate(job.id)}>
                    <Trash2 className="h-4 w-4 text-red-400" />
                  </Button>
                )}
                <Switch
                  checked={job.enabled}
                  onCheckedChange={(enabled) => toggleSchedMut.mutate({ id: job.id, enabled })}
                />
              </div>
            </div>
          ))}
        </GroupedList>
      </div>

      {/* Daily Workload Configuration */}
      {wfConfigQ.data && (
        <div>
          <SectionTitle title="Daily workload configuration" />
          <GroupedList>
            <div className="px-5 py-4 grid grid-cols-1 sm:grid-cols-4 gap-4">
              <div>
                <label className="mb-1 block text-[12.5px] text-[var(--text-secondary)]">
                  Instagram daily target
                </label>
                <Input
                  type="number"
                  min={0}
                  max={200}
                  defaultValue={wfConfigQ.data.instagramDailyTarget}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (v >= 0 && v !== wfConfigQ.data?.instagramDailyTarget) {
                      updateWfConfigMut.mutate({ instagramDailyTarget: v });
                    }
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block text-[12.5px] text-[var(--text-secondary)]">
                  TikTok daily target
                </label>
                <Input
                  type="number"
                  min={0}
                  max={200}
                  defaultValue={wfConfigQ.data.tiktokDailyTarget}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (v >= 0 && v !== wfConfigQ.data?.tiktokDailyTarget) {
                      updateWfConfigMut.mutate({ tiktokDailyTarget: v });
                    }
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block text-[12.5px] text-[var(--text-secondary)]">
                  Max website audits / day
                </label>
                <Input
                  type="number"
                  min={0}
                  max={500}
                  defaultValue={wfConfigQ.data.maxAuditsPerDay}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (v >= 0 && v !== wfConfigQ.data?.maxAuditsPerDay) {
                      updateWfConfigMut.mutate({ maxAuditsPerDay: v });
                    }
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block text-[12.5px] text-[var(--text-secondary)]">
                  Min opportunity score
                </label>
                <Input
                  type="number"
                  min={1}
                  max={100}
                  defaultValue={wfConfigQ.data.minQualifiedScore}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (v >= 1 && v <= 100 && v !== wfConfigQ.data?.minQualifiedScore) {
                      updateWfConfigMut.mutate({ minQualifiedScore: v });
                    }
                  }}
                />
              </div>
            </div>
          </GroupedList>
        </div>
      )}

      {/* Optional Advanced Diagnostics (individual agent triggers for troubleshooting only) */}
      <div>
        <Collapsible label="Advanced Diagnostics (manual single-agent triggers for troubleshooting)">
          <GroupedList>
            <div className="px-5 py-3.5 text-[12.5px] text-[var(--text-secondary)]">
              Normal daily operation is coordinated automatically from the Home dashboard using Start Day. Use these controls only for diagnostics or troubleshooting.
            </div>
            {agents.map((agent) => (
              <div key={`diag-${agent.id}`} className="flex items-center justify-between gap-4 px-5 py-3">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)]">{agent.name}</div>
                  <div className="text-[12px] text-[var(--text-muted)]">
                    Type: {agent.agentType} · Status: {agent.status} · Budget: {agent.executionsToday}/{agent.executionBudgetDaily}
                  </div>
                </div>
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={!agent.enabled || triggerAgentMut.isPending}
                  onClick={() => triggerAgentMut.mutate(agent.id)}
                >
                  <Play className="h-3 w-3" />
                  Run diagnostic
                </Button>
              </div>
            ))}
          </GroupedList>
        </Collapsible>
      </div>

      {/* New Schedule Modal */}
      <Modal
        open={newScheduleOpen}
        onOpenChange={setNewScheduleOpen}
        title="New scheduled automation"
        description="Run a routine automatically at your chosen time and timezone."
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            createSchedMut.mutate();
          }}
        >
          <div>
            <label className="mb-1.5 block text-[13.5px] font-medium">Name</label>
            <Input
              required
              value={schedName}
              onChange={(e) => setSchedName(e.target.value)}
              placeholder="e.g. Morning UK Website Checks"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[13.5px] font-medium">What should it do?</label>
            <Select
              className="w-full"
              value={schedJobType}
              onChange={(e) => setSchedJobType(e.target.value)}
            >
              <option value="leads.recalculate_all">Refresh all lead scores</option>
              <option value="audit.batch_pending">Check websites for new businesses</option>
              <option value="analytics.daily_summary">Create daily progress summary</option>
              <option value="system.health_check">Verify connected AI providers</option>
              <option value="system.db_backup">Back up workspace data</option>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium">When</label>
              <Select
                className="w-full"
                value={schedCron}
                onChange={(e) => setSchedCron(e.target.value)}
              >
                <option value="0 9 * * *">Every day at 9:00 AM</option>
                <option value="0 18 * * *">Every day at 6:00 PM</option>
                <option value="0 9 * * 1-5">Weekdays at 9:00 AM</option>
                <option value="0 */6 * * *">Every 6 hours</option>
              </Select>
            </div>
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium">Timezone</label>
              <Select
                className="w-full"
                value={schedTz}
                onChange={(e) => setSchedTz(e.target.value)}
              >
                <option value="America/New_York">US Eastern</option>
                <option value="Europe/London">UK (London)</option>
                <option value="Australia/Sydney">Australia (Sydney)</option>
                <option value="UTC">UTC</option>
              </Select>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setNewScheduleOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="default" disabled={createSchedMut.isPending}>
              Create schedule
            </Button>
          </div>
        </form>
      </Modal>
    </PageContainer>
  );
}
