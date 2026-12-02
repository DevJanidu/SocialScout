import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ExternalLink, Globe, LogIn, RefreshCw, ShieldCheck, Unlink } from 'lucide-react';
import type { BrowserPlatform } from '@core/social/browser-connection-service';
import { getApi } from '@renderer/lib/api';
import { useUIStore } from '@renderer/stores/ui-store';
import { ProviderGlyph } from '@renderer/components/ui/brand-icons';
import { Badge, Button, StatusDot, type BadgeTone } from '@renderer/components/ui/primitives';

function statusBadge(status: string): { label: string; tone: BadgeTone } {
  if (status === 'connected') return { label: 'Connected', tone: 'success' };
  if (status === 'connecting') return { label: 'Waiting for login...', tone: 'info' };
  if (status === 'expired') return { label: 'Session Expired', tone: 'warning' };
  if (status === 'error') return { label: 'Error', tone: 'danger' };
  return { label: 'Not Connected', tone: 'neutral' };
}

export function BrowserConnectionsPanel() {
  const qc = useQueryClient();
  const { pushToast } = useUIStore();

  const connsQ = useQuery({
    queryKey: ['browser-connections'],
    queryFn: () => getApi().browserConnections.list(),
    refetchInterval: 5000,
  });

  const connectMut = useMutation({
    mutationFn: (platform: BrowserPlatform) => getApi().browserConnections.connect(platform),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['browser-connections'] });
      if (res.status === 'connected') {
        pushToast('success', `${res.platform === 'instagram' ? 'Instagram' : 'TikTok'} browser session connected!`);
      } else if (res.lastError) {
        pushToast('info', res.lastError);
      }
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const verifyMut = useMutation({
    mutationFn: (platform: BrowserPlatform) => getApi().browserConnections.verify(platform),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['browser-connections'] });
      pushToast(
        res.status === 'connected' ? 'success' : 'info',
        res.status === 'connected' ? 'Browser session verified.' : res.lastError || 'Session expired.'
      );
    },
  });

  const disconnectMut = useMutation({
    mutationFn: (platform: BrowserPlatform) => getApi().browserConnections.disconnect(platform),
    onSuccess: (_res, platform) => {
      void qc.invalidateQueries({ queryKey: ['browser-connections'] });
      pushToast('info', `Disconnected ${platform} browser profile and cleared local session.`);
    },
  });

  const openVerifyMut = useMutation({
    mutationFn: (platform: BrowserPlatform) => getApi().browserConnections.openForVerification(platform),
    onSuccess: (_res, platform) => {
      pushToast(
        'info',
        `Opened ${platform === 'tiktok' ? 'TikTok' : 'Instagram'} browser window. Complete verification manually, then click Verify & Resume.`
      );
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const verifyResumeMut = useMutation({
    mutationFn: (platform: BrowserPlatform) => getApi().browserConnections.verifyAndResume(platform),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['browser-connections'] });
      void qc.invalidateQueries({ queryKey: ['relationship-queue'] });
      pushToast(res.resumed ? 'success' : 'info', res.message);
    },
    onError: (err) => pushToast('error', String(err)),
  });

  // Instagram Playwright automation has been removed (Instagram uses Meta Official API + manual browser opening).
  // Keep TikTok browser session intact.
  const rows = (connsQ.data ?? []).filter((c) => c.platform === 'tiktok');

  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-[var(--accent)]" />
            <h3 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
              Browser Account Connections (Assisted Engagement)
            </h3>
          </div>
          <p className="text-[13px] text-[var(--text-secondary)]">
            Authenticate directly on official Instagram and TikTok login pages in an isolated local browser profile. Passwords are never entered into SocialScout, and cookies/tokens are never shared with AI providers.
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-3 py-1 text-[11.5px] text-emerald-400">
          <ShieldCheck className="h-3.5 w-3.5" />
          <span>Isolated from website auditing</span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {rows.map((conn) => {
          const badge = statusBadge(conn.status);
          const isBusy =
            (connectMut.isPending && connectMut.variables === conn.platform) ||
            (verifyMut.isPending && verifyMut.variables === conn.platform);
          const title = conn.platform === 'instagram' ? 'Instagram Browser Session' : 'TikTok Browser Session';

          return (
            <div
              key={conn.platform}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <ProviderGlyph provider={conn.platform} className="h-5 w-5" />
                  <div>
                    <div className="text-[14px] font-semibold text-[var(--text-primary)]">{title}</div>
                    <div className="text-[12px] text-[var(--text-muted)]">
                      {conn.accountUsername ? `@${conn.accountUsername}` : 'Separate persistent profile'}
                    </div>
                  </div>
                </div>
                <Badge tone={badge.tone}>
                  <StatusDot tone={badge.tone} />
                  <span className="ml-1.5">{badge.label}</span>
                </Badge>
              </div>

              {conn.verificationState === 'verification_required' && (
                <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 space-y-2">
                  <div className="flex items-start gap-1.5 text-[12px] text-amber-300">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span>
                      {conn.platform === 'tiktok' ? 'TikTok verification required.' : 'Instagram verification required.'}{' '}
                      {conn.verificationReason ?? ''}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="default"
                      disabled={openVerifyMut.isPending}
                      onClick={() => openVerifyMut.mutate(conn.platform)}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open Browser to Verify
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={verifyResumeMut.isPending}
                      onClick={() => verifyResumeMut.mutate(conn.platform)}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Verify & Resume
                    </Button>
                  </div>
                </div>
              )}

              {conn.lastError && conn.verificationState !== 'verification_required' && (
                <div className="text-[12px] text-amber-400">{conn.lastError}</div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button
                  size="sm"
                  variant={conn.status === 'connected' ? 'secondary' : 'default'}
                  disabled={isBusy}
                  onClick={() => connectMut.mutate(conn.platform)}
                >
                  <LogIn className="h-3.5 w-3.5" />
                  {conn.status === 'connected'
                    ? 'Reconnect'
                    : conn.platform === 'instagram'
                      ? 'Connect Instagram'
                      : 'Connect TikTok'}
                </Button>

                {conn.status !== 'not_connected' && (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={isBusy}
                      onClick={() => verifyMut.mutate(conn.platform)}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Verify
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={disconnectMut.isPending}
                      onClick={() => disconnectMut.mutate(conn.platform)}
                    >
                      <Unlink className="h-3.5 w-3.5" />
                      Disconnect
                    </Button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
