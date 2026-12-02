import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, BarChart3, ExternalLink, RefreshCw } from 'lucide-react';
import type { AnalyticsMetricValue } from '@core/social/meta-instagram-features';
import { getApi } from '@renderer/lib/api';
import { formatNumber } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import { Badge, Button, Card, Select } from '@renderer/components/ui/primitives';

function MetricTile({ metric }: { metric: AnalyticsMetricValue }) {
  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 p-3 space-y-1">
      <div className="text-[11.5px] text-[var(--text-muted)]">{metric.label}</div>
      {metric.status === 'available' ? (
        <div className="text-[18px] font-semibold text-[var(--text-primary)]">
          {formatNumber(metric.value)}
        </div>
      ) : (
        <div className="space-y-1">
          <Badge tone="neutral">Unavailable</Badge>
          <p className="text-[11px] text-[var(--text-muted)] leading-snug">{metric.reason}</p>
        </div>
      )}
    </div>
  );
}

export function InstagramAnalyticsSection() {
  const { openSettings } = useUIStore();
  const [period, setPeriod] = useState<'day' | 'week' | 'days_28'>('days_28');
  const [breakdown, setBreakdown] = useState<'country' | 'city' | 'age' | 'gender'>('country');

  const featuresQ = useQuery({
    queryKey: ['meta-ig-features'],
    queryFn: () => getApi().metaInstagram.getFeatureAvailability(),
  });

  const ready = Boolean(featuresQ.data?.features.analytics.available);

  const analyticsQ = useQuery({
    queryKey: ['meta-ig-full-analytics', period, breakdown],
    queryFn: () => getApi().metaInstagram.getFullAnalytics({ period, demographicBreakdown: breakdown }),
    enabled: ready,
  });

  const data = analyticsQ.data;
  const statusInfo = featuresQ.data?.features.analytics;

  return (
    <Card className="p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-[var(--accent)]" />
          <div>
            <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
              Instagram Performance & Insights (Meta Official API)
            </h3>
            <p className="text-[12px] text-[var(--text-muted)]">
              Account metrics, recent post performance, and audience demographics with explicit unavailable states.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select className="w-32" value={period} onChange={(e) => setPeriod(e.target.value as typeof period)}>
            <option value="day">Today</option>
            <option value="week">Last 7 days</option>
            <option value="days_28">Last 28 days</option>
          </Select>
          <Select
            className="w-32"
            value={breakdown}
            onChange={(e) => setBreakdown(e.target.value as typeof breakdown)}
          >
            <option value="country">By Country</option>
            <option value="city">By City</option>
            <option value="age">By Age</option>
            <option value="gender">By Gender</option>
          </Select>
          {ready && (
            <Button
              size="sm"
              variant="secondary"
              disabled={analyticsQ.isFetching}
              onClick={() => void analyticsQ.refetch()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          )}
        </div>
      </div>

      {!ready ? (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2 text-[12.5px] text-amber-100">
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
            <span>{statusInfo?.reason ?? 'Meta setup required to load Instagram Insights.'}</span>
          </div>
          <Button size="sm" variant="secondary" onClick={() => openSettings('social')}>
            Configure Meta
          </Button>
        </div>
      ) : data ? (
        <div className="space-y-4">
          {/* Account Metrics Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <MetricTile metric={data.accountMetrics.reach} />
            <MetricTile metric={data.accountMetrics.views} />
            <MetricTile metric={data.accountMetrics.followersCount} />
            <MetricTile metric={data.accountMetrics.followerGrowth} />
            <MetricTile metric={data.accountMetrics.likes} />
            <MetricTile metric={data.accountMetrics.comments} />
            <MetricTile metric={data.accountMetrics.shares} />
            <MetricTile metric={data.accountMetrics.saves} />
          </div>

          {/* Post Performance */}
          {data.postPerformance.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-[13.5px] font-semibold text-[var(--text-primary)]">Recent Post Performance</h4>
              <div className="space-y-2">
                {data.postPerformance.map((p) => (
                  <div
                    key={p.mediaId}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/25 p-3 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <Badge tone="neutral">{p.mediaType}</Badge>
                        <span className="text-[12.5px] text-[var(--text-primary)] truncate">
                          {p.caption || 'Untitled media'}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-3 text-[11.5px] text-[var(--text-muted)] mt-1">
                        <span>Reach: {p.reach.status === 'available' ? formatNumber(p.reach.value) : 'N/A'}</span>
                        <span>Views: {p.views.status === 'available' ? formatNumber(p.views.value) : 'N/A'}</span>
                        <span>Likes: {p.likes.status === 'available' ? formatNumber(p.likes.value) : 'N/A'}</span>
                        <span>Comments: {p.comments.status === 'available' ? formatNumber(p.comments.value) : 'N/A'}</span>
                        <span>Shares: {p.shares.status === 'available' ? formatNumber(p.shares.value) : 'N/A'}</span>
                        <span>Saves: {p.saves.status === 'available' ? formatNumber(p.saves.value) : 'N/A'}</span>
                      </div>
                    </div>
                    {p.permalink && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void getApi().window.openExternal(p.permalink!)}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Audience Demographics */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/25 p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                Audience Demographics ({data.demographics.breakdown})
              </span>
              <Badge tone={data.demographics.status === 'available' ? 'success' : 'neutral'}>
                {data.demographics.status === 'available' ? 'Available' : 'Unavailable'}
              </Badge>
            </div>
            {data.demographics.status === 'available' ? (
              <div className="flex flex-wrap gap-2">
                {data.demographics.entries.map((e) => (
                  <Badge key={e.label} tone="info">
                    {e.label}: {formatNumber(e.value)}
                  </Badge>
                ))}
              </div>
            ) : (
              <p className="text-[12px] text-[var(--text-muted)]">{data.demographics.reason}</p>
            )}
          </div>
        </div>
      ) : null}
    </Card>
  );
}
