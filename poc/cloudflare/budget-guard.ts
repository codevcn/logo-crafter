import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const INPUT_TILE_NEURONS = 5.37;
export const OUTPUT_TILE_NEURONS = 26.05;

export interface BudgetConfig {
  maxRequests: number;
  maxNeurons: number;
  ledgerPath?: string;
  lockTimeoutMs?: number;
  staleReservationMs?: number;
  requireExistingLedger?: boolean;
}

export type ReservationStatus =
  | "reserved"
  | "settled_success"
  | "settled_api_error"
  | "settled_timeout"
  | "settled_malformed"
  | "crashed_unresolved";

export type UsageOutcome =
  | "pending"
  | "success"
  | "api_error"
  | "timeout"
  | "malformed"
  | "interrupted_crash";

export interface UsageRecord {
  reservationId: string;
  timestamp: string;
  settledAt?: string;
  testId: string;
  mode: "generate" | "edit";
  width: number;
  height: number;
  inputImageCount: number;
  reservedNeurons: number;
  estimatedNeurons: number;
  status: ReservationStatus;
  outcome: UsageOutcome;
  elapsedMs: number;
  pid: number;
}

export interface LedgerState {
  schemaVersion: 2;
  maxRequests: number;
  maxNeurons: number;
  requestsUsed: number;
  estimatedNeuronsUsed: number;
  records: UsageRecord[];
}

export interface BudgetReservation {
  reservationId: string;
  estimatedNeurons: number;
  reservedAt: string;
}

export interface ReserveRequest {
  testId: string;
  mode: "generate" | "edit";
  width: number;
  height: number;
  inputImageCount: number;
  estimatedNeurons: number;
}

export interface SettleRequest {
  outcome: Exclude<UsageOutcome, "pending" | "interrupted_crash">;
  elapsedMs: number;
}

export class BudgetExhaustedError extends Error {
  readonly code = "BUDGET_EXHAUSTED";
  constructor(message: string) {
    super(message);
    this.name = "BudgetExhaustedError";
  }
}

export class BudgetLedgerCorruptError extends Error {
  readonly code = "BUDGET_LEDGER_CORRUPT";
  constructor(message: string) {
    super(message);
    this.name = "BudgetLedgerCorruptError";
  }
}

export class BudgetLockError extends Error {
  readonly code = "BUDGET_LOCK_TIMEOUT";
  constructor(message: string) {
    super(message);
    this.name = "BudgetLockError";
  }
}

const VALID_MODES = new Set(["generate", "edit"]);
const VALID_STATUS_OUTCOME_MAP: Record<ReservationStatus, UsageOutcome> = {
  reserved: "pending",
  settled_success: "success",
  settled_api_error: "api_error",
  settled_timeout: "timeout",
  settled_malformed: "malformed",
  crashed_unresolved: "interrupted_crash",
};
const VALID_OUTCOMES_V1 = new Set([
  "success",
  "api_error",
  "timeout",
  "malformed",
]);

const pathMutexQueues = new Map<string, Promise<void>>();
let atomicWriteCounter = 0;

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function isPositiveFinite(val: unknown): val is number {
  return typeof val === "number" && Number.isFinite(val) && val > 0;
}

function isNonNegFinite(val: unknown): val is number {
  return typeof val === "number" && Number.isFinite(val) && val >= 0;
}

function isPositiveInt(val: unknown): val is number {
  return typeof val === "number" && Number.isInteger(val) && val > 0;
}

function isNonNegInt(val: unknown): val is number {
  return typeof val === "number" && Number.isInteger(val) && val >= 0;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === "EPERM";
  }
}

function v1OutcomeToStatus(outcome: string): ReservationStatus {
  if (outcome === "success") return "settled_success";
  if (outcome === "api_error") return "settled_api_error";
  if (outcome === "timeout") return "settled_timeout";
  if (outcome === "malformed") return "settled_malformed";
  return "settled_api_error";
}

