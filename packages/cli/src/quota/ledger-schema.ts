import { z } from "zod";
import { AppError } from "../errors/codes.js";
import {
  DEFAULT_MAX_REQUESTS_PER_ROUND,
  DEFAULT_MAX_REQUESTS_PER_TASK,
  DEFAULT_MAX_ROUNDS_PER_TASK,
  MAX_CONFIGURABLE_DAILY_LIMIT_CENTINEURONS,
  MAX_NEURONS_PER_REQUEST_CENTINEURONS,
  MAX_NEURONS_PER_ROUND_CENTINEURONS,
  MAX_NEURONS_PER_TASK_CENTINEURONS,
  MAX_OUTPUT_DIMENSION,
  MAX_REFERENCE_IMAGES,
  MIN_OUTPUT_DIMENSION,
  TASK_ID_REGEX,
} from "../schemas/constants.js";
import { computeInferenceCentiNeurons } from "./estimator.js";

export type QuotaRecordStatus =
  | "reserved"
  | "settled_success"
  | "settled_api_error"
  | "settled_timeout"
  | "settled_malformed"
  | "settled_post_write_error"
  | "crashed_unresolved";

export type QuotaSettlementOutcome =
  | "success"
  | "api_error"
  | "timeout"
  | "malformed"
  | "post_write_error"
  | "crashed_unresolved";

const STATUS_TO_OUTCOME: Record<QuotaRecordStatus, QuotaSettlementOutcome | null> = {
  reserved: null,
  settled_success: "success",
  settled_api_error: "api_error",
  settled_timeout: "timeout",
  settled_malformed: "malformed",
  settled_post_write_error: "post_write_error",
  crashed_unresolved: "crashed_unresolved",
};

export function outcomeToStatus(outcome: QuotaSettlementOutcome): QuotaRecordStatus {
  switch (outcome) {
    case "success":
      return "settled_success";
    case "api_error":
      return "settled_api_error";
    case "timeout":
      return "settled_timeout";
    case "malformed":
      return "settled_malformed";
    case "post_write_error":
      return "settled_post_write_error";
    case "crashed_unresolved":
      return "crashed_unresolved";
  }
}

const QuotaRecordSchema = z
  .object({
    reservationId: z.string().min(8),
    taskId: z.string().regex(TASK_ID_REGEX),
    round: z.number().int().min(1).max(DEFAULT_MAX_ROUNDS_PER_TASK),
    utcDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    kind: z.enum(["generate", "edit"]),
    pid: z.number().int().positive(),
    status: z.enum([
      "reserved",
      "settled_success",
      "settled_api_error",
      "settled_timeout",
      "settled_malformed",
      "settled_post_write_error",
      "crashed_unresolved",
    ]),
    outcome: z
      .enum([
        "success",
        "api_error",
        "timeout",
        "malformed",
        "post_write_error",
        "crashed_unresolved",
      ])
      .nullable(),
    width: z.number().int().min(MIN_OUTPUT_DIMENSION).max(MAX_OUTPUT_DIMENSION),
    height: z.number().int().min(MIN_OUTPUT_DIMENSION).max(MAX_OUTPUT_DIMENSION),
    inputCount: z.number().int().min(0).max(MAX_REFERENCE_IMAGES),
    reservedCentiNeurons: z.number().int().positive(),
    chargedCentiNeurons: z.number().int().nonnegative(),
    createdAt: z.string().min(10),
    settledAt: z.string().min(10).nullable(),
  })
  .strict();

export type QuotaRecord = z.infer<typeof QuotaRecordSchema>;

const LedgerSchema = z
  .object({
    schemaVersion: z.literal(2),
    initializedAt: z.string().min(10),
    defaultDailyLimitCentiNeurons: z
      .number()
      .int()
      .min(1)
      .max(MAX_CONFIGURABLE_DAILY_LIMIT_CENTINEURONS),
    maxRequestsPerRound: z.literal(DEFAULT_MAX_REQUESTS_PER_ROUND),
    maxRoundsPerTask: z.literal(DEFAULT_MAX_ROUNDS_PER_TASK),
    maxRequestsPerTask: z.literal(DEFAULT_MAX_REQUESTS_PER_TASK),
    maxNeuronsPerRequestCentiNeurons: z.literal(MAX_NEURONS_PER_REQUEST_CENTINEURONS),
    maxNeuronsPerRoundCentiNeurons: z.literal(MAX_NEURONS_PER_ROUND_CENTINEURONS),
    maxNeuronsPerTaskCentiNeurons: z.literal(MAX_NEURONS_PER_TASK_CENTINEURONS),
    records: z.array(QuotaRecordSchema),
  })
  .strict();

