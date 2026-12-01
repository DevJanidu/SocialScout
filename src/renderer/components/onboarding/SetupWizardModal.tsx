import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Play,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { getApi } from '@renderer/lib/api';
import { useUIStore } from '@renderer/stores/ui-store';
import { Badge, Button, Input, Modal, Textarea } from '@renderer/components/ui/primitives';

export const SETUP_WIZARD_DONE_KEY = 'socialscout.setupWizardCompleted.v1';
export const BUSINESS_PROFILE_KEY = 'socialscout.businessProfile.v1';

interface BusinessProfile {
  businessName: string;
  servicesOffered: string;
  idealClients: string;
  objective: string;
}

const DEFAULT_PROFILE: BusinessProfile = {
  businessName: 'My Web Development Studio',
  servicesOffered: 'Custom websites, online booking systems, mobile redesigns, and local SEO',
  idealClients: 'Active local businesses on Instagram and TikTok with missing or outdated websites',
  objective: 'Acquire genuine web development clients every day from Instagram and TikTok',
};

const STEPS = [
  '1. Your Business',
  '2. Target Audience',
  '3. Social Accounts',
  '4. Search Providers',
  '5. Daily Goals',
  '6. Readiness Check',
  '7. Start Working',
];

function loadSavedProfile(): BusinessProfile {
  try {
    const raw = window.localStorage.getItem(BUSINESS_PROFILE_KEY);
    if (!raw) return DEFAULT_PROFILE;
    return { ...DEFAULT_PROFILE, ...(JSON.parse(raw) as Partial<BusinessProfile>) };
  } catch {
    return DEFAULT_PROFILE;
  }
}

