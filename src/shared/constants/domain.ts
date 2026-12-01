export const TARGET_COUNTRIES = [
  { code: 'US', name: 'United States', defaultTimezone: 'America/New_York' },
  { code: 'UK', name: 'United Kingdom', defaultTimezone: 'Europe/London' },
  { code: 'AU', name: 'Australia', defaultTimezone: 'Australia/Sydney' },
  { code: 'CA', name: 'Canada', defaultTimezone: 'America/Toronto' },
  { code: 'AE', name: 'United Arab Emirates (Dubai)', defaultTimezone: 'Asia/Dubai' },
] as const;

export type TargetCountryCode = (typeof TARGET_COUNTRIES)[number]['code'];

export const INITIAL_INDUSTRIES = [
  'Salons',
  'Spas',
  'Nail salons',
  'Restaurants',
  'Cafés',
  'Bakeries',
  'Cleaning companies',
  'Landscaping companies',
  'Auto detailing',
  'Auto repair',
  'Fitness studios',
  'Photography',
  'Plumbing',
  'Roofing',
  'Pet grooming',
] as const;

export type IndustryName = (typeof INITIAL_INDUSTRIES)[number] | string;

export const AI_INTELLIGENCE_MODES = ['free_only', 'economy', 'balanced', 'performance'] as const;

export type AIIntelligenceMode = (typeof AI_INTELLIGENCE_MODES)[number];

export const AI_PROVIDER_TYPES = [
  'freellmapi',
  'ollama',
  'chatgpt_api',
  'custom_openai',
  'custom_anthropic',
  'google_gemini',
  'claude',
  'openai_codex',
  'google_antigravity',
] as const;

export type AIProviderType = (typeof AI_PROVIDER_TYPES)[number];

export const AI_CONNECTION_STATES = [
  'not_configured',
  'connecting',
  'ready',
  'needs_attention',
  'rate_limited',
  'quota_exhausted',
  'offline',
  'disabled',
] as const;

export type AIConnectionState = (typeof AI_CONNECTION_STATES)[number];

export const AI_AUTH_STATES = [
  'not_configured',
  'checking_runtime',
  'runtime_available',
  'not_signed_in',
  'auth_initiated',
  'waiting_for_browser_auth',
  'waiting_for_auth_code',
  'verifying_auth',
  'authenticated',
  'auth_failed',
  'auth_expired',
  'cancelled',
  'disconnected',
  'usage_limit_reached',
] as const;

export type AIAuthState = (typeof AI_AUTH_STATES)[number];

export const PENDING_AI_AUTH_STATES: ReadonlySet<AIAuthState> = new Set([
  'checking_runtime',
  'auth_initiated',
  'waiting_for_browser_auth',
  'waiting_for_auth_code',
  'verifying_auth',
]);

export const AI_CAPABILITIES = [
  'text_generation',
  'structured_json',
  'tool_calling',
  'vision',
  'reasoning',
  'streaming',
  'native_agent_execution',
] as const;

export type AICapability = (typeof AI_CAPABILITIES)[number];

export const AI_TASK_CATEGORIES = [
  'business_classification',
  'lead_qualification',
  'text_summarization',
  'content_analysis',
  'website_analysis',
  'comment_drafting',
  'content_writing',
  'structured_data_extraction',
  'advanced_reasoning',
  'daily_reporting',
  'general_agent_tasks',
] as const;

export type AITaskCategory = (typeof AI_TASK_CATEGORIES)[number];

export const AGENT_TYPES = [
  'business_discovery',
  'lead_qualification',
  'website_audit',
  'engagement_assistant',
  'content',
  'analytics',
  'system_supervisor',
] as const;

export type AgentType = (typeof AGENT_TYPES)[number];

export const AGENT_LIFECYCLE_STATES = [
  'idle',
  'scheduled',
  'running',
  'paused',
  'waiting_for_provider',
  'waiting_for_authorization',
  'completed',
  'failed',
  'stopped',
] as const;

export type AgentLifecycleState = (typeof AGENT_LIFECYCLE_STATES)[number];

