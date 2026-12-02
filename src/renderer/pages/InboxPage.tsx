import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  Check,
  CheckCheck,
  Clock,
  ExternalLink,
  EyeOff,
  Inbox as InboxIcon,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { getApi } from '@renderer/lib/api';
import { cn, formatRelativeTime } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import { Button, Modal } from '@renderer/components/ui/primitives';
import { InstagramInboxToolsPanel } from '@renderer/components/instagram/InstagramInboxToolsPanel';

type InboxFilterTab = 'all' | 'unread';
type InboxTypeFilter = 'all' | 'dm' | 'comments' | 'archived';

const AVATAR_TONES = [
  'bg-indigo-500/25 text-indigo-200',
  'bg-emerald-500/25 text-emerald-200',
  'bg-amber-500/25 text-amber-200',
  'bg-sky-500/25 text-sky-200',
  'bg-rose-500/25 text-rose-200',
  'bg-violet-500/25 text-violet-200',
];

function getAvatarTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

function getContactDisplayName(conv: {
  senderName: string | null;
  senderUsername: string | null;
  senderHandle: string;
}): string {
  if (conv.senderName && conv.senderName.trim()) return conv.senderName.trim();
  const handle = (conv.senderUsername || conv.senderHandle || '').replace(/^@/, '').trim();
  if (handle && handle !== '_' && handle !== 'contact' && handle !== 'commenter') return handle;
  return 'Instagram User';
}

function getContactHandle(conv: { senderUsername: string | null; senderHandle: string }): string | null {
  const raw = (conv.senderUsername || conv.senderHandle || '').replace(/^@/, '').trim();
  if (!raw || raw === '_' || raw === 'contact' || raw === 'commenter') return null;
  return `@${raw}`;
}

function getDateSeparatorLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfMsg = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfMsg) / 86_400_000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
}

function formatMessageClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function Avatar({
  name,
  url,
  seed,
  size = 'md',
}: {
  name: string;
  url?: string | null;
  seed: string;
  size?: 'sm' | 'md';
}) {
  const cls = size === 'sm' ? 'h-9 w-9 text-[13px]' : 'h-10 w-10 text-[14px]';
  const initial = (name.replace(/^@/, '').trim()[0] || 'I').toUpperCase();
  if (url) {
    return (
      <img
        src={url}
        alt={name}
        className={cn(cls, 'shrink-0 rounded-full object-cover border border-[var(--border-subtle)]')}
      />
    );
  }
  return (
    <div
      className={cn(
        cls,
        'shrink-0 rounded-full flex items-center justify-center font-semibold select-none',
        getAvatarTone(seed)
      )}
    >
      {initial}
    </div>
  );
}

