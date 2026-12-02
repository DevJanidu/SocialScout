import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  Heart,
  Image as ImageIcon,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import type {
  EngagementQueueItemDTO,
  EngagementWorkflowState,
  RelationshipPipelineStage,
} from '@core/social/relationship-engagement-service';
import { getApi } from '@renderer/lib/api';
import { cn, formatRelativeTime } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import { ProviderGlyph } from '@renderer/components/ui/brand-icons';
import { InstagramPublishingPanel } from '@renderer/components/instagram/InstagramPublishingPanel';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  PageHeader,
  Select,
  StatusDot,
  Textarea,
  type BadgeTone,
} from '@renderer/components/ui/primitives';

type EngagementTab = 'queue' | 'relationships' | 'publish';
type StatusFilter = 'ready' | 'prepared' | 'awaiting_verification' | 'confirmed' | 'skipped' | 'failed';

const STAGE_META: Record<RelationshipPipelineStage, { label: string; tone: BadgeTone }> = {
  newly_discovered: { label: 'Discovered', tone: 'neutral' },
  qualified: { label: 'Qualified', tone: 'info' },
  engagement_ready: { label: 'Engagement Ready', tone: 'info' },
  engaged: { label: 'Engaged', tone: 'warning' },
  responded: { label: 'Responded', tone: 'success' },
  outreach_ready: { label: 'Outreach Ready', tone: 'success' },
  contacted: { label: 'Contacted', tone: 'info' },
  interested: { label: 'Interested', tone: 'success' },
  demo_requested: { label: 'Demo Requested', tone: 'success' },
  proposal_sent: { label: 'Proposal Sent', tone: 'info' },
  client_acquired: { label: 'Client Acquired', tone: 'success' },
  not_interested: { label: 'Not Interested', tone: 'neutral' },
  do_not_contact: { label: 'Do Not Contact', tone: 'danger' },
};

function workflowBadge(item: EngagementQueueItemDTO): { label: string; tone: BadgeTone } {
  if (item.actionType === 'profile_review' && item.status === 'reviewed') {
    return { label: 'Profile Reviewed', tone: 'neutral' };
  }
  const map: Record<EngagementWorkflowState, { label: string; tone: BadgeTone }> = {
    comment_prepared: { label: 'Comment Prepared', tone: 'info' },
    like_opportunity: { label: 'Like Opportunity', tone: 'info' },
    ready_for_assisted: { label: 'Ready for Assisted', tone: 'info' },
    post_identified: { label: 'Post Identified', tone: 'warning' },
    profile_verified: { label: 'Profile Verified', tone: 'success' },
    profile_review_required: { label: 'Assisted Profile Review', tone: 'warning' },
    awaiting_verification: { label: 'Awaiting Verification', tone: 'warning' },
    confirmed: { label: 'Confirmed', tone: 'success' },
    skipped: { label: 'Skipped', tone: 'neutral' },
    failed: { label: 'Failed', tone: 'danger' },
  };
  return map[item.workflowState] ?? { label: item.status, tone: 'neutral' };
}

function isReadyItem(item: EngagementQueueItemDTO): boolean {
  return (
    item.status === 'prepared' &&
    item.actionType !== 'profile_review' &&
    (item.workflowState === 'comment_prepared' ||
      item.workflowState === 'like_opportunity' ||
      item.workflowState === 'ready_for_assisted' ||
      item.workflowState === 'post_identified')
  );
}

