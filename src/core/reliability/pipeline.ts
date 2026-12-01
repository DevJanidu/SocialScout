import type { PersistentTaskQueue } from '../queue/task-queue';
import type { TaskExecutionContext, TaskExecutionOutcome } from '../orchestrator/orchestrator';
import type {
  PlatformCapabilityValidator,
  PlatformOperation,
} from '../social/platform-capabilities';
import type { ResourceMonitor } from './resource-monitor';
import type { ReliabilityMetricsTracker } from './metrics';
import type { AppLogger } from '../logging/logger';
import type { SocialPlatform } from '../../shared/constants/domain';
import { AIProviderError } from '../ai/types';

export interface PlannedStep {
  name: string;
  requiresNetwork?: boolean;
  execute: (
    accumulatedState: Record<string, unknown>,
    ctx: TaskExecutionContext
  ) => Promise<Record<string, unknown>>;
  verify?: (
    stepOutput: Record<string, unknown>,
    accumulatedState: Record<string, unknown>
  ) => { valid: boolean; reason?: string };
}

export interface ExecutionPlan {
  planId: string;
  taskType: string;
  requiresNetwork?: boolean;
  actionDedupeKey?: string;
  actionType?: string;
  entityId?: string;
  platformCheck?: {
    platform: SocialPlatform | 'public_web';
    operation: PlatformOperation;
  };
  steps: PlannedStep[];
  finalVerify?: (state: Record<string, unknown>) => { valid: boolean; reason?: string };
}

export type FailureClassification =
  | { kind: 'postpone_external'; retryAfterMs: number; reason: string }
  | { kind: 'stop_authorization'; reason: string }
  | { kind: 'unsupported_platform'; reason: string }
  | { kind: 'recoverable_transient'; reason: string }
  | { kind: 'fatal_internal'; reason: string };

/**
 * 1. Independent Planning Engine: builds deterministic step-by-step execution plans.
 */
export class PlanningEngine {
  private readonly planners = new Map<string, (ctx: TaskExecutionContext) => ExecutionPlan>();

  registerPlan(taskType: string, builder: (ctx: TaskExecutionContext) => ExecutionPlan): void {
    this.planners.set(taskType, builder);
  }

  hasPlan(taskType: string): boolean {
    return this.planners.has(taskType);
  }

  buildPlan(ctx: TaskExecutionContext): ExecutionPlan {
    const builder = this.planners.get(ctx.task.taskType);
    if (!builder) {
      throw new Error(`No execution plan registered for task type "${ctx.task.taskType}"`);
    }
    return builder(ctx);
  }
}

/**
 * 2. Independent Verification Engine: validates outputs against deterministic invariants.
 */
export class VerificationEngine {
  verifyStep(
    step: PlannedStep,
    output: Record<string, unknown>,
    accumulated: Record<string, unknown>
  ): { valid: boolean; reason?: string } {
    if (output === null || typeof output !== 'object') {
      return { valid: false, reason: `Step "${step.name}" returned non-object output` };
    }
    if (step.verify) {
      return step.verify(output, accumulated);
    }
    return { valid: true };
  }

  verifyFinal(
    plan: ExecutionPlan,
    finalState: Record<string, unknown>
  ): { valid: boolean; reason?: string } {
    if (plan.finalVerify) {
      return plan.finalVerify(finalState);
    }
    return { valid: true };
  }
}

/**
 * 3. Independent Recovery Engine: classifies failures cleanly so external outages,
 * expired auth, and unsupported platform requests are never misclassified as internal crashes.
 */
