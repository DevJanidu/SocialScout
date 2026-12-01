import type { AIProviderType } from '../../../shared/constants/domain';
import type {
  ProviderQuotaWindowDTO,
  ProviderUsageSnapshotDTO,
  UsageStatusState,
} from '../../../shared/types';

export function formatResetCountdown(resetsAtIso: string | null, nowMs = Date.now()): string | null {
  if (!resetsAtIso) return null;
  const targetMs = Date.parse(resetsAtIso);
  if (Number.isNaN(targetMs)) return null;
  const diffSec = Math.floor((targetMs - nowMs) / 1000);
  if (diffSec <= 0) return 'Resetting soon';
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${Math.max(1, mins)}m`;
}

export function describeWindowDuration(
  mins: number | null | undefined,
  slot: 'primary' | 'secondary',
  limitName?: string | null,
  modelSlug?: string | null
): string {
  const prefix = modelSlug ? `${modelSlug} · ` : limitName ? `${limitName} · ` : '';
  if (typeof mins === 'number' && Number.isFinite(mins) && mins > 0) {
    if (mins <= 360) {
      const hrs = Math.round(mins / 60);
      return `${prefix}${hrs <= 1 ? 'Hourly' : `${hrs}-hour`} allowance`;
    }
    if (mins <= 1440) {
      return `${prefix}Daily allowance`;
    }
    if (mins <= 10080) {
      return `${prefix}Weekly allowance`;
    }
    if (mins <= 44640) {
      return `${prefix}Monthly allowance`;
    }
    const days = Math.round(mins / 1440);
    return `${prefix}${days}-day allowance`;
  }
  return `${prefix}${slot === 'primary' ? 'Primary allowance' : 'Secondary allowance'}`;
}

export interface RawCodexRateLimitWindow {
  usedPercent?: number | null;
  windowDurationMins?: number | null;
  resetsAt?: number | null;
}

export interface RawCodexRateLimitEntry {
  limitId?: string | null;
  limitName?: string | null;
  normalModelSlug?: string | null;
  primary?: RawCodexRateLimitWindow | null;
  secondary?: RawCodexRateLimitWindow | null;
  credits?: {
    hasCredits?: boolean;
    unlimited?: boolean;
    balance?: string | number | null;
  } | null;
  planType?: string | null;
  rateLimitReachedType?: string | null;
}

export interface RawCodexRateLimitsResponse {
  ordinaryUsageAllowed?: boolean;
  rateLimits?: RawCodexRateLimitEntry | null;
  rateLimitsByLimitId?: Record<string, RawCodexRateLimitEntry> | null;
  rateLimitResetCredits?: { availableCount?: number } | null;
  rateLimitUpsell?: { title?: string | null; reset_at?: number | null } | null;
}

export interface RawCodexAccountUsageResponse {
  summary?: {
    lifetimeTokens?: number | null;
    peakDailyTokens?: number | null;
  } | null;
  dailyUsageBuckets?: Array<{ startDate: string; tokens: number }> | null;
}

export function parseCodexUsageResponse(
  rateRes: RawCodexRateLimitsResponse | null | undefined,
  usageRes?: RawCodexAccountUsageResponse | null
): {
  usageState: UsageStatusState;
  usageSnapshot: Omit<ProviderUsageSnapshotDTO, 'connectionId' | 'localUsage'>;
  usageLimitNote: string | null;
  usageResetsAt: string | null;
} {
  const nowIso = new Date().toISOString();
  const windows: ProviderQuotaWindowDTO[] = [];
  const seenIds = new Set<string>();

  const entries: RawCodexRateLimitEntry[] = [];
  if (rateRes?.rateLimitsByLimitId && typeof rateRes.rateLimitsByLimitId === 'object') {
    for (const entry of Object.values(rateRes.rateLimitsByLimitId)) {
      if (entry) entries.push(entry);
    }
  }
  if (rateRes?.rateLimits) {
    const primaryId = rateRes.rateLimits.limitId ?? 'codex';
    if (!entries.some((e) => (e.limitId ?? 'codex') === primaryId)) {
      entries.unshift(rateRes.rateLimits);
    }
  }

  for (const entry of entries) {
    const limitId = entry.limitId || entry.normalModelSlug || 'codex';
    const slots: Array<{ slot: 'primary' | 'secondary'; win?: RawCodexRateLimitWindow | null }> = [
      { slot: 'primary', win: entry.primary },
      { slot: 'secondary', win: entry.secondary },
    ];
    for (const { slot, win } of slots) {
      if (!win || typeof win.usedPercent !== 'number') continue;
      const winId = `${limitId}:${slot}`;
      if (seenIds.has(winId)) continue;
      seenIds.add(winId);

      const used = Math.min(100, Math.max(0, Math.round(win.usedPercent)));
      const remaining = Math.max(0, 100 - used);
      const resetsAt =
        typeof win.resetsAt === 'number' && Number.isFinite(win.resetsAt) && win.resetsAt > 0
          ? new Date(win.resetsAt * 1000).toISOString()
          : null;
      windows.push({
        id: winId,
        limitId,
        label: describeWindowDuration(
          win.windowDurationMins,
          slot,
          entry.limitName,
          entry.normalModelSlug
        ),
        modelSlug: entry.normalModelSlug ?? null,
        usedPercent: used,
        remainingPercent: remaining,
        windowDurationMins: win.windowDurationMins ?? null,
        resetsAt,
        resetsInText: formatResetCountdown(resetsAt),
      });
    }
  }

  const reachedByFlag =
    rateRes?.ordinaryUsageAllowed === false ||
    Boolean(rateRes?.rateLimits?.rateLimitReachedType) ||
    windows.some((w) => w.usedPercent >= 100);

  const lowUsage = !reachedByFlag && windows.some((w) => w.usedPercent >= 80);
  const usageState: UsageStatusState = !rateRes
    ? 'unavailable'
    : reachedByFlag
      ? 'exhausted'
      : lowUsage
        ? 'low'
        : 'available';

  const upsellResetIso =
    typeof rateRes?.rateLimitUpsell?.reset_at === 'number' &&
    Number.isFinite(rateRes.rateLimitUpsell.reset_at)
      ? new Date(rateRes.rateLimitUpsell.reset_at * 1000).toISOString()
      : null;

  const resetCandidates = [
    upsellResetIso,
    ...windows.map((w) => w.resetsAt),
  ].filter((x): x is string => Boolean(x));
  resetCandidates.sort();
  const nextResetAt = resetCandidates[0] ?? null;

  const rawCredits = rateRes?.rateLimits?.credits;
  const credits =
    rawCredits || rateRes?.rateLimitResetCredits
      ? {
          hasCredits: Boolean(rawCredits?.hasCredits),
          unlimited: Boolean(rawCredits?.unlimited),
          balance: rawCredits?.balance ?? null,
          availableResetCredits: rateRes?.rateLimitResetCredits?.availableCount ?? 0,
        }
      : null;

  const usageLimitNote = reachedByFlag
    ? rateRes?.rateLimitUpsell?.title || 'Connected — Usage limit reached.'
    : null;

  return {
    usageState,
    usageLimitNote,
    usageResetsAt: nextResetAt,
    usageSnapshot: {
      providerType: 'openai_codex',
      source: rateRes ? 'provider_reported' : 'unavailable',
      usageStatus: usageState,
      executionReady: usageState !== 'exhausted',
      planType: rateRes?.rateLimits?.planType ?? null,
      rateLimitReachedType: rateRes?.rateLimits?.rateLimitReachedType ?? null,
      dashboardUrl: 'https://chatgpt.com/codex/settings/usage',
      windows,
      credits,
      lifetimeTokens: usageRes?.summary?.lifetimeTokens ?? null,
      peakDailyTokens: usageRes?.summary?.peakDailyTokens ?? null,
      dailyUsageBuckets: usageRes?.dailyUsageBuckets ?? undefined,
      nextResetAt,
      lastRefreshedAt: nowIso,
      message: reachedByFlag
        ? usageLimitNote || 'Connected — Usage limit reached.'
        : windows.length > 0
          ? `${windows.map((w) => `${w.label}: ${w.remainingPercent}% remaining`).join(' · ')}`
          : 'Usage information unavailable from Codex runtime.',
    },
  };
}

export function getProviderUsageDashboardUrl(providerType: AIProviderType): string | null {
  switch (providerType) {
    case 'openai_codex':
      return 'https://chatgpt.com/codex/settings/usage';
    case 'chatgpt_api':
      return 'https://platform.openai.com/usage';
    case 'google_antigravity':
      return 'https://antigravity.google/';
    case 'google_gemini':
      return 'https://aistudio.google.com/';
    case 'claude':
      return 'https://console.anthropic.com/settings/usage';
    case 'freellmapi':
      return 'http://localhost:3001';
    default:
      return null;
  }
}
