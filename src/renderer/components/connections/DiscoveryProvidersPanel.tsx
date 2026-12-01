import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink, KeyRound, Search, ShieldAlert } from 'lucide-react';
import { getApi } from '@renderer/lib/api';
import { useUIStore } from '@renderer/stores/ui-store';
import {
  Badge,
  Button,
  Card,
  Input,
  SectionTitle,
  Select,
  Switch,
  type BadgeTone,
} from '@renderer/components/ui/primitives';

function providerStatusTone(status: string): BadgeTone {
  if (status === 'connected') return 'success';
  if (status === 'rate_limited' || status === 'budget_exhausted') return 'warning';
  if (status === 'error') return 'danger';
  return 'neutral';
}

export function DiscoveryProvidersPanel() {
  const qc = useQueryClient();
  const { pushToast } = useUIStore();
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [testQueries, setTestQueries] = useState<Record<string, string>>({
    exa_lite: 'Independent hair salons in Dubai Instagram business profile',
    tavily_basic: 'Beauty studios in London TikTok business account',
  });
  const [testPlatforms, setTestPlatforms] = useState<Record<string, 'instagram' | 'tiktok'>>({
    exa_lite: 'instagram',
    tavily_basic: 'tiktok',
  });
  const [testResults, setTestResults] = useState<
    Record<string, { fromCache: boolean; count: number; profiles: Array<{ handle: string; profileUrl: string }>; error?: string }>
  >({});

  const providersQ = useQuery({
    queryKey: ['search-providers'],
    queryFn: () => getApi().searchProviders.list(),
    refetchInterval: 10_000,
  });

  const configMut = useMutation({
    mutationFn: (input: Parameters<ReturnType<typeof getApi>['searchProviders']['configure']>[0]) =>
      getApi().searchProviders.configure(input),
    onSuccess: (updated, vars) => {
      void qc.invalidateQueries({ queryKey: ['search-providers'] });
      if (vars.apiKey !== undefined) {
        setKeyDrafts((prev) => ({ ...prev, [vars.id]: '' }));
        pushToast(
          'success',
          vars.apiKey.trim()
            ? `${updated.displayName} API key saved securely in OS storage.`
            : `${updated.displayName} API key removed.`
        );
      } else {
        pushToast('success', `${updated.displayName} settings updated.`);
      }
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const testConnMut = useMutation({
    mutationFn: (id: 'exa_lite' | 'tavily_basic') => getApi().searchProviders.testConnection(id),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['search-providers'] });
      pushToast(res.ok ? 'success' : 'error', res.message);
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const testSearchMut = useMutation({
    mutationFn: (input: { id: 'exa_lite' | 'tavily_basic'; query: string; platform: 'instagram' | 'tiktok' }) =>
      getApi().searchProviders.testSearch({ ...input, maxResults: 5 }),
    onSuccess: (res, vars) => {
      void qc.invalidateQueries({ queryKey: ['search-providers'] });
      setTestResults((prev) => ({
        ...prev,
        [vars.id]: {
          fromCache: res.fromCache,
          count: res.rawResults.length,
          profiles: res.candidates.map((c) => ({ handle: c.handle, profileUrl: c.profileUrl })),
          error: res.error,
        },
      }));
      if (res.error) pushToast('error', res.error);
      else pushToast('success', `Returned ${res.candidates.length} profile URL(s) (${res.fromCache ? 'cached' : 'live'}).`);
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const providers = providersQ.data ?? [];

  return (
    <div className="space-y-3">
      <SectionTitle title="Discovery Providers (Exa Lite & Tavily Basic)" />
      <p className="text-[13px] text-[var(--text-secondary)]">
        Exa Lite is the primary Instagram &amp; TikTok business profile search provider. Tavily Basic supplements results, verifies business identity/websites, and acts as an automatic fallback. API keys are encrypted in OS secure storage and paid usage is never enabled automatically.
      </p>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {providers.map((p) => {
          const tRes = testResults[p.id];
          return (
            <Card key={p.id} className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[15.5px] font-semibold text-[var(--text-primary)]">
                      {p.displayName}
                    </span>
                    <Badge tone={p.role === 'primary' ? 'info' : 'neutral'}>
                      {p.role === 'primary' ? 'Primary' : 'Secondary & Verification'}
                    </Badge>
                    <Badge tone={providerStatusTone(p.status)}>
                      {p.status.replace(/_/g, ' ')}
                    </Badge>
                  </div>
                  <div className="mt-1 text-[12px] text-[var(--text-muted)]">{p.freeTierSummary}</div>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => void getApi().window.openExternal(p.websiteUrl)}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Button>
                  <Switch
                    checked={p.enabled}
                    onCheckedChange={(enabled) => configMut.mutate({ id: p.id, enabled })}
                  />
                </div>
              </div>

              {/* API Key Connection */}
              <div className="space-y-1.5">
                <label className="flex items-center justify-between text-[12.5px] text-[var(--text-secondary)]">
                  <span className="flex items-center gap-1.5">
                    <KeyRound className="h-3.5 w-3.5" />
                    API Key {p.apiKeyHint ? `(stored: ${p.apiKeyHint})` : '(not set)'}
                  </span>
                  {p.configured && (
                    <button
                      type="button"
                      onClick={() => configMut.mutate({ id: p.id, apiKey: '' })}
                      className="text-[11.5px] text-red-400 hover:underline cursor-pointer"
                    >
                      Disconnect key
                    </button>
                  )}
                </label>
                <div className="flex gap-2">
                  <Input
                    type="password"
                    placeholder={p.configured ? 'Enter new key to replace...' : `Paste ${p.displayName} API key`}
                    value={keyDrafts[p.id] ?? ''}
                    onChange={(e) => setKeyDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
                  />
                  <Button
                    size="sm"
                    variant="default"
                    disabled={!(keyDrafts[p.id] ?? '').trim() || configMut.isPending}
                    onClick={() => configMut.mutate({ id: p.id, apiKey: keyDrafts[p.id] })}
                  >
                    Connect
                  </Button>
                </div>
              </div>

              {/* Usage & Budgets */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12px]">
                <div className="rounded-md bg-[var(--bg-input)] p-2">
                  <div className="text-[var(--text-muted)]">Today</div>
                  <div className="font-mono-code font-semibold text-[var(--text-primary)]">
                    {p.requestsToday}/{p.dailyBudget}
                  </div>
                </div>
                <div className="rounded-md bg-[var(--bg-input)] p-2">
                  <div className="text-[var(--text-muted)]">This month</div>
                  <div className="font-mono-code font-semibold text-[var(--text-primary)]">
                    {p.requestsMonth}/{p.monthlyBudget}
                  </div>
                </div>
                <div className="rounded-md bg-[var(--bg-input)] p-2">
                  <div className="text-[var(--text-muted)]">Results found</div>
                  <div className="font-mono-code font-semibold text-[var(--text-primary)]">
                    {p.successfulResults}
                  </div>
                </div>
                <div className="rounded-md bg-[var(--bg-input)] p-2">
                  <div className="text-[var(--text-muted)]">Paid usage</div>
                  <div className="font-mono-code font-semibold text-emerald-400">Blocked</div>
                </div>
              </div>

              {/* Platform Preference, Priority & Budgets */}
              <div className="grid grid-cols-3 gap-2 text-[12px]">
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">Preferred platform</label>
                  <Select
                    className="w-full h-8 text-[12px]"
                    value={p.preferredPlatform}
                    onChange={(e) =>
                      configMut.mutate({
                        id: p.id,
                        preferredPlatform: e.target.value as 'all' | 'instagram' | 'tiktok',
                      })
                    }
                  >
                    <option value="all">All (IG + TikTok)</option>
                    <option value="instagram">Instagram</option>
                    <option value="tiktok">TikTok</option>
                  </Select>
                </div>
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">Daily budget</label>
                  <Input
                    type="number"
                    className="h-8 text-[12px]"
                    min={1}
                    max={1000}
                    defaultValue={p.dailyBudget}
                    onBlur={(e) => {
                      const v = Number(e.target.value);
                      if (v > 0 && v !== p.dailyBudget) configMut.mutate({ id: p.id, dailyBudget: v });
                    }}
                  />
                </div>
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">Monthly budget</label>
                  <Input
                    type="number"
                    className="h-8 text-[12px]"
                    min={1}
                    max={10000}
                    defaultValue={p.monthlyBudget}
                    onBlur={(e) => {
                      const v = Number(e.target.value);
                      if (v > 0 && v !== p.monthlyBudget) configMut.mutate({ id: p.id, monthlyBudget: v });
                    }}
                  />
                </div>
              </div>

              {/* Test Connection & Test Search */}
              <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={!p.configured || testConnMut.isPending}
                    onClick={() => testConnMut.mutate(p.id)}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Test Connection
                  </Button>
                  <span className="text-[11.5px] text-[var(--text-muted)]">
                    Mode: {p.capabilities.searchMode}
                  </span>
                </div>

                <div className="flex gap-1.5">
                  <Select
                    className="h-8 text-[12px] w-28"
                    value={testPlatforms[p.id] ?? 'instagram'}
                    onChange={(e) =>
                      setTestPlatforms((prev) => ({ ...prev, [p.id]: e.target.value as 'instagram' | 'tiktok' }))
                    }
                  >
                    <option value="instagram">Instagram</option>
                    <option value="tiktok">TikTok</option>
                  </Select>
                  <Input
                    className="h-8 text-[12px] flex-1"
                    value={testQueries[p.id] ?? ''}
                    onChange={(e) => setTestQueries((prev) => ({ ...prev, [p.id]: e.target.value }))}
                  />
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={!p.configured || testSearchMut.isPending}
                    onClick={() =>
                      testSearchMut.mutate({
                        id: p.id,
                        query: testQueries[p.id] ?? '',
                        platform: testPlatforms[p.id] ?? 'instagram',
                      })
                    }
                  >
                    <Search className="h-3 w-3" />
                    Test Search
                  </Button>
                </div>

                {tRes && (
                  <div className="rounded-md bg-[var(--bg-input)] p-2.5 text-[11.5px] space-y-1">
                    {tRes.error ? (
                      <div className="text-red-400">{tRes.error}</div>
                    ) : (
                      <>
                        <div className="text-[var(--text-secondary)]">
                          {tRes.profiles.length} profile URL(s) extracted ({tRes.fromCache ? 'cache hit' : 'live search'}, search-index evidence only):
                        </div>
                        {tRes.profiles.slice(0, 4).map((pr) => (
                          <div key={pr.profileUrl} className="font-mono-code text-[var(--text-primary)] truncate">
                            @{pr.handle} — {pr.profileUrl}
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                )}

                {p.lastError && (
                  <div className="flex items-start gap-1.5 rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-[11.5px] text-red-300">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span>{p.lastError}</span>
                  </div>
                )}
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