function v2OutcomeToStatus(
  outcome: SettleRequest["outcome"],
): ReservationStatus {
  if (outcome === "success") return "settled_success";
  if (outcome === "timeout") return "settled_timeout";
  if (outcome === "malformed") return "settled_malformed";
  return "settled_api_error";
}

export function tileCount(width: number, height: number): number {
  return Math.ceil(width / 512) * Math.ceil(height / 512);
}

export function estimateFluxKleinNeurons(params: {
  width: number;
  height: number;
  inputDimensions?: Array<{ width: number; height: number }>;
}): number {
  const outTiles = tileCount(params.width, params.height);
  const inTiles = (params.inputDimensions ?? []).reduce(
    (sum, dim) => sum + tileCount(dim.width, dim.height),
    0,
  );
  const total =
    outTiles * OUTPUT_TILE_NEURONS + inTiles * INPUT_TILE_NEURONS;
  return round2(total);
}

export function minimumRecordNeurons(params: {
  mode: "generate" | "edit";
  width: number;
  height: number;
  inputImageCount: number;
}): number {
  const outTiles = tileCount(params.width, params.height);
  const minInTiles = params.mode === "edit" ? params.inputImageCount : 0;
  return round2(
    outTiles * OUTPUT_TILE_NEURONS + minInTiles * INPUT_TILE_NEURONS,
  );
}

