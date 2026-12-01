import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  CheckCircle2,
  Inbox as InboxIcon,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sliders,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import type {
  CommunicationMode,
  InboxConversationDTO,
  RelationshipStatus,
} from '@core/social/unified-inbox-service';
import { getApi } from '@renderer/lib/api';
import { formatRelativeTime } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import { ProviderGlyph } from '@renderer/components/ui/brand-icons';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Modal,
  PageContainer,
  PageHeader,
  Select,
  StatusDot,
  Switch,
  Textarea,
} from '@renderer/components/ui/primitives';

const PROCESSING_STATUS_LABELS: Record<string, string> = {
  reading: 'Reading conversation',
  preparing_response: 'Preparing response',
  waiting_for_zernio: 'Waiting for Zernio availability',
  reply_sent: 'Reply sent',
};

const INBOX_TABS = [
  { id: 'all', label: 'All Messages' },
  { id: 'instagram', label: 'Instagram Messages' },
  { id: 'tiktok', label: 'TikTok Messages' },
  { id: 'comments', label: 'Comments' },
  { id: 'unread', label: 'Unread' },
  { id: 'potential_clients', label: 'Potential Clients' },
  { id: 'interested', label: 'Interested Clients' },
  { id: 'needs_attention', label: 'Needs My Attention' },
  { id: 'completed', label: 'Completed Conversations' },
] as const;

const RELATIONSHIP_OPTIONS: Array<{ value: RelationshipStatus; label: string }> = [
  { value: 'new', label: 'New' },
  { value: 'general', label: 'General' },
  { value: 'potential_client', label: 'Potential Client' },
  { value: 'interested', label: 'Interested' },
  { value: 'demo_requested', label: 'Demo Requested' },
  { value: 'client', label: 'Client' },
  { value: 'do_not_contact', label: 'Do Not Contact' },
];

