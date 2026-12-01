import { useQuery } from '@tanstack/react-query';
import { getApi } from '@renderer/lib/api';
import { formatNumber } from '@renderer/lib/utils';
import {
  Card,
  PageContainer,
  PageHeader,
  StatusIndicator,
} from '@renderer/components/ui/primitives';
import { AIProvidersPanel } from '@renderer/components/connections/AIProvidersPanel';

const MODE_LABELS: Record<string, string> = {
  free_only: 'Free Only',
  economy: 'Economy',
  balanced: 'Balanced',
  performance: 'Performance',
};

export function AIEnginesPage() {
  const enginesQ = useQuery({
    queryKey: ['ai-connections'],
    queryFn: () => getApi().ai.listConnections(),
    refetchInterval: 6000,
  });

  const usageQ = useQuery({
    queryKey: ['usage'],
    queryFn: () => getApi().ai.getUsageSummary(),
    refetchInterval: 6000,
  });

  const settingsQ = useQuery({
    queryKey: ['settings'],
    queryFn: () => getApi().settings.get(),
  });

  const dashboardQ = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => getApi().dashboard.get(),
    refetchInterval: 6000,
  });

  const engines = enginesQ.data ?? [];
  const freellmConn = engines.find((e) => e.providerType === 'freellmapi' && e.enabled);
  const freeProviders = engines.filter(
    (e) => (e.providerType === 'freellmapi' || e.providerType === 'ollama') && e.enabled
  );
  const readyFreeProviders = freeProviders.filter(
    (e) => e.authState === 'authenticated' && e.executionReady
  );
  const availableFreeModels = freeProviders.reduce(
    (sum, e) => sum + (e.availableModels?.length ?? 0),
    0
  );

  const currentMode = settingsQ.data?.intelligenceMode ?? 'free_only';
  const modeLabel = MODE_LABELS[currentMode] ?? 'Free Only';

  const gatewayHealthy = Boolean(
    freellmConn && freellmConn.authState === 'authenticated' && freellmConn.status === 'ready'
  );
  const gatewayStatusLabel = !freellmConn
    ? 'Not connected'
    : gatewayHealthy
      ? 'Ready'
      : freellmConn.status === 'rate_limited'
        ? 'Rate limited'
        : freellmConn.status === 'quota_exhausted'
          ? 'Allowance reached'
          : freellmConn.status === 'offline'
            ? 'Offline'
            : 'Needs attention';

  const usage = usageQ.data;
  const pendingTasks = dashboardQ.data?.pendingTasks ?? 0;

  return (
    <PageContainer size="comfortable">
      <PageHeader
        title="AI Connections"
        subtitle="Manage FreeLLMAPI, local Ollama models, and optional external providers."
      />

      {/* Compact Horizontal Operational Telemetry Strip (no repetitive card grid) */}
      <Card className="px-5 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-[13px]">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <StatusIndicator
              tone={gatewayHealthy ? 'success' : freellmConn ? 'warning' : 'neutral'}
              label={`FreeLLMAPI: ${gatewayStatusLabel}`}
              className="font-medium text-[var(--text-primary)]"
            />
            <span className="text-[var(--text-secondary)]">
              Mode: <span className="text-[var(--text-primary)] font-medium">{modeLabel}</span>
            </span>
            <span className="text-[var(--text-secondary)]">
              Free models:{' '}
              <span className="text-[var(--text-primary)] tabular-nums">{availableFreeModels}</span>
            </span>
            <span className="text-[var(--text-secondary)]">
              Providers ready:{' '}
              <span className="text-[var(--text-primary)] tabular-nums">
                {readyFreeProviders.length} of {freeProviders.length}
              </span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[var(--text-secondary)]">
            <span>
              Requests today:{' '}
              <span className="text-[var(--text-primary)] tabular-nums">
                {formatNumber(usage?.todayRequests ?? 0)}
              </span>
            </span>
            <span>
              Tokens:{' '}
              <span className="text-[var(--text-primary)] tabular-nums">
                {formatNumber(usage?.todayTokens ?? 0)}
              </span>
            </span>
            <span>
              Cached:{' '}
              <span className="text-[var(--text-primary)] tabular-nums">
                {formatNumber(usage?.cacheHits ?? 0)}
              </span>
            </span>
            <span>
              Pending tasks:{' '}
              <span className="text-[var(--text-primary)] tabular-nums">
                {formatNumber(pendingTasks)}
              </span>
            </span>
          </div>
        </div>
      </Card>

      <AIProvidersPanel />
    </PageContainer>
  );
}