export function parseAndValidateLedger(rawText: string): LedgerState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new BudgetLedgerCorruptError(
      "BUDGET_LEDGER_CORRUPT: Failed to parse budget ledger JSON.",
    );
  }

  if (!isPlainObject(parsed)) {
    throw new BudgetLedgerCorruptError(
      "BUDGET_LEDGER_CORRUPT: Ledger root must be a JSON object.",
    );
  }

  const schemaVersion = parsed.schemaVersion;
  if (schemaVersion !== undefined && schemaVersion !== 2) {
    throw new BudgetLedgerCorruptError(
      `BUDGET_LEDGER_CORRUPT: Unsupported ledger schemaVersion (${String(schemaVersion)}).`,
    );
  }

  if (
    !isPositiveInt(parsed.maxRequests) ||
    !isPositiveFinite(parsed.maxNeurons) ||
    !isNonNegInt(parsed.requestsUsed) ||
    !isNonNegFinite(parsed.estimatedNeuronsUsed) ||
    !Array.isArray(parsed.records)
  ) {
    throw new BudgetLedgerCorruptError(
      "BUDGET_LEDGER_CORRUPT: Missing or invalid top-level quota ledger fields.",
    );
  }

  const seenReservationIds = new Set<string>();
  const records: UsageRecord[] = [];

  for (let i = 0; i < parsed.records.length; i++) {
    const item = parsed.records[i];
    if (!isPlainObject(item)) {
      throw new BudgetLedgerCorruptError(
        `BUDGET_LEDGER_CORRUPT: Ledger record [${i}] is not an object.`,
      );
    }

    if (
      typeof item.timestamp !== "string" ||
      !item.timestamp.trim() ||
      Number.isNaN(Date.parse(item.timestamp)) ||
      typeof item.testId !== "string" ||
      !item.testId.trim() ||
      typeof item.mode !== "string" ||
      !VALID_MODES.has(item.mode) ||
      !isPositiveInt(item.width) ||
      item.width < 256 ||
      item.width > 1920 ||
      !isPositiveInt(item.height) ||
      item.height < 256 ||
      item.height > 1920 ||
      !isNonNegInt(item.inputImageCount) ||
      !isNonNegFinite(item.estimatedNeurons) ||
      !isNonNegFinite(item.elapsedMs)
    ) {
      throw new BudgetLedgerCorruptError(
        `BUDGET_LEDGER_CORRUPT: Ledger record [${i}] failed strict field validation.`,
      );
    }

    const mode = item.mode as "generate" | "edit";
    if (mode === "generate" && item.inputImageCount !== 0) {
      throw new BudgetLedgerCorruptError(
        `BUDGET_LEDGER_CORRUPT: Generate record [${i}] cannot declare reference images.`,
      );
    }
    if (
      mode === "edit" &&
      (item.inputImageCount < 1 || item.inputImageCount > 4)
    ) {
      throw new BudgetLedgerCorruptError(
        `BUDGET_LEDGER_CORRUPT: Edit record [${i}] has invalid inputImageCount (${item.inputImageCount}).`,
      );
    }

    const minCost = minimumRecordNeurons({
      mode,
      width: item.width,
      height: item.height,
      inputImageCount: item.inputImageCount,
    });

    if (schemaVersion === 2) {
      if (
        typeof item.reservationId !== "string" ||
        !item.reservationId.trim() ||
        typeof item.status !== "string" ||
        !(item.status in VALID_STATUS_OUTCOME_MAP) ||
        typeof item.outcome !== "string" ||
        !isNonNegFinite(item.reservedNeurons) ||
        !isNonNegInt(item.pid)
      ) {
        throw new BudgetLedgerCorruptError(
          `BUDGET_LEDGER_CORRUPT: Ledger v2 record [${i}] missing reservation/status metadata.`,
        );
      }

      if (seenReservationIds.has(item.reservationId)) {
        throw new BudgetLedgerCorruptError(
          `BUDGET_LEDGER_CORRUPT: Duplicate reservationId (${item.reservationId}) in ledger.`,
        );
      }
      seenReservationIds.add(item.reservationId);

      const status = item.status as ReservationStatus;
      const expectedOutcome = VALID_STATUS_OUTCOME_MAP[status];
      if (item.outcome !== expectedOutcome) {
        throw new BudgetLedgerCorruptError(
          `BUDGET_LEDGER_CORRUPT: Record [${i}] has invalid status/outcome pair (${status}/${item.outcome}).`,
        );
      }

      if (
        item.settledAt !== undefined &&
        (typeof item.settledAt !== "string" ||
          Number.isNaN(Date.parse(item.settledAt)))
      ) {
        throw new BudgetLedgerCorruptError(
          `BUDGET_LEDGER_CORRUPT: Record [${i}] has invalid settledAt timestamp.`,
        );
      }

      if (round2(item.reservedNeurons) < minCost) {
        throw new BudgetLedgerCorruptError(
          `BUDGET_LEDGER_CORRUPT: Record [${i}] reservedNeurons (${item.reservedNeurons}) is below deterministic floor (${minCost}).`,
        );
      }

      // Monotonic conservative accounting: EVERY dispatched reservation keeps >= reservedNeurons & >= minCost
      if (
        item.estimatedNeurons < item.reservedNeurons ||
        round2(item.estimatedNeurons) < minCost
      ) {
        throw new BudgetLedgerCorruptError(
          `BUDGET_LEDGER_CORRUPT: Record [${i}] (${status}) under-reports usage (${item.estimatedNeurons} < ${Math.max(item.reservedNeurons, minCost)}).`,
        );
      }

      records.push({
        reservationId: item.reservationId,
        timestamp: item.timestamp,
        settledAt: item.settledAt,
        testId: item.testId,
        mode,
        width: item.width,
        height: item.height,
        inputImageCount: item.inputImageCount,
        reservedNeurons: round2(item.reservedNeurons),
        estimatedNeurons: round2(item.estimatedNeurons),
        status,
        outcome: expectedOutcome,
        elapsedMs: item.elapsedMs,
        pid: item.pid,
      });
    } else {
      // Strict import of verified Round 1 (v1) ledger entries
      if (
        typeof item.outcome !== "string" ||
        !VALID_OUTCOMES_V1.has(item.outcome)
      ) {
        throw new BudgetLedgerCorruptError(
          `BUDGET_LEDGER_CORRUPT: Legacy ledger record [${i}] has invalid outcome.`,
        );
      }
      if (round2(item.estimatedNeurons) < minCost) {
        throw new BudgetLedgerCorruptError(
          `BUDGET_LEDGER_CORRUPT: Legacy record [${i}] under-reports usage (${item.estimatedNeurons} < ${minCost}).`,
        );
      }

      const synthId = `legacy-${i}-${item.testId}`;
      if (seenReservationIds.has(synthId)) {
        throw new BudgetLedgerCorruptError(
          `BUDGET_LEDGER_CORRUPT: Duplicate legacy record identity (${synthId}).`,
        );
      }
      seenReservationIds.add(synthId);

      records.push({
        reservationId: synthId,
        timestamp: item.timestamp,
        settledAt: item.timestamp,
        testId: item.testId,
        mode,
        width: item.width,
        height: item.height,
        inputImageCount: item.inputImageCount,
        reservedNeurons: round2(item.estimatedNeurons),
        estimatedNeurons: round2(item.estimatedNeurons),
        status: v1OutcomeToStatus(item.outcome),
        outcome: item.outcome as UsageOutcome,
        elapsedMs: item.elapsedMs,
        pid: 0,
      });
    }
  }

  if (parsed.requestsUsed !== records.length) {
    throw new BudgetLedgerCorruptError(
      `BUDGET_LEDGER_CORRUPT: requestsUsed (${parsed.requestsUsed}) does not match records length (${records.length}).`,
    );
  }

  const summedNeurons = round2(
    records.reduce((acc, rec) => acc + rec.estimatedNeurons, 0),
  );
  if (Math.abs(summedNeurons - parsed.estimatedNeuronsUsed) > 0.05) {
    throw new BudgetLedgerCorruptError(
      `BUDGET_LEDGER_CORRUPT: estimatedNeuronsUsed (${parsed.estimatedNeuronsUsed}) mismatches sum of records (${summedNeurons}).`,
    );
  }

  return {
    schemaVersion: 2,
    maxRequests: parsed.maxRequests,
    maxNeurons: parsed.maxNeurons,
    requestsUsed: records.length,
    estimatedNeuronsUsed: summedNeurons,
    records,
  };
}

