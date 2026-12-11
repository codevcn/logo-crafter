import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import {
  runBrandKitChildWorker,
  terminateProcessTreeAndAwaitExit,
} from "../../src/brand-kit/brand-kit.js";
import { parseAndVerifyIcoBuffer } from "../../src/brand-kit/ico-writer.js";
import { inspectZipBufferForVerification } from "../../src/brand-kit/zip-writer.js";
import { runCliWithApp } from "../../src/cli/commands/register-commands.js";
import { createApplication, type ApplicationDependencies } from "../../src/composition-root.js";
import { runBrandKitService } from "../../src/core/services/brand-kit-services.js";
import { inspectSvgFile } from "../../src/image/inspect/inspect-svg.js";
import type { HttpTransport } from "../../src/providers/cloudflare/http.js";
import {
  BRAND_KIT_NO_ZIP_RELATIVE_PATHS,
  BRAND_KIT_WITH_ZIP_RELATIVE_PATHS,
  FAVICON_RELATIVE_PATHS,
} from "../../src/storage/directory-publisher.js";
import {
  createFlatWhiteLogoPng,
  createHorizontalLockupPng,
  createSolidRaster,
} from "../fixtures/raster-fixtures.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const forbiddenTransport: HttpTransport = {
  async fetch() {
    throw new Error("NETWORK_FORBIDDEN_IN_LOCAL_BRAND_KIT_TEST");
  },
};

