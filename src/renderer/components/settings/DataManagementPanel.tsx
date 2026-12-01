import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Database, HardDriveDownload, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import type { SelectiveDataCategory } from '@core/database/data-management-service';
import { getApi } from '@renderer/lib/api';
import { useUIStore } from '@renderer/stores/ui-store';
import { Badge, Button, Card, Input, Modal, Select } from '@renderer/components/ui/primitives';

const SELECTIVE_OPTIONS: Array<{
  id: SelectiveDataCategory;
  label: string;
  description: string;
  countKey: 'businessesCount' | 'engagementItemsCount' | 'conversationsCount' | 'workSessionsCount' | 'messagesCount' | 'screenshotsCount' | 'logsCount';
}> = [
  { id: 'businesses_and_leads', label: 'Discovered businesses & leads', description: 'Businesses, leads, website audits, and social profiles', countKey: 'businessesCount' },
  { id: 'engagement', label: 'Engagement & relationship history', description: 'Prepared queues, drafts, social posts, and relationship pipeline', countKey: 'engagementItemsCount' },
  { id: 'inbox', label: 'Local inbox history', description: 'Locally cached conversations, messages, comments, and pending replies', countKey: 'conversationsCount' },
  { id: 'work_history', label: 'Work history & daily reports', description: 'Daily work sessions, reports, and completed task queues', countKey: 'workSessionsCount' },
  { id: 'ai_memory', label: 'AI conversation memory', description: 'Agent memory and saved per-conversation context summaries', countKey: 'messagesCount' },
  { id: 'screenshots_and_caches', label: 'Website screenshots & caches', description: 'Local screenshot PNGs plus Exa/Tavily & AI response caches', countKey: 'screenshotsCount' },
  { id: 'logs', label: 'System & activity logs', description: 'Diagnostic activity logs and reliability events', countKey: 'logsCount' },
];

