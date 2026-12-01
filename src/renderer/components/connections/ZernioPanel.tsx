import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ExternalLink,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  Share2,
  ShieldCheck,
} from 'lucide-react';
import type { ZernioAccountDTO } from '@shared/types';
import { getApi } from '@renderer/lib/api';
import { cn, formatRelativeTime } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import { ProviderGlyph } from '@renderer/components/ui/brand-icons';
import { Badge, Button, Input, StatusDot, type BadgeTone } from '@renderer/components/ui/primitives';

function healthBadge(health: ZernioAccountDTO['health']): { tone: BadgeTone; label: string } {
  switch (health) {
    case 'connected':
      return { tone: 'success', label: 'Connected' };
    case 'connected_refresh_required':
      return { tone: 'warning', label: 'Refresh required' };
    case 'expiring_soon':
      return { tone: 'warning', label: 'Expiring soon' };
    case 'reconnection_required':
      return { tone: 'danger', label: 'Reconnection required' };
    case 'missing_permissions':
      return { tone: 'warning', label: 'Missing permissions' };
    case 'disconnected':
      return { tone: 'neutral', label: 'Disconnected' };
    case 'unable_to_verify':
      return { tone: 'warning', label: 'Unable to verify' };
    default:
      return { tone: 'neutral', label: 'Unknown' };
  }
}

