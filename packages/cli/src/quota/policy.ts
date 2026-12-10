import { AppError } from "../errors/codes.js";
import type { UsageSummary } from "../schemas/contracts.js";
import { centiNeuronsToNeurons, computeInferenceCentiNeurons, type ReferenceTileInput } from "./estimator.js";
import { outcomeToStatus, type AuthoritativeLedger, type QuotaRecord, type QuotaSettlementOutcome } from "./ledger-schema.js";

export interface ReserveRequestSpec {
  taskId: string;
  round: number;
  kind: "generate" | "edit";
  width: number;
  height: number;
  references: readonly ReferenceTileInput[];
  count: number;
}

export interface ComputedQuotaStats {
  utcDate: string;
  dailyRequests: number;
  dailyCentiNeurons: number;
  dailyLimitCentiNeurons: number;
  taskRequests: number;
  taskCentiNeurons: number;
  roundRequests: number;
  roundCentiNeurons: number;
}

/**
 * Compute authoritative ledger cost for a record (`reservedCentiNeurons` if active,
 * or `chargedCentiNeurons` once settled). Pure function with zero I/O.
 */
export function effectiveRecordCostCentiNeurons(rec: QuotaRecord): number {
  return rec.status === "reserved"
    ? rec.reservedCentiNeurons
    : Math.max(rec.reservedCentiNeurons, rec.chargedCentiNeurons);
}

/**
 * Pure four-tier quota statistics aggregator computed directly from authoritative records[].
 * Only daily usage filters by `utcDate`; task/round caps stay cumulative across midnight.
 */
export function computeQuotaStats(
  ledger: AuthoritativeLedger,
  effectiveDailyLimitCentiNeurons: number,
  utcDate: string,
  taskId?: string,
  round?: number,
): ComputedQuotaStats {
  let dailyRequests = 0;
  let dailyCentiNeurons = 0;
  let taskRequests = 0;
  let taskCentiNeurons = 0;
  let roundRequests = 0;
  let roundCentiNeurons = 0;

  for (const rec of ledger.records) {
    const cost = effectiveRecordCostCentiNeurons(rec);
    if (rec.utcDate === utcDate) {
      dailyRequests += 1;
      dailyCentiNeurons += cost;
    }
    if (taskId && rec.taskId === taskId) {
      taskRequests += 1;
      taskCentiNeurons += cost;
      if (round !== undefined && rec.round === round) {
        roundRequests += 1;
        roundCentiNeurons += cost;
      }
    }
  }

  return {
    utcDate,
    dailyRequests,
    dailyCentiNeurons,
    dailyLimitCentiNeurons: effectiveDailyLimitCentiNeurons,
    taskRequests,
    taskCentiNeurons,
    roundRequests,
    roundCentiNeurons,
  };
}

/**
 * Reconcile in-flight `"reserved"` entries belonging to dead OS PIDs conservatively
 * into `"crashed_unresolved"` while preserving 100% of `reservedCentiNeurons`.
 */
export function recoverDeadProcessReservations(
  ledger: AuthoritativeLedger,
  isPidAlive: (pid: number) => boolean,
  settledAtIso: string,
): { ledger: AuthoritativeLedger; recoveredCount: number } {
  let recoveredCount = 0;
  const nextRecords = ledger.records.map((rec) => {
    if (rec.status !== "reserved") return rec;
    if (isPidAlive(rec.pid)) return rec;
    recoveredCount += 1;
    return {
      ...rec,
      status: "crashed_unresolved" as const,
      outcome: "crashed_unresolved" as const,
      chargedCentiNeurons: rec.reservedCentiNeurons,
      settledAt: settledAtIso,
    };
  });

  if (recoveredCount === 0) {
    return { ledger, recoveredCount: 0 };
  }
  return {
    ledger: { ...ledger, records: nextRecords },
    recoveredCount,
  };
}

/**
 * Evaluate all four quota tiers atomically for a planned batch (`count` reservations).
 * Throws `BUDGET_EXHAUSTED` if any tier would be exceeded.
 */
