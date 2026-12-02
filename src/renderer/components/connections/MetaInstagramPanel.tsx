import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  MoreHorizontal,
  RefreshCw,
  Unlink,
  AlertCircle,
  ExternalLink,
} from 'lucide-react';
import { getApi } from '@renderer/lib/api';
import { useUIStore } from '@renderer/stores/ui-store';
import { ProviderGlyph } from '@renderer/components/ui/brand-icons';
import { Button, Card } from '@renderer/components/ui/primitives';

export function MetaInstagramPanel() {
  const qc = useQueryClient();
  const { pushToast } = useUIStore();
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [confirmDisconnectId, setConfirmDisconnectId] = useState<string | null>(null);
  const [brokenAvatarIds, setBrokenAvatarIds] = useState<Record<string, boolean>>({});

  const metaQ = useQuery({
    queryKey: ['meta-instagram-status'],
    queryFn: () => getApi().metaInstagram.getStatus(),
    refetchInterval: 15_000,
  });

  const startOAuthMut = useMutation({
    mutationFn: () => getApi().metaInstagram.startOAuth(),
    onSuccess: () => {
      pushToast('info', 'Continue in your browser to connect your Instagram account.');
    },
    onError: () => {
      pushToast('error', 'Unable to start Instagram connection. Try again.');
    },
  });

  const selectAccountMut = useMutation({
    mutationFn: (input: { selectionId: string; instagramAccountId: string }) =>
      getApi().metaInstagram.completeAccountSelection(input),
    onSuccess: (acc) => {
      void qc.invalidateQueries({ queryKey: ['meta-instagram-status'] });
      pushToast('success', `Connected @${acc.username ?? acc.instagramAccountId}.`);
    },
    onError: () => {
      pushToast('error', 'Unable to complete Instagram connection. Try again.');
    },
  });

  const verifyMut = useMutation({
    mutationFn: (instagramAccountId: string) => getApi().metaInstagram.verifyConnection(instagramAccountId),
    onSuccess: (acc) => {
      void qc.invalidateQueries({ queryKey: ['meta-instagram-status'] });
      setMenuOpenId(null);
      if (acc.status === 'connected') {
        pushToast('success', `@${acc.username ?? acc.instagramAccountId} is connected and healthy.`);
      } else {
        pushToast('info', 'Your Instagram account needs to be reconnected.');
      }
    },
    onError: () => {
      pushToast('error', 'Unable to verify Instagram connection. Try again.');
    },
  });

  const inboxDiagnostics = useMutation({
    mutationFn: async (instagramAccountId: string) => {
      const api = getApi().metaInstagram;
      const [upstream, settings] = await Promise.all([
        api.inspectUpstream(instagramAccountId),
        api.getSettings(),
      ]);
      return {
        conversations: upstream.conversationsError ?? `${upstream.conversationsFound} returned by Meta`,
        appWebhook: upstream.appSubscriptionsError ?? (
          upstream.appSubscriptions.some((subscription) =>
            subscription.object === 'instagram' && subscription.active &&
            subscription.callbackUrl === settings.webhookCallbackUrl && subscription.fields.includes('messages')
          ) ? 'Active on this callback for messages' : 'No active messages subscription on this callback'
        ),
        accountWebhook: upstream.accountSubscriptionsError ?? (
          upstream.accountSubscribedApps.some((app) => app.id === settings.appId && app.fields.includes('messages'))
            ? 'Subscribed to messages' : 'Messages subscription missing for this app'
        ),
        lastWebhook: settings.lastWebhookReceivedAt
          ? new Date(settings.lastWebhookReceivedAt).toLocaleString()
          : 'None recorded',
        localServer: settings.localServerRunning ? `Listening on port ${settings.localServerPort}` : 'Stopped',
      };
    },
  });

  const disconnectMut = useMutation({
    mutationFn: (instagramAccountId: string) =>
      getApi().metaInstagram.disconnectAccount({ instagramAccountId, deleteLocalData: false }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['meta-instagram-status'] });
      void qc.invalidateQueries({ queryKey: ['inbox-conversations'] });
      setMenuOpenId(null);
      setConfirmDisconnectId(null);
      pushToast('info', 'Instagram account disconnected.');
    },
    onError: () => {
      pushToast('error', 'Unable to disconnect account. Try again.');
    },
  });

  const status = metaQ.data;
  const setupRequired = status?.setupRequired ?? false;
  const accounts = status?.connectedAccounts ?? [];
  const pendingSelection = status?.pendingSelection ?? null;

  return (
    <div className="space-y-4">
      {/* Multi-Account Selector (only when >1 professional account authorized) */}
      {pendingSelection && (
        <Card className="p-5 space-y-3">
          <div className="text-[14px] font-semibold text-[var(--text-primary)]">
            Choose an Instagram account
          </div>
          <div className="space-y-2">
            {pendingSelection.accounts.map((cand) => (
              <div
                key={cand.instagramAccountId}
                className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                    <ProviderGlyph provider="instagram" className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                      {cand.displayName || 'Instagram'}
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)] truncate">
                      @{cand.username ?? cand.instagramAccountId}
                    </div>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="default"
                  disabled={selectAccountMut.isPending}
                  onClick={() =>
                    selectAccountMut.mutate({
                      selectionId: pendingSelection.selectionId,
                      instagramAccountId: cand.instagramAccountId,
                    })
                  }
                >
                  Select
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Primary Clean Account Card */}
      <Card className="divide-y divide-[var(--border-subtle)] overflow-visible">
        {accounts.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-4 p-5">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                <ProviderGlyph provider="instagram" className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <div className="text-[14.5px] font-semibold text-[var(--text-primary)]">Instagram</div>
                <div className="text-[12.5px] text-[var(--text-muted)] mt-0.5">
                  {setupRequired
                    ? 'Instagram connection is currently unavailable.'
                    : 'Not connected'}
                </div>
              </div>
            </div>

            <Button
              size="sm"
              variant="default"
              disabled={setupRequired || startOAuthMut.isPending}
              onClick={() => startOAuthMut.mutate()}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Connect Instagram
            </Button>
          </div>
        ) : (
          accounts.map((acc) => {
            const isConnected = acc.status === 'connected';
            const needsReconnect =
              acc.status === 'expired' ||
              acc.status === 'revoked' ||
              acc.status === 'paused' ||
              acc.status === 'missing_permissions';
            const isMenuOpen = menuOpenId === acc.instagramAccountId;
            const isConfirmingDisconnect = confirmDisconnectId === acc.instagramAccountId;
            const showDiagnostics = inboxDiagnostics.variables === acc.instagramAccountId;

            return (
              <div key={acc.id} className="p-5 space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5 min-w-0">
                    {acc.profilePictureUrl && !brokenAvatarIds[acc.id] ? (
                      <img
                        src={acc.profilePictureUrl}
                        alt={acc.username || 'Instagram'}
                        onError={() => setBrokenAvatarIds((prev) => ({ ...prev, [acc.id]: true }))}
                        className="h-11 w-11 shrink-0 rounded-xl object-cover border border-[var(--border-subtle)]"
                      />
                    ) : (
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                        <ProviderGlyph provider="instagram" className="h-6 w-6" />
                      </div>
                    )}

                    <div className="min-w-0">
                      <div className="text-[14.5px] font-semibold text-[var(--text-primary)] truncate">
                        {acc.displayName || 'Instagram'}
                      </div>
                      <div className="text-[13px] text-[var(--text-secondary)] truncate">
                        @{acc.username ?? acc.instagramAccountId}
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-[12px]">
                        {isConnected ? (
                          <>
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                            <span className="text-[var(--text-muted)]">Connected</span>
                          </>
                        ) : (
                          <>
                            <AlertCircle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                            <span className="text-amber-300">
                              Your account needs to be authorized again.
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="relative flex items-center gap-1.5 shrink-0">
                    {needsReconnect ? (
                      <Button
                        size="sm"
                        variant="default"
                        disabled={setupRequired || startOAuthMut.isPending}
                        onClick={() => startOAuthMut.mutate()}
                      >
                        Reconnect
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setMenuOpenId(isMenuOpen ? null : acc.instagramAccountId)}
                      >
                        Manage
                      </Button>
                    )}

                    <button
                      type="button"
                      aria-label="Account options"
                      onClick={() => setMenuOpenId(isMenuOpen ? null : acc.instagramAccountId)}
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>

                    {isMenuOpen && (
                      <div className="absolute right-0 top-10 z-30 w-48 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1.5 shadow-xl">
                        <button
                          type="button"
                          disabled={verifyMut.isPending}
                          onClick={() => verifyMut.mutate(acc.instagramAccountId)}
                          className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <RefreshCw className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                          Refresh status
                        </button>
                        <button
                          type="button"
                          disabled={!isConnected || inboxDiagnostics.isPending}
                          onClick={() => {
                            setMenuOpenId(null);
                            inboxDiagnostics.mutate(acc.instagramAccountId);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                        >
                          <AlertCircle className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                          Inbox diagnostics
                        </button>
                        <button
                          type="button"
                          disabled={setupRequired || startOAuthMut.isPending}
                          onClick={() => {
                            setMenuOpenId(null);
                            startOAuthMut.mutate();
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <ExternalLink className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                          Reconnect account
                        </button>
                        <div className="my-1 border-t border-[var(--border-subtle)]" />
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpenId(null);
                            setConfirmDisconnectId(acc.instagramAccountId);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[12.5px] text-rose-400 hover:bg-rose-500/10"
                        >
                          <Unlink className="h-3.5 w-3.5" />
                          Disconnect
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {showDiagnostics && (
                  <div role="status" className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-[12.5px]">
                    <div className="font-medium text-[var(--text-primary)]">Inbox diagnostics</div>
                    {inboxDiagnostics.isPending && <p>Checking Meta subscriptions and conversations…</p>}
                    {inboxDiagnostics.isError && <p>Unable to run Inbox diagnostics.</p>}
                    {inboxDiagnostics.data && (
                      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 break-words">
                        <dt>DM conversations</dt><dd>{inboxDiagnostics.data.conversations}</dd>
                        <dt>App webhook</dt><dd>{inboxDiagnostics.data.appWebhook}</dd>
                        <dt>Account webhook</dt><dd>{inboxDiagnostics.data.accountWebhook}</dd>
                        <dt>Last app webhook</dt><dd>{inboxDiagnostics.data.lastWebhook}</dd>
                        <dt>Local server</dt><dd>{inboxDiagnostics.data.localServer}</dd>
                      </dl>
                    )}
                  </div>
                )}

                {isConfirmingDisconnect && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-[12.5px]">
                    <span className="text-[var(--text-primary)]">
                      Disconnect @{acc.username ?? acc.instagramAccountId}? Your conversation history will be kept.
                    </span>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmDisconnectId(null)}
                      >
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={disconnectMut.isPending}
                        onClick={() => disconnectMut.mutate(acc.instagramAccountId)}
                      >
                        Disconnect
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </Card>
    </div>
  );
}
