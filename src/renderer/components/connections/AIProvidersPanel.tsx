import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Copy,
  ExternalLink,
  FlaskConical,
  KeyRound,
  LogOut,
  MoreHorizontal,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import {
  AI_TASK_CATEGORIES,
  PENDING_AI_AUTH_STATES,
  PROVIDER_CATALOG,
  type AIAuthState,
  type AIIntelligenceMode,
  type AIProviderType,
  type AITaskCategory,
} from '@shared/constants/domain';
import type {
  AIConnectionDTO,
  AuthFlowStatusDTO,
  ProviderAuthCheckDTO,
  ProviderUsageSnapshotDTO,
  RouterTestResultDTO,
} from '@shared/types';
import { getApi } from '@renderer/lib/api';
import { cn, formatRelativeTime } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import { ProviderGlyph, ProviderIconBadge } from '@renderer/components/ui/brand-icons';
import { ModelSelectorPopover } from '@renderer/components/ui/model-selector';
import { ProviderUsageCard } from '@renderer/components/connections/ProviderUsageCard';
import {
  Badge,
  Button,
  Collapsible,
  GroupedList,
  Input,
  Select,
  StatusDot,
  Switch,
  Textarea,
  type BadgeTone,
} from '@renderer/components/ui/primitives';

interface ProviderGroupDef {
  groupId: string;
  title: string;
  iconKey: string;
  primaryType: AIProviderType;
  memberTypes: AIProviderType[];
  apiFallbackType?: AIProviderType;
  idleSubtitle: string;
  kind: 'native_account' | 'claude_compliant' | 'freellmapi' | 'ollama' | 'api_key';
  docsUrl: string;
  docsLabel: string;
  keyPlaceholder?: string;
  apiSectionTitle?: string;
  apiSectionHint?: string;
}

const PRIMARY_GROUPS: ProviderGroupDef[] = [
  {
    groupId: 'freellmapi',
    title: 'FreeLLMAPI',
    iconKey: 'freellmapi',
    primaryType: 'freellmapi',
    memberTypes: ['freellmapi'],
    idleSubtitle: 'Primary free intelligence engine · Local free model gateway',
    kind: 'freellmapi',
    docsUrl: 'https://github.com/tashfeenahmed/freellmapi',
    docsLabel: 'Install FreeLLMAPI',
    keyPlaceholder: 'freellmapi-...',
  },
  {
    groupId: 'ollama',
    title: 'Ollama',
    iconKey: 'ollama',
    primaryType: 'ollama',
    memberTypes: ['ollama'],
    idleSubtitle: 'Optional local fallback · Private models on this computer',
    kind: 'ollama',
    docsUrl: 'https://ollama.com/download',
    docsLabel: 'Download Ollama',
  },
  {
    groupId: 'codex',
    title: 'Codex',
    iconKey: 'openai_codex',
    primaryType: 'openai_codex',
    memberTypes: ['openai_codex', 'chatgpt_api'],
    apiFallbackType: 'chatgpt_api',
    idleSubtitle: 'Optional · Sign in with your ChatGPT account',
    kind: 'native_account',
    docsUrl: 'https://developers.openai.com/codex/cli/',
    docsLabel: 'Install OpenAI Codex CLI',
    keyPlaceholder: 'sk-proj-...',
    apiSectionTitle: 'Separate OpenAI API key (optional)',
    apiSectionHint:
      'Use direct OpenAI Responses API pay-as-you-go billing as a separate connection. Never silently replaces your ChatGPT account session.',
  },
  {
    groupId: 'antigravity',
    title: 'Google Antigravity',
    iconKey: 'google_antigravity',
    primaryType: 'google_antigravity',
    memberTypes: ['google_antigravity', 'google_gemini'],
    apiFallbackType: 'google_gemini',
    idleSubtitle: 'Optional · Sign in with Google via official ACP runtime',
    kind: 'native_account',
    docsUrl: 'https://antigravity.google/docs/ide/extensions/acp/',
    docsLabel: 'Antigravity ACP documentation',
    keyPlaceholder: 'AIza...',
    apiSectionTitle: 'Separate Google Gemini API key (optional)',
    apiSectionHint:
      'Connect Google AI Studio for direct Gemini Developer API inference separately from the Antigravity ACP runtime.',
  },
  {
    groupId: 'claude',
    title: 'Claude',
    iconKey: 'claude',
    primaryType: 'claude',
    memberTypes: ['claude', 'custom_anthropic'],
    apiFallbackType: 'claude',
    idleSubtitle: 'Optional · Connect with an official Anthropic API key',
    kind: 'claude_compliant',
    docsUrl: 'https://console.anthropic.com/settings/keys',
    docsLabel: 'Get an Anthropic API key',
    keyPlaceholder: 'sk-ant-...',
    apiSectionTitle: 'Custom Anthropic endpoint (optional)',
    apiSectionHint:
      'Connect another host that speaks the Anthropic Messages API without changing your primary Anthropic key.',
  },
];

const EXTRA_GROUPS: ProviderGroupDef[] = [
  {
    groupId: 'custom_openai',
    title: 'Custom OpenAI-Compatible',
    iconKey: 'custom_openai',
    primaryType: 'custom_openai',
    memberTypes: ['custom_openai'],
    idleSubtitle: 'Not configured · OpenRouter, Groq, LM Studio, vLLM',
    kind: 'api_key',
    docsUrl: 'https://openrouter.ai/keys',
    docsLabel: 'OpenRouter / compatible gateways',
    keyPlaceholder: 'API key (optional for local servers)',
  },
  {
    groupId: 'custom_anthropic',
    title: 'Custom Anthropic-Compatible',
    iconKey: 'custom_anthropic',
    primaryType: 'custom_anthropic',
    memberTypes: ['custom_anthropic'],
    idleSubtitle: 'Not configured · Compatible Anthropic Messages gateway',
    kind: 'api_key',
    docsUrl: 'https://docs.anthropic.com/',
    docsLabel: 'Anthropic Messages API docs',
    keyPlaceholder: 'API key',
  },
];

const INTELLIGENCE_MODES: Array<{
  id: AIIntelligenceMode;
  label: string;
  description: string;
}> = [
  {
    id: 'free_only',
    label: 'Free Only',
    description:
      'Default. Uses deterministic code and FreeLLMAPI (plus Ollama if enabled). Never calls paid AI subscriptions.',
  },
  {
    id: 'balanced',
    label: 'Balanced',
    description:
      'Prefers FreeLLMAPI first and only allows explicitly authorized premium AI within your configured budgets.',
  },
  {
    id: 'performance',
    label: 'Performance',
    description:
      'Selects the strongest available model according to task complexity and your configured permissions.',
  },
];

