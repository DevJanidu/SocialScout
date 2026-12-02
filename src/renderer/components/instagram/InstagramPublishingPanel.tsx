import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  ExternalLink,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import type { ScheduledMediaType } from '@core/social/meta-instagram-features';
import { getApi } from '@renderer/lib/api';
import { formatRelativeTime } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import { Badge, Button, Card, Input, Select, Textarea, type BadgeTone } from '@renderer/components/ui/primitives';

function postStatusBadge(status: string): { label: string; tone: BadgeTone } {
  if (status === 'published') return { label: 'Published', tone: 'success' };
  if (status === 'processing') return { label: 'Processing', tone: 'info' };
  if (status === 'scheduled') return { label: 'Scheduled', tone: 'info' };
  if (status === 'failed') return { label: 'Failed', tone: 'danger' };
  if (status === 'cancelled') return { label: 'Cancelled', tone: 'neutral' };
  return { label: 'Draft', tone: 'neutral' };
}

export function InstagramPublishingPanel() {
  const qc = useQueryClient();
  const { pushToast, openSettings } = useUIStore();

  const [mediaType, setMediaType] = useState<ScheduledMediaType>('IMAGE');
  const [mediaUrlsText, setMediaUrlsText] = useState('');
  const [caption, setCaption] = useState('');
  const [scheduledFor, setScheduledFor] = useState('');

  const featuresQ = useQuery({
    queryKey: ['meta-ig-features'],
    queryFn: () => getApi().metaInstagram.getFeatureAvailability(),
    refetchInterval: 15_000,
  });

  const postsQ = useQuery({
    queryKey: ['meta-ig-scheduled-posts'],
    queryFn: () => getApi().metaInstagram.listScheduledPosts(),
    refetchInterval: 15_000,
  });

  const createMut = useMutation({
    mutationFn: (publishNow: boolean) => {
      const urls = mediaUrlsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      return getApi().metaInstagram.createOrSchedulePost({
        mediaType,
        mediaUrls: urls,
        caption: caption.trim() || null,
        scheduledFor: publishNow ? null : scheduledFor ? new Date(scheduledFor).toISOString() : null,
        publishNow,
      });
    },
    onSuccess: (post) => {
      void qc.invalidateQueries({ queryKey: ['meta-ig-scheduled-posts'] });
      setMediaUrlsText('');
      setCaption('');
      setScheduledFor('');
      pushToast(
        post.status === 'published' ? 'success' : 'info',
        post.status === 'published'
          ? 'Published to Instagram via Meta Graph API!'
          : `Saved post with status: ${post.status}.`
      );
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const retryMut = useMutation({
    mutationFn: (id: string) => getApi().metaInstagram.executeScheduledPost(id),
    onSuccess: (post) => {
      void qc.invalidateQueries({ queryKey: ['meta-ig-scheduled-posts'] });
      pushToast(post.status === 'published' ? 'success' : 'info', `Post status: ${post.status}`);
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const cancelMut = useMutation({
    mutationFn: (id: string) => getApi().metaInstagram.cancelScheduledPost(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['meta-ig-scheduled-posts'] });
      pushToast('info', 'Scheduled post cancelled.');
    },
  });

  const pubFeature = featuresQ.data?.features.publishing;
  const canPublish = Boolean(pubFeature?.available);
  const posts = postsQ.data ?? [];

  return (
    <div className="space-y-4">
      {!canPublish && (
        <Card className="p-4 border-amber-500/35 bg-amber-500/10 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-[12.5px] text-amber-100">
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-amber-200">Instagram Publishing Unavailable</div>
              <p>{pubFeature?.reason ?? 'Meta setup required before live Instagram publishing is enabled.'}</p>
            </div>
          </div>
          <Button size="sm" variant="secondary" onClick={() => openSettings('social')}>
            Open Social Accounts
          </Button>
        </Card>
      )}

      {/* Composer */}
      <Card className="p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
              Instagram Composer & Scheduler (Meta Official API)
            </h3>
            <p className="text-[12px] text-[var(--text-muted)]">
              Supports Photo, Video, Reels, Carousel (2–10 HTTPS URLs), and Stories. Scheduled posts run locally in SocialScout and call Meta when due.
            </p>
          </div>
          <Badge tone={canPublish ? 'success' : 'warning'}>
            {canPublish ? 'Meta Ready' : pubFeature?.state.replace('_', ' ') ?? 'Setup Required'}
          </Badge>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-[12px] text-[var(--text-secondary)]">Format</label>
            <Select value={mediaType} onChange={(e) => setMediaType(e.target.value as ScheduledMediaType)}>
              <option value="IMAGE">Photo (1 HTTPS image URL)</option>
              <option value="VIDEO">Video (1 HTTPS video URL)</option>
              <option value="REELS">Reel (1 HTTPS video URL)</option>
              <option value="CAROUSEL">Carousel (2–10 HTTPS URLs, one per line)</option>
              <option value="STORIES">Story (1 HTTPS image or video URL)</option>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-[12px] text-[var(--text-secondary)]">Schedule Date & Time (optional)</label>
            <Input
              type="datetime-local"
              value={scheduledFor}
              onChange={(e) => setScheduledFor(e.target.value)}
            />
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-[12px] text-[var(--text-secondary)]">
            Public HTTPS Media URL{mediaType === 'CAROUSEL' ? 's (one per line, 2–10 items)' : ''}
          </label>
          <Textarea
            rows={mediaType === 'CAROUSEL' ? 3 : 2}
            placeholder="https://cdn.yourdomain.com/post-image.jpg"
            value={mediaUrlsText}
            onChange={(e) => setMediaUrlsText(e.target.value)}
          />
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-[12px]">
            <label className="text-[var(--text-secondary)]">Caption</label>
            <span className="text-[var(--text-muted)]">{caption.length} / 2,200</span>
          </div>
          <Textarea
            rows={3}
            placeholder="Write your Instagram caption..."
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            size="sm"
            variant="default"
            disabled={!canPublish || createMut.isPending || !mediaUrlsText.trim()}
            onClick={() => createMut.mutate(true)}
          >
            <Send className="h-3.5 w-3.5" />
            Publish Now
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!canPublish || createMut.isPending || !mediaUrlsText.trim() || !scheduledFor}
            onClick={() => createMut.mutate(false)}
          >
            <Calendar className="h-3.5 w-3.5" />
            Schedule Post
          </Button>
        </div>
      </Card>

      {/* Publishing Calendar / Queue */}
      <Card className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-[14px] font-semibold text-[var(--text-primary)]">
            Publishing Calendar & Status ({posts.length})
          </h4>
        </div>
        {posts.length === 0 ? (
          <p className="text-[12.5px] text-[var(--text-muted)]">
            No scheduled or published Instagram posts yet.
          </p>
        ) : (
          <div className="space-y-2.5">
            {posts.map((p) => {
              const badge = postStatusBadge(p.status);
              return (
                <div
                  key={p.id}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 p-3 flex flex-wrap items-start justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="neutral">{p.mediaType}</Badge>
                      <Badge tone={badge.tone}>{badge.label}</Badge>
                      {p.scheduledFor && (
                        <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-muted)]">
                          <Clock className="h-3 w-3" />
                          Scheduled: {new Date(p.scheduledFor).toLocaleString()}
                        </span>
                      )}
                      {p.publishedAt && (
                        <span className="inline-flex items-center gap-1 text-[11.5px] text-emerald-400">
                          <CheckCircle2 className="h-3 w-3" />
                          Published {formatRelativeTime(p.publishedAt)}
                        </span>
                      )}
                    </div>
                    {p.caption && (
                      <p className="text-[12.5px] text-[var(--text-primary)] line-clamp-2">{p.caption}</p>
                    )}
                    {p.errorMessage && <p className="text-[12px] text-rose-400">{p.errorMessage}</p>}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {p.permalink && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void getApi().window.openExternal(p.permalink!)}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        View
                      </Button>
                    )}
                    {(p.status === 'failed' || p.status === 'scheduled') && canPublish && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={retryMut.isPending}
                        onClick={() => retryMut.mutate(p.id)}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        {p.status === 'failed' ? 'Check & Retry' : 'Publish Now'}
                      </Button>
                    )}
                    {(p.status === 'scheduled' || p.status === 'failed') && (
                      <Button size="sm" variant="ghost" onClick={() => cancelMut.mutate(p.id)}>
                        <X className="h-3.5 w-3.5" />
                        Cancel
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
