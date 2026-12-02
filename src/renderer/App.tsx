import React, { Suspense, lazy, useEffect } from 'react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { getApi } from '@renderer/lib/api';
import { useUIStore } from '@renderer/stores/ui-store';
import { AppShell } from '@renderer/components/layout/AppShell';

const OverviewPage = lazy(() => import('@renderer/pages/OverviewPage').then((m) => ({ default: m.OverviewPage })));
const AgentsPage = lazy(() => import('@renderer/pages/AgentsPage').then((m) => ({ default: m.AgentsPage })));
const CampaignsPage = lazy(() => import('@renderer/pages/CampaignsPage').then((m) => ({ default: m.CampaignsPage })));
const ActivityPage = lazy(() => import('@renderer/pages/ActivityPage').then((m) => ({ default: m.ActivityPage })));
const DiscoverBusinessesPage = lazy(() => import('@renderer/pages/DiscoverBusinessesPage').then((m) => ({ default: m.DiscoverBusinessesPage })));
const LeadsPage = lazy(() => import('@renderer/pages/LeadsPage').then((m) => ({ default: m.LeadsPage })));
const WebsiteAuditsPage = lazy(() => import('@renderer/pages/WebsiteAuditsPage').then((m) => ({ default: m.WebsiteAuditsPage })));
const EngagementPage = lazy(() => import('@renderer/pages/EngagementPage').then((m) => ({ default: m.EngagementPage })));
const AnalyticsPage = lazy(() => import('@renderer/pages/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage })));
const AIEnginesPage = lazy(() => import('@renderer/pages/AIEnginesPage').then((m) => ({ default: m.AIEnginesPage })));
const SocialAccountsPage = lazy(() => import('@renderer/pages/SocialAccountsPage').then((m) => ({ default: m.SocialAccountsPage })));
const IntegrationsPage = lazy(() => import('@renderer/pages/IntegrationsPage').then((m) => ({ default: m.IntegrationsPage })));
const TaskQueuePage = lazy(() => import('@renderer/pages/TaskQueuePage').then((m) => ({ default: m.TaskQueuePage })));
const UsageLimitsPage = lazy(() => import('@renderer/pages/UsageLimitsPage').then((m) => ({ default: m.UsageLimitsPage })));
const LogsPage = lazy(() => import('@renderer/pages/LogsPage').then((m) => ({ default: m.LogsPage })));
const SettingsPage = lazy(() => import('@renderer/pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const WorkHistoryPage = lazy(() => import('@renderer/pages/WorkHistoryPage').then((m) => ({ default: m.WorkHistoryPage })));
const InboxPage = lazy(() => import('@renderer/pages/InboxPage').then((m) => ({ default: m.InboxPage })));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 5000,
      gcTime: 60000,
      refetchOnWindowFocus: false,
      refetchIntervalInBackground: false,
    },
  },
});

function PageLoaderFallback() {
  return (
    <div className="flex h-64 items-center justify-center text-[13.5px] text-[var(--text-muted)]">
      Loading view...
    </div>
  );
}

function RouterView() {
  const { activeRoute, setTheme, setAdvancedMode } = useUIStore();

  const settingsQ = useQuery({
    queryKey: ['settings'],
    queryFn: () => getApi().settings.get(),
  });

  useEffect(() => {
    if (settingsQ.data) {
      setTheme(settingsQ.data.theme);
      setAdvancedMode(Boolean(settingsQ.data.advancedMode));
    }
  }, [settingsQ.data, setTheme, setAdvancedMode]);

  const renderPage = () => {
    switch (activeRoute) {
      case 'overview':
        return <OverviewPage />;
      case 'agents':
        return <AgentsPage />;
      case 'campaigns':
        return <CampaignsPage />;
      case 'activity':
        return <ActivityPage />;
      case 'discover':
        return <DiscoverBusinessesPage />;
      case 'leads':
        return <LeadsPage />;
      case 'audits':
        return <WebsiteAuditsPage />;
      case 'engagement':
        return <EngagementPage />;
      case 'analytics':
        return <AnalyticsPage />;
      case 'work-history':
        return <WorkHistoryPage />;
      case 'inbox':
        return <InboxPage />;
      case 'ai-engines':
        return <AIEnginesPage />;
      case 'social-accounts':
        return <SocialAccountsPage />;
      case 'integrations':
        return <IntegrationsPage />;
      case 'task-queue':
        return <TaskQueuePage />;
      case 'usage':
        return <UsageLimitsPage />;
      case 'logs':
        return <LogsPage />;
      case 'settings':
        return <SettingsPage />;
    }
  };

  return (
    <AppShell>
      <Suspense fallback={<PageLoaderFallback />}>{renderPage()}</Suspense>
    </AppShell>
  );
}

function isStaleChunkError(message: string): boolean {
  return /Failed to fetch dynamically imported module|Importing a module script failed|Loading chunk|Unable to preload CSS/i.test(
    message
  );
}

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message };
  }

  componentDidCatch(error: Error) {
    if (isStaleChunkError(error.message)) {
      try {
        const lastReload = Number(sessionStorage.getItem('ss_chunk_reload_at') || '0');
        if (!Number.isFinite(lastReload) || Date.now() - lastReload > 10_000) {
          sessionStorage.setItem('ss_chunk_reload_at', String(Date.now()));
          window.location.reload();
        }
      } catch {
        window.location.reload();
      }
    }
  }

  render() {
    if (this.state.hasError) {
      const staleChunk = isStaleChunkError(this.state.message);
      return (
        <div className="flex h-screen items-center justify-center bg-[var(--bg-canvas)] p-6 text-[14px] text-[var(--text-primary)]">
          <div className="max-w-md rounded-2xl border border-[var(--danger)]/30 bg-[var(--bg-surface)] p-6">
            <h2 className="text-[18px] font-semibold text-[var(--danger)]">
              {staleChunk ? 'App updated — reload required' : 'Something went wrong'}
            </h2>
            <p className="mt-2 text-[13.5px] text-[var(--text-secondary)] break-words">
              {staleChunk
                ? 'A newer SocialScout build is ready on disk. Reload the window to load the latest interface.'
                : this.state.message}
            </p>
            <div className="mt-5 flex items-center gap-2">
              <button
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-[14px] font-medium text-white cursor-pointer"
                onClick={() => {
                  if (staleChunk) {
                    window.location.reload();
                  } else {
                    this.setState({ hasError: false, message: '' });
                  }
                }}
              >
                {staleChunk ? 'Reload app' : 'Reload view'}
              </button>
              {!staleChunk && (
                <button
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-2 text-[14px] font-medium text-[var(--text-primary)] cursor-pointer"
                  onClick={() => window.location.reload()}
                >
                  Full reload
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <RouterView />
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
