import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AtSign,
  ExternalLink,
  Plus,
  RefreshCw,
  Trash2,
  Zap,
} from 'lucide-react';
import { getApi } from '@renderer/lib/api';
import { formatRelativeTime } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import { Badge, Button, Card, Input, Select, Switch, Textarea } from '@renderer/components/ui/primitives';

export function InstagramInboxToolsPanel() {
  const qc = useQueryClient();
  const { pushToast } = useUIStore();
  const [subTab, setSubTab] = useState<'rules' | 'mentions'>('rules');

  const [ruleName, setRuleName] = useState('');
  const [ruleKeyword, setRuleKeyword] = useState('DEMO');
  const [ruleMatchMode, setRuleMatchMode] = useState<'contains' | 'exact'>('contains');
  const [ruleMediaId, setRuleMediaId] = useState('');
  const [ruleReply, setRuleReply] = useState('');

  const featuresQ = useQuery({
    queryKey: ['meta-ig-features'],
    queryFn: () => getApi().metaInstagram.getFeatureAvailability(),
  });

  const rulesQ = useQuery({
    queryKey: ['meta-ig-comment-dm-rules'],
    queryFn: () => getApi().metaInstagram.listCommentDmRules(),
  });

  const mentionsQ = useQuery({
    queryKey: ['meta-ig-mentions'],
    queryFn: () => getApi().metaInstagram.listMentions(false),
  });

  const refreshMentionsMut = useMutation({
    mutationFn: () => getApi().metaInstagram.listMentions(true),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['meta-ig-mentions'] });
      pushToast('success', 'Refreshed Instagram @mentions from Meta.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const createRuleMut = useMutation({
    mutationFn: () =>
      getApi().metaInstagram.createCommentDmRule({
        name: ruleName.trim() || `Keyword: ${ruleKeyword.trim()}`,
        mediaId: ruleMediaId.trim() || null,
        keyword: ruleKeyword.trim(),
        matchMode: ruleMatchMode,
        replyMessage: ruleReply.trim(),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['meta-ig-comment-dm-rules'] });
      setRuleName('');
      setRuleMediaId('');
      setRuleReply('');
      pushToast('success', 'Comment-to-DM rule saved.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const toggleRuleMut = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      getApi().metaInstagram.toggleCommentDmRule(id, enabled),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['meta-ig-comment-dm-rules'] }),
  });

  const deleteRuleMut = useMutation({
    mutationFn: (id: string) => getApi().metaInstagram.deleteCommentDmRule(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['meta-ig-comment-dm-rules'] });
      pushToast('info', 'Comment-to-DM rule deleted.');
    },
  });

  const rulesStatus = featuresQ.data?.features.commentToDmRules;
  const mentionsStatus = featuresQ.data?.features.commentsAndMentions;
  const rules = rulesQ.data ?? [];
  const mentions = mentionsQ.data ?? [];

  return (
    <Card className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
          <button
            type="button"
            onClick={() => setSubTab('rules')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium cursor-pointer ${
              subTab === 'rules'
                ? 'bg-[var(--accent)] text-white'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Zap className="h-3.5 w-3.5" />
            Comment-to-DM Rules ({rules.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('mentions')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium cursor-pointer ${
              subTab === 'mentions'
                ? 'bg-[var(--accent)] text-white'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <AtSign className="h-3.5 w-3.5" />
            Instagram @Mentions ({mentions.length})
          </button>
        </div>

        <Badge tone={(subTab === 'rules' ? rulesStatus?.available : mentionsStatus?.available) ? 'success' : 'warning'}>
          {(subTab === 'rules' ? rulesStatus?.available : mentionsStatus?.available)
            ? 'Meta Ready'
            : 'Meta Setup Required'}
        </Badge>
      </div>

      {subTab === 'rules' && (
        <div className="space-y-3">
          <p className="text-[12px] text-[var(--text-muted)]">
            Trigger one Meta Private Reply when someone comments a keyword (e.g. <code className="text-[11px]">DEMO</code>) on an eligible post or Reel. Follow-up DMs remain locked until the recipient replies within Meta’s messaging window.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <Input
              placeholder="Rule name (e.g. Salon Redesign Demo)"
              value={ruleName}
              onChange={(e) => setRuleName(e.target.value)}
            />
            <div className="flex gap-1.5">
              <Input
                placeholder="Keyword (e.g. DEMO)"
                value={ruleKeyword}
                onChange={(e) => setRuleKeyword(e.target.value)}
              />
              <Select
                className="w-28"
                value={ruleMatchMode}
                onChange={(e) => setRuleMatchMode(e.target.value as 'contains' | 'exact')}
              >
                <option value="contains">Contains</option>
                <option value="exact">Exact word</option>
              </Select>
            </div>
            <Input
              placeholder="Optional Media / Reel ID (blank = all)"
              value={ruleMediaId}
              onChange={(e) => setRuleMediaId(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap gap-2 items-end">
            <div className="flex-1 min-w-[220px]">
              <Textarea
                rows={2}
                placeholder="Private reply message (e.g. Thanks for commenting DEMO! Here is the salon redesign preview link: https://janidudev.com)"
                value={ruleReply}
                onChange={(e) => setRuleReply(e.target.value)}
              />
            </div>
            <Button
              size="sm"
              variant="default"
              disabled={!ruleKeyword.trim() || !ruleReply.trim() || createRuleMut.isPending}
              onClick={() => createRuleMut.mutate()}
            >
              <Plus className="h-3.5 w-3.5" />
              Add Rule
            </Button>
          </div>

          {rules.length > 0 && (
            <div className="space-y-2">
              {rules.map((r) => (
                <div
                  key={r.id}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/25 p-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">{r.name}</span>
                      <Badge tone="info">{r.keyword}</Badge>
                      <Badge tone="neutral">{r.mediaId ? `Media ${r.mediaId}` : 'All posts & Reels'}</Badge>
                      <span className="text-[11px] text-[var(--text-muted)]">Triggered {r.triggeredCount}×</span>
                    </div>
                    <p className="text-[12px] text-[var(--text-secondary)] truncate">{r.replyMessage}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Switch
                      checked={r.enabled}
                      onCheckedChange={(v) => toggleRuleMut.mutate({ id: r.id, enabled: v })}
                    />
                    <Button size="sm" variant="ghost" onClick={() => deleteRuleMut.mutate(r.id)}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'mentions' && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <p className="text-[12px] text-[var(--text-muted)]">
              Supported Instagram @mentions surfaced via Meta Graph API & webhooks.
            </p>
            <Button
              size="sm"
              variant="secondary"
              disabled={!mentionsStatus?.available || refreshMentionsMut.isPending}
              onClick={() => refreshMentionsMut.mutate()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh Mentions
            </Button>
          </div>
          {mentions.length === 0 ? (
            <p className="text-[12px] text-[var(--text-muted)]">No @mentions recorded yet.</p>
          ) : (
            <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
              {mentions.map((m) => (
                <div
                  key={m.id}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/25 p-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-[12px]">
                      <Badge tone="neutral">{m.mentionType}</Badge>
                      {m.authorUsername && <span className="font-medium text-[var(--accent)]">@{m.authorUsername}</span>}
                      <span className="text-[11px] text-[var(--text-muted)]">{formatRelativeTime(m.mentionedAt)}</span>
                    </div>
                    {m.text && <p className="text-[12px] text-[var(--text-primary)] line-clamp-2 mt-0.5">{m.text}</p>}
                  </div>
                  {m.permalink && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void getApi().window.openExternal(m.permalink!)}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