export function InboxPage() {
  const qc = useQueryClient();
  const { pushToast } = useUIStore();

  const [filterTab, setFilterTab] = useState<InboxFilterTab>('all');
  const [typeFilter, setTypeFilter] = useState<InboxTypeFilter>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [userEditedReply, setUserEditedReply] = useState(false);

  const [showTypeMenu, setShowTypeMenu] = useState(false);
  const [showHeaderMenu, setShowHeaderMenu] = useState(false);
  const [showDetailsDrawer, setShowDetailsDrawer] = useState(false);
  const [showToolsModal, setShowToolsModal] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const invalidateInbox = () => {
    void qc.invalidateQueries({ queryKey: ['inbox-conversations'] });
    void qc.invalidateQueries({ queryKey: ['inbox-messages'] });
    void qc.invalidateQueries({ queryKey: ['inbox-overview'] });
  };

  // Real-time Electron IPC push updates from Meta webhooks & sync
  useEffect(() => {
    const unsub = getApi().inbox.onEvent?.(() => {
      invalidateInbox();
    });
    return () => {
      unsub?.();
    };
  }, []);

  const convsQ = useQuery({
    queryKey: ['inbox-conversations', typeFilter, search],
    queryFn: () =>
      getApi().inbox.listConversations({
        tab: typeFilter === 'archived' ? 'archived' : typeFilter === 'comments' ? 'comments' : 'instagram',
        search: search.trim() || undefined,
      }),
    refetchInterval: 15_000,
  });

  const allIgConvs = useMemo(() => {
    const rows = (convsQ.data ?? []).filter((c) => c.platform === 'instagram');
    const byType =
      typeFilter === 'dm'
        ? rows.filter((c) => c.kind === 'dm')
        : typeFilter === 'comments'
          ? rows.filter((c) => c.kind === 'comment_thread')
          : rows;
    if (filterTab === 'unread') {
      return byType.filter((c) => !c.isRead || c.unreadCount > 0);
    }
    return byType;
  }, [convsQ.data, typeFilter, filterTab]);

  const unreadCount = useMemo(
    () => (convsQ.data ?? []).filter((c) => c.platform === 'instagram' && (!c.isRead || c.unreadCount > 0)).length,
    [convsQ.data]
  );

  // Keep selected conversation valid
  useEffect(() => {
    if (!selectedId && allIgConvs.length > 0) {
      setSelectedId(allIgConvs[0].id);
    } else if (selectedId && allIgConvs.length > 0 && !allIgConvs.some((c) => c.id === selectedId)) {
      setSelectedId(allIgConvs[0].id);
    }
  }, [allIgConvs, selectedId]);

  const selectedConv = useMemo(
    () => allIgConvs.find((c) => c.id === selectedId) ?? null,
    [allIgConvs, selectedId]
  );

  const messagesQ = useQuery({
    queryKey: ['inbox-messages', selectedConv?.id],
    queryFn: () => getApi().inbox.getMessages(selectedConv!.id),
    enabled: Boolean(selectedConv?.id),
    refetchInterval: 15_000,
  });

  const messages = messagesQ.data ?? [];

  const effectiveLastInboundAt = useMemo(() => {
    if (selectedConv?.lastInboundAt) return selectedConv.lastInboundAt;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].direction === 'inbound') return messages[i].createdAt;
    }
    return null;
  }, [selectedConv?.lastInboundAt, messages]);

  // Check Meta 24-hour DM reply eligibility silently in background (only surfaces UI notice if closed)
  const dmEligibilityQ = useQuery({
    queryKey: ['meta-dm-eligibility', selectedConv?.id, effectiveLastInboundAt],
    queryFn: () =>
      getApi().metaInstagram.checkDmEligibility({
        recipientIgsid: selectedConv!.senderId || '',
        lastInboundAt: effectiveLastInboundAt,
      }),
    enabled: Boolean(selectedConv && selectedConv.kind === 'dm' && selectedConv.senderId),
    staleTime: 30_000,
  });

  // Mark conversation read on open
  useEffect(() => {
    if (!selectedConv) return;
    if (!selectedConv.isRead || selectedConv.unreadCount > 0) {
      void getApi()
        .inbox.updateConversation(selectedConv.id, { isRead: true, unreadCount: 0 })
        .then(() => invalidateInbox())
        .catch(() => undefined);
    }
  }, [selectedConv?.id]);

  // Reset composer when switching conversations
  useEffect(() => {
    setReplyText('');
    setUserEditedReply(false);
    setShowHeaderMenu(false);
  }, [selectedConv?.id]);

  // Smooth auto-scroll on new messages
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [selectedConv?.id, messages.length]);

  // Auto-resize composer textarea cleanly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [replyText]);

  const syncMut = useMutation({
    mutationFn: () => getApi().inbox.syncFromZernio(),
    onSuccess: (res) => {
      invalidateInbox();
      if (res.instagram.error) {
        pushToast('error', res.instagram.error);
      } else if (res.instagram.newMessagesImported > 0) {
        pushToast('success', `Synced ${res.instagram.newMessagesImported} new message(s).`);
      } else if (res.instagram.conversationsChecked === 0) {
        pushToast('info', 'Meta returned no Instagram DM conversations. Check Inbox diagnostics in Social Accounts.');
      } else {
        pushToast('info', 'Meta returned no new messages from the conversations checked.');
      }
    },
    onError: () => pushToast('error', 'Unable to synchronize messages. Try again.'),
  });

  const sendMut = useMutation({
    mutationFn: (override?: { replyText: string; retryMessageId?: string }) =>
      getApi().inbox.sendReply({
        conversationId: selectedConv!.id,
        replyText: override?.replyText ?? replyText,
        retryMessageId: override?.retryMessageId,
      }),
    onSuccess: (res, vars) => {
      invalidateInbox();
      if (res.sent) {
        if (!vars?.retryMessageId) {
          setReplyText('');
          setUserEditedReply(false);
        }
      } else {
        pushToast('error', res.error || 'Could not send message. Try again.');
      }
    },
    onError: (err) => pushToast('error', err instanceof Error ? err.message : 'Could not send message.'),
  });

  const draftMut = useMutation({
    mutationFn: (convId: string) => getApi().inbox.regenerateDraft(convId),
    onSuccess: (updated) => {
      invalidateInbox();
      if (updated.aiDraftText) {
        setReplyText(updated.aiDraftText);
        setUserEditedReply(false);
        textareaRef.current?.focus();
      } else {
        pushToast('info', 'No AI draft available for this conversation.');
      }
    },
    onError: () => pushToast('error', 'Could not prepare AI draft.'),
  });

  const updateConvMut = useMutation({
    mutationFn: ({
      id,
      patch,
    }: {
      id: string;
      patch: Parameters<ReturnType<typeof getApi>['inbox']['updateConversation']>[1];
      toast?: string;
    }) => getApi().inbox.updateConversation(id, patch),
    onSuccess: (_res, vars) => {
      invalidateInbox();
      setShowHeaderMenu(false);
      if (vars.toast) pushToast('info', vars.toast);
    },
    onError: () => pushToast('error', 'Could not update conversation.'),
  });

  const deleteConvMut = useMutation({
    mutationFn: (id: string) => getApi().inbox.deleteConversation(id, { ignoreFutureMessages: false }),
    onSuccess: () => {
      setConfirmDeleteId(null);
      setSelectedId(null);
      invalidateInbox();
      pushToast('info', 'Conversation deleted.');
    },
    onError: () => pushToast('error', 'Could not delete conversation.'),
  });

  const hideCommentMut = useMutation({
    mutationFn: (commentId: string) => getApi().metaInstagram.setCommentHidden({ commentId, hide: true }),
    onSuccess: () => pushToast('info', 'Comment hidden on Instagram.'),
    onError: () => pushToast('error', 'Could not hide comment.'),
  });

  const deleteCommentMut = useMutation({
    mutationFn: (commentId: string) => getApi().metaInstagram.deleteComment(commentId),
    onSuccess: () => {
      invalidateInbox();
      pushToast('info', 'Comment deleted on Instagram.');
    },
    onError: () => pushToast('error', 'Could not delete comment.'),
  });

  const canReply = selectedConv?.kind === 'dm' ? (dmEligibilityQ.data?.canReply ?? true) : true;
  const latestOutboundId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].direction === 'outbound') return messages[i].id;
    }
    return null;
  }, [messages]);

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-[var(--bg-app)]">
      {/* Left Pane: Clean Conversation List */}
      <aside className="flex w-[310px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-card)]/40">
        {/* List Header */}
        <div className="flex items-center justify-between px-4 pt-4 pb-3">
          <h1 className="text-[18px] font-semibold tracking-tight text-[var(--text-primary)]">Inbox</h1>
          <div className="relative flex items-center gap-1">
            <button
              type="button"
              title="Sync messages"
              disabled={syncMut.isPending}
              onClick={() => syncMut.mutate()}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
            >
              <RefreshCw className={cn('h-4 w-4', syncMut.isPending && 'animate-spin')} />
            </button>
            <button
              type="button"
              title="Filter & Inbox tools"
              onClick={() => setShowTypeMenu((v) => !v)}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
            >
              <SlidersHorizontal className="h-4 w-4" />
            </button>

            {showTypeMenu && (
              <div className="absolute right-0 top-9 z-30 w-48 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1.5 shadow-xl">
                {(
                  [
                    { id: 'all', label: 'All messages' },
                    { id: 'dm', label: 'Direct messages' },
                    { id: 'comments', label: 'Comments' },
                    { id: 'archived', label: 'Archived' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setTypeFilter(item.id);
                      setShowTypeMenu(false);
                    }}
                    className={cn(
                      'flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[12.5px] transition-colors',
                      typeFilter === item.id
                        ? 'bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    )}
                  >
                    <span>{item.label}</span>
                    {typeFilter === item.id && <Check className="h-3.5 w-3.5 text-[var(--accent)]" />}
                  </button>
                ))}
                <div className="my-1 border-t border-[var(--border-subtle)]" />
                <button
                  type="button"
                  onClick={() => {
                    setShowTypeMenu(false);
                    setShowToolsModal(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Comment rules &amp; mentions
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Search Input */}
        <div className="px-4 pb-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search"
              className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-9 pr-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none transition-colors"
            />
          </div>
        </div>

        {/* Minimal All / Unread Tabs */}
        <div className="flex items-center gap-5 px-4 pb-2.5 border-b border-[var(--border-subtle)] text-[13px]">
          <button
            type="button"
            onClick={() => setFilterTab('all')}
            className={cn(
              'pb-1 font-medium transition-colors',
              filterTab === 'all'
                ? 'text-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
            )}
          >
            All
          </button>
          <button
            type="button"
            onClick={() => setFilterTab('unread')}
            className={cn(
              'flex items-center gap-1.5 pb-1 font-medium transition-colors',
              filterTab === 'unread'
                ? 'text-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
            )}
          >
            <span>Unread</span>
            {unreadCount > 0 && (
              <span className="rounded-full bg-[var(--accent)]/20 px-1.5 py-0.2 text-[11px] text-[var(--accent)] tabular-nums">
                {unreadCount}
              </span>
            )}
          </button>
        </div>

        {/* Independently Scrollable Conversation List */}
        <div className="flex-1 overflow-y-auto px-2.5 py-2 space-y-1">
          {convsQ.isLoading ? (
            <div className="space-y-2 p-2">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-14 rounded-xl bg-[var(--bg-surface)]/60 animate-pulse" />
              ))}
            </div>
          ) : allIgConvs.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-4 py-14 text-center">
              <InboxIcon className="h-7 w-7 text-[var(--text-muted)]/60 mb-2.5" />
              <div className="text-[13.5px] font-medium text-[var(--text-secondary)]">
                {filterTab === 'unread' ? 'No unread messages' : 'No conversations yet'}
              </div>
              <p className="mt-1 text-[12px] text-[var(--text-muted)]">
                New Instagram direct messages will appear here automatically.
              </p>
            </div>
          ) : (
            allIgConvs.map((conv) => {
              const name = getContactDisplayName(conv);
              const isSelected = conv.id === selectedId;
              const isUnread = !conv.isRead || conv.unreadCount > 0;
              return (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => setSelectedId(conv.id)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors',
                    isSelected
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'hover:bg-[var(--bg-hover)]/60'
                  )}
                >
                  <Avatar name={name} url={conv.senderAvatarUrl} seed={conv.id} size="md" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={cn(
                          'truncate text-[13.5px]',
                          isUnread ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-primary)]'
                        )}
                      >
                        {name}
                      </span>
                      <span className="shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums">
                        {formatRelativeTime(conv.latestMessageAt)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <span
                        className={cn(
                          'truncate text-[12.5px]',
                          isUnread ? 'text-[var(--text-primary)] font-medium' : 'text-[var(--text-muted)]'
                        )}
                      >
                        {conv.latestMessageText || 'No messages yet'}
                      </span>
                      {isUnread && <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" />}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Center Pane: Conversation Panel */}
      <section className="flex min-w-0 flex-1 flex-col bg-[var(--bg-app)]">
        {!selectedConv ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] mb-3">
              <InboxIcon className="h-5 w-5 text-[var(--text-muted)]" />
            </div>
            <div className="text-[15px] font-medium text-[var(--text-primary)]">Select a conversation</div>
            <p className="mt-1 max-w-xs text-[12.5px] text-[var(--text-muted)]">
              Choose an Instagram conversation on the left to read and reply to messages.
            </p>
          </div>
        ) : (
          <>
            {/* Clean Minimal Conversation Header */}
            <header className="flex h-16 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-6">
              <div className="flex items-center gap-3 min-w-0">
                <Avatar
                  name={getContactDisplayName(selectedConv)}
                  url={selectedConv.senderAvatarUrl}
                  seed={selectedConv.id}
                  size="md"
                />
                <div className="min-w-0">
                  <div className="truncate text-[14.5px] font-semibold text-[var(--text-primary)]">
                    {getContactDisplayName(selectedConv)}
                  </div>
                  {getContactHandle(selectedConv) && (
                    <div className="truncate text-[12px] text-[var(--text-muted)]">
                      {getContactHandle(selectedConv)}
                    </div>
                  )}
                </div>
              </div>

              <div className="relative flex items-center gap-1">
                {selectedConv.senderProfileUrl && (
                  <button
                    type="button"
                    title="Open Instagram profile"
                    onClick={() => void getApi().window.openExternal(selectedConv.senderProfileUrl!)}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                  >
                    <ExternalLink className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Conversation options"
                  onClick={() => setShowHeaderMenu((v) => !v)}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>

                {showHeaderMenu && (
                  <div className="absolute right-0 top-10 z-30 w-52 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1.5 shadow-xl">
                    <button
                      type="button"
                      onClick={() => {
                        setShowHeaderMenu(false);
                        setShowDetailsDrawer((v) => !v);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <User className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      {showDetailsDrawer ? 'Hide contact details' : 'Contact details'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateConvMut.mutate({
                          id: selectedConv.id,
                          patch: { isRead: false, unreadCount: Math.max(1, selectedConv.unreadCount) },
                          toast: 'Marked as unread.',
                        })
                      }
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      Mark as unread
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateConvMut.mutate({
                          id: selectedConv.id,
                          patch: { autoReplyPaused: !selectedConv.autoReplyPaused },
                          toast: selectedConv.autoReplyPaused ? 'AI auto-reply resumed.' : 'AI auto-reply paused for this contact.',
                        })
                      }
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      {selectedConv.autoReplyPaused ? 'Resume AI auto-reply' : 'Pause AI auto-reply'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateConvMut.mutate({
                          id: selectedConv.id,
                          patch: { archived: !selectedConv.archivedAt },
                          toast: selectedConv.archivedAt ? 'Restored conversation.' : 'Conversation archived.',
                        })
                      }
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Archive className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      {selectedConv.archivedAt ? 'Unarchive' : 'Archive'}
                    </button>
                    <div className="my-1 border-t border-[var(--border-subtle)]" />
                    <button
                      type="button"
                      onClick={() => {
                        setShowHeaderMenu(false);
                        setConfirmDeleteId(selectedConv.id);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[12.5px] text-rose-400 hover:bg-rose-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete conversation
                    </button>
                  </div>
                )}
              </div>
            </header>

            {/* Messages Thread */}
            <div className="flex-1 overflow-y-auto px-6 py-5">
              {messagesQ.isLoading ? (
                <div className="space-y-3">
                  <div className="h-10 w-60 rounded-2xl bg-[var(--bg-surface)] animate-pulse" />
                  <div className="ml-auto h-12 w-72 rounded-2xl bg-[var(--bg-surface)] animate-pulse" />
                </div>
              ) : messages.length === 0 ? (
                <div className="flex h-full items-center justify-center text-[13px] text-[var(--text-muted)]">
                  No messages in this conversation yet.
                </div>
              ) : (
                <div className="mx-auto flex max-w-3xl flex-col">
                  {messages.map((m, idx) => {
                    const prev = idx > 0 ? messages[idx - 1] : null;
                    const next = idx < messages.length - 1 ? messages[idx + 1] : null;
                    const isOut = m.direction === 'outbound';
                    const dateLabel = getDateSeparatorLabel(m.createdAt);
                    const prevDateLabel = prev ? getDateSeparatorLabel(prev.createdAt) : null;
                    const showDateSep = dateLabel && dateLabel !== prevDateLabel;

                    const sameAsPrev =
                      Boolean(prev) &&
                      !showDateSep &&
                      prev!.direction === m.direction &&
                      Math.abs(Date.parse(m.createdAt) - Date.parse(prev!.createdAt)) < 5 * 60_000;
                    const sameAsNext =
                      Boolean(next) &&
                      getDateSeparatorLabel(next!.createdAt) === dateLabel &&
                      next!.direction === m.direction &&
                      Math.abs(Date.parse(next!.createdAt) - Date.parse(m.createdAt)) < 5 * 60_000;

                    const showTimestamp = !sameAsNext || m.deliveryStatus === 'failed' || m.id === latestOutboundId;
                    const isComment = selectedConv.kind === 'comment_thread' && !isOut;

                    return (
                      <div key={m.id} className={cn(sameAsPrev ? 'mt-1' : 'mt-4')}>
                        {showDateSep && (
                          <div className="my-4 flex justify-center">
                            <span className="text-[11.5px] font-medium text-[var(--text-muted)]">{dateLabel}</span>
                          </div>
                        )}

                        <div className={cn('group flex flex-col', isOut ? 'items-end' : 'items-start')}>
                          <div className="flex items-end gap-2 max-w-[72%]">
                            <div
                              className={cn(
                                'whitespace-pre-wrap break-words px-4 py-2.5 text-[13.5px] leading-[1.45]',
                                isOut
                                  ? 'rounded-2xl rounded-br-md bg-[#2563eb] text-white'
                                  : 'rounded-2xl rounded-bl-md bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-subtle)]/70',
                                m.deliveryStatus === 'failed' && 'opacity-80 ring-1 ring-rose-500/50'
                              )}
                            >
                              {m.bodyText}
                            </div>

                            {isComment && m.externalMessageId && (
                              <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                                <button
                                  type="button"
                                  title="Hide comment"
                                  onClick={() => hideCommentMut.mutate(m.externalMessageId)}
                                  className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                  <EyeOff className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  title="Delete comment"
                                  onClick={() => deleteCommentMut.mutate(m.externalMessageId)}
                                  className="rounded p-1 text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-400"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            )}
                          </div>

                          {/* Subtle Timestamp & Unobtrusive Delivery Status */}
                          {showTimestamp && (
                            <div className="mt-1 flex items-center gap-1.5 px-1 text-[11px] text-[var(--text-muted)]">
                              <span>{formatMessageClock(m.createdAt)}</span>
                              {isOut && m.deliveryStatus === 'sending' && <span>· Sending…</span>}
                              {isOut && (m.deliveryStatus === 'accepted' || m.deliveryStatus === 'sent') && m.id === latestOutboundId && (
                                <Check className="h-3 w-3 text-[var(--text-muted)]" aria-label="Accepted" />
                              )}
                              {isOut && m.deliveryStatus === 'delivered' && m.id === latestOutboundId && (
                                <CheckCheck className="h-3 w-3 text-[var(--text-muted)]" aria-label="Delivered" />
                              )}
                              {isOut && m.deliveryStatus === 'seen' && m.id === latestOutboundId && (
                                <CheckCheck className="h-3 w-3 text-sky-400" aria-label="Seen" />
                              )}
                            </div>
                          )}

                          {/* Actionable Failure State + Safe Retry */}
                          {isOut && m.deliveryStatus === 'failed' && (
                            <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11.5px] text-rose-300 max-w-[72%]">
                              <span className="truncate">{m.errorMessage || 'Message failed to send.'}</span>
                              <button
                                type="button"
                                disabled={sendMut.isPending}
                                onClick={() => sendMut.mutate({ replyText: m.bodyText, retryMessageId: m.id })}
                                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-rose-500/20 px-2 py-0.5 text-[11px] font-medium text-rose-200 hover:bg-rose-500/30"
                              >
                                <RotateCcw className="h-3 w-3" />
                                Retry
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  <div ref={messagesEndRef} />
                </div>
              )}
            </div>

            {/* Clean Anchored Message Composer */}
            <div className="shrink-0 px-6 pb-5 pt-2">
              <div className="mx-auto max-w-3xl space-y-2">
                {!canReply && dmEligibilityQ.data?.reason && (
                  <div className="text-[12px] text-amber-300/90 px-1">
                    {dmEligibilityQ.data.reason}
                  </div>
                )}

                <div
                  className={cn(
                    'rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 transition-colors focus-within:border-[var(--accent)]/70',
                    !canReply && 'opacity-60'
                  )}
                >
                  <textarea
                    ref={textareaRef}
                    rows={1}
                    disabled={!canReply || sendMut.isPending}
                    value={replyText}
                    onChange={(e) => {
                      setReplyText(e.target.value);
                      setUserEditedReply(true);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        if (canReply && replyText.trim() && !sendMut.isPending) {
                          sendMut.mutate(undefined);
                        }
                      }
                    }}
                    placeholder={canReply ? 'Write a message...' : 'Waiting for contact to message again...'}
                    className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                  />

                  <div className="mt-2 flex items-center justify-between">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        title="Draft reply with AI"
                        disabled={!canReply || draftMut.isPending}
                        onClick={() => draftMut.mutate(selectedConv.id)}
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors disabled:opacity-40"
                      >
                        <Sparkles className={cn('h-4 w-4', draftMut.isPending && 'animate-pulse text-[var(--accent)]')} />
                      </button>
                    </div>

                    <button
                      type="button"
                      aria-label="Send message"
                      disabled={!canReply || !replyText.trim() || sendMut.isPending}
                      onClick={() => sendMut.mutate(undefined)}
                      className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#2563eb] text-white hover:bg-[#1d4ed8] transition-colors disabled:opacity-35 disabled:hover:bg-[#2563eb]"
                    >
                      <Send className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </section>

      {/* Optional Progressive-Disclosure Contact Details Drawer */}
      {selectedConv && showDetailsDrawer && (
        <aside className="flex w-[280px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-card)]/40 p-5 space-y-5 overflow-y-auto">
          <div className="flex items-center justify-between">
            <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">Contact details</span>
            <button
              type="button"
              onClick={() => setShowDetailsDrawer(false)}
              className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-col items-center text-center space-y-2">
            <Avatar
              name={getContactDisplayName(selectedConv)}
              url={selectedConv.senderAvatarUrl}
              seed={selectedConv.id}
              size="md"
            />
            <div>
              <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                {getContactDisplayName(selectedConv)}
              </div>
              {getContactHandle(selectedConv) && (
                <div className="text-[12px] text-[var(--text-muted)]">{getContactHandle(selectedConv)}</div>
              )}
            </div>
          </div>

          <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4 text-[12.5px]">
            <div className="space-y-1">
              <label className="text-[11.5px] text-[var(--text-muted)]">Relationship stage</label>
              <select
                value={selectedConv.relationshipStatus}
                onChange={(e) =>
                  updateConvMut.mutate({
                    id: selectedConv.id,
                    patch: { relationshipStatus: e.target.value as typeof selectedConv.relationshipStatus },
                    toast: 'Updated relationship stage.',
                  })
                }
                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-primary)]"
              >
                <option value="new">New</option>
                <option value="general">General</option>
                <option value="potential_client">Potential client</option>
                <option value="interested">Interested</option>
                <option value="demo_requested">Demo requested</option>
                <option value="client">Client</option>
                <option value="do_not_contact">Do not contact</option>
              </select>
            </div>

            {selectedConv.memory?.businessType && (
              <div>
                <div className="text-[11.5px] text-[var(--text-muted)]">Business</div>
                <div className="text-[var(--text-primary)]">{selectedConv.memory.businessType}</div>
              </div>
            )}

            {selectedConv.memory?.websiteRequirements?.length > 0 && (
              <div>
                <div className="text-[11.5px] text-[var(--text-muted)]">Requirements</div>
                <div className="text-[var(--text-secondary)]">
                  {selectedConv.memory.websiteRequirements.join(', ')}
                </div>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Optional Comment-to-DM Rules & Mentions Modal */}
      <Modal
        open={showToolsModal}
        onOpenChange={(open) => setShowToolsModal(open)}
        title="Instagram Comment Rules & Mentions"
        wide
      >
        <InstagramInboxToolsPanel />
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        open={Boolean(confirmDeleteId)}
        onOpenChange={(open) => {
          if (!open) setConfirmDeleteId(null);
        }}
        title="Delete conversation"
      >
        <div className="space-y-4">
          <p className="text-[13px] text-[var(--text-secondary)]">
            Remove this conversation from SocialScout? Messages on Instagram itself are not affected.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setConfirmDeleteId(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={deleteConvMut.isPending}
              onClick={() => confirmDeleteId && deleteConvMut.mutate(confirmDeleteId)}
            >
              Delete
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
