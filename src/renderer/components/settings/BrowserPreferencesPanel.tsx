import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ExternalLink, Globe, RefreshCw, ShieldCheck } from 'lucide-react';
import type { BrowserPreferenceChannel } from '@shared/types';
import { getApi } from '@renderer/lib/api';
import { cn } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import { ProviderGlyph } from '@renderer/components/ui/brand-icons';
import { Badge, Button, Card, Input, StatusDot } from '@renderer/components/ui/primitives';

export function BrowserPreferencesPanel() {
  const qc = useQueryClient();
  const { pushToast } = useUIStore();

  const settingsQ = useQuery({
    queryKey: ['settings'],
    queryFn: () => getApi().settings.get(),
  });

  const browsersQ = useQuery({
    queryKey: ['detected-browsers'],
    queryFn: () => getApi().browserConnections.detectBrowsers(),
  });

  const connsQ = useQuery({
    queryKey: ['browser-connections'],
    queryFn: () => getApi().browserConnections.list(),
    refetchInterval: 8000,
  });

  const [bravePath, setBravePath] = useState('');

  useEffect(() => {
    setBravePath(settingsQ.data?.braveExecutablePath ?? '');
  }, [settingsQ.data?.braveExecutablePath]);

  const updateSettingsMut = useMutation({
    mutationFn: (patch: { browserPreference?: BrowserPreferenceChannel; braveExecutablePath?: string | null }) =>
      getApi().settings.update(patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['settings'] });
      void qc.invalidateQueries({ queryKey: ['detected-browsers'] });
      pushToast('success', 'Browser preference saved. SocialScout will use it on the next browser launch.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const openVerifyMut = useMutation({
    mutationFn: (platform: 'instagram' | 'tiktok') => getApi().browserConnections.openForVerification(platform),
    onSuccess: (_res, platform) => {
      pushToast(
        'info',
        `Opened ${platform === 'tiktok' ? 'TikTok' : 'Instagram'} browser window. Complete verification manually, then click Verify & Resume.`
      );
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const verifyResumeMut = useMutation({
    mutationFn: (platform: 'instagram' | 'tiktok') => getApi().browserConnections.verifyAndResume(platform),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['browser-connections'] });
      void qc.invalidateQueries({ queryKey: ['relationship-queue'] });
      pushToast(res.resumed ? 'success' : 'info', res.message);
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const currentPref: BrowserPreferenceChannel = settingsQ.data?.browserPreference ?? 'auto';
  const detected = browsersQ.data ?? [];
  const connections = connsQ.data ?? [];

  return (
    <div className="space-y-4">
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-[var(--accent)]" />
              <h3 className="text-[15.5px] font-semibold text-[var(--text-primary)]">Browser Preferences</h3>
            </div>
            <p className="text-[13px] text-[var(--text-muted)]">
              Choose which Chromium-based browser runtime SocialScout uses for assisted social workflows and website auditing. Officially supported Playwright channels are the default.
            </p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            disabled={browsersQ.isFetching}
            onClick={() => void browsersQ.refetch()}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', browsersQ.isFetching && 'animate-spin')} />
            Re-scan Installed
          </Button>
        </div>

        <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3.5 py-2.5 text-[12.5px] text-[var(--text-secondary)] flex items-start gap-2.5">
          <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
          <span>
            SocialScout always runs in isolated persistent profile directories under <code className="text-[11.5px]">E:\SocialScoutData\browser-profiles</code>. It never opens, reads, or modifies your ordinary personal browser profile.
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Auto / Default */}
          <button
            type="button"
            data-browser-pref="auto"
            onClick={() => updateSettingsMut.mutate({ browserPreference: 'auto' })}
            className={cn(
              'text-left rounded-xl border p-3.5 transition-colors cursor-pointer space-y-1.5',
              currentPref === 'auto'
                ? 'border-[var(--accent)] bg-[var(--accent)]/10'
                : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 hover:border-[var(--border-default)]'
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                Automatic (Recommended)
              </span>
              <Badge tone={currentPref === 'auto' ? 'info' : 'success'}>
                {currentPref === 'auto' ? 'Selected' : 'Official Default'}
              </Badge>
            </div>
            <p className="text-[12px] text-[var(--text-muted)] leading-relaxed">
              Automatically selects Microsoft Edge, Google Chrome, or bundled Playwright Chromium in priority order.
            </p>
          </button>

          {detected.map((opt) => {
            const isSelected = currentPref === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                data-browser-pref={opt.id}
                disabled={!opt.available && opt.id !== 'brave'}
                onClick={() => {
                  if (!opt.available) {
                    pushToast('info', `${opt.name} executable was not detected on this PC.`);
                    return;
                  }
                  updateSettingsMut.mutate({ browserPreference: opt.id });
                }}
                className={cn(
                  'text-left rounded-xl border p-3.5 transition-colors space-y-1.5',
                  opt.available ? 'cursor-pointer' : 'opacity-65 cursor-not-allowed',
                  isSelected
                    ? 'border-[var(--accent)] bg-[var(--accent)]/10'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 hover:border-[var(--border-default)]'
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                      {opt.name}
                    </span>
                    {opt.officialSupport ? (
                      <Badge tone="neutral">Official</Badge>
                    ) : (
                      <Badge tone="warning">Optional</Badge>
                    )}
                  </div>
                  <Badge tone={isSelected ? 'info' : opt.available ? 'success' : 'neutral'}>
                    {isSelected ? 'Selected' : opt.available ? 'Available' : 'Not Installed'}
                  </Badge>
                </div>
                <p className="text-[12px] text-[var(--text-muted)] leading-relaxed">{opt.note}</p>
                {opt.executablePath && (
                  <div className="text-[11px] font-mono text-[var(--text-muted)] truncate" title={opt.executablePath}>
                    {opt.executablePath}
                  </div>
                )}
              </button>
            );
          })}
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/25 p-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-[12.5px] font-medium text-[var(--text-secondary)]">
              Optional Custom Brave Executable Path (only needed if installed outside Program Files)
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="flex-1 min-w-[240px]"
              placeholder="C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe"
              value={bravePath}
              onChange={(e) => setBravePath(e.target.value)}
            />
            <Button
              size="sm"
              variant="secondary"
              disabled={updateSettingsMut.isPending}
              onClick={() =>
                updateSettingsMut.mutate({
                  braveExecutablePath: bravePath.trim() ? bravePath.trim() : null,
                })
              }
            >
              Validate & Save Path
            </Button>
          </div>
          <p className="text-[11.5px] text-[var(--text-muted)]">
            Note: Choosing Brave or another browser does not bypass or prevent TikTok or Instagram verification challenges. If a platform requests verification, SocialScout pauses that platform cleanly so you can complete it yourself.
          </p>
        </div>
      </Card>

      {/* Isolated Persistent Browser Profiles Status */}
      <Card className="p-5 space-y-3">
        <div>
          <h4 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
            Isolated Persistent Social Sessions
          </h4>
          <p className="text-[12.5px] text-[var(--text-muted)]">
            Instagram, TikTok, public website investigations, and the Electron desktop app each stay in strictly isolated directories.
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {connections.map((conn) => {
            const needsVerify = conn.verificationState === 'verification_required';
            return (
              <div
                key={conn.platform}
                className={cn(
                  'rounded-xl border p-3.5 space-y-2.5',
                  needsVerify
                    ? 'border-amber-500/40 bg-amber-500/5'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]/25'
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ProviderGlyph provider={conn.platform} className="h-4 w-4" />
                    <span className="text-[13.5px] font-semibold capitalize text-[var(--text-primary)]">
                      {conn.platform}
                    </span>
                    {conn.accountUsername && (
                      <span className="text-[12px] text-[var(--text-muted)]">@{conn.accountUsername}</span>
                    )}
                  </div>
                  <Badge
                    tone={
                      needsVerify
                        ? 'warning'
                        : conn.status === 'connected'
                          ? 'success'
                          : conn.status === 'expired'
                            ? 'warning'
                            : 'neutral'
                    }
                  >
                    <StatusDot
                      tone={
                        needsVerify
                          ? 'warning'
                          : conn.status === 'connected'
                            ? 'success'
                            : 'neutral'
                      }
                    />
                    <span className="ml-1.5">
                      {needsVerify
                        ? 'Verification Required'
                        : conn.status === 'connected'
                          ? 'Session Preserved'
                          : conn.status}
                    </span>
                  </Badge>
                </div>

                <div className="text-[11.5px] text-[var(--text-muted)] space-y-0.5">
                  <div className="truncate font-mono" title={conn.profileDir}>
                    Profile: {conn.profileDir}
                  </div>
                  <div>
                    Runtime: {conn.browserChannel ?? 'Auto'} · Profile on disk:{' '}
                    {conn.profileExistsOnDisk ? 'Preserved' : 'Not initialized'}
                  </div>
                </div>

                {needsVerify && (
                  <div className="space-y-2 pt-1">
                    <div className="flex items-start gap-1.5 text-[12px] text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span>{conn.verificationReason || `${conn.platform} verification required.`}</span>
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
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}
