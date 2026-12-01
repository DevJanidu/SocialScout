import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Briefcase,
  Database,
  HardDriveDownload,
  Moon,
  Search,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { getApi } from '@renderer/lib/api';
import { cn } from '@renderer/lib/utils';
import { useUIStore, type SettingsTabId } from '@renderer/stores/ui-store';
import {
  Badge,
  Button,
  Card,
  Input,
  Select,
  Switch,
  Textarea,
} from '@renderer/components/ui/primitives';
import { ProviderGlyph } from '@renderer/components/ui/brand-icons';

const AIProvidersPanel = lazy(() =>
  import('@renderer/components/connections/AIProvidersPanel').then((m) => ({ default: m.AIProvidersPanel }))
);
const SocialAccountsPanel = lazy(() =>
  import('@renderer/components/connections/SocialAccountsPanel').then((m) => ({ default: m.SocialAccountsPanel }))
);
const ZernioPanel = lazy(() =>
  import('@renderer/components/connections/ZernioPanel').then((m) => ({ default: m.ZernioPanel }))
);
const BrowserConnectionsPanel = lazy(() =>
  import('@renderer/components/connections/BrowserConnectionsPanel').then((m) => ({ default: m.BrowserConnectionsPanel }))
);
const DiscoveryProvidersPanel = lazy(() =>
  import('@renderer/components/connections/DiscoveryProvidersPanel').then((m) => ({ default: m.DiscoveryProvidersPanel }))
);
const DataManagementPanel = lazy(() =>
  import('@renderer/components/settings/DataManagementPanel').then((m) => ({ default: m.DataManagementPanel }))
);
const CampaignsPage = lazy(() =>
  import('@renderer/pages/CampaignsPage').then((m) => ({ default: m.CampaignsPage }))
);
const AgentsPage = lazy(() =>
  import('@renderer/pages/AgentsPage').then((m) => ({ default: m.AgentsPage }))
);
const TaskQueuePage = lazy(() =>
  import('@renderer/pages/TaskQueuePage').then((m) => ({ default: m.TaskQueuePage }))
);
const UsageLimitsPage = lazy(() =>
  import('@renderer/pages/UsageLimitsPage').then((m) => ({ default: m.UsageLimitsPage }))
);
const LogsPage = lazy(() =>
  import('@renderer/pages/LogsPage').then((m) => ({ default: m.LogsPage }))
);
const DiscoverBusinessesPage = lazy(() =>
  import('@renderer/pages/DiscoverBusinessesPage').then((m) => ({ default: m.DiscoverBusinessesPage }))
);
const WebsiteAuditsPage = lazy(() =>
  import('@renderer/pages/WebsiteAuditsPage').then((m) => ({ default: m.WebsiteAuditsPage }))
);
const ActivityPage = lazy(() =>
  import('@renderer/pages/ActivityPage').then((m) => ({ default: m.ActivityPage }))
);

type CanonicalSection = 'general' | 'ai' | 'social' | 'search' | 'business' | 'automation' | 'advanced';
type AdvancedSubTab =
  | 'data-management'
  | 'database'
  | 'agents'
  | 'queue'
  | 'usage'
  | 'logs'
  | 'discover'
  | 'audits'
  | 'activity';

function mapToCanonical(tab: SettingsTabId): { section: CanonicalSection; advSub?: AdvancedSubTab } {
  switch (tab) {
    case 'ai':
      return { section: 'ai' };
    case 'social':
      return { section: 'social' };
    case 'search':
    case 'apps':
      return { section: 'search' };
    case 'business':
      return { section: 'business' };
    case 'automation':
      return { section: 'automation' };
    case 'database':
      return { section: 'advanced', advSub: 'database' };
    case 'queue':
      return { section: 'advanced', advSub: 'queue' };
    case 'usage':
      return { section: 'advanced', advSub: 'usage' };
    case 'logs':
      return { section: 'advanced', advSub: 'logs' };
    case 'diagnostics':
    case 'advanced':
      return { section: 'advanced', advSub: 'data-management' };
    default:
      return { section: 'general' };
  }
}

