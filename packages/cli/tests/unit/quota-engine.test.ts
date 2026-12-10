import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/errors/codes.js";
import { computeInferenceCentiNeurons } from "../../src/quota/estimator.js";
import { parseAndValidateLedger } from "../../src/quota/ledger-schema.js";
import { withExclusiveLock } from "../../src/quota/lock-manager.js";
import { QuotaService, type Clock } from "../../src/quota/quota-service.js";
import {
  DEFAULT_DAILY_LIMIT_CENTINEURONS,
  MAX_NEURONS_PER_REQUEST_CENTINEURONS,
  MAX_SEED,
} from "../../src/schemas/constants.js";
import { GenerateCommandInputSchema } from "../../src/schemas/contracts.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFixedClock(iso: string): Clock & { setIso(nextIso: string): void } {
  let current = iso;
  return {
    now: () => new Date(current),
    setIso: (nextIso: string) => {
      current = nextIso;
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Stage 3 Unit Tests: INIT, QUOTA, LOCK, CRASH", () => {
  it("INIT-01: one-time init, concurrent init serialization, partial init & missing ledger fail-closed", async () => {
    const stateDir = makeTempDir("lc-init-");
    const clock = makeFixedClock("2026-12-08T10:00:00.000Z");
    const svc = new QuotaService(stateDir, { clock });

    const dry = await svc.init({ dailyLimitNeurons: 5000, dryRun: true });
    expect(dry.initialized).toBe(false);
    expect(fs.existsSync(svc.store.paths.ledgerPath)).toBe(false);

    // Concurrent init: exactly 1 succeeds, 2 reject with ALREADY_INITIALIZED
    const results = await Promise.allSettled([
      svc.init({ dailyLimitNeurons: 5000, dryRun: false }),
      svc.init({ dailyLimitNeurons: 5000, dryRun: false }),
      svc.init({ dailyLimitNeurons: 4000, dryRun: false }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(2);
    for (const r of rejected) {
      expect(((r as PromiseRejectedResult).reason as AppError).code).toBe("ALREADY_INITIALIZED");
    }

    // Repeated init also fails
    await expect(svc.init({ dailyLimitNeurons: 1000, dryRun: false })).rejects.toMatchObject({
      code: "ALREADY_INITIALIZED",
    });

    // Missing ledger after .init sentinel -> MUST fail closed (R29)
    fs.rmSync(svc.store.paths.ledgerPath);
    expect(() => svc.inspectReadOnly()).toThrowError(/missing or uninitialized/);
    await expect(svc.init({ dailyLimitNeurons: 5000, dryRun: false })).rejects.toMatchObject({
      code: "ALREADY_INITIALIZED",
    });

    // Partial init state (.init written, no ledger) in fresh dir behaves identically
    const partialDir = makeTempDir("lc-partial-");
    const partialSvc = new QuotaService(partialDir, { clock });
    fs.writeFileSync(
      partialSvc.store.paths.initSentinelPath,
      JSON.stringify({ schemaVersion: 2, initializedAt: "2026-12-08T00:00:00.000Z" }),
    );
    expect(() => partialSvc.inspectReadOnly()).toThrowError(/missing or uninitialized/);
  });

  it("QUOTA-01: integer centiNeurons, four-tier caps, --count 3, UTC rollover & expired reservation abort", async () => {
    expect(computeInferenceCentiNeurons(1024, 1024, [])).toBe(10_420);
    expect(computeInferenceCentiNeurons(1024, 1024, [{ width: 512, height: 512 }])).toBe(10_957);
    expect(
      computeInferenceCentiNeurons(1920, 1920, [
        { width: 512, height: 512 },
        { width: 512, height: 512 },
        { width: 512, height: 512 },
        { width: 512, height: 512 },
      ]),
    ).toBe(MAX_NEURONS_PER_REQUEST_CENTINEURONS);

    const stateDir = makeTempDir("lc-quota-");
    const clock = makeFixedClock("2026-12-08T23:59:00.000Z");
    const svc = new QuotaService(stateDir, { clock });
    await svc.init({ dailyLimitNeurons: 5000, dryRun: false });

    // Round 1 with count=3 consumes all 3 slots in Round 1
    const r1 = await svc.reserveBatch({
      taskId: "task-brand-01",
      round: 1,
      kind: "generate",
      width: 1024,
      height: 1024,
      references: [],
      count: 3,
    });
    expect(r1.reservationIds).toHaveLength(3);

    // 4th request in round 1 fails Tier 2 (maxRequestsPerRound=3)
    await expect(
      svc.reserveBatch({
        taskId: "task-brand-01",
        round: 1,
        kind: "generate",
        width: 1024,
        height: 1024,
        references: [],
        count: 1,
      }),
    ).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" });

    for (const id of r1.reservationIds) {
      await svc.settle(id, "success");
    }

    // Cross UTC midnight (R21): daily bucket resets, taskId stays at 3/9!
    clock.setIso("2026-12-09T00:05:00.000Z");
    const afterMidnight = svc.inspectReadOnly("task-brand-01");
    expect(afterMidnight.usage.utcDate).toBe("2026-12-09");
    expect(afterMidnight.usage.requests).toBe(0);
    expect(afterMidnight.usage.estimatedUsage).toBe(0);
    expect(afterMidnight.taskUsage?.requests).toBe(3);

    // Exhaust rounds 2 and 3 -> round 4 or 10th task request blocked across UTC days!
    const r2 = await svc.reserveBatch({
      taskId: "task-brand-01",
      round: 2,
      kind: "generate",
      width: 1024,
      height: 1024,
      references: [],
      count: 3,
    });
    for (const id of r2.reservationIds) await svc.settle(id, "api_error");

    const r3 = await svc.reserveBatch({
      taskId: "task-brand-01",
      round: 3,
      kind: "generate",
      width: 1024,
      height: 1024,
      references: [],
      count: 3,
    });
    for (const id of r3.reservationIds) await svc.settle(id, "timeout");

    // Task now has 9/9 cumulative requests across UTC rollover
    await expect(
      svc.reserveBatch({
        taskId: "task-brand-01",
        round: 3,
        kind: "generate",
        width: 1024,
        height: 1024,
        references: [],
        count: 1,
      }),
    ).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" });

    // Expired UTC reservation cannot dispatch after midnight
    const preMidnight = await svc.reserveBatch({
      taskId: "task-brand-02",
      round: 1,
      kind: "generate",
      width: 512,
      height: 512,
      references: [],
      count: 1,
    });
    clock.setIso("2026-12-10T00:00:01.000Z");
    await expect(
      svc.assertDispatchableForCurrentUtcDay(preMidnight.reservationIds[0]!),
    ).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" });
  });

  it("CRASH-01 & SCHEMA-01: recovers dead PID conservatively and rejects tampering / rejected_no_charge", async () => {
    const stateDir = makeTempDir("lc-crash-");
    const clock = makeFixedClock("2026-12-08T12:00:00.000Z");
    let simulateDead = false;
    const svc = new QuotaService(stateDir, {
      clock,
      isPidAlive: () => !simulateDead,
    });
    await svc.init({ dailyLimitNeurons: 5000, dryRun: false });

    const r = await svc.reserveBatch({
      taskId: "task-crash",
      round: 1,
      kind: "generate",
      width: 1024,
      height: 1024,
      references: [],
      count: 1,
    });
    expect(svc.inspectReadOnly("task-crash").pendingReservations).toBe(1);

    // Next reservation when PID is dead transitions dangling reservation -> crashed_unresolved (100% kept)
    simulateDead = true;
    const r2 = await svc.reserveBatch({
      taskId: "task-crash",
      round: 1,
      kind: "generate",
      width: 1024,
      height: 1024,
      references: [],
      count: 1,
    });
    await svc.settle(r2.reservationIds[0]!, "post_write_error");

    const ledger = svc.store.readValidatedSync();
    expect(ledger.records[0]?.status).toBe("crashed_unresolved");
    expect(ledger.records[0]?.chargedCentiNeurons).toBe(10_420);
    expect(ledger.records[1]?.status).toBe("settled_post_write_error");
    expect(ledger.records[1]?.chargedCentiNeurons).toBe(10_420);
    expect(svc.inspectReadOnly("task-crash").usage.estimatedUsage).toBe(208.4);

    // Double settlement fails closed
    await expect(svc.settle(r.reservationIds[0]!, "success")).rejects.toMatchObject({
      code: "BUDGET_LEDGER_CORRUPT",
    });

    // Tampered zero-charge settled record or legacy rejected_no_charge fails parseAndValidateLedger
    const tampered = structuredClone(ledger) as unknown as Record<string, unknown>;
    (tampered.records as Array<Record<string, unknown>>)[0]!.chargedCentiNeurons = 0;
    expect(() => parseAndValidateLedger(JSON.stringify(tampered))).toThrowError(
      /conservative full-reservation/,
    );

    const legacy = structuredClone(ledger) as unknown as Record<string, unknown>;
    (legacy.records as Array<Record<string, unknown>>)[0]!.outcome = "rejected_no_charge";
    expect(() => parseAndValidateLedger(JSON.stringify(legacy))).toThrowError(
      /failed schema validation/,
    );
  });

  it("ADMIN-01 & LOCK-01: validates external admin override <=10,000 and preserves owner lock on waiter timeout", async () => {
    const stateDir = makeTempDir("lc-lock-");
    const clock = makeFixedClock("2026-12-08T12:00:00.000Z");
    const svc = new QuotaService(stateDir, { clock });
    await svc.init({ dailyLimitNeurons: 5000, dryRun: false });

    const cfgPath = path.join(stateDir, "config.json");
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ schemaVersion: 1, adminDailyLimitNeurons: 10000 }),
    );
    expect(svc.inspectReadOnly().usage.dailyLimit).toBe(10_000);
    expect(svc.inspectReadOnly().limitSource).toBe("admin-config");

    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ schemaVersion: 1, adminDailyLimitNeurons: 10001 }),
    );
    expect(() => svc.inspectReadOnly()).toThrowError(/ceiling validation/);
    fs.rmSync(cfgPath);

    // Stale/owner lock untouched when timed-out waiter hits BUDGET_LOCK_TIMEOUT
    fs.writeFileSync(
      svc.store.paths.lockPath,
      JSON.stringify({ lockToken: "owner-token-1", pid: process.pid, createdAt: "2026-12-08T00:00:00Z" }),
    );
    await expect(
      withExclusiveLock(svc.store.paths.lockPath, () => "never", { timeoutMs: 80, pollIntervalMs: 20 }),
    ).rejects.toMatchObject({ code: "BUDGET_LOCK_TIMEOUT" });
    expect(JSON.parse(fs.readFileSync(svc.store.paths.lockPath, "utf8")).lockToken).toBe(
      "owner-token-1",
    );
    fs.rmSync(svc.store.paths.lockPath);
  });

  it("A09/SEED-01: validates derived batch seed + count - 1 <= MAX_SEED before reservation", () => {
    const base = {
      taskId: "task-seed-01",
      round: 1,
      prompt: "prism mark",
      width: 1024,
      height: 1024,
      output: "out.png",
    };

    expect(GenerateCommandInputSchema.safeParse({ ...base, seed: 0, count: 1 }).success).toBe(true);
    expect(
      GenerateCommandInputSchema.safeParse({ ...base, seed: MAX_SEED, count: 1 }).success,
    ).toBe(true);
    expect(
      GenerateCommandInputSchema.safeParse({
        ...base,
        output: "dir",
        seed: MAX_SEED - 1,
        count: 2,
      }).success,
    ).toBe(true);
    expect(
      GenerateCommandInputSchema.safeParse({ ...base, output: "dir", seed: MAX_SEED, count: 2 })
        .success,
    ).toBe(false);
    expect(
      GenerateCommandInputSchema.safeParse({ ...base, output: "dir", seed: MAX_SEED, count: 3 })
        .success,
    ).toBe(false);
  });
});

// Keep reference used cleanly
void DEFAULT_DAILY_LIMIT_CENTINEURONS;