export function SetupWizardModal({
  open,
  onOpenChange,
  onStartDay,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStartDay: () => void;
}) {
  const qc = useQueryClient();
  const { openSettings, pushToast } = useUIStore();
  const [step, setStep] = useState(0);

  // Step 1: Business profile
  const [profile, setProfile] = useState<BusinessProfile>(() => loadSavedProfile());

  // Step 2 & 5: Target audience & daily goals (backed by active campaign)
  const [countriesText, setCountriesText] = useState('US, GB, AE, AU, CA');
  const [citiesText, setCitiesText] = useState('London, Dubai, Austin, Sydney');
  const [industriesText, setIndustriesText] = useState('hair salon, beauty studio, cafe, auto detailing');
  const [igTarget, setIgTarget] = useState(30);
  const [ttTarget, setTtTarget] = useState(30);
  const [maxEngagement, setMaxEngagement] = useState(2);

  // Step 4: Exa Lite & Tavily Basic keys
  const [exaKey, setExaKey] = useState('');
  const [tavilyKey, setTavilyKey] = useState('');
  const [providerTestMsg, setProviderTestMsg] = useState<Record<string, string>>({});

  const campaignsQ = useQuery({
    queryKey: ['campaigns'],
    queryFn: () => getApi().campaigns.list(),
    enabled: open,
  });

  const socialQ = useQuery({
    queryKey: ['social-accounts'],
    queryFn: () => getApi().social.list(),
    enabled: open,
  });

  const searchProvidersQ = useQuery({
    queryKey: ['search-providers'],
    queryFn: () => getApi().searchProviders.list(),
    enabled: open,
  });

  const dbHealthQ = useQuery({
    queryKey: ['wizard-db-health'],
    queryFn: () => getApi().dashboard.dbHealth(),
    enabled: open && step >= 5,
  });

  const aiConnsQ = useQuery({
    queryKey: ['wizard-ai'],
    queryFn: () => getApi().ai.listConnections(),
    enabled: open && step >= 5,
  });

  const activeCampaign =
    (campaignsQ.data ?? []).find((c) => c.status === 'active') ?? (campaignsQ.data ?? [])[0] ?? null;

  useEffect(() => {
    if (!activeCampaign) return;
    setCountriesText((activeCampaign.targetCountries ?? []).join(', ') || 'US, GB, AE, AU, CA');
    setCitiesText((activeCampaign.targetCities ?? []).join(', ') || 'London, Dubai, Austin');
    setIndustriesText((activeCampaign.targetIndustries ?? []).join(', ') || 'hair salon, beauty studio, cafe');
    setIgTarget(activeCampaign.instagramDailyTarget ?? 30);
    setTtTarget(activeCampaign.tiktokDailyTarget ?? 30);
    setMaxEngagement(activeCampaign.config?.maxEngagementOpportunitiesPerBusiness ?? 2);
  }, [activeCampaign?.id]);

  const saveProviderMut = useMutation({
    mutationFn: async ({ id, apiKey }: { id: 'exa_lite' | 'tavily_basic'; apiKey: string }) => {
      await getApi().searchProviders.configure({ id, apiKey, enabled: true });
      const res = await getApi().searchProviders.testConnection(id);
      return { id, res };
    },
    onSuccess: ({ id, res }) => {
      void qc.invalidateQueries({ queryKey: ['search-providers'] });
      setProviderTestMsg((prev) => ({
        ...prev,
        [id]: res.ok ? `Connected (${res.latencyMs}ms)` : res.message,
      }));
      if (id === 'exa_lite') setExaKey('');
      if (id === 'tavily_basic') setTavilyKey('');
      pushToast(res.ok ? 'success' : 'error', res.ok ? 'Search provider connected!' : res.message);
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const saveCampaignAndGoals = async () => {
    try {
      window.localStorage.setItem(BUSINESS_PROFILE_KEY, JSON.stringify(profile));
    } catch {
      // ignore
    }
    const targetCountries = countriesText
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    const targetCities = citiesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const targetIndustries = industriesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const payload = {
      name: activeCampaign?.name || 'International Website Client Acquisition',
      objective: profile.objective,
      description: `${profile.businessName} — ${profile.servicesOffered}`,
      instagramEnabled: igTarget > 0,
      tiktokEnabled: ttTarget > 0,
      instagramDailyTarget: igTarget,
      tiktokDailyTarget: ttTarget,
      targetCountries: targetCountries.length > 0 ? targetCountries : ['US', 'GB', 'AE'],
      targetCities,
      targetIndustries: targetIndustries.length > 0 ? targetIndustries : ['hair salon', 'beauty studio'],
      dailyLeadTarget: Math.max(1, igTarget + ttTarget),
      config: {
        ...(activeCampaign?.config ?? {}),
        maxEngagementOpportunitiesPerBusiness: maxEngagement,
        requireWebsiteOpportunity: true,
        preferredDiscoveryProviders: ['exa_lite', 'tavily_basic'] as Array<'exa_lite' | 'tavily_basic'>,
      },
    };

    if (activeCampaign) {
      await getApi().campaigns.update(activeCampaign.id, payload);
      if (activeCampaign.status !== 'active') {
        await getApi().campaigns.updateStatus(activeCampaign.id, 'active');
      }
    } else {
      await getApi().campaigns.create({ ...payload, timezone: 'UTC' });
    }
    void qc.invalidateQueries({ queryKey: ['campaigns'] });
    void qc.invalidateQueries({ queryKey: ['work-session'] });
  };

  const finishWizard = async (startImmediately: boolean) => {
    try {
      await saveCampaignAndGoals();
      window.localStorage.setItem(SETUP_WIZARD_DONE_KEY, 'true');
      onOpenChange(false);
      if (startImmediately) {
        onStartDay();
      }
    } catch (err) {
      pushToast('error', String(err));
    }
  };

  const exa = (searchProvidersQ.data ?? []).find((p) => p.id === 'exa_lite');
  const tavily = (searchProvidersQ.data ?? []).find((p) => p.id === 'tavily_basic');
  const socialAccounts = socialQ.data ?? [];

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Welcome to SocialScout — Quick Setup"
      description="Set up your digital client-acquisition employee once. After this, you only need to press Start Day."
      wide
    >
      <div className="space-y-4">
        {/* Progress Step Pills */}
        <div className="flex flex-wrap gap-1.5">
          {STEPS.map((label, idx) => (
            <button
              key={label}
              type="button"
              onClick={() => setStep(idx)}
              className={`rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer ${
                idx === step
                  ? 'bg-[var(--accent)] text-white'
                  : idx < step
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Step 1: Your Business */}
        {step === 0 && (
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[13px] font-medium">Your business name</label>
              <Input
                value={profile.businessName}
                onChange={(e) => setProfile({ ...profile, businessName: e.target.value })}
                placeholder="e.g. PixelCraft Web Studio"
              />
            </div>
            <div>
              <label className="mb-1 block text-[13px] font-medium">Services you offer</label>
              <Input
                value={profile.servicesOffered}
                onChange={(e) => setProfile({ ...profile, servicesOffered: e.target.value })}
                placeholder="e.g. Website design, online booking, mobile redesigns"
              />
            </div>
            <div>
              <label className="mb-1 block text-[13px] font-medium">Your ideal clients</label>
              <Textarea
                rows={2}
                value={profile.idealClients}
                onChange={(e) => setProfile({ ...profile, idealClients: e.target.value })}
              />
            </div>
            <div>
              <label className="mb-1 block text-[13px] font-medium">Main business goal</label>
              <Input
                value={profile.objective}
                onChange={(e) => setProfile({ ...profile, objective: e.target.value })}
              />
            </div>
          </div>
        )}

        {/* Step 2: Target Audience */}
        {step === 1 && (
          <div className="space-y-3">
            <p className="text-[13px] text-[var(--text-secondary)]">
              Tell SocialScout where to look for businesses that need a better website. You can change these anytime in Campaigns.
            </p>
            <div>
              <label className="mb-1 block text-[13px] font-medium">
                Target countries (ISO codes: US, GB, AE, AU, CA)
              </label>
              <Input value={countriesText} onChange={(e) => setCountriesText(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-[13px] font-medium">Target cities</label>
              <Input value={citiesText} onChange={(e) => setCitiesText(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-[13px] font-medium">Target industries</label>
              <Input value={industriesText} onChange={(e) => setIndustriesText(e.target.value)} />
            </div>
          </div>
        )}

        {/* Step 3: Social Accounts */}
        {step === 2 && (
          <div className="space-y-3">
            <p className="text-[13px] text-[var(--text-secondary)]">
              Your existing connected Instagram and TikTok accounts are preserved automatically. Connecting via Zernio unlocks assisted posting when you are ready.
            </p>
            {socialAccounts.length > 0 ? (
              <div className="space-y-2">
                {socialAccounts.map((acc) => (
                  <div
                    key={acc.id}
                    className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-3.5 py-2.5"
                  >
                    <div>
                      <div className="text-[13.5px] font-medium capitalize">
                        {acc.platform} · {acc.displayName}
                      </div>
                      <div className="text-[12px] text-[var(--text-muted)]">Status: {acc.status}</div>
                    </div>
                    <Badge tone={acc.status === 'verified' ? 'success' : 'warning'}>
                      {acc.status === 'verified' ? 'Connected' : acc.status}
                    </Badge>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-4 text-[13px] text-[var(--text-secondary)]">
                No social accounts connected yet. You can still run discovery right away, or connect Instagram/TikTok now in Social Accounts.
              </div>
            )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                onOpenChange(false);
                openSettings('social');
              }}
            >
              Manage Social Accounts
            </Button>
          </div>
        )}

        {/* Step 4: Discovery Providers (Exa Lite & Tavily Basic only) */}
        {step === 3 && (
          <div className="space-y-3">
            <p className="text-[13px] text-[var(--text-secondary)]">
              SocialScout uses two free-tier search tools to find genuine Instagram and TikTok businesses without scraping or paid plans:
            </p>

            {/* Exa Lite */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[13.5px] font-medium">1. Exa Lite (Primary Discovery)</div>
                  <div className="text-[12px] text-[var(--text-muted)]">
                    Finds active Instagram and TikTok business profiles. Free tier: $10/month credits (~2,500 searches).
                  </div>
                </div>
                <Badge tone={exa?.configured ? 'success' : 'warning'}>
                  {exa?.configured ? `Connected (${exa.apiKeyHint})` : 'Not connected'}
                </Badge>
              </div>
              <div className="flex gap-2">
                <Input
                  type="password"
                  value={exaKey}
                  onChange={(e) => setExaKey(e.target.value)}
                  placeholder={exa?.configured ? 'Enter new Exa key to replace...' : 'Paste Exa API key'}
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={!exaKey.trim() || saveProviderMut.isPending}
                  onClick={() => saveProviderMut.mutate({ id: 'exa_lite', apiKey: exaKey })}
                >
                  Save & Test
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void getApi().window.openExternal('https://exa.ai/')}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </Button>
              </div>
              {providerTestMsg.exa_lite && (
                <div className="text-[12px] text-emerald-400">{providerTestMsg.exa_lite}</div>
              )}
            </div>

            {/* Tavily Basic */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[13.5px] font-medium">2. Tavily Basic (Backup Search & Website Verification)</div>
                  <div className="text-[12px] text-[var(--text-muted)]">
                    Steps in automatically if Exa reaches its limit and verifies business websites. Free tier: 1,000 searches/month.
                  </div>
                </div>
                <Badge tone={tavily?.configured ? 'success' : 'warning'}>
                  {tavily?.configured ? `Connected (${tavily.apiKeyHint})` : 'Not connected'}
                </Badge>
              </div>
              <div className="flex gap-2">
                <Input
                  type="password"
                  value={tavilyKey}
                  onChange={(e) => setTavilyKey(e.target.value)}
                  placeholder={tavily?.configured ? 'Enter new Tavily key to replace...' : 'Paste Tavily API key'}
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={!tavilyKey.trim() || saveProviderMut.isPending}
                  onClick={() => saveProviderMut.mutate({ id: 'tavily_basic', apiKey: tavilyKey })}
                >
                  Save & Test
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void getApi().window.openExternal('https://www.tavily.com/')}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </Button>
              </div>
              {providerTestMsg.tavily_basic && (
                <div className="text-[12px] text-emerald-400">{providerTestMsg.tavily_basic}</div>
              )}
            </div>
          </div>
        )}

        {/* Step 5: Daily Goals */}
        {step === 4 && (
          <div className="space-y-3">
            <p className="text-[13px] text-[var(--text-secondary)]">
              Choose how many genuine business opportunities SocialScout should aim to find and qualify each day.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[12.5px] font-medium">Instagram / day</label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  value={igTarget}
                  onChange={(e) => setIgTarget(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="mb-1 block text-[12.5px] font-medium">TikTok / day</label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  value={ttTarget}
                  onChange={(e) => setTtTarget(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="mb-1 block text-[12.5px] font-medium">Engagement ideas / biz</label>
                <Input
                  type="number"
                  min={1}
                  max={5}
                  value={maxEngagement}
                  onChange={(e) => setMaxEngagement(Number(e.target.value))}
                />
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-3.5 py-2.5 text-[12.5px] text-[var(--text-secondary)]">
              Combined daily goal: <strong className="text-[var(--text-primary)]">{igTarget + ttTarget} qualified businesses/day</strong> ({igTarget} Instagram + {ttTarget} TikTok).
            </div>
          </div>
        )}

        {/* Step 6: Readiness Check */}
        {step === 5 && (() => {
          const checks = [
            {
              id: 'db',
              ok: Boolean(dbHealthQ.data?.ok),
              label: 'PostgreSQL Database (SocialScout)',
              detail: dbHealthQ.data?.ok
                ? `Connected (${dbHealthQ.data.tableCount} tables ready)`
                : dbHealthQ.data?.error || 'Checking database connection...',
            },
            {
              id: 'search',
              ok: Boolean(exa?.configured || tavily?.configured),
              label: 'Search Discovery Providers (Exa Lite & Tavily Basic)',
              detail:
                exa?.configured && tavily?.configured
                  ? 'Both Exa Lite (primary) and Tavily Basic (backup) are connected.'
                  : exa?.configured
                    ? 'Exa Lite connected. Add Tavily Basic for automatic fallback.'
                    : tavily?.configured
                      ? 'Tavily Basic connected. Add Exa Lite for primary discovery.'
                      : 'No search keys added yet. Go back to Step 4 to add your free Exa Lite or Tavily Basic key.',
            },
            {
              id: 'campaign',
              ok: Boolean(activeCampaign),
              label: 'Active Acquisition Campaign',
              detail: activeCampaign
                ? `${activeCampaign.name} (${igTarget} Instagram + ${ttTarget} TikTok/day)`
                : 'Will be created automatically when you finish setup.',
            },
            {
              id: 'ai',
              ok: (aiConnsQ.data ?? []).some((c) => c.enabled && c.status === 'ready'),
              label: 'AI Assistant (Optional)',
              detail: (aiConnsQ.data ?? []).some((c) => c.enabled && c.status === 'ready')
                ? 'AI engine ready for enhanced summaries and drafting.'
                : 'Optional — SocialScout can still discover, inspect websites, and qualify clients without AI.',
            },
          ];
          return (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-medium">Automatic System Readiness Check</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    void dbHealthQ.refetch();
                    void searchProvidersQ.refetch();
                    void aiConnsQ.refetch();
                  }}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Recheck
                </Button>
              </div>
              {checks.map((chk) => (
                <div
                  key={chk.id}
                  className="flex items-start gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-3.5 py-2.5"
                >
                  {chk.ok ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  ) : (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-[var(--text-primary)]">{chk.label}</div>
                    <div className="text-[12px] text-[var(--text-secondary)]">{chk.detail}</div>
                  </div>
                </div>
              ))}
            </div>
          );
        })()}

        {/* Step 7: Start Working */}
        {step === 6 && (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-5 text-center space-y-3">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
              <Sparkles className="h-6 w-6" />
            </div>
            <div className="text-[17px] font-semibold text-[var(--text-primary)]">
              SocialScout is ready to work for {profile.businessName}
            </div>
            <p className="text-[13px] text-[var(--text-secondary)]">
              From now on, you do not need to run this wizard again. Just open SocialScout and press <strong>Start Day</strong>.
            </p>
            <div className="flex justify-center gap-2.5 pt-2">
              <Button type="button" variant="secondary" onClick={() => void finishWizard(false)}>
                Save & Go to Home
              </Button>
              <Button type="button" variant="default" onClick={() => void finishWizard(true)}>
                <Play className="h-4 w-4" />
                Start Day Now
              </Button>
            </div>
          </div>
        )}

        {/* Wizard Footer Navigation */}
        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={step === 0}
            onClick={() => setStep((s) => Math.max(0, s - 1))}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back
          </Button>
          {step < STEPS.length - 1 ? (
            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={async () => {
                if (step === 1 || step === 4) {
                  await saveCampaignAndGoals().catch(() => {});
                }
                setStep((s) => Math.min(STEPS.length - 1, s + 1));
              }}
            >
              Next
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          ) : (
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
