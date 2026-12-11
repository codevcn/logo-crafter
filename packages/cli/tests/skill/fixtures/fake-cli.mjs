#!/usr/bin/env node

import { spawn } from "node:child_process";
import fs from "node:fs";
import process from "node:process";

const mode = process.env.FAKE_CLI_MODE ?? "ok";
const cmd = process.argv[2] ?? "";
const wantsJson = process.argv.includes("--json");
const hasCheckAuth = process.argv.includes("--check-auth");

if (process.env.FAKE_MARKER_FILE) {
  fs.writeFileSync(process.env.FAKE_MARKER_FILE, `EXECUTED:${cmd}\n`, "utf8");
}

if (process.env.FAKE_CLI_LOG_FILE) {
  const hasAnyNodeOptions = Object.keys(process.env).some((k) => k.toUpperCase() === "NODE_OPTIONS");
  fs.appendFileSync(
    process.env.FAKE_CLI_LOG_FILE,
    JSON.stringify({ argv: process.argv.slice(2), envHasNodeOptions: hasAnyNodeOptions }) + "\n",
    "utf8",
  );
}

if (hasCheckAuth) {
  process.stderr.write("FORBIDDEN_CHECK_AUTH_CALLED\n");
  process.exit(9);
}

if (mode === "stall") {
  setInterval(() => {}, 1000);
} else if (mode === "stall-sigterm-ignore-descendant") {
  process.on("SIGTERM", () => {});
  const desc = spawn(
    process.execPath,
    ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
    { stdio: "inherit", windowsHide: true },
  );
  if (process.env.FAKE_DESC_PID_FILE && desc.pid) {
    fs.writeFileSync(process.env.FAKE_DESC_PID_FILE, String(desc.pid), "utf8");
  }
  setInterval(() => {}, 1000);
} else if (mode === "descendant-oversized-stdout") {
  const desc = spawn(
    process.execPath,
    ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
    { stdio: "inherit", windowsHide: true },
  );
  if (process.env.FAKE_DESC_PID_FILE && desc.pid) {
    fs.writeFileSync(process.env.FAKE_DESC_PID_FILE, String(desc.pid), "utf8");
  }
  process.stdout.on("error", () => {});
  process.stdout.write("A".repeat(1_200_000), () => setTimeout(() => process.exit(0), 5_000));
} else if (mode === "bad-utf8") {
  process.stdout.write(Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
  process.exit(0);
} else if (mode === "oversized-stdout") {
  process.stdout.on("error", () => {});
  process.stdout.write("A".repeat(1_200_000), () => setTimeout(() => process.exit(0), 5_000));
} else if (mode === "oversized-stdout-fast-exit") {
  process.stdout.on("error", () => process.exit(0));
  process.stdout.write("A".repeat(1_200_000), () => process.exit(0));
} else if (mode === "oversized-stderr") {
  process.stderr.on("error", () => {});
  process.stderr.write("E".repeat(300_000), () => setTimeout(() => process.exit(0), 5_000));
} else if (mode === "non-json") {
  process.stdout.write("NOT A JSON RESPONSE\n");
  process.exit(0);
} else if (mode === "two-json") {
  process.stdout.write('{"schemaVersion":1,"success":true,"command":"capabilities","data":{}}\n{"schemaVersion":1,"success":true,"command":"capabilities","data":{}}\n');
  process.exit(0);
} else if (mode === "bad-schema") {
  process.stdout.write(JSON.stringify({ schemaVersion: 999, success: true, command: cmd, data: {} }) + "\n");
  process.exit(0);
} else if (mode === "wrong-cmd") {
  process.stdout.write(JSON.stringify({ schemaVersion: 1, success: true, command: "wrong", data: {} }) + "\n");
  process.exit(0);
} else if (mode === "exit0-success-false") {
  process.stdout.write(JSON.stringify({ schemaVersion: 1, success: false, command: cmd, error: { code: "INVALID_INPUT", message: "bad", retryable: false } }) + "\n");
  process.exit(0);
} else if (mode === "nonzero-no-envelope") {
  process.stderr.write("RAW CRASH\n");
  process.exit(7);
} else if (mode === "secret-echo" || mode === "secret-echo-ai-fail") {
  const synthSecret = process.env.FAKE_SYNTH_SECRET ?? "";
  if (cmd === "capabilities") {
    process.stdout.write(
      JSON.stringify({
        schemaVersion: 1,
        success: true,
        command: "capabilities",
        data: {
          version: "0.2.1",
          nodeRequired: ">=22.12.0",
          provider: "cloudflare",
          implementedCommands: [
            "init", "setup", "doctor", "capabilities", "quota", "inspect",
            "generate", "edit", "remove-bg", "resize", "palette",
            "vectorize", "favicon", "brand-kit",
          ],
          secretEchoTest: synthSecret,
        },
        warnings: [`leaked=${synthSecret}`],
      }) + "\n",
    );
    process.exit(0);
  }
  if (mode === "secret-echo-ai-fail" && cmd === "doctor") {
    process.stderr.write(`doctor stderr leak=${synthSecret}\n`);
    process.stdout.write(
      JSON.stringify({
        schemaVersion: 1,
        success: true,
        command: "doctor",
        data: {
          healthy: false,
          readiness: { localProcessing: true, brandKit: true, aiInference: false },
          checks: {
            vectorizers: { imagetracer: { ok: true }, neplex: { ok: true } },
            brandKit: { fonts: { ok: true }, pdf: { ok: true }, zip: { ok: true } },
            credentials: { ok: false, errorCode: synthSecret },
            ledger: { initialized: false, ok: true, errorCode: synthSecret },
          },
        },
        warnings: [synthSecret],
      }) + "\n",
    );
    process.exit(0);
  }
  process.stderr.write(`stderr leak=${synthSecret}\n`);
  process.stdout.write(
    JSON.stringify({
      schemaVersion: 1,
      success: false,
      command: cmd,
      error: {
        code: "MISSING_CREDENTIALS",
        message: `Secret leaked here: ${synthSecret}`,
        retryable: false,
      },
    }) + "\n",
  );
  process.exit(3);
} else {
  const impl = [
    "init", "setup", "doctor", "capabilities", "quota", "inspect",
    "generate", "edit", "remove-bg", "resize", "palette",
    "vectorize", "favicon", "brand-kit",
  ];

  if (cmd === "capabilities" && wantsJson) {
    const versionStr =
      mode === "version-suffix-secret"
        ? `0.2.1-${process.env.FAKE_SYNTH_SECRET ?? "SYNTHETICSECRET"}`
        : "0.2.1";
    const reportedImpl =
      mode === "missing-cmd"
        ? impl.slice(0, 5)
        : mode === "legacy-13-cmd"
          ? impl.filter((c) => c !== "setup")
          : impl;
    process.stdout.write(
      JSON.stringify({
        schemaVersion: 1,
        success: true,
        command: "capabilities",
        data: {
          version: versionStr,
          nodeRequired: mode === "bad-node-req" ? ">=99.0.0" : ">=22.12.0",
          provider: "cloudflare",
          implementedCommands: reportedImpl,
        },
      }) + "\n",
    );
    process.exit(0);
  }

  if (cmd === "doctor" && wantsJson) {
    const scenario = mode;
    const localProcessing = scenario !== "local-broken";
    const neplexOk = scenario !== "missing-neplex";
    const zipOk = scenario !== "missing-zip" && scenario !== "missing-fonts";
    const fontsOk = scenario !== "missing-fonts" && scenario !== "doctor-contradictory-brandkit";
    const pdfOk = scenario !== "missing-fonts";
    const brandKitOk =
      scenario === "doctor-missing-brandkit-checks" || scenario === "doctor-contradictory-brandkit"
        ? true
        : localProcessing && fontsOk && pdfOk && zipOk;

    let healthy = false;
    let aiInference = false;
    let credsOk = false;
    let ledgerInit = false;
    let ledgerOk = true;

    if (scenario === "healthy-uninitialized") {
      healthy = true;
      aiInference = true;
      credsOk = true;
      ledgerInit = false;
      ledgerOk = true;
    } else if (scenario === "local-only-creds-corrupt") {
      healthy = false;
      aiInference = false;
      credsOk = false;
      ledgerInit = true;
      ledgerOk = false;
    } else if (
      scenario === "ai-ready" ||
      scenario === "missing-neplex" ||
      scenario === "missing-zip" ||
      scenario === "missing-fonts" ||
      scenario === "doctor-missing-brandkit-checks" ||
      scenario === "doctor-contradictory-brandkit" ||
      scenario === "quota-array-usage" ||
      scenario === "quota-empty-usage" ||
      scenario === "quota-bad-numeric" ||
      scenario === "quota-nonnull-provider"
    ) {
      healthy = true;
      aiInference = true;
      credsOk = true;
      ledgerInit = true;
      ledgerOk = true;
    }

    const checks = {
      vectorizers: {
        imagetracer: { ok: localProcessing },
        neplex: { ok: neplexOk },
      },
      credentials: { ok: credsOk },
      ledger: { initialized: ledgerInit, ok: ledgerOk },
    };
    if (scenario !== "doctor-missing-brandkit-checks") {
      checks.brandKit = {
        fonts: { ok: fontsOk },
        pdf: { ok: pdfOk },
        zip: { ok: zipOk },
      };
    }

    process.stdout.write(
      JSON.stringify({
        schemaVersion: 1,
        success: true,
        command: "doctor",
        data: {
          healthy,
          readiness: {
            localProcessing,
            brandKit: brandKitOk,
            aiInference,
          },
          checks,
        },
      }) + "\n",
    );
    process.exit(0);
  }

  if (cmd === "quota" && wantsJson) {
    if (mode === "quota-fail") {
      process.stdout.write(
        JSON.stringify({
          schemaVersion: 1,
          success: false,
          command: "quota",
          error: { code: "BUDGET_LEDGER_CORRUPT", message: "corrupt", retryable: false },
        }) + "\n",
      );
      process.exit(4);
    }
    let usage = {
      utcDate: "2026-12-10",
      requests: 0,
      estimatedUsage: 0,
      localTrackedUsage: 0,
      providerReportedUsage: null,
      dailyLimit: 5000,
    };
    if (mode === "quota-array-usage") {
      usage = [];
    } else if (mode === "quota-empty-usage") {
      usage = {};
    } else if (mode === "quota-bad-numeric") {
      usage = { ...usage, requests: "0", dailyLimit: -5 };
    } else if (mode === "quota-nonnull-provider") {
      usage = { ...usage, providerReportedUsage: 123 };
    }
    process.stdout.write(
      JSON.stringify({
        schemaVersion: 1,
        success: true,
        command: "quota",
        data: { usage },
      }) + "\n",
    );
    process.exit(0);
  }

  process.exit(2);
}