export class RecoveryEngine {
  classifyError(err: unknown): FailureClassification {
    if (err instanceof AIProviderError) {
      if (err.code === 'AUTH_ERROR') {
        return { kind: 'stop_authorization', reason: err.message };
      }
      if (err.code === 'QUOTA_EXHAUSTED' || err.code === 'RATE_LIMITED') {
        const retryMs = (err.options.retryAfterSeconds ?? 120) * 1000;
        return { kind: 'postpone_external', retryAfterMs: retryMs, reason: err.message };
      }
      if (err.code === 'UNSUPPORTED') {
        return { kind: 'unsupported_platform', reason: err.message };
      }
      if (
        err.code === 'UNREACHABLE' ||
        err.code === 'TIMEOUT' ||
        err.code === 'INVALID_RESPONSE' ||
        err.options.transient
      ) {
        return { kind: 'recoverable_transient', reason: err.message };
      }
    }

    const msg = err instanceof Error ? err.message : String(err);
    if (/NETWORK_OFFLINE|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i.test(msg)) {
      return { kind: 'postpone_external', retryAfterMs: 60_000, reason: msg };
    }
    if (/AUTH_EXPIRED|AUTH_REQUIRED|UNAUTHORIZED|401|403/i.test(msg)) {
      return { kind: 'stop_authorization', reason: msg };
    }
    if (/UNSUPPORTED_PLATFORM/i.test(msg)) {
      return { kind: 'unsupported_platform', reason: msg };
    }
    if (/BROWSER_CRASH|Target closed|Browser closed|INVALID_VERIFICATION|TRANSIENT/i.test(msg)) {
      return { kind: 'recoverable_transient', reason: msg };
    }
    return { kind: 'fatal_internal', reason: msg };
  }
}

/**
 * 4. Independent Execution Engine + ResilientTaskRunner combining Plan → Gate → Dedupe →
 * Checkpointed Execute → Verify → Recover.
 */
export class ResilientTaskRunner {
  readonly planner = new PlanningEngine();
  readonly verifier = new VerificationEngine();
  readonly recovery = new RecoveryEngine();

  constructor(
    private readonly queue: PersistentTaskQueue,
    private readonly capabilities: PlatformCapabilityValidator,
    private readonly resources: ResourceMonitor,
    private readonly metrics: ReliabilityMetricsTracker,
    private readonly logger: AppLogger
  ) {}

