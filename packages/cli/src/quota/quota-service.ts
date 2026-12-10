import crypto from "node:crypto";
import { readAdminQuotaOverride } from "../config/settings.js";
import { AppError } from "../errors/codes.js";
import type { UsageSummary } from "../schemas/contracts.js";
import { CENTINEURONS_PER_NEURON } from "../schemas/constants.js";
import type { AuthoritativeLedger, QuotaRecord, QuotaSettlementOutcome } from "./ledger-schema.js";
import { LedgerStore, type LedgerStoreOptions } from "./ledger-store.js";
import {
  buildPublicUsageSummary,
  computeQuotaStats,
  recoverDeadProcessReservations,
  settleRecordInLedger,
  validateFourTierCapacity,
  type ReserveRequestSpec,
} from "./policy.js";

export interface Clock {
  now(): Date;
}

export const SYSTEM_CLOCK: Clock = {
  now: () => new Date(),
};

export interface QuotaInspectionResult {
  usage: UsageSummary;
  taskUsage?: {
    taskId: string;
    requests: number;
    estimatedUsage: number;
    maxRequestsPerTask: number;
    maxNeuronsPerTask: number;
    maxRoundsPerTask: number;
  };
  limitSource: "default" | "admin-config";
  pendingReservations: number;
}

export interface ReservedBatch {
  reservationIds: string[];
  perRequestCentiNeurons: number;
  batchCentiNeurons: number;
  reservedUtcDate: string;
  usageSnapshotBefore: UsageSummary;
}

/**
 * Coordinates initialization, read-only quota reporting, dead-PID crash recovery,
 * atomic four-tier reservations, UTC-expiry dispatch guards, and conservative settlements.
 */
export class QuotaService {
  readonly store: LedgerStore;
  private readonly clock: Clock;

  constructor(stateDirectory: string, options?: LedgerStoreOptions & { clock?: Clock }) {
    this.store = new LedgerStore(stateDirectory, options);
    this.clock = options?.clock ?? SYSTEM_CLOCK;
  }

  private currentIsoAndUtcDate(): { nowIso: string; utcDate: string } {
    const nowIso = this.clock.now().toISOString();
    return { nowIso, utcDate: nowIso.slice(0, 10) };
  }

  private getEffectiveDailyLimit(ledger: AuthoritativeLedger): {
    dailyLimitCentiNeurons: number;
    source: "default" | "admin-config";
  } {
    const override = readAdminQuotaOverride(
      this.store.paths.stateDir,
      ledger.defaultDailyLimitCentiNeurons,
    );
    return {
      dailyLimitCentiNeurons: override.dailyLimitCentiNeurons,
      source: override.source,
    };
  }

  async init(params: { dailyLimitNeurons: number; dryRun: boolean }): Promise<{
    stateDir: string;
    ledgerPath: string;
    initialized: boolean;
    dailyLimit: number;
    dryRun: boolean;
  }> {
    const { nowIso } = this.currentIsoAndUtcDate();
    const dailyLimitCentiNeurons = params.dailyLimitNeurons * CENTINEURONS_PER_NEURON;
    const res = await this.store.initializeOneTime(dailyLimitCentiNeurons, nowIso, params.dryRun);
    return {
      stateDir: this.store.paths.stateDir,
      ledgerPath: this.store.paths.ledgerPath,
      initialized: res.created,
      dailyLimit: params.dailyLimitNeurons,
      dryRun: params.dryRun,
    };
  }

  inspectReadOnly(taskId?: string): QuotaInspectionResult {
    const ledger = this.store.readValidatedSync();
    const { utcDate } = this.currentIsoAndUtcDate();
    const effective = this.getEffectiveDailyLimit(ledger);
    const stats = computeQuotaStats(
      ledger,
      effective.dailyLimitCentiNeurons,
      utcDate,
      taskId,
    );

    const pendingReservations = ledger.records.filter((r) => r.status === "reserved").length;
    const base: QuotaInspectionResult = {
      usage: buildPublicUsageSummary(stats),
      limitSource: effective.source,
      pendingReservations,
    };

    if (taskId) {
      base.taskUsage = {
        taskId,
        requests: stats.taskRequests,
        estimatedUsage: Math.round(stats.taskCentiNeurons) / CENTINEURONS_PER_NEURON,
        maxRequestsPerTask: ledger.maxRequestsPerTask,
        maxNeuronsPerTask:
          Math.round(ledger.maxNeuronsPerTaskCentiNeurons) / CENTINEURONS_PER_NEURON,
        maxRoundsPerTask: ledger.maxRoundsPerTask,
      };
    }
    return base;
  }

