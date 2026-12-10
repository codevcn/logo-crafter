import fs from "node:fs";
import path from "node:path";
import { AppError } from "../errors/codes.js";
import { atomicWriteFileSync, ensureDirSafe } from "../storage/fs-safe.js";
import {
  createInitialLedger,
  parseAndValidateLedger,
  type AuthoritativeLedger,
} from "./ledger-schema.js";
import { withExclusiveLock, type LockOptions } from "./lock-manager.js";

export interface StorePaths {
  stateDir: string;
  ledgerPath: string;
  initSentinelPath: string;
  lockPath: string;
}

export function resolveStorePaths(stateDir: string): StorePaths {
  const resolved = path.resolve(stateDir);
  return {
    stateDir: resolved,
    ledgerPath: path.join(resolved, "ledger.json"),
    initSentinelPath: path.join(resolved, "ledger.json.init"),
    lockPath: path.join(resolved, "ledger.json.lock"),
  };
}

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export interface LedgerStoreOptions {
  lockOptions?: LockOptions;
  isPidAlive?: (pid: number) => boolean;
}

/**
 * Persistence boundary for the single authoritative ledger (`ledger.json` + `.init` + `.lock`).
 */
export class LedgerStore {
  readonly paths: StorePaths;
  private readonly lockOptions?: LockOptions;
  readonly isPidAlive: (pid: number) => boolean;

  constructor(stateDirectory: string, options?: LedgerStoreOptions) {
    this.paths = resolveStorePaths(stateDirectory);
    this.lockOptions = options?.lockOptions;
    this.isPidAlive = options?.isPidAlive ?? defaultIsPidAlive;
  }

  /**
   * One-time store bootstrap. Writes `.init` sentinel with `O_EXCL` first so
   * concurrent or partial init can never silently reset an existing installation.
   */
  async initializeOneTime(
    dailyLimitCentiNeurons: number,
    nowIso: string,
    dryRun: boolean,
  ): Promise<{ ledger: AuthoritativeLedger; created: boolean }> {
    const preLedgerExists = fs.existsSync(this.paths.ledgerPath);
    const preSentinelExists = fs.existsSync(this.paths.initSentinelPath);
    if (preLedgerExists || preSentinelExists) {
      throw new AppError(
        "ALREADY_INITIALIZED",
        "Logo Crafter store is already initialized. Re-initialization is not permitted.",
      );
    }

    const preview = createInitialLedger(dailyLimitCentiNeurons, nowIso);
    if (dryRun) {
      return { ledger: preview, created: false };
    }

    return withExclusiveLock(
      this.paths.lockPath,
      () => {
        if (fs.existsSync(this.paths.ledgerPath) || fs.existsSync(this.paths.initSentinelPath)) {
          throw new AppError(
            "ALREADY_INITIALIZED",
            "Logo Crafter store is already initialized. Re-initialization is not permitted.",
          );
        }

        ensureDirSafe(this.paths.stateDir);

        let sentinelFd: number | undefined;
        try {
          sentinelFd = fs.openSync(
            this.paths.initSentinelPath,
            fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
            0o600,
          );
          fs.writeFileSync(
            sentinelFd,
            JSON.stringify({ schemaVersion: 2, initializedAt: nowIso }),
            "utf8",
          );
          fs.fsyncSync(sentinelFd);
          fs.closeSync(sentinelFd);
          sentinelFd = undefined;
        } catch (err) {
          if (sentinelFd !== undefined) {
            try {
              fs.closeSync(sentinelFd);
            } catch {
              // Ignore secondary close failure
            }
          }
          if ((err as NodeJS.ErrnoException)?.code === "EEXIST") {
            throw new AppError(
              "ALREADY_INITIALIZED",
              "Logo Crafter store is already initialized.",
            );
          }
          throw new AppError("IO_ERROR", "Failed to write store initialization sentinel.");
        }

        atomicWriteFileSync(this.paths.ledgerPath, JSON.stringify(preview, null, 2) + "\n", 0o600);
        return { ledger: preview, created: true };
      },
      this.lockOptions,
    );
  }

  /**
   * Read and validate authoritative ledger read-only. Never creates a missing store.
   */
  readValidatedSync(): AuthoritativeLedger {
    const sentinelExists = fs.existsSync(this.paths.initSentinelPath);
    const ledgerExists = fs.existsSync(this.paths.ledgerPath);

    if (!sentinelExists || !ledgerExists) {
      throw new AppError(
        "BUDGET_LEDGER_CORRUPT",
        "Authoritative quota ledger is missing or uninitialized. Run `logocrafter init` once on a fresh installation.",
      );
    }

    let rawText: string;
    try {
      rawText = fs.readFileSync(this.paths.ledgerPath, "utf8");
    } catch {
      throw new AppError("BUDGET_LEDGER_CORRUPT", "Authoritative quota ledger cannot be read.");
    }

    return parseAndValidateLedger(rawText);
  }

  /**
   * Execute an atomic read-modify-write transaction over the single authoritative ledger.
   */
  async mutateLocked<R>(
    mutator: (ledger: AuthoritativeLedger) => { nextLedger: AuthoritativeLedger; result: R },
  ): Promise<R> {
    return withExclusiveLock(
      this.paths.lockPath,
      () => {
        const current = this.readValidatedSync();
        const { nextLedger, result } = mutator(current);
        const serialized = JSON.stringify(nextLedger, null, 2) + "\n";
        // Re-validate before persisting to enforce all semantic invariants symmetrically.
        parseAndValidateLedger(serialized);
        if (nextLedger !== current) {
          atomicWriteFileSync(this.paths.ledgerPath, serialized, 0o600);
        }
        return result;
      },
      this.lockOptions,
    );
  }
}
