import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import { settings } from '../database/schema';
import type { AppSettingsDTO } from '../../shared/types';
import { updateSettingsSchema, type UpdateSettingsInput } from '../../shared/schemas';

export const DEFAULT_APP_SETTINGS: AppSettingsDTO = {
  theme: 'dark',
  advancedMode: false,
  intelligenceMode: 'free_only',
  taskModelPreferences: {},
  minimizeToTray: true,
  defaultTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  workerConcurrency: 2,
  defaultDailyRequestBudget: 250,
  defaultMonthlyTokenBudget: 2_000_000,
  allowPremiumFallback: false,
  websiteAuditMaxLinks: 12,
  websiteAuditTimeoutMs: 15_000,
  browserHeadlessDefault: true,
  browserPreference: 'auto',
  braveExecutablePath: null,
  internalApiEnabled: true,
  internalApiPort: 47831,
};

export class SettingsService {
  constructor(private readonly db: AppDatabase) {}

  async getAll(): Promise<AppSettingsDTO> {
    const rows = await this.db.select().from(settings);
    const merged: Record<string, unknown> = { ...DEFAULT_APP_SETTINGS };
    for (const row of rows) {
      if (row.key in DEFAULT_APP_SETTINGS) {
        try {
          merged[row.key] = JSON.parse(row.valueJson);
        } catch {
          // keep default if corrupted
        }
      }
    }
    return merged as unknown as AppSettingsDTO;
  }

  async update(patch: UpdateSettingsInput): Promise<AppSettingsDTO> {
    const validated = updateSettingsSchema.parse(patch);
    const now = new Date().toISOString();
    for (const [key, value] of Object.entries(validated)) {
      if (value === undefined) continue;
      const valueJson = JSON.stringify(value);
      const existing = await this.db
        .select()
        .from(settings)
        .where(eq(settings.key, key))
        .limit(1);
      if (existing.length > 0) {
        await this.db
          .update(settings)
          .set({ valueJson, updatedAt: now })
          .where(eq(settings.key, key));
      } else {
        await this.db.insert(settings).values({ key, valueJson, updatedAt: now });
      }
    }
    return this.getAll();
  }

  async getRaw<T>(key: string, fallback: T): Promise<T> {
    const rows = await this.db.select().from(settings).where(eq(settings.key, key)).limit(1);
    if (rows.length === 0) return fallback;
    try {
      return JSON.parse(rows[0].valueJson) as T;
    } catch {
      return fallback;
    }
  }

  async setRaw(key: string, value: unknown): Promise<void> {
    const now = new Date().toISOString();
    const valueJson = JSON.stringify(value);
    const existing = await this.db.select().from(settings).where(eq(settings.key, key)).limit(1);
    if (existing.length > 0) {
      await this.db
        .update(settings)
        .set({ valueJson, updatedAt: now })
        .where(eq(settings.key, key));
    } else {
      await this.db.insert(settings).values({ key, valueJson, updatedAt: now });
    }
  }
}
