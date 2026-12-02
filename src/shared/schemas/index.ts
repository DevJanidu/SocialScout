import { z } from 'zod';
import {
  AI_INTELLIGENCE_MODES,
  AI_PROVIDER_TYPES,
  AI_TASK_CATEGORIES,
  AGENT_TYPES,
  SOCIAL_PLATFORMS,
} from '../constants/domain';

export const createAIConnectionSchema = z.object({
  providerType: z.enum(AI_PROVIDER_TYPES),
  name: z.string().trim().min(1).max(100),
  authMethod: z.enum(['api_key', 'none', 'official_cli']).default('api_key'),
  apiKey: z.string().max(500).optional(),
  baseUrl: z.string().trim().max(500).default(''),
  modelIdentifier: z.string().trim().max(200).optional().nullable(),
  defaultModel: z.string().trim().max(200).optional().nullable(),
  enabled: z.boolean().default(true),
  requestTimeoutMs: z.number().int().min(1000).max(300000).default(30000),
  maxOutputTokens: z.number().int().min(64).max(32768).default(1024),
  dailyRequestBudget: z.number().int().min(1).max(100000).default(250),
  monthlyTokenBudget: z.number().int().min(1000).max(500000000).default(2000000),
  rateLimitRpm: z.number().int().min(1).max(10000).default(30),
  quotaResetHourUtc: z.number().int().min(0).max(23).default(0),
  cliPath: z.string().trim().max(500).optional().nullable(),
  allowPremiumRouting: z.boolean().default(false),
});

export const updateAIConnectionSchema = z.object({
  id: z.string().min(1),
  providerType: z.enum(AI_PROVIDER_TYPES).optional(),
  name: z.string().trim().min(1).max(100).optional(),
  authMethod: z.enum(['api_key', 'none', 'official_cli']).optional(),
  apiKey: z.string().max(500).optional(),
  baseUrl: z.string().trim().max(500).optional(),
  modelIdentifier: z.string().trim().max(200).optional().nullable(),
  defaultModel: z.string().trim().max(200).optional().nullable(),
  enabled: z.boolean().optional(),
  requestTimeoutMs: z.number().int().min(1000).max(300000).optional(),
  maxOutputTokens: z.number().int().min(64).max(32768).optional(),
  dailyRequestBudget: z.number().int().min(1).max(100000).optional(),
  monthlyTokenBudget: z.number().int().min(1000).max(500000000).optional(),
  rateLimitRpm: z.number().int().min(1).max(10000).optional(),
  quotaResetHourUtc: z.number().int().min(0).max(23).optional(),
  cliPath: z.string().trim().max(500).optional().nullable(),
  allowPremiumRouting: z.boolean().optional(),
});

export const routerTestSchema = z.object({
  category: z.enum(AI_TASK_CATEGORIES).default('text_summarization'),
  prompt: z.string().trim().min(1).max(4000),
  systemPrompt: z.string().trim().max(2000).optional(),
  preferredConnectionId: z.string().optional(),
  allowPremium: z.boolean().default(false),
  requireStructuredJson: z.boolean().default(false),
  maxOutputTokens: z.number().int().min(32).max(4096).default(256),
});

export const createTaskSchema = z.object({
  taskType: z.string().trim().min(1).max(100),
  assignedAgent: z.enum(AGENT_TYPES).optional().nullable(),
  priority: z.number().int().min(1).max(100).default(50),
  payload: z.record(z.string(), z.unknown()).default({}),
  scheduledFor: z.string().datetime().optional().nullable(),
  maxRetries: z.number().int().min(0).max(10).default(3),
  timeoutMs: z.number().int().min(1000).max(600000).default(60000),
  idempotencyKey: z.string().trim().max(200).optional().nullable(),
  parentTaskId: z.string().optional().nullable(),
});

export const createBusinessSchema = z.object({
  name: z.string().trim().min(1).max(200),
  country: z.string().trim().min(2).max(60),
  city: z.string().trim().max(120).optional().nullable(),
  industry: z.string().trim().min(1).max(120),
  websiteUrl: z.string().trim().max(500).optional().nullable(),
  publicEmail: z.string().trim().max(200).optional().nullable(),
  publicPhone: z.string().trim().max(60).optional().nullable(),
  instagramUrl: z.string().trim().max(500).optional().nullable(),
  tiktokUrl: z.string().trim().max(500).optional().nullable(),
  discoverySource: z.string().trim().min(1).max(100).default('manual'),
});

export const importCsvBusinessesSchema = z.object({
  csvText: z.string().min(1).max(5_000_000),
  discoverySource: z.string().trim().min(1).max(100).default('csv_import'),
});

export const updateSettingsSchema = z.object({
  theme: z.enum(['dark', 'light']).optional(),
  advancedMode: z.boolean().optional(),
  intelligenceMode: z.enum(AI_INTELLIGENCE_MODES).optional(),
  taskModelPreferences: z
    .record(
      z.string(),
      z.object({
        connectionId: z.string().optional(),
        modelId: z.string().optional(),
      })
    )
    .optional(),
  minimizeToTray: z.boolean().optional(),
  defaultTimezone: z.string().min(1).max(80).optional(),
  workerConcurrency: z.number().int().min(1).max(8).optional(),
  defaultDailyRequestBudget: z.number().int().min(1).max(100000).optional(),
  defaultMonthlyTokenBudget: z.number().int().min(1000).max(500000000).optional(),
  allowPremiumFallback: z.boolean().optional(),
  websiteAuditMaxLinks: z.number().int().min(1).max(50).optional(),
  websiteAuditTimeoutMs: z.number().int().min(3000).max(60000).optional(),
  browserHeadlessDefault: z.boolean().optional(),
  browserPreference: z.enum(['auto', 'msedge', 'chrome', 'chromium', 'brave']).optional(),
  braveExecutablePath: z.string().trim().max(500).nullable().optional(),
  internalApiEnabled: z.boolean().optional(),
  internalApiPort: z.number().int().min(1024).max(65535).optional(),
});