const SECTIONS: Array<{
  id: CanonicalSection;
  label: string;
  title: string;
  description: string;
  keywords: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'general',
    label: 'General',
    title: 'General & Appearance',
    description: 'Choose the look that feels most comfortable, set your timezone, and configure background tray behaviour.',
    keywords: 'appearance dark light theme timezone system tray background startup',
    icon: SlidersHorizontal,
  },
  {
    id: 'ai',
    label: 'AI & Intelligence',
    title: 'AI & Intelligence',
    description: 'Connect AI providers, manage active models, and monitor free-tier quotas.',
    keywords: 'ai llm model openai groq gemini freellmapi ollama intelligence router api key',
    icon: Sparkles,
  },
  {
    id: 'social',
    label: 'Social Accounts',
    title: 'Social Accounts',
    description: 'Manage Zernio API messaging integrations and isolated Playwright browser sessions separately.',
    keywords: 'instagram tiktok zernio playwright browser login webhook oauth account',
    icon: Share2,
  },
  {
    id: 'search',
    label: 'Search Providers',
    title: 'Search Providers',
    description: 'Configure Exa Lite and Tavily Basic for live Instagram and TikTok business discovery.',
    keywords: 'exa tavily search discovery web provider api key',
    icon: Search,
  },
  {
    id: 'business',
    label: 'My Business',
    title: 'My Business & Knowledge Base',
    description: 'Used by your B2B AI sales assistant when answering enquiries, explaining services, and offering free website demos.',
    keywords: 'business knowledge base portfolio services pricing offers demo tone hours',
    icon: Briefcase,
  },
  {
    id: 'automation',
    label: 'Automation',
    title: 'Automation & Campaigns',
    description: 'Control automatic Instagram and TikTok replies, AI fallback behaviour, and daily discovery campaigns.',
    keywords: 'automation auto reply comments dm fallback policy campaigns daily target schedule',
    icon: Zap,
  },
  {
    id: 'advanced',
    label: 'Advanced',
    title: 'Advanced & Data Management',
    description: 'Manage workspace storage, backups, selective cleanup, workspace reset, database health, and system diagnostics.',
    keywords: 'data management clear workspace reset factory backup cache delete database agents queue usage limits logs diagnostics audits activity',
    icon: Wrench,
  },
];

function PanelLoader() {
  return (
    <div className="flex h-44 items-center justify-center text-[13px] text-[var(--text-muted)]">
      Loading section...
    </div>
  );
}