  async executePlannedTask(ctx: TaskExecutionContext): Promise<TaskExecutionOutcome> {
    const plan = this.planner.buildPlan(ctx);

    // Gate A: Explicit platform capability & authorization check BEFORE touching anything
    if (plan.platformCheck) {
      const check = await this.capabilities.validateAction(plan.platformCheck);
      if (!check.allowed) {
        if (check.outcomeCategory === 'unsupported_platform_action') {
          await this.metrics.record('unsupported_platform_action', 'capability-gate', check.reason, {
            taskId: ctx.task.id,
          });
          this.logger.warn('capability-gate', `Blocked unsupported platform action: ${check.reason}`, {
            taskId: ctx.task.id,
          });
          return {
            status: 'completed',
            result: {
              skipped: true,
              category: 'unsupported_platform_action',
              reason: check.reason,
            },
          };
        }

        await this.metrics.record('auth_required', 'capability-gate', check.reason, {
          taskId: ctx.task.id,
        });
        return {
          status: 'waiting_for_authorization',
          reason: check.reason,
        };
      }
    }

    // Gate B: Network pre-flight check (postpone cleanly when offline, preserve pending work!)
    if (plan.requiresNetwork) {
      const netSnap = this.resources.getLastSnapshot();
      if (!netSnap.networkOnline) {
        const reason = 'Network is currently offline; task postponed until connectivity resumes.';
        await this.metrics.record('external_unavailable', 'network-gate', reason, {
          taskId: ctx.task.id,
        });
        return {
          status: 'postponed',
          postponeUntilIso: new Date(Date.now() + 60_000).toISOString(),
          reason,
        };
      }
    }

    // Gate C: Idempotent Action Deduplication Ledger (prevents duplicate external side effects)
    let dedupeAcquired = false;
    if (plan.actionDedupeKey) {
      const claim = await this.queue.claimActionDedupe(
        plan.actionDedupeKey,
        plan.actionType ?? plan.taskType,
        plan.entityId
      );
      if (!claim.acquired) {
        await this.metrics.record(
          'duplicate_prevented',
          'dedupe-ledger',
          `Prevented duplicate action for key "${plan.actionDedupeKey}"`,
          { taskId: ctx.task.id }
        );
        return {
          status: 'completed',
          result: {
            deduplicated: true,
            dedupeKey: plan.actionDedupeKey,
            previousResult: claim.existingResult ?? null,
          },
        };
      }
      dedupeAcquired = true;
    }

    // Load existing persistent checkpoints so recovered crashes skip completed steps
    const existingCheckpoints = await this.queue.getCheckpoints(ctx.task.id);
    const completedSteps = new Map(existingCheckpoints.map((cp) => [cp.stepName, cp.state]));
    const accumulatedState: Record<string, unknown> = {};
    for (const cp of existingCheckpoints) {
      Object.assign(accumulatedState, cp.state);
    }

    if (existingCheckpoints.length > 0) {
      this.logger.info(
        'pipeline',
        `Resuming task ${ctx.task.id} from checkpoint (${existingCheckpoints.length}/${plan.steps.length} step(s) already completed)`,
        { taskId: ctx.task.id }
      );
    }

    try {
      for (let i = 0; i < plan.steps.length; i++) {
        const step = plan.steps[i];
        if (ctx.signal.aborted) {
          throw new Error('TASK_ABORTED');
        }
        if (completedSteps.has(step.name)) {
          continue;
        }
        if (step.requiresNetwork && !this.resources.getLastSnapshot().networkOnline) {
          throw new Error('NETWORK_OFFLINE: cannot run network step while offline');
        }

        const stepOutput = await step.execute(accumulatedState, ctx);
        const stepCheck = this.verifier.verifyStep(step, stepOutput, accumulatedState);
        if (!stepCheck.valid) {
          throw new Error(`INVALID_VERIFICATION: ${stepCheck.reason ?? 'Step verification failed'}`);
        }

        Object.assign(accumulatedState, stepOutput);
        await this.queue.saveCheckpoint(ctx.task.id, step.name, i, stepOutput);
        await ctx.heartbeat();
      }

      const finalCheck = this.verifier.verifyFinal(plan, accumulatedState);
      if (!finalCheck.valid) {
        throw new Error(`INVALID_VERIFICATION: ${finalCheck.reason ?? 'Final verification failed'}`);
      }

      if (dedupeAcquired && plan.actionDedupeKey) {
        await this.queue.completeActionDedupe(plan.actionDedupeKey, accumulatedState);
      }

      if (ctx.task.retryCount > 0 || existingCheckpoints.length > 0) {
        await this.metrics.record(
          'recovered_failure',
          'pipeline',
          `Task ${ctx.task.taskType} recovered and completed cleanly`,
          { taskId: ctx.task.id, metadata: { retryCount: ctx.task.retryCount } }
        );
      }
      await this.metrics.record(
        'internal_success',
        'pipeline',
        `Task ${ctx.task.taskType} verified and completed`,
        { taskId: ctx.task.id }
      );

      return {
        status: 'completed',
        result: accumulatedState,
      };
    } catch (err) {
      if (dedupeAcquired && plan.actionDedupeKey) {
        await this.queue.releaseActionDedupe(plan.actionDedupeKey);
      }

      const classification = this.recovery.classifyError(err);

      if (classification.kind === 'postpone_external') {
        await this.metrics.record('external_unavailable', 'recovery-engine', classification.reason, {
          taskId: ctx.task.id,
        });
        return {
          status: 'postponed',
          postponeUntilIso: new Date(Date.now() + classification.retryAfterMs).toISOString(),
          reason: classification.reason,
        };
      }

      if (classification.kind === 'stop_authorization') {
        await this.metrics.record('auth_required', 'recovery-engine', classification.reason, {
          taskId: ctx.task.id,
        });
        return {
          status: 'waiting_for_authorization',
          reason: classification.reason,
        };
      }

      if (classification.kind === 'unsupported_platform') {
        await this.metrics.record(
          'unsupported_platform_action',
          'recovery-engine',
          classification.reason,
          { taskId: ctx.task.id }
        );
        return {
          status: 'completed',
          result: {
            skipped: true,
            category: 'unsupported_platform_action',
            reason: classification.reason,
          },
        };
      }

      // If this was the final retry attempt, record an internal failure; otherwise orchestrator retries it!
      if (ctx.task.retryCount >= ctx.task.maxRetries || classification.kind === 'fatal_internal') {
        await this.metrics.record('internal_failure', 'recovery-engine', classification.reason, {
          taskId: ctx.task.id,
        });
      }
      throw err;
    }
  }
}
