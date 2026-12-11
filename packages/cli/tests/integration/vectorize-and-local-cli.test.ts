import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { runCliWithApp } from "../../src/cli/commands/register-commands.js";
import { createApplication } from "../../src/composition-root.js";
import { runVectorizeService } from "../../src/core/services/image-processing-services.js";
import { validateAndInspectStaticSvg } from "../../src/image/svg/validate-svg.js";
import { vectorizeRasterBuffer } from "../../src/image/vectorize/vectorize.js";
import type { HttpTransport } from "../../src/providers/cloudflare/http.js";
import {
  createFlatWhiteLogoPng,
  createNoisyJpegLogo,
  createSolidRaster,
  createThinStrokeLogoPng,
  createTransparentHoleLogoPng,
  measureVectorFidelity,
  renderStaticSvgToPng,
} from "../fixtures/raster-fixtures.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const offlineGuardUrl = pathToFileURL(
  path.resolve(__dirname, "../helpers/offline-network-guard.mjs"),
).href;

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function runCliJson(
  argv: readonly string[],
  deps: Parameters<typeof createApplication>[0] = {},
) {
  let out = "";
  let err = "";
  const app = createApplication({
    ...deps,
    stdout: (s) => {
      out += s;
    },
    stderr: (s) => {
      err += s;
    },
  });
  const code = await runCliWithApp(["node", "logocrafter", ...argv, "--json"], app);
  return { code, stdout: out, stderr: err, json: JSON.parse(out) };
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("TASK-003 Integration Suite: LOCAL, AUTO-REF, VEC, VEC-PROC, FILE, CLI", () => {
  it("LOCAL-01: runs all 5 local commands cleanly with corrupt ledger, no init, no credentials, ambient creds & zero HTTP calls", async () => {
    const dir = makeTempDir("lc-local-indep-");
    const corruptStateDir = path.join(dir, "corrupt-state");
    fs.mkdirSync(corruptStateDir, { recursive: true });
    fs.writeFileSync(path.join(corruptStateDir, "ledger.json.init"), "init", "utf8");
    fs.writeFileSync(path.join(corruptStateDir, "ledger.json"), "{CORRUPT_JSON!", "utf8");

    const inputPng = path.join(dir, "logo.png");
    const bgOut = path.join(dir, "cutout.png");
    const resOut = path.join(dir, "resized.png");
    const palOut = path.join(dir, "tokens.css");
    const svgOut = path.join(dir, "logo.svg");

    fs.writeFileSync(inputPng, await createFlatWhiteLogoPng(256, 256));

    let httpCalled = false;
    const forbiddenTransport: HttpTransport = {
      fetch: async () => {
        httpCalled = true;
        throw new Error("HTTP must never be called by local commands");
      },
    };
    const envWithAmbientCreds = {
      ...process.env,
      CLOUDFLARE_ACCOUNT_ID: ["acct", "amb", "1234567890abcdef"].join("_"),
      CLOUDFLARE_API_TOKEN: ["tok", "amb", "1234567890abcdef"].join("_"),
    };
    const deps = {
      stateDirectory: corruptStateDir,
      transport: forbiddenTransport,
      env: envWithAmbientCreds,
    };

    // doctor separates readiness cleanly even when ledger is corrupt
    const doc = await runCliJson(["doctor"], {
      stateDirectory: corruptStateDir,
      transport: forbiddenTransport,
      env: { ...process.env },
    });
    expect(doc.code).toBe(0);
    expect(doc.json.data.readiness).toEqual({
      localProcessing: true,
      brandKit: true,
      aiInference: false,
    });
    expect(doc.json.data.checks.vectorizers).toEqual({
      imagetracer: { ok: true },
      neplex: { ok: true },
    });

    const inspectRes = await runCliJson(["inspect", "--input", inputPng, "--task-id", "t-local-1"], deps);
    expect(inspectRes.code).toBe(0);
    expect(inspectRes.json.usage).toBeUndefined();

    const rmRes = await runCliJson(
      ["remove-bg", "--input", inputPng, "--output", bgOut, "--task-id", "t-local-1"],
      deps,
    );
    expect(rmRes.code).toBe(0);
    expect(rmRes.json.data.processingApplied).toBe(true);
    expect(rmRes.json.usage).toBeUndefined();

    const rzRes = await runCliJson(
      ["resize", "--input", bgOut, "--output", resOut, "--width", "128", "--height", "128"],
      deps,
    );
    expect(rzRes.code).toBe(0);
    expect(rzRes.json.data.output.width).toBe(128);
    expect(rzRes.json.usage).toBeUndefined();

    const palRes = await runCliJson(
      ["palette", "--input", bgOut, "--max-colors", "4", "--format", "css", "--output", palOut],
      deps,
    );
    expect(palRes.code).toBe(0);
    expect(fs.readFileSync(palOut, "utf8")).toContain("--logo-color-01:");
    expect(palRes.json.usage).toBeUndefined();

    const vecRes = await runCliJson(
      ["vectorize", "--input", bgOut, "--output", svgOut, "--engine", "imagetracer"],
      deps,
    );
    expect(vecRes.code).toBe(0);
    expect(vecRes.json.data.engine).toBe("imagetracer");
    expect(vecRes.json.data.pathCount).toBeGreaterThan(0);
    expect(vecRes.json.usage).toBeUndefined();

    // Corrupt ledger remained untouched and zero HTTP occurred
    expect(fs.readFileSync(path.join(corruptStateDir, "ledger.json"), "utf8")).toBe("{CORRUPT_JSON!");
    expect(fs.existsSync(path.join(corruptStateDir, "ledger.json.lock"))).toBe(false);
    expect(httpCalled).toBe(false);
  }, 45_000);

  it("AUTO-REF-01: enforces opt-in resize semantics, preserves original reference file, computes accurate post-resize quota, and blocks oversize sources", async () => {
    const dir = makeTempDir("lc-autoref-");
    const stateDir = path.join(dir, "state");
    const refLarge = path.join(dir, "ref-1024x768.png");
    const refTooBigDim = path.join(dir, "ref-4096x4096.png");
    const outPng = path.join(dir, "edited.png");

    const refBuf = await createSolidRaster(1024, 768, "png", { r: 24, g: 72, b: 184, alpha: 1 });
    const origRefSha = sha256(refBuf);
    fs.writeFileSync(refLarge, refBuf);
    fs.writeFileSync(
      refTooBigDim,
      await createSolidRaster(4096, 4096, "png", { r: 10, g: 20, b: 30, alpha: 1 }),
    );

    const outValidPng = await createSolidRaster(1024, 1024, "png", { r: 240, g: 90, b: 40, alpha: 1 });
    let capturedMultipartBytes = 0;
    const mockTransport: HttpTransport = {
      fetch: async (_url, init) => {
        if (init?.body instanceof FormData) {
          const entry = init.body.get("input_image_0");
          if (entry && typeof entry === "object" && "arrayBuffer" in entry) {
            const arrBuf = await entry.arrayBuffer();
            const meta = await sharp(Buffer.from(arrBuf)).metadata();
            expect(meta.width).toBe(512);
            expect(meta.height).toBe(384);
            capturedMultipartBytes = arrBuf.byteLength;
          }
        }
        return new Response(
          JSON.stringify({ success: true, result: { image: outValidPng.toString("base64") } }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      },
    };
    const deps = {
      stateDirectory: stateDir,
      transport: mockTransport,
      env: {
        ...process.env,
        CLOUDFLARE_ACCOUNT_ID: ["acct", "ref", "1234567890abcdef"].join("_"),
        CLOUDFLARE_API_TOKEN: ["tok", "ref", "1234567890abcdef"].join("_"),
      },
    };

    await runCliJson(["init", "--daily-limit", "5000"], deps);

    // Without --auto-resize-ref: rejects >512px reference
    const rejected = await runCliJson(
      ["edit", "--task-id", "t-ref", "--input", refLarge, "--prompt", "recolor", "--output", outPng],
      deps,
    );
    expect(rejected.code).toBe(2);
    expect(rejected.json.error.code).toBe("INVALID_INPUT");

    // 4096x4096 = 16,777,216 pixels > 16M cap rejected even with --auto-resize-ref
    const blockedGiant = await runCliJson(
      [
        "edit",
        "--task-id",
        "t-ref",
        "--input",
        refTooBigDim,
        "--prompt",
        "recolor",
        "--auto-resize-ref",
        "--output",
        outPng,
      ],
      deps,
    );
    expect(blockedGiant.code).toBe(2);
    expect(blockedGiant.json.error.code).toBe("INVALID_INPUT");

    // Dry-run reflects resized 512x384 input tile (5.37 Neurons) + 1024x1024 output (104.20) = 109.57
    const dryRes = await runCliJson(
      [
        "edit",
        "--task-id",
        "t-ref",
        "--input",
        refLarge,
        "--prompt",
        "recolor",
        "--auto-resize-ref",
        "--dry-run",
        "--output",
        outPng,
      ],
      deps,
    );
    expect(dryRes.code).toBe(0);
    expect(dryRes.json.data.estimatedBatchNeurons).toBe(109.57);
    expect(dryRes.json.data.autoResizedRefs).toEqual([
      { index: 0, originalWidth: 1024, originalHeight: 768, width: 512, height: 384, format: "png" },
    ]);

    // Real dispatch uses downscaled <=512x512 in-memory buffer and preserves original ref SHA-256 on disk
    const liveRes = await runCliJson(
      [
        "edit",
        "--task-id",
        "t-ref",
        "--input",
        refLarge,
        "--prompt",
        "recolor",
        "--auto-resize-ref",
        "--output",
        outPng,
      ],
      deps,
    );
    expect(liveRes.code).toBe(0);
    expect(capturedMultipartBytes).toBeGreaterThan(0);
    expect(liveRes.json.usage.estimatedUsage).toBe(109.57);
    expect(sha256(fs.readFileSync(refLarge))).toBe(origRefSha);
  }, 30_000);

  it("AUTO-REF-02 (A01/B01): blocks same-reference output overwrite on edit (with/without --auto-resize-ref, aliases, --overwrite, --dry-run) before quota or HTTP", async () => {
    const dir = makeTempDir("lc-edit-same-");
    const stateDir = path.join(dir, "state");
    const refLarge = path.join(dir, "ref-1024x768.png");
    const refNormal = path.join(dir, "ref-512x512.png");

    const largeBuf = await createSolidRaster(1024, 768, "png", { r: 40, g: 90, b: 200, alpha: 1 });
    const normalBuf = await createSolidRaster(512, 512, "png", { r: 20, g: 140, b: 120, alpha: 1 });
    const largeSha = sha256(largeBuf);
    const normalSha = sha256(normalBuf);
    fs.writeFileSync(refLarge, largeBuf);
    fs.writeFileSync(refNormal, normalBuf);

    let httpCalls = 0;
    const trackingTransport: HttpTransport = {
      fetch: async () => {
        httpCalls++;
        throw new Error("HTTP must never run when output matches reference input");
      },
    };
    const deps = {
      stateDirectory: stateDir,
      transport: trackingTransport,
      env: {
        ...process.env,
        CLOUDFLARE_ACCOUNT_ID: ["acct", "same", "1234567890abcdef"].join("_"),
        CLOUDFLARE_API_TOKEN: ["tok", "same", "1234567890abcdef"].join("_"),
      },
    };

    await runCliJson(["init", "--daily-limit", "5000"], deps);

    const relativeAlias = path.relative(process.cwd(), refLarge);
    const blockedCmds: string[][] = [
      ["edit", "--task-id", "t-same", "--input", refLarge, "--prompt", "recolor", "--auto-resize-ref", "--output", refLarge, "--overwrite"],
      ["edit", "--task-id", "t-same", "--input", refLarge, "--prompt", "recolor", "--auto-resize-ref", "--output", relativeAlias, "--overwrite"],
      ["edit", "--task-id", "t-same", "--input", refLarge, "--prompt", "recolor", "--auto-resize-ref", "--output", refLarge, "--overwrite", "--dry-run"],
      ["edit", "--task-id", "t-same", "--input", refNormal, "--prompt", "recolor", "--output", refNormal, "--overwrite"],
    ];

    for (const argv of blockedCmds) {
      const res = await runCliJson(argv, deps);
      expect(res.code).toBe(2);
      expect(res.json.error.code).toBe("INVALID_INPUT");
    }

    const quotaAfter = await runCliJson(["quota"], deps);
    expect(quotaAfter.code).toBe(0);
    expect(quotaAfter.json.usage.requests).toBe(0);
    expect(httpCalls).toBe(0);
    expect(sha256(fs.readFileSync(refLarge))).toBe(largeSha);
    expect(sha256(fs.readFileSync(refNormal))).toBe(normalSha);
  }, 20_000);

  it("VEC-01/VEC-02/VEC-03: validates dual-engine fidelity (IoU >= 0.95, RGB err <= 20/255), transparent hole & chroma retention, and --max-colors parity", async () => {
    const holeLogo = await createTransparentHoleLogoPng(512, 512); // contains #1848B8 ring with center hole AND #FF00FF magenta square!
    const noisyJpeg = await createNoisyJpegLogo(512, 512);

    for (const engine of ["imagetracer", "neplex"] as const) {
      const vecRes = await vectorizeRasterBuffer(holeLogo, { engine, maxColors: 10 });
      expect(vecRes.engine).toBe(engine);
      expect(vecRes.pathCount).toBeGreaterThan(0);
      expect(vecRes.byteSize).toBeLessThanOrEqual(4 * 1024 * 1024);

      const inspected = validateAndInspectStaticSvg(Buffer.from(vecRes.svg, "utf8"));
      expect(inspected.hasEmbeddedRaster).toBe(false);

      // Fidelity target against source PNG
      const fidelity = await measureVectorFidelity(holeLogo, vecRes.svg, 512, 512);
      expect(fidelity.silhouetteIoU).toBeGreaterThanOrEqual(0.95);
      expect(fidelity.meanAbsRgbErrorNormalized).toBeLessThanOrEqual(20 / 255);

      // Verify transparent center hole (256, 256) stays transparent and #FF00FF block (400, 380) is NOT eaten by chroma-key!
      const reraster = await sharp(Buffer.from(vecRes.svg, "utf8"))
        .resize(512, 512)
        .ensureAlpha()
        .raw()
        .toBuffer();
      expect(reraster[(256 * 512 + 256) * 4 + 3]).toBeLessThan(32);
      expect(reraster[(380 * 512 + 400) * 4 + 3]).toBeGreaterThan(220);

      // Enforce --max-colors 3 uniformly across both engines on noisy multi-shade input
      const capped = await vectorizeRasterBuffer(noisyJpeg, { engine, maxColors: 3 });
      expect(capped.colorCount).toBeLessThanOrEqual(3);
    }

    // Oversized raster (>2048px) rejected cleanly before child process
    const tooWidePng = await createSolidRaster(2200, 100, "png", { r: 20, g: 40, b: 60, alpha: 1 });
    await expect(vectorizeRasterBuffer(tooWidePng, { engine: "imagetracer" })).rejects.toThrowError(
      /exceed allowed limits/,
    );

    // Thin wireframe stroke dual-engine fidelity regression (A07 / NEXT-17)
    const thinPng = await createThinStrokeLogoPng(512, 512);
    for (const engine of ["imagetracer", "neplex"] as const) {
      const thinVec = await vectorizeRasterBuffer(thinPng, { engine, maxColors: 6 });
      expect(thinVec.shapeCount).toBeGreaterThan(0);
      const thinFidelity = await measureVectorFidelity(thinPng, thinVec.svg, 512, 512);
      expect(thinFidelity.silhouetteIoU).toBeGreaterThanOrEqual(0.93);
      expect(thinFidelity.meanAbsRgbErrorNormalized).toBeLessThanOrEqual(20 / 255);
    }
  }, 60_000);

  it("VEC-PROC-01: kills hung vectorize worker with TIMEOUT (Exit 5) and fails cleanly on worker crash/overflow without creating partial SVG output", async () => {
    const dir = makeTempDir("lc-vecproc-");
    const inputPng = path.join(dir, "mark.png");
    const svgOut = path.join(dir, "should-not-exist.svg");
    fs.writeFileSync(inputPng, await createFlatWhiteLogoPng(128, 128));

    const hangWorker = path.join(dir, "hang-worker.mjs");
    fs.writeFileSync(
      hangWorker,
      "process.stdin.resume(); setInterval(() => {}, 1000);",
      "utf8",
    );
    let timeoutOut = "";
    const hangApp = createApplication({
      stdout: (s) => {
        timeoutOut += s;
      },
      stderr: () => {},
    });
    const timeoutRes = await runCliWithApp(
      ["node", "logocrafter", "vectorize", "--input", inputPng, "--output", svgOut, "--json"],
      {
        ...hangApp,
        vectorize: () =>
          runVectorizeService(
            { input: inputPng, output: svgOut, engine: "imagetracer", timeoutMs: 150 },
            { workerScriptOverride: hangWorker },
          ),
      },
    );
    expect(timeoutRes).toBe(5);
    expect(JSON.parse(timeoutOut).error.code).toBe("TIMEOUT");
    expect(fs.existsSync(svgOut)).toBe(false);

    const crashWorker = path.join(dir, "crash-worker.mjs");
    fs.writeFileSync(crashWorker, "process.exit(42);", "utf8");
    await expect(
      runVectorizeService(
        { input: inputPng, output: svgOut, engine: "neplex" },
        { workerScriptOverride: crashWorker },
      ),
    ).rejects.toThrowError(/exited/);
    expect(fs.existsSync(svgOut)).toBe(false);

    // Unavailable optional engine must emit INTERNAL_ERROR without silent fallback
    const missingEngineWorker = path.join(dir, "missing-engine-worker.mjs");
    fs.writeFileSync(
      missingEngineWorker,
      `process.stdout.write(JSON.stringify({ ok: false, code: "INTERNAL_ERROR", message: "Requested vectorization engine 'neplex' could not be loaded on this platform." }) + "\\n");`,
      "utf8",
    );
    let missingOut = "";
    const missingApp = createApplication({
      stdout: (s) => {
        missingOut += s;
      },
      stderr: () => {},
    });
    const missingExit = await runCliWithApp(
      ["node", "logocrafter", "vectorize", "--input", inputPng, "--output", svgOut, "--engine", "neplex", "--json"],
      {
        ...missingApp,
        vectorize: () =>
          runVectorizeService(
            { input: inputPng, output: svgOut, engine: "neplex" },
            { workerScriptOverride: missingEngineWorker },
          ),
      },
    );
    expect(missingExit).toBe(1);
    expect(JSON.parse(missingOut).error.code).toBe("INTERNAL_ERROR");
    expect(fs.existsSync(svgOut)).toBe(false);

    const hugeWorker = path.join(dir, "huge-worker.mjs");
    fs.writeFileSync(
      hugeWorker,
      `process.stdout.write("A".repeat(${5 * 1024 * 1024}));`,
      "utf8",
    );
    await expect(
      runVectorizeService(
        { input: inputPng, output: svgOut, engine: "imagetracer" },
        { workerScriptOverride: hugeWorker },
      ),
    ).rejects.toThrowError(/IPC limit/);
    expect(fs.existsSync(svgOut)).toBe(false);
  }, 20_000);

  it("VEC-PROC-02 (A03/B03): fails closed on JSON null, schema violations, exit!=0 with ok:true, signal termination, arbitrary message suppression & invalid SVG geometry", async () => {
    const dir = makeTempDir("lc-vecproc-faults-");
    const inputPng = path.join(dir, "mark.png");
    const svgOut = path.join(dir, "should-not-publish.svg");
    fs.writeFileSync(inputPng, await createFlatWhiteLogoPng(128, 128));

    const validSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><path d="M 10 10 L 100 10 L 100 100 Z" fill="#1848B8"/></svg>`;
    const faultCases: Array<{ name: string; codeText: string }> = [
      { name: "json-null", codeText: `process.stdout.write("null\\n");` },
      { name: "json-array", codeText: `process.stdout.write("[1,2,3]\\n");` },
      {
        name: "bad-duration",
        codeText: `process.stdout.write(JSON.stringify({ ok: true, svg: ${JSON.stringify(validSvg)}, durationMs: -5, warnings: [] }) + "\\n");`,
      },
      {
        name: "bad-warnings",
        codeText: `process.stdout.write(JSON.stringify({ ok: true, svg: ${JSON.stringify(validSvg)}, durationMs: 1, warnings: [123] }) + "\\n");`,
      },
      {
        name: "nonzero-after-success",
        codeText: `process.stdout.write(JSON.stringify({ ok: true, svg: ${JSON.stringify(validSvg)}, durationMs: 1, warnings: [] }) + "\\n", () => process.exit(2));`,
      },
      {
        name: "signal-kill",
        codeText: `process.stdout.write(JSON.stringify({ ok: true, svg: ${JSON.stringify(validSvg)}, durationMs: 1, warnings: [] }) + "\\n", () => process.kill(process.pid, "SIGKILL"));`,
      },
      {
        name: "garbage-svg-d",
        codeText: `process.stdout.write(JSON.stringify({ ok: true, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="garbage" fill="#1848B8"/></svg>', durationMs: 1, warnings: [] }) + "\\n");`,
      },
      {
        name: "moveto-only-m",
        codeText: `process.stdout.write(JSON.stringify({ ok: true, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M 10 10" fill="#1848B8"/></svg>', durationMs: 1, warnings: [] }) + "\\n");`,
      },
      {
        name: "moveto-only-mz",
        codeText: `process.stdout.write(JSON.stringify({ ok: true, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M 10 10 Z" fill="#1848B8"/></svg>', durationMs: 1, warnings: [] }) + "\\n");`,
      },
    ];

    for (const fc of faultCases) {
      const workerFile = path.join(dir, `${fc.name}.mjs`);
      fs.writeFileSync(workerFile, fc.codeText, "utf8");
      await expect(
        runVectorizeService(
          { input: inputPng, output: svgOut, engine: "imagetracer" },
          { workerScriptOverride: workerFile },
        ),
      ).rejects.toThrow();
      expect(fs.existsSync(svgOut)).toBe(false);
    }

    // Secret-like worker diagnostic strings must NOT be echoed into error message
    const leakyWorker = path.join(dir, "leaky-err.mjs");
    fs.writeFileSync(
      leakyWorker,
      `process.stdout.write(JSON.stringify({ ok: false, code: "INTERNAL_ERROR", message: "UNTRUSTED_DIAG_XYZ_987" }) + "\\n", () => process.exit(1));`,
      "utf8",
    );
    let errThrown: unknown;
    try {
      await runVectorizeService(
        { input: inputPng, output: svgOut, engine: "imagetracer" },
        { workerScriptOverride: leakyWorker },
      );
    } catch (e) {
      errThrown = e;
    }
    expect(errThrown).toBeInstanceOf(Error);
    expect((errThrown as Error).message).not.toContain("UNTRUSTED_DIAG_XYZ_987");
    expect(fs.existsSync(svgOut)).toBe(false);
  }, 25_000);

  it("VEC-NET-01 (A06/B06): spawned vectorization worker inherits offline network guard blocking fetch, node:http & node:https", async () => {
    const dir = makeTempDir("lc-vec-net-");
    const probeReport = path.join(dir, "worker-net-probe.json");
    const pngBuf = await createFlatWhiteLogoPng(128, 128);
    const probeWorker = path.join(dir, "net-probe-worker.mjs");
    fs.writeFileSync(
      probeWorker,
      `
import fs from "node:fs";
import httpDefault, { request as httpReqNamed, get as httpGetNamed } from "node:http";
import httpsDefault, { request as httpsReqNamed, get as httpsGetNamed } from "node:https";

async function run() {
  const results = {};
  try {
    await fetch("https://example.invalid/test");
    results.fetch = "ALLOWED";
  } catch (e) {
    results.fetch = e instanceof Error ? e.message : String(e);
  }
  const checks = [
    ["httpDefaultRequest", () => httpDefault.request("http://example.invalid")],
    ["httpDefaultGet", () => httpDefault.get("http://example.invalid")],
    ["httpNamedRequest", () => httpReqNamed("http://example.invalid")],
    ["httpNamedGet", () => httpGetNamed("http://example.invalid")],
    ["httpsDefaultRequest", () => httpsDefault.request("https://example.invalid")],
    ["httpsDefaultGet", () => httpsDefault.get("https://example.invalid")],
    ["httpsNamedRequest", () => httpsReqNamed("https://example.invalid")],
    ["httpsNamedGet", () => httpsGetNamed("https://example.invalid")],
  ];
  for (const [name, fn] of checks) {
    try {
      fn();
      results[name] = "ALLOWED";
    } catch (e) {
      results[name] = e instanceof Error ? e.message : String(e);
    }
  }
  results.guardInstalled = Boolean(globalThis.__logoCrafterOfflineGuardInstalled);
  fs.writeFileSync(${JSON.stringify(probeReport)}, JSON.stringify(results), "utf8");
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><path d="M 10 10 L 60 10 L 60 60 Z" fill="#1848B8"/></svg>';
  process.stdout.write(JSON.stringify({ ok: true, svg, durationMs: 1, warnings: [] }) + "\\n");
}
run();
      `,
      "utf8",
    );

    const res = await vectorizeRasterBuffer(pngBuf, {
      engine: "imagetracer",
      workerScriptOverride: probeWorker,
      workerImportUrls: [offlineGuardUrl],
    });
    expect(res.shapeCount).toBe(1);
    const probe = JSON.parse(fs.readFileSync(probeReport, "utf8")) as Record<string, unknown>;
    expect(probe.guardInstalled).toBe(true);
    for (const k of [
      "fetch",
      "httpDefaultRequest",
      "httpDefaultGet",
      "httpNamedRequest",
      "httpNamedGet",
      "httpsDefaultRequest",
      "httpsDefaultGet",
      "httpsNamedRequest",
      "httpsNamedGet",
    ]) {
      expect(String(probe[k])).toContain("OFFLINE_NETWORK_BLOCKED");
    }
  }, 20_000);

  it("FILE-01: blocks same-file overwrite even with --overwrite, respects FILE_EXISTS without overwrite, and writes zero files under --dry-run", async () => {
    const dir = makeTempDir("lc-file-task003-");
    const inputPng = path.join(dir, "logo.png");
    const pngBuf = await createFlatWhiteLogoPng(128, 128);
    const inputSha = sha256(pngBuf);
    fs.writeFileSync(inputPng, pngBuf);

    // remove-bg / resize same file with --overwrite -> INVALID_INPUT
    const rmSame = await runCliJson(["remove-bg", "--input", inputPng, "--output", inputPng, "--overwrite"]);
    expect(rmSame.code).toBe(2);
    expect(rmSame.json.error.code).toBe("INVALID_INPUT");

    const rzSame = await runCliJson([
      "resize",
      "--input",
      inputPng,
      "--output",
      inputPng,
      "--width",
      "64",
      "--height",
      "64",
      "--overwrite",
    ]);
    expect(rzSame.code).toBe(2);
    expect(rzSame.json.error.code).toBe("INVALID_INPUT");
    expect(sha256(fs.readFileSync(inputPng))).toBe(inputSha);

    // Existing file without --overwrite -> FILE_EXISTS (Exit 2)
    const targetSvg = path.join(dir, "existing.svg");
    fs.writeFileSync(targetSvg, "<svg/>", "utf8");
    const vecExists = await runCliJson(["vectorize", "--input", inputPng, "--output", targetSvg]);
    expect(vecExists.code).toBe(2);
    expect(vecExists.json.error.code).toBe("FILE_EXISTS");

    // Dry-run writes 0 files across all 4 new commands
    const dryRm = path.join(dir, "dry-rm.png");
    const dryRz = path.join(dir, "dry-rz.png");
    const dryPal = path.join(dir, "dry-pal.json");
    const dryVec = path.join(dir, "dry-vec.svg");
    expect((await runCliJson(["remove-bg", "--input", inputPng, "--output", dryRm, "--dry-run"])).code).toBe(0);
    expect(
      (
        await runCliJson([
          "resize",
          "--input",
          inputPng,
          "--output",
          dryRz,
          "--width",
          "64",
          "--height",
          "64",
          "--dry-run",
        ])
      ).code,
    ).toBe(0);
    expect((await runCliJson(["palette", "--input", inputPng, "--output", dryPal, "--dry-run"])).code).toBe(0);
    expect((await runCliJson(["vectorize", "--input", inputPng, "--output", dryVec, "--dry-run"])).code).toBe(0);
    expect(fs.existsSync(dryRm)).toBe(false);
    expect(fs.existsSync(dryRz)).toBe(false);
    expect(fs.existsSync(dryPal)).toBe(false);
    expect(fs.existsSync(dryVec)).toBe(false);

    // LIMIT-01 + CLI-01: oversized SVG (>4 MiB) & vectorize (>8 MiB) rejected cleanly, plus --help --json across new commands
    const hugeSvg = path.join(dir, "huge.svg");
    fs.writeFileSync(hugeSvg, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${" ".repeat(4 * 1024 * 1024 + 64)}<rect width="1" height="1"/></svg>`);
    const hugeSvgRes = await runCliJson(["inspect", "--input", hugeSvg]);
    expect(hugeSvgRes.code).toBe(2);
    expect(hugeSvgRes.json.error.code).toBe("INVALID_INPUT");

    const hugeVecInput = path.join(dir, "huge-input.png");
    const pngHdr = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    fs.writeFileSync(hugeVecInput, Buffer.concat([pngHdr, Buffer.alloc(8 * 1024 * 1024 + 64)]));
    const hugeVecRes = await runCliJson(["vectorize", "--input", hugeVecInput, "--output", dryVec]);
    expect(hugeVecRes.code).toBe(2);
    expect(hugeVecRes.json.error.code).toBe("INVALID_INPUT");

    for (const cmd of ["setup", "remove-bg", "resize", "palette", "vectorize", "favicon", "brand-kit"] as const) {
      const helpRes = await runCliJson([cmd, "--help"]);
      expect(helpRes.code).toBe(0);
      expect(helpRes.json.data.command).toBe(cmd);
      expect(helpRes.json.data.implementedCommands).toHaveLength(14);
    }
  }, 25_000);
});
