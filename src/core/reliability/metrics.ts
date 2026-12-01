import crypto from 'node:crypto';
import type { AppDatabase } from '../database/client';
import { reliabilityEvents } from '../database/schema';

export type ReliabilityEventCategory =
  | 'internal_success'
  | 'internal_failure'
  | 'recovered_failure'
  | 'external_unavailable'
  | 'unsupported_platform_action'
  | 'auth_required'
  | 'duplicate_prevented';

export interface ReliabilityReportDTO {
  internalSuccessCount: number;
  internalFailureCount: number;
  recoveredFailureCount: number;
  duplicatePreventedCount: number;
  // Separated external / policy / authorization counts — NEVER conflated with internal crashes
  externalUnavailableCount: number;
  unsupportedPlatformActionCount: number;
  authRequiredCount: number;
  eligibleCoreCompletionRatePct: number | null;
  recoveryRatePct: number | null;
}

export class ReliabilityMetricsTracker {
  constructor(private readonly db: AppDatabase) {}

  async record(
    category: ReliabilityEventCategory,
    component: string,
    detail: string,
    options: { taskId?: string | null; metadata?: Record<string, unknown> } = {}
  ): Promise<void> {
    await this.db.insert(reliabilityEvents).values({
      id: crypto.randomUUID(),
      category,
      component,
      taskId: options.taskId ?? null,
      detail,
      metadataJson: options.metadata ? JSON.stringify(options.metadata) : null,
      createdAt: new Date().toISOString(),
    });
  }

  async getReport(): Promise<ReliabilityReportDTO> {
    const rows = await this.db.select().from(reliabilityEvents);
    const counts: Record<ReliabilityEventCategory, number> = {
      internal_success: 0,
      internal_failure: 0,
      recovered_failure: 0,
      external_unavailable: 0,
      unsupported_platform_action: 0,
      auth_required: 0,
      duplicate_prevented: 0,
    };

    for (const r of rows) {
      const cat = r.category as ReliabilityEventCategory;
      if (cat in counts) counts[cat] += 1;
    }

    const totalEligibleCore = counts.internal_success + counts.internal_failure;
    const eligibleCoreCompletionRatePct =
      totalEligibleCore > 0
        ? Math.round((counts.internal_success / totalEligibleCore) * 10000) / 100
        : null;

    const totalFaults = counts.recovered_failure + counts.internal_failure;
    const recoveryRatePct =
      totalFaults > 0
        ? Math.round((counts.recovered_failure / totalFaults) * 10000) / 100
        : null;

    return {
      internalSuccessCount: counts.internal_success,
      internalFailureCount: counts.internal_failure,
      recoveredFailureCount: counts.recovered_failure,
      duplicatePreventedCount: counts.duplicate_prevented,
      externalUnavailableCount: counts.external_unavailable,
      unsupportedPlatformActionCount: counts.unsupported_platform_action,
      authRequiredCount: counts.auth_required,
      eligibleCoreCompletionRatePct,
      recoveryRatePct,
    };
  }
}