export function DataManagementPanel() {
  const qc = useQueryClient();
  const { pushToast } = useUIStore();
  const [selectedCats, setSelectedCats] = useState<SelectiveDataCategory[]>([]);
  const [inboxMode, setInboxMode] = useState<'start_fresh' | 'reimport'>('start_fresh');
  const [clearModalOpen, setClearModalOpen] = useState(false);
  const [factoryModalOpen, setFactoryModalOpen] = useState(false);
  const [confirmPhrase, setConfirmPhrase] = useState('');

  const overviewQ = useQuery({
    queryKey: ['data-management-overview'],
    queryFn: () => getApi().dataManagement.getOverview(),
  });

  const invalidateAll = () => {
    void qc.invalidateQueries();
  };

  const backupMut = useMutation({
    mutationFn: () => getApi().dashboard.backupDb(),
    onSuccess: (res) => {
      void overviewQ.refetch();
      pushToast('success', `Backup saved: ${res.backupPath}`);
    },
    onError: (e: Error) => pushToast('error', e.message),
  });

  const cacheMut = useMutation({
    mutationFn: () => getApi().dataManagement.clearCaches(),
    onSuccess: (res) => {
      invalidateAll();
      pushToast('success', `Cleared ${res.deletedRows} cached entries and ${res.deletedFiles} screenshot files.`);
    },
    onError: (e: Error) => pushToast('error', e.message),
  });

  const selectiveMut = useMutation({
    mutationFn: () => getApi().dataManagement.deleteSelective(selectedCats, { inboxMode }),
    onSuccess: (res) => {
      setSelectedCats([]);
      invalidateAll();
      pushToast('success', `Cleared ${res.cleared.length} selected data category(ies). Connections preserved.`);
    },
    onError: (e: Error) => pushToast('error', e.message),
  });

  const clearWorkspaceMut = useMutation({
    mutationFn: () => getApi().dataManagement.clearWorkspace({ inboxMode }),
    onSuccess: () => {
      setClearModalOpen(false);
      invalidateAll();
      pushToast('success', 'Workspace operational data cleared. All API keys, accounts & browser sessions preserved.');
    },
    onError: (e: Error) => pushToast('error', e.message),
  });

  const factoryMut = useMutation({
    mutationFn: () => getApi().dataManagement.factoryReset(confirmPhrase),
    onSuccess: () => {
      setFactoryModalOpen(false);
      setConfirmPhrase('');
      invalidateAll();
      pushToast('info', 'Full Factory Reset completed. Reconnect your providers to start fresh.');
    },
    onError: (e: Error) => pushToast('error', e.message),
  });

  const ov = overviewQ.data;
  const toggleCat = (id: SelectiveDataCategory) => {
    setSelectedCats((prev) => (prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id]));
  };

  return (
    <div className="space-y-5">
      {/* Storage Overview */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Database className="h-5 w-5 text-[var(--accent)]" />
            <div>
              <h3 className="text-[15.5px] font-semibold text-[var(--text-primary)]">Workspace Storage & Backups</h3>
              <p className="text-[12.5px] text-[var(--text-muted)]">
                PostgreSQL database: <strong>{ov?.databaseSizePretty ?? '—'}</strong>
                {ov?.lastBackupName ? ` · Last backup: ${ov.lastBackupName}` : ' · No backup created yet'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" disabled={backupMut.isPending} onClick={() => backupMut.mutate()}>
              <HardDriveDownload className="h-3.5 w-3.5" />
              Backup Workspace
            </Button>
            <Button variant="secondary" size="sm" disabled={cacheMut.isPending} onClick={() => cacheMut.mutate()}>
              <RefreshCw className="h-3.5 w-3.5" />
              Clear Temporary Cache
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[12.5px]">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 p-3">
            <div className="text-[var(--text-muted)]">Businesses / Qualified</div>
            <div className="mt-1 text-[17px] font-semibold tabular-nums text-[var(--text-primary)]">
              {ov?.businessesCount ?? 0} / {ov?.qualifiedLeadsCount ?? 0}
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 p-3">
            <div className="text-[var(--text-muted)]">Inbox Conversations</div>
            <div className="mt-1 text-[17px] font-semibold tabular-nums text-[var(--text-primary)]">
              {ov?.conversationsCount ?? 0} <span className="text-[12px] font-normal text-[var(--text-muted)]">({ov?.messagesCount ?? 0} msgs)</span>
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 p-3">
            <div className="text-[var(--text-muted)]">Work Sessions</div>
            <div className="mt-1 text-[17px] font-semibold tabular-nums text-[var(--text-primary)]">
              {ov?.workSessionsCount ?? 0} <span className="text-[12px] font-normal text-[var(--text-muted)]">({ov?.reportsCount ?? 0} reports)</span>
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 p-3">
            <div className="text-[var(--text-muted)]">Screenshots & Cache</div>
            <div className="mt-1 text-[17px] font-semibold tabular-nums text-[var(--text-primary)]">
              {ov?.screenshotsSizeMb ?? 0} MB <span className="text-[12px] font-normal text-[var(--text-muted)]">({ov?.cacheRowsCount ?? 0} cached)</span>
            </div>
          </div>
        </div>
      </Card>

      {/* Selective Deletion */}
      <Card className="p-5 space-y-4">
        <div>
          <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">Selective Data Deletion</h3>
          <p className="text-[12.5px] text-[var(--text-muted)]">
            Choose specific categories to clear while keeping all API keys, social accounts, browser sessions, and campaigns intact.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {SELECTIVE_OPTIONS.map((opt) => {
            const checked = selectedCats.includes(opt.id);
            const count = ov ? ov[opt.countKey] : 0;
            return (
              <label
                key={opt.id}
                className="flex items-start gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/20 p-3 cursor-pointer hover:border-[var(--border-strong)]"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleCat(opt.id)}
                  className="mt-1 h-4 w-4 accent-[var(--accent)]"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium text-[var(--text-primary)]">{opt.label}</span>
                    <Badge tone="neutral">{count}</Badge>
                  </div>
                  <div className="text-[11.5px] text-[var(--text-muted)]">{opt.description}</div>
                </div>
              </label>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-2 text-[12.5px]">
            <span className="text-[var(--text-secondary)]">After clearing inbox:</span>
            <Select
              value={inboxMode}
              onChange={(e) => setInboxMode(e.target.value as 'start_fresh' | 'reimport')}
            >
              <option value="start_fresh">Start fresh from now (ignore old messages)</option>
              <option value="reimport">Re-import existing Zernio history</option>
            </Select>
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={selectedCats.length === 0 || selectiveMut.isPending}
            onClick={() => selectiveMut.mutate()}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear Selected ({selectedCats.length})
          </Button>
        </div>
      </Card>

      {/* Danger Zone — Clearly Separated from Ordinary Settings */}
      <Card className="p-5 border-[var(--danger)]/35 space-y-4">
        <div className="flex items-center gap-2 text-[var(--danger)]">
          <AlertTriangle className="h-4 w-4" />
          <h3 className="text-[15px] font-semibold">Workspace & Factory Reset</h3>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
          <div className="max-w-xl">
            <div className="text-[13.5px] font-medium text-[var(--text-primary)]">Clear Workspace Data</div>
            <div className="text-[12.5px] text-[var(--text-muted)]">
              Clears all discovered businesses, leads, audits, screenshots, engagement queues, local inbox history, work sessions, and logs.{' '}
              <strong className="text-[var(--text-primary)]">Preserves all API keys, Zernio accounts, Playwright browser sessions, AI providers, Knowledge Base, and Campaigns.</strong>
            </div>
          </div>
          <Button variant="secondary" size="sm" onClick={() => setClearModalOpen(true)}>
            Clear Workspace Data
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="max-w-xl">
            <div className="text-[13.5px] font-medium text-[var(--danger)]">Full Factory Reset</div>
            <div className="text-[12.5px] text-[var(--text-muted)]">
              Permanently deletes ALL operational data AND local connections, API credentials, campaigns, preferences, and Playwright browser profiles. You will need to reconnect all providers.
            </div>
          </div>
          <Button variant="danger" size="sm" onClick={() => setFactoryModalOpen(true)}>
            <ShieldAlert className="h-3.5 w-3.5" />
            Full Factory Reset
          </Button>
        </div>
      </Card>

      {/* Clear Workspace Data Confirmation Modal */}
      <Modal
        open={clearModalOpen}
        onOpenChange={setClearModalOpen}
        title="Clear Workspace Data"
        description="This stops active sessions and clears all accumulated operational data while keeping your connections and settings intact."
      >
        <div className="space-y-4 text-[13px]">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 p-3 space-y-1">
            <div className="font-semibold text-[var(--text-primary)]">Will be cleared:</div>
            <div className="text-[var(--text-secondary)]">
              {ov?.businessesCount ?? 0} businesses, {ov?.qualifiedLeadsCount ?? 0} qualified leads, {ov?.conversationsCount ?? 0} local inbox conversations, {ov?.workSessionsCount ?? 0} work sessions, {ov?.screenshotsCount ?? 0} screenshots, and caches/logs.
            </div>
          </div>
          <div className="rounded-lg border border-[var(--success)]/30 bg-[var(--success-soft)] p-3 space-y-1">
            <div className="font-semibold text-[var(--success)]">Will be preserved:</div>
            <div className="text-[var(--text-primary)]">
              Zernio API key & Instagram/TikTok accounts, Exa Lite & Tavily Basic keys, AI providers, Playwright browser sessions, Business Knowledge Base, Campaigns, and Theme.
            </div>
          </div>
          <div className="space-y-1">
            <div className="text-[12.5px] text-[var(--text-secondary)]">Inbox synchronization after reset:</div>
            <Select
              className="w-full"
              value={inboxMode}
              onChange={(e) => setInboxMode(e.target.value as 'start_fresh' | 'reimport')}
            >
              <option value="start_fresh">Start fresh from now (prevent auto-replying to old messages)</option>
              <option value="reimport">Import existing Zernio conversation history again</option>
            </Select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" size="sm" onClick={() => setClearModalOpen(false)}>Cancel</Button>
            <Button
              variant="danger"
              size="sm"
              disabled={clearWorkspaceMut.isPending}
              onClick={() => clearWorkspaceMut.mutate()}
            >
              {clearWorkspaceMut.isPending ? 'Clearing...' : 'Confirm Clear Workspace Data'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Full Factory Reset Confirmation Modal */}
      <Modal
        open={factoryModalOpen}
        onOpenChange={setFactoryModalOpen}
        title="Full Factory Reset"
        description="Irreversible action: clears all operational data, API keys, Zernio/AI/Search connections, campaigns, and browser sign-in sessions."
      >
        <div className="space-y-4 text-[13px]">
          <p className="text-[var(--text-secondary)]">
            Type <strong className="font-mono-code text-[var(--danger)]">RESET SOCIALSCOUT</strong> below to confirm. Unrelated files on your computer and your external Instagram/TikTok accounts will not be affected.
          </p>
          <Input
            placeholder="Type RESET SOCIALSCOUT"
            value={confirmPhrase}
            onChange={(e) => setConfirmPhrase(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" size="sm" onClick={() => setFactoryModalOpen(false)}>Cancel</Button>
            <Button
              variant="danger"
              size="sm"
              disabled={confirmPhrase.trim() !== 'RESET SOCIALSCOUT' || factoryMut.isPending}
              onClick={() => factoryMut.mutate()}
            >
              {factoryMut.isPending ? 'Resetting...' : 'Execute Full Factory Reset'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