export function InboxPage() {
  const qc = useQueryClient();
  const { pushToast } = useUIStore();

  const [tab, setTab] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [kbModalOpen, setKbModalOpen] = useState(false);
  const [autoModalOpen, setAutoModalOpen] = useState(false);

  // Knowledge base edit state
  const [kbName, setKbName] = useState('JaniduDev');
  const [kbPortfolio, setKbPortfolio] = useState('https://janidudev.com');
  const [kbEmail, setKbEmail] = useState('hello@janidudev.com');
  const [kbServicesText, setKbServicesText] = useState('');
  const [kbOffersText, setKbOffersText] = useState('');
  const [kbPaymentTerms, setKbPaymentTerms] = useState('');
  const [kbTone, setKbTone] = useState('');
  const [kbHours, setKbHours] = useState('');

  const overviewQ = useQuery({
    queryKey: ['inbox-overview'],
    queryFn: () => getApi().inbox.getOverview(),
    refetchInterval: 8000,
  });

  const convsQ = useQuery({
    queryKey: ['inbox-conversations', tab, search],
    queryFn: () => getApi().inbox.listConversations({ tab, search }),
    refetchInterval: 6000,
  });

  const prefsQ = useQuery({
    queryKey: ['inbox-preferences'],
    queryFn: () => getApi().inbox.getPreferences(),
  });

  const kbQ = useQuery({
    queryKey: ['inbox-kb'],
    queryFn: () => getApi().inbox.getKnowledgeBase(),
    enabled: kbModalOpen,
  });

  const msgsQ = useQuery({
    queryKey: ['inbox-messages', selectedId],
    queryFn: () => getApi().inbox.getMessages(selectedId!),
    enabled: Boolean(selectedId),
    refetchInterval: 5000,
  });

  const conversations = convsQ.data ?? [];
  const selectedConv: InboxConversationDTO | null =
    conversations.find((c) => c.id === selectedId) ?? conversations[0] ?? null;

  useEffect(() => {
    if (!selectedId && conversations[0]) {
      setSelectedId(conversations[0].id);
    }
  }, [conversations, selectedId]);

  useEffect(() => {
    if (selectedConv) {
      setReplyText(selectedConv.aiDraftText ?? '');
    }
  }, [selectedConv?.id, selectedConv?.aiDraftText]);

  useEffect(() => {
    if (kbQ.data) {
      setKbName(kbQ.data.businessName);
      setKbPortfolio(kbQ.data.portfolioUrl);
      setKbEmail(kbQ.data.contactEmail);
      setKbServicesText(kbQ.data.services.join('\n'));
      setKbOffersText(kbQ.data.offers.join('\n'));
      setKbPaymentTerms(kbQ.data.paymentTerms);
      setKbTone(kbQ.data.communicationTone);
      setKbHours(kbQ.data.businessHours);
    }
  }, [kbQ.data]);

  const invalidateInbox = () => {
    void qc.invalidateQueries({ queryKey: ['inbox-overview'] });
    void qc.invalidateQueries({ queryKey: ['inbox-conversations'] });
    void qc.invalidateQueries({ queryKey: ['inbox-messages'] });
    void qc.invalidateQueries({ queryKey: ['inbox-preferences'] });
  };

  const syncMut = useMutation({
    mutationFn: () => getApi().inbox.syncFromZernio(),
    onSuccess: (res) => {
      invalidateInbox();
      const totalNew = res.instagram.newMessagesImported + res.tiktok.newMessagesImported;
      const errors = [res.instagram.error, res.tiktok.error].filter(Boolean);
      if (errors.length > 0 && totalNew === 0) {
        pushToast('info', `Zernio sync checked: ${errors[0]}`);
      } else {
        pushToast('success', `Synced Zernio Inbox (${totalNew} new message${totalNew === 1 ? '' : 's'}).`);
      }
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const monitorMut = useMutation({
    mutationFn: (enabled: boolean) => getApi().inbox.setMonitoring(enabled),
    onSuccess: (_res, enabled) => {
      invalidateInbox();
      pushToast('info', enabled ? 'Inbox Monitoring is now active.' : 'Inbox Monitoring paused.');
    },
  });

  const sendMut = useMutation({
    mutationFn: () =>
      getApi().inbox.sendReply({
        conversationId: selectedConv!.id,
        replyText,
      }),
    onSuccess: (res) => {
      invalidateInbox();
      if (res.sent) {
        setReplyText('');
        pushToast('success', 'Reply sent via Zernio.');
      } else {
        pushToast('error', res.error || 'Could not deliver reply via Zernio.');
      }
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const regenMut = useMutation({
    mutationFn: (convId: string) => getApi().inbox.regenerateDraft(convId),
    onSuccess: (updated) => {
      invalidateInbox();
      setReplyText(updated.aiDraftText ?? '');
      pushToast('success', 'Fresh AI reply draft prepared.');
    },
  });

  const updateConvMut = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Parameters<ReturnType<typeof getApi>['inbox']['updateConversation']>[1] }) =>
      getApi().inbox.updateConversation(id, patch),
    onSuccess: () => invalidateInbox(),
  });

  const updatePrefMut = useMutation({
    mutationFn: ({
      platform,
      patch,
    }: {
      platform: 'instagram' | 'tiktok';
      patch: Parameters<ReturnType<typeof getApi>['inbox']['updatePreferences']>[1];
    }) => getApi().inbox.updatePreferences(platform, patch),
    onSuccess: () => {
      invalidateInbox();
      pushToast('success', 'Communication automation settings saved.');
    },
  });

  const saveKbMut = useMutation({
    mutationFn: () =>
      getApi().inbox.updateKnowledgeBase({
        businessName: kbName.trim() || 'JaniduDev',
        portfolioUrl: kbPortfolio.trim() || 'https://janidudev.com',
        contactEmail: kbEmail.trim() || 'hello@janidudev.com',
        services: kbServicesText.split('\n').map((s) => s.trim()).filter(Boolean),
        offers: kbOffersText.split('\n').map((s) => s.trim()).filter(Boolean),
        paymentTerms: kbPaymentTerms.trim(),
        communicationTone: kbTone.trim(),
        businessHours: kbHours.trim(),
      }),
    onSuccess: () => {
      setKbModalOpen(false);
      void qc.invalidateQueries({ queryKey: ['inbox-kb'] });
      pushToast('success', 'JaniduDev Business Knowledge Base updated.');
    },
  });

  const overview = overviewQ.data;
  const monitoringOn = overview?.monitoringStatus === 'active';

  return (
    <PageContainer size="wide">
      <PageHeader
        title="Unified Inbox"
        subtitle="Manage Instagram (@janidudevstudio) and TikTok (@janidu_dev) comments, direct messages, and client enquiries through Zernio."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12.5px]">
              <StatusDot
                tone={
                  overview?.monitoringStatus === 'active'
                    ? 'success'
                    : overview?.monitoringStatus === 'paused'
                      ? 'warning'
                      : 'neutral'
                }
              />
              <span>
                Inbox Monitoring:{' '}
                <strong className="capitalize">{overview?.monitoringStatus ?? 'paused'}</strong>
              </span>
              <Switch
                checked={monitoringOn}
                onCheckedChange={(on) => monitorMut.mutate(on)}
              />
            </div>
            <Button variant="secondary" size="sm" onClick={() => setAutoModalOpen(true)}>
              <Sliders className="h-3.5 w-3.5" />
              Automation
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setKbModalOpen(true)}>
              <BookOpen className="h-3.5 w-3.5" />
              Knowledge Base
            </Button>
            <Button
              variant="default"
              size="sm"
              disabled={syncMut.isPending}
              onClick={() => syncMut.mutate()}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncMut.isPending ? 'animate-spin' : ''}`} />
              Sync Zernio
            </Button>
          </div>
        }
      />

      {/* Connected Zernio Account Routing Badges + Live Pipeline Activity */}
      {overview && overview.connectedAccounts.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 text-[12px]">
          <div className="flex flex-wrap items-center gap-2.5">
            {overview.connectedAccounts.map((acc) => (
              <div
                key={acc.accountId}
                title={acc.lastSyncError ? `Sync issue: ${acc.lastSyncError}` : acc.lastSyncedAt ? `Last synced ${formatRelativeTime(acc.lastSyncedAt)}` : undefined}
                className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 ${
                  acc.lastSyncError
                    ? 'border-amber-500/40 bg-amber-500/10'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-card)]'
                }`}
              >
                <ProviderGlyph provider={acc.platform} className="h-4 w-4" />
                <span className="font-medium text-[var(--text-primary)]">@{acc.username}</span>
                {acc.lastSyncError ? (
                  <Badge tone="warning">Sync error</Badge>
                ) : (
                  <>
                    <Badge tone={acc.canReplyComments ? 'success' : 'neutral'}>Comments</Badge>
                    <Badge tone={acc.canReplyMessages ? 'success' : 'neutral'}>DMs</Badge>
                  </>
                )}
                {acc.lastSyncedAt && (
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {formatRelativeTime(acc.lastSyncedAt)}
                  </span>
                )}
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 text-[var(--text-secondary)]">
            <Badge tone={overview.webhookConfigured ? 'success' : 'neutral'}>
              {overview.webhookConfigured ? 'Webhook Active' : 'Polling (60s)'}
            </Badge>
            <Badge tone="success">Replies sent: {overview.confirmedMessageReplies + overview.confirmedCommentReplies}</Badge>
            <Badge tone="info">Unread: {overview.unreadInstagramMessages + overview.unreadTikTokMessages + overview.newComments}</Badge>
            {overview.pendingQueuedReplies > 0 && (
              <Badge tone="warning">Queued: {overview.pendingQueuedReplies}</Badge>
            )}
          </div>
        </div>
      )}

      {/* AI Engine Offline Banner (never hide fallback mode) */}
      {overview?.aiAvailability && !overview.aiAvailability.ready && (
        <div className="rounded-lg border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-4 py-2.5 text-[12.5px] text-[var(--text-primary)] flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong className="text-[var(--warning)]">AI Engine offline:</strong>{' '}
            {overview.aiAvailability.reason || 'No AI provider is currently active.'} Sales enquiries are held for review unless basic FAQ fallback is enabled.
          </span>
        </div>
      )}

      {/* Per-Account Sync Error Details (never hide TikTok/IG retrieval failures) */}
      {overview?.connectedAccounts.some((a) => a.lastSyncError) && (
        <div className="rounded-lg border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-4 py-2 text-[12px] text-[var(--text-primary)] space-y-1">
          {overview.connectedAccounts
            .filter((a) => a.lastSyncError)
            .map((a) => (
              <div key={a.accountId}>
                <strong className="capitalize text-[var(--warning)]">{a.platform} (@{a.username}):</strong> {a.lastSyncError}
              </div>
            ))}
        </div>
      )}

      {/* Zernio Rate-Limit & Cooldown Banner */}
      {overview?.rateLimit && overview.rateLimit.cooldownSecondsRemaining > 0 && (
        <div className="rounded-lg border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-4 py-2.5 text-[12.5px] text-[var(--text-primary)] flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong className="text-[var(--warning)]">Zernio cooldown active</strong> — resuming automatically in{' '}
            <strong>{overview.rateLimit.cooldownSecondsRemaining}s</strong>.
            {overview.pendingQueuedReplies > 0
              ? ` ${overview.pendingQueuedReplies} queued ${overview.pendingQueuedReplies === 1 ? 'reply' : 'replies'} will send automatically.`
              : ''}
          </span>
          {overview.rateLimit.limitPerWindow > 0 && (
            <span className="text-[11.5px] text-[var(--text-secondary)]">
              Quota: {overview.rateLimit.remaining}/{overview.rateLimit.limitPerWindow}
            </span>
          )}
        </div>
      )}

      {/* Compact Single-Row Filter Bar (5 Primary Tabs + Status Select) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: 'all', label: 'All' },
            { id: 'instagram', label: 'Instagram' },
            { id: 'tiktok', label: 'TikTok' },
            { id: 'comments', label: 'Comments' },
            { id: 'needs_attention', label: 'Needs Attention' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer ${
                tab === t.id
                  ? 'bg-[var(--accent)] text-white'
                  : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="w-44">
          <Select
            value={['unread', 'potential_clients', 'interested', 'completed'].includes(tab) ? tab : 'all'}
            onChange={(e) => setTab(e.target.value)}
          >
            <option value="all">More filters...</option>
            <option value="unread">Unread</option>
            <option value="potential_clients">Potential Clients</option>
            <option value="interested">Interested Clients</option>
            <option value="completed">Completed</option>
          </Select>
        </div>
      </div>

      {/* Split Workspace — side-by-side even at 1020x660 */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
        {/* Left: Conversation List */}
        <Card className="md:col-span-4 flex flex-col overflow-hidden">
          <div className="border-b border-[var(--border-subtle)] p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--text-muted)]" />
              <Input
                className="pl-9"
                placeholder="Search sender or message..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>

          <div className="divide-y divide-[var(--border-subtle)] max-h-[580px] overflow-y-auto">
            {conversations.length === 0 ? (
              <div className="p-6 text-center text-[13px] text-[var(--text-muted)]">
                No conversations in this view yet. Press <strong>Sync Zernio</strong> to check for new Instagram & TikTok messages or comments.
              </div>
            ) : (
              conversations.map((c) => {
                const isSelected = selectedConv?.id === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setSelectedId(c.id)}
                    className={`w-full px-4 py-3 text-left transition-colors cursor-pointer ${
                      isSelected ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <ProviderGlyph provider={c.platform} className="h-4 w-4 shrink-0" />
                        <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                          @{c.senderHandle}
                        </span>
                      </div>
                      <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                        {formatRelativeTime(c.latestMessageAt)}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[12.5px] text-[var(--text-secondary)]">
                      {c.latestMessageText || 'No messages yet'}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <Badge tone={c.kind === 'comment_thread' ? 'info' : 'neutral'}>
                        {c.kind === 'comment_thread' ? 'Comment' : 'DM'}
                      </Badge>
                      {c.status === 'needs_attention' && <Badge tone="warning">Needs Attention</Badge>}
                      {c.unreadCount > 0 && <Badge tone="info">{c.unreadCount} unread</Badge>}
                      {c.processingStatus !== 'idle' && PROCESSING_STATUS_LABELS[c.processingStatus] && (
                        <Badge tone={c.processingStatus === 'waiting_for_zernio' ? 'warning' : 'success'}>
                          {PROCESSING_STATUS_LABELS[c.processingStatus]}
                        </Badge>
                      )}
                      {c.relationshipStatus !== 'new' && c.relationshipStatus !== 'general' && (
                        <Badge tone="success">{c.relationshipStatus.replace(/_/g, ' ')}</Badge>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </Card>

        {/* Right: Active Conversation & AI Assistant */}
        <Card className="md:col-span-8 flex flex-col overflow-hidden">
          {!selectedConv ? (
            <div className="p-10">
              <EmptyState
                icon={InboxIcon}
                title="Select a conversation"
                description="Incoming Instagram and TikTok comments and direct messages synced from Zernio appear here with contextual JaniduDev reply drafts."
              />
            </div>
          ) : (
            <div className="flex flex-col h-full">
              {/* Conversation Header */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
                <div className="flex items-center gap-3">
                  <ProviderGlyph provider={selectedConv.platform} className="h-5 w-5" />
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-[15px] font-semibold text-[var(--text-primary)]">
                        {selectedConv.senderName || `@${selectedConv.senderHandle}`}
                      </span>
                      <span className="text-[12.5px] text-[var(--text-muted)]">
                        via @{selectedConv.accountUsername}
                      </span>
                      {selectedConv.processingStatus !== 'idle' && PROCESSING_STATUS_LABELS[selectedConv.processingStatus] && (
                        <Badge tone={selectedConv.processingStatus === 'waiting_for_zernio' ? 'warning' : 'info'}>
                          {PROCESSING_STATUS_LABELS[selectedConv.processingStatus]}
                        </Badge>
                      )}
                      {selectedConv.lastResponseLatencyMs !== null && (
                        <Badge tone="neutral">{selectedConv.lastResponseLatencyMs} ms</Badge>
                      )}
                    </div>
                    {selectedConv.recommendedNextAction && (
                      <div className="text-[12px] text-[var(--accent)]">
                        Next: {selectedConv.recommendedNextAction}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={selectedConv.relationshipStatus}
                    onChange={(e) =>
                      updateConvMut.mutate({
                        id: selectedConv.id,
                        patch: { relationshipStatus: e.target.value as RelationshipStatus },
                      })
                    }
                  >
                    {RELATIONSHIP_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </Select>

                  <Button
                    size="sm"
                    variant={selectedConv.manualTakeover ? 'default' : 'secondary'}
                    onClick={() =>
                      updateConvMut.mutate({
                        id: selectedConv.id,
                        patch: { manualTakeover: !selectedConv.manualTakeover },
                      })
                    }
                  >
                    <UserCheck className="h-3.5 w-3.5" />
                    {selectedConv.manualTakeover ? 'Manual Takeover On' : 'Take Over'}
                  </Button>

                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      updateConvMut.mutate({
                        id: selectedConv.id,
                        patch: { status: selectedConv.status === 'completed' ? 'open' : 'completed', unreadCount: 0 },
                      })
                    }
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {selectedConv.status === 'completed' ? 'Reopen' : 'Complete'}
                  </Button>
                </div>
              </div>

              {/* Persistent Memory Strip */}
              {(selectedConv.memory.interestedServices.length > 0 || selectedConv.memory.demoRequested || selectedConv.postCaption) && (
                <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 px-5 py-2.5 text-[12px] text-[var(--text-secondary)] space-y-1">
                  {selectedConv.postCaption && (
                    <div>
                      <strong className="text-[var(--text-primary)]">Original Post: </strong>
                      {selectedConv.postCaption}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="text-[var(--text-primary)]">Remembered:</strong>
                    {selectedConv.memory.interestedServices.map((s) => (
                      <Badge key={s} tone="info">{s}</Badge>
                    ))}
                    {selectedConv.memory.demoRequested && <Badge tone="success">Demo / Concept Requested</Badge>}
                    {selectedConv.memory.language === 'si' && <Badge tone="neutral">Sinhala</Badge>}
                  </div>
                </div>
              )}

              {/* Message History */}
              <div className="flex-1 space-y-3 overflow-y-auto p-5 max-h-[340px]">
                {(msgsQ.data ?? []).map((m) => {
                  const isOut = m.direction === 'outbound';
                  return (
                    <div key={m.id} className={`flex flex-col ${isOut ? 'items-end' : 'items-start'}`}>
                      <div
                        className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-[13.5px] leading-relaxed ${
                          isOut
                            ? 'bg-[var(--accent)] text-white'
                            : 'border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                        }`}
                      >
                        {m.bodyText}
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                        <span>{isOut ? `@${selectedConv.accountUsername}` : `@${m.senderHandle}`}</span>
                        {m.commentCategory && <span>· {m.commentCategory.replace(/_/g, ' ')}</span>}
                        {m.deliveryStatus === 'failed' && (
                          <span className="text-red-400">· Delivery failed</span>
                        )}
                        <span>· {formatRelativeTime(m.createdAt)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* AI Reply Composer */}
              <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/25 p-4 space-y-2.5">
                {selectedConv.status === 'needs_attention' && (
                  <div className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-300">
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                    <span>This conversation requires your personal review before replying.</span>
                  </div>
                )}
                <Textarea
                  rows={3}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder={`Reply as @${selectedConv.accountUsername} via Zernio...`}
                />
                <div className="flex items-center justify-between gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={regenMut.isPending}
                    onClick={() => regenMut.mutate(selectedConv.id)}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Prepare AI Draft
                  </Button>
                  <Button
                    size="sm"
                    variant="default"
                    disabled={!replyText.trim() || sendMut.isPending}
                    onClick={() => sendMut.mutate()}
                  >
                    <Send className="h-3.5 w-3.5" />
                    Send via Zernio
                  </Button>
                </div>
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Automation Settings Modal */}
      <Modal
        open={autoModalOpen}
        onOpenChange={setAutoModalOpen}
        title="Communication Modes & Automation Rules"
        description="Configure Manual, AI Assisted, or Automatic Replies independently for Instagram and TikTok."
      >
        <div className="space-y-4">
          {(prefsQ.data ?? []).map((p) => (
            <div
              key={p.platform}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ProviderGlyph provider={p.platform} className="h-4 w-4" />
                  <span className="text-[14px] font-semibold capitalize">
                    {p.platform} ({p.platform === 'instagram' ? '@janidudevstudio' : '@janidu_dev'})
                  </span>
                </div>
                <Select
                  value={p.mode}
                  onChange={(e) =>
                    updatePrefMut.mutate({
                      platform: p.platform,
                      patch: { mode: e.target.value as CommunicationMode },
                    })
                  }
                >
                  <option value="manual">Manual (Retrieve only)</option>
                  <option value="ai_assisted">AI Assisted (Draft for review)</option>
                  <option value="auto_reply">Automatic Replies (Routine FAQs & compliments)</option>
                </Select>
              </div>
              <div className="flex items-center justify-between text-[13px]">
                <span>Auto-reply eligible public comments</span>
                <Switch
                  checked={p.autoReplyComments}
                  onCheckedChange={(on) =>
                    updatePrefMut.mutate({ platform: p.platform, patch: { autoReplyComments: on } })
                  }
                />
              </div>
              <div className="flex items-center justify-between text-[13px]">
                <span>Auto-reply routine direct messages</span>
                <Switch
                  checked={p.autoReplyDms}
                  onCheckedChange={(on) =>
                    updatePrefMut.mutate({ platform: p.platform, patch: { autoReplyDms: on } })
                  }
                />
              </div>
              <div className="flex items-center justify-between text-[13px]">
                <span>Require my approval for standard pricing</span>
                <Switch
                  checked={p.requireApprovalForPricing}
                  onCheckedChange={(on) =>
                    updatePrefMut.mutate({
                      platform: p.platform,
                      patch: { requireApprovalForPricing: on },
                    })
                  }
                />
              </div>
              {p.pausedReason && (
                <div className="text-[12px] text-amber-400">{p.pausedReason}</div>
              )}
            </div>
          ))}
        </div>
      </Modal>

      {/* JaniduDev Business Knowledge Base Modal */}
      <Modal
        open={kbModalOpen}
        onOpenChange={setKbModalOpen}
        title="Business Knowledge Base (JaniduDev)"
        description="Agents use this verified business information to answer enquiries accurately without inventing prices or commitments."
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[12.5px] font-medium">Business name</label>
              <Input value={kbName} onChange={(e) => setKbName(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-[12.5px] font-medium">Portfolio URL</label>
              <Input value={kbPortfolio} onChange={(e) => setKbPortfolio(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-[12.5px] font-medium">Contact email</label>
              <Input value={kbEmail} onChange={(e) => setKbEmail(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[12.5px] font-medium">Services offered (one per line)</label>
            <Textarea rows={4} value={kbServicesText} onChange={(e) => setKbServicesText(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-[12.5px] font-medium">Available offers (one per line)</label>
            <Textarea rows={2} value={kbOffersText} onChange={(e) => setKbOffersText(e.target.value)} />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[12.5px] font-medium">Payment terms</label>
              <Input value={kbPaymentTerms} onChange={(e) => setKbPaymentTerms(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-[12.5px] font-medium">Business hours</label>
              <Input value={kbHours} onChange={(e) => setKbHours(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[12.5px] font-medium">Brand communication tone</label>
            <Input value={kbTone} onChange={(e) => setKbTone(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setKbModalOpen(false)}>Cancel</Button>
            <Button variant="default" disabled={saveKbMut.isPending} onClick={() => saveKbMut.mutate()}>
              Save Knowledge Base
            </Button>
          </div>
        </div>
      </Modal>
    </PageContainer>
  );
}
