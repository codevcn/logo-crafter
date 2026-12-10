import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { fileURLToPath } from "node:url";
import { createApplication, type ExitCode } from "../src/index.js";
import { runCliWithApp } from "../src/cli/commands/register-commands.js";
import { detectMagicRasterFormat } from "../src/image/validation/raster.js";
import { computeInferenceCentiNeurons, centiNeuronsToNeurons } from "../src/quota/estimator.js";
import {
  LIVE_E2E_MAX_CENTINEURONS_PER_RUN,
  LIVE_E2E_MAX_REQUESTS_PER_RUN,
} from "../src/schemas/constants.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(pkgRoot, "../..");
const liveOutDir = path.join(pkgRoot, ".live-out");
const phase0LedgerPath = path.join(
  repoRoot,
  "poc",
  ".out",
  "cloudflare",
  "cloudflare-ledger.json",
);

function sha256(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function runCmdJson(
  app: ReturnType<typeof createApplication>,
  args: string[],
): Promise<{ code: ExitCode; json: Record<string, unknown> }> {
  const chunks: string[] = [];
  const isolatedApp = createApplication({
    stdout: (t) => chunks.push(t),
    stderr: (t) => chunks.push(t),
  });
  // Share same stateDir as `app` implicitly because both resolve canonical OS state dir
  void app;
  const code = await runCliWithApp(["node", "logocrafter", ...args, "--json"], isolatedApp);
  const parsed = JSON.parse(chunks.join("")) as Record<string, unknown>;
  return { code, json: parsed };
}

async function main() {
  if (fs.existsSync(liveOutDir)) {
    fs.rmSync(liveOutDir, { recursive: true, force: true });
  }
  fs.mkdirSync(liveOutDir, { recursive: true });

  const prePhase0LedgerHash = fs.existsSync(phase0LedgerPath)
    ? sha256(fs.readFileSync(phase0LedgerPath))
    : null;

  const app = createApplication();

  // Initialize canonical production store once if first run on this host
  const initSentinelExists = fs.existsSync(app.quotaService.store.paths.initSentinelPath);
  if (!initSentinelExists) {
    const initRes = await runCmdJson(app, ["init", "--daily-limit", "5000"]);
    if (initRes.code !== 0) {
      throw new Error(`Canonical init failed: ${JSON.stringify(initRes)}`);
    }
  }

  // Enforce per-run live E2E safety budget ceiling (<=20 reqs / <=3,000 Neurons)
  const plannedCalls = [
    computeInferenceCentiNeurons(1024, 1024, []), // LIVE-02
    computeInferenceCentiNeurons(512, 512, []), // LIVE-03
    computeInferenceCentiNeurons(768, 768, []) * 2, // LIVE-04 (count=2)
    computeInferenceCentiNeurons(1024, 1024, [{ width: 384, height: 384 }]), // LIVE-05
    computeInferenceCentiNeurons(1024, 1024, [
      { width: 384, height: 384 },
      { width: 384, height: 384 },
    ]), // LIVE-06
  ];
  const plannedTotalRequests = 1 + 1 + 2 + 1 + 1;
  const plannedTotalCentiNeurons = plannedCalls.reduce((a, b) => a + b, 0);
  if (
    plannedTotalRequests > LIVE_E2E_MAX_REQUESTS_PER_RUN ||
    plannedTotalCentiNeurons > LIVE_E2E_MAX_CENTINEURONS_PER_RUN
  ) {
    throw new Error("Planned live-e2e batch exceeds safety cap.");
  }

  const runTag = `live-${Date.now().toString(36)}`;
  const usageBefore = app.quotaService.inspectReadOnly();

  // LIVE-01: doctor --check-auth
  const live01 = await runCmdJson(app, ["doctor", "--check-auth"]);
  if (live01.code !== 0 || !(live01.json.data as { healthy: boolean }).healthy) {
    throw new Error(`LIVE-01 failed: ${JSON.stringify(live01)}`);
  }

  // LIVE-02: Generate 1024x1024
  const live02Path = path.join(liveOutDir, "live02-icon-1024.png");
  const live02 = await runCmdJson(app, [
    "generate",
    "--task-id",
    `${runTag}-gen1`,
    "--round",
    "1",
    "--prompt",
    "minimalist geometric origami fox emblem, cobalt blue and teal gradients, clean flat white background, centered vector mark, no text",
    "--width",
    "1024",
    "--height",
    "1024",
    "--seed",
    "42",
    "--guidance",
    "7",
    "--output",
    live02Path,
  ]);
  if (live02.code !== 0) {
    throw new Error(`LIVE-02 failed: ${JSON.stringify(live02)}`);
  }

  // LIVE-03: Generate non-1024x1024 (512x512)
  const live03Path = path.join(liveOutDir, "live03-badge-512.png");
  const live03 = await runCmdJson(app, [
    "generate",
    "--task-id",
    `${runTag}-gen2`,
    "--round",
    "1",
    "--prompt",
    "minimalist circular compass icon, deep navy and gold, crisp flat white background, centered symbol, no text",
    "--width",
    "512",
    "--height",
    "512",
    "--seed",
    "77",
    "--output",
    live03Path,
  ]);
  if (live03.code !== 0) {
    throw new Error(`LIVE-03 failed: ${JSON.stringify(live03)}`);
  }

  // LIVE-04: Generate multiple concepts (count=2, 768x768)
  const live04Dir = path.join(liveOutDir, "live04-concepts");
  const live04 = await runCmdJson(app, [
    "generate",
    "--task-id",
    `${runTag}-multi`,
    "--round",
    "1",
    "--prompt",
    "modern abstract mountain triangle wave mark, emerald green and slate charcoal, clean white background, no text",
    "--width",
    "768",
    "--height",
    "768",
    "--count",
    "2",
    "--seed",
    "101",
    "--output",
    live04Dir,
  ]);
  if (live04.code !== 0) {
    throw new Error(`LIVE-04 failed: ${JSON.stringify(live04)}`);
  }

  // Downscale local references <= 512x512 cleanly for LIVE-05 & LIVE-06 (offline sharp prep)
  const ref0Path = path.join(liveOutDir, "ref-0-384.png");
  const ref1Path = path.join(liveOutDir, "ref-1-384.png");
  await sharp(live02Path).resize(384, 384).png().toFile(ref0Path);
  await sharp(live03Path).resize(384, 384).png().toFile(ref1Path);

  // LIVE-05: Single-reference edit
  const live05Path = path.join(liveOutDir, "live05-edit-single.png");
  const live05 = await runCmdJson(app, [
    "edit",
    "--task-id",
    `${runTag}-edit1`,
    "--round",
    "1",
    "--input",
    ref0Path,
    "--prompt",
    "keep exact origami fox geometry from reference image, recolor to warm coral orange and deep charcoal on crisp white background, no text",
    "--width",
    "1024",
    "--height",
    "1024",
    "--seed",
    "42",
    "--output",
    live05Path,
  ]);
  if (live05.code !== 0) {
    throw new Error(`LIVE-05 failed: ${JSON.stringify(live05)}`);
  }

  // LIVE-06: Multi-reference edit (2 refs)
  const live06Path = path.join(liveOutDir, "live06-edit-multi.png");
  const live06 = await runCmdJson(app, [
    "edit",
    "--task-id",
    `${runTag}-edit2`,
    "--round",
    "1",
    "--input",
    ref0Path,
    ref1Path,
    "--prompt",
    "combine geometric emblem shapes cleanly in cobalt blue and gold on flat white background, minimalist vector style, no text",
    "--width",
    "1024",
    "--height",
    "1024",
    "--seed",
    "99",
    "--output",
    live06Path,
  ]);
  if (live06.code !== 0) {
    throw new Error(`LIVE-06 failed: ${JSON.stringify(live06)}`);
  }

  // LIVE-07: Inspect generated PNG outputs
  const inspectTargets = [
    live02Path,
    live03Path,
    path.join(live04Dir, "concept-01.png"),
    path.join(live04Dir, "concept-02.png"),
    live05Path,
    live06Path,
  ];
  const inspections = [];
  for (const p of inspectTargets) {
    const raw = fs.readFileSync(p);
    if (detectMagicRasterFormat(raw) !== "png") {
      throw new Error(`Output ${path.basename(p)} is not normalized PNG.`);
    }
    const ins = await runCmdJson(app, ["inspect", "--input", p]);
    if (ins.code !== 0) {
      throw new Error(`LIVE-07 inspect failed on ${path.basename(p)}`);
    }
    inspections.push({
      file: path.relative(pkgRoot, p).replace(/\\/g, "/"),
      sha256: sha256(raw),
      ...(ins.json.data as Record<string, unknown>),
    });
  }

  // LIVE-08: Reconcile production ledger vs dispatched requests
  const quotaAfterRes = await runCmdJson(app, ["quota", "--task-id", `${runTag}-multi`]);
  if (quotaAfterRes.code !== 0) {
    throw new Error(`LIVE-08 quota check failed`);
  }
  const usageAfter = app.quotaService.inspectReadOnly();
  const deltaRequests = usageAfter.usage.requests - usageBefore.usage.requests;
  const expectedDeltaNeurons = centiNeuronsToNeurons(plannedTotalCentiNeurons);
  const actualDeltaNeurons = Number(
    (usageAfter.usage.estimatedUsage - usageBefore.usage.estimatedUsage).toFixed(2),
  );

  if (deltaRequests !== plannedTotalRequests || actualDeltaNeurons !== expectedDeltaNeurons) {
    throw new Error(
      `LIVE-08 reconciliation mismatch: deltaRequests=${deltaRequests} (expected ${plannedTotalRequests}), actualDeltaNeurons=${actualDeltaNeurons} (expected ${expectedDeltaNeurons})`,
    );
  }

  const postPhase0LedgerHash = fs.existsSync(phase0LedgerPath)
    ? sha256(fs.readFileSync(phase0LedgerPath))
    : null;
  if (prePhase0LedgerHash !== postPhase0LedgerHash) {
    throw new Error("Historical Phase 0 ledger hash changed!");
  }

  const report = {
    schemaVersion: 1,
    runTag,
    timestampUtc: new Date().toISOString(),
    live01Doctor: live01.json.data,
    plannedTotalRequests,
    deltaRequests,
    plannedNeurons: expectedDeltaNeurons,
    actualDeltaNeurons,
    usageBefore: usageBefore.usage,
    usageAfter: usageAfter.usage,
    phase0LedgerPreservedSha256: postPhase0LedgerHash,
    outputs: inspections,
  };

  const reportPath = path.join(liveOutDir, "live-e2e-report.json");
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
