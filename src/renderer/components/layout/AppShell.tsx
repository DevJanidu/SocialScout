import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BarChart3,
  Bell,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FolderClock,
  Gauge,
  Globe,
  Home,
  Inbox,
  LayoutGrid,
  ListTodo,
  Maximize2,
  Megaphone,
  MessageSquare,
  Minus,
  Moon,
  OctagonAlert,
  Pause,
  Play,
  Power,
  RefreshCw,
  ScrollText,
  Search,
  Settings,
  Share2,
  Sparkles,
  Square,
  Sun,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { SIDEBAR_NAVIGATION, type NavRouteId } from '@shared/constants/domain';
import { getApi } from '@renderer/lib/api';
import { cn } from '@renderer/lib/utils';
import { useUIStore, type NavigationSnapshot } from '@renderer/stores/ui-store';
import { AppBrandLogo } from '@renderer/components/ui/brand-icons';
import { StatusDot, type BadgeTone } from '@renderer/components/ui/primitives';

const SettingsModal = lazy(() =>
  import('@renderer/components/settings/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  Home,
  Users,
  Megaphone,
  Bell,
  Search,
  Globe,
  MessageSquare,
  Zap,
  Sparkles,
  Share2,
  LayoutGrid,
  BarChart3,
  ListTodo,
  Gauge,
  ScrollText,
  Settings,
  FolderClock,
  Inbox,
};

function workSessionStatusMeta(status?: string): { label: string; tone: BadgeTone } {
  switch (status) {
    case 'running':
      return { label: 'Working', tone: 'success' };
    case 'starting':
      return { label: 'Starting', tone: 'info' };
    case 'resuming':
      return { label: 'Resuming', tone: 'info' };
    case 'ending':
      return { label: 'Ending day', tone: 'info' };
    case 'paused':
      return { label: 'Paused', tone: 'warning' };
    case 'on_break':
      return { label: 'On break', tone: 'warning' };
    case 'interrupted':
      return { label: 'Interrupted', tone: 'warning' };
    case 'completed':
      return { label: 'Day completed', tone: 'success' };
    case 'blocked':
      return { label: 'Blocked', tone: 'warning' };
    case 'error':
      return { label: 'Error', tone: 'danger' };
    case 'emergency_stopped':
      return { label: 'Emergency stop', tone: 'danger' };
    default:
      return { label: 'Ready to start', tone: 'neutral' };
  }
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const {
    activeRoute,
    setRoute,
    theme,
    setTheme,
    advancedMode,
    setAdvancedMode,
    settingsOpen,
    openSettings,
    history,
    historyIndex,
    goBack,
    goForward,
    restoreFromPopstate,
    toasts,
    dismissToast,
    pushToast,
  } = useUIStore();

  const canGoBack = historyIndex > 0;
  const canGoForward = historyIndex < history.length - 1;

  const qc = useQueryClient();
  const [sidebarSearch, setSidebarSearch] = useState('');
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const statusMenuRef = useRef<HTMLDivElement>(null);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const lastNavTriggerMsRef = useRef<number>(0);
  const refreshingRef = useRef(false);

  const handleFullRefresh = useCallback(
    async (hardReload = false) => {
      if (hardReload) {
        window.location.reload();
        return;
      }
      if (refreshingRef.current) return;
      refreshingRef.current = true;
      setIsRefreshing(true);
      const startedAt = Date.now();
      try {
        await qc.invalidateQueries();
        await qc.refetchQueries({ type: 'active' });
        const elapsed = Date.now() - startedAt;
        if (elapsed < 350) {
          await new Promise((r) => setTimeout(r, 350 - elapsed));
        }
        pushToast('success', 'App refreshed with latest data');
      } catch (err) {
        pushToast('error', `Refresh failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        refreshingRef.current = false;
        setIsRefreshing(false);
      }
    },
    [qc, pushToast]
  );

  // Global keyboard shortcuts (Ctrl+,, Ctrl+R / F5, Alt+Left, Alt+Right), mouse side buttons, Electron app-command, and browser popstate
  useEffect(() => {
    const triggerHistoryNav = (direction: 'back' | 'forward') => {
      const now = Date.now();
      // Deduplicate when both Electron app-command and DOM mouseup button 3/4 fire for the same click
      if (now - lastNavTriggerMsRef.current < 120) return;
      lastNavTriggerMsRef.current = now;
      if (direction === 'back') goBack();
      else goForward();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        openSettings();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        void handleFullRefresh(e.shiftKey);
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key === 'F5') {
        e.preventDefault();
        void handleFullRefresh(false);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          triggerHistoryNav('back');
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          triggerHistoryNav('forward');
        }
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        triggerHistoryNav('back');
      } else if (e.button === 4) {
        e.preventDefault();
        triggerHistoryNav('forward');
      }
    };

    const onPopState = (e: PopStateEvent) => {
      const state = e.state as {
        socialscoutHistoryIndex?: number;
        snapshot?: NavigationSnapshot;
      } | null;
      if (state?.snapshot) {
        restoreFromPopstate(state.snapshot, state.socialscoutHistoryIndex);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('popstate', onPopState);

    const unsubscribeIpc = getApi().window.onNavigateHistory?.((direction) => {
      triggerHistoryNav(direction);
    });

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('popstate', onPopState);
      unsubscribeIpc?.();
    };
  }, [openSettings, goBack, goForward, restoreFromPopstate, handleFullRefresh]);

  // Close popovers on outside click
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (statusMenuRef.current && !statusMenuRef.current.contains(e.target as Node)) {
        setStatusMenuOpen(false);
      }
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  const dashboardQ = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => getApi().dashboard.get(),
    refetchInterval: 4500,
  });

  const workSessionQ = useQuery({
    queryKey: ['work-session'],
    queryFn: () => getApi().workSession.get(),
    refetchInterval: 2500,
  });

  const inboxOverviewQ = useQuery({
    queryKey: ['inbox-overview'],
    queryFn: () => getApi().inbox.getOverview(),
    refetchInterval: 15_000,
  });

  const metaStatusQ = useQuery({
    queryKey: ['meta-instagram-status'],
    queryFn: () => getApi().metaInstagram.getStatus(),
    refetchInterval: 20_000,
  });

  const igConnected = Boolean(
    metaStatusQ.data && !metaStatusQ.data.setupRequired && metaStatusQ.data.connectedAccounts.some((a) => a.status === 'connected')
  );

  useEffect(() => {
    const unsub = getApi().inbox.onEvent?.(() => {
      void qc.invalidateQueries({ queryKey: ['inbox-overview'] });
    });
    return () => unsub?.();
  }, [qc]);

  const totalInboxUnread =
    (inboxOverviewQ.data?.unreadInstagramMessages ?? 0) +
    (inboxOverviewQ.data?.unreadTikTokMessages ?? 0) +
    (inboxOverviewQ.data?.newComments ?? 0);

  const sessionMut = useMutation({
    mutationFn: (action: 'start' | 'pause' | 'resume' | 'endDay' | 'emergencyStop') =>
      getApi().workSession[action](),
    onSuccess: (_res, action) => {
      setStatusMenuOpen(false);
      void qc.invalidateQueries({ queryKey: ['work-session'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      void qc.invalidateQueries({ queryKey: ['agents'] });
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      const labels: Record<string, string> = {
        start: 'Day started.',
        pause: 'Work paused.',
        resume: 'Work resumed.',
        endDay: 'Ending day and saving report.',
        emergencyStop: 'Emergency stop activated. All operational work halted.',
      };
      pushToast(action === 'emergencyStop' ? 'error' : 'info', labels[action]);
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const orchMutation = sessionMut;

  const toggleTheme = async () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    try {
      await getApi().settings.update({ theme: next });
      void qc.invalidateQueries({ queryKey: ['settings'] });
    } catch {
      // ignore
    }
  };

  const sessionStatus = workSessionQ.data?.status ?? 'idle';
  const mode = sessionStatus;
  const statusInfo = workSessionStatusMeta(sessionStatus);
  const query = sidebarSearch.trim().toLowerCase();

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Quiet, refined MausBot-style frameless titlebar */}
      <header className="titlebar-drag flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2.5">
            <AppBrandLogo className="h-6 w-6" />
            <span className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
              SocialScout
            </span>
          </div>

          <div className="titlebar-no-drag flex items-center gap-0.5 pl-1">
            <button
              type="button"
              onClick={() => goBack()}
              disabled={!canGoBack}
              aria-label="Go back"
              title="Back (Alt+Left)"
              className={cn(
                'flex h-7 w-7 items-center justify-center rounded-[6px] transition-colors',
                canGoBack
                  ? 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer'
                  : 'text-[var(--text-muted)] opacity-35 cursor-default'
              )}
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => goForward()}
              disabled={!canGoForward}
              aria-label="Go forward"
              title="Forward (Alt+Right)"
              className={cn(
                'flex h-7 w-7 items-center justify-center rounded-[6px] transition-colors',
                canGoForward
                  ? 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer'
                  : 'text-[var(--text-muted)] opacity-35 cursor-default'
              )}
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={(e) => void handleFullRefresh(e.shiftKey)}
              disabled={isRefreshing}
              aria-label="Refresh app data"
              title="Refresh app data (Ctrl+R / F5 · Shift+Click for hard reload)"
              className={cn(
                'ml-0.5 flex h-7 w-7 items-center justify-center rounded-[6px] transition-colors',
                isRefreshing
                  ? 'text-[var(--accent)] cursor-wait'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer'
              )}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', isRefreshing && 'animate-spin')} />
            </button>
          </div>
        </div>

        {/* Center independent status pills: Discovery (explicit session) & Inbox (always-on when connected) */}
        <div className="titlebar-no-drag flex items-center gap-2">
          <div className="relative" ref={statusMenuRef}>
            <button
              type="button"
              onClick={() => setStatusMenuOpen((v) => !v)}
              className="flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <StatusDot tone={statusInfo.tone} />
              <span>Discovery · {statusInfo.label}</span>
              <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            </button>

            {statusMenuOpen && (
              <div className="animate-expand absolute left-1/2 top-10 z-50 w-64 -translate-x-1/2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1.5 shadow-2xl">
                <div className="px-3 py-2 text-[11.5px] text-[var(--text-muted)]">
                  Potential client discovery · Pausing does not stop Inbox or Engagement.
                </div>
                <button
                  type="button"
                  disabled={
                    ['running', 'starting', 'resuming', 'ending', 'emergency_stopped'].includes(mode) ||
                    orchMutation.isPending
                  }
                  onClick={() =>
                    orchMutation.mutate(
                      ['paused', 'on_break', 'interrupted'].includes(mode) ? 'resume' : 'start'
                    )
                  }
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                >
                  <Play className="h-4 w-4 text-emerald-400" />
                  <span>
                    {['paused', 'on_break', 'interrupted'].includes(mode)
                      ? 'Resume discovery'
                      : 'Start discovery'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={mode !== 'running' || orchMutation.isPending}
                  onClick={() => orchMutation.mutate('pause')}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                >
                  <Pause className="h-4 w-4 text-amber-400" />
                  <span>Pause discovery</span>
                </button>
                <button
                  type="button"
                  disabled={
                    !['running', 'starting', 'resuming', 'paused', 'on_break', 'interrupted'].includes(
                      mode
                    ) || orchMutation.isPending
                  }
                  onClick={() => orchMutation.mutate('endDay')}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                >
                  <Square className="h-4 w-4 text-[var(--text-secondary)]" />
                  <span>Stop discovery</span>
                </button>
                <div className="my-1 h-px bg-[var(--border-subtle)]" />
                <button
                  type="button"
                  disabled={orchMutation.isPending}
                  onClick={() => orchMutation.mutate('emergencyStop')}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] text-red-400 hover:bg-[var(--danger-soft)] cursor-pointer"
                >
                  <OctagonAlert className="h-4 w-4" />
                  <span>Emergency stop</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => (igConnected ? setRoute('inbox') : openSettings('social'))}
            title={igConnected ? 'Instagram Inbox active independently of Discovery' : 'Connect Instagram in Social Accounts'}
            className="flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <StatusDot tone={igConnected ? 'success' : 'warning'} />
            <span>Inbox · {igConnected ? 'Connected' : 'Needs attention'}</span>
          </button>
        </div>

        {/* Right: Settings gear + Native Window Controls */}
        <div className="titlebar-no-drag flex items-center gap-1">
          <button
            type="button"
            onClick={() => openSettings('overview')}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            title="Settings (Ctrl+,)"
            aria-label="Open Settings"
          >
            <Settings className="h-4 w-4" />
          </button>

          <div className="mx-1 h-4 w-px bg-[var(--border-subtle)]" />

          <button
            type="button"
            onClick={() => void getApi().window.minimize()}
            className="flex h-7 w-8 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            aria-label="Minimize"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void getApi().window.maximize()}
            className="flex h-7 w-8 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            aria-label="Maximize"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void getApi().window.close()}
            className="flex h-7 w-8 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-red-600 hover:text-white transition-colors cursor-pointer"
            aria-label="Close window"
            title="Close window"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main Split: Sidebar (224px) + Fluid Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="flex w-[236px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
          {/* Sidebar Search */}
          <div className="px-3 pt-3 pb-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--text-muted)]" />
              <input
                type="text"
                value={sidebarSearch}
                onChange={(e) => setSidebarSearch(e.target.value)}
                placeholder="Search"
                className="h-9.5 w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-input)] pl-9 pr-3 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          {/* Primary Navigation */}
          <nav className="flex-1 overflow-y-auto px-2.5 py-2 space-y-5" aria-label="Main navigation">
            {SIDEBAR_NAVIGATION.map((group) => {
              if (group.advancedOnly && !advancedMode) return null;
              const matchingItems = group.items.filter(
                (i) => !query || i.label.toLowerCase().includes(query)
              );
              if (matchingItems.length === 0) return null;

              return (
                <div key={group.section}>
                  <div className="mb-1.5 px-2.5 text-[12.5px] font-medium text-[var(--text-muted)]">
                    {group.section.charAt(0) + group.section.slice(1).toLowerCase()}
                  </div>
                  <div className="space-y-0.5">
                    {matchingItems.map((item) => {
                      const Icon = ICON_MAP[item.icon] ?? Home;
                      const isSettingsItem = item.id === 'settings';
                      const active = isSettingsItem
                        ? settingsOpen
                        : !settingsOpen && activeRoute === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            if (isSettingsItem) openSettings('general');
                            else setRoute(item.id as NavRouteId);
                          }}
                          className={cn(
                            'flex h-10 w-full items-center gap-2.5 rounded-[8px] px-2.5 text-left text-[14.5px] font-medium transition-colors duration-150 cursor-pointer',
                            active
                              ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          )}
                        >
                          <Icon
                            className={cn(
                              'h-[18px] w-[18px] shrink-0',
                              active ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                            )}
                          />
                          <span className="truncate flex-1">{item.label}</span>
                          {item.id === 'inbox' && totalInboxUnread > 0 && (
                            <span className="inline-flex min-w-[20px] items-center justify-center rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-[11px] font-semibold leading-none text-white">
                              {totalInboxUnread > 99 ? '99+' : totalInboxUnread}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </nav>

          {/* Bottom Workspace / Account Menu */}
          <div className="relative border-t border-[var(--border-subtle)] p-2.5" ref={accountMenuRef}>
            {accountMenuOpen && (
              <div className="animate-expand absolute bottom-16 left-2.5 right-2.5 z-40 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1.5 shadow-2xl">
                <div className="px-3 py-2 border-b border-[var(--border-subtle)] mb-1">
                  <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                    Local Workspace
                  </div>
                  <div className="text-[12px] text-[var(--text-muted)]">
                    Private · Stored on this computer
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    openSettings('overview');
                  }}
                  className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-[13.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <span className="flex items-center gap-2.5">
                    <Settings className="h-4 w-4 text-[var(--text-muted)]" />
                    Settings
                  </span>
                  <span className="text-[12px] text-[var(--text-muted)]">Ctrl+,</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    openSettings('ai');
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Sparkles className="h-4 w-4 text-[var(--text-muted)]" />
                  <span>AI Connections</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    void handleFullRefresh(false);
                  }}
                  disabled={isRefreshing}
                  className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-[13.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                >
                  <span className="flex items-center gap-2.5">
                    <RefreshCw className={cn('h-4 w-4 text-[var(--text-muted)]', isRefreshing && 'animate-spin')} />
                    Refresh all data
                  </span>
                  <span className="text-[12px] text-[var(--text-muted)]">Ctrl+R</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    void toggleTheme();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  {theme === 'dark' ? (
                    <Sun className="h-4 w-4 text-[var(--text-muted)]" />
                  ) : (
                    <Moon className="h-4 w-4 text-[var(--text-muted)]" />
                  )}
                  <span>Switch to {theme === 'dark' ? 'Light' : 'Dark'} mode</span>
                </button>
                <div className="my-1 h-px bg-[var(--border-subtle)]" />
                <button
                  type="button"
                  onClick={() => void getApi().window.quit()}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13.5px] text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
                >
                  <Power className="h-4 w-4" />
                  <span>Quit SocialScout</span>
                </button>
              </div>
            )}

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setAccountMenuOpen((v) => !v)}
                className="flex flex-1 min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <AppBrandLogo className="h-7 w-7 shrink-0 rounded-[7px]" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                    SocialScout
                  </div>
                  <div className="flex items-center gap-1.5 truncate text-[12px] text-[var(--text-muted)]">
                    <StatusDot tone={dashboardQ.data?.connectedAiEngines ? 'success' : 'warning'} />
                    <span className="truncate">
                      {dashboardQ.data?.connectedAiEngines
                        ? `${dashboardQ.data.connectedAiEngines} AI ready`
                        : 'AI unavailable'}
                    </span>
                  </div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => openSettings('overview')}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                title="Open Settings (Ctrl+,)"
              >
                <Settings className="h-4 w-4" />
              </button>
            </div>
          </div>
        </aside>

        {/* Fluid Content Viewport */}
        <main className="min-w-0 flex-1 overflow-y-auto px-5 sm:px-7 py-6">
          {children}
        </main>
      </div>

      {/* Centered Premium Settings Modal (lazy-loaded only when opened) */}
      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal />
        </Suspense>
      )}

      {/* Clean Toast Notifications */}
      {toasts.length > 0 && (
        <div className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 max-w-sm">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={cn(
                'animate-expand flex items-center justify-between gap-3 rounded-xl border bg-[var(--bg-surface)] px-4 py-3 text-[13.5px] text-[var(--text-primary)] shadow-xl',
                t.kind === 'error'
                  ? 'border-red-500/40'
                  : t.kind === 'success'
                    ? 'border-emerald-500/40'
                    : 'border-[var(--border-strong)]'
              )}
            >
              <span className="flex items-center gap-2.5">
                <span
                  className={cn(
                    'h-2 w-2 shrink-0 rounded-full',
                    t.kind === 'error'
                      ? 'bg-[var(--danger)]'
                      : t.kind === 'success'
                        ? 'bg-[var(--success)]'
                        : 'bg-[var(--accent)]'
                  )}
                />
                <span>{t.message}</span>
              </span>
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                className="opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
