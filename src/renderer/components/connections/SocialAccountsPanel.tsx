import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ExternalLink,
  Info,
  LogOut,
  MoreHorizontal,
  RefreshCw,
  Shield,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { SocialAccountDTO, SocialConnectionHealthState } from '@shared/types';
import { getApi } from '@renderer/lib/api';
import { cn, formatRelativeTime } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import { ProviderGlyph, ProviderIconBadge } from '@renderer/components/ui/brand-icons';
import {
  Badge,
  Button,
  GroupedList,
  Input,
  Modal,
  StatusDot,
  type BadgeTone,
} from '@renderer/components/ui/primitives';

const PLATFORM_META: Record<
  string,
  { title: string; comingSoon?: boolean; profileUrl?: (username: string) => string }
> = {
  instagram: {
    title: 'Instagram',
    profileUrl: (u) => `https://www.instagram.com/${encodeURIComponent(u.replace(/^@/, ''))}/`,
  },
  tiktok: {
    title: 'TikTok',
    profileUrl: (u) => `https://www.tiktok.com/@${encodeURIComponent(u.replace(/^@/, ''))}`,
  },
  facebook: {
    title: 'Facebook',
    comingSoon: true,
  },
  linkedin: {
    title: 'LinkedIn',
    comingSoon: true,
  },
};

function getHealthDisplay(
  acc: SocialAccountDTO
): { tone: BadgeTone; label: string; needsManualAction: boolean } {
  if (acc.status === 'not_configured') {
    return { tone: 'neutral', label: 'Not connected', needsManualAction: false };
  }

  const h: SocialConnectionHealthState = acc.connectionHealth;
  switch (h) {
    case 'connected':
      return { tone: 'success', label: 'Connected', needsManualAction: false };
    case 'connected_refresh_required':
      return { tone: 'warning', label: 'Connected (Refresh required)', needsManualAction: false };
    case 'expiring_soon':
      return { tone: 'warning', label: 'Expiring soon', needsManualAction: true };
    case 'reconnection_required':
      return { tone: 'danger', label: 'Reconnection required', needsManualAction: true };
    case 'missing_permissions':
      return { tone: 'warning', label: 'Missing permissions', needsManualAction: true };
    case 'disconnected':
      return { tone: 'neutral', label: 'Disconnected', needsManualAction: true };
    case 'unable_to_verify':
      return { tone: 'warning', label: 'Unable to verify', needsManualAction: false };
    default:
      if (acc.status === 'verified') {
        return { tone: 'success', label: 'Connected', needsManualAction: false };
      }
      if (acc.status === 'expired') {
        return { tone: 'danger', label: 'Reconnection required', needsManualAction: true };
      }
      return { tone: 'warning', label: 'Needs setup', needsManualAction: false };
  }
}

function SocialAvatar({
  src,
  platform,
  alt,
}: {
  src: string | null;
  platform: string;
  alt: string;
}) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return <ProviderIconBadge provider={platform} size="md" />;
  }

  return (
    <div className="relative h-10 w-10 shrink-0">
      <img
        src={src}
        alt={alt}
        onError={() => setFailed(true)}
        className="h-10 w-10 rounded-full object-cover border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
      />
      <span className="absolute -bottom-0.5 -right-0.5 flex h-4.5 w-4.5 items-center justify-center rounded-full bg-[var(--bg-card)] border border-[var(--border-subtle)] shadow-sm">
        <ProviderGlyph provider={platform} className="h-3 w-3" />
      </span>
    </div>
  );
}