export type AuthoritativeLedger = z.infer<typeof LedgerSchema>;

function isValidIsoTimestamp(ts: string): boolean {
  const ms = Date.parse(ts);
  return Number.isFinite(ms) && /^\d{4}-\d{2}-\d{2}T/.test(ts);
}

/**
 * Parse and semantically validate the authoritative production ledger.
 * Enforces unique reservationIds, bijective status/outcome mapping, UTC date
 * alignment, integer tile floors, and monotonic 100% charge retention.
 */
export function parseAndValidateLedger(rawText: string): AuthoritativeLedger {
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText);
  } catch {
    throw new AppError("BUDGET_LEDGER_CORRUPT", "Authoritative quota ledger is malformed JSON.");
  }

  const parsed = LedgerSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new AppError(
      "BUDGET_LEDGER_CORRUPT",
      "Authoritative quota ledger failed schema validation.",
    );
  }

  const ledger = parsed.data;
  if (!isValidIsoTimestamp(ledger.initializedAt)) {
    throw new AppError("BUDGET_LEDGER_CORRUPT", "Ledger initializedAt timestamp is invalid.");
  }

  const seenIds = new Set<string>();
  for (const rec of ledger.records) {
    if (seenIds.has(rec.reservationId)) {
      throw new AppError("BUDGET_LEDGER_CORRUPT", "Ledger contains duplicate reservation IDs.");
    }
    seenIds.add(rec.reservationId);

    if (!isValidIsoTimestamp(rec.createdAt)) {
      throw new AppError("BUDGET_LEDGER_CORRUPT", "Ledger record has an invalid createdAt timestamp.");
    }

    const createdUtcDate = new Date(rec.createdAt).toISOString().slice(0, 10);
    if (createdUtcDate !== rec.utcDate) {
      throw new AppError(
        "BUDGET_LEDGER_CORRUPT",
        "Ledger record utcDate does not match createdAt UTC calendar date.",
      );
    }

    const expectedOutcome = STATUS_TO_OUTCOME[rec.status];
    if (rec.outcome !== expectedOutcome) {
      throw new AppError(
        "BUDGET_LEDGER_CORRUPT",
        "Ledger record status and outcome violate bijection invariant.",
      );
    }

    const minFloor = computeInferenceCentiNeurons(
      rec.width,
      rec.height,
      Array.from({ length: rec.inputCount }, () => ({ width: 512, height: 512 })),
    );

    if (rec.reservedCentiNeurons < minFloor) {
      throw new AppError(
        "BUDGET_LEDGER_CORRUPT",
        "Ledger record reservedCentiNeurons is below minimum model cost floor.",
      );
    }

    if (rec.status === "reserved") {
      if (rec.settledAt !== null || rec.chargedCentiNeurons !== 0) {
        throw new AppError(
          "BUDGET_LEDGER_CORRUPT",
          "Active reserved record contains unexpected settlement fields.",
        );
      }
    } else {
      if (rec.settledAt === null || !isValidIsoTimestamp(rec.settledAt)) {
        throw new AppError(
          "BUDGET_LEDGER_CORRUPT",
          "Settled ledger record is missing a valid settledAt timestamp.",
        );
      }
      // Strict monotonic conservative accounting: zeroing or discounting is forbidden.
      if (rec.chargedCentiNeurons < rec.reservedCentiNeurons) {
        throw new AppError(
          "BUDGET_LEDGER_CORRUPT",
          "Settled ledger record violates conservative full-reservation retention.",
        );
      }
    }
  }

  return ledger;
}

export function createInitialLedger(
  dailyLimitCentiNeurons: number,
  initializedAtIso: string,
): AuthoritativeLedger {
  return {
    schemaVersion: 2,
    initializedAt: initializedAtIso,
    defaultDailyLimitCentiNeurons: dailyLimitCentiNeurons,
    maxRequestsPerRound: DEFAULT_MAX_REQUESTS_PER_ROUND,
    maxRoundsPerTask: DEFAULT_MAX_ROUNDS_PER_TASK,
    maxRequestsPerTask: DEFAULT_MAX_REQUESTS_PER_TASK,
    maxNeuronsPerRequestCentiNeurons: MAX_NEURONS_PER_REQUEST_CENTINEURONS,
    maxNeuronsPerRoundCentiNeurons: MAX_NEURONS_PER_ROUND_CENTINEURONS,
    maxNeuronsPerTaskCentiNeurons: MAX_NEURONS_PER_TASK_CENTINEURONS,
    records: [],
  };
}
