import type { WorkSessionSnapshot } from '@core/workflow/work-session-service';
import type { SearchProviderStatusDTO } from '@core/discovery/search-provider-router';
import type { NavRouteId } from '@shared/constants/domain';
import type { SettingsTabId } from '@renderer/stores/ui-store';

/**
 * Translates technical backend strings, task types, and provider errors into
 * clear, non-technical language for business owners. Always reflects actual
 * backend activity — never fabricates events.
 */
export function humanizeMessage(raw: string | null | undefined): string {
  if (!raw) return '';
  const text = raw.trim();
  if (!text) return '';

  const exactReplacements: Array<[RegExp, string]> = [
    [/\bdiscovery\.sync\b/gi, 'Finding potential clients'],
    [/\baudit\.batch_pending\b/gi, 'Checking business websites'],
    [/\bleads\.recalculate_all\b/gi, 'Identifying the strongest opportunities'],
    [/provider rate limit exceeded|http 429|rate_limited/gi, 'Search provider limit reached. Work will resume when available.'],
    [/database transaction committed/gi, 'Business information saved successfully.'],
    [/orchestrator waiting/gi, 'Waiting for business discovery to finish.'],
    [/inference request/gi, 'Analyzing business information.'],
    [/social_first_discovery|social\.discover/gi, 'Searching Instagram and TikTok for local businesses'],
    [/website_audit|website\.investigate/gi, 'Inspecting business websites on desktop and mobile'],
    [/lead_qualification|social\.qualify/gi, 'Reviewing which businesses need a better website'],
    [/engagement_assistant/gi, 'Preparing personalized engagement drafts'],
    [/system_supervisor/gi, 'Checking system readiness'],
    [/duckdb|overture/gi, 'public business directory'],
    [/playwright/gi, 'visual browser check'],
    [/ERR_NAME_NOT_RESOLVED/gi, 'The website domain could not be resolved.'],
    [/ERR_CERT_[A-Z_]+|SSL|TLS/gi, 'The website has a security certificate or connection problem.'],
    [/ERR_CONNECTION_REFUSED|ERR_CONNECTION_TIMED_OUT|TimeoutError/gi, 'This business website could not be reached.'],
  ];

  // Never show raw Playwright call logs or stack traces in Simple Mode
  if (/page\.goto:|Call log:|navigating to "/i.test(text)) {
    if (/ERR_NAME_NOT_RESOLVED/i.test(text)) return 'The website domain could not be resolved.';
    if (/ERR_CERT_|SSL|TLS/i.test(text)) return 'The website has a security certificate or connection problem.';
    if (/TimeoutError|TIMED_OUT/i.test(text)) return 'This business website took too long to respond.';
    return 'This business website could not be reached.';
  }

  let out = text;
  for (const [pattern, replacement] of exactReplacements) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export interface LiveNarration {
  headline: string;
  now: string;
  justCompleted: string | null;
  upNext: string | null;
}

/**
 * Generates plain-language "What I'm doing now", "Just finished", and "Up next"
 * directly from real WorkSessionSnapshot state.
 */
export function describeCurrentActivity(session: WorkSessionSnapshot | undefined): LiveNarration {
  if (!session) {
    return {
      headline: 'Getting ready',
      now: 'Loading your workspace status from the database.',
      justCompleted: null,
      upNext: 'Press Start Day when you are ready for SocialScout to begin.',
    };
  }

  const { status, currentStage, currentTask, instagram, tiktok, stages } = session;
  const doneStages = stages.filter((s) => s.status === 'done');
  const lastDone = doneStages.length > 0 ? doneStages[doneStages.length - 1] : null;
  const nextPending = stages.find((s) => s.status === 'pending');

  const stageFriendlyName: Record<string, string> = {
    preflight: 'Preparing for work',
    discovery: 'Finding Instagram and TikTok businesses',
    verification: 'Verifying business profiles',
    audit: 'Investigating business websites',
    qualification: 'Identifying qualified clients',
    engagement: 'Preparing engagement opportunities',
    report: 'Preparing your daily report',
  };

  const justCompleted = lastDone
    ? `${stageFriendlyName[lastDone.id] ?? lastDone.label}${lastDone.detail ? ` — ${humanizeMessage(lastDone.detail)}` : ''}`
    : null;
  const upNext = nextPending
    ? stageFriendlyName[nextPending.id] ?? nextPending.label
    : status === 'completed'
      ? 'Review your Daily Report and Potential Clients.'
      : null;

  if (status === 'idle') {
    return {
      headline: 'Ready to start your day',
      now: 'Nothing is running yet. Press Start Day once and I will find Instagram and TikTok businesses, inspect their websites, and prepare your best client opportunities.',
      justCompleted: session.lastCompleted
        ? `Previous workday completed (${new Date(session.lastCompleted.completedAt).toLocaleDateString()}).`
        : null,
      upNext: `Find up to ${instagram.dailyTarget} Instagram and ${tiktok.dailyTarget} TikTok business opportunities.`,
    };
  }

  if (status === 'paused') {
    return {
      headline: 'Work is paused',
      now: 'I have paused at a safe checkpoint and saved all progress so far. Press Resume Work whenever you want me to continue.',
      justCompleted,
      upNext,
    };
  }

  if (status === 'on_break') {
    return {
      headline: 'Taking a short break',
      now: 'Work is temporarily paused for your break and will resume automatically when the timer ends.',
      justCompleted,
      upNext,
    };
  }

  if (status === 'completed') {
    const totalQualified = instagram.businessesQualified + tiktok.businessesQualified;
    return {
      headline: 'Today’s work is complete',
      now: `I finished today’s workflow: ${instagram.profilesVerified} Instagram and ${tiktok.profilesVerified} TikTok business profiles checked, ${totalQualified} qualified client opportunit${totalQualified === 1 ? 'y' : 'ies'} identified, and your Daily Report is ready.`,
      justCompleted: 'Daily report saved.',
      upNext: 'Open Potential Clients to review website findings or open Reports to read today’s summary.',
    };
  }

  if (status === 'blocked' || status === 'error') {
    return {
      headline: 'I need your attention before continuing',
      now: humanizeMessage(session.errorMessage) || 'A required setup step or connection needs attention.',
      justCompleted,
      upNext: 'Resolve the item in "Needs Your Attention" below, then press Start Day.',
    };
  }

  if (status === 'emergency_stopped') {
    return {
      headline: 'Emergency stop is active',
      now: 'All automated work was halted immediately. Clear the emergency stop when you are ready to resume normal operation.',
      justCompleted,
      upNext: 'Clear emergency stop and press Start Day.',
    };
  }

  if (status === 'interrupted') {
    return {
      headline: 'Previous session was interrupted',
      now: 'SocialScout closed before finishing the last workday. All completed work is safely saved—press Resume Work to pick up where I left off.',
      justCompleted,
      upNext,
    };
  }

  // Active running states
  let nowLine = currentTask ? humanizeMessage(currentTask) : 'Coordinating your daily workflow.';
  if (currentStage === 'discovery') {
    if (instagram.currentSearchOperation) {
      nowLine = `I'm looking for Instagram businesses: ${humanizeMessage(instagram.currentSearchOperation)}.`;
    } else if (tiktok.currentSearchOperation) {
      nowLine = `I'm looking for TikTok businesses: ${humanizeMessage(tiktok.currentSearchOperation)}.`;
    } else {
      nowLine = 'I’m searching Instagram and TikTok for genuine local businesses matching your campaign.';
    }
  } else if (currentStage === 'verification') {
    nowLine = `I’m verifying discovered Instagram (${instagram.profilesVerified}) and TikTok (${tiktok.profilesVerified}) business profiles.`;
  } else if (currentStage === 'audit') {
    nowLine = currentTask
      ? `I’m inspecting a business website: ${humanizeMessage(currentTask)}.`
      : 'I’m checking business websites on desktop and mobile to spot design and speed issues.';
  } else if (currentStage === 'qualification') {
    nowLine = 'I’m identifying which businesses have the strongest website development opportunities for your services.';
  } else if (currentStage === 'engagement') {
    nowLine = 'I’m preparing personalized engagement ideas and checking which social actions are ready.';
  } else if (currentStage === 'report') {
    nowLine = 'I’m putting together your plain-English Daily Report.';
  } else if (currentStage === 'preflight') {
    nowLine = 'I’m checking your database, campaign, and search connections before starting.';
  }

  return {
    headline: stageFriendlyName[currentStage ?? ''] ?? 'Working on today’s clients',
    now: nowLine,
    justCompleted,
    upNext,
  };
}

export interface AttentionItem {
  id: string;
  severity: 'danger' | 'warning' | 'info';
  title: string;
  description: string;
  actionLabel: string;
  actionRoute?: NavRouteId;
  actionSettingsTab?: SettingsTabId;
}

export function buildAttentionItems(params: {
  dbHealthy: boolean;
  hasActiveCampaign: boolean;
  searchProviders: SearchProviderStatusDTO[];
  connectedSocialCount: number;
  pendingDraftsCount: number;
  sessionStatus: string;
  sessionError: string | null;
}): AttentionItem[] {
  const items: AttentionItem[] = [];

  if (!params.dbHealthy) {
    items.push({
      id: 'db-down',
      severity: 'danger',
      title: 'Database connection is unavailable',
      description: 'SocialScout cannot save discovered businesses until PostgreSQL (SocialScout) is running.',
      actionLabel: 'Check Database',
      actionSettingsTab: 'database',
    });
  }

  if (!params.hasActiveCampaign) {
    items.push({
      id: 'no-campaign',
      severity: 'warning',
      title: 'No active campaign selected',
      description: 'Turn on a campaign so SocialScout knows which countries, industries, and daily goals to target.',
      actionLabel: 'Open Campaigns',
      actionRoute: 'campaigns',
    });
  }

  const exa = params.searchProviders.find((p) => p.id === 'exa_lite');
  const tavily = params.searchProviders.find((p) => p.id === 'tavily_basic');
  const anySearchConfigured = Boolean(exa?.configured || tavily?.configured);

  if (params.searchProviders.length > 0 && !anySearchConfigured) {
    items.push({
      id: 'search-keys-missing',
      severity: 'warning',
      title: 'Connect Exa Lite or Tavily Basic for live social search',
      description: 'Add your free-tier API key so SocialScout can discover fresh Instagram and TikTok business profiles directly.',
      actionLabel: 'Connect Search Providers',
      actionSettingsTab: 'apps',
    });
  } else {
    for (const sp of params.searchProviders) {
      if (sp.configured && (sp.status === 'rate_limited' || sp.status === 'budget_exhausted')) {
        items.push({
          id: `sp-limit-${sp.id}`,
          severity: 'warning',
          title: `${sp.displayName} reached its daily limit`,
          description:
            'Search provider limit reached. SocialScout will automatically use the backup provider or resume when the daily quota resets.',
          actionLabel: 'Review Providers',
          actionSettingsTab: 'apps',
        });
      }
    }
  }

  if (params.connectedSocialCount === 0) {
    items.push({
      id: 'social-disconnected',
      severity: 'info',
      title: 'Connect your Instagram or TikTok account',
      description:
        'Discovery works without this, but connecting your social account via Zernio unlocks assisted publishing and account sync.',
      actionLabel: 'Connect Social Account',
      actionSettingsTab: 'social',
    });
  }

  if (params.pendingDraftsCount > 0) {
    items.push({
      id: 'drafts-ready',
      severity: 'info',
      title: `${params.pendingDraftsCount} engagement draft${params.pendingDraftsCount === 1 ? '' : 's'} ready for your review`,
      description: 'Review prepared comments or messages before posting them to potential clients.',
      actionLabel: 'Review Engagement',
      actionRoute: 'engagement',
    });
  }

  if ((params.sessionStatus === 'blocked' || params.sessionStatus === 'error') && params.sessionError) {
    items.push({
      id: 'session-error',
      severity: 'danger',
      title: 'Daily work paused because something needs attention',
      description: humanizeMessage(params.sessionError),
      actionLabel: 'Open Settings',
      actionSettingsTab: 'overview',
    });
  }

  return items;
}