export class Phase0BudgetGuard {
  private state: LedgerState;
  private readonly configMaxRequests: number;
  private readonly configMaxNeurons: number;
  private readonly ledgerPath?: string;
  private readonly initSentinelPath?: string;
  private readonly lockTimeoutMs: number;
  private readonly staleReservationMs: number;
  private readonly requireExistingLedger: boolean;
  private readonly mutexKey: string;
  private hasObservedPersistedState = false;

  constructor(config: BudgetConfig) {
    if (
      !isPositiveInt(config.maxRequests) ||
      !isPositiveFinite(config.maxNeurons)
    ) {
      throw new Error(
        "INVALID_BUDGET_CONFIG: maxRequests must be a positive integer and maxNeurons a positive finite number.",
      );
    }

    this.configMaxRequests = config.maxRequests;
    this.configMaxNeurons = config.maxNeurons;
    this.ledgerPath = config.ledgerPath
      ? path.resolve(config.ledgerPath)
      : undefined;
    this.initSentinelPath = this.ledgerPath
      ? `${this.ledgerPath}.init`
      : undefined;
    this.lockTimeoutMs = config.lockTimeoutMs ?? 15_000;
    this.staleReservationMs = config.staleReservationMs ?? 180_000;
    this.requireExistingLedger = config.requireExistingLedger ?? false;
    this.mutexKey = this.ledgerPath
      ? `file:${this.ledgerPath.toLowerCase()}`
      : `mem:${crypto.randomUUID()}`;

    this.state = this.loadStateSyncOrInit();
  }