export function ZernioPanel() {
  const qc = useQueryClient();
  const { pushToast, setRoute } = useUIStore();
  const [expanded, setExpanded] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');

  const statusQ = useQuery({
    queryKey: ['zernio-status'],
    queryFn: () => getApi().zernio.getStatus(),
    refetchInterval: 30_000,
  });

  const connectMut = useMutation({
    mutationFn: (key: string) => getApi().zernio.connect(key),
    onSuccess: (res) => {
      setApiKeyInput('');
      setExpanded(true);
      void qc.invalidateQueries({ queryKey: ['zernio-status'] });
      void qc.invalidateQueries({ queryKey: ['social-accounts'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast(
        'success',
        `Zernio connected · ${res.profiles.length} profile(s), ${res.accounts.length} account(s) synced.`
      );
    },
    onError: (err) => {
      setApiKeyInput('');
      pushToast('error', err instanceof Error ? err.message : String(err));
    },
  });

  const refreshMut = useMutation({
    mutationFn: () => getApi().zernio.refresh(),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['zernio-status'] });
      void qc.invalidateQueries({ queryKey: ['social-accounts'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      if (res.connected) {
        pushToast('success', `Synced ${res.accounts.length} social account(s) from Zernio.`);
      } else {
        pushToast('info', res.lastError || 'Zernio connection needs attention.');
      }
    },
    onError: (err) => pushToast('error', err instanceof Error ? err.message : String(err)),
  });

  const oauthMut = useMutation({
    mutationFn: (input: { platform: string; profileId?: string; reconnectAccountId?: string }) =>
      getApi().zernio.startOAuth(input),
    onSuccess: (_, vars) => {
      pushToast(
        'info',
        `Opened official Zernio ${vars.platform} sign-in in your browser. Click Refresh here once approved.`
      );
    },
    onError: (err) => pushToast('error', err instanceof Error ? err.message : String(err)),
  });

  const disconnectMut = useMutation({
    mutationFn: () => getApi().zernio.disconnect(),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['zernio-status'] });
      void qc.invalidateQueries({ queryKey: ['social-accounts'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast('info', 'Zernio disconnected and API key removed from OS credential storage.');
    },
    onError: (err) => pushToast('error', err instanceof Error ? err.message : String(err)),
  });

  const data = statusQ.data;
  const isConnected = Boolean(data?.connected);
  const profiles = data?.profiles ?? [];
  const accounts = data?.accounts ?? [];
  const activeProfileId =
    selectedProfileId ||
    profiles.find((p) => p.isDefault)?.id ||
    profiles[0]?.id ||
    '';

  const statusTone: BadgeTone = isConnected
    ? 'success'
    : data?.status === 'auth_expired'
      ? 'warning'
      : data?.status === 'error'
        ? 'danger'
        : 'neutral';

  const subtitle = isConnected
    ? `Connected · ${accounts.length} social account${accounts.length === 1 ? '' : 's'} synced${
        data?.apiKeyHint ? ` · Key ${data.apiKeyHint}` : ''
      }`
    : data?.status === 'auth_expired'
      ? 'API key expired or rejected · Update your Zernio API key'
      : 'Connect Instagram & TikTok via Zernio without Meta or TikTok developer credentials';

  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] overflow-hidden">
      {/* Header Row */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded((prev) => !prev);
          }
        }}
        className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--bg-hover)]/50 transition-colors cursor-pointer select-none"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
            <Share2 className="h-5 w-5 text-blue-400" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[15.5px] font-medium text-[var(--text-primary)]">Zernio</span>
              <Badge tone={isConnected ? 'success' : 'info'}>Social Hub</Badge>
            </div>
            <div className="mt-0.5 flex items-center gap-2 text-[13.5px] text-[var(--text-secondary)] truncate">
              <StatusDot tone={statusTone} />
              <span className="truncate">{subtitle}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
          {isConnected && (
            <Button
              size="sm"
              variant="secondary"
              disabled={refreshMut.isPending}
              onClick={() => refreshMut.mutate()}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', refreshMut.isPending && 'animate-spin')} />
              Refresh
            </Button>
          )}
          <Button
            size="sm"
            variant="pill"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? 'Close' : isConnected ? 'Manage' : 'Connect'}
          </Button>
        </div>
      </div>

      {/* Expanded Configuration & Synced Accounts */}
      {expanded && (
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface-2)]/50 px-5 py-4 space-y-4">
          {!isConnected ? (
            <form
              className="space-y-3.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (!apiKeyInput.trim() || connectMut.isPending) return;
                connectMut.mutate(apiKeyInput.trim());
              }}
            >
              <div className="flex items-start gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3 text-[13px] text-[var(--text-secondary)]">
                <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5 text-emerald-500" />
                <span>
                  Enter your Zernio API key to automatically discover and sync your connected Instagram and TikTok accounts.
                  Your key is encrypted with OS-backed credential storage and never exposed to the UI or logs.
                </span>
              </div>

              {data?.lastError && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-[12.5px] text-amber-600 dark:text-amber-200">
                  {data.lastError}
                </div>
              )}

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    Zernio API key
                  </label>
                  <button
                    type="button"
                    onClick={() => void getApi().window.openExternal('https://zernio.com/dashboard')}
                    className="inline-flex items-center gap-1 text-[12.5px] text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    Open Zernio Dashboard <ExternalLink className="h-3 w-3" />
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <Input
                    className="flex-1 min-w-[240px]"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder="Paste your Zernio API key (Bearer token)..."
                  />
                  <Button
                    type="submit"
                    size="md"
                    variant="default"
                    disabled={!apiKeyInput.trim() || connectMut.isPending}
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    {connectMut.isPending ? 'Verifying...' : 'Verify & Connect'}
                  </Button>
                </div>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              {/* Connected Header Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
                <div className="text-[13px] text-[var(--text-secondary)] space-y-0.5">
                  <div className="font-medium text-[var(--text-primary)]">
                    Zernio API Connected {data?.apiKeyHint ? `(${data.apiKeyHint})` : ''}
                  </div>
                  <div>
                    {profiles.length} profile{profiles.length === 1 ? '' : 's'} · {accounts.length} account
                    {accounts.length === 1 ? '' : 's'}
                    {data?.lastSyncedAt ? ` · Last synced ${formatRelativeTime(data.lastSyncedAt)}` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => void getApi().window.openExternal('https://zernio.com/dashboard')}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Dashboard
                  </Button>
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => setRoute('social-accounts')}
                  >
                    View Social Accounts
                  </Button>
                  <Button
                    size="xs"
                    variant="dangerOutline"
                    disabled={disconnectMut.isPending}
                    onClick={() => disconnectMut.mutate()}
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    Disconnect
                  </Button>
                </div>
              </div>

              {/* Profiles Selector (when multiple profiles exist) */}
              {profiles.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[12.5px] font-medium text-[var(--text-muted)]">Profiles:</span>
                  {profiles.map((p) => {
                    const selected = p.id === activeProfileId;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setSelectedProfileId(p.id)}
                        className={cn(
                          'rounded-full border px-3 py-1 text-[12.5px] font-medium transition-colors cursor-pointer',
                          selected
                            ? 'border-[var(--accent)]/60 bg-[var(--accent)]/15 text-[var(--text-primary)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        )}
                      >
                        {p.name}
                        {p.isDefault ? ' (Default)' : ''}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Discovered Social Accounts */}
              {accounts.length === 0 ? (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-4 text-[13px] text-[var(--text-secondary)]">
                  No social accounts are linked to your Zernio account yet. Add Instagram or TikTok below, then click Refresh.
                </div>
              ) : (
                <div className="space-y-2">
                  {accounts.map((acc) => {
                    const hb = healthBadge(acc.health);
                    return (
                      <div
                        key={acc.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="relative h-9 w-9 shrink-0">
                            {acc.profilePictureUrl ? (
                              <img
                                src={acc.profilePictureUrl}
                                alt={acc.username || acc.platform}
                                className="h-9 w-9 rounded-full object-cover border border-[var(--border-subtle)]"
                              />
                            ) : (
                              <div className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
                                <ProviderGlyph provider={acc.platform} className="h-4.5 w-4.5" />
                              </div>
                            )}
                            <span className="absolute -bottom-0.5 -right-0.5 flex h-4.5 w-4.5 items-center justify-center rounded-full bg-[var(--bg-card)] border border-[var(--border-subtle)]">
                              <ProviderGlyph provider={acc.platform} className="h-3 w-3" />
                            </span>
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[14px] font-medium text-[var(--text-primary)] truncate">
                                {acc.username ? `@${acc.username}` : acc.displayName || acc.platform}
                              </span>
                              <Badge tone={hb.tone}>{hb.label}</Badge>
                            </div>
                            <div className="text-[12.5px] text-[var(--text-muted)] truncate">
                              {acc.platform.charAt(0).toUpperCase() + acc.platform.slice(1)}
                              {acc.displayName && acc.username && acc.displayName !== acc.username
                                ? ` · ${acc.displayName}`
                                : ''}
                              {acc.tokenExpiresAt
                                ? ` · Token expires ${new Date(acc.tokenExpiresAt).toLocaleDateString()}`
                                : ''}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <Button
                            size="xs"
                            variant="secondary"
                            disabled={oauthMut.isPending}
                            onClick={() =>
                              oauthMut.mutate({
                                platform: acc.platform,
                                profileId: acc.profileId || activeProfileId || undefined,
                                reconnectAccountId: acc.id,
                              })
                            }
                          >
                            Reconnect
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Official Browser OAuth Add Account Actions */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={oauthMut.isPending}
                  onClick={() =>
                    oauthMut.mutate({
                      platform: 'instagram',
                      profileId: activeProfileId || undefined,
                    })
                  }
                >
                  <Plus className="h-3.5 w-3.5" />
                  <ProviderGlyph provider="instagram" className="h-3.5 w-3.5" />
                  Connect Instagram
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={oauthMut.isPending}
                  onClick={() =>
                    oauthMut.mutate({
                      platform: 'tiktok',
                      profileId: activeProfileId || undefined,
                    })
                  }
                >
                  <Plus className="h-3.5 w-3.5" />
                  <ProviderGlyph provider="tiktok" className="h-3.5 w-3.5" />
                  Connect TikTok
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