export const TASK_STATUSES = [
  'pending',
  'scheduled',
  'running',
  'paused',
  'completed',
  'failed',
  'cancelled',
  'dead_letter',
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export const ORCHESTRATOR_MODES = [
  'running',
  'paused',
  'stopped',
  'emergency_stopped',
] as const;

export type OrchestratorMode = (typeof ORCHESTRATOR_MODES)[number];

export const SOCIAL_PLATFORMS = [
  'instagram',
  'tiktok',
  'facebook',
  'linkedin',
] as const;

export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export const PROVIDER_CATALOG: Record<
  AIProviderType,
  {
    id: AIProviderType;
    displayName: string;
    category: 'inference_api' | 'local_runtime' | 'cli_agent_runtime';
    tier: 'local' | 'budget' | 'premium';
    description: string;
    defaultBaseUrl: string;
    defaultAuthMethod: 'api_key' | 'none' | 'official_cli';
    supportsMultipleConnections: boolean;
    implementedInPhaseOne: boolean;
    phaseNote?: string;
    capabilities: AICapability[];
  }
> = {
  freellmapi: {
    id: 'freellmapi',
    displayName: 'FreeLLMAPI',
    category: 'inference_api',
    tier: 'budget',
    description:
      'Local-first OpenAI-compatible gateway aggregating configured free-tier providers with unified key, failover, and dynamic model discovery.',
    defaultBaseUrl: 'http://127.0.0.1:31415/v1',
    defaultAuthMethod: 'api_key',
    supportsMultipleConnections: true,
    implementedInPhaseOne: true,
    capabilities: ['text_generation', 'structured_json', 'tool_calling', 'streaming'],
  },
  ollama: {
    id: 'ollama',
    displayName: 'Ollama',
    category: 'local_runtime',
    tier: 'local',
    description:
      'Local open-weight LLM runtime executing models on your machine with zero external API token spend.',
    defaultBaseUrl: 'http://127.0.0.1:11434',
    defaultAuthMethod: 'none',
    supportsMultipleConnections: true,
    implementedInPhaseOne: true,
    capabilities: ['text_generation', 'structured_json', 'streaming'],
  },
  chatgpt_api: {
    id: 'chatgpt_api',
    displayName: 'ChatGPT-Compatible API',
    category: 'inference_api',
    tier: 'premium',
    description:
      'Official OpenAI / ChatGPT-compatible REST API using your own API key (not a consumer subscription scrape).',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultAuthMethod: 'api_key',
    supportsMultipleConnections: true,
    implementedInPhaseOne: true,
    capabilities: ['text_generation', 'structured_json', 'tool_calling', 'vision', 'reasoning', 'streaming'],
  },
  custom_openai: {
    id: 'custom_openai',
    displayName: 'Custom OpenAI-Compatible',
    category: 'inference_api',
    tier: 'budget',
    description:
      'Any custom OpenAI-compatible endpoint (OpenRouter, Groq, LM Studio, vLLM, LiteLLM, self-hosted gateways).',
    defaultBaseUrl: 'http://localhost:8000/v1',
    defaultAuthMethod: 'api_key',
    supportsMultipleConnections: true,
    implementedInPhaseOne: true,
    capabilities: ['text_generation', 'structured_json', 'tool_calling', 'streaming'],
  },
  custom_anthropic: {
    id: 'custom_anthropic',
    displayName: 'Custom Anthropic-Compatible',
    category: 'inference_api',
    tier: 'premium',
    description:
      'Anthropic Messages API or Anthropic-compatible gateway using an official x-api-key credential.',
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultAuthMethod: 'api_key',
    supportsMultipleConnections: true,
    implementedInPhaseOne: true,
    capabilities: ['text_generation', 'structured_json', 'tool_calling', 'reasoning', 'streaming'],
  },
  google_gemini: {
    id: 'google_gemini',
    displayName: 'Google Gemini API',
    category: 'inference_api',
    tier: 'budget',
    description:
      'Official Google Gemini Developer API (generativelanguage.googleapis.com) using an official Gemini API key.',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultAuthMethod: 'api_key',
    supportsMultipleConnections: true,
    implementedInPhaseOne: true,
    capabilities: ['text_generation', 'structured_json', 'tool_calling', 'vision', 'reasoning', 'streaming'],
  },
  claude: {
    id: 'claude',
    displayName: 'Claude (Anthropic API / CLI)',
    category: 'cli_agent_runtime',
    tier: 'premium',
    description:
      'Official Anthropic API key inference or Claude CLI agent runtime. Consumer subscriptions are never reverse-engineered.',
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultAuthMethod: 'api_key',
    supportsMultipleConnections: true,
    implementedInPhaseOne: true,
    phaseNote: 'Official Anthropic API key mode is live; native Claude CLI workflow integration is staged for Phase Two.',
    capabilities: ['text_generation', 'structured_json', 'tool_calling', 'reasoning', 'streaming', 'native_agent_execution'],
  },
  openai_codex: {
    id: 'openai_codex',
    displayName: 'OpenAI Codex',
    category: 'cli_agent_runtime',
    tier: 'premium',
    description:
      'Official OpenAI Codex runtime authenticated via your ChatGPT account (Codex App Server / native CLI auth) with isolated multi-account support.',
    defaultBaseUrl: '',
    defaultAuthMethod: 'official_cli',
    supportsMultipleConnections: true,
    implementedInPhaseOne: true,
    phaseNote: 'Connects via official Codex App Server & native browser/device-code login without overwriting ~/.codex.',
    capabilities: ['native_agent_execution', 'text_generation', 'reasoning', 'tool_calling'],
  },
  google_antigravity: {
    id: 'google_antigravity',
    displayName: 'Google Antigravity',
    category: 'cli_agent_runtime',
    tier: 'premium',
    description:
      'Official unmodified Google Antigravity ACP runtime (agy acp) with Google browser sign-in, live model discovery, and isolated account profiles.',
    defaultBaseUrl: '',
    defaultAuthMethod: 'official_cli',
    supportsMultipleConnections: true,
    implementedInPhaseOne: true,
    phaseNote: 'Connects exclusively through the unmodified official Antigravity ACP stdio server.',
    capabilities: ['native_agent_execution', 'text_generation', 'reasoning', 'tool_calling'],
  },
};

export const SIDEBAR_NAVIGATION = [
  {
    section: 'WORKSPACE',
    advancedOnly: false,
    items: [
      { id: 'overview', label: 'Home', icon: 'Home' },
      { id: 'inbox', label: 'Inbox', icon: 'Inbox' },
      { id: 'leads', label: 'Potential Clients', icon: 'Users' },
      { id: 'engagement', label: 'Engagement', icon: 'MessageSquare' },
      { id: 'campaigns', label: 'Campaigns', icon: 'Megaphone' },
      { id: 'work-history', label: 'Work History', icon: 'FolderClock' },
      { id: 'analytics', label: 'Reports', icon: 'BarChart3' },
      { id: 'settings', label: 'Settings', icon: 'Settings' },
    ],
  },
  {
    section: 'ADVANCED',
    advancedOnly: true,
    items: [
      { id: 'agents', label: 'Agents & Automations', icon: 'Zap' },
      { id: 'discover', label: 'Discovery Diagnostics', icon: 'Search' },
      { id: 'audits', label: 'Website Audit Diagnostics', icon: 'Globe' },
      { id: 'activity', label: 'Activity Feed', icon: 'Bell' },
      { id: 'task-queue', label: 'Task Queue', icon: 'ListTodo' },
      { id: 'ai-engines', label: 'AI Connections', icon: 'Sparkles' },
      { id: 'social-accounts', label: 'Social Accounts', icon: 'Share2' },
      { id: 'integrations', label: 'Apps & Providers', icon: 'LayoutGrid' },
      { id: 'usage', label: 'Usage & Limits', icon: 'Gauge' },
      { id: 'logs', label: 'System Logs', icon: 'ScrollText' },
    ],
  },
] as const;

export type NavRouteId = (typeof SIDEBAR_NAVIGATION)[number]['items'][number]['id'];