  private loadStateSyncOrInit(): LedgerState {
    if (this.ledgerPath) {
      if (fs.existsSync(this.ledgerPath)) {
        const loaded = parseAndValidateLedger(
          fs.readFileSync(this.ledgerPath, "utf8"),
        );
        this.hasObservedPersistedState = true;
        return {
          ...loaded,
          maxRequests: Math.min(this.configMaxRequests, loaded.maxRequests),
          maxNeurons: Math.min(this.configMaxNeurons, loaded.maxNeurons),
        };
      }

      const sentinelPresent =
        !!this.initSentinelPath && fs.existsSync(this.initSentinelPath);
      if (
        this.hasObservedPersistedState ||
        this.requireExistingLedger ||
        sentinelPresent
      ) {
        throw new BudgetLedgerCorruptError(
          "BUDGET_LEDGER_CORRUPT: Existing Phase 0 quota ledger is missing; failing closed without resetting budget.",
        );
      }
    }

    return {
      schemaVersion: 2,
      maxRequests: this.configMaxRequests,
      maxNeurons: this.configMaxNeurons,
      requestsUsed: 0,
      estimatedNeuronsUsed: 0,
      records: [],
    };
  }

  private loadCurrentState(): LedgerState {
    if (this.ledgerPath) {
      return this.loadStateSyncOrInit();
    }
    return structuredClone(this.state);
  }

  private reconcileInterruptedInPlace(state: LedgerState): boolean {
    let changed = false;
    const nowMs = Date.now();
    for (const rec of state.records) {
      if (rec.status !== "reserved") continue;
      const ageMs = nowMs - Date.parse(rec.timestamp);
      const foreignDead =
        rec.pid > 0 && rec.pid !== process.pid && !isProcessAlive(rec.pid);
      const expiredLease = ageMs > this.staleReservationMs;
      if (foreignDead || expiredLease) {
        rec.status = "crashed_unresolved";
        rec.outcome = "interrupted_crash";
        rec.estimatedNeurons = rec.reservedNeurons;
        rec.settledAt = new Date().toISOString();
        changed = true;
      }
    }
    this.recomputeTotalsInPlace(state);
    return changed;
  }

  private recomputeTotalsInPlace(state: LedgerState): void {
    state.requestsUsed = state.records.length;
    state.estimatedNeuronsUsed = round2(
      state.records.reduce((sum, r) => sum + r.estimatedNeurons, 0),
    );
  }

  private ensureInitSentinelSync(): void {
    if (!this.initSentinelPath || fs.existsSync(this.initSentinelPath)) return;
    try {
      const fd = fs.openSync(this.initSentinelPath, "wx");
      try {
        fs.writeFileSync(
          fd,
          JSON.stringify({ initializedAt: new Date().toISOString() }),
          "utf8",
        );
      } finally {
        fs.closeSync(fd);
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "EEXIST") throw err;
    }
  }