function authStateDisplay(state: AIAuthState): { tone: BadgeTone; label: string } {
  switch (state) {
    case 'authenticated':
      return { tone: 'success', label: 'Authenticated' };
    case 'checking_runtime':
      return { tone: 'info', label: 'Checking runtime' };
    case 'runtime_available':
      return { tone: 'neutral', label: 'Runtime available' };
    case 'auth_initiated':
      return { tone: 'info', label: 'Authentication initiated' };
    case 'waiting_for_browser_auth':
      return { tone: 'info', label: 'Waiting for browser authorization' };
    case 'waiting_for_auth_code':
      return { tone: 'info', label: 'Waiting for authorization code' };
    case 'verifying_auth':
      return { tone: 'info', label: 'Verifying authorization' };
    case 'usage_limit_reached':
      return { tone: 'warning', label: 'Usage limit reached' };
    case 'auth_expired':
      return { tone: 'warning', label: 'Authentication expired' };
    case 'auth_failed':
      return { tone: 'danger', label: 'Authentication failed' };
    case 'cancelled':
      return { tone: 'neutral', label: 'Cancelled' };
    case 'disconnected':
      return { tone: 'neutral', label: 'Disconnected' };
    case 'not_configured':
      return { tone: 'neutral', label: 'Not configured' };
    case 'not_signed_in':
    default:
      return { tone: 'warning', label: 'Not signed in' };
  }
}

function summarizeGroupRow(
  group: ProviderGroupDef,
  conns: AIConnectionDTO[],
  probe?: ProviderAuthCheckDTO,
  activeFlow?: AuthFlowStatusDTO | null,
  checking?: boolean
): { tone: BadgeTone; subtitle: string; isConfigured: boolean } {
  // Pending backend flow ALWAYS takes precedence over stale cache or probes
  if (activeFlow && PENDING_AI_AUTH_STATES.has(activeFlow.state)) {
    const disp = authStateDisplay(activeFlow.state);
    return {
      tone: disp.tone,
      subtitle: disp.label,
      isConfigured: conns.length > 0,
    };
  }
  if (checking) {
    return {
      tone: 'info',
      subtitle: 'Checking runtime...',
      isConfigured: conns.length > 0,
    };
  }

  const active =
    conns.find((c) => c.enabled && c.isActiveAccount && c.authState === 'authenticated') ??
    conns.find((c) => c.enabled && c.authState === 'authenticated') ??
    conns.find((c) => c.enabled && c.isActiveAccount) ??
    conns[0];

  if (active) {
    const isExhausted =
      active.usageState === 'exhausted' ||
      active.status === 'quota_exhausted' ||
      active.authState === 'usage_limit_reached';
    const disp = isExhausted
      ? { tone: 'warning' as BadgeTone, label: 'Connected · Usage limit reached' }
      : authStateDisplay(active.authState);
    if (active.authState === 'authenticated' || active.authState === 'usage_limit_reached') {
      const identity = active.accountEmail
        ? `${active.accountEmail}${active.accountPlan ? ` (${active.accountPlan})` : ''}`
        : active.authMethod === 'official_cli'
          ? 'Account identity unavailable from runtime'
          : active.accountLabel || active.defaultModel || null;
      const subtitle = identity ? `${disp.label} · ${identity}` : disp.label;
      return { tone: disp.tone, subtitle, isConfigured: true };
    }
    return { tone: disp.tone, subtitle: disp.label, isConfigured: true };
  }

  if (probe) {
    if (probe.existingSystemSessionDetected && (probe.authState === 'authenticated' || probe.authState === 'usage_limit_reached')) {
      const id = probe.account?.email || 'Existing local session detected';
      return { tone: 'info', subtitle: `Existing session · ${id}`, isConfigured: false };
    }
    const disp = authStateDisplay(probe.authState);
    return { tone: disp.tone, subtitle: disp.label, isConfigured: false };
  }

  return { tone: 'neutral', subtitle: group.idleSubtitle, isConfigured: false };
}

interface ApiFormState {
  name: string;
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  requestTimeoutMs: number;
  maxOutputTokens: number;
  dailyRequestBudget: number;
  monthlyTokenBudget: number;
  rateLimitRpm: number;
  quotaResetHourUtc: number;
  allowPremiumRouting: boolean;
}

