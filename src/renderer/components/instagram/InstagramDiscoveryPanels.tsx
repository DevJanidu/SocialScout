import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BookmarkPlus,
  ExternalLink,
  Hash,
  Search,
} from 'lucide-react';
import type { MetaBusinessDiscoveryProfileDTO } from '@core/social/meta-instagram-features';
import { getApi } from '@renderer/lib/api';
import { formatNumber } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import { Badge, Button, Card, Input, Select } from '@renderer/components/ui/primitives';

export function InstagramDiscoveryPanels({
  leads,
}: {
  leads: Array<{ id: string; businessName: string }>;
}) {
  const qc = useQueryClient();
  const { pushToast, openSettings } = useUIStore();

  // Business Discovery state
  const [lookupHandle, setLookupHandle] = useState('');
  const [bdResult, setBdResult] = useState<MetaBusinessDiscoveryProfileDTO | null>(null);
  const [targetLeadId, setTargetLeadId] = useState('');

  // Hashtag Search state
  const [hashtagInput, setHashtagInput] = useState('');
  const [hashtagTab, setHashtagTab] = useState<'recent' | 'top'>('recent');

  const featuresQ = useQuery({
    queryKey: ['meta-ig-features'],
    queryFn: () => getApi().metaInstagram.getFeatureAvailability(),
  });

  const quotaQ = useQuery({
    queryKey: ['meta-ig-hashtag-quota'],
    queryFn: () => getApi().metaInstagram.getHashtagQuota(),
  });

  const bdMut = useMutation({
    mutationFn: () => getApi().metaInstagram.lookupBusinessDiscovery(lookupHandle.trim()),
    onSuccess: (res) => {
      setBdResult(res);
      pushToast('success', `Found public Instagram profile @${res.username}.`);
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const saveToLeadMut = useMutation({
    mutationFn: () =>
      getApi().metaInstagram.saveBusinessDiscoveryToLead({
        leadId: targetLeadId,
        profile: bdResult!,
      }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['social-leads'] });
      pushToast('success', `Saved @${bdResult?.username} and ${res.postsSaved} media item(s) to lead.`);
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const hashtagMut = useMutation({
    mutationFn: () =>
      getApi().metaInstagram.searchHashtag({
        hashtag: hashtagInput.trim(),
        tab: hashtagTab,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['meta-ig-hashtag-quota'] });
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const bdStatus = featuresQ.data?.features.businessDiscovery;
  const hashStatus = featuresQ.data?.features.hashtagSearch;
  const quota = hashtagMut.data?.quota ?? quotaQ.data;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* 6. Business Discovery */}
      <Card className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Instagram Business Discovery
            </h3>
            <p className="text-[12px] text-[var(--text-muted)]">
              Look up a known public Business or Creator handle via Meta’s official Business Discovery API and attach it to a lead.
            </p>
          </div>
          <Badge tone={bdStatus?.available ? 'success' : 'warning'}>
            {bdStatus?.available ? 'Ready' : bdStatus?.state.replace('_', ' ') ?? 'Setup Required'}
          </Badge>
        </div>

        {!bdStatus?.available && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200 flex items-center justify-between gap-2">
            <span>{bdStatus?.reason ?? 'Connect Meta Unified Login to use Business Discovery.'}</span>
            <Button size="sm" variant="ghost" onClick={() => openSettings('social')}>
              Setup
            </Button>
          </div>
        )}

        <div className="flex gap-2">
          <Input
            placeholder="@username (Business or Creator)"
            value={lookupHandle}
            onChange={(e) => setLookupHandle(e.target.value)}
            disabled={!bdStatus?.available}
          />
          <Button
            size="sm"
            variant="default"
            disabled={!bdStatus?.available || !lookupHandle.trim() || bdMut.isPending}
            onClick={() => bdMut.mutate()}
          >
            <Search className="h-3.5 w-3.5" />
            Lookup
          </Button>
        </div>

        {bdResult && (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  {bdResult.name || bdResult.username}{' '}
                  <span className="text-[var(--accent)]">@{bdResult.username}</span>
                </div>
                <div className="text-[11.5px] text-[var(--text-muted)]">
                  Followers: {bdResult.followersCount !== null ? formatNumber(bdResult.followersCount) : '—'} · Posts:{' '}
                  {bdResult.mediaCount !== null ? formatNumber(bdResult.mediaCount) : '—'}
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void getApi().window.openExternal(`https://www.instagram.com/${encodeURIComponent(bdResult.username)}/`)
                }
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open
              </Button>
            </div>
            {bdResult.biography && (
              <p className="text-[12px] text-[var(--text-secondary)] line-clamp-2">{bdResult.biography}</p>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[var(--border-subtle)]">
              <Select
                className="flex-1 min-w-[160px]"
                value={targetLeadId}
                onChange={(e) => setTargetLeadId(e.target.value)}
              >
                <option value="">Select existing lead to attach...</option>
                {leads.slice(0, 60).map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.businessName}
                  </option>
                ))}
              </Select>
              <Button
                size="sm"
                variant="secondary"
                disabled={!targetLeadId || saveToLeadMut.isPending}
                onClick={() => saveToLeadMut.mutate()}
              >
                <BookmarkPlus className="h-3.5 w-3.5" />
                Save to Lead
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* 7. Hashtag Search (Read-Only, Gated on Instagram Public Content Access) */}
      <Card className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Instagram Hashtag Search (Read-Only)
            </h3>
            <p className="text-[12px] text-[var(--text-muted)]">
              Browse recent & top public posts. Limited by Meta to 30 unique hashtags per connected account every 7 days.
            </p>
          </div>
          <Badge tone={hashStatus?.available ? 'success' : 'warning'}>
            {hashStatus?.available
              ? `${quota?.remaining ?? 30}/30 left (7d)`
              : hashStatus?.state === 'approval_required'
                ? 'App Review Required'
                : 'Setup Required'}
          </Badge>
        </div>

        {!hashStatus?.available && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200 flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
            <span>{hashStatus?.reason}</span>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Input
            className="flex-1 min-w-[140px]"
            placeholder="#salondesign"
            value={hashtagInput}
            onChange={(e) => setHashtagInput(e.target.value)}
            disabled={!hashStatus?.available}
          />
          <Select
            className="w-28"
            value={hashtagTab}
            onChange={(e) => setHashtagTab(e.target.value as 'recent' | 'top')}
            disabled={!hashStatus?.available}
          >
            <option value="recent">Recent</option>
            <option value="top">Top</option>
          </Select>
          <Button
            size="sm"
            variant="default"
            disabled={!hashStatus?.available || !hashtagInput.trim() || hashtagMut.isPending}
            onClick={() => hashtagMut.mutate()}
          >
            <Hash className="h-3.5 w-3.5" />
            Search
          </Button>
        </div>

        {hashtagMut.data && (
          <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
            {hashtagMut.data.posts.map((p) => (
              <div
                key={p.id}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/25 p-2.5 flex items-center justify-between gap-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[12px] text-[var(--text-primary)] line-clamp-2">
                    {p.caption || 'Public Instagram post'}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                    {p.mediaType ?? 'POST'}
                    {p.likeCount !== null ? ` · ${formatNumber(p.likeCount)} likes` : ''}
                    {p.commentsCount !== null ? ` · ${formatNumber(p.commentsCount)} comments` : ''}
                  </div>
                </div>
                {p.permalink && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void getApi().window.openExternal(p.permalink!)}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Instagram
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