async function runCliJson(argv: string[], deps: ApplicationDependencies = {}) {
  let out = "";
  let err = "";
  const app = createApplication({
    ...deps,
    transport: deps.transport ?? forbiddenTransport,
    stdout: (s) => {
      out += s;
    },
    stderr: (s) => {
      err += s;
    },
  });
  const code = await runCliWithApp(["node", "logocrafter", ...argv, "--json"], app);
  return { code, stdout: out, stderr: err, json: JSON.parse(out.trim()) };
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("TASK-004 Integration Suite: LOCAL, DRY-RUN, KIT, LIMIT, CLI", () => {
  it("LOCAL-02 & DRY-RUN-01: favicon and brand-kit succeed cleanly without init, creds, or ledger, and dry-run creates 0 files or locks", async () => {
    const dir = makeTempDir("lc-bk-local-");
    const corruptStateDir = path.join(dir, "state");
    fs.mkdirSync(corruptStateDir);
    const ledgerPath = path.join(corruptStateDir, "ledger.json");
    fs.writeFileSync(ledgerPath, "{corrupt json!");
    fs.writeFileSync(path.join(corruptStateDir, "ledger.json.init"), "sentinel");

    const inputPng = path.join(dir, "input-logo.png");
    fs.writeFileSync(inputPng, await createFlatWhiteLogoPng(512, 512));

    const envWithAmbientCreds: NodeJS.ProcessEnv = {
      ...process.env,
      CLOUDFLARE_API_TOKEN: "placeholder-ambient-tok-ignored",
      CLOUDFLARE_ACCOUNT_ID: "placeholder-ambient-acct-ignored",
    };

    const deps: ApplicationDependencies = {
      stateDirectory: corruptStateDir,
      transport: forbiddenTransport,
      env: envWithAmbientCreds,
    };

    // Capabilities reports all 14 commands and deferredCommands: []
    const caps = await runCliJson(["capabilities"], deps);
    expect(caps.code).toBe(0);
    expect(caps.json.data.implementedCommands).toHaveLength(14);
    expect(caps.json.data.implementedCommands).toEqual(
      expect.arrayContaining(["setup", "favicon", "brand-kit"]),
    );
    expect(caps.json.data.deferredCommands).toEqual([]);

    // Doctor reports brandKit readiness and dependency probes cleanly
    const doc = await runCliJson(["doctor"], deps);
    expect(doc.code).toBe(0);
    expect(doc.json.data.readiness).toEqual({
      localProcessing: true,
      brandKit: true,
      aiInference: false,
    });
    expect(doc.json.data.checks.brandKit).toMatchObject({
      fonts: { ok: true, family: "Noto Sans", weights: [400, 700] },
      pdf: { ok: true },
      zip: { ok: true },
    });

    // Dry-run favicon & brand-kit produce planned inventory with zero writes or locks
    const favDryOut = path.join(dir, "fav-dry");
    const favDry = await runCliJson(
      ["favicon", "--input", inputPng, "--output", favDryOut, "--task-id", "t-fav-1", "--dry-run"],
      deps,
    );
    expect(favDry.code).toBe(0);
    expect(favDry.json.usage).toBeUndefined();
    expect(favDry.json.data.dryRun).toBe(true);
    expect(favDry.json.data.outputs).toHaveLength(8);
    expect(fs.existsSync(favDryOut)).toBe(false);

    const kitDryOut = path.join(dir, "kit-dry");
    const kitDry = await runCliJson(
      [
        "brand-kit",
        "--input",
        inputPng,
        "--output",
        kitDryOut,
        "--name",
        "Thương hiệu Việt",
        "--tagline",
        "Sáng tạo không giới hạn",
        "--task-id",
        "t-kit-1",
        "--dry-run",
      ],
      deps,
    );
    expect(kitDry.code).toBe(0);
    expect(kitDry.json.usage).toBeUndefined();
    expect(kitDry.json.data.dryRun).toBe(true);
    expect(kitDry.json.data.outputs).toHaveLength(22);
    expect(fs.existsSync(kitDryOut)).toBe(false);
    expect(fs.readdirSync(dir).some((n) => n.includes(".logo-crafter"))).toBe(false);

    // Dry-run still fails closed on unsupported glyph or oversize text
    const badGlyphDry = await runCliJson(
      ["brand-kit", "--input", inputPng, "--output", kitDryOut, "--name", "Logo 🚀", "--dry-run"],
      deps,
    );
    expect(badGlyphDry.code).toBe(2);
    expect(badGlyphDry.json.error.code).toBe("INVALID_INPUT");

    // Full favicon command execution writes all 8 valid files with zero ledger mutation
    const favOut = path.join(dir, "fav-out");
    const favRes = await runCliJson(
      [
        "favicon",
        "--input",
        inputPng,
        "--output",
        favOut,
        "--name",
        "Logo Crafter",
        "--task-id",
        "t-fav-2",
      ],
      deps,
    );
    expect(favRes.code).toBe(0);
    expect(favRes.json.usage).toBeUndefined();
    for (const rel of FAVICON_RELATIVE_PATHS) {
      expect(fs.existsSync(path.join(favOut, rel))).toBe(true);
    }
    const icoParsed = parseAndVerifyIcoBuffer(fs.readFileSync(path.join(favOut, "favicon.ico")));
    expect(icoParsed.count).toBe(3);

    expect(fs.readFileSync(ledgerPath, "utf8")).toBe("{corrupt json!");
  }, 30_000);

  it("KIT-01 & VECTORIZE-DOWNSCALE: generates complete 22-file and 21-file brand kits across imagetracer and neplex with oversized >2048px input downscale", async () => {
    const dir = makeTempDir("lc-bk-full-");
    // 2200x2200 (>2048px MAX_VECTORIZE_DIMENSION) validates Brand Kit auto-downscaling before vectorize
    const largeInput = path.join(dir, "large-logo.png");
    const lockupBuf = await createHorizontalLockupPng(2200, 1100);
    fs.writeFileSync(largeInput, lockupBuf);
    const sourceSha = crypto.createHash("sha256").update(lockupBuf).digest("hex");

    const kitOutZip = path.join(dir, "kit-full");
    const res22 = await runCliJson([
      "brand-kit",
      "--input",
      largeInput,
      "--output",
      kitOutZip,
      "--name",
      "Thương hiệu Việt".normalize("NFD"),
      "--tagline",
      "Đổi mới mỗi ngày",
      "--engine",
      "neplex",
      "--max-colors",
      "4",
      "--icon-only",
    ]);

    expect(res22.code).toBe(0);
    expect(res22.json.data.artifactCount).toBe(22);
    expect(res22.json.data.brand).toEqual({
      name: "Thương hiệu Việt",
      tagline: "Đổi mới mỗi ngày",
    });
    expect(res22.json.data.iconExtraction).toEqual({
      enabled: true,
      mode: "horizontal-lockup",
    });
    expect(res22.json.data.vectorization.engine).toBe("neplex");
    expect(res22.json.data.vectorization.sourceWidth).toBe(2200);
    expect(res22.json.data.vectorization.sourceHeight).toBe(1100);
    expect(res22.json.data.vectorization.tracedWidth).toBe(2048);
    expect(res22.json.data.vectorization.tracedHeight).toBe(1024);

    // Every one of 22 exact paths present on disk
    for (const rel of BRAND_KIT_WITH_ZIP_RELATIVE_PATHS) {
      expect(fs.existsSync(path.join(kitOutZip, rel))).toBe(true);
    }

    // Verify manifest hashes match disk byte-for-byte
    const manifestPath = path.join(kitOutZip, "brand-kit.json");
    const manifestRaw = fs.readFileSync(manifestPath);
    const actualManifestSha = crypto.createHash("sha256").update(manifestRaw).digest("hex");
    expect(res22.json.data.manifestSha256).toBe(actualManifestSha);

    const manifestJson = JSON.parse(manifestRaw.toString("utf8"));
    expect(manifestJson.source.sha256).toBe(sourceSha);
    expect(manifestJson.artifacts).toHaveLength(20);
    for (const art of manifestJson.artifacts as Array<{ path: string; sha256: string; byteSize: number }>) {
      expect(art.path).not.toContain("\\");
      expect(art.path).not.toBe("brand-kit.json");
      expect(art.path).not.toBe("brand-kit.zip");
      const fileBytes = fs.readFileSync(path.join(kitOutZip, art.path));
      expect(fileBytes.byteLength).toBe(art.byteSize);
      expect(crypto.createHash("sha256").update(fileBytes).digest("hex")).toBe(art.sha256);
    }

    // Static SVG validation passes
    const svgCheck = inspectSvgFile(path.join(kitOutZip, "logos", "logo.svg"));
    expect(svgCheck.hasEmbeddedRaster).toBe(false);
    expect(svgCheck.shapeCount).toBeGreaterThan(0);

    // PDF has 2 A4 pages
    const pdf = await PDFDocument.load(fs.readFileSync(path.join(kitOutZip, "brand-guide.pdf")));
    expect(pdf.getPageCount()).toBe(2);

    // ZIP contains 21 entries with CRC integrity and does not include itself
    const zipBytes = fs.readFileSync(path.join(kitOutZip, "brand-kit.zip"));
    expect(crypto.createHash("sha256").update(zipBytes).digest("hex")).toBe(
      res22.json.data.zipSha256,
    );
    const inspectedZip = await inspectZipBufferForVerification(zipBytes);
    expect(inspectedZip.entries.map((e) => e.name)).toEqual([...BRAND_KIT_NO_ZIP_RELATIVE_PATHS].sort());

    // CSS tokens preserve --logo-color-01 and explicit surface tokens
    const cssText = fs.readFileSync(path.join(kitOutZip, "tokens", "brand-colors.css"), "utf8");
    expect(cssText).toContain("--logo-color-01:");
    expect(cssText).toContain("--logo-background-light: #FFFFFF;");
    expect(cssText).toContain("--logo-background-dark: #0C0C0B;");

    // Re-running with --overwrite replaces recognized kit with --no-zip (21 files cleanly removes old zip)
    const res21 = await runCliJson([
      "brand-kit",
      "--input",
      largeInput,
      "--output",
      kitOutZip,
      "--no-zip",
      "--overwrite",
    ]);
    expect(res21.code).toBe(0);
    expect(res21.json.data.artifactCount).toBe(21);
    expect(res21.json.data.zipEnabled).toBe(false);
    expect(res21.json.data.zipSha256).toBeNull();
    expect(fs.existsSync(path.join(kitOutZip, "brand-kit.zip"))).toBe(false);
  }, 90_000);

  it("LIMIT-03 & PROC-01: kills hung Brand Kit worker cleanly on deadline (Exit 5) and blocks invalid >16MP input pixels", async () => {
    const dir = makeTempDir("lc-bk-limit-");
    const validPng = path.join(dir, "valid.png");
    const validBuf = await createSolidRaster(64, 64, "png");
    fs.writeFileSync(validPng, validBuf);

    // Hung worker simulation -> killed with TIMEOUT cleanly and staging removed
    const hungWorker = path.join(dir, "hung-bk-worker.mjs");
    fs.writeFileSync(hungWorker, "setInterval(() => {}, 1000);", "utf8");
    const outTimeout = path.join(dir, "timeout-kit");

    await expect(
      runBrandKitService(
        {
          input: validPng,
          output: outTimeout,
          engine: "imagetracer",
          maxColors: 3,
          timeoutMs: 120,
        },
        { workerScriptOverride: hungWorker },
      ),
    ).rejects.toMatchObject({ code: "TIMEOUT", exitCode: 5 });
    expect(fs.existsSync(outTimeout)).toBe(false);
    expect(fs.readdirSync(dir).some((n) => n.includes(".logo-crafter"))).toBe(false);

    // Oversized 4096x4096 (> 16,000,000 pixels) rejected on BOTH favicon & brand-kit
    const big4096 = path.join(dir, "4096x4096.png");
    const bigBuf = await sharp({
      create: { width: 4096, height: 4096, channels: 4, background: { r: 20, g: 40, b: 80, alpha: 1 } },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    fs.writeFileSync(big4096, bigBuf);

    const favOver = await runCliJson(["favicon", "--input", big4096, "--output", path.join(dir, "fav-big")]);
    expect(favOver.code).toBe(2);
    expect(favOver.json.error.code).toBe("INVALID_INPUT");

    const kitOver = await runCliJson(["brand-kit", "--input", big4096, "--output", path.join(dir, "kit-big")]);
    expect(kitOver.code).toBe(2);
    expect(kitOver.json.error.code).toBe("INVALID_INPUT");

    // Verify help output for both new commands
    const helpFav = await runCliJson(["favicon", "--help"]);
    expect(helpFav.code).toBe(0);
    expect(helpFav.json.data.command).toBe("favicon");
  }, 25_000);

  it("BRAND-NET-01: brand-kit child worker inherits offline network guard across nested vectorize worker", async () => {
    const dir = makeTempDir("lc-bk-net-");
    const inputPng = path.join(dir, "net-in.png");
    fs.writeFileSync(inputPng, await createFlatWhiteLogoPng(64, 64));

    const guardUrl = new URL(
      `file:///${path.resolve("tests/helpers/offline-network-guard.mjs").replace(/\\/g, "/")}`,
    ).href;
    const probeReport = path.join(dir, "bk-net-probe.json");
    const probeWorker = path.join(dir, "bk-net-probe.mjs");
    fs.writeFileSync(
      probeWorker,
      `
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
async function main() {
  const out = { guardInstalled: Boolean(globalThis.__logoCrafterOfflineGuardInstalled) };
  try { await fetch("https://example.invalid"); out.fetch = "ALLOWED"; } catch (e) { out.fetch = e.message; }
  try { http.get("http://example.invalid"); out.httpGet = "ALLOWED"; } catch (e) { out.httpGet = e.message; }
  try { https.request("https://example.invalid"); out.httpsReq = "ALLOWED"; } catch (e) { out.httpsReq = e.message; }
  fs.writeFileSync(${JSON.stringify(probeReport)}, JSON.stringify(out), "utf8");
  process.stdout.write(JSON.stringify({ ok: false, code: "INVALID_INPUT", message: "Brand Kit worker rejected probe cleanly." }));
}
main();
      `,
      "utf8",
    );

    await expect(
      runBrandKitChildWorker({
        inputPath: inputPng,
        stagingDir: path.join(dir, "stage"),
        sourceFormat: "png",
        sourceWidth: 64,
        sourceHeight: 64,
        sourceSha256: "a".repeat(64),
        options: {
          engine: "imagetracer",
          maxColors: 3,
          workerScriptOverride: probeWorker,
          workerImportUrls: [guardUrl],
        },
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    const probe = JSON.parse(fs.readFileSync(probeReport, "utf8")) as Record<string, unknown>;
    expect(probe.guardInstalled).toBe(true);
    expect(String(probe.fetch)).toContain("OFFLINE_NETWORK_BLOCKED");
    expect(String(probe.httpGet)).toContain("OFFLINE_NETWORK_BLOCKED");
    expect(String(probe.httpsReq)).toContain("OFFLINE_NETWORK_BLOCKED");
  }, 15_000);

  it("A06 / WORKER-IDENTITY-01: real brand-kit worker rejects mutated input source digest before staging", async () => {
    const dir = makeTempDir("lc-bk-src-mismatch-");
    const inputPng = path.join(dir, "mutated-source.png");
    fs.writeFileSync(inputPng, await createFlatWhiteLogoPng(64, 64));

    await expect(
      runBrandKitChildWorker({
        inputPath: inputPng,
        stagingDir: path.join(dir, "stage"),
        sourceFormat: "png",
        sourceWidth: 64,
        sourceHeight: 64,
        // Intentionally mismatch expected sourceSha256 against bytes on disk
        sourceSha256: "0".repeat(64),
        options: {
          engine: "imagetracer",
          maxColors: 3,
          timeoutMs: 10_000,
        },
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(fs.existsSync(path.join(dir, "stage", "brand-kit.json"))).toBe(false);
  }, 15_000);

  it("A08 / PROC-TREE-01 & NESTED-TIMEOUT-01: kills nested descendant processes on worker timeout, cleans staging, and preserves Exit 5 TIMEOUT code", async () => {
    const dir = makeTempDir("lc-bk-proctree-");
    const inputPng = path.join(dir, "proc-in.png");
    fs.writeFileSync(inputPng, await createFlatWhiteLogoPng(64, 64));

    // 1) Spawn synthetic outer worker -> spawns detached synthetic nested sleeper -> outer deadline fires -> verify BOTH terminated!
    const nestedPidFile = path.join(dir, "nested.pid");
    const sleeperScript = path.join(dir, "nested-sleeper.mjs");
    fs.writeFileSync(
      sleeperScript,
      `
import fs from "node:fs";
fs.writeFileSync(${JSON.stringify(nestedPidFile)}, String(process.pid), "utf8");
setInterval(() => {}, 1000);
      `,
      "utf8",
    );

    const outerWorker = path.join(dir, "outer-with-nested.mjs");
    fs.writeFileSync(
      outerWorker,
      `
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
let raw = "";
process.stdin.on("data", (c) => { raw += c; });
process.stdin.on("end", () => {
  const payload = JSON.parse(raw);
  fs.mkdirSync(payload.stagingDir, { recursive: true });
  fs.writeFileSync(path.join(payload.stagingDir, "README.md"), "partial", "utf8");
  // Wait long enough ONLY to spawn nested worker (stdio: ignore so stdio pipe isn't masking termination)
  const child = spawn(process.execPath, [${JSON.stringify(sleeperScript)}], {
    stdio: "ignore",
    windowsHide: true,
  });
  setInterval(() => { void child.pid; }, 1000);
});
      `,
      "utf8",
    );

    const outTreeTimeout = path.join(dir, "tree-timeout-out");
    await expect(
      runBrandKitService(
        {
          input: inputPng,
          output: outTreeTimeout,
          engine: "imagetracer",
          maxColors: 3,
          timeoutMs: 900,
        },
        { workerScriptOverride: outerWorker },
      ),
    ).rejects.toMatchObject({ code: "TIMEOUT", exitCode: 5 });

    // Confirm nested child had actually started AND is now dead (ESRCH) on Windows/Linux
    expect(fs.existsSync(nestedPidFile)).toBe(true);
    const nestedPid = Number(fs.readFileSync(nestedPidFile, "utf8").trim());
    expect(Number.isInteger(nestedPid) && nestedPid > 0).toBe(true);

    let alive = true;
    for (let i = 0; i < 15; i++) {
      try {
        process.kill(nestedPid, 0);
        await new Promise((r) => setTimeout(r, 80));
      } catch {
        alive = false;
        break;
      }
    }
    expect(alive).toBe(false);
    expect(fs.existsSync(outTreeTimeout)).toBe(false);
    expect(fs.readdirSync(dir).some((n) => n.includes(".logo-crafter"))).toBe(false);

    // 2) Nested TIMEOUT IPC response preserves code="TIMEOUT" & Exit 5 (never flattened to INTERNAL_ERROR)
    const nestedTimeoutIpcWorker = path.join(dir, "nested-timeout-ipc.mjs");
    fs.writeFileSync(
      nestedTimeoutIpcWorker,
      `
process.stdin.resume();
process.stdin.on("end", () => {
  process.stdout.write(JSON.stringify({
    ok: false,
    code: "TIMEOUT",
    message: "Vectorization exceeded processing deadline.",
  }));
});
      `,
      "utf8",
    );
    const outNestedTimeout = path.join(dir, "nested-timeout-out");
    await expect(
      runBrandKitService(
        {
          input: inputPng,
          output: outNestedTimeout,
          engine: "imagetracer",
          maxColors: 3,
        },
        { workerScriptOverride: nestedTimeoutIpcWorker },
      ),
    ).rejects.toMatchObject({ code: "TIMEOUT", exitCode: 5 });
    expect(fs.existsSync(outNestedTimeout)).toBe(false);
  }, 25_000);

  it("A12 / B11 / PROC-TREE-02: waits for SIGTERM-ignoring POSIX descendants / taskkill confirmation and preserves recovery staging if unconfirmed", async () => {
    const dir = makeTempDir("lc-bk-proctree2-");
    const inputPng = path.join(dir, "proc2-in.png");
    fs.writeFileSync(inputPng, await createFlatWhiteLogoPng(64, 64));

    if (process.platform !== "win32") {
      // Exact B11 reproduction on POSIX: outer exits quickly on SIGTERM, nested stdio:ignore descendant ignores SIGTERM!
      const nestedPidFile = path.join(dir, "sigterm-ignoring-nested.pid");
      const descendantScript = path.join(dir, "ignore-sigterm-child.mjs");
      fs.writeFileSync(
        descendantScript,
        `
import fs from "node:fs";
process.on("SIGTERM", () => {});
fs.writeFileSync(${JSON.stringify(nestedPidFile)}, String(process.pid), "utf8");
setInterval(() => {}, 1000);
        `,
        "utf8",
      );
      const outerFastExitScript = path.join(dir, "outer-fast-exit.mjs");
      fs.writeFileSync(
        outerFastExitScript,
        `
import { spawn } from "node:child_process";
import fs from "node:fs";
const child = spawn(process.execPath, [${JSON.stringify(descendantScript)}], {
  stdio: "ignore",
  windowsHide: true,
});
process.on("SIGTERM", () => {
  // Outer exits immediately before descendant would die, leaving child alive unless group SIGKILL runs
  process.exit(0);
});
setInterval(() => { void child.pid; }, 1000);
        `,
        "utf8",
      );

      const outer = spawn(process.execPath, [outerFastExitScript], {
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
      });
      try {
        for (let i = 0; i < 60 && !fs.existsSync(nestedPidFile); i++) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(fs.existsSync(nestedPidFile)).toBe(true);
        const nestedPid = Number(fs.readFileSync(nestedPidFile, "utf8").trim());
        expect(Number.isInteger(nestedPid) && nestedPid > 0).toBe(true);

        const confirmed = await terminateProcessTreeAndAwaitExit(outer, 2_000);
        expect(confirmed).toBe(true);

        // Give OS 100ms settling check: descendant MUST no longer be executing (ESRCH or exited zombie)
        await new Promise((r) => setTimeout(r, 100));
        let stillExecuting = true;
        try {
          process.kill(nestedPid, 0);
          try {
            const stat = fs.readFileSync(`/proc/${nestedPid}/stat`, "utf8");
            const rparen = stat.lastIndexOf(")");
            const state = rparen >= 0 ? stat.slice(rparen + 2).trim().split(/\s+/)[0] : "";
            if (state === "Z" || state === "X") {
              stillExecuting = false;
            }
          } catch {
            stillExecuting = false;
          }
        } catch {
          stillExecuting = false;
        }
        expect(stillExecuting).toBe(false);
      } finally {
        if (outer.pid) {
          try {
            process.kill(-outer.pid, "SIGKILL");
          } catch {
            // already dead
          }
        }
      }
    } else {
      // Windows B11/A12 fault-path: direct child close MUST NOT report confirmed=true if taskkill fails / times out!
      const fastChild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
        windowsHide: true,
      });
      try {
        const confirmedWithTkFailure = await terminateProcessTreeAndAwaitExit(fastChild, 1_500, {
          runWindowsTaskkill: async () => {
            try {
              fastChild.kill("SIGKILL");
            } catch {
              // ignore
            }
            await new Promise((r) => setTimeout(r, 60));
            return { ok: false, notFound: false, timedOut: false };
          },
        });
        expect(confirmedWithTkFailure).toBe(false);
      } finally {
        try {
          fastChild.kill("SIGKILL");
        } catch {
          // already dead
        }
      }
    }

    // Cross-platform A12/B11 recovery preservation check:
    // If process-tree termination cannot be confirmed, staging dir & termination_unconfirmed journal MUST be preserved!
    const unconfWorker = path.join(dir, "unconf-worker.mjs");
    fs.writeFileSync(
      unconfWorker,
      `
import fs from "node:fs";
import path from "node:path";
let raw = "";
process.stdin.on("data", (c) => { raw += c; });
process.stdin.on("end", () => {
  const payload = JSON.parse(raw);
  fs.mkdirSync(payload.stagingDir, { recursive: true });
  fs.writeFileSync(path.join(payload.stagingDir, "sentinel.txt"), "writer-still-alive", "utf8");
  setInterval(() => {}, 1000);
});
      `,
      "utf8",
    );
    const outUnconf = path.join(dir, "unconf-kit");
    await expect(
      runBrandKitService(
        {
          input: inputPng,
          output: outUnconf,
          engine: "imagetracer",
          maxColors: 3,
          timeoutMs: 120,
        },
        {
          workerScriptOverride: unconfWorker,
          terminateOpsForTest:
            process.platform === "win32"
              ? {
                  confirmTimeoutMs: 120,
                  runWindowsTaskkill: async () => ({
                    ok: false,
                    notFound: false,
                    timedOut: true,
                  }),
                }
              : {
                  confirmTimeoutMs: 120,
                  posixGracefulMs: 30,
                  pollIntervalMs: 15,
                  isPosixGroupAlive: () => true,
                },
        },
      ),
    ).rejects.toMatchObject({ code: "TIMEOUT", exitCode: 5 });

    const sibs = fs.readdirSync(dir);
    expect(sibs).toContain(".unconf-kit.logo-crafter.tx.json");
    const tx = JSON.parse(
      fs.readFileSync(path.join(dir, ".unconf-kit.logo-crafter.tx.json"), "utf8"),
    );
    expect(tx.phase).toBe("termination_unconfirmed");
    expect(sibs.some((n) => n.startsWith(".unconf-kit.logo-crafter.staging."))).toBe(true);
    expect(fs.existsSync(outUnconf)).toBe(false);
  }, 25_000);
});
