import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BarChart3,
  ChevronDown,
  ChevronUp,
  Copy,
  Megaphone,
  Pencil,
  Plus,
  Sparkles,
} from 'lucide-react';
import type { CampaignAnalyticsDTO, CampaignConfigDTO, CampaignDTO } from '@shared/types';
import { getApi } from '@renderer/lib/api';
import { useUIStore } from '@renderer/stores/ui-store';
import {
  Badge,
  Button,
  EmptyState,
  GroupedList,
  Input,
  Modal,
  PageContainer,
  PageHeader,
  StatusDot,
  Switch,
  Textarea,
} from '@renderer/components/ui/primitives';

interface CampaignFormState {
  name: string;
  objective: string;
  description: string;
  instagramEnabled: boolean;
  tiktokEnabled: boolean;
  instagramDailyTarget: number;
  tiktokDailyTarget: number;
  targetCountriesText: string;
  targetCitiesText: string;
  targetIndustriesText: string;
  timezone: string;
  recentActivityDays: number;
  requireWebsiteOpportunity: boolean;
  minQualificationScore: number;
  requiredVerificationEvidence: string[];
  useExaLite: boolean;
  useTavilyBasic: boolean;
  aiDailyTokenBudget: number;
  maxEngagementOpportunitiesPerBusiness: number;
  scheduleSummary: string;
  dailyWorkloadLimit: number;
  geographicPriorityNote: string;
  industryPriorityNote: string;
}

const EVIDENCE_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'profile_url', label: 'Verified Instagram/TikTok profile URL' },
  { id: 'business_identity', label: 'Business name & category signal' },
  { id: 'website_investigation', label: 'Website quality & opportunity check' },
  { id: 'recent_activity', label: 'Recent social activity signal' },
];

const CAMPAIGN_TEMPLATES: Array<{ label: string; summary: string; data: Partial<CampaignFormState> }> = [
  {
    label: 'Salons & Beauty (Dubai / UK / US)',
    summary: '30 IG + 30 TikTok/day · Salons, Barbershops, Nail & Beauty Studios',
    data: {
      name: 'Salons & Beauty Studios — Web Redesign',
      objective: 'Acquire active salon & beauty businesses on Instagram and TikTok that lack a modern booking website.',
      instagramEnabled: true,
      tiktokEnabled: true,
      instagramDailyTarget: 30,
      tiktokDailyTarget: 30,
      targetCountriesText: 'AE, GB, US',
      targetCitiesText: 'Dubai, London, Austin',
      targetIndustriesText: 'hair salon, beauty studio, nail salon, barbershop',
      timezone: 'Asia/Dubai',
      geographicPriorityNote: 'Prioritize independent local studios in Dubai Marina, Shoreditch, and Austin.',
      industryPriorityNote: 'Focus on booking-heavy salons using only Linktree/WhatsApp or outdated sites.',
    },
  },
  {
    label: 'Cafés & Restaurants (US / UK)',
    summary: '30 IG + 30 TikTok/day · Independent Cafés, Bakeries, Local Dining',
    data: {
      name: 'Independent Cafés & Bakeries — Local Web Acquisition',
      objective: 'Find visually active cafés and restaurants on Instagram and TikTok with weak or missing websites.',
      instagramEnabled: true,
      tiktokEnabled: true,
      instagramDailyTarget: 30,
      tiktokDailyTarget: 30,
      targetCountriesText: 'US, GB',
      targetCitiesText: 'Austin, New York, London, Manchester',
      targetIndustriesText: 'cafe, bakery, coffee shop, restaurant',
      timezone: 'America/New_York',
      geographicPriorityNote: 'High-density urban neighborhoods with strong independent food culture.',
      industryPriorityNote: 'Exclude national chains; prioritize PDF-only menus or social-only accounts.',
    },
  },
  {
    label: 'Auto Detailing & Home Services (AU / CA / US)',
    summary: '30 IG + 30 TikTok/day · Auto Detailing, Landscaping, Fitness Studios',
    data: {
      name: 'Auto Detailing & Local Services — Lead Gen Websites',
      objective: 'Target active service businesses posting before/after reels and TikToks without conversion-ready websites.',
      instagramEnabled: true,
      tiktokEnabled: true,
      instagramDailyTarget: 30,
      tiktokDailyTarget: 30,
      targetCountriesText: 'AU, CA, US',
      targetCitiesText: 'Sydney, Melbourne, Toronto, Miami',
      targetIndustriesText: 'auto detailing, car wrap, fitness studio, med spa',
      timezone: 'Australia/Sydney',
      geographicPriorityNote: 'Tier-1 metro areas with high service ticket values.',
      industryPriorityNote: 'High-ROI visual services that rely heavily on short-form social video.',
    },
  },
];

