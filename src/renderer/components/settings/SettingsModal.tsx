import React, { useEffect, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronRight,
  Database,
  Gauge,
  HardDriveDownload,
  Laptop,
  LayoutGrid,
  ListTodo,
  Moon,
  Palette,
  Power,
  ScrollText,
  Search,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import type { AppSettingsDTO } from '@shared/types';
import { getApi } from '@renderer/lib/api';
import { cn } from '@renderer/lib/utils';
import { useUIStore, type SettingsTabId } from '@renderer/stores/ui-store';
import { AIProvidersPanel } from '@renderer/components/connections/AIProvidersPanel';
import { SocialAccountsPanel } from '@renderer/components/connections/SocialAccountsPanel';
import { AppsDirectoryPanel } from '@renderer/components/connections/AppsDirectoryPanel';
import {
  Badge,
  Button,
  GroupedList,
  Input,
  Select,
  Switch,
} from '@renderer/components/ui/primitives';
import { TaskQueuePage } from '@renderer/pages/TaskQueuePage';
import { UsageLimitsPage } from '@renderer/pages/UsageLimitsPage';
import { LogsPage } from '@renderer/pages/LogsPage';

interface NavEntry {
  id: SettingsTabId;
  label: string;
  subtitle?: string;
  icon: React.ComponentType<{ className?: string }>;
  group: 'workspace' | 'app' | 'advanced';
  keywords: string;
}

const SETTINGS_NAV: NavEntry[] = [
  {
    id: 'overview',
    label: 'This computer',
    icon: Laptop,
    group: 'workspace',
    keywords: 'overview status summary computer',
  },
  {
    id: 'ai',
    label: 'AI',
    icon: Sparkles,
    group: 'workspace',
    keywords: 'ai providers claude openai codex gemini freellmapi ollama models api key',
  },
  {
    id: 'social',
    label: 'Social Accounts',
    icon: Share2,
    group: 'workspace',
    keywords: 'instagram tiktok facebook linkedin social oauth',
  },
  {
    id: 'database',
    label: 'Database',
    icon: Database,
    group: 'workspace',
    keywords: 'postgresql postgres database socialscout schema migrations tables connection',
  },
  {
    id: 'apps',
    label: 'Apps',
    icon: LayoutGrid,
    group: 'workspace',
    keywords: 'apps integrations tools csv audit',
  },
  {
    id: 'general',
    label: 'General',
    icon: SlidersHorizontal,
    group: 'app',
    keywords: 'general timezone tray startup behavior',
  },
  {
    id: 'appearance',
    label: 'Appearance',
    icon: Palette,
    group: 'app',
    keywords: 'appearance theme dark light mode',
  },
  {
    id: 'queue',
    label: 'Task Queue',
    icon: ListTodo,
    group: 'advanced',
    keywords: 'queue jobs scheduler retries background tasks',
  },
  {
    id: 'usage',
    label: 'Usage & Limits',
    icon: Gauge,
    group: 'advanced',
    keywords: 'tokens usage budget limits cache',
  },
  {
    id: 'logs',
    label: 'System Logs',
    icon: ScrollText,
    group: 'advanced',
    keywords: 'logs errors activity diagnostics debug',
  },
  {
    id: 'diagnostics',
    label: 'Diagnostics & Data',
    icon: Database,
    group: 'advanced',
    keywords: 'database sqlite wal backup concurrency timeout quit',
  },
];

export function SettingsModal() {
  const qc = useQueryClient();
  const {
    settingsOpen,
    closeSettings,
    settingsTab,
    setSettingsTab,
    theme,
    setTheme,
    advancedMode,
    setAdvancedMode,
    pushToast,
  } = useUIStore();

  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<AppSettingsDTO | null>(null);

  const settingsQ = useQuery({
    queryKey: ['settings'],
    queryFn: () => getApi().settings.get(),
    enabled: settingsOpen,
  });

  const dashQ = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => getApi().dashboard.get(),
    enabled: settingsOpen,
  });

  const dbHealthQ = useQuery({
    queryKey: ['db-health'],
    queryFn: () => getApi().dashboard.dbHealth(),
    enabled: settingsOpen && (settingsTab === 'database' || settingsTab === 'diagnostics' || settingsTab === 'overview'),
  });

  const testDbMut = useMutation({
    mutationFn: () => getApi().dashboard.dbTestConnection(),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['db-health'] });
      if (res.ok) {
        pushToast('success', `PostgreSQL connected (${res.latencyMs}ms).`);
      } else {
        pushToast('error', `PostgreSQL connection failed: ${res.error ?? 'Unknown error'}`);
      }
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const diagQ = useQuery({
    queryKey: ['diagnostics'],
    queryFn: () => getApi().dashboard.getDiagnostics(),
    enabled: settingsOpen && advancedMode && settingsTab === 'diagnostics',
    refetchInterval: 5000,
  });

  useEffect(() => {
    if (settingsQ.data) setDraft(settingsQ.data);
  }, [settingsQ.data]);

  const patchSettingsMut = useMutation({
    mutationFn: (patch: Partial<AppSettingsDTO>) => getApi().settings.update(patch),
    onSuccess: (saved) => {
      setDraft(saved);
      setTheme(saved.theme);
      setAdvancedMode(saved.advancedMode);
      void qc.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const backupMut = useMutation({
    mutationFn: () => getApi().dashboard.backupDb(),
    onSuccess: (res) => pushToast('success', `Backup saved to ${res.backupPath}`),
    onError: (err) => pushToast('error', String(err)),
  });

  const visibleNav = SETTINGS_NAV.filter((item) => {
    if (item.group === 'advanced' && !advancedMode) return false;
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return item.label.toLowerCase().includes(q) || item.keywords.includes(q);
  });

  const workspaceItems = visibleNav.filter((i) => i.group === 'workspace');
  const appItems = visibleNav.filter((i) => i.group === 'app');
  const advancedItems = visibleNav.filter((i) => i.group === 'advanced');

  const handleToggleAdvanced = (next: boolean) => {
    setAdvancedMode(next);
    if (!next && ['queue', 'usage', 'logs', 'diagnostics'].includes(settingsTab)) {
      setSettingsTab('overview');
    }
    patchSettingsMut.mutate({ advancedMode: next });
    pushToast(
      'info',
      next ? 'Advanced mode enabled. Technical tools unlocked.' : 'Switched back to simple mode.'
    );
  };

  const renderNavBtn = (item: NavEntry) => {
    const Icon = item.icon;
    const active = settingsTab === item.id;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => setSettingsTab(item.id)}
        className={cn(
          'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13.5px] font-medium transition-colors cursor-pointer',
          active
            ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
        )}
      >
        <Icon
          className={cn(
            'h-4 w-4 shrink-0',
            active ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
          )}
        />
        <span className="truncate">{item.label}</span>
      </button>
    );
  };

  const renderRightContent = () => {
    switch (settingsTab) {
      case 'overview':
        return (
          <div className="space-y-6">
            <div>
              <h2 className="text-[22px] font-semibold text-[var(--text-primary)]">This computer</h2>
              <p className="mt-1 text-[13.5px] text-[var(--text-secondary)]">
                SocialScout · Local-first workspace running privately on your computer
              </p>
            </div>

            <div>
              <div className="mb-2.5 text-[13.5px] font-medium text-[var(--text-secondary)]">
                At a glance
              </div>
              <GroupedList>
                <button
                  type="button"
                  onClick={() => setSettingsTab('ai')}
                  className="flex w-full items-center justify-between px-4.5 py-3.5 text-left hover:bg-[var(--bg-hover)]/60 transition-colors cursor-pointer"
                >
                  <span className="text-[14.5px] font-medium text-[var(--text-primary)]">AI</span>
                  <span className="flex items-center gap-1.5 text-[13.5px] text-[var(--text-secondary)]">
                    <span>
                      {dashQ.data?.connectedAiEngines
                        ? `${dashQ.data.connectedAiEngines} ready`
                        : 'Not set up'}
                    </span>
                    <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsTab('social')}
                  className="flex w-full items-center justify-between px-4.5 py-3.5 text-left hover:bg-[var(--bg-hover)]/60 transition-colors cursor-pointer"
                >
                  <span className="text-[14.5px] font-medium text-[var(--text-primary)]">
                    Social Accounts
                  </span>
                  <span className="flex items-center gap-1.5 text-[13.5px] text-[var(--text-secondary)]">
                    <span>
                      {dashQ.data?.connectedSocialAccounts
                        ? `${dashQ.data.connectedSocialAccounts} connected`
                        : 'Not set up'}
                    </span>
                    <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsTab('apps')}
                  className="flex w-full items-center justify-between px-4.5 py-3.5 text-left hover:bg-[var(--bg-hover)]/60 transition-colors cursor-pointer"
                >
                  <span className="text-[14.5px] font-medium text-[var(--text-primary)]">Apps</span>
                  <span className="flex items-center gap-1.5 text-[13.5px] text-[var(--text-secondary)]">
                    <span>Browse tools</span>
                    <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
                  </span>
                </button>
              </GroupedList>
            </div>

            <div>
              <div className="mb-2.5 text-[13.5px] font-medium text-[var(--text-secondary)]">
                Quick preferences
              </div>
              <GroupedList>
                <div className="flex items-center justify-between gap-4 px-4.5 py-3.5">
                  <div>
                    <div className="text-[14.5px] font-medium text-[var(--text-primary)]">
                      Keep working in background when closed
                    </div>
                    <div className="text-[13px] text-[var(--text-secondary)]">
                      Closing the window hides it to the system tray so scheduled checks can continue.
                    </div>
                  </div>
                  <Switch
                    checked={draft?.minimizeToTray ?? true}
                    onCheckedChange={(minimizeToTray) =>
                      patchSettingsMut.mutate({ minimizeToTray })
                    }
                  />
                </div>
              </GroupedList>
            </div>
          </div>
        );

      case 'ai':
        return (
          <div className="space-y-4">
            <div>
              <h2 className="text-[22px] font-semibold text-[var(--text-primary)]">AI</h2>
              <p className="mt-1 text-[13.5px] text-[var(--text-secondary)]">
                Connect one or more AI providers for this computer
              </p>
            </div>
            <AIProvidersPanel compact />
          </div>
        );

      case 'social':
        return (
          <div className="space-y-4">
            <div>
              <h2 className="text-[22px] font-semibold text-[var(--text-primary)]">
                Social Accounts
              </h2>
              <p className="mt-1 text-[13.5px] text-[var(--text-secondary)]">
                Manage connected social profiles and review permissions
              </p>
            </div>
            <SocialAccountsPanel />
          </div>
        );

      case 'database': {
        const db = dbHealthQ.data;
        const counts = db?.recordCounts;
        return (
          <div className="space-y-6">
            <div>
              <h2 className="text-[22px] font-semibold text-[var(--text-primary)]">Database</h2>
              <p className="mt-1 text-[13.5px] text-[var(--text-secondary)]">
                Primary PostgreSQL operational persistence and live table telemetry. Passwords and complete connection strings are never displayed.
              </p>
            </div>

            <GroupedList>
              <div className="p-4.5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-semibold text-[var(--text-primary)]">
                      {db?.engine ?? 'PostgreSQL'}
                    </span>
                    <Badge tone={db?.ok ? 'success' : 'danger'}>
                      {db?.ok ? 'Connected' : 'Disconnected'}
                    </Badge>
                    <Badge tone={db?.migrationStatus === 'up_to_date' ? 'success' : 'warning'}>
                      Migrations: {db?.migrationStatus ?? 'checking'}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="default"
                      disabled={testDbMut.isPending}
                      onClick={() => testDbMut.mutate()}
                    >
                      {testDbMut.isPending ? 'Testing...' : 'Test Connection'}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={backupMut.isPending || !db?.ok}
                      onClick={() => backupMut.mutate()}
                    >
                      <HardDriveDownload className="h-3.5 w-3.5" />
                      {backupMut.isPending ? 'Backing up...' : 'Backup'}
                    </Button>
                  </div>
                </div>

                {db?.error && (
                  <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-[13px] text-red-300">
                    {db.error}
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-[12.5px]">
                  <div className="rounded-lg bg-[var(--bg-input)] p-2.5">
                    <div className="text-[var(--text-muted)]">Host</div>
                    <div className="mt-0.5 font-mono-code text-[var(--text-primary)]">{db?.host ?? '127.0.0.1'}</div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-input)] p-2.5">
                    <div className="text-[var(--text-muted)]">Port</div>
                    <div className="mt-0.5 font-mono-code text-[var(--text-primary)]">{db?.port ?? 5432}</div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-input)] p-2.5">
                    <div className="text-[var(--text-muted)]">Database name</div>
                    <div className="mt-0.5 font-mono-code text-[var(--text-primary)]">{db?.databaseName ?? 'SocialScout'}</div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-input)] p-2.5">
                    <div className="text-[var(--text-muted)]">Schema</div>
                    <div className="mt-0.5 font-mono-code text-[var(--text-primary)]">{db?.schema ?? 'public'}</div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-input)] p-2.5">
                    <div className="text-[var(--text-muted)]">Tables</div>
                    <div className="mt-0.5 font-mono-code text-[var(--text-primary)]">{db?.tableCount ?? 0}</div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-input)] p-2.5">
                    <div className="text-[var(--text-muted)]">Last connected</div>
                    <div className="mt-0.5 font-mono-code text-[var(--text-primary)]">
                      {db?.lastConnectedAt ? new Date(db.lastConnectedAt).toLocaleTimeString() : 'Never'}
                    </div>
                  </div>
                </div>

                {db?.version && (
                  <div className="text-[12px] text-[var(--text-muted)] font-mono-code break-all">
                    Version: {db.version}
                  </div>
                )}

                {db?.appliedMigrations && db.appliedMigrations.length > 0 && (
                  <div className="text-[12px] text-[var(--text-muted)] font-mono-code">
                    Applied migrations: {db.appliedMigrations.join(', ')}
                  </div>
                )}
              </div>
            </GroupedList>

            {counts && (
              <div>
                <div className="mb-2.5 text-[13.5px] font-medium text-[var(--text-secondary)]">
                  Record counts by functional category
                </div>
                <GroupedList>
                  <div className="p-4 grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[12.5px]">
                    {(
                      [
                        ['Campaigns', counts.campaigns],
                        ['Businesses', counts.businesses],
                        ['Leads', counts.leads],
                        ['Website audits', counts.websiteAudits],
                        ['Engagement drafts', counts.engagementDrafts],
                        ['Engagement history', counts.engagementHistory],
                        ['Social accounts', counts.socialAccounts],
                        ['Social profiles', counts.socialProfiles],
                        ['Agents', counts.agents],
                        ['Task queue', counts.tasks],
                        ['Work sessions', counts.dailySessions],
                        ['Daily reports', counts.dailyReports],
                        ['AI connections', counts.aiConnections],
                        ['AI usage', counts.aiUsage],
                        ['Scheduled jobs', counts.scheduledJobs],
                        ['Activity logs', counts.activityLogs],
                      ] as Array<[string, number]>
                    ).map(([label, val]) => (
                      <div key={label} className="rounded-lg bg-[var(--bg-input)] p-2.5">
                        <div className="text-[var(--text-muted)]">{label}</div>
                        <div className="mt-0.5 font-mono-code text-[14px] font-semibold text-[var(--text-primary)] tabular-nums">
                          {val}
                        </div>
                      </div>
                    ))}
                  </div>
                </GroupedList>
              </div>
            )}

            <GroupedList>
              <div className="p-4 text-[12.5px] text-[var(--text-secondary)] space-y-1">
                <div className="font-medium text-[var(--text-primary)]">Troubleshooting</div>
                <div>1. Confirm the PostgreSQL service (postgresql-x64-19) is running on port 5432.</div>
                <div>2. Verify DATABASE_URL is configured in your local .env file and points to SocialScout.</div>
                <div>3. DuckDB is used only in-memory for Overture Maps Parquet queries; all operational data is persisted in PostgreSQL.</div>
              </div>
            </GroupedList>
          </div>
        );
      }

      case 'apps':
        return (
          <div className="space-y-4">
            <div>
              <h2 className="text-[22px] font-semibold text-[var(--text-primary)]">Apps</h2>
              <p className="mt-1 text-[13.5px] text-[var(--text-secondary)]">
                Built-in and upcoming tools for finding and qualifying clients
              </p>
            </div>
            <AppsDirectoryPanel onNavigate={closeSettings} />
          </div>
        );

      case 'general':
        return (
          <div className="space-y-6">
            <div>
              <h2 className="text-[22px] font-semibold text-[var(--text-primary)]">General</h2>
              <p className="mt-1 text-[13.5px] text-[var(--text-secondary)]">
                Everyday application preferences and default schedule timezone
              </p>
            </div>

            <GroupedList>
              <div className="flex flex-wrap items-center justify-between gap-4 px-4.5 py-4">
                <div>
                  <div className="text-[14.5px] font-medium text-[var(--text-primary)]">
                    Default timezone
                  </div>
                  <div className="text-[13px] text-[var(--text-secondary)]">
                    Used for daily summaries and campaign schedules
                  </div>
                </div>
                <Select
                  className="w-56"
                  value={draft?.defaultTimezone ?? 'America/New_York'}
                  onChange={(e) => {
                    patchSettingsMut.mutate({ defaultTimezone: e.target.value });
                    pushToast('success', 'Default timezone saved');
                  }}
                >
                  <option value="America/New_York">United States (Eastern)</option>
                  <option value="America/Los_Angeles">United States (Pacific)</option>
                  <option value="Europe/London">United Kingdom (London)</option>
                  <option value="Australia/Sydney">Australia (Sydney)</option>
                  <option value="UTC">UTC</option>
                </Select>
              </div>

              <div className="flex items-center justify-between gap-4 px-4.5 py-4">
                <div>
                  <div className="text-[14.5px] font-medium text-[var(--text-primary)]">
                    Keep running in system tray
                  </div>
                  <div className="text-[13px] text-[var(--text-secondary)]">
                    Minimize to tray when clicking the window close button
                  </div>
                </div>
                <Switch
                  checked={draft?.minimizeToTray ?? true}
                  onCheckedChange={(minimizeToTray) =>
                    patchSettingsMut.mutate({ minimizeToTray })
                  }
                />
              </div>

              <div className="flex items-center justify-between gap-4 px-4.5 py-4">
                <div>
                  <div className="text-[14.5px] font-medium text-[var(--text-primary)]">
                    Silent website checks
                  </div>
                  <div className="text-[13px] text-[var(--text-secondary)]">
                    Run website health checks invisibly in the background without popping up browser
                    windows
                  </div>
                </div>
                <Switch
                  checked={draft?.browserHeadlessDefault ?? true}
                  onCheckedChange={(browserHeadlessDefault) =>
                    patchSettingsMut.mutate({ browserHeadlessDefault })
                  }
                />
              </div>
            </GroupedList>

            <div className="flex justify-end">
              <Button variant="dangerOutline" onClick={() => void getApi().window.quit()}>
                <Power className="h-4 w-4" />
                Quit SocialScout completely
              </Button>
            </div>
          </div>
        );

      case 'appearance':
        return (
          <div className="space-y-6">
            <div>
              <h2 className="text-[22px] font-semibold text-[var(--text-primary)]">Appearance</h2>
              <p className="mt-1 text-[13.5px] text-[var(--text-secondary)]">
                Choose the look that feels most comfortable on your screen
              </p>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <button
                type="button"
                onClick={() => {
                  setTheme('dark');
                  patchSettingsMut.mutate({ theme: 'dark' });
                }}
                className={cn(
                  'rounded-xl border p-5 text-left transition-all cursor-pointer',
                  theme === 'dark'
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)]'
                )}
              >
                <Moon className="mb-3 h-5 w-5 text-[var(--text-primary)]" />
                <div className="text-[15px] font-semibold text-[var(--text-primary)]">Dark</div>
                <div className="mt-1 text-[13px] text-[var(--text-secondary)]">
                  Calm neutral charcoal designed for long focus sessions.
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setTheme('light');
                  patchSettingsMut.mutate({ theme: 'light' });
                }}
                className={cn(
                  'rounded-xl border p-5 text-left transition-all cursor-pointer',
                  theme === 'light'
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)]'
                )}
              >
                <Sun className="mb-3 h-5 w-5 text-[var(--text-primary)]" />
                <div className="text-[15px] font-semibold text-[var(--text-primary)]">Light</div>
                <div className="mt-1 text-[13px] text-[var(--text-secondary)]">
                  Clean high-contrast workspace for bright environments.
                </div>
              </button>
            </div>
          </div>
        );

      case 'queue':
        return <TaskQueuePage embedded />;

      case 'usage':
        return <UsageLimitsPage embedded />;

      case 'logs':
        return <LogsPage embedded />;

      case 'diagnostics':
        return (
          <div className="space-y-6">
            <div>
              <h2 className="text-[22px] font-semibold text-[var(--text-primary)]">
                Diagnostics & Data
              </h2>
              <p className="mt-1 text-[13.5px] text-[var(--text-secondary)]">
                Developer settings, worker limits, local database health, and backups
              </p>
            </div>

            {draft && (
              <GroupedList>
                <div className="grid grid-cols-1 gap-4 p-4.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-[13px] text-[var(--text-secondary)]">
                      Background worker concurrency (1–8)
                    </label>
                    <Input
                      type="number"
                      min={1}
                      max={8}
                      value={draft.workerConcurrency}
                      onChange={(e) =>
                        setDraft({ ...draft, workerConcurrency: Number(e.target.value) })
                      }
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-[13px] text-[var(--text-secondary)]">
                      Max internal links per website audit
                    </label>
                    <Input
                      type="number"
                      min={1}
                      max={50}
                      value={draft.websiteAuditMaxLinks}
                      onChange={(e) =>
                        setDraft({ ...draft, websiteAuditMaxLinks: Number(e.target.value) })
                      }
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-[13px] text-[var(--text-secondary)]">
                      Website audit timeout (ms)
                    </label>
                    <Input
                      type="number"
                      min={3000}
                      max={60000}
                      value={draft.websiteAuditTimeoutMs}
                      onChange={(e) =>
                        setDraft({ ...draft, websiteAuditTimeoutMs: Number(e.target.value) })
                      }
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-[13px] text-[var(--text-secondary)]">
                      Default monthly token budget
                    </label>
                    <Input
                      type="number"
                      min={1000}
                      value={draft.defaultMonthlyTokenBudget}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          defaultMonthlyTokenBudget: Number(e.target.value),
                        })
                      }
                    />
                  </div>
                </div>
                <div className="flex justify-end px-4.5 py-3">
                  <Button
                    variant="default"
                    disabled={patchSettingsMut.isPending}
                    onClick={() => {
                      patchSettingsMut.mutate(draft);
                      pushToast('success', 'Advanced settings saved');
                    }}
                  >
                    Save advanced parameters
                  </Button>
                </div>
              </GroupedList>
            )}

            {diagQ.data && (
              <GroupedList>
                <div className="p-4.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[14.5px] font-medium">
                      Master Supervisor & Watchdog
                    </span>
                    <div className="flex items-center gap-2">
                      <Badge
                        tone={
                          diagQ.data.degradationMode === 'healthy'
                            ? 'success'
                            : diagQ.data.degradationMode === 'emergency_stopped'
                              ? 'danger'
                              : 'warning'
                        }
                      >
                        {diagQ.data.degradationMode.replace(/_/g, ' ')}
                      </Badge>
                      <Badge tone={diagQ.data.watchdog.running ? 'success' : 'neutral'}>
                        Watchdog {diagQ.data.watchdog.running ? `PID ${diagQ.data.watchdog.pid}` : 'inactive'}
                      </Badge>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-[12.5px]">
                    <div className="rounded-lg bg-[var(--bg-input)] p-2.5">
                      <div className="text-[var(--text-muted)]">Memory / Lag</div>
                      <div className="mt-0.5 font-mono-code text-[var(--text-primary)]">
                        {diagQ.data.resources.rssMb}MB · {diagQ.data.resources.eventLoopLagMs}ms
                      </div>
                    </div>
                    <div className="rounded-lg bg-[var(--bg-input)] p-2.5">
                      <div className="text-[var(--text-muted)]">Network</div>
                      <div className="mt-0.5 font-mono-code text-[var(--text-primary)]">
                        {diagQ.data.resources.networkOnline ? 'Online' : 'Offline'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-[var(--bg-input)] p-2.5">
                      <div className="text-[var(--text-muted)]">Core Completion</div>
                      <div className="mt-0.5 font-mono-code text-emerald-400">
                        {diagQ.data.reliability.eligibleCoreCompletionRatePct !== null
                          ? `${diagQ.data.reliability.eligibleCoreCompletionRatePct}%`
                          : 'No runs yet'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-[var(--bg-input)] p-2.5">
                      <div className="text-[var(--text-muted)]">Duplicates Prevented</div>
                      <div className="mt-0.5 font-mono-code text-blue-400">
                        {diagQ.data.reliability.duplicatePreventedCount}
                      </div>
                    </div>
                  </div>

                  <div className="text-[12px] text-[var(--text-muted)] font-mono-code">
                    Internal: {diagQ.data.reliability.internalSuccessCount} ok /{' '}
                    {diagQ.data.reliability.recoveredFailureCount} recovered /{' '}
                    {diagQ.data.reliability.internalFailureCount} failed · External/Policy:{' '}
                    {diagQ.data.reliability.externalUnavailableCount} offline-quota /{' '}
                    {diagQ.data.reliability.authRequiredCount} auth /{' '}
                    {diagQ.data.reliability.unsupportedPlatformActionCount} unsupported
                  </div>
                </div>
              </GroupedList>
            )}

            <GroupedList>
              <div className="p-4.5 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14.5px] font-medium">PostgreSQL Database ({dbHealthQ.data?.databaseName ?? 'SocialScout'})</span>
                  <Badge tone={dbHealthQ.data?.ok ? 'success' : 'danger'}>
                    {dbHealthQ.data?.ok ? 'Healthy' : 'Check needed'}
                  </Badge>
                  <Badge tone="neutral" className="font-mono-code">
                    {dbHealthQ.data?.journalMode ?? '...'}
                  </Badge>
                  <Badge tone="neutral" className="font-mono-code">
                    {dbHealthQ.data?.tableCount ?? 0} tables
                  </Badge>
                </div>
                <div className="font-mono-code text-[12px] text-[var(--text-muted)] break-all">
                  {dbHealthQ.data?.dbPath ?? ''}
                </div>
                <div className="pt-2 flex flex-wrap gap-2.5">
                  <Button
                    variant="secondary"
                    disabled={backupMut.isPending}
                    onClick={() => backupMut.mutate()}
                  >
                    <HardDriveDownload className="h-4 w-4" />
                    {backupMut.isPending ? 'Creating backup...' : 'Create database backup'}
                  </Button>
                  <Button variant="dangerOutline" onClick={() => void getApi().window.quit()}>
                    <Power className="h-4 w-4" />
                    Quit application
                  </Button>
                </div>
              </div>
            </GroupedList>
          </div>
        );
    }
  };

  return (
    <DialogPrimitive.Root open={settingsOpen} onOpenChange={(o) => !o && closeSettings()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="animate-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/72 p-4 backdrop-blur-[2px]">
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className="animate-modal-content relative z-50 flex h-[min(660px,88vh)] w-[min(920px,94vw)] overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl focus:outline-none"
          >
            <DialogPrimitive.Title className="sr-only">Settings</DialogPrimitive.Title>

          {/* Left Navigation Rail — inspired directly by MausBot Screenshots 6, 7, 8, 12 */}
          <aside className="flex w-[236px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
            <div className="p-3.5">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search settings"
                  className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] pl-9 pr-3 text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-2.5 pb-3 space-y-4">
              {workspaceItems.length > 0 && (
                <div className="space-y-0.5">{workspaceItems.map(renderNavBtn)}</div>
              )}

              {appItems.length > 0 && (
                <div>
                  <div className="mb-1 px-3 text-[11.5px] font-medium text-[var(--text-muted)]">
                    This app
                  </div>
                  <div className="space-y-0.5">{appItems.map(renderNavBtn)}</div>
                </div>
              )}

              {advancedItems.length > 0 && (
                <div>
                  <div className="mb-1 px-3 text-[11.5px] font-medium text-[var(--text-muted)]">
                    Advanced
                  </div>
                  <div className="space-y-0.5">{advancedItems.map(renderNavBtn)}</div>
                </div>
              )}
            </div>

            {/* Bottom-left Advanced Mode toggle (exact MausBot pattern!) */}
            <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-4 py-3.5">
              <span className="text-[13.5px] font-medium text-[var(--text-primary)]">
                Advanced mode
              </span>
              <Switch checked={advancedMode} onCheckedChange={handleToggleAdvanced} />
            </div>
          </aside>

          {/* Right Scrollable Settings Content */}
          <div className="relative flex-1 overflow-y-auto px-8 py-7">
            <DialogPrimitive.Close asChild>
              <button
                className="absolute right-5 top-5 rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                aria-label="Close settings"
              >
                <X className="h-4.5 w-4.5" />
              </button>
            </DialogPrimitive.Close>
            {renderRightContent()}
          </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
