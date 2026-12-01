import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ExternalLink,
  Heart,
  MessageSquare,
  Send,
  SkipForward,
  Sparkles,
  Users,
} from 'lucide-react';
import type { RelationshipPipelineStage } from '@core/social/relationship-engagement-service';

const RELATIONSHIP_STAGES: readonly RelationshipPipelineStage[] = [
  'newly_discovered',
  'qualified',
  'engagement_ready',
  'engaged',
  'responded',
  'outreach_ready',
  'contacted',
  'interested',
  'demo_requested',
  'proposal_sent',
  'client_acquired',
  'not_interested',
  'do_not_contact',
];
import { getApi } from '@renderer/lib/api';
import { useUIStore } from '@renderer/stores/ui-store';
import { ProviderGlyph } from '@renderer/components/ui/brand-icons';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  PageContainer,
  PageHeader,
  Select,
  Textarea,
  type BadgeTone,
} from '@renderer/components/ui/primitives';

type WorkspaceTab = 'instagram_queue' | 'tiktok_queue' | 'outreach' | 'pipeline';

function stageLabel(s: string): string {
  return s
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function stageTone(stage: RelationshipPipelineStage): BadgeTone {
  if (['interested', 'demo_requested', 'proposal_sent', 'client_acquired'].includes(stage)) return 'success';
  if (['responded', 'outreach_ready', 'contacted'].includes(stage)) return 'info';
  if (['engaged', 'engagement_ready', 'qualified'].includes(stage)) return 'warning';
  if (['do_not_contact', 'not_interested'].includes(stage)) return 'danger';
  return 'neutral';
}

export function EngagementPage() {
  const qc = useQueryClient();
  const { pushToast } = useUIStore();
  const [tab, setTab] = useState<WorkspaceTab>('instagram_queue');
  const [stageFilter, setStageFilter] = useState<string>('all');
  const [editedTexts, setEditedTexts] = useState<Record<string, string>>({});

  const queueQ = useQuery({
    queryKey: ['engagement-queue'],
    queryFn: () => getApi().relationships.listQueue(),
    refetchInterval: 8000,
  });

  const relsQ = useQuery({
    queryKey: ['business-relationships', stageFilter],
    queryFn: () => getApi().relationships.list(stageFilter),
    refetchInterval: 8000,
  });

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['engagement-queue'] });
    void qc.invalidateQueries({ queryKey: ['business-relationships'] });
  };

  const confirmMut = useMutation({
    mutationFn: ({ id, text }: { id: string; text?: string }) =>
      getApi().relationships.confirmQueueItem(id, text),
    onSuccess: () => {
      invalidate();
      pushToast('success', 'Confirmed interaction recorded in relationship history.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const skipMut = useMutation({
    mutationFn: (id: string) => getApi().relationships.skipQueueItem(id),
    onSuccess: () => {
      invalidate();
      pushToast('info', 'Item skipped.');
    },
  });

  const openBrowserMut = useMutation({
    mutationFn: ({ platform, url }: { platform: 'instagram' | 'tiktok'; url: string }) =>
      getApi().browserConnections.openAssistedUrl(platform, url),
    onError: (err) => pushToast('error', String(err)),
  });

  const prepOutreachMut = useMutation({
    mutationFn: ({ businessId, platform }: { businessId: string; platform: 'instagram' | 'tiktok' }) =>
      getApi().relationships.prepareOutreach({ businessId, platform }),
    onSuccess: () => {
      invalidate();
      setTab('outreach');
      pushToast('success', 'Personalized JaniduDev outreach draft prepared.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const updateStageMut = useMutation({
    mutationFn: ({ businessId, stage }: { businessId: string; stage: RelationshipPipelineStage }) =>
      getApi().relationships.updateStage(businessId, stage),
    onSuccess: () => {
      invalidate();
      pushToast('success', 'Relationship stage updated.');
    },
  });

  const recordSignalMut = useMutation({
    mutationFn: ({ businessId, signal }: { businessId: string; signal: 'reply' | 'dm' | 'interest' }) =>
      getApi().relationships.recordSignal(businessId, signal),
    onSuccess: () => {
      invalidate();
      pushToast('success', 'Strong interest signal recorded and relationship evaluated.');
    },
  });

  const backfillMut = useMutation({
    mutationFn: () => getApi().relationships.backfillQueue(30),
    onSuccess: (res) => {
      invalidate();
      const total = res.likesPrepared + res.commentsPrepared + res.profileReviewsPrepared;
      pushToast(
        'success',
        total > 0
          ? `Prepared ${res.likesPrepared} likes, ${res.commentsPrepared} comments, and ${res.profileReviewsPrepared} assisted profile reviews across ${res.businessesProcessed} qualified businesses.`
          : 'All eligible qualified businesses already have engagement items prepared.'
      );
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const allQueue = queueQ.data ?? [];
  const igQueue = allQueue.filter((i) => i.platform === 'instagram' && i.actionType !== 'outreach');
  const ttQueue = allQueue.filter((i) => i.platform === 'tiktok' && i.actionType !== 'outreach');
  const outreachQueue = allQueue.filter((i) => i.actionType === 'outreach');

  const preparedCount = allQueue.filter((i) => i.status === 'prepared').length;
  const confirmedCount = allQueue.filter((i) => i.status === 'confirmed').length;
  const relationships = relsQ.data ?? [];
  const activeRelationshipsCount = relationships.filter(
    (r) => r.stage !== 'not_interested' && r.stage !== 'do_not_contact'
  ).length;

  const renderQueueCards = (items: typeof allQueue, emptyTitle: string) => {
    if (items.length === 0) {
      return (
        <EmptyState
          icon={MessageSquare}
          title={emptyTitle}
          description="Prepare genuine engagement drafts or assisted profile-review tasks for your qualified Instagram and TikTok businesses."
          action={
            <Button variant="default" size="sm" disabled={backfillMut.isPending} onClick={() => backfillMut.mutate()}>
              {backfillMut.isPending ? 'Preparing...' : 'Prepare Engagement for Qualified Leads'}
            </Button>
          }
        />
      );
    }
    return (
      <div className="space-y-3">
        {items.map((item) => {
          const textVal = editedTexts[item.id] ?? item.suggestedText ?? '';
          const openUrl = item.postUrl || item.profileUrl;
          return (
            <Card key={item.id} className="p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <ProviderGlyph provider={item.platform} className="h-4 w-4" />
                    <span className="text-[15px] font-semibold text-[var(--text-primary)]">
                      {item.businessName}
                    </span>
                    <Badge tone={item.actionType === 'like' ? 'info' : item.actionType === 'outreach' ? 'success' : item.actionType === 'profile_review' ? 'neutral' : 'warning'}>
                      {item.actionType === 'like'
                        ? 'Suggested Like'
                        : item.actionType === 'outreach'
                          ? 'Outreach Draft'
                          : item.actionType === 'profile_review'
                            ? 'Assisted Profile Review'
                            : 'Contextual Comment'}
                    </Badge>
                    <Badge tone={item.status === 'confirmed' ? 'success' : item.status === 'skipped' ? 'neutral' : 'info'}>
                      {item.status === 'confirmed' ? 'Confirmed' : item.status === 'skipped' ? 'Skipped' : 'Prepared (Assisted)'}
                    </Badge>
                  </div>
                  <div className="text-[12.5px] text-[var(--text-secondary)]">
                    Relationship: <strong>{stageLabel(item.relationshipStage)}</strong> ·{' '}
                    {item.previousInteractionsCount} previous interaction{item.previousInteractionsCount === 1 ? '' : 's'}
                    {item.websiteStatus ? ` · Website: ${item.websiteStatus.replace(/_/g, ' ')}` : ''}
                  </div>
                  {item.postCaption && (
                    <div className="rounded-lg bg-[var(--bg-elevated)]/45 px-3 py-2 text-[12.5px] text-[var(--text-secondary)]">
                      <strong className="text-[var(--text-primary)]">Post preview: </strong>
                      {item.postCaption}
                    </div>
                  )}
                </div>

                {openUrl && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => openBrowserMut.mutate({ platform: item.platform, url: openUrl })}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open in Authorized Browser
                  </Button>
                )}
              </div>

              {item.actionType !== 'like' && (
                <Textarea
                  rows={2}
                  value={textVal}
                  disabled={item.status === 'confirmed'}
                  onChange={(e) => setEditedTexts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                />
              )}

              {item.status === 'prepared' && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[12px] text-[var(--text-muted)]">
                    {item.reason || 'Prepared for user-assisted action (not sent automatically).'}
                  </span>
                  <div className="flex gap-2">
                    <Button size="sm" variant="ghost" onClick={() => skipMut.mutate(item.id)}>
                      <SkipForward className="h-3.5 w-3.5" />
                      Skip
                    </Button>
                    <Button
                      size="sm"
                      variant="default"
                      disabled={confirmMut.isPending}
                      onClick={() =>
                        confirmMut.mutate({
                          id: item.id,
                          text: item.actionType === 'like' ? undefined : textVal,
                        })
                      }
                    >
                      {item.actionType === 'like' ? (
                        <Heart className="h-3.5 w-3.5" />
                      ) : item.actionType === 'outreach' ? (
                        <Send className="h-3.5 w-3.5" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      Mark Confirmed
                    </Button>
                  </div>
                </div>
              )}
            </Card>
          );
        })}
      </div>
    );
  };

  return (
    <PageContainer size="wide">
      <PageHeader
        title="Engagement & Relationships"
        subtitle="Build genuine relationships on Instagram and TikTok before outreach. Prepared actions are clearly separated from confirmed interactions."
        actions={
          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <Badge tone="info">Prepared: {preparedCount}</Badge>
            <Badge tone="success">Confirmed: {confirmedCount}</Badge>
            <Button variant="secondary" size="sm" disabled={backfillMut.isPending} onClick={() => backfillMut.mutate()}>
              {backfillMut.isPending ? 'Preparing...' : 'Prepare Engagement'}
            </Button>
          </div>
        }
      />

      {/* Workspace Tabs */}
      <div className="flex flex-wrap gap-1.5">
        {(
          [
            { id: 'instagram_queue', label: `Instagram Queue (${igQueue.length})` },
            { id: 'tiktok_queue', label: `TikTok Queue (${ttQueue.length})` },
            { id: 'outreach', label: `Outreach Drafts (${outreachQueue.length})` },
            { id: 'pipeline', label: `Relationship Pipeline (${activeRelationshipsCount})` },
          ] as Array<{ id: WorkspaceTab; label: string }>
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-full px-3.5 py-1.5 text-[13px] font-medium transition-colors cursor-pointer ${
              tab === t.id
                ? 'bg-[var(--accent)] text-white'
                : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'instagram_queue' && renderQueueCards(igQueue, 'No Instagram engagement items prepared yet')}
      {tab === 'tiktok_queue' && renderQueueCards(ttQueue, 'No TikTok engagement items prepared yet')}
      {tab === 'outreach' && renderQueueCards(outreachQueue, 'No outreach drafts prepared yet')}

      {tab === 'pipeline' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Select value={stageFilter} onChange={(e) => setStageFilter(e.target.value)}>
              <option value="all">All 13 Relationship Stages</option>
              {RELATIONSHIP_STAGES.map((st) => (
                <option key={st} value={st}>
                  {stageLabel(st)}
                </option>
              ))}
            </Select>
            <span className="text-[12.5px] text-[var(--text-muted)]">
              3-day review window + genuine interaction signals required before outreach
            </span>
          </div>

          {relationships.length === 0 ? (
            <EmptyState
              icon={Users}
              title="No businesses in this relationship stage"
              description="Qualified businesses automatically enter the Relationship Pipeline."
            />
          ) : (
            <div className="space-y-2.5">
              {relationships.map((rel) => (
                <Card key={rel.businessId} className="p-4 space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[15px] font-semibold text-[var(--text-primary)]">
                          {rel.businessName}
                        </span>
                        <Badge tone={stageTone(rel.stage)}>{stageLabel(rel.stage)}</Badge>
                        {rel.strongSignalDetected && (
                          <Badge tone="success">
                            <Sparkles className="mr-1 h-3 w-3 inline" />
                            Strong Signal
                          </Badge>
                        )}
                      </div>
                      <div className="text-[12.5px] text-[var(--text-secondary)]">
                        {rel.industry} · {rel.city ? `${rel.city}, ` : ''}
                        {rel.country} · Likes: {rel.confirmedLikesCount} · Comments: {rel.confirmedCommentsCount} · Replies: {rel.businessRepliesCount} · Outreach: {rel.outreachAttemptsCount}
                      </div>
                      <div className="text-[12.5px] text-[var(--text-primary)]">{rel.stageReason}</div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Select
                        value={rel.stage}
                        onChange={(e) =>
                          updateStageMut.mutate({
                            businessId: rel.businessId,
                            stage: e.target.value as RelationshipPipelineStage,
                          })
                        }
                      >
                        {RELATIONSHIP_STAGES.map((st) => (
                          <option key={st} value={st}>
                            {stageLabel(st)}
                          </option>
                        ))}
                      </Select>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => recordSignalMut.mutate({ businessId: rel.businessId, signal: 'reply' })}
                      >
                        Log Reply
                      </Button>
                      <Button
                        size="sm"
                        variant="default"
                        disabled={rel.contactOptedOut || prepOutreachMut.isPending}
                        onClick={() =>
                          prepOutreachMut.mutate({
                            businessId: rel.businessId,
                            platform: rel.instagramUrl ? 'instagram' : 'tiktok',
                          })
                        }
                      >
                        <Send className="h-3.5 w-3.5" />
                        Prepare Outreach
                      </Button>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}
    </PageContainer>
  );
}