  private async writeLedgerAtomic(state: LedgerState): Promise<void> {
    if (!this.ledgerPath) return;
    const dir = path.dirname(this.ledgerPath);
    fs.mkdirSync(dir, { recursive: true });
    atomicWriteCounter += 1;
    const tmpPath = path.join(
      dir,
      `.${path.basename(this.ledgerPath)}.${process.pid}.${atomicWriteCounter}.tmp`,
    );
    const payload = JSON.stringify(state, null, 2);

    try {
      const fd = fs.openSync(tmpPath, "w");
      try {
        fs.writeFileSync(fd, payload, "utf8");
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }

      let lastErr: unknown;
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          fs.renameSync(tmpPath, this.ledgerPath);
          lastErr = undefined;
          break;
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code === "EPERM" || code === "EBUSY" || code === "EACCES") {
            lastErr = err;
            await delayMs(12 * (attempt + 1));
            continue;
          }
          throw err;
        }
      }
      if (lastErr) throw lastErr;

      this.ensureInitSentinelSync();
      this.hasObservedPersistedState = true;
    } catch (err) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
  }

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const prevQueue = pathMutexQueues.get(this.mutexKey) ?? Promise.resolve();
    let releaseQueue!: () => void;
    const nextQueue = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });
    const currentChain = prevQueue.then(() => nextQueue);
    pathMutexQueues.set(this.mutexKey, currentChain);

    await prevQueue;
    let acquiredLockPath: string | undefined;
    const lockToken = crypto.randomUUID();

    try {
      if (this.ledgerPath) {
        fs.mkdirSync(path.dirname(this.ledgerPath), { recursive: true });
        const candidateLockPath = `${this.ledgerPath}.lock`;
        const deadline = Date.now() + this.lockTimeoutMs;
        let transientPermRetries = 0;

        while (true) {
          let fd: number | undefined;
          try {
            fd = fs.openSync(candidateLockPath, "wx");
            acquiredLockPath = candidateLockPath;
            try {
              fs.writeFileSync(
                fd,
                JSON.stringify({
                  lockToken,
                  pid: process.pid,
                  acquiredAt: new Date().toISOString(),
                }),
                "utf8",
              );
              fs.fsyncSync(fd);
            } finally {
              fs.closeSync(fd);
            }
            break;
          } catch (err) {
            if (acquiredLockPath) {
              throw err;
            }
            const code = (err as NodeJS.ErrnoException)?.code;
            const isWinDeletePending =
              (code === "EPERM" || code === "EACCES") &&
              transientPermRetries < 15 &&
              Date.now() < deadline;
            if (isWinDeletePending) {
              transientPermRetries += 1;
              await delayMs(10 + Math.floor(Math.random() * 10));
              continue;
            }
            if (code !== "EEXIST") {
              throw err;
            }

            if (Date.now() >= deadline) {
              throw new BudgetLockError(
                `BUDGET_LOCK_TIMEOUT: Timed out waiting for ledger lock after ${this.lockTimeoutMs}ms.`,
              );
            }
            await delayMs(10 + Math.floor(Math.random() * 10));
          }
        }
      }

      return await fn();
    } finally {
      if (acquiredLockPath) {
        try {
          const rawLock = fs.readFileSync(acquiredLockPath, "utf8");
          const parsedLock = JSON.parse(rawLock) as { lockToken?: unknown };
          if (parsedLock.lockToken === lockToken) {
            fs.rmSync(acquiredLockPath, { force: true });
          }
        } catch {
          // Never unlink a lock whose ownership cannot be confirmed
        }
      }
      releaseQueue();
      if (pathMutexQueues.get(this.mutexKey) === currentChain) {
        pathMutexQueues.delete(this.mutexKey);
      }
    }
  }

  getState(): Readonly<LedgerState> {
    return this.state;
  }

  async refreshFromDisk(): Promise<Readonly<LedgerState>> {
    return this.withLock(async () => {
      const current = this.loadCurrentState();
      const changed = this.reconcileInterruptedInPlace(current);
      if (changed && this.ledgerPath) {
        await this.writeLedgerAtomic(current);
      }
      this.state = current;
      return this.state;
    });
  }

  async reserve(request: ReserveRequest): Promise<BudgetReservation> {
    if (!isNonNegFinite(request.estimatedNeurons)) {
      throw new Error(
        "INVALID_ESTIMATE: estimatedNeurons must be a finite non-negative number.",
      );
    }
    const minCost = minimumRecordNeurons({
      mode: request.mode,
      width: request.width,
      height: request.height,
      inputImageCount: request.inputImageCount,
    });
    if (round2(request.estimatedNeurons) < minCost) {
      throw new Error(
        `INVALID_ESTIMATE: estimatedNeurons (${request.estimatedNeurons}) cannot be below floor (${minCost}).`,
      );
    }

    return this.withLock(async () => {
      const current = this.loadCurrentState();
      const reconciled = this.reconcileInterruptedInPlace(current);

      if (current.requestsUsed + 1 > current.maxRequests) {
        if (reconciled && this.ledgerPath) {
          await this.writeLedgerAtomic(current);
        }
        this.state = current;
        throw new BudgetExhaustedError(
          `Request cap reached (${current.requestsUsed}/${current.maxRequests}). No HTTP request sent.`,
        );
      }

      const reservedNeurons = round2(request.estimatedNeurons);
      const projected = round2(current.estimatedNeuronsUsed + reservedNeurons);
      if (projected > current.maxNeurons) {
        if (reconciled && this.ledgerPath) {
          await this.writeLedgerAtomic(current);
        }
        this.state = current;
        throw new BudgetExhaustedError(
          `Neuron cap would be exceeded (${projected}/${current.maxNeurons} Neurons). No HTTP request sent.`,
        );
      }

      const reservationId = crypto.randomUUID();
      const timestamp = new Date().toISOString();
      const entry: UsageRecord = {
        reservationId,
        timestamp,
        testId: request.testId,
        mode: request.mode,
        width: request.width,
        height: request.height,
        inputImageCount: request.inputImageCount,
        reservedNeurons,
        estimatedNeurons: reservedNeurons,
        status: "reserved",
        outcome: "pending",
        elapsedMs: 0,
        pid: process.pid,
      };

      current.records.push(entry);
      this.recomputeTotalsInPlace(current);

      await this.writeLedgerAtomic(current);
      this.state = current;

      return {
        reservationId,
        estimatedNeurons: reservedNeurons,
        reservedAt: timestamp,
      };
    });
  }

  async settle(
    reservationId: string,
    settlement: SettleRequest,
  ): Promise<Readonly<LedgerState>> {
    return this.withLock(async () => {
      const current = this.loadCurrentState();
      const target = current.records.find(
        (r) => r.reservationId === reservationId,
      );
      if (!target) {
        throw new BudgetLedgerCorruptError(
          `BUDGET_LEDGER_CORRUPT: Unknown reservationId ${reservationId} during settlement.`,
        );
      }
      if (target.status !== "reserved") {
        throw new BudgetLedgerCorruptError(
          `BUDGET_LEDGER_CORRUPT: Invalid state transition on reservation ${reservationId} (already ${target.status}).`,
        );
      }

      target.status = v2OutcomeToStatus(settlement.outcome);
      target.outcome = settlement.outcome;
      target.settledAt = new Date().toISOString();
      target.elapsedMs = Math.max(0, Math.round(settlement.elapsedMs));
      // Conservative policy (A17): retain 100% of reservedNeurons on ALL dispatched outcomes
      target.estimatedNeurons = target.reservedNeurons;

      this.reconcileInterruptedInPlace(current);
      this.recomputeTotalsInPlace(current);
      await this.writeLedgerAtomic(current);
      this.state = current;
      return this.state;
    });
  }
}

export function openHistoricalPhase0Guard(options: {
  ledgerPath: string;
  allowInitialBootstrap?: boolean;
  maxRequests?: number;
  maxNeurons?: number;
}): Phase0BudgetGuard {
  const maxRequests = options.maxRequests ?? 6;
  const maxNeurons = options.maxNeurons ?? 1000;
  const resolved = path.resolve(options.ledgerPath);

  if (options.allowInitialBootstrap) {
    if (fs.existsSync(resolved) || fs.existsSync(`${resolved}.init`)) {
      throw new BudgetLedgerCorruptError(
        "BUDGET_ALREADY_INITIALIZED: Refusing initial Phase 0 bootstrap because ledger state already exists.",
      );
    }
    return new Phase0BudgetGuard({
      maxRequests,
      maxNeurons,
      ledgerPath: resolved,
      requireExistingLedger: false,
    });
  }

  // Ordinary historical TASK-001 execution: MUST fail closed if ledger is missing
  return new Phase0BudgetGuard({
    maxRequests,
    maxNeurons,
    ledgerPath: resolved,
    requireExistingLedger: true,
  });
}