export const updateAgentSchema = z.object({
  id: z.string().min(1),
  enabled: z.boolean().optional(),
  assignedConnectionId: z.string().nullable().optional(),
  scheduleCron: z.string().max(100).nullable().optional(),
  executionBudgetDaily: z.number().int().min(1).max(10000).optional(),
});

export const createScheduledJobSchema = z.object({
  name: z.string().trim().min(1).max(120),
  jobType: z.string().trim().min(1).max(100),
  agentType: z.enum(AGENT_TYPES).optional().nullable(),
  scheduleType: z.enum(['one_time', 'recurring']),
  cronExpression: z.string().trim().max(100).optional().nullable(),
  runAt: z.string().datetime().optional().nullable(),
  timezone: z.string().trim().min(1).max(80).default('UTC'),
  enabled: z.boolean().default(true),
  payload: z.record(z.string(), z.unknown()).default({}),
});

export const campaignConfigSchema = z
  .object({
    recentActivityDays: z.number().int().min(1).max(365).optional(),
    requireWebsiteOpportunity: z.boolean().optional(),
    minQualificationScore: z.number().int().min(1).max(100).optional(),
    requiredVerificationEvidence: z.array(z.string()).optional(),
    preferredDiscoveryProviders: z.array(z.enum(['exa_lite', 'tavily_basic'])).optional(),
    aiDailyTokenBudget: z.number().int().min(0).max(5_000_000).optional(),
    maxEngagementOpportunitiesPerBusiness: z.number().int().min(1).max(2).optional(),
    scheduleSummary: z.string().max(200).optional(),
    dailyWorkloadLimit: z.number().int().min(1).max(500).optional(),
    geographicPriorityNote: z.string().max(300).optional(),
    industryPriorityNote: z.string().max(300).optional(),
  })
  .optional();

export const createCampaignSchema = z.object({
  name: z.string().trim().min(1).max(120),
  objective: z.string().trim().max(300).optional().nullable(),
  description: z.string().trim().max(1000).optional().nullable(),
  instagramEnabled: z.boolean().default(true),
  tiktokEnabled: z.boolean().default(true),
  instagramDailyTarget: z.number().int().min(0).max(200).default(30),
  tiktokDailyTarget: z.number().int().min(0).max(200).default(30),
  targetCountries: z.array(z.string().min(2)).min(1),
  targetIndustries: z.array(z.string().min(1)).min(1),
  targetCities: z.array(z.string().min(1)).default([]),
  config: campaignConfigSchema,
  dailyLeadTarget: z.number().int().min(1).max(1000).default(60),
  timezone: z.string().trim().min(1).max(80).default('Asia/Dubai'),
});

export const createEngagementDraftSchema = z.object({
  leadId: z.string().min(1),
  platform: z.enum(SOCIAL_PLATFORMS),
  targetUrl: z.string().trim().max(500).optional().nullable(),
  contentContext: z.string().trim().min(1).max(2000),
  useAi: z.boolean().default(false),
});

export const upsertSocialAccountSchema = z.object({
  platform: z.enum(SOCIAL_PLATFORMS),
  username: z.string().trim().max(100).optional().nullable(),
  displayName: z.string().trim().max(120).optional().nullable(),
  connectionType: z.enum(['official_oauth', 'browser_assisted', 'not_configured']).default('official_oauth'),
});

export const startAuthSchema = z.object({
  providerType: z.enum(AI_PROVIDER_TYPES),
  connectionId: z.string().min(1).optional(),
  method: z.enum(['browser', 'device_code', 'acp_google', 'local_probe']).default('browser'),
  isolatedAccount: z.boolean().default(false),
  accountLabel: z.string().trim().max(100).optional(),
});

export const completeAuthSchema = z.object({
  flowId: z.string().min(1),
  callbackUrlOrCode: z.string().trim().min(1).max(4000),
});

export type CreateAIConnectionInput = z.input<typeof createAIConnectionSchema>;
export type UpdateAIConnectionInput = z.input<typeof updateAIConnectionSchema>;
export type StartAuthInput = z.input<typeof startAuthSchema>;
export type CompleteAuthInput = z.input<typeof completeAuthSchema>;
export type RouterTestInput = z.infer<typeof routerTestSchema>;
export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type CreateBusinessInput = z.infer<typeof createBusinessSchema>;
export type ImportCsvBusinessesInput = z.infer<typeof importCsvBusinessesSchema>;
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;
export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;
export type CreateScheduledJobInput = z.infer<typeof createScheduledJobSchema>;
export type CreateCampaignInput = z.infer<typeof createCampaignSchema>;
export type CreateEngagementDraftInput = z.infer<typeof createEngagementDraftSchema>;
export type UpsertSocialAccountInput = z.infer<typeof upsertSocialAccountSchema>;