export function SocialAccountsPanel() {
  const qc = useQueryClient();
  const { pushToast, setRoute } = useUIStore();
  const [managing, setManaging] = useState<SocialAccountDTO | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const autoRefreshedRef = useRef(false);

  const accountsQ = useQuery({
    queryKey: ['social-accounts'],
    queryFn: () => getApi().social.list(),
    refetchInterval: 60_000,
  });

  const zernioQ = useQuery({
    queryKey: ['zernio-status'],
    queryFn: () => getApi().zernio.getStatus(),
    staleTime: 120_000,
    refetchInterval: 15 * 60_000,
  });

  const refreshZernioMut = useMutation({
    mutationFn: () => getApi().zernio.refresh(),
    onSuccess: (res, _, __) => {
      void qc.invalidateQueries({ queryKey: ['social-accounts'] });
      void qc.invalidateQueries({ queryKey: ['zernio-status'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      // Notify only when manual intervention is needed on background checks
      const needsAction = res.accounts.filter(
        (a) => a.health === 'reconnection_required' || a.health === 'missing_permissions'
      );
      if (needsAction.length > 0) {
        pushToast(
          'info',
          `${needsAction.map((a) => a.platform).join(', ')} needs attention. Open Manage to view details.`
        );
      }
    },
    onError: (err) => pushToast('error', String(err)),
  });

  // Lightweight auto-refresh on page open if Zernio is connected and data is older than 2 minutes
  useEffect(() => {
    if (autoRefreshedRef.current) return;
    const z = zernioQ.data;
    if (!z?.connected) return;
    const lastMs = z.lastSyncedAt ? Date.parse(z.lastSyncedAt) : 0;
    const stale = !lastMs || Date.now() - lastMs > 2 * 60_000;
    if (stale) {
      autoRefreshedRef.current = true;
      refreshZernioMut.mutate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zernioQ.data?.connected]);

  const saveManualMut = useMutation({
    mutationFn: () =>
      getApi().social.upsert({
        platform: managing!.platform,
        username: username.trim().replace(/^@/, '') || null,
        displayName: displayName.trim() || null,
        connectionType: 'official_oauth',
      }),
    onSuccess: () => {
      setManaging(null);
      void qc.invalidateQueries({ queryKey: ['social-accounts'] });
      pushToast('info', 'Account saved. Connect Zernio in Apps & Tools to verify via OAuth.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const disconnectMut = useMutation({
    mutationFn: (id: string) => getApi().social.disconnect(id),
    onSuccess: () => {
      setManaging(null);
      setOpenMenuId(null);
      void qc.invalidateQueries({ queryKey: ['social-accounts'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast('info', 'Account disconnected.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const reconnectZernioMut = useMutation({
    mutationFn: (acc: SocialAccountDTO) =>
      getApi().zernio.startOAuth({
        platform: acc.platform,
        profileId: acc.externalProfileId || undefined,
        reconnectAccountId: acc.accountIdentifier || undefined,
      }),
    onSuccess: () => {
      setOpenMenuId(null);
      pushToast('info', 'Opened official Zernio sign-in in your browser. Click Refresh accounts once approved.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const accounts = (accountsQ.data ?? []).filter(
    (a) => a.platform === 'instagram' || a.platform === 'tiktok'
  );
  const zernioConnected = Boolean(zernioQ.data?.connected);
  const lastVerified = zernioQ.data?.lastSyncedAt ?? null;

  return (
    <div className="space-y-4" onClick={() => openMenuId && setOpenMenuId(null)}>
      <GroupedList>
        {accounts.map((acc) => {
          const meta = PLATFORM_META[acc.platform] ?? { title: acc.platform };
          const isZernio = acc.externalProvider === 'zernio';
          const health = getHealthDisplay(acc);
          const isConnectedOrConfigured = acc.status !== 'not_configured';
          const isComingSoon = Boolean(meta.comingSoon) && !isConnectedOrConfigured;
          const menuOpen = openMenuId === acc.id;
          const profileUrl =
            acc.username && meta.profileUrl ? meta.profileUrl(acc.username) : null;

          const primaryIssue = acc.healthDetails?.issues?.[0] ?? null;
          const primaryRec = acc.healthDetails?.recommendations?.[0] ?? null;

          return (
            <div key={acc.id} className="px-5 py-4 space-y-2.5">
              <div className="flex items-center justify-between gap-4">
                {/* Avatar + Platform + Username + Status */}
                <div className="flex min-w-0 items-center gap-3.5">
                  <SocialAvatar
                    src={acc.profilePictureUrl}
                    platform={acc.platform}
                    alt={acc.username || meta.title}
                  />
                  <div className="min-w-0">
                    <div className="text-[15px] font-semibold text-[var(--text-primary)] leading-tight">
                      {meta.title}
                    </div>
                    {acc.username ? (
                      <div className="mt-0.5 text-[13.5px] text-[var(--text-secondary)] truncate">
                        @{acc.username}
                      </div>
                    ) : null}
                    <div className="mt-1 flex items-center gap-1.5 text-[13px]">
                      <StatusDot tone={health.tone} />
                      <span
                        className={cn(
                          'truncate',
                          health.tone === 'success'
                            ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                            : health.tone === 'warning'
                              ? 'text-amber-600 dark:text-amber-300 font-medium'
                              : health.tone === 'danger'
                                ? 'text-red-500 dark:text-red-400 font-medium'
                                : 'text-[var(--text-muted)]'
                        )}
                      >
                        {health.label}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Right-side Controls */}
                {isComingSoon ? (
                  <span className="text-[13px] text-[var(--text-muted)] shrink-0">
                    Coming soon
                  </span>
                ) : (
                  <div
                    className="relative flex items-center gap-2 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {/* Only show prominent Reconnect when user intervention is genuinely required */}
                    {isZernio && health.needsManualAction && (
                      <Button
                        size="sm"
                        variant="default"
                        disabled={reconnectZernioMut.isPending}
                        onClick={() => reconnectZernioMut.mutate(acc)}
                      >
                        Reconnect
                      </Button>
                    )}

                    <Button
                      size="sm"
                      variant="pill"
                      onClick={() => {
                        setOpenMenuId(null);
                        setManaging(acc);
                        setUsername(acc.username ?? '');
                        setDisplayName(acc.displayName ?? '');
                      }}
                    >
                      {isConnectedOrConfigured ? 'Manage' : 'Connect'}
                    </Button>

                    {isConnectedOrConfigured && (
                      <Button
                        size="icon"
                        variant="ghost"
                        title="Account actions"
                        onClick={() => setOpenMenuId(menuOpen ? null : acc.id)}
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </Button>
                    )}

                    {menuOpen && (
                      <div className="absolute right-0 top-10 z-30 w-52 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 shadow-xl">
                        {isZernio && (
                          <button
                            type="button"
                            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                            onClick={() => {
                              setOpenMenuId(null);
                              refreshZernioMut.mutate();
                            }}
                          >
                            <RefreshCw className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                            Refresh account
                          </button>
                        )}
                        {profileUrl && (
                          <button
                            type="button"
                            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                            onClick={() => {
                              setOpenMenuId(null);
                              void getApi().window.openExternal(profileUrl);
                            }}
                          >
                            <ExternalLink className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                            View profile
                          </button>
                        )}
                        <button
                          type="button"
                          className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                          onClick={() => {
                            setOpenMenuId(null);
                            setManaging(acc);
                          }}
                        >
                          <Shield className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                          View permissions
                        </button>
                        <button
                          type="button"
                          className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                          onClick={() => {
                            setOpenMenuId(null);
                            setManaging(acc);
                          }}
                        >
                          <Info className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                          Connection details
                        </button>
                        {isZernio && (
                          <button
                            type="button"
                            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                            onClick={() => reconnectZernioMut.mutate(acc)}
                          >
                            <RefreshCw className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                            Reconnect
                          </button>
                        )}
                        <div className="my-1 border-t border-[var(--border-subtle)]" />
                        <button
                          type="button"
                          className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] text-red-500 dark:text-red-400 hover:bg-[var(--bg-hover)] cursor-pointer"
                          onClick={() => disconnectMut.mutate(acc.id)}
                        >
                          <LogOut className="h-3.5 w-3.5" />
                          Disconnect
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Show actual Zernio issue/recommendation ONLY when a genuine warning/problem exists */}
              {health.needsManualAction && (primaryIssue || primaryRec) && (
                <div className="ml-[54px] rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-[12.5px] text-amber-700 dark:text-amber-200 space-y-0.5">
                  {primaryIssue && <div>{primaryIssue}</div>}
                  {primaryRec && <div className="text-[var(--text-secondary)]">{primaryRec}</div>}
                </div>
              )}
            </div>
          );
        })}
      </GroupedList>

      {/* Clean Single Subtle Footer (matching design mockup) */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-1 pt-0.5 text-[13px] text-[var(--text-muted)]">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-4.5 w-4.5 items-center justify-center rounded-full bg-orange-500/15 text-orange-500">
            <ShieldCheck className="h-3.5 w-3.5" />
          </span>
          <span>
            Connections powered by{' '}
            <button
              type="button"
              onClick={() => setRoute('integrations')}
              className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline cursor-pointer"
            >
              Zernio
            </button>
            {lastVerified ? ` · Verified ${formatRelativeTime(lastVerified)}` : ''}
          </span>
        </div>

        {zernioConnected ? (
          <button
            type="button"
            disabled={refreshZernioMut.isPending}
            onClick={() => {
              refreshZernioMut.mutate();
              pushToast('info', 'Refreshing account health from Zernio...');
            }}
            className="inline-flex items-center gap-1.5 text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', refreshZernioMut.isPending && 'animate-spin')} />
            Refresh accounts
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setRoute('integrations')}
            className="text-[13px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
          >
            Connect Zernio in Apps & Tools →
          </button>
        )}
      </div>

      {/* Account Management, Permissions & Connection Details Modal */}
      <Modal
        open={Boolean(managing)}
        onOpenChange={(o) => !o && setManaging(null)}
        title={
          managing
            ? `${PLATFORM_META[managing.platform]?.title ?? managing.platform}${
                managing.username ? ` · @${managing.username}` : ''
              }`
            : ''
        }
        description={
          managing?.externalProvider === 'zernio'
            ? 'Verified account health, granted capabilities, and connection controls.'
            : 'Connect through Zernio in Apps & Tools, or save your handle below.'
        }
      >
        {managing?.externalProvider === 'zernio' ? (
          <div className="space-y-4">
            {/* Connection Health Summary */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3.5 space-y-2 text-[13px]">
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-secondary)]">Status</span>
                <Badge tone={getHealthDisplay(managing).tone}>
                  {getHealthDisplay(managing).label}
                </Badge>
              </div>
              {managing.lastVerifiedAt && (
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)]">Last verified</span>
                  <span className="text-[var(--text-primary)]">
                    {formatRelativeTime(managing.lastVerifiedAt)}
                  </span>
                </div>
              )}
              {managing.healthDetails?.tokenValid !== null &&
                managing.healthDetails?.tokenValid !== undefined && (
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--text-secondary)]">OAuth token</span>
                    <span className="text-[var(--text-primary)]">
                      {managing.healthDetails.tokenValid ? 'Valid' : 'Invalid / Expired'}
                      {managing.healthDetails.needsRefresh ? ' (Refresh needed)' : ''}
                    </span>
                  </div>
                )}
              {managing.authExpiresAt && (
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)]">Access token window</span>
                  <span className="text-[var(--text-primary)]">
                    {new Date(managing.authExpiresAt).toLocaleString()}
                  </span>
                </div>
              )}
            </div>

            {/* Verified Capabilities */}
            <div className="space-y-2">
              <div className="text-[13px] font-medium text-[var(--text-primary)]">
                Account capabilities
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] divide-y divide-[var(--border-subtle)]">
                {managing.supportedOperations.map((op, i) => (
                  <div key={i} className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-[13px]">
                    <div>
                      <div className="font-medium text-[var(--text-primary)]">{op.operation}</div>
                      <div className="text-[12px] text-[var(--text-muted)]">{op.note}</div>
                    </div>
                    {op.support === 'supported' ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500 mt-0.5" />
                    ) : (
                      <XCircle className="h-4 w-4 shrink-0 text-[var(--text-muted)] mt-0.5" />
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Granted Scopes */}
            {managing.grantedPermissions.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[13px] font-medium text-[var(--text-primary)]">
                  Granted permissions
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {managing.grantedPermissions.map((perm) => (
                    <Badge key={perm} tone="neutral">
                      {perm}
                    </Badge>
                  ))}
                </div>
              </div>
            )}

            {/* Issues / Recommendations if present */}
            {((managing.healthDetails?.issues?.length ?? 0) > 0 ||
              (managing.healthDetails?.recommendations?.length ?? 0) > 0) && (
              <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-3.5 text-[12.5px] space-y-1">
                {managing.healthDetails?.issues.map((iss, idx) => (
                  <div key={`i-${idx}`} className="font-medium text-amber-700 dark:text-amber-200">
                    {iss}
                  </div>
                ))}
                {managing.healthDetails?.recommendations.map((rec, idx) => (
                  <div key={`r-${idx}`} className="text-[var(--text-secondary)]">
                    {rec}
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <Button
                type="button"
                variant="dangerOutline"
                size="sm"
                onClick={() => disconnectMut.mutate(managing.id)}
              >
                Disconnect
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={reconnectZernioMut.isPending}
                  onClick={() => reconnectZernioMut.mutate(managing)}
                >
                  Reconnect
                </Button>
                <Button type="button" variant="default" size="sm" onClick={() => setManaging(null)}>
                  Done
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              saveManualMut.mutate();
            }}
          >
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium text-[var(--text-primary)]">
                Your username
              </label>
              <Input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="@yourstudio"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium text-[var(--text-primary)]">
                Display name (optional)
              </label>
              <Input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Your Studio"
              />
            </div>
            <div className="rounded-xl bg-[var(--bg-elevated)] p-3.5 text-[13px] text-[var(--text-secondary)]">
              Tip: Connect Zernio in{' '}
              <button
                type="button"
                className="font-medium text-[var(--accent)] hover:underline cursor-pointer"
                onClick={() => {
                  setManaging(null);
                  setRoute('integrations');
                }}
              >
                Apps & Tools
              </button>{' '}
              to sync your Instagram and TikTok accounts automatically via official OAuth.
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => setManaging(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="default" disabled={saveManualMut.isPending}>
                Save account
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