export function AIProvidersPanel({ compact = false }: { compact?: boolean }) {
  const qc = useQueryClient();
  const { pushToast, advancedMode } = useUIStore();

  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);
  const [showMoreProviders, setShowMoreProviders] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [showApiFormFor, setShowApiFormFor] = useState<string | null>(null);
  const [probes, setProbes] = useState<Record<string, ProviderAuthCheckDTO>>({});
  const [usageSnapshots, setUsageSnapshots] = useState<Record<string, ProviderUsageSnapshotDTO | null>>({});
  const [checkingGroups, setCheckingGroups] = useState<Record<string, boolean>>({});
  const [authCodeInputs, setAuthCodeInputs] = useState<Record<string, string>>({});
  const [manualCliPaths, setManualCliPaths] = useState<Record<string, string>>({});

  const [apiForm, setApiForm] = useState<ApiFormState>({
    name: '',
    apiKey: '',
    baseUrl: '',
    defaultModel: '',
    requestTimeoutMs: 30000,
    maxOutputTokens: 1024,
    dailyRequestBudget: 250,
    monthlyTokenBudget: 2_000_000,
    rateLimitRpm: 30,
    quotaResetHourUtc: 0,
    allowPremiumRouting: false,
  });

  // Router test bench (Advanced Mode)
  const [testCategory, setTestCategory] = useState<AITaskCategory>('text_summarization');
  const [testPrompt, setTestPrompt] = useState('Summarize why a local salon benefits from an online booking website.');
  const [testAllowPremium, setTestAllowPremium] = useState(false);
  const [routerResult, setRouterResult] = useState<RouterTestResultDTO | null>(null);

  const connsQ = useQuery({
    queryKey: ['ai-connections'],
    queryFn: () => getApi().ai.listConnections(),
    refetchInterval: 8000,
  });

  // ALWAYS hydrate active/pending auth flows from privileged backend AIAuthManager so
  // navigating away or closing & reopening Settings NEVER loses pending authorization panels!
  const activeFlowsQ = useQuery({
    queryKey: ['ai-auth-active-flows'],
    queryFn: () => getApi().ai.listActiveAuthFlows(),
    refetchInterval: (query) => {
      const list = query.state.data ?? [];
      return list.some((f) => PENDING_AI_AUTH_STATES.has(f.state)) ? 1500 : 6000;
    },
  });

  const settingsQ = useQuery({
    queryKey: ['settings'],
    queryFn: () => getApi().settings.get(),
  });

  const allGroups = [...PRIMARY_GROUPS, ...EXTRA_GROUPS];
  const backendFlows = activeFlowsQ.data ?? [];

  const getActiveFlowForGroup = (group: ProviderGroupDef): AuthFlowStatusDTO | null => {
    return (
      backendFlows.find(
        (f) => group.memberTypes.includes(f.providerType) && PENDING_AI_AUTH_STATES.has(f.state)
      ) ??
      backendFlows.find((f) => group.memberTypes.includes(f.providerType)) ??
      null
    );
  };

  // Auto-expand a provider group if the user reopened Settings while a sign-in is waiting for a code!
  useEffect(() => {
    if (expandedGroup) return;
    const pending = backendFlows.find((f) => PENDING_AI_AUTH_STATES.has(f.state));
    if (!pending) return;
    const matchingGroup = allGroups.find((g) => g.memberTypes.includes(pending.providerType));
    if (matchingGroup) {
      setExpandedGroup(matchingGroup.groupId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendFlows.length]);

  const runProbeForGroup = async (group: ProviderGroupDef, silent = true) => {
    // NEVER probe over an active pending auth flow!
    const existingFlow = getActiveFlowForGroup(group);
    if (existingFlow && PENDING_AI_AUTH_STATES.has(existingFlow.state)) {
      return;
    }
    setCheckingGroups((prev) => ({ ...prev, [group.groupId]: true }));
    try {
      const res = await getApi().ai.checkAuth(group.primaryType);
      setProbes((prev) => ({ ...prev, [group.groupId]: res }));
      if (res.connectionId && res.usage) {
        setUsageSnapshots((prev) => ({ ...prev, [res.connectionId!]: res.usage! }));
      }
      void qc.invalidateQueries({ queryKey: ['ai-connections'] });
      void qc.invalidateQueries({ queryKey: ['ai-auth-active-flows'] });
      if (!silent) {
        pushToast(res.authState === 'authenticated' ? 'success' : 'info', res.message);
      }
    } catch (err) {
      if (!silent) pushToast('error', String(err));
    } finally {
      setCheckingGroups((prev) => ({ ...prev, [group.groupId]: false }));
    }
  };

  // Background check on expand — safely skipped if a pending auth flow is active
  useEffect(() => {
    if (!expandedGroup) return;
    const grp = allGroups.find((g) => g.groupId === expandedGroup);
    if (!grp) return;
    const existingFlow = getActiveFlowForGroup(grp);
    if (existingFlow && PENDING_AI_AUTH_STATES.has(existingFlow.state)) return;
    void runProbeForGroup(grp, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedGroup]);

  const updateSettingsMut = useMutation({
    mutationFn: (patch: Parameters<ReturnType<typeof getApi>['settings']['update']>[0]) =>
      getApi().settings.update(patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['settings'] });
      pushToast('success', 'Routing preferences saved.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const startAuthMut = useMutation({
    mutationFn: async (params: {
      groupId: string;
      providerType: AIProviderType;
      connectionId?: string;
      method: 'browser' | 'device_code' | 'acp_google';
      isolatedAccount?: boolean;
      accountLabel?: string;
    }) => {
      const flow = await getApi().ai.startAuth({
        providerType: params.providerType,
        connectionId: params.connectionId,
        method: params.method,
        isolatedAccount: params.isolatedAccount ?? false,
        accountLabel: params.accountLabel,
      });
      return { groupId: params.groupId, flow };
    },
    onSuccess: ({ flow }) => {
      // Clear any previous code input on fresh sign-in
      setAuthCodeInputs((prev) => ({ ...prev, [flow.flowId]: '' }));
      void qc.invalidateQueries({ queryKey: ['ai-auth-active-flows'] });
      void qc.invalidateQueries({ queryKey: ['ai-connections'] });
      if (flow.error) {
        pushToast('error', flow.error);
      } else {
        pushToast('info', flow.message);
      }
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const completeAuthMut = useMutation({
    mutationFn: async ({ flowId, code }: { flowId: string; code: string }) => {
      try {
        return await getApi().ai.completeAuth({ flowId, callbackUrlOrCode: code });
      } finally {
        // Immediately wipe authorization code from renderer memory!
        setAuthCodeInputs((prev) => {
          const next = { ...prev };
          delete next[flowId];
          return next;
        });
      }
    },
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['ai-auth-active-flows'] });
      void qc.invalidateQueries({ queryKey: ['ai-connections'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast(
        res.authState === 'authenticated' ? 'success' : 'error',
        res.message
      );
    },
    onError: (err) => {
      void qc.invalidateQueries({ queryKey: ['ai-auth-active-flows'] });
      void qc.invalidateQueries({ queryKey: ['ai-connections'] });
      pushToast('error', String(err));
    },
  });

  const cancelAuthMut = useMutation({
    mutationFn: async (flowId: string) => {
      setAuthCodeInputs((prev) => {
        const next = { ...prev };
        delete next[flowId];
        return next;
      });
      return getApi().ai.cancelAuth(flowId);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['ai-auth-active-flows'] });
      void qc.invalidateQueries({ queryKey: ['ai-connections'] });
      pushToast('info', 'Sign-in cancelled.');
    },
  });

  const adoptExistingMut = useMutation({
    mutationFn: async (group: ProviderGroupDef) => {
      const verified = await getApi().ai.adoptExistingSession(group.primaryType);
      return { groupId: group.groupId, verified };
    },
    onSuccess: ({ groupId, verified }) => {
      setProbes((prev) => ({ ...prev, [groupId]: verified }));
      void qc.invalidateQueries({ queryKey: ['ai-connections'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast(
        verified.authState === 'authenticated' || verified.authState === 'usage_limit_reached'
          ? 'success'
          : 'info',
        verified.message
      );
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const connectLocalMut = useMutation({
    mutationFn: async (params: {
      group: ProviderGroupDef;
      apiKey?: string;
      baseUrl?: string;
    }) => {
      const catalog = PROVIDER_CATALOG[params.group.primaryType];
      const created = await getApi().ai.createConnection({
        providerType: params.group.primaryType,
        name: catalog.displayName,
        authMethod: params.apiKey?.trim() ? 'api_key' : 'none',
        apiKey: params.apiKey?.trim() || undefined,
        baseUrl: params.baseUrl?.trim() || catalog.defaultBaseUrl,
        enabled: true,
        allowPremiumRouting: false,
      });
      const verified = await getApi().ai.verifyConnection(created.id);
      return { groupId: params.group.groupId, verified };
    },
    onSuccess: ({ groupId, verified }) => {
      setProbes((prev) => ({ ...prev, [groupId]: verified }));
      setShowApiFormFor(null);
      void qc.invalidateQueries({ queryKey: ['ai-connections'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast(verified.authState === 'authenticated' ? 'success' : 'info', verified.message);
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const createApiMut = useMutation({
    mutationFn: async ({
      providerType,
      form,
    }: {
      providerType: AIProviderType;
      form: ApiFormState;
    }) => {
      const catalog = PROVIDER_CATALOG[providerType];
      const created = await getApi().ai.createConnection({
        providerType,
        name: form.name.trim() || catalog.displayName,
        authMethod: form.apiKey.trim() ? 'api_key' : 'none',
        apiKey: form.apiKey.trim() || undefined,
        baseUrl: form.baseUrl.trim() || catalog.defaultBaseUrl,
        defaultModel: form.defaultModel.trim() || null,
        enabled: true,
        requestTimeoutMs: Number(form.requestTimeoutMs),
        maxOutputTokens: Number(form.maxOutputTokens),
        dailyRequestBudget: Number(form.dailyRequestBudget),
        monthlyTokenBudget: Number(form.monthlyTokenBudget),
        rateLimitRpm: Number(form.rateLimitRpm),
        quotaResetHourUtc: Number(form.quotaResetHourUtc),
        allowPremiumRouting: form.allowPremiumRouting,
      });
      return getApi().ai.verifyConnection(created.id);
    },
    onSuccess: (verified) => {
      setShowApiFormFor(null);
      void qc.invalidateQueries({ queryKey: ['ai-connections'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast(verified.authState === 'authenticated' ? 'success' : 'info', verified.message);
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const verifyConnMut = useMutation({
    mutationFn: (id: string) => getApi().ai.verifyConnection(id),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['ai-connections'] });
      void qc.invalidateQueries({ queryKey: ['ai-auth-active-flows'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast(
        res.authState === 'authenticated' || res.authState === 'usage_limit_reached'
          ? 'success'
          : 'info',
        res.message
      );
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const switchAccountMut = useMutation({
    mutationFn: (id: string) => getApi().ai.switchAccount(id),
    onSuccess: (conn) => {
      setOpenMenuId(null);
      void qc.invalidateQueries({ queryKey: ['ai-connections'] });
      pushToast('success', `Switched active account to ${conn.accountEmail || conn.name}.`);
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const disconnectMut = useMutation({
    mutationFn: (id: string) => getApi().ai.disconnectAccount(id),
    onSuccess: () => {
      setOpenMenuId(null);
      void qc.invalidateQueries({ queryKey: ['ai-connections'] });
      void qc.invalidateQueries({ queryKey: ['ai-auth-active-flows'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast('info', 'Account disconnected.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => getApi().ai.deleteConnection(id),
    onSuccess: () => {
      setOpenMenuId(null);
      void qc.invalidateQueries({ queryKey: ['ai-connections'] });
      void qc.invalidateQueries({ queryKey: ['ai-auth-active-flows'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast('info', 'Connection removed.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const updateConnMut = useMutation({
    mutationFn: (patch: Parameters<ReturnType<typeof getApi>['ai']['updateConnection']>[0]) =>
      getApi().ai.updateConnection(patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['ai-connections'] });
      pushToast('success', 'Connection updated.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const routerTestMut = useMutation({
    mutationFn: () =>
      getApi().ai.testRouter({
        category: testCategory,
        prompt: testPrompt,
        allowPremium: testAllowPremium,
        requireStructuredJson: false,
        maxOutputTokens: 256,
      }),
    onSuccess: (res) => {
      setRouterResult(res);
      void qc.invalidateQueries({ queryKey: ['ai-usage'] });
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const connections = connsQ.data ?? [];
  const currentMode: AIIntelligenceMode = settingsQ.data?.intelligenceMode ?? 'free_only';
  const taskPrefs = settingsQ.data?.taskModelPreferences ?? {};

  const openApiForm = (groupId: string, providerType: AIProviderType, detectedBaseUrl?: string | null) => {
    const catalog = PROVIDER_CATALOG[providerType];
    setShowApiFormFor(groupId);
    setApiForm({
      name: catalog.displayName,
      apiKey: '',
      baseUrl: detectedBaseUrl && /^https?:\/\//i.test(detectedBaseUrl) ? detectedBaseUrl : catalog.defaultBaseUrl,
      defaultModel: providerType === 'freellmapi' ? 'auto' : '',
      requestTimeoutMs: 30000,
      maxOutputTokens: 1024,
      dailyRequestBudget: providerType === 'freellmapi' ? 35_000 : 250,
      monthlyTokenBudget: 2_000_000,
      rateLimitRpm: 30,
      quotaResetHourUtc: 0,
      allowPremiumRouting: false,
    });
  };

  const renderActiveAuthPanel = (flow: AuthFlowStatusDTO, group: ProviderGroupDef) => {
    const disp = authStateDisplay(flow.state);
    const isPending = PENDING_AI_AUTH_STATES.has(flow.state);
    const isVerifying = flow.state === 'verifying_auth' || completeAuthMut.isPending;
    const codeValue = authCodeInputs[flow.flowId] ?? '';
    const isErrorState = flow.state === 'auth_failed' || flow.state === 'auth_expired';

    return (
      <div
        key={flow.flowId}
        className={cn(
          'rounded-xl border p-4 space-y-3.5',
          isErrorState
            ? 'border-red-500/30 bg-red-500/8'
            : 'border-blue-500/30 bg-blue-500/10'
        )}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-[14px] font-medium text-[var(--text-primary)]">
            <StatusDot tone={disp.tone} pulse={isPending} />
            <span>{disp.label}</span>
          </div>
          <div className="flex items-center gap-2">
            {(isErrorState || flow.canRetry) && (
              <Button
                size="xs"
                variant="secondary"
                disabled={startAuthMut.isPending}
                onClick={() =>
                  startAuthMut.mutate({
                    groupId: group.groupId,
                    providerType: flow.providerType,
                    connectionId: flow.connectionId || undefined,
                    method:
                      flow.method === 'device_code'
                        ? 'device_code'
                        : flow.method === 'acp_google'
                          ? 'acp_google'
                          : 'browser',
                  })
                }
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Retry
              </Button>
            )}
            <Button
              size="xs"
              variant="ghost"
              disabled={cancelAuthMut.isPending}
              onClick={() => cancelAuthMut.mutate(flow.flowId)}
            >
              <X className="h-3.5 w-3.5" />
              Cancel
            </Button>
          </div>
        </div>

        {/* Clear step instructions for Authorization Code providers (e.g. Google Antigravity) */}
        {flow.requiresCodeInput && !isErrorState && (
          <ol className="list-decimal list-inside space-y-1 text-[13px] text-[var(--text-secondary)]">
            <li>Open the official Google sign-in page in your browser and select your account.</li>
            <li>Copy the authorization code (or full redirect URL) shown after approval.</li>
            <li>Paste it below and click <strong>Verify &amp; Finish</strong>.</li>
          </ol>
        )}

        <p className={cn('text-[13px]', isErrorState ? 'text-red-300' : 'text-[var(--text-secondary)]')}>
          {flow.error || flow.message}
        </p>

        {/* Browser launch button */}
        {flow.authorizationUrl && !isErrorState && (
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              size="sm"
              variant={flow.requiresCodeInput ? 'secondary' : 'default'}
              onClick={() => void getApi().window.openExternal(flow.authorizationUrl!)}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {flow.providerType === 'google_antigravity'
                ? 'Open Google sign-in'
                : 'Open browser sign-in'}
            </Button>
          </div>
        )}

        {/* Codex Device-Code Box */}
        {flow.userCode && !isErrorState && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-4 py-3">
            <span className="font-mono-code text-[18px] font-semibold tracking-wider text-[var(--text-primary)]">
              {flow.userCode}
            </span>
            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                void navigator.clipboard.writeText(flow.userCode!);
                pushToast('success', 'Device code copied to clipboard.');
              }}
            >
              <Copy className="h-3.5 w-3.5" />
              Copy code
            </Button>
          </div>
        )}

        {/* Authorization Code Submission Form (Google Antigravity ACP) */}
        {flow.requiresCodeInput && !isErrorState && (
          <form
            className="flex flex-wrap items-center gap-2.5 pt-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (!codeValue.trim() || isVerifying) return;
              completeAuthMut.mutate({ flowId: flow.flowId, code: codeValue.trim() });
            }}
          >
            <Input
              className="flex-1 min-w-[240px]"
              type="text"
              autoComplete="off"
              spellCheck={false}
              disabled={isVerifying}
              value={codeValue}
              onChange={(e) =>
                setAuthCodeInputs((prev) => ({ ...prev, [flow.flowId]: e.target.value }))
              }
              placeholder={flow.codePromptHint || 'Paste authorization code or callback URL...'}
            />
            <Button
              type="submit"
              size="md"
              variant="default"
              disabled={!codeValue.trim() || isVerifying}
            >
              {isVerifying ? 'Verifying...' : 'Verify & Finish'}
            </Button>
          </form>
        )}
      </div>
    );
  };

  const renderAccountCard = (conn: AIConnectionDTO, group: ProviderGroupDef, siblingCount: number) => {
    const isAuthenticated =
      conn.authState === 'authenticated' || conn.authState === 'usage_limit_reached';
    const isUsageExhausted =
      isAuthenticated &&
      (conn.usageState === 'exhausted' ||
        conn.status === 'quota_exhausted' ||
        conn.authState === 'usage_limit_reached');
    const disp = isUsageExhausted
      ? { tone: 'warning' as BadgeTone, label: 'Connected · Usage limit reached' }
      : authStateDisplay(conn.authState);
    const liveSnapshot = usageSnapshots[conn.id] ?? conn.usageSnapshot ?? null;
    const isNativeAccount = conn.authMethod === 'official_cli';
    const isPending = PENDING_AI_AUTH_STATES.has(conn.authState);
    const menuOpen = openMenuId === conn.id;

    // Honest identity display — never fabricate email or subscription tier
    const identityTitle = conn.accountEmail
      ? conn.accountEmail
      : conn.accountLabel || conn.name;
    const identitySubtitle =
      isAuthenticated
        ? conn.accountEmail
          ? `${disp.label}${conn.authVerifiedAt && !isUsageExhausted ? ` · Verified ${formatRelativeTime(conn.authVerifiedAt)}` : ''}`
          : isNativeAccount
            ? `${disp.label} · Account identity unavailable from runtime`
            : `${disp.label}${conn.apiKeyHint ? ` · Key ${conn.apiKeyHint}` : ''}`
        : `${disp.label}${conn.apiKeyHint ? ` · Key ${conn.apiKeyHint}` : ''}`;

    return (
      <div
        key={conn.id}
        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <ProviderGlyph provider={conn.providerType} className="h-5 w-5 shrink-0" />
            <StatusDot tone={disp.tone} pulse={isPending} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[14.5px] font-medium text-[var(--text-primary)] truncate">
                  {identityTitle}
                </span>
                {conn.accountPlan && (
                  <Badge tone={conn.authMethod === 'api_key' ? 'neutral' : 'info'}>
                    {conn.accountPlan}
                  </Badge>
                )}
                {conn.isActiveAccount && isAuthenticated && siblingCount > 1 && (
                  <Badge tone="success">Active</Badge>
                )}
                {conn.profileDir && <Badge tone="neutral">Isolated</Badge>}
              </div>
              <div className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
                {identitySubtitle}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 relative">
            {isNativeAccount && !isAuthenticated && !isPending && (
              <Button
                size="sm"
                variant="default"
                disabled={startAuthMut.isPending}
                onClick={() =>
                  startAuthMut.mutate({
                    groupId: group.groupId,
                    providerType: conn.providerType,
                    connectionId: conn.id,
                    method: conn.providerType === 'google_antigravity' ? 'acp_google' : 'browser',
                  })
                }
              >
                {conn.authState === 'auth_expired' || conn.authState === 'auth_failed'
                  ? 'Reconnect'
                  : 'Sign in'}
              </Button>
            )}

            {!isPending && (
              <Button
                size="sm"
                variant="secondary"
                disabled={verifyConnMut.isPending}
                onClick={() => verifyConnMut.mutate(conn.id)}
              >
                <RefreshCw className={cn('h-3.5 w-3.5', verifyConnMut.isPending && 'animate-spin')} />
                Verify
              </Button>
            )}

            <Button
              size="icon"
              variant="ghost"
              title="Account actions"
              onClick={() => setOpenMenuId(menuOpen ? null : conn.id)}
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>

            {menuOpen && (
              <div className="absolute right-0 top-10 z-20 w-52 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 shadow-xl">
                {!conn.isActiveAccount && isAuthenticated && siblingCount > 1 && (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    onClick={() => switchAccountMut.mutate(conn.id)}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    Switch to this account
                  </button>
                )}
                {isNativeAccount && (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    onClick={() => {
                      setOpenMenuId(null);
                      startAuthMut.mutate({
                        groupId: group.groupId,
                        providerType: conn.providerType,
                        connectionId: conn.id,
                        method: conn.providerType === 'google_antigravity' ? 'acp_google' : 'browser',
                      });
                    }}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Reconnect in browser
                  </button>
                )}
                {isAuthenticated && (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    onClick={() => {
                      setOpenMenuId(null);
                      updateConnMut.mutate({ id: conn.id, enabled: !conn.enabled });
                    }}
                  >
                    <Switch checked={conn.enabled} onCheckedChange={() => {}} />
                    {conn.enabled ? 'Pause connection' : 'Enable connection'}
                  </button>
                )}
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-amber-300 hover:bg-[var(--bg-hover)] cursor-pointer"
                  onClick={() => disconnectMut.mutate(conn.id)}
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Disconnect account
                </button>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-red-400 hover:bg-[var(--bg-hover)] cursor-pointer"
                  onClick={() => deleteMut.mutate(conn.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remove connection
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Model Selector — available when authenticated (preferences preserved even if usage exhausted!) */}
        {isAuthenticated && conn.availableModels.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <span className="text-[13px] text-[var(--text-muted)]">Model</span>
            <ModelSelectorPopover
              className="flex-1 min-w-[220px]"
              models={conn.availableModels}
              providerType={conn.providerType}
              value={conn.defaultModel ?? conn.availableModels[0]?.modelId ?? ''}
              onChange={(modelId) => updateConnMut.mutate({ id: conn.id, defaultModel: modelId })}
            />
            <span className="text-[12px] text-[var(--text-muted)]">
              {isUsageExhausted
                ? 'Preference saved · Paused until reset'
                : `${conn.availableModels.length} available`}
            </span>
          </div>
        )}

        {/* Non-authenticated state explanation */}
        {conn.lastError && !isAuthenticated && !isPending && (
          <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200 flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
            <span>{conn.lastError}</span>
          </div>
        )}

        {/* Unified Live Usage Card (Provider-reported + clearly separated SocialScout local usage) */}
        {isAuthenticated && (
          <ProviderUsageCard
            connection={conn}
            snapshot={liveSnapshot}
            onRefreshed={(next) => {
              setUsageSnapshots((prev) => ({ ...prev, [conn.id]: next }));
              void qc.invalidateQueries({ queryKey: ['ai-connections'] });
              void qc.invalidateQueries({ queryKey: ['ai-usage'] });
            }}
          />
        )}
      </div>
    );
  };

  const renderGroupRow = (group: ProviderGroupDef) => {
    const groupConns = connections.filter((c) => group.memberTypes.includes(c.providerType));
    const nativeConns = groupConns.filter((c) => c.authMethod === 'official_cli');
    const probe = probes[group.groupId];
    const activeFlow = getActiveFlowForGroup(group);
    const isChecking = Boolean(checkingGroups[group.groupId]);
    const summary = summarizeGroupRow(group, groupConns, probe, activeFlow, isChecking);
    const isExpanded = expandedGroup === group.groupId;

    return (
      <div key={group.groupId} className="transition-colors">
        <div
          role="button"
          tabIndex={0}
          onClick={() => setExpandedGroup(isExpanded ? null : group.groupId)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setExpandedGroup(isExpanded ? null : group.groupId);
            }
          }}
          className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--bg-hover)]/60 cursor-pointer select-none"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <ProviderIconBadge provider={group.iconKey} size="md" />
            <div className="min-w-0">
              <div className="text-[15.5px] font-medium text-[var(--text-primary)]">
                {group.title}
              </div>
              <div className="mt-0.5 flex items-center gap-2 text-[13.5px] text-[var(--text-secondary)] truncate">
                {(summary.isConfigured || probe || activeFlow || isChecking) && (
                  <StatusDot
                    tone={summary.tone}
                    pulse={isChecking || Boolean(activeFlow && PENDING_AI_AUTH_STATES.has(activeFlow.state))}
                  />
                )}
                <span className="truncate">{summary.subtitle}</span>
              </div>
            </div>
          </div>

          <Button
            size="sm"
            variant="pill"
            onClick={(e) => {
              e.stopPropagation();
              setExpandedGroup(isExpanded ? null : group.groupId);
            }}
          >
            {isExpanded ? 'Close' : summary.isConfigured || activeFlow ? 'Manage' : 'Set up'}
          </Button>
        </div>

        {isExpanded && (
          <div className="animate-expand border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/45 px-5 py-5 space-y-4">
            {/* Persistent Inline Auth Flow Panel (restored from backend across navigation!) */}
            {activeFlow && renderActiveAuthPanel(activeFlow, group)}

            {/* Existing Configured Account Cards */}
            {groupConns.length > 0 && (
              <div className="space-y-2.5">
                {groupConns.map((c) => renderAccountCard(c, group, groupConns.length))}
              </div>
            )}

            {/* NATIVE ACCOUNT PROVIDERS (Codex & Google Antigravity) */}
            {group.kind === 'native_account' && (
              <div className="space-y-3">
                {nativeConns.length === 0 && !activeFlow && (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4 flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0">
                      <StatusDot
                        tone={
                          isChecking
                            ? 'info'
                            : probe?.existingSystemSessionDetected
                              ? 'info'
                              : probe?.authState === 'not_configured'
                                ? 'neutral'
                                : 'warning'
                        }
                        pulse={isChecking}
                      />
                      <div className="min-w-0">
                        <div className="text-[14.5px] font-medium text-[var(--text-primary)]">
                          {probe?.account?.email || group.title}
                        </div>
                        <div className="text-[13px] text-[var(--text-secondary)]">
                          {isChecking
                            ? 'Checking runtime & account status...'
                            : probe?.existingSystemSessionDetected
                              ? `Existing local ${group.title} session detected on this computer.`
                              : probe?.message || 'Not signed in'}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {probe?.authState === 'not_configured' && !probe.runtime.installed ? (
                        <Button
                          size="sm"
                          variant="default"
                          onClick={() => void getApi().window.openExternal(group.docsUrl)}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Install runtime
                        </Button>
                      ) : (
                        <>
                          {probe?.existingSystemSessionDetected && (
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={adoptExistingMut.isPending}
                              onClick={() => adoptExistingMut.mutate(group)}
                            >
                              Use signed-in account
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="default"
                            disabled={startAuthMut.isPending}
                            onClick={() =>
                              startAuthMut.mutate({
                                groupId: group.groupId,
                                providerType: group.primaryType,
                                method:
                                  group.primaryType === 'google_antigravity'
                                    ? 'acp_google'
                                    : 'browser',
                              })
                            }
                          >
                            {group.primaryType === 'google_antigravity'
                              ? 'Sign in with Google'
                              : 'Sign in'}
                          </Button>
                          {group.primaryType === 'openai_codex' && (
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={startAuthMut.isPending}
                              onClick={() =>
                                startAuthMut.mutate({
                                  groupId: group.groupId,
                                  providerType: 'openai_codex',
                                  method: 'device_code',
                                })
                              }
                            >
                              Device code
                            </Button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}

                {probe?.runtime.installed && !activeFlow && (
                  <button
                    type="button"
                    disabled={startAuthMut.isPending}
                    onClick={() =>
                      startAuthMut.mutate({
                        groupId: group.groupId,
                        providerType: group.primaryType,
                        method: group.primaryType === 'google_antigravity' ? 'acp_google' : 'browser',
                        isolatedAccount: true,
                      })
                    }
                    className="flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <Plus className="h-4 w-4" />
                    Add another {group.title} account (isolated profile)
                  </button>
                )}
              </div>
            )}

            {/* CLAUDE (Local Logged-in Claude CLI + Official Anthropic API Key) */}
            {group.kind === 'claude_compliant' && (
              <div className="space-y-3">
                {probe?.existingSystemSessionDetected && nativeConns.length === 0 && (
                  <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/8 p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <StatusDot tone="success" />
                      <div className="min-w-0">
                        <div className="text-[14.5px] font-medium text-[var(--text-primary)]">
                          Claude Code CLI is signed in on this PC
                        </div>
                        <div className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
                          {probe.runtime.version ? `${probe.runtime.version} · ` : ''}
                          Connect directly using your already logged-in local Claude CLI session.
                        </div>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="default"
                      disabled={adoptExistingMut.isPending}
                      onClick={() => adoptExistingMut.mutate(group)}
                    >
                      Use logged-in Claude CLI
                    </Button>
                  </div>
                )}

                {nativeConns.length === 0 && !probe?.existingSystemSessionDetected && (
                  <div className="rounded-xl border border-amber-500/25 bg-amber-500/8 p-4 space-y-2">
                    <div className="flex items-center gap-2 text-[13.5px] font-medium text-amber-200">
                      <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400" />
                      <span>Local Claude CLI or Anthropic API Key</span>
                    </div>
                    <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
                      Sign in to Claude Code CLI in your terminal (<code>claude auth login</code>), or connect using an official Anthropic API key.
                    </p>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => openApiForm(group.groupId, 'claude')}
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    Connect with Anthropic API key
                  </Button>
                  <button
                    type="button"
                    onClick={() =>
                      void getApi().window.openExternal('https://code.claude.com/docs/en/legal-and-compliance')
                    }
                    className="inline-flex items-center gap-1 text-[12.5px] text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    Read Anthropic policy <ExternalLink className="h-3 w-3" />
                  </button>
                </div>
              </div>
            )}

            {/* FREELMMAPI LOCAL GATEWAY FLOW */}
            {group.kind === 'freellmapi' && groupConns.length === 0 && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <StatusDot
                    tone={
                      isChecking
                        ? 'info'
                        : probe?.runtime.running
                          ? probe.authState === 'authenticated'
                            ? 'success'
                            : 'warning'
                          : 'neutral'
                    }
                    pulse={isChecking}
                  />
                  <div>
                    <div className="text-[14.5px] font-medium text-[var(--text-primary)]">
                      {probe?.runtime.running ? 'FreeLLMAPI Gateway Detected' : 'FreeLLMAPI Local Gateway'}
                    </div>
                    <div className="text-[13px] text-[var(--text-secondary)]">
                      {isChecking
                        ? 'Checking local ports 31415 & 3001...'
                        : probe?.runtime.running
                          ? `${probe.runtime.version || 'Running'} · ${probe.authState === 'authenticated' ? 'Ready' : 'Unified API key required'}`
                          : probe?.message || 'Detecting local gateway...'}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      void getApi().window.openExternal(probe?.runtime.dashboardUrl || 'http://127.0.0.1:31415')
                    }
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open Dashboard
                  </Button>
                  {probe?.runtime.running && probe.authState === 'authenticated' ? (
                    <Button
                      size="sm"
                      variant="default"
                      disabled={connectLocalMut.isPending}
                      onClick={() => connectLocalMut.mutate({ group })}
                    >
                      Connect
                    </Button>
                  ) : probe?.runtime.running ? (
                    <Button
                      size="sm"
                      variant="default"
                      onClick={() => openApiForm(group.groupId, 'freellmapi', probe.runtime.resolvedPath)}
                    >
                      Connect
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="default"
                      onClick={() => void getApi().window.openExternal(group.docsUrl)}
                    >
                      Install FreeLLMAPI
                    </Button>
                  )}
                </div>
              </div>
            )}

            {/* OLLAMA ZERO-CREDENTIAL LOCAL RUNTIME FLOW */}
            {group.kind === 'ollama' && groupConns.length === 0 && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <StatusDot
                    tone={
                      isChecking
                        ? 'info'
                        : probe?.authState === 'authenticated'
                          ? 'success'
                          : probe?.runtime.running
                            ? 'warning'
                            : 'neutral'
                    }
                    pulse={isChecking}
                  />
                  <div>
                    <div className="text-[14.5px] font-medium text-[var(--text-primary)]">
                      {probe?.runtime.running ? 'Ollama Running Locally' : 'Ollama'}
                    </div>
                    <div className="text-[13px] text-[var(--text-secondary)]">
                      {isChecking
                        ? 'Detecting local Ollama daemon & models...'
                        : probe?.message || 'No API key required.'}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {probe?.runtime.running ? (
                    <Button
                      size="sm"
                      variant="default"
                      disabled={connectLocalMut.isPending}
                      onClick={() => connectLocalMut.mutate({ group })}
                    >
                      Connect
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="default"
                      onClick={() => void getApi().window.openExternal(group.docsUrl)}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Download Ollama
                    </Button>
                  )}
                </div>
              </div>
            )}

            {/* OPTIONAL SEPARATE API KEY / CUSTOM ENDPOINT / FREELMMAPI UNIFIED KEY FORM */}
            {(group.apiFallbackType || group.kind === 'api_key' || showApiFormFor === group.groupId) && (
              <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2.5">
                {group.apiSectionTitle && (
                  <div>
                    <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                      {group.apiSectionTitle}
                    </div>
                    {group.apiSectionHint && (
                      <p className="mt-0.5 text-[12.5px] text-[var(--text-muted)]">
                        {group.apiSectionHint}
                      </p>
                    )}
                  </div>
                )}

                {showApiFormFor === group.groupId ? (
                  <form
                    className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 space-y-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      createApiMut.mutate({
                        providerType:
                          group.kind === 'claude_compliant'
                            ? 'claude'
                            : group.apiFallbackType ?? group.primaryType,
                        form: apiForm,
                      });
                    }}
                  >
                    <div>
                      <label className="mb-1 block text-[13px] font-medium">Connection label</label>
                      <Input
                        value={apiForm.name}
                        onChange={(e) => setApiForm({ ...apiForm, name: e.target.value })}
                      />
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <label className="text-[13px] font-medium">
                          {group.groupId === 'freellmapi' ? 'Unified API key' : 'API key'}
                        </label>
                        <button
                          type="button"
                          onClick={() => void getApi().window.openExternal(group.docsUrl)}
                          className="inline-flex items-center gap-1 text-[12px] text-[var(--accent)] hover:underline cursor-pointer"
                        >
                          {group.docsLabel} <ExternalLink className="h-3 w-3" />
                        </button>
                      </div>
                      {group.groupId === 'freellmapi' && (
                        <p className="mb-1.5 text-[12px] text-[var(--text-muted)]">
                          Open the FreeLLMAPI desktop app and click <strong>Copy Key</strong>, then paste it below.
                        </p>
                      )}
                      <Input
                        type="password"
                        value={apiForm.apiKey}
                        onChange={(e) => setApiForm({ ...apiForm, apiKey: e.target.value })}
                        placeholder={group.keyPlaceholder ?? 'Paste API key'}
                      />
                    </div>
                    {group.kind === 'api_key' && (
                      <div>
                        <label className="mb-1 block text-[13px] font-medium">Endpoint URL</label>
                        <Input
                          value={apiForm.baseUrl}
                          onChange={(e) => setApiForm({ ...apiForm, baseUrl: e.target.value })}
                          placeholder="https://..."
                        />
                      </div>
                    )}

                    <Collapsible label="Advanced configuration">
                      <div className="space-y-3 pt-1">
                        <div>
                          <label className="mb-1 block text-[12.5px] text-[var(--text-secondary)]">
                            Custom Gateway / Base URL
                          </label>
                          <Input
                            value={apiForm.baseUrl}
                            onChange={(e) => setApiForm({ ...apiForm, baseUrl: e.target.value })}
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="mb-1 block text-[12.5px] text-[var(--text-secondary)]">
                              Daily request budget
                            </label>
                            <Input
                              type="number"
                              value={apiForm.dailyRequestBudget}
                              onChange={(e) =>
                                setApiForm({ ...apiForm, dailyRequestBudget: Number(e.target.value) })
                              }
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[12.5px] text-[var(--text-secondary)]">
                              Rate limit (req/min)
                            </label>
                            <Input
                              type="number"
                              value={apiForm.rateLimitRpm}
                              onChange={(e) =>
                                setApiForm({ ...apiForm, rateLimitRpm: Number(e.target.value) })
                              }
                            />
                          </div>
                        </div>
                      </div>
                    </Collapsible>

                    <div className="flex justify-end gap-2 pt-1">
                      <Button type="button" variant="ghost" size="sm" onClick={() => setShowApiFormFor(null)}>
                        Cancel
                      </Button>
                      <Button type="submit" variant="default" size="sm" disabled={createApiMut.isPending}>
                        {createApiMut.isPending ? 'Verifying...' : 'Save & verify'}
                      </Button>
                    </div>
                  </form>
                ) : (group.apiFallbackType || group.kind === 'api_key') ? (
                  <button
                    type="button"
                    onClick={() =>
                      openApiForm(
                        group.groupId,
                        group.kind === 'claude_compliant'
                          ? 'custom_anthropic'
                          : group.apiFallbackType ?? group.primaryType
                      )
                    }
                    className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {group.kind === 'api_key'
                      ? 'Add endpoint'
                      : group.kind === 'claude_compliant'
                        ? 'Add custom endpoint'
                        : 'Add separate API key'}
                  </button>
                ) : null}
              </div>
            )}

            {/* Collapsible Runtime Installation & Updates */}
            {group.kind !== 'api_key' && (
              <Collapsible label="Runtime installation & updates">
                <div className="space-y-2.5 text-[13px] text-[var(--text-secondary)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Status:{' '}
                      <strong className="text-[var(--text-primary)]">
                        {probe?.runtime.installed
                          ? probe.runtime.version || 'Installed'
                          : 'Not installed'}
                      </strong>
                    </span>
                    <div className="flex items-center gap-2">
                      <Button
                        size="xs"
                        variant="secondary"
                        disabled={Boolean(activeFlow && PENDING_AI_AUTH_STATES.has(activeFlow.state))}
                        onClick={() => void runProbeForGroup(group, false)}
                      >
                        <RefreshCw className="h-3 w-3" />
                        Check again
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => void getApi().window.openExternal(group.docsUrl)}
                      >
                        <ExternalLink className="h-3 w-3" />
                        Docs
                      </Button>
                    </div>
                  </div>
                  {probe?.runtime.installGuidance && (
                    <p className="text-[12.5px] text-[var(--text-muted)]">
                      {probe.runtime.installGuidance}
                    </p>
                  )}
                  {probe?.runtime.resolvedPath && (
                    <div className="font-mono-code text-[11.5px] text-[var(--text-muted)] break-all">
                      Detected: {probe.runtime.resolvedPath}
                    </div>
                  )}
                  {group.kind === 'native_account' && (
                    <div className="flex items-center gap-2 pt-1">
                      <Input
                        className="h-8 text-[12.5px]"
                        placeholder="Optional custom executable path..."
                        value={manualCliPaths[group.groupId] ?? ''}
                        onChange={(e) =>
                          setManualCliPaths((prev) => ({
                            ...prev,
                            [group.groupId]: e.target.value,
                          }))
                        }
                      />
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={async () => {
                          const det = await getApi().ai.detectRuntime(
                            group.primaryType,
                            manualCliPaths[group.groupId] || null
                          );
                          pushToast(
                            det.installed ? 'success' : 'error',
                            det.installed
                              ? `Detected ${det.version || det.resolvedPath}`
                              : 'Executable not found at that path.'
                          );
                        }}
                      >
                        Check path
                      </Button>
                    </div>
                  )}
                </div>
              </Collapsible>
            )}
          </div>
        )}
      </div>
    );
  };

  const authenticatedConnections = connections.filter((c) => c.authState === 'authenticated');

  return (
    <div className="space-y-6">
      {/* Intelligence Mode Selector */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[14.5px] font-medium text-[var(--text-primary)]">
              Intelligence Mode
            </div>
            <div className="text-[13px] text-[var(--text-secondary)]">
              {INTELLIGENCE_MODES.find((m) => m.id === currentMode)?.description}
            </div>
          </div>
          <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-1">
            {INTELLIGENCE_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => updateSettingsMut.mutate({ intelligenceMode: m.id })}
                className={cn(
                  'rounded-lg px-3.5 py-1.5 text-[13px] font-medium transition-all cursor-pointer',
                  currentMode === m.id
                    ? 'bg-[var(--accent)] text-white shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Providers Header + Check again */}
      <div>
        <div className="mb-3 flex items-center justify-between">
          <span className="text-[14px] font-medium text-[var(--text-secondary)]">Providers</span>
          <button
            type="button"
            onClick={() => {
              for (const g of PRIMARY_GROUPS) {
                void runProbeForGroup(g, true);
              }
              void connsQ.refetch();
              void activeFlowsQ.refetch();
              pushToast('info', 'Checking provider installations and account sessions...');
            }}
            className="text-[13.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            Check again
          </button>
        </div>

        <GroupedList>
          {PRIMARY_GROUPS.map((g) => renderGroupRow(g))}
          <div>
            <button
              type="button"
              onClick={() => setShowMoreProviders((v) => !v)}
              className="flex w-full items-center justify-between px-5 py-4 text-left hover:bg-[var(--bg-hover)]/60 cursor-pointer"
            >
              <span className="text-[15px] font-medium text-[var(--text-primary)]">
                More providers
              </span>
              <span className="flex items-center gap-1.5 text-[13.5px] text-[var(--text-muted)]">
                {EXTRA_GROUPS.length}
                <ChevronRight
                  className={cn('h-4 w-4 transition-transform', showMoreProviders && 'rotate-90')}
                />
              </span>
            </button>
            {showMoreProviders && (
              <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                {EXTRA_GROUPS.map((g) => renderGroupRow(g))}
              </div>
            )}
          </div>
        </GroupedList>
      </div>

      {/* Per-Task Model Preferences — ONLY lists genuinely authenticated connections */}
      {!compact && authenticatedConnections.length > 0 && (
        <Collapsible label="Per-task model preferences">
          <div className="space-y-2.5">
            {AI_TASK_CATEGORIES.slice(0, 6).map((cat) => {
              const pref = taskPrefs[cat];
              return (
                <div
                  key={cat}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[var(--bg-surface-2)] px-3.5 py-2.5"
                >
                  <span className="text-[13.5px] text-[var(--text-primary)]">
                    {cat.replace(/_/g, ' ')}
                  </span>
                  <Select
                    className="h-8.5 text-[13px] min-w-[200px]"
                    value={pref?.connectionId ?? ''}
                    onChange={(e) => {
                      const next = { ...taskPrefs };
                      if (!e.target.value) delete next[cat];
                      else next[cat] = { connectionId: e.target.value };
                      updateSettingsMut.mutate({ taskModelPreferences: next });
                    }}
                  >
                    <option value="">Automatic ({currentMode})</option>
                    {authenticatedConnections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.accountEmail || c.name}
                      </option>
                    ))}
                  </Select>
                </div>
              );
            })}
          </div>
        </Collapsible>
      )}

      {/* Advanced Mode: Live Router Test Bench */}
      {advancedMode && !compact && (
        <Collapsible label="Router test bench (Advanced)">
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Select
                value={testCategory}
                onChange={(e) => setTestCategory(e.target.value as AITaskCategory)}
              >
                {AI_TASK_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
              <label className="flex items-center gap-2 text-[13px] text-[var(--text-secondary)]">
                <Switch checked={testAllowPremium} onCheckedChange={setTestAllowPremium} />
                Allow premium API routing
              </label>
            </div>
            <Textarea
              rows={2}
              value={testPrompt}
              onChange={(e) => setTestPrompt(e.target.value)}
            />
            <Button
              size="sm"
              variant="default"
              disabled={routerTestMut.isPending}
              onClick={() => routerTestMut.mutate()}
            >
              <FlaskConical className="h-3.5 w-3.5" />
              {routerTestMut.isPending ? 'Routing...' : 'Run router test'}
            </Button>
            {routerResult && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 text-[12.5px] space-y-1">
                <div className="font-medium text-[var(--text-primary)]">
                  {routerResult.success ? 'Success' : 'Postponed / Error'} · via {routerResult.resolvedVia} ({routerResult.latencyMs}ms)
                </div>
                <div className="text-[var(--text-secondary)]">{routerResult.reason}</div>
                {routerResult.outputText && (
                  <div className="pt-1 text-[var(--text-primary)] whitespace-pre-wrap">
                    {routerResult.outputText}
                  </div>
                )}
              </div>
            )}
          </div>
        </Collapsible>
      )}
    </div>
  );
}