export function validateFourTierCapacity(
  ledger: AuthoritativeLedger,
  effectiveDailyLimitCentiNeurons: number,
  utcDate: string,
  req: ReserveRequestSpec,
): { perRequestCentiNeurons: number; batchCentiNeurons: number; statsBefore: ComputedQuotaStats } {
  const perRequestCentiNeurons = computeInferenceCentiNeurons(
    req.width,
    req.height,
    req.references,
  );
  const batchCentiNeurons = perRequestCentiNeurons * req.count;

  // Tier 1: Per-request ceiling
  if (perRequestCentiNeurons > ledger.maxNeuronsPerRequestCentiNeurons) {
    throw new AppError(
      "BUDGET_EXHAUSTED",
      "Planned request exceeds maximum allowed per-request Neuron cap.",
    );
  }

  const stats = computeQuotaStats(
    ledger,
    effectiveDailyLimitCentiNeurons,
    utcDate,
    req.taskId,
    req.round,
  );

  // Tier 2: Per-round cap
  if (
    stats.roundRequests + req.count > ledger.maxRequestsPerRound ||
    stats.roundCentiNeurons + batchCentiNeurons > ledger.maxNeuronsPerRoundCentiNeurons
  ) {
    throw new AppError(
      "BUDGET_EXHAUSTED",
      "Task round request or Neuron budget exhausted (Tier 2 round cap).",
    );
  }

  // Tier 3: Per-task cumulative cap (never resets at UTC midnight)
  if (
    req.round > ledger.maxRoundsPerTask ||
    stats.taskRequests + req.count > ledger.maxRequestsPerTask ||
    stats.taskCentiNeurons + batchCentiNeurons > ledger.maxNeuronsPerTaskCentiNeurons
  ) {
    throw new AppError(
      "BUDGET_EXHAUSTED",
      "Task cumulative request, round, or Neuron budget exhausted (Tier 3 task cap).",
    );
  }

  // Tier 4: Daily UTC bucket cap
  if (stats.dailyCentiNeurons + batchCentiNeurons > effectiveDailyLimitCentiNeurons) {
    throw new AppError(
      "BUDGET_EXHAUSTED",
      "Daily UTC Neuron quota limit exhausted (Tier 4 daily cap).",
    );
  }

  return { perRequestCentiNeurons, batchCentiNeurons, statsBefore: stats };
}

/**
 * Transition an active reservation deterministically into a settled conservative record.
 */
export function settleRecordInLedger(
  ledger: AuthoritativeLedger,
  reservationId: string,
  outcome: QuotaSettlementOutcome,
  settledAtIso: string,
): AuthoritativeLedger {
  const idx = ledger.records.findIndex((r) => r.reservationId === reservationId);
  if (idx < 0) {
    throw new AppError("BUDGET_LEDGER_CORRUPT", "Reservation ID missing during quota settlement.");
  }
  const current = ledger.records[idx]!;
  if (current.status !== "reserved") {
    throw new AppError(
      "BUDGET_LEDGER_CORRUPT",
      "Quota reservation was already settled and cannot be settled twice.",
    );
  }

  const nextRecord: QuotaRecord = {
    ...current,
    status: outcomeToStatus(outcome),
    outcome,
    chargedCentiNeurons: current.reservedCentiNeurons,
    settledAt: settledAtIso,
  };

  const nextRecords = ledger.records.slice();
  nextRecords[idx] = nextRecord;
  return { ...ledger, records: nextRecords };
}

export function buildPublicUsageSummary(stats: ComputedQuotaStats): UsageSummary {
  const dailyNeurons = centiNeuronsToNeurons(stats.dailyCentiNeurons);
  return {
    utcDate: stats.utcDate,
    requests: stats.dailyRequests,
    estimatedUsage: dailyNeurons,
    localTrackedUsage: dailyNeurons,
    providerReportedUsage: null,
    dailyLimit: centiNeuronsToNeurons(stats.dailyLimitCentiNeurons),
  };
}