function defaultForm(): CampaignFormState {
  return {
    name: '',
    objective: 'Discover active Instagram and TikTok local businesses with genuine website development opportunities.',
    description: '',
    instagramEnabled: true,
    tiktokEnabled: true,
    instagramDailyTarget: 30,
    tiktokDailyTarget: 30,
    targetCountriesText: 'AE, US, GB',
    targetCitiesText: 'Dubai, London, Austin',
    targetIndustriesText: 'hair salon, beauty studio, cafe',
    timezone: 'Asia/Dubai',
    recentActivityDays: 30,
    requireWebsiteOpportunity: true,
    minQualificationScore: 55,
    requiredVerificationEvidence: ['profile_url', 'business_identity', 'website_investigation'],
    useExaLite: true,
    useTavilyBasic: true,
    aiDailyTokenBudget: 150000,
    maxEngagementOpportunitiesPerBusiness: 2,
    scheduleSummary: 'Mon–Fri · 09:00–18:00 local campaign timezone',
    dailyWorkloadLimit: 60,
    geographicPriorityNote: '',
    industryPriorityNote: '',
  };
}

function dtoToForm(c: CampaignDTO): CampaignFormState {
  const cfg = c.config ?? {};
  const providers = cfg.preferredDiscoveryProviders ?? ['exa_lite', 'tavily_basic'];
  return {
    name: c.name,
    objective: c.objective ?? '',
    description: c.description ?? '',
    instagramEnabled: c.instagramEnabled ?? true,
    tiktokEnabled: c.tiktokEnabled ?? true,
    instagramDailyTarget: c.instagramDailyTarget ?? 30,
    tiktokDailyTarget: c.tiktokDailyTarget ?? 30,
    targetCountriesText: (c.targetCountries ?? []).join(', '),
    targetCitiesText: (c.targetCities ?? []).join(', '),
    targetIndustriesText: (c.targetIndustries ?? []).join(', '),
    timezone: c.timezone || 'UTC',
    recentActivityDays: cfg.recentActivityDays ?? 30,
    requireWebsiteOpportunity: cfg.requireWebsiteOpportunity ?? true,
    minQualificationScore: cfg.minQualificationScore ?? 55,
    requiredVerificationEvidence: cfg.requiredVerificationEvidence ?? [
      'profile_url',
      'business_identity',
      'website_investigation',
    ],
    useExaLite: providers.includes('exa_lite'),
    useTavilyBasic: providers.includes('tavily_basic'),
    aiDailyTokenBudget: cfg.aiDailyTokenBudget ?? 150000,
    maxEngagementOpportunitiesPerBusiness: cfg.maxEngagementOpportunitiesPerBusiness ?? 2,
    scheduleSummary: cfg.scheduleSummary ?? 'Mon–Fri · 09:00–18:00',
    dailyWorkloadLimit: cfg.dailyWorkloadLimit ?? (c.instagramDailyTarget ?? 30) + (c.tiktokDailyTarget ?? 30),
    geographicPriorityNote: cfg.geographicPriorityNote ?? '',
    industryPriorityNote: cfg.industryPriorityNote ?? '',
  };
}