function formatPublishedDate(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function EngagementPage() {
  const qc = useQueryClient();
  const { pushToast, openSettings } = useUIStore();
  const [tab, setTab] = useState<EngagementTab>('queue');
  const [platformFilter, setPlatformFilter] = useState<'all' | 'instagram' | 'tiktok'>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('prepared');
  const [stageFilter, setStageFilter] = useState<string>('all');
  const [editedTexts, setEditedTexts] = useState<Record<string, string>>({});

  const queueQ = useQuery({
    queryKey: ['relationship-queue'],
    queryFn: () => getApi().relationships.listQueue(),
    refetchInterval: 10_000,
  });

  const relsQ = useQuery({
    queryKey: ['relationships-list'],
    queryFn: () => getApi().relationships.list(),
    refetchInterval: 15_000,
  });

  const browserConnsQ = useQuery({
    queryKey: ['browser-connections'],
    queryFn: () => getApi().browserConnections.list(),
    refetchInterval: 8_000,
  });

  const openUrlMut = useMutation({
    mutationFn: async ({ platform, url }: { platform: 'instagram' | 'tiktok'; url: string }) => {
      // Instagram Playwright automation is removed — open Instagram directly in user's normal browser!
      if (platform === 'instagram') {
        await getApi().window.openExternal(url);
        return { opened: true, verificationRequired: false, message: 'Opened Instagram in your default browser for manual review.' };
      }
      return getApi().browserConnections.openAssistedUrl(platform, url);
    },
    onSuccess: (res) => {
      if (res.verificationRequired) {
        void qc.invalidateQueries({ queryKey: ['browser-connections'] });
        void qc.invalidateQueries({ queryKey: ['relationship-queue'] });
        pushToast('info', res.message || 'Verification required. Complete verification in the browser window.');
      } else {
        pushToast('info', res.message || 'Opened in your browser.');
      }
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

  const confirmMut = useMutation({
    mutationFn: ({ id, text }: { id: string; text?: string }) =>
      getApi().relationships.confirmQueueItem(id, text, 'user_confirmed'),
    onSuccess: (updated) => {
      void qc.invalidateQueries({ queryKey: ['relationship-queue'] });
      void qc.invalidateQueries({ queryKey: ['relationships-list'] });
      if (updated.actionType === 'profile_review') {
        pushToast('info', 'Marked profile review as checked (does not count as a social interaction).');
      } else {
        pushToast('success', `Confirmed ${updated.actionType} interaction for ${updated.businessName}.`);
      }
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const skipMut = useMutation({
    mutationFn: (id: string) => getApi().relationships.skipQueueItem(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['relationship-queue'] });
      pushToast('info', 'Engagement item skipped.');
    },
  });

  const researchBizMut = useMutation({
    mutationFn: ({ businessId, platform }: { businessId: string; platform: 'instagram' | 'tiktok' }) =>
      getApi().relationships.researchBusiness({ businessId, platform, forceRefresh: true }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['relationship-queue'] });
      void qc.invalidateQueries({ queryKey: ['browser-connections'] });
      if (res.availability === 'verification_challenge') {
        pushToast('info', res.skippedReason || 'Platform verification required. Complete check in browser to resume.');
      } else if (res.postsIdentified > 0) {
        pushToast(
          'success',
          `Verified profile and researched ${res.postsIdentified} post(s): ${res.likesPrepared} like(s), ${res.commentsPrepared} comment draft(s).`
        );
      } else if (res.profilesUnavailable > 0) {
        pushToast('info', res.skippedReason || 'Profile unavailable or mismatched.');
      } else {
        pushToast('info', res.skippedReason || 'Profile checked; no accessible recent posts found yet.');
      }
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const regenerateMut = useMutation({
    mutationFn: (id: string) => getApi().relationships.regenerateComment(id),
    onSuccess: (item) => {
      void qc.invalidateQueries({ queryKey: ['relationship-queue'] });
      if (item.suggestedText) {
        setEditedTexts((prev) => ({ ...prev, [item.id]: item.suggestedText! }));
        pushToast('success', 'Generated contextual AI comment draft.');
      } else {
        pushToast('info', item.reason || 'Draft held until AI or post context is available.');
      }
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const backfillMut = useMutation({
    mutationFn: () => getApi().relationships.backfillQueue(12),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['relationship-queue'] });
      void qc.invalidateQueries({ queryKey: ['relationships-list'] });
      void qc.invalidateQueries({ queryKey: ['browser-connections'] });
      const parts: string[] = [];
      if (res.profilesVerified > 0) parts.push(`${res.profilesVerified} verified`);
      if (res.postsIdentified > 0) parts.push(`${res.postsIdentified} post(s)`);
      if (res.likesPrepared > 0) parts.push(`${res.likesPrepared} like(s)`);
      if (res.commentsPrepared > 0) parts.push(`${res.commentsPrepared} comment(s)`);
      if (res.profileReviewsPrepared > 0) parts.push(`${res.profileReviewsPrepared} profile review(s)`);
      if (res.profilesUnavailable > 0) parts.push(`${res.profilesUnavailable} unavailable skipped`);
      if (res.tiktokPausedForVerification) parts.push('TikTok paused for verification');
      pushToast(
        parts.length > 0 ? 'success' : 'info',
        parts.length > 0
          ? `Researched ${res.businessesProcessed} lead(s): ${parts.join(', ')}.`
          : 'All eligible qualified leads have already been checked.'
      );
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const prepareOutreachMut = useMutation({
    mutationFn: (input: { businessId: string; platform: 'instagram' | 'tiktok' }) =>
      getApi().relationships.prepareOutreach(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['relationship-queue'] });
      setTab('queue');
      setStatusFilter('ready');
      pushToast('success', 'Personalized outreach draft prepared and added to Engagement Queue.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const signalMut = useMutation({
    mutationFn: ({ businessId, signal }: { businessId: string; signal: 'reply' | 'dm' | 'interest' }) =>
      getApi().relationships.recordSignal(businessId, signal),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['relationships-list'] });
      pushToast('success', 'Engagement signal recorded and relationship stage updated.');
    },
  });

  const stageMut = useMutation({
    mutationFn: ({ businessId, stage }: { businessId: string; stage: RelationshipPipelineStage }) =>
      getApi().relationships.updateStage(businessId, stage),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['relationships-list'] });
      pushToast('info', 'Relationship stage updated.');
    },
  });

  const allItems = queueQ.data ?? [];
  const relationships = relsQ.data ?? [];
  const browserConns = browserConnsQ.data ?? [];
  const igBrowser = browserConns.find((c) => c.platform === 'instagram');
  const ttBrowser = browserConns.find((c) => c.platform === 'tiktok');
  const verificationAlerts = browserConns.filter((c) => c.verificationState === 'verification_required');

  const counts = useMemo(() => {
    const byPlatform = platformFilter === 'all' ? allItems : allItems.filter((i) => i.platform === platformFilter);
    return {
      ready: byPlatform.filter(isReadyItem).length,
      prepared: byPlatform.filter(
        (i) => i.status === 'prepared' && i.workflowState !== 'awaiting_verification'
      ).length,
      awaiting_verification: byPlatform.filter((i) => i.workflowState === 'awaiting_verification').length,
      confirmed: byPlatform.filter(
        (i) => i.status === 'confirmed' && i.actionType !== 'profile_review'
      ).length,
      skipped: byPlatform.filter((i) => i.status === 'skipped' || i.workflowState === 'skipped').length,
      failed: byPlatform.filter((i) => i.status === 'failed' || i.workflowState === 'failed').length,
      profileReviews: byPlatform.filter(
        (i) => i.actionType === 'profile_review' && i.status === 'prepared' && i.workflowState !== 'awaiting_verification'
      ).length,
    };
  }, [allItems, platformFilter]);

  const filteredQueue = useMemo(() => {
    return allItems.filter((item) => {
      if (platformFilter !== 'all' && item.platform !== platformFilter) return false;
      if (statusFilter === 'ready') return isReadyItem(item);
      if (statusFilter === 'prepared') {
        return item.status === 'prepared' && item.workflowState !== 'awaiting_verification';
      }
      if (statusFilter === 'awaiting_verification') return item.workflowState === 'awaiting_verification';
      if (statusFilter === 'confirmed') return item.status === 'confirmed' && item.actionType !== 'profile_review';
      if (statusFilter === 'skipped') return item.status === 'skipped' || item.workflowState === 'skipped';
      if (statusFilter === 'failed') return item.status === 'failed' || item.workflowState === 'failed';
      return true;
    });
  }, [allItems, platformFilter, statusFilter]);

  const filteredRels = useMemo(() => {
    return relationships.filter((r) => stageFilter === 'all' || r.stage === stageFilter);
  }, [relationships, stageFilter]);

  const handleCopy = (text: string) => {
    void navigator.clipboard.writeText(text);
    pushToast('success', 'Copied to clipboard.');
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Engagement & Relationship Warm-Up"
        subtitle="Verified profiles, recent post research, natural AI comments, and honest interaction confirmation tracking."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="default"
              disabled={backfillMut.isPending}
              onClick={() => backfillMut.mutate()}
            >
              <Sparkles className={cn('h-3.5 w-3.5', backfillMut.isPending && 'animate-pulse')} />
              {backfillMut.isPending ? 'Researching Profiles...' : 'Research Qualified Leads'}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => openSettings('social')}>
              <StatusDot
                tone={
                  igBrowser?.status === 'connected' || ttBrowser?.status === 'connected'
                    ? 'success'
                    : 'warning'
                }
              />
              <span className="ml-1">
                IG{' '}
                {igBrowser?.verificationState === 'verification_required'
                  ? 'Verify'
                  : igBrowser?.status === 'connected'
                    ? 'Connected'
                    : 'Off'}{' '}
                · TT{' '}
                {ttBrowser?.verificationState === 'verification_required'
                  ? 'Verify'
                  : ttBrowser?.status === 'connected'
                    ? 'Connected'
                    : 'Off'}
              </span>
            </Button>
          </div>
        }
      />

      {/* Verification Challenge Alert Banner (e.g., TikTok slider challenge) */}
      {verificationAlerts.map((alertConn) => (
        <Card
          key={alertConn.platform}
          className="border-amber-500/45 bg-amber-500/10 p-4 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-3 min-w-0 flex-1">
            <ShieldAlert className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-0.5 min-w-0">
              <div className="text-[14px] font-semibold text-amber-200">
                {alertConn.platform === 'tiktok' ? 'TikTok verification required' : 'Instagram verification required'}
              </div>
              <p className="text-[12.5px] text-amber-100/85">
                {alertConn.verificationReason ||
                  'A platform verification challenge appeared. Affected tasks are paused safely while your other platform and inbox continue unaffected.'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              size="sm"
              variant="default"
              disabled={openVerifyMut.isPending}
              onClick={() => openVerifyMut.mutate(alertConn.platform)}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open Browser
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={verifyResumeMut.isPending}
              onClick={() => verifyResumeMut.mutate(alertConn.platform)}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Verify & Resume
            </Button>
          </div>
        </Card>
      ))}

      {/* Main View Tabs & Compact Summary Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
          <button
            type="button"
            onClick={() => setTab('queue')}
            className={cn(
              'flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-[13px] font-medium transition-colors cursor-pointer',
              tab === 'queue'
                ? 'bg-[var(--accent)] text-white'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            )}
          >
            <Heart className="h-3.5 w-3.5" />
            Engagement Queue ({counts.prepared})
          </button>
          <button
            type="button"
            onClick={() => setTab('relationships')}
            className={cn(
              'flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-[13px] font-medium transition-colors cursor-pointer',
              tab === 'relationships'
                ? 'bg-[var(--accent)] text-white'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            )}
          >
            <Users className="h-3.5 w-3.5" />
            Relationship Pipeline ({relationships.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('publish')}
            className={cn(
              'flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-[13px] font-medium transition-colors cursor-pointer',
              tab === 'publish'
                ? 'bg-[var(--accent)] text-white'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            )}
          >
            <Send className="h-3.5 w-3.5" />
            Publish & Schedule
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <Badge tone="info">Ready Drafts: {counts.ready}</Badge>
          {counts.profileReviews > 0 && <Badge tone="warning">Profile Reviews: {counts.profileReviews}</Badge>}
          {counts.awaiting_verification > 0 && (
            <Badge tone="warning">Awaiting Verification: {counts.awaiting_verification}</Badge>
          )}
          <Badge tone="success">Confirmed Interactions: {counts.confirmed}</Badge>
        </div>
      </div>

      {tab === 'queue' && (
        <div className="space-y-3.5">
          {/* Status Filter Pills + Platform Dropdown */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['ready', 'Ready', counts.ready],
                  ['prepared', 'Prepared', counts.prepared],
                  ['awaiting_verification', 'Awaiting Verification', counts.awaiting_verification],
                  ['confirmed', 'Confirmed', counts.confirmed],
                  ['skipped', 'Skipped', counts.skipped],
                  ['failed', 'Failed', counts.failed],
                ] as Array<[StatusFilter, string, number]>
              ).map(([id, label, count]) => (
                <button
                  key={id}
                  type="button"
                  data-engagement-filter={id}
                  onClick={() => setStatusFilter(id)}
                  className={cn(
                    'rounded-full px-3 py-1 text-[12px] font-medium transition-colors cursor-pointer',
                    statusFilter === id
                      ? 'bg-[var(--accent)] text-white'
                      : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
                  )}
                >
                  {label} ({count})
                </button>
              ))}
            </div>

            <Select
              className="w-40"
              value={platformFilter}
              onChange={(e) => setPlatformFilter(e.target.value as 'all' | 'instagram' | 'tiktok')}
            >
              <option value="all">All Platforms</option>
              <option value="instagram">Instagram</option>
              <option value="tiktok">TikTok</option>
            </Select>
          </div>

          {filteredQueue.length === 0 ? (
            <EmptyState
              icon={Heart}
              title={
                statusFilter === 'ready'
                  ? 'No post-ready engagement drafts in this view'
                  : `No items in "${statusFilter.replace(/_/g, ' ')}"`
              }
              description="Click Research Qualified Leads to verify social profiles via your persistent browser, collect up to 2 recent posts per business, and generate natural AI comments."
              action={
                <Button size="sm" variant="default" disabled={backfillMut.isPending} onClick={() => backfillMut.mutate()}>
                  <Sparkles className="h-3.5 w-3.5" />
                  Research Qualified Leads
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
              {filteredQueue.map((item) => {
                const draftText = editedTexts[item.id] ?? item.suggestedText ?? '';
                const badge = workflowBadge(item);
                const openTarget = item.postUrl || item.profileUrl;
                const publishedLabel = formatPublishedDate(item.postPublishedAt);
                const isProfileReview = item.actionType === 'profile_review';
                const isAwaitingVerification = item.workflowState === 'awaiting_verification';
                const isCommentOrOutreach = item.actionType === 'comment' || item.actionType === 'outreach';

                return (
                  <Card
                    key={item.id}
                    className={cn(
                      'p-4 flex flex-col justify-between gap-3',
                      isAwaitingVerification && 'border-amber-500/35 bg-amber-500/5'
                    )}
                  >
                    <div className="space-y-3">
                      {/* Compact Card Header */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <div className="mt-0.5 rounded-lg bg-[var(--bg-surface)] p-1.5 border border-[var(--border-subtle)] shrink-0">
                            <ProviderGlyph provider={item.platform} className="h-4 w-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[14px] font-semibold text-[var(--text-primary)] truncate">
                                {item.businessName}
                              </span>
                              {item.verifiedHandle && (
                                <span className="text-[12px] text-[var(--accent)] font-medium">
                                  @{item.verifiedHandle}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-muted)] mt-0.5">
                              <span className="capitalize">{item.platform}</span>
                              {item.businessIndustry && <span>· {item.businessIndustry}</span>}
                              {item.businessCity && <span>· {item.businessCity}</span>}
                              <span>· {item.previousInteractionsCount} confirmed</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <Badge tone={badge.tone}>{badge.label}</Badge>
                          {item.confirmationSource === 'user_confirmed' && item.status === 'confirmed' && (
                            <span className="text-[10.5px] text-emerald-400">User confirmed</span>
                          )}
                          {item.confirmationSource === 'platform_verified' && item.status === 'confirmed' && (
                            <span className="text-[10.5px] text-emerald-400">Platform verified</span>
                          )}
                        </div>
                      </div>

                      {/* Verified Post Preview + Caption + AI Analysis */}
                      {item.postUrl && (
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-2.5 flex gap-3">
                          {item.postThumbnailUrl ? (
                            <img
                              src={item.postThumbnailUrl}
                              alt={`Post preview for ${item.businessName}`}
                              className="h-16 w-16 rounded-md object-cover border border-[var(--border-subtle)] shrink-0 bg-[var(--bg-surface)]"
                              loading="lazy"
                              onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = 'none';
                              }}
                            />
                          ) : (
                            <div className="h-16 w-16 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-center shrink-0 text-[var(--text-muted)]">
                              <ImageIcon className="h-5 w-5" />
                            </div>
                          )}
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                              <Badge tone="neutral" className="text-[10.5px] py-0">
                                {item.postType ? item.postType.toUpperCase() : 'POST'}
                              </Badge>
                              {publishedLabel && (
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="h-3 w-3" />
                                  {publishedLabel}
                                </span>
                              )}
                            </div>
                            {item.postCaption ? (
                              <p className="text-[12.5px] text-[var(--text-primary)] line-clamp-3 leading-snug">
                                {item.postCaption}
                              </p>
                            ) : (
                              <p className="text-[12px] text-[var(--text-muted)] italic">
                                Post verified. Caption text unavailable from platform preview.
                              </p>
                            )}
                          </div>
                        </div>
                      )}

                      {/* AI Analysis Summary */}
                      {item.aiAnalysisSummary && (
                        <div className="rounded-lg border border-[var(--accent)]/20 bg-[var(--accent)]/5 px-3 py-2 text-[12px] text-[var(--text-secondary)]">
                          <span className="font-semibold text-[var(--text-primary)]">AI Analysis: </span>
                          {item.aiAnalysisSummary}
                        </div>
                      )}

                      {/* Comment / Outreach Editor (ONLY for comment & outreach items — NEVER for profile_review!) */}
                      {isCommentOrOutreach && !isAwaitingVerification && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                              {item.actionType === 'outreach' ? 'Prepared Outreach Message' : 'Prepared Contextual Comment'}
                            </span>
                            {item.actionType === 'comment' && item.status === 'prepared' && (
                              <button
                                type="button"
                                disabled={regenerateMut.isPending}
                                onClick={() => regenerateMut.mutate(item.id)}
                                className="inline-flex items-center gap-1 text-[11.5px] text-[var(--accent)] hover:underline cursor-pointer disabled:opacity-50"
                              >
                                <RefreshCw className={cn('h-3 w-3', regenerateMut.isPending && 'animate-spin')} />
                                {draftText ? 'Regenerate' : 'Generate AI Comment'}
                              </button>
                            )}
                          </div>
                          {draftText || item.status === 'prepared' ? (
                            <Textarea
                              rows={2}
                              className="max-h-32 text-[13px]"
                              placeholder={
                                item.reason ||
                                'Waiting for AI draft or post context. Click Generate AI Comment or write your own natural comment.'
                              }
                              value={draftText}
                              disabled={item.status === 'confirmed' || item.status === 'skipped'}
                              onChange={(e) => setEditedTexts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                            />
                          ) : null}
                        </div>
                      )}

                      {/* Assisted Profile Review Guidance (clean card, NO empty textarea!) */}
                      {isProfileReview && !isAwaitingVerification && (
                        <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2.5 text-[12.5px] text-[var(--text-secondary)] space-y-1">
                          <div className="flex items-center gap-1.5 font-medium text-amber-300">
                            <Eye className="h-3.5 w-3.5" />
                            <span>Assisted Profile Review (No automatic post draft yet)</span>
                          </div>
                          <p className="text-[12px] text-[var(--text-muted)] leading-relaxed">
                            {item.reason ||
                              'Recent posts could not be extracted automatically. Open the profile to inspect recent posts or re-run profile research.'}
                          </p>
                        </div>
                      )}

                      {/* Verification Paused Explanation */}
                      {isAwaitingVerification && (
                        <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200 flex items-start gap-2">
                          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
                          <span>
                            {item.errorMessage ||
                              item.reason ||
                              `${item.platform === 'tiktok' ? 'TikTok' : 'Instagram'} verification required before continuing this task.`}
                          </span>
                        </div>
                      )}

                      {/* Non-review reason note for likes or failed items */}
                      {!isProfileReview && !isAwaitingVerification && (item.errorMessage || (item.actionType === 'like' && item.reason)) && (
                        <div className="text-[12px] text-[var(--text-muted)]">
                          {item.errorMessage || item.reason}
                        </div>
                      )}
                    </div>

                    {/* Compact Action Footer */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--border-subtle)]">
                      {isAwaitingVerification ? (
                        <>
                          <Button
                            size="sm"
                            variant="default"
                            disabled={openVerifyMut.isPending}
                            onClick={() => openVerifyMut.mutate(item.platform)}
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            Open Browser
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={verifyResumeMut.isPending}
                            onClick={() => verifyResumeMut.mutate(item.platform)}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Verify & Resume
                          </Button>
                        </>
                      ) : (
                        <>
                          {openTarget && (
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={openUrlMut.isPending}
                              onClick={() => openUrlMut.mutate({ platform: item.platform, url: openTarget })}
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                              {item.postUrl ? 'Open Post' : 'Open Profile'}
                            </Button>
                          )}

                          {isProfileReview && item.status === 'prepared' && (
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={researchBizMut.isPending}
                              onClick={() =>
                                researchBizMut.mutate({ businessId: item.businessId, platform: item.platform })
                              }
                            >
                              <Search className="h-3.5 w-3.5" />
                              Re-check Posts
                            </Button>
                          )}

                          {isCommentOrOutreach && draftText.trim() && (
                            <Button size="sm" variant="ghost" onClick={() => handleCopy(draftText)}>
                              <Copy className="h-3.5 w-3.5" />
                              Copy Comment
                            </Button>
                          )}

                          {item.status === 'prepared' && (
                            <>
                              <Button
                                size="sm"
                                variant={isProfileReview ? 'secondary' : 'default'}
                                disabled={
                                  confirmMut.isPending ||
                                  (item.actionType === 'comment' && !draftText.trim())
                                }
                                onClick={() =>
                                  confirmMut.mutate({
                                    id: item.id,
                                    text: isCommentOrOutreach ? draftText : undefined,
                                  })
                                }
                              >
                                <Check className="h-3.5 w-3.5" />
                                {isProfileReview
                                  ? 'Mark Reviewed'
                                  : item.actionType === 'like'
                                    ? 'Confirm Like'
                                    : item.actionType === 'comment'
                                      ? 'Confirm Comment'
                                      : 'Confirm Outreach'}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={skipMut.isPending}
                                onClick={() => skipMut.mutate(item.id)}
                              >
                                <X className="h-3.5 w-3.5" />
                                Skip
                              </Button>
                            </>
                          )}
                        </>
                      )}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'relationships' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Select className="w-52" value={stageFilter} onChange={(e) => setStageFilter(e.target.value)}>
              <option value="all">All Relationship Stages</option>
              {Object.entries(STAGE_META).map(([key, meta]) => (
                <option key={key} value={key}>
                  {meta.label}
                </option>
              ))}
            </Select>
          </div>

          {filteredRels.length === 0 ? (
            <EmptyState
              icon={Users}
              title="No businesses in this relationship stage"
              description="Qualified social businesses automatically enter the relationship pipeline and advance only after confirmed interactions or genuine reply signals."
            />
          ) : (
            <div className="space-y-3">
              {filteredRels.map((rel) => {
                const meta = STAGE_META[rel.stage] ?? { label: rel.stage, tone: 'neutral' as BadgeTone };
                const preferredPlatform: 'instagram' | 'tiktok' = rel.instagramUrl ? 'instagram' : 'tiktok';

                return (
                  <Card key={rel.businessId} className="p-4 space-y-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                            {rel.businessName}
                          </span>
                          <Badge tone={meta.tone}>{meta.label}</Badge>
                          {rel.strongSignalDetected && <Badge tone="success">Strong Signal</Badge>}
                          {rel.contactOptedOut && <Badge tone="danger">Opted Out</Badge>}
                        </div>
                        <div className="text-[12px] text-[var(--text-muted)] mt-0.5">
                          {rel.industry} · {[rel.city, rel.country].filter(Boolean).join(', ')} · Updated{' '}
                          {formatRelativeTime(rel.updatedAt)}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                        <Badge tone="neutral">Likes: {rel.confirmedLikesCount}</Badge>
                        <Badge tone="neutral">Comments: {rel.confirmedCommentsCount}</Badge>
                        <Badge tone="neutral">Replies/DMs: {rel.businessRepliesCount + rel.incomingMessagesCount}</Badge>
                        <Badge tone="neutral">Outreach: {rel.outreachAttemptsCount}</Badge>
                      </div>
                    </div>

                    <div className="text-[12.5px] text-[var(--text-secondary)]">{rel.stageReason}</div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {!rel.contactOptedOut && (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={signalMut.isPending}
                            onClick={() => signalMut.mutate({ businessId: rel.businessId, signal: 'reply' })}
                          >
                            <MessageSquare className="h-3.5 w-3.5" />
                            Record Reply Signal
                          </Button>
                          <Button
                            size="sm"
                            variant="default"
                            disabled={prepareOutreachMut.isPending}
                            onClick={() =>
                              prepareOutreachMut.mutate({ businessId: rel.businessId, platform: preferredPlatform })
                            }
                          >
                            <Send className="h-3.5 w-3.5" />
                            Prepare Outreach
                          </Button>
                        </>
                      )}
                      <Select
                        className="w-44"
                        value={rel.stage}
                        onChange={(e) =>
                          stageMut.mutate({
                            businessId: rel.businessId,
                            stage: e.target.value as RelationshipPipelineStage,
                          })
                        }
                      >
                        {Object.entries(STAGE_META).map(([key, m]) => (
                          <option key={key} value={key}>
                            {m.label}
                          </option>
                        ))}
                      </Select>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}
      {tab === 'publish' && <InstagramPublishingPanel />}
    </div>
  );
}