  /**
   * Read-only advisory check for `--dry-run`. Performs zero writes or reservations.
   */
  previewBatchReadOnly(req: ReserveRequestSpec): {
    estimatedBatchNeurons: number;
    projectedUsageAfter: UsageSummary;
  } {
    const ledger = this.store.readValidatedSync();
    const { utcDate } = this.currentIsoAndUtcDate();
    const effective = this.getEffectiveDailyLimit(ledger);
    const { batchCentiNeurons, statsBefore } = validateFourTierCapacity(
      ledger,
      effective.dailyLimitCentiNeurons,
      utcDate,
      req,
    );
    const projectedStats = {
      ...statsBefore,
      dailyRequests: statsBefore.dailyRequests + req.count,
      dailyCentiNeurons: statsBefore.dailyCentiNeurons + batchCentiNeurons,
    };
    return {
      estimatedBatchNeurons: Math.round(batchCentiNeurons) / CENTINEURONS_PER_NEURON,
      projectedUsageAfter: buildPublicUsageSummary(projectedStats),
    };
  }

  /**
   * Recover dead-PID reservations and reserve `req.count` inference slots atomically.
   */
  async reserveBatch(req: ReserveRequestSpec): Promise<ReservedBatch> {
    return this.store.mutateLocked((currentLedger) => {
      const { nowIso, utcDate } = this.currentIsoAndUtcDate();
      const { ledger: reconciledLedger } = recoverDeadProcessReservations(
        currentLedger,
        this.store.isPidAlive,
        nowIso,
      );

      const effective = this.getEffectiveDailyLimit(reconciledLedger);
      const { perRequestCentiNeurons, batchCentiNeurons, statsBefore } = validateFourTierCapacity(
        reconciledLedger,
        effective.dailyLimitCentiNeurons,
        utcDate,
        req,
      );

      const reservationIds: string[] = [];
      const createdRecords: QuotaRecord[] = [];
      for (let i = 0; i < req.count; i++) {
        const reservationId = crypto.randomUUID();
        reservationIds.push(reservationId);
        createdRecords.push({
          reservationId,
          taskId: req.taskId,
          round: req.round,
          utcDate,
          kind: req.kind,
          pid: process.pid,
          status: "reserved",
          outcome: null,
          width: req.width,
          height: req.height,
          inputCount: req.references.length,
          reservedCentiNeurons: perRequestCentiNeurons,
          chargedCentiNeurons: 0,
          createdAt: nowIso,
          settledAt: null,
        });
      }

      const nextLedger: AuthoritativeLedger = {
        ...reconciledLedger,
        records: [...reconciledLedger.records, ...createdRecords],
      };

      return {
        nextLedger,
        result: {
          reservationIds,
          perRequestCentiNeurons,
          batchCentiNeurons,
          reservedUtcDate: utcDate,
          usageSnapshotBefore: buildPublicUsageSummary(statsBefore),
        },
      };
    });
  }

  /**
   * Ensure a reservation has not crossed a UTC day rollover right before network dispatch.
   * If expired, settle conservatively as `crashed_unresolved` and halt dispatch.
   */
  async assertDispatchableForCurrentUtcDay(reservationId: string): Promise<void> {
    await this.store.mutateLocked((currentLedger) => {
      const { nowIso, utcDate } = this.currentIsoAndUtcDate();
      const rec = currentLedger.records.find((r) => r.reservationId === reservationId);
      if (!rec || rec.status !== "reserved") {
        throw new AppError(
          "BUDGET_LEDGER_CORRUPT",
          "Cannot dispatch missing or already-settled quota reservation.",
        );
      }
      if (rec.utcDate !== utcDate) {
        const expiredLedger = settleRecordInLedger(
          currentLedger,
          reservationId,
          "crashed_unresolved",
          nowIso,
        );
        return {
          nextLedger: expiredLedger,
          result: { expired: true },
        };
      }
      return { nextLedger: currentLedger, result: { expired: false } };
    }).then((res) => {
      if (res.expired) {
        throw new AppError(
          "BUDGET_EXHAUSTED",
          "Quota reservation crossed UTC midnight prior to dispatch and was conservatively closed.",
        );
      }
    });
  }

  async settle(reservationId: string, outcome: QuotaSettlementOutcome): Promise<UsageSummary> {
    return this.store.mutateLocked((currentLedger) => {
      const { nowIso, utcDate } = this.currentIsoAndUtcDate();
      const nextLedger = settleRecordInLedger(currentLedger, reservationId, outcome, nowIso);
      const effective = this.getEffectiveDailyLimit(nextLedger);
      const stats = computeQuotaStats(nextLedger, effective.dailyLimitCentiNeurons, utcDate);
      return {
        nextLedger,
        result: buildPublicUsageSummary(stats),
      };
    });
  }

  getUsageSummary(taskId?: string): UsageSummary {
    return this.inspectReadOnly(taskId).usage;
  }
}