function formToPayload(f: CampaignFormState) {
  const targetCountries = f.targetCountriesText
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const targetCities = f.targetCitiesText
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const targetIndustries = f.targetIndustriesText
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const preferredDiscoveryProviders: Array<'exa_lite' | 'tavily_basic'> = [];
  if (f.useExaLite) preferredDiscoveryProviders.push('exa_lite');
  if (f.useTavilyBasic) preferredDiscoveryProviders.push('tavily_basic');
  if (preferredDiscoveryProviders.length === 0) {
    preferredDiscoveryProviders.push('exa_lite', 'tavily_basic');
  }

  const igTarget = f.instagramEnabled ? Math.max(0, Number(f.instagramDailyTarget) || 0) : 0;
  const ttTarget = f.tiktokEnabled ? Math.max(0, Number(f.tiktokDailyTarget) || 0) : 0;

  const config: CampaignConfigDTO = {
    recentActivityDays: Math.max(1, Number(f.recentActivityDays) || 30),
    requireWebsiteOpportunity: f.requireWebsiteOpportunity,
    minQualificationScore: Math.max(0, Math.min(100, Number(f.minQualificationScore) || 55)),
    requiredVerificationEvidence: f.requiredVerificationEvidence,
    preferredDiscoveryProviders,
    aiDailyTokenBudget: Math.max(1000, Number(f.aiDailyTokenBudget) || 150000),
    maxEngagementOpportunitiesPerBusiness: Math.max(
      1,
      Math.min(5, Number(f.maxEngagementOpportunitiesPerBusiness) || 2)
    ),
    scheduleSummary: f.scheduleSummary.trim() || undefined,
    dailyWorkloadLimit: Math.max(1, Number(f.dailyWorkloadLimit) || igTarget + ttTarget || 60),
    geographicPriorityNote: f.geographicPriorityNote.trim() || undefined,
    industryPriorityNote: f.industryPriorityNote.trim() || undefined,
  };

  return {
    name: f.name.trim(),
    objective: f.objective.trim() || null,
    description: f.description.trim() || null,
    instagramEnabled: f.instagramEnabled,
    tiktokEnabled: f.tiktokEnabled,
    instagramDailyTarget: Math.max(0, Number(f.instagramDailyTarget) || 0),
    tiktokDailyTarget: Math.max(0, Number(f.tiktokDailyTarget) || 0),
    targetCountries: targetCountries.length > 0 ? targetCountries : ['US'],
    targetCities,
    targetIndustries: targetIndustries.length > 0 ? targetIndustries : ['hair salon'],
    dailyLeadTarget: Math.max(1, igTarget + ttTarget),
    timezone: f.timezone.trim() || 'UTC',
    config,
  };
}

