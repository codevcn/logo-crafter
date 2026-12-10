import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AppError } from "../errors/codes.js";
import { ensureDirSafe } from "../storage/fs-safe.js";

const pathMutexQueues = new Map<string, Promise<void>>();

export interface LockOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
}

function sleepSyncOrAsync(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Serialize in-process async access AND acquire an OS-level exclusive lock file
 * (`O_EXCL`) verified by a per-acquisition `lockToken`. Never deletes another owner's lock.
 */
export async function withExclusiveLock<T>(
  lockFilePath: string,
  fn: () => Promise<T> | T,
  options?: LockOptions,
): Promise<T> {
  const resolvedLock = path.resolve(lockFilePath);
  const timeoutMs = options?.timeoutMs ?? 5_000;
  const pollMs = options?.pollIntervalMs ?? 25;

  const prior = pathMutexQueues.get(resolvedLock) ?? Promise.resolve();
  let releaseQueue!: () => void;
  const currentChain = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });
  pathMutexQueues.set(resolvedLock, currentChain);

  await prior;
  try {
    ensureDirSafe(path.dirname(resolvedLock));
    const lockToken = crypto.randomUUID();
    const deadline = Date.now() + timeoutMs;
    let acquiredLockPath: string | null = null;

    while (acquiredLockPath === null) {
      let fd: number | undefined;
      try {
        fd = fs.openSync(
          resolvedLock,
          fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
          0o600,
        );
        const payload = JSON.stringify({
          lockToken,
          pid: process.pid,
          createdAt: new Date().toISOString(),
        });
        fs.writeFileSync(fd, payload, "utf8");
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        acquiredLockPath = resolvedLock;
        break;
      } catch (err) {
        if (fd !== undefined) {
          try {
            fs.closeSync(fd);
          } catch {
            // Ignore close failure
          }
          try {
            fs.rmSync(resolvedLock, { force: true });
          } catch {
            // Ignore partial lock cleanup failure
          }
        }
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== "EEXIST") {
          throw new AppError("IO_ERROR", "Unable to create quota lock file.");
        }
        if (Date.now() >= deadline) {
          // Fail closed without deleting another active or stale owner's lock file.
          throw new AppError(
            "BUDGET_LOCK_TIMEOUT",
            "Timed out waiting for authoritative quota ledger lock.",
            { retryable: true },
          );
        }
        await sleepSyncOrAsync(pollMs);
      }
    }

    try {
      return await fn();
    } finally {
      if (acquiredLockPath !== null) {
        try {
          const onDisk = fs.readFileSync(acquiredLockPath, "utf8");
          const parsed = JSON.parse(onDisk) as { lockToken?: unknown };
          if (parsed.lockToken === lockToken) {
            fs.rmSync(acquiredLockPath, { force: true });
          }
        } catch {
          // Ownership could not be re-verified; do not force-delete.
        }
      }
    }
  } finally {
    if (pathMutexQueues.get(resolvedLock) === currentChain) {
      pathMutexQueues.delete(resolvedLock);
    }
    releaseQueue();
  }
}