export function SettingsModal() {
  const { settingsTab, setSettingsTab, closeSettings, theme, setTheme, pushToast } = useUIStore();
  const mapped = mapToCanonical(settingsTab);
  const activeSection = mapped.section;
  const [advSub, setAdvSub] = useState<AdvancedSubTab>(mapped.advSub ?? 'data-management');
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (mapped.advSub) setAdvSub(mapped.advSub);
  }, [mapped.advSub]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSettings();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeSettings]);

  const filteredSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return SECTIONS;
    return SECTIONS.filter(
      (s) =>
        s.label.toLowerCase().includes(q) ||
        s.title.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.keywords.includes(q)
    );
  }, [searchQuery]);

  const activeMeta = SECTIONS.find((s) => s.id === activeSection) ?? SECTIONS[0];

  const qc = useQueryClient();

  const settingsQ = useQuery({
    queryKey: ['settings'],
    queryFn: () => getApi().settings.get(),
  });

  const dbHealthQ = useQuery({
    queryKey: ['db-health'],
    queryFn: () => getApi().dashboard.dbHealth(),
    enabled: activeSection === 'advanced' && advSub === 'database',
  });

  const kbQ = useQuery({
    queryKey: ['inbox-kb'],
    queryFn: () => getApi().inbox.getKnowledgeBase(),
    enabled: activeSection === 'business',
  });

  const prefsQ = useQuery({
    queryKey: ['inbox-prefs'],
    queryFn: () => getApi().inbox.getPreferences(),
    enabled: activeSection === 'automation',
  });

  const zernioStatusQ = useQuery({
    queryKey: ['zernio-status'],
    queryFn: () => getApi().zernio.getStatus(),
    enabled: activeSection === 'social',
  });

  const updateSettingsMut = useMutation({
    mutationFn: (patch: Parameters<ReturnType<typeof getApi>['settings']['update']>[0]) =>
      getApi().settings.update(patch),
    onSuccess: (updated) => {
      qc.setQueryData(['settings'], updated);
      setTheme(updated.theme);
      pushToast('success', 'Settings saved');
    },
    onError: (e: Error) => pushToast('error', e.message),
  });

  const backupDbMut = useMutation({
    mutationFn: () => getApi().dashboard.backupDb(),
    onSuccess: (res) => pushToast('success', `Database backup created: ${res.backupPath}`),
    onError: (e: Error) => pushToast('error', e.message),
  });

  const [kbForm, setKbForm] = useState({
    businessName: '',
    portfolioUrl: '',
    contactEmail: '',
    servicesText: '',
    offersText: '',
    communicationTone: '',
    businessHours: '',
  });

  useEffect(() => {
    if (kbQ.data) {
      setKbForm({
        businessName: kbQ.data.businessName,
        portfolioUrl: kbQ.data.portfolioUrl,
        contactEmail: kbQ.data.contactEmail,
        servicesText: kbQ.data.services.join('\n'),
        offersText: kbQ.data.offers.join('\n'),
        communicationTone: kbQ.data.communicationTone,
        businessHours: kbQ.data.businessHours,
      });
    }
  }, [kbQ.data]);

  const saveKbMut = useMutation({
    mutationFn: () =>
      getApi().inbox.updateKnowledgeBase({
        businessName: kbForm.businessName.trim() || 'JaniduDev',
        portfolioUrl: kbForm.portfolioUrl.trim(),
        contactEmail: kbForm.contactEmail.trim(),
        services: kbForm.servicesText.split('\n').map((s) => s.trim()).filter(Boolean),
        offers: kbForm.offersText.split('\n').map((s) => s.trim()).filter(Boolean),
        communicationTone: kbForm.communicationTone.trim(),
        businessHours: kbForm.businessHours.trim(),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['inbox-kb'] });
      pushToast('success', 'Business Knowledge Base updated');
    },
    onError: (e: Error) => pushToast('error', e.message),
  });

  const updatePrefMut = useMutation({
    mutationFn: (vars: {
      platform: 'instagram' | 'tiktok';
      patch: Parameters<ReturnType<typeof getApi>['inbox']['updatePreferences']>[1];
    }) => getApi().inbox.updatePreferences(vars.platform, vars.patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['inbox-prefs'] });
      void qc.invalidateQueries({ queryKey: ['inbox-overview'] });
      pushToast('success', 'Automation preference saved');
    },
    onError: (e: Error) => pushToast('error', e.message),
  });

  const cfg = settingsQ.data;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[4px] p-3 sm:p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeSettings();
      }}
    >
      <div
        data-testid="settings-modal"
        className="animate-expand flex h-[88vh] max-h-[860px] w-[94vw] sm:w-[88vw] max-w-[1240px] overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl"
      >
        {/* Left Navigation Column */}
        <aside className="flex w-[224px] sm:w-[236px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
          <div className="p-3.5 pb-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search settings"
                aria-label="Search settings"
                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] pl-8.5 pr-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          <nav className="flex-1 overflow-y-auto px-2.5 py-2 space-y-1" aria-label="Settings sections">
            {filteredSections.map((s) => {
              const Icon = s.icon;
              const active = activeSection === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  data-settings-tab={s.id}
                  onClick={() => setSettingsTab(s.id)}
                  className={cn(
                    'flex h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-[13.5px] transition-colors cursor-pointer',
                    active
                      ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-semibold'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] font-medium'
                  )}
                >
                  <Icon
                    className={cn(
                      'h-4 w-4 shrink-0',
                      active ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                    )}
                  />
                  <span className="truncate">{s.label}</span>
                </button>
              );
            })}
            {filteredSections.length === 0 && (
              <div className="px-3 py-6 text-center text-[12.5px] text-[var(--text-muted)]">
                No matching settings
              </div>
            )}
          </nav>

          <div className="border-t border-[var(--border-subtle)] px-4 py-3 text-[11.5px] text-[var(--text-muted)]">
            Press <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10.5px]">Esc</kbd> to return to workspace
          </div>
        </aside>

        {/* Right Independently Scrollable Content Pane */}
        <div className="flex min-w-0 flex-1 flex-col bg-[var(--bg-canvas)]">
          {/* Modal Section Header */}
          <div className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--border-subtle)] px-6 sm:px-8 py-5">
            <div className="min-w-0">
              <h2 className="text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
                {activeMeta.title}
              </h2>
              <p className="mt-1 text-[13px] text-[var(--text-muted)]">{activeMeta.description}</p>
            </div>
            <button
              type="button"
              onClick={closeSettings}
              aria-label="Close Settings"
              title="Close Settings (Esc)"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="min-h-0 flex-1 overflow-y-auto px-6 sm:px-8 py-6">
            <div className="mx-auto max-w-[920px] space-y-6">
              {activeSection === 'general' && (
                <div className="space-y-6">
                  {/* Visual Dark / Light Appearance Cards */}
                  <div className="space-y-3">
                    <div>
                      <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)]">Appearance</h3>
                      <p className="text-[12.5px] text-[var(--text-muted)]">
                        Choose the look that feels most comfortable on your screen.
                      </p>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <button
                        type="button"
                        onClick={() => updateSettingsMut.mutate({ theme: 'dark' })}
                        className={cn(
                          'rounded-xl border p-5 text-left transition-all cursor-pointer',
                          theme === 'dark'
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/30'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                        )}
                      >
                        <Moon className="h-5 w-5 text-[var(--text-primary)]" />
                        <div className="mt-3 text-[15px] font-semibold text-[var(--text-primary)]">Dark</div>
                        <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                          Calm neutral charcoal designed for long focus sessions.
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={() => updateSettingsMut.mutate({ theme: 'light' })}
                        className={cn(
                          'rounded-xl border p-5 text-left transition-all cursor-pointer',
                          theme === 'light'
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/30'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                        )}
                      >
                        <Sun className="h-5 w-5 text-[var(--text-primary)]" />
                        <div className="mt-3 text-[15px] font-semibold text-[var(--text-primary)]">Light</div>
                        <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                          Clean high-contrast workspace for bright environments.
                        </p>
                      </button>
                    </div>
                  </div>

                  {/* Background & Timezone */}
                  <Card className="p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
                      <div>
                        <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                          Keep Running in System Tray
                        </div>
                        <div className="text-[12.5px] text-[var(--text-muted)]">
                          Closing the window hides SocialScout to the tray so Inbox monitoring stays active all day.
                        </div>
                      </div>
                      <Switch
                        checked={Boolean(cfg?.minimizeToTray)}
                        onCheckedChange={(v) => updateSettingsMut.mutate({ minimizeToTray: v })}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="text-[13.5px] font-medium text-[var(--text-primary)]">Timezone</div>
                        <div className="text-[12.5px] text-[var(--text-muted)]">
                          Used for daily batches and business hours
                        </div>
                      </div>
                      <div className="w-60">
                        <Input
                          value={cfg?.defaultTimezone ?? 'Asia/Colombo'}
                          onChange={(e) => updateSettingsMut.mutate({ defaultTimezone: e.target.value })}
                        />
                      </div>
                    </div>
                  </Card>
                </div>
              )}

              {activeSection === 'ai' && (
                <Suspense fallback={<PanelLoader />}>
                  <AIProvidersPanel />
                </Suspense>
              )}

              {activeSection === 'social' && (
                <div className="space-y-5">
                  <Card className="p-4 border-[var(--accent)]/30 bg-[var(--accent-soft)]">
                    <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                      Two Independent Connection Types per Platform
                    </div>
                    <p className="mt-1 text-[12.5px] text-[var(--text-secondary)]">
                      <strong>1. Zernio Social Integration</strong> powers incoming comments, direct messages, automatic replies, and account sync.{' '}
                      <strong>2. Playwright Browser Session</strong> powers optional browser sign-in for profile research and assisted engagement. Connecting Zernio does not automatically sign in the Playwright browser.
                    </p>
                  </Card>

                  <Suspense fallback={<PanelLoader />}>
                    <Card className="p-5 space-y-4">
                      <div>
                        <h3 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
                          1. Social Account Integration — Zernio
                        </h3>
                        <p className="text-[12.5px] text-[var(--text-muted)]">
                          Official Zernio API connection for Instagram and TikTok messaging & comments.
                        </p>
                      </div>
                      {!zernioStatusQ.data?.connected && <ZernioPanel />}
                      <SocialAccountsPanel />
                    </Card>

                    <Card className="p-5 space-y-4">
                      <div>
                        <h3 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
                          2. Browser Session — Playwright
                        </h3>
                        <p className="text-[12.5px] text-[var(--text-muted)]">
                          Isolated persistent Chromium profiles for authorized Instagram and TikTok browser sign-in.
                        </p>
                      </div>
                      <BrowserConnectionsPanel />
                    </Card>
                  </Suspense>
                </div>
              )}

              {activeSection === 'search' && (
                <Suspense fallback={<PanelLoader />}>
                  <Card className="p-5 space-y-4">
                    <div>
                      <h3 className="text-[15.5px] font-semibold text-[var(--text-primary)]">Search Providers</h3>
                      <p className="text-[13px] text-[var(--text-muted)]">
                        Configure Exa Lite and Tavily Basic for live Instagram and TikTok business discovery.
                      </p>
                    </div>
                    <DiscoveryProvidersPanel />
                  </Card>
                </Suspense>
              )}

              {activeSection === 'business' && (
                <Card className="p-5 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="space-y-1 text-[12.5px]">
                      <span className="text-[var(--text-secondary)]">Business Name</span>
                      <Input
                        value={kbForm.businessName}
                        onChange={(e) => setKbForm((f) => ({ ...f, businessName: e.target.value }))}
                      />
                    </label>
                    <label className="space-y-1 text-[12.5px]">
                      <span className="text-[var(--text-secondary)]">Portfolio URL</span>
                      <Input
                        value={kbForm.portfolioUrl}
                        onChange={(e) => setKbForm((f) => ({ ...f, portfolioUrl: e.target.value }))}
                      />
                    </label>
                    <label className="space-y-1 text-[12.5px]">
                      <span className="text-[var(--text-secondary)]">Contact Email</span>
                      <Input
                        value={kbForm.contactEmail}
                        onChange={(e) => setKbForm((f) => ({ ...f, contactEmail: e.target.value }))}
                      />
                    </label>
                    <label className="space-y-1 text-[12.5px]">
                      <span className="text-[var(--text-secondary)]">Business Hours</span>
                      <Input
                        value={kbForm.businessHours}
                        onChange={(e) => setKbForm((f) => ({ ...f, businessHours: e.target.value }))}
                      />
                    </label>
                  </div>
                  <label className="block space-y-1 text-[12.5px]">
                    <span className="text-[var(--text-secondary)]">Services (one per line)</span>
                    <Textarea
                      rows={4}
                      value={kbForm.servicesText}
                      onChange={(e) => setKbForm((f) => ({ ...f, servicesText: e.target.value }))}
                    />
                  </label>
                  <label className="block space-y-1 text-[12.5px]">
                    <span className="text-[var(--text-secondary)]">Offers & Free Demo Policy (one per line)</span>
                    <Textarea
                      rows={2}
                      value={kbForm.offersText}
                      onChange={(e) => setKbForm((f) => ({ ...f, offersText: e.target.value }))}
                    />
                  </label>
                  <label className="block space-y-1 text-[12.5px]">
                    <span className="text-[var(--text-secondary)]">Communication Tone</span>
                    <Textarea
                      rows={2}
                      value={kbForm.communicationTone}
                      onChange={(e) => setKbForm((f) => ({ ...f, communicationTone: e.target.value }))}
                    />
                  </label>
                  <div className="flex justify-end">
                    <Button variant="default" size="sm" disabled={saveKbMut.isPending} onClick={() => saveKbMut.mutate()}>
                      Save Business Profile
                    </Button>
                  </div>
                </Card>
              )}

              {activeSection === 'automation' && (
                <div className="space-y-5">
                  <Card className="p-5 space-y-4">
                    <div>
                      <h3 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
                        Automatic Replies & AI Fallback Policy
                      </h3>
                      <p className="text-[13px] text-[var(--text-muted)]">
                        Configure autonomous Instagram and TikTok replies and choose what happens if your AI engine is offline.
                      </p>
                    </div>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {(prefsQ.data ?? []).map((p) => (
                        <div key={p.platform} className="rounded-xl border border-[var(--border-subtle)] p-4 space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <ProviderGlyph provider={p.platform} className="h-4 w-4" />
                              <span className="text-[14px] font-semibold capitalize text-[var(--text-primary)]">
                                {p.platform}
                              </span>
                            </div>
                            <Select
                              value={p.mode}
                              onChange={(e) =>
                                updatePrefMut.mutate({
                                  platform: p.platform,
                                  patch: { mode: e.target.value as typeof p.mode },
                                })
                              }
                            >
                              <option value="manual">Manual only</option>
                              <option value="ai_assisted">AI Assisted (Drafts)</option>
                              <option value="auto_reply">Automatic B2B Replies</option>
                            </Select>
                          </div>
                          <div className="flex items-center justify-between text-[13px]">
                            <span>Auto-reply public comments</span>
                            <Switch
                              checked={p.autoReplyComments}
                              onCheckedChange={(v) =>
                                updatePrefMut.mutate({ platform: p.platform, patch: { autoReplyComments: v } })
                              }
                            />
                          </div>
                          <div className="flex items-center justify-between text-[13px]">
                            <span>Auto-reply direct messages</span>
                            <Switch
                              checked={p.autoReplyDms}
                              onCheckedChange={(v) =>
                                updatePrefMut.mutate({ platform: p.platform, patch: { autoReplyDms: v } })
                              }
                            />
                          </div>
                          <div className="space-y-1 min-w-0">
                            <div className="text-[12.5px] text-[var(--text-secondary)]">When AI engine is offline</div>
                            <Select
                              className="w-full"
                              value={p.aiFallbackPolicy}
                              onChange={(e) =>
                                updatePrefMut.mutate({
                                  platform: p.platform,
                                  patch: { aiFallbackPolicy: e.target.value as 'hold_until_ready' | 'basic_faq' },
                                })
                              }
                            >
                              <option value="hold_until_ready">Hold sales replies until AI is ready</option>
                              <option value="basic_faq">Send approved basic FAQ reply</option>
                            </Select>
                          </div>
                        </div>
                      ))}
                    </div>
                  </Card>

                  <Suspense fallback={<PanelLoader />}>
                    <CampaignsPage embedded />
                  </Suspense>
                </div>
              )}

              {activeSection === 'advanced' && (
                <div className="space-y-5">
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        ['data-management', 'Data Management'],
                        ['database', 'Database'],
                        ['agents', 'Agents'],
                        ['queue', 'Task Queue'],
                        ['usage', 'Usage & Limits'],
                        ['logs', 'System Logs'],
                        ['discover', 'Discovery Diagnostics'],
                        ['audits', 'Website Audits'],
                        ['activity', 'Activity Feed'],
                      ] as Array<[AdvancedSubTab, string]>
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        data-advanced-subtab={id}
                        onClick={() => setAdvSub(id)}
                        className={cn(
                          'rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer',
                          advSub === id
                            ? 'bg-[var(--accent)] text-white'
                            : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
                        )}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {advSub === 'data-management' && (
                    <Suspense fallback={<PanelLoader />}>
                      <DataManagementPanel />
                    </Suspense>
                  )}

                  {advSub === 'database' && (
                    <Card className="p-5 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5">
                          <Database className="h-5 w-5 text-[var(--accent)]" />
                          <div>
                            <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                              PostgreSQL — SocialScout
                            </h3>
                            <p className="text-[12.5px] text-[var(--text-muted)]">
                              {dbHealthQ.data?.dbPath ?? 'postgresql://127.0.0.1:5432/SocialScout'}
                            </p>
                          </div>
                        </div>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={backupDbMut.isPending}
                          onClick={() => backupDbMut.mutate()}
                        >
                          <HardDriveDownload className="h-3.5 w-3.5" />
                          Backup Database
                        </Button>
                      </div>
                      {dbHealthQ.data && (
                        <div className="flex flex-wrap gap-2 text-[12.5px]">
                          <Badge tone={dbHealthQ.data.ok ? 'success' : 'danger'}>
                            {dbHealthQ.data.ok ? 'Connected' : 'Disconnected'}
                          </Badge>
                          <Badge tone="neutral">Tables: {dbHealthQ.data.tableCount}</Badge>
                          <Badge tone="neutral">Migrations: {dbHealthQ.data.appliedMigrations.length}</Badge>
                          <Badge tone="neutral">Latency: {dbHealthQ.data.latencyMs} ms</Badge>
                        </div>
                      )}
                    </Card>
                  )}

                  {advSub !== 'data-management' && advSub !== 'database' && (
                    <Suspense fallback={<PanelLoader />}>
                      {advSub === 'agents' && <AgentsPage />}
                      {advSub === 'queue' && <TaskQueuePage />}
                      {advSub === 'usage' && <UsageLimitsPage />}
                      {advSub === 'logs' && <LogsPage />}
                      {advSub === 'discover' && <DiscoverBusinessesPage />}
                      {advSub === 'audits' && <WebsiteAuditsPage />}
                      {advSub === 'activity' && <ActivityPage />}
                    </Suspense>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