function CampaignAnalyticsDrawer({ campaignId }: { campaignId: string }) {
  const analyticsQ = useQuery<CampaignAnalyticsDTO>({
    queryKey: ['campaign-analytics', campaignId],
    queryFn: () => getApi().campaigns.getAnalytics(campaignId),
  });

  if (analyticsQ.isLoading) {
    return (
      <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-5 py-3 text-[12.5px] text-[var(--text-muted)]">
        Loading independent Instagram & TikTok campaign metrics...
      </div>
    );
  }

  const data = analyticsQ.data;
  if (!data) {
    return (
      <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-5 py-3 text-[12.5px] text-[var(--text-muted)]">
        No analytics recorded yet for this campaign.
      </div>
    );
  }

  return (
    <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 px-5 py-4 space-y-3">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {(
          [
            { title: 'Instagram Acquisition', stats: data.instagram, tone: 'info' as const },
            { title: 'TikTok Acquisition', stats: data.tiktok, tone: 'neutral' as const },
          ] as const
        ).map(({ title, stats }) => (
          <div
            key={title}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 space-y-2"
          >
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-medium text-[var(--text-primary)]">{title}</span>
              <Badge tone={stats.businessesQualified >= stats.dailyTarget && stats.dailyTarget > 0 ? 'success' : 'info'}>
                {stats.businessesQualified} / {stats.dailyTarget} qualified
              </Badge>
            </div>
            <div className="grid grid-cols-3 gap-2 text-[12px]">
              <div>
                <div className="text-[var(--text-muted)]">Discovered</div>
                <div className="font-medium text-[var(--text-primary)]">{stats.profilesDiscovered}</div>
              </div>
              <div>
                <div className="text-[var(--text-muted)]">Verified</div>
                <div className="font-medium text-[var(--text-primary)]">{stats.profilesVerified}</div>
              </div>
              <div>
                <div className="text-[var(--text-muted)]">Audited</div>
                <div className="font-medium text-[var(--text-primary)]">{stats.websitesInvestigated}</div>
              </div>
              <div>
                <div className="text-[var(--text-muted)]">Opportunities</div>
                <div className="font-medium text-[var(--text-primary)]">{stats.websiteOpportunities}</div>
              </div>
              <div>
                <div className="text-[var(--text-muted)]">Drafts</div>
                <div className="font-medium text-[var(--text-primary)]">{stats.engagementDraftsPrepared}</div>
              </div>
              <div>
                <div className="text-[var(--text-muted)]">Contacted</div>
                <div className="font-medium text-[var(--text-primary)]">{stats.contactedCount}</div>
              </div>
            </div>
            {stats.shortfallNote && (
              <p className="text-[11.5px] text-amber-400">{stats.shortfallNote}</p>
            )}
          </div>
        ))}
      </div>

      {data.providerUsage.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 text-[12px] text-[var(--text-secondary)]">
          <span className="font-medium text-[var(--text-primary)]">Discovery Providers:</span>
          {data.providerUsage.map((p) => (
            <span
              key={p.id}
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1"
            >
              {p.displayName}: {p.requestsToday} today · {p.requestsMonth} month ({p.status})
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

type WizardTab = 'identity' | 'markets' | 'qualification' | 'providers';

export function CampaignsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const qc = useQueryClient();
  const { pushToast } = useUIStore();

  const [wizardOpen, setWizardOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [tab, setTab] = useState<WizardTab>('identity');
  const [form, setForm] = useState<CampaignFormState>(defaultForm());
  const [expandedAnalyticsId, setExpandedAnalyticsId] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ['campaigns'],
    queryFn: () => getApi().campaigns.list(),
  });

  const saveMut = useMutation({
    mutationFn: async () => {
      const payload = formToPayload(form);
      if (editingId) {
        return getApi().campaigns.update(editingId, payload);
      }
      return getApi().campaigns.create(payload);
    },
    onSuccess: () => {
      setWizardOpen(false);
      setEditingId(null);
      setForm(defaultForm());
      setTab('identity');
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      void qc.invalidateQueries({ queryKey: ['work-session'] });
      pushToast('success', editingId ? 'Campaign updated.' : 'Campaign created.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const statusMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: CampaignDTO['status'] }) =>
      getApi().campaigns.updateStatus(id, status),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      void qc.invalidateQueries({ queryKey: ['work-session'] });
    },
  });

  const openCreate = () => {
    setEditingId(null);
    setForm(defaultForm());
    setTab('identity');
    setWizardOpen(true);
  };

  const openEdit = (c: CampaignDTO) => {
    setEditingId(c.id);
    setForm(dtoToForm(c));
    setTab('identity');
    setWizardOpen(true);
  };

  const openDuplicate = (c: CampaignDTO) => {
    setEditingId(null);
    setForm({ ...dtoToForm(c), name: `${c.name} (Copy)` });
    setTab('identity');
    setWizardOpen(true);
  };

  const toggleEvidence = (id: string) => {
    setForm((prev) => {
      const exists = prev.requiredVerificationEvidence.includes(id);
      return {
        ...prev,
        requiredVerificationEvidence: exists
          ? prev.requiredVerificationEvidence.filter((e) => e !== id)
          : [...prev.requiredVerificationEvidence, id],
      };
    });
  };

  const rows = q.data ?? [];

  const content = (
    <div className="space-y-4">
      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">Discovery Campaigns & Daily Targets</h2>
            <p className="text-[13px] text-[var(--text-muted)]">
              Configure independent Instagram & TikTok daily qualified targets (default 30 + 30), markets, and industries.
            </p>
          </div>
          <Button variant="default" size="sm" onClick={openCreate}>
            <Plus className="h-4 w-4" />
            New campaign
          </Button>
        </div>
      ) : (
        <PageHeader
          title="Campaigns"
          subtitle="Configure independent Instagram & TikTok acquisition campaigns, daily qualified targets (default 30 + 30), and Exa Lite / Tavily Basic discovery preferences."
          actions={
            <Button variant="default" size="md" onClick={openCreate}>
              <Plus className="h-4 w-4" />
              New campaign
            </Button>
          }
        />
      )}

      <div className="mb-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3 text-[12.5px] text-[var(--text-secondary)]">
        <strong className="text-[var(--text-primary)]">Cross-campaign deduplication active:</strong>{' '}
        Active campaign settings are stored independently from running work sessions. Businesses discovered or contacted in one campaign are never duplicated across campaigns.
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={Megaphone}
          title="No campaigns yet"
          description="Create your first social acquisition campaign with independent Instagram (30/day) and TikTok (30/day) targets."
          action={
            <Button variant="default" size="md" onClick={openCreate}>
              <Plus className="h-4 w-4" />
              Create campaign
            </Button>
          }
        />
      ) : (
        <GroupedList>
          {rows.map((c) => {
            const active = c.status === 'active';
            const igOn = c.instagramEnabled ?? true;
            const ttOn = c.tiktokEnabled ?? true;
            const igTarget = c.instagramDailyTarget ?? 30;
            const ttTarget = c.tiktokDailyTarget ?? 30;
            const cfg = c.config ?? {};
            const expanded = expandedAnalyticsId === c.id;
            const providers = cfg.preferredDiscoveryProviders ?? ['exa_lite', 'tavily_basic'];

            return (
              <div key={c.id} className="divide-y divide-[var(--border-subtle)]">
                <div className="flex flex-col gap-3 px-5 py-4 md:flex-row md:items-start md:justify-between">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <StatusDot tone={active ? 'success' : 'neutral'} />
                      <span className="text-[15.5px] font-medium text-[var(--text-primary)]">
                        {c.name}
                      </span>
                      <Badge tone={igOn ? 'info' : 'neutral'}>
                        Instagram: {igOn ? `${igTarget}/day` : 'Off'}
                      </Badge>
                      <Badge tone={ttOn ? 'info' : 'neutral'}>
                        TikTok: {ttOn ? `${ttTarget}/day` : 'Off'}
                      </Badge>
                    </div>

                    {(c.objective || c.description) && (
                      <p className="pl-[18px] text-[13px] text-[var(--text-secondary)]">
                        {c.objective || c.description}
                      </p>
                    )}

                    <div className="pl-[18px] flex flex-wrap items-center gap-1.5 pt-1">
                      {c.targetCountries.map((tc) => (
                        <Badge key={tc} tone="info">
                          {tc}
                        </Badge>
                      ))}
                      {(c.targetCities ?? []).map((city) => (
                        <Badge key={city} tone="neutral">
                          {city}
                        </Badge>
                      ))}
                      {c.targetIndustries.map((ti) => (
                        <Badge key={ti} tone="neutral">
                          {ti}
                        </Badge>
                      ))}
                    </div>

                    <div className="pl-[18px] flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-[12px] text-[var(--text-muted)]">
                      <span>Min score: {cfg.minQualificationScore ?? 55}</span>
                      <span>Activity window: {cfg.recentActivityDays ?? 30}d</span>
                      <span>
                        Providers:{' '}
                        {providers
                          .map((p) => (p === 'exa_lite' ? 'Exa Lite' : 'Tavily Basic'))
                          .join(' → ')}
                      </span>
                      <span>Timezone: {c.timezone}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0 pt-1">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setExpandedAnalyticsId(expanded ? null : c.id)}
                    >
                      <BarChart3 className="h-3.5 w-3.5" />
                      Analytics
                      {expanded ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => openEdit(c)}>
                      <Pencil className="h-3.5 w-3.5" />
                      Edit
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => openDuplicate(c)} title="Duplicate campaign">
                      <Copy className="h-3.5 w-3.5" />
                    </Button>
                    <span className="text-[12.5px] text-[var(--text-secondary)]">
                      {active ? 'Active' : 'Paused'}
                    </span>
                    <Switch
                      checked={active}
                      onCheckedChange={(on) =>
                        statusMut.mutate({ id: c.id, status: on ? 'active' : 'paused' })
                      }
                    />
                  </div>
                </div>

                {expanded && <CampaignAnalyticsDrawer campaignId={c.id} />}
              </div>
            );
          })}
        </GroupedList>
      )}

      <Modal
        open={wizardOpen}
        onOpenChange={(o) => {
          setWizardOpen(o);
          if (!o) setEditingId(null);
        }}
        title={editingId ? 'Edit Campaign' : 'New Social Acquisition Campaign'}
        description="Configure independent Instagram and TikTok discovery agents, qualification criteria, and Exa Lite / Tavily Basic preferences."
        wide
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            saveMut.mutate();
          }}
        >
          {/* Templates row when creating */}
          {!editingId && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)]">
                <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                Quick-start templates
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {CAMPAIGN_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    onClick={() => setForm((prev) => ({ ...prev, ...tpl.data }))}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-2.5 text-left transition-colors hover:border-[var(--border-strong)] cursor-pointer"
                  >
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      {tpl.label}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)] line-clamp-2">
                      {tpl.summary}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Wizard Section Tabs */}
          <div className="flex flex-wrap gap-1.5 border-b border-[var(--border-subtle)] pb-2.5">
            {(
              [
                { id: 'identity', label: '1. Agents & Targets' },
                { id: 'markets', label: '2. Markets & Industries' },
                { id: 'qualification', label: '3. Qualification' },
                { id: 'providers', label: '4. Providers & Budgets' },
              ] as Array<{ id: WizardTab; label: string }>
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`rounded-full px-3 py-1 text-[12.5px] font-medium transition-colors cursor-pointer ${
                  tab === t.id
                    ? 'bg-[var(--text-primary)] text-[var(--bg-canvas)]'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === 'identity' && (
            <div className="space-y-3.5">
              <div>
                <label className="mb-1 block text-[13px] font-medium">Campaign name</label>
                <Input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Dubai & London Salons (30 IG + 30 TikTok)"
                />
              </div>
              <div>
                <label className="mb-1 block text-[13px] font-medium">Campaign objective</label>
                <Textarea
                  rows={2}
                  value={form.objective}
                  onChange={(e) => setForm({ ...form, objective: e.target.value })}
                  placeholder="What type of web development client opportunity is this campaign targeting?"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-medium text-[var(--text-primary)]">
                      Instagram Discovery Agent
                    </span>
                    <Switch
                      checked={form.instagramEnabled}
                      onCheckedChange={(on) => setForm({ ...form, instagramEnabled: on })}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] text-[var(--text-muted)]">
                      Daily qualified target (default 30)
                    </label>
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      disabled={!form.instagramEnabled}
                      value={form.instagramDailyTarget}
                      onChange={(e) =>
                        setForm({ ...form, instagramDailyTarget: Number(e.target.value) })
                      }
                    />
                  </div>
                </div>

                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-medium text-[var(--text-primary)]">
                      TikTok Discovery Agent
                    </span>
                    <Switch
                      checked={form.tiktokEnabled}
                      onCheckedChange={(on) => setForm({ ...form, tiktokEnabled: on })}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] text-[var(--text-muted)]">
                      Daily qualified target (default 30)
                    </label>
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      disabled={!form.tiktokEnabled}
                      value={form.tiktokDailyTarget}
                      onChange={(e) =>
                        setForm({ ...form, tiktokDailyTarget: Number(e.target.value) })
                      }
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'markets' && (
            <div className="space-y-3.5">
              <div>
                <label className="mb-1 block text-[13px] font-medium">
                  Target countries (comma-separated ISO codes: AE, US, GB, AU, CA)
                </label>
                <Input
                  required
                  value={form.targetCountriesText}
                  onChange={(e) => setForm({ ...form, targetCountriesText: e.target.value })}
                  placeholder="AE, GB, US"
                />
              </div>
              <div>
                <label className="mb-1 block text-[13px] font-medium">
                  Target cities (comma-separated)
                </label>
                <Input
                  value={form.targetCitiesText}
                  onChange={(e) => setForm({ ...form, targetCitiesText: e.target.value })}
                  placeholder="Dubai, London, Austin"
                />
              </div>
              <div>
                <label className="mb-1 block text-[13px] font-medium">
                  Target industries (comma-separated)
                </label>
                <Input
                  required
                  value={form.targetIndustriesText}
                  onChange={(e) => setForm({ ...form, targetIndustriesText: e.target.value })}
                  placeholder="hair salon, beauty studio, cafe, auto detailing"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[12.5px] font-medium">Geographic priority</label>
                  <Input
                    value={form.geographicPriorityNote}
                    onChange={(e) => setForm({ ...form, geographicPriorityNote: e.target.value })}
                    placeholder="e.g. Prioritize Dubai Marina & London"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12.5px] font-medium">Industry priority</label>
                  <Input
                    value={form.industryPriorityNote}
                    onChange={(e) => setForm({ ...form, industryPriorityNote: e.target.value })}
                    placeholder="e.g. Booking-heavy independent studios"
                  />
                </div>
              </div>
            </div>
          )}

          {tab === 'qualification' && (
            <div className="space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[13px] font-medium">
                    Minimum qualification score (0–100)
                  </label>
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    value={form.minQualificationScore}
                    onChange={(e) =>
                      setForm({ ...form, minQualificationScore: Number(e.target.value) })
                    }
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[13px] font-medium">
                    Recent social activity window (days)
                  </label>
                  <Input
                    type="number"
                    min={1}
                    max={365}
                    value={form.recentActivityDays}
                    onChange={(e) =>
                      setForm({ ...form, recentActivityDays: Number(e.target.value) })
                    }
                  />
                </div>
              </div>

              <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-3.5 py-2.5">
                <div>
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">
                    Require genuine website development opportunity
                  </div>
                  <div className="text-[12px] text-[var(--text-muted)]">
                    Reject businesses that already have a modern, fast, mobile-ready website.
                  </div>
                </div>
                <Switch
                  checked={form.requireWebsiteOpportunity}
                  onCheckedChange={(on) => setForm({ ...form, requireWebsiteOpportunity: on })}
                />
              </div>

              <div className="space-y-1.5">
                <div className="text-[13px] font-medium">Required verification evidence</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {EVIDENCE_OPTIONS.map((opt) => {
                    const checked = form.requiredVerificationEvidence.includes(opt.id);
                    return (
                      <label
                        key={opt.id}
                        className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-[12.5px] cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleEvidence(opt.id)}
                        />
                        <span>{opt.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {tab === 'providers' && (
            <div className="space-y-3.5">
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-3 space-y-2.5">
                <div className="text-[13px] font-medium text-[var(--text-primary)]">
                  Discovery Search Providers (Free-Tier Only)
                </div>
                <div className="flex items-center justify-between text-[12.5px]">
                  <span>1. Exa Lite (Primary Instagram & TikTok profile discovery)</span>
                  <Switch
                    checked={form.useExaLite}
                    onCheckedChange={(on) => setForm({ ...form, useExaLite: on })}
                  />
                </div>
                <div className="flex items-center justify-between text-[12.5px]">
                  <span>2. Tavily Basic (Secondary fallback & business verification)</span>
                  <Switch
                    checked={form.useTavilyBasic}
                    onCheckedChange={(on) => setForm({ ...form, useTavilyBasic: on })}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[12.5px] font-medium">AI daily token budget</label>
                  <Input
                    type="number"
                    min={1000}
                    max={5000000}
                    value={form.aiDailyTokenBudget}
                    onChange={(e) =>
                      setForm({ ...form, aiDailyTokenBudget: Number(e.target.value) })
                    }
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12.5px] font-medium">
                    Max engagement drafts / business
                  </label>
                  <Input
                    type="number"
                    min={1}
                    max={5}
                    value={form.maxEngagementOpportunitiesPerBusiness}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        maxEngagementOpportunitiesPerBusiness: Number(e.target.value),
                      })
                    }
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12.5px] font-medium">Daily workload cap</label>
                  <Input
                    type="number"
                    min={1}
                    max={200}
                    value={form.dailyWorkloadLimit}
                    onChange={(e) =>
                      setForm({ ...form, dailyWorkloadLimit: Number(e.target.value) })
                    }
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12.5px] font-medium">Timezone</label>
                  <Input
                    value={form.timezone}
                    onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[12.5px] font-medium">Schedule summary</label>
                <Input
                  value={form.scheduleSummary}
                  onChange={(e) => setForm({ ...form, scheduleSummary: e.target.value })}
                  placeholder="Mon–Fri · 09:00–18:00"
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
            <span className="text-[12px] text-[var(--text-muted)]">
              Combined daily target:{' '}
              <strong className="text-[var(--text-primary)]">
                {(form.instagramEnabled ? form.instagramDailyTarget : 0) +
                  (form.tiktokEnabled ? form.tiktokDailyTarget : 0)}
              </strong>{' '}
              businesses/day
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => setWizardOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="default" disabled={saveMut.isPending}>
                {editingId ? 'Save campaign' : 'Create campaign'}
              </Button>
            </div>
          </div>
        </form>
      </Modal>
    </div>
  );

  return embedded ? content : <PageContainer size="wide">{content}</PageContainer>;
}
