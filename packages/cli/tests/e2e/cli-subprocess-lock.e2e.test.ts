import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createFlatWhiteLogoPng, createSolidRaster } from "../fixtures/raster-fixtures.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "../..");
const distEntry = path.join(pkgRoot, "dist", "index.js");
const isolatedRunnerPath = path.join(pkgRoot, "tests", "helpers", "isolated-cli-runner.ts");
const offlineGuardUrl = pathToFileURL(
  path.join(pkgRoot, "tests", "helpers", "offline-network-guard.mjs"),
).href;
const failBrandDepsUrl = pathToFileURL(
  path.join(pkgRoot, "tests", "helpers", "fail-brand-deps.mjs"),
).href;

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function spawnNodeCaptured(
  nodeArgs: string[],
  envOverrides: NodeJS.ProcessEnv = {},
  onStdoutChunk?: (chunk: string) => void,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, nodeArgs, {
      cwd: pkgRoot,
      env: { ...process.env, ...envOverrides },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      const text = d.toString("utf8");
      stdout += text;
      onStdoutChunk?.(text);
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function runCompiledSubprocess(
  args: string[],
  envOverrides: NodeJS.ProcessEnv = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return spawnNodeCaptured(["--import", offlineGuardUrl, distEntry, ...args], envOverrides);
}

function runIsolatedSubprocess(
  stateDir: string,
  args: string[],
  envOverrides: NodeJS.ProcessEnv = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return spawnNodeCaptured(
    ["--import", offlineGuardUrl, "--import", "tsx", isolatedRunnerPath, "--state-dir", stateDir, "--", ...args],
    envOverrides,
  );
}

function runIsolatedSubprocessWithStdin(
  stateDir: string,
  args: string[],
  stdinText: string,
  envOverrides: NodeJS.ProcessEnv = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", offlineGuardUrl, "--import", "tsx", isolatedRunnerPath, "--state-dir", stateDir, "--", ...args],
      {
        cwd: pkgRoot,
        env: { ...process.env, ...envOverrides },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(stdinText, "utf8");
  });
}

function runInlineTsxWorker(
  scriptCode: string,
  onStdoutChunk?: (chunk: string) => void,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return spawnNodeCaptured(
    [
      "--import",
      offlineGuardUrl,
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      scriptCode,
    ],
    {},
    onStdoutChunk,
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Stage 5 & 6 Subprocess E2E Tests: Compiled CLI Binary, Canonical State Immunity & OS Lock Contention", () => {
  it("CLI-BIN-CONTRACT-01: runs compiled dist/index.js under offline network guard without mutating canonical state", async () => {
    expect(fs.existsSync(distEntry)).toBe(true);

    const unicodeAssetDir = path.join(makeTempDir("lc-bin-assets-"), "Logo Thử Nghiệm");
    fs.mkdirSync(unicodeAssetDir, { recursive: true });
    const imgPath = path.join(unicodeAssetDir, "ảnh mẫu.png");
    fs.writeFileSync(imgPath, await createSolidRaster(384, 256, "png"));

    const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
    const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");
    const noCredEnv: NodeJS.ProcessEnv = {
      [acctKey]: "",
      [tokKey]: "",
      LOGO_CRAFTER_CLOUDFLARE_ACCOUNT_ID: "",
      LOGO_CRAFTER_CLOUDFLARE_API_TOKEN: "",
      LOGO_CRAFTER_CREDENTIALS_FILE: "",
    };

    const helpRes = await runCompiledSubprocess(["--help"], noCredEnv);
    expect(helpRes.code).toBe(0);
    expect(helpRes.stdout).toContain("logocrafter");

    const helpJsonRes = await runCompiledSubprocess(["--help", "--json"], noCredEnv);
    expect(helpJsonRes.code).toBe(0);
    expect(helpJsonRes.stderr).toBe("");
    expect(JSON.parse(helpJsonRes.stdout).success).toBe(true);

    const verJsonRes = await runCompiledSubprocess(["--version", "--json"], noCredEnv);
    expect(verJsonRes.code).toBe(0);
    expect(verJsonRes.stderr).toBe("");
    expect(JSON.parse(verJsonRes.stdout).success).toBe(true);
    expect(JSON.parse(verJsonRes.stdout).data.version).toBe("0.4.0");

    const subHelpJson = await runCompiledSubprocess(["generate", "--help", "--json"], noCredEnv);
    expect(subHelpJson.code).toBe(0);
    expect(subHelpJson.stderr).toBe("");
    expect(JSON.parse(subHelpJson.stdout).success).toBe(true);

    const badCmd = await runCompiledSubprocess(["secret-unknown-tok-xyz", "--json"], noCredEnv);
    expect(badCmd.code).toBe(2);
    expect(badCmd.stderr).toBe("");
    const badJson = JSON.parse(badCmd.stdout);
    expect(badJson.success).toBe(false);
    expect(badJson.command).toBe("unknown-command");
    expect(badJson.error.code).toBe("INVALID_INPUT");
    expect(badCmd.stdout).not.toContain("secret-unknown-tok-xyz");

    const capsRes = await runCompiledSubprocess(["capabilities", "--json"], noCredEnv);
    expect(capsRes.code).toBe(0);
    const caps = JSON.parse(capsRes.stdout);
    expect(caps.data.implementedCommands).toEqual([
      "init",
      "setup",
      "doctor",
      "capabilities",
      "quota",
      "inspect",
      "generate",
      "edit",
      "remove-bg",
      "resize",
      "palette",
      "vectorize",
      "favicon",
      "brand-kit",
    ]);
    expect(caps.data.deferredCommands).toEqual([]);

    const inspectRes = await runCompiledSubprocess(["inspect", "--input", imgPath, "--json"], noCredEnv);
    expect(inspectRes.code).toBe(0);
    const inspectJson = JSON.parse(inspectRes.stdout);
    expect(inspectJson.data).toMatchObject({
      format: "png",
      width: 384,
      height: 256,
      channels: 4,
      hasAlpha: true,
    });

    const netBlockedDoctor = await runCompiledSubprocess(["doctor", "--check-auth", "--json"], {
      ...noCredEnv,
      [acctKey]: ["acct", "e2e", "1234567890abcdef"].join("_"),
      [tokKey]: ["tok", "e2e", "1234567890abcdef"].join("_"),
    });
    expect(netBlockedDoctor.code).toBe(5);
    expect(netBlockedDoctor.stderr).toBe("");
    expect(JSON.parse(netBlockedDoctor.stdout).error.code).toBe("NETWORK_ERROR");

    // Verify nested test env (generate in isolated state dir with ambient synthetic creds) ALSO blocks real network & preserves conservative quota
    const guardOutFile = path.join(unicodeAssetDir, "should-not-exist.png");
    const guardStateDir = makeTempDir("lc-e2e-netblock-");
    const guardInit = await runIsolatedSubprocess(
      guardStateDir,
      ["init", "--daily-limit", "5000", "--json"],
      noCredEnv,
    );
    expect(guardInit.code).toBe(0);
    const guardGen = await runIsolatedSubprocess(
      guardStateDir,
      [
        "generate",
        "--task-id",
        "t-net-01",
        "--round",
        "1",
        "--prompt",
        "network blocked test",
        "--output",
        guardOutFile,
        "--json",
      ],
      {
        ...noCredEnv,
        [acctKey]: ["acct", "e2e", "1234567890abcdef"].join("_"),
        [tokKey]: ["tok", "e2e", "1234567890abcdef"].join("_"),
      },
    );
    expect(guardGen.code).toBe(5);
    expect(JSON.parse(guardGen.stdout).error.code).toBe("NETWORK_ERROR");
    expect(fs.existsSync(guardOutFile)).toBe(false);
  }, 45_000);

  it("CLI-CANONICAL-ENV-IMMUNITY-01: resolveCanonicalStateDir in compiled dist/ stays identical under mutated env vars", async () => {
    const pathsModuleUrl = new URL(
      `file:///${path.join(pkgRoot, "dist", "config", "paths.js").replace(/\\/g, "/")}`,
    ).href;
    const probeCode = `import { resolveCanonicalStateDir } from ${JSON.stringify(pathsModuleUrl)}; console.log(resolveCanonicalStateDir());`;

    const resA = await spawnNodeCaptured(["--input-type=module", "-e", probeCode], {
      LOCALAPPDATA: path.join(os.tmpdir(), "lc-fake-local-a"),
      APPDATA: path.join(os.tmpdir(), "lc-fake-appdata-a"),
      USERPROFILE: path.join(os.tmpdir(), "lc-fake-profile-a"),
      HOME: path.join(os.tmpdir(), "lc-fake-home-a"),
      XDG_STATE_HOME: path.join(os.tmpdir(), "lc-fake-xdg-a"),
      LOGOCRAFTER_STATE_HOME: path.join(os.tmpdir(), "lc-fake-state-a"),
      LOGOCRAFTER_STATE_DIR: path.join(os.tmpdir(), "lc-fake-dir-a"),
    });
    const resB = await spawnNodeCaptured(["--input-type=module", "-e", probeCode], {
      LOCALAPPDATA: path.join(os.tmpdir(), "lc-fake-local-b"),
      APPDATA: path.join(os.tmpdir(), "lc-fake-appdata-b"),
      USERPROFILE: path.join(os.tmpdir(), "lc-fake-profile-b"),
      HOME: path.join(os.tmpdir(), "lc-fake-home-b"),
      XDG_STATE_HOME: path.join(os.tmpdir(), "lc-fake-xdg-b"),
      LOGOCRAFTER_STATE_HOME: path.join(os.tmpdir(), "lc-fake-state-b"),
      LOGOCRAFTER_STATE_DIR: path.join(os.tmpdir(), "lc-fake-dir-b"),
    });

    expect(resA.code).toBe(0);
    expect(resB.code).toBe(0);
    expect(resA.stdout.trim()).toBe(resB.stdout.trim());
    expect(resA.stdout.trim()).not.toContain("lc-fake-");
  });

  it("CLI-E2E-01: runs stateful isolated CLI harness for init, re-init, quota, inspect, edit, generate --dry-run, and doctor", async () => {
    const tempStateDir = makeTempDir("lc-e2e-state-");
    const unicodeAssetDir = path.join(makeTempDir("lc-e2e-assets-"), "Logo Thử Nghiệm");
    fs.mkdirSync(unicodeAssetDir, { recursive: true });
    const imgPath = path.join(unicodeAssetDir, "ảnh mẫu.png");
    const largeRefPath = path.join(unicodeAssetDir, "ref-513.png");
    fs.writeFileSync(imgPath, await createSolidRaster(384, 256, "png"));
    fs.writeFileSync(largeRefPath, await createSolidRaster(513, 512, "png"));

    const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
    const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");
    const isolatedEnv: NodeJS.ProcessEnv = {
      [acctKey]: "",
      [tokKey]: "",
      LOGO_CRAFTER_CLOUDFLARE_ACCOUNT_ID: "",
      LOGO_CRAFTER_CLOUDFLARE_API_TOKEN: "",
      LOGO_CRAFTER_CREDENTIALS_FILE: "",
    };

    const initRes = await runIsolatedSubprocess(
      tempStateDir,
      ["init", "--daily-limit", "2500", "--json"],
      isolatedEnv,
    );
    expect(initRes.code).toBe(0);
    const initJson = JSON.parse(initRes.stdout);
    expect(initJson.data.initialized).toBe(true);
    expect(initJson.data.stateDir).toBe(tempStateDir);

    const reInit = await runIsolatedSubprocess(tempStateDir, ["init", "--json"], isolatedEnv);
    expect(reInit.code).toBe(2);
    expect(JSON.parse(reInit.stdout).error.code).toBe("ALREADY_INITIALIZED");

    const quotaRes = await runIsolatedSubprocess(
      tempStateDir,
      ["quota", "--task-id", "t-01", "--json"],
      isolatedEnv,
    );
    expect(quotaRes.code).toBe(0);
    expect(JSON.parse(quotaRes.stdout).usage.dailyLimit).toBe(2500);

    const inspectRes = await runIsolatedSubprocess(
      tempStateDir,
      ["inspect", "--input", imgPath, "--json"],
      isolatedEnv,
    );
    expect(inspectRes.code).toBe(0);
    expect(JSON.parse(inspectRes.stdout).data).toMatchObject({
      format: "png",
      width: 384,
      height: 256,
    });

    const editLargeRef = await runIsolatedSubprocess(
      tempStateDir,
      [
        "edit",
        "--task-id",
        "t-01",
        "--input",
        largeRefPath,
        "--prompt",
        "test",
        "--output",
        path.join(unicodeAssetDir, "edited.png"),
        "--dry-run",
        "--json",
      ],
      isolatedEnv,
    );
    expect(editLargeRef.code).toBe(2);
    expect(JSON.parse(editLargeRef.stdout).error.code).toBe("INVALID_INPUT");

    const dryGen = await runIsolatedSubprocess(
      tempStateDir,
      [
        "generate",
        "--task-id",
        "t-01",
        "--round",
        "1",
        "--prompt",
        "minimal hexagonal cube icon",
        "--count",
        "2",
        "--output",
        path.join(unicodeAssetDir, "dry-out"),
        "--dry-run",
        "--json",
      ],
      isolatedEnv,
    );
    expect(dryGen.code).toBe(0);
    const dryJson = JSON.parse(dryGen.stdout);
    expect(dryJson.data.dryRun).toBe(true);
    expect(dryJson.data.estimatedBatchNeurons).toBe(208.4);
    expect(fs.existsSync(path.join(unicodeAssetDir, "dry-out"))).toBe(false);

    const docRes = await runIsolatedSubprocess(tempStateDir, ["doctor", "--json"], isolatedEnv);
    expect(docRes.code).toBe(0);
    const docJson = JSON.parse(docRes.stdout);
    expect(docJson.data.checks.node.ok).toBe(true);
    expect(docJson.data.checks.sharp.ok).toBe(true);
    expect(docJson.data.checks.ledger.ok).toBe(true);
    expect(docJson.data.checks.ledger.initialized).toBe(true);
    expect(docJson.data.checks.credentials.ok).toBe(false);
  }, 45_000);

  it("LOCK-OS-01: multi-process Windows lock contention keeps Owner lock intact when Waiter times out", async () => {
    const lockDir = makeTempDir("lc-os-lock-");
    const lockPath = path.join(lockDir, "ledger.json.lock");
    const stateJson = JSON.stringify(lockPath);

    // Deterministic handshake: wait until Owner actually holds lock before spawning Waiter/Contender
    let markOwnerAcquired!: () => void;
    const ownerAcquired = new Promise<void>((resolve) => {
      markOwnerAcquired = resolve;
    });
    const owner = runInlineTsxWorker(
      `
      import { withExclusiveLock } from "./src/quota/lock-manager.ts";
      await withExclusiveLock(${stateJson}, async () => {
        console.log("OWNER_ACQUIRED");
        await new Promise((r) => setTimeout(r, 1500));
        console.log("OWNER_RELEASING");
      }, { timeoutMs: 3000, pollIntervalMs: 20 });
    `,
      (chunk) => {
        if (chunk.includes("OWNER_ACQUIRED")) markOwnerAcquired();
      },
    );

    await Promise.race([
      ownerAcquired,
      owner.then((r) => {
        throw new Error(`Owner exited before acquiring lock (code=${r.code}): ${r.stderr}`);
      }),
    ]);

    const waiter = runInlineTsxWorker(`
      import { withExclusiveLock } from "./src/quota/lock-manager.ts";
      try {
        await withExclusiveLock(${stateJson}, async () => {
          console.log("WAITER_UNEXPECTED_ACQUIRE");
        }, { timeoutMs: 250, pollIntervalMs: 20 });
        process.exit(1);
      } catch (e) {
        console.log("WAITER_CODE=" + e.code);
      }
    `);

    const contender = runInlineTsxWorker(`
      import { withExclusiveLock } from "./src/quota/lock-manager.ts";
      await withExclusiveLock(${stateJson}, async () => {
        console.log("CONTENDER_ACQUIRED");
      }, { timeoutMs: 6000, pollIntervalMs: 25 });
    `);

    const [oRes, wRes, cRes] = await Promise.all([owner, waiter, contender]);
    expect(oRes.code).toBe(0);
    expect(oRes.stdout).toContain("OWNER_ACQUIRED");
    expect(oRes.stdout).toContain("OWNER_RELEASING");
    expect(wRes.code).toBe(0);
    expect(wRes.stdout).toContain("WAITER_CODE=BUDGET_LOCK_TIMEOUT");
    expect(wRes.stdout).not.toContain("WAITER_UNEXPECTED_ACQUIRE");
    expect(cRes.code).toBe(0);
    expect(cRes.stdout).toContain("CONTENDER_ACQUIRED");
    expect(fs.existsSync(lockPath)).toBe(false);
  }, 25_000);

  it("A18 / B15: standalone Node subprocesses (no keepalive handles) emit TIMEOUT and exit code 5 on never-settling stream cancel", async () => {
    expect(fs.existsSync(distEntry)).toBe(true);
    const httpModuleUrl = pathToFileURL(path.join(pkgRoot, "dist", "providers", "cloudflare", "http.js")).href;
    const errorsModuleUrl = pathToFileURL(path.join(pkgRoot, "dist", "errors", "codes.js")).href;
    const indexModuleUrl = pathToFileURL(distEntry).href;
    const providerModuleUrl = pathToFileURL(
      path.join(pkgRoot, "dist", "providers", "cloudflare", "cloudflare-provider.js"),
    ).href;

    function runWithParentWatchdog(scriptCode: string, envOverrides: NodeJS.ProcessEnv = {}) {
      return new Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>(
        (resolve, reject) => {
          const child = spawn(
            process.execPath,
            ["--import", offlineGuardUrl, "--input-type=module", "-e", scriptCode],
            { cwd: pkgRoot, env: { ...process.env, ...envOverrides }, stdio: ["ignore", "pipe", "pipe"] },
          );
          let stdout = "";
          let stderr = "";
          let timedOut = false;
          const watchdog = setTimeout(() => {
            timedOut = true;
            child.kill();
          }, 5000);
          child.stdout.on("data", (d) => {
            stdout += d.toString("utf8");
          });
          child.stderr.on("data", (d) => {
            stderr += d.toString("utf8");
          });
          child.on("error", (err) => {
            clearTimeout(watchdog);
            reject(err);
          });
          child.on("close", (code) => {
            clearTimeout(watchdog);
            resolve({ code, stdout, stderr, timedOut });
          });
        },
      );
    }

    // 1. Standalone compiled http helper using Promise.then(ok, err) without any Vitest/keepalive handles
    const directRes = await runWithParentWatchdog(`
      import { executeBoundedHttpRequest } from ${JSON.stringify(httpModuleUrl)};
      import { toSafeAppError } from ${JSON.stringify(errorsModuleUrl)};
      executeBoundedHttpRequest({
        transport: {
          fetch: async () => new Response(
            new ReadableStream({
              pull: () => new Promise(() => {}),
              cancel: () => new Promise(() => {}),
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        },
        url: "https://example.invalid/standalone-b15-direct",
        init: { method: "POST" },
        timeoutMs: 30,
        maxResponseBytes: 4096,
      }).then(
        () => {
          process.stderr.write("UNEXPECTED_SUCCESS\\n");
          process.exitCode = 1;
        },
        (err) => {
          const safe = toSafeAppError(err);
          process.stdout.write(JSON.stringify({ code: safe.code, exitCode: safe.exitCode }) + "\\n");
          process.exitCode = safe.exitCode;
        },
      );
    `);
    expect(directRes.timedOut).toBe(false);
    expect(directRes.stderr).toBe("");
    expect(directRes.code).toBe(5);
    expect(JSON.parse(directRes.stdout.trim())).toEqual({ code: "TIMEOUT", exitCode: 5 });

    // 2. Full compiled runCli Promise-chain lifecycle matching src/index.ts with stalled stream cancel
    const tmpStateDir = makeTempDir("lc-b15-cli-state-");
    const outPng = path.join(makeTempDir("lc-b15-cli-out-"), "timeout-out.png");
    const initRes = await runIsolatedSubprocess(tmpStateDir, ["init", "--daily-limit", "5000", "--json"]);
    expect(initRes.code).toBe(0);

    const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
    const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");
    const cliRes = await runWithParentWatchdog(`
      import { runCli } from ${JSON.stringify(indexModuleUrl)};
      import { CloudflareFluxProvider } from ${JSON.stringify(providerModuleUrl)};
      const stalledCancelTransport = {
        fetch: async () => new Response(
          new ReadableStream({
            pull: () => new Promise(() => {}),
            cancel: () => new Promise(() => {}),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      };
      runCli(
        [
          "node",
          "logocrafter",
          "generate",
          "--task-id",
          "t-b15-standalone",
          "--round",
          "1",
          "--prompt",
          "standalone cancellation test",
          "--output",
          ${JSON.stringify(outPng)},
          "--json",
        ],
        {
          stateDirectory: ${JSON.stringify(tmpStateDir)},
          transport: stalledCancelTransport,
          env: {
            [${JSON.stringify(acctKey)}]: ["acct", "b15", "1234567890abcdef"].join("_"),
            [${JSON.stringify(tokKey)}]: ["tok", "b15", "1234567890abcdef"].join("_"),
          },
          providerFactory: (credentials, transport) => {
            const inner = new CloudflareFluxProvider({ credentials, transport });
            return {
              id: inner.id,
              model: inner.model,
              verifyAuth: () => inner.verifyAuth(30),
              dispatchInference: (req) => inner.dispatchInference({ ...req, timeoutMs: 30 }),
            };
          },
        },
      ).then((code) => {
        process.exitCode = code;
      });
    `);
    expect(cliRes.timedOut).toBe(false);
    expect(cliRes.stderr).toBe("");
    expect(cliRes.code).toBe(5);
    const cliJson = JSON.parse(cliRes.stdout);
    expect(cliJson.success).toBe(false);
    expect(cliJson.command).toBe("generate");
    expect(cliJson.error.code).toBe("TIMEOUT");
    expect(cliJson.error.details.usage.requests).toBe(1);
    expect(fs.existsSync(outPng)).toBe(false);
  }, 20_000);

  it("TASK-003-BIN-E2E-01: runs compiled remove-bg, resize, palette, isolated vectorize engines, SVG inspect, and edit --auto-resize-ref without init or creds", async () => {
    const workDir = makeTempDir("lc-task003-bin-");
    const stateDir = makeTempDir("lc-task003-state-");
    const inputLogo = path.join(workDir, "flat-logo.png");
    const cutoutPng = path.join(workDir, "cutout.png");
    const resizedPng = path.join(workDir, "resized.png");
    const paletteJson = path.join(workDir, "palette.json");
    const svgIt = path.join(workDir, "logo-it.svg");
    const svgNp = path.join(workDir, "logo-np.svg");
    const evilSvg = path.join(workDir, "evil.svg");
    const refLarge = path.join(workDir, "ref-1024x1024.png");

    fs.writeFileSync(inputLogo, await createFlatWhiteLogoPng(256, 256));
    fs.writeFileSync(refLarge, await createFlatWhiteLogoPng(1024, 1024));
    fs.writeFileSync(
      evilSvg,
      `<!DOCTYPE svg [<!ENTITY xxe "bad">]><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><script>alert(1)</script></svg>`,
      "utf8",
    );

    const noCredEnv = {
      LOGO_CRAFTER_CREDENTIALS_FILE: path.join(workDir, "missing-creds.txt"),
      CLOUDFLARE_API_TOKEN: undefined,
      CLOUDFLARE_ACCOUNT_ID: undefined,
    };

    const rmRes = await runCompiledSubprocess(
      ["remove-bg", "--input", inputLogo, "--output", cutoutPng, "--json"],
      noCredEnv,
    );
    expect(rmRes.code).toBe(0);
    expect(JSON.parse(rmRes.stdout).data.processingApplied).toBe(true);

    const rzRes = await runCompiledSubprocess(
      ["resize", "--input", cutoutPng, "--output", resizedPng, "--mode", "square-pad", "--width", "128", "--height", "128", "--json"],
      noCredEnv,
    );
    expect(rzRes.code).toBe(0);
    expect(JSON.parse(rzRes.stdout).data.output.width).toBe(128);

    const palRes = await runCompiledSubprocess(
      ["palette", "--input", cutoutPng, "--max-colors", "3", "--format", "json", "--output", paletteJson, "--json"],
      noCredEnv,
    );
    expect(palRes.code).toBe(0);
    expect(JSON.parse(fs.readFileSync(paletteJson, "utf8")).colors.length).toBeGreaterThanOrEqual(2);

    const vecItRes = await runCompiledSubprocess(
      ["vectorize", "--input", cutoutPng, "--output", svgIt, "--engine", "imagetracer", "--max-colors", "6", "--json"],
      noCredEnv,
    );
    expect(vecItRes.code).toBe(0);
    expect(JSON.parse(vecItRes.stdout).data.pathCount).toBeGreaterThan(0);

    const vecNpRes = await runCompiledSubprocess(
      ["vectorize", "--input", cutoutPng, "--output", svgNp, "--engine", "neplex", "--max-colors", "6", "--json"],
      noCredEnv,
    );
    expect(vecNpRes.code).toBe(0);
    expect(JSON.parse(vecNpRes.stdout).data.pathCount).toBeGreaterThan(0);

    const insSvg = await runCompiledSubprocess(["inspect", "--input", svgIt, "--json"], noCredEnv);
    expect(insSvg.code).toBe(0);
    expect(JSON.parse(insSvg.stdout).data).toMatchObject({
      format: "svg",
      hasEmbeddedRaster: false,
    });

    const insEvil = await runCompiledSubprocess(["inspect", "--input", evilSvg, "--json"], noCredEnv);
    expect(insEvil.code).toBe(2);
    expect(JSON.parse(insEvil.stdout).error.code).toBe("INVALID_INPUT");

    // Verify isolated auto-resize-ref dry-run in compiled subprocess flow
    await runIsolatedSubprocess(stateDir, ["init", "--daily-limit", "5000", "--json"], {});
    const autoDry = await runIsolatedSubprocess(
      stateDir,
      [
        "edit",
        "--task-id",
        "t-e2e-auto",
        "--input",
        refLarge,
        "--prompt",
        "minimal icon tweak",
        "--auto-resize-ref",
        "--output",
        path.join(workDir, "edited-dry.png"),
        "--dry-run",
        "--json",
      ],
      {},
    );
    expect(autoDry.code).toBe(0);
    expect(JSON.parse(autoDry.stdout).data.estimatedBatchNeurons).toBe(109.57);
  }, 45_000);

  it("TASK-003-BIN-NETGUARD-01 (A06/B06): compiled dist/ vectorize parent propagates offline network guard to spawned descendant worker", async () => {
    const workDir = makeTempDir("lc-bin-netguard-");
    const probeReport = path.join(workDir, "compiled-descendant-probe.json");
    const compiledVecUrl = new URL(
      `file:///${path.join(pkgRoot, "dist", "image", "vectorize", "vectorize.js").replace(/\\/g, "/")}`,
    ).href;
    const probeWorker = path.join(workDir, "compiled-probe-worker.mjs");
    fs.writeFileSync(
      probeWorker,
      `
import fs from "node:fs";
import http, { request as httpReq, get as httpGet } from "node:http";
import https, { request as httpsReq, get as httpsGet } from "node:https";

async function main() {
  const out = { guardInstalled: Boolean(globalThis.__logoCrafterOfflineGuardInstalled) };
  try { await fetch("https://example.invalid"); out.fetch = "ALLOWED"; } catch (e) { out.fetch = e.message; }
  try { http.get("http://example.invalid"); out.httpGet = "ALLOWED"; } catch (e) { out.httpGet = e.message; }
  try { httpReq("http://example.invalid"); out.httpReq = "ALLOWED"; } catch (e) { out.httpReq = e.message; }
  try { httpGet("http://example.invalid"); out.httpNamedGet = "ALLOWED"; } catch (e) { out.httpNamedGet = e.message; }
  try { https.request("https://example.invalid"); out.httpsReq = "ALLOWED"; } catch (e) { out.httpsReq = e.message; }
  try { httpsGet("https://example.invalid"); out.httpsNamedGet = "ALLOWED"; } catch (e) { out.httpsNamedGet = e.message; }
  try { httpsReq("https://example.invalid"); out.httpsNamedReq = "ALLOWED"; } catch (e) { out.httpsNamedReq = e.message; }
  fs.writeFileSync(${JSON.stringify(probeReport)}, JSON.stringify(out), "utf8");
  process.stdout.write(JSON.stringify({ ok: true, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M 10 10 L 50 10 L 50 50 Z" fill="#1848B8"/></svg>', durationMs: 1, warnings: [] }) + "\\n");
}
main();
      `,
      "utf8",
    );

    const pngBuf = await createFlatWhiteLogoPng(64, 64);
    const parentScript = `
import { vectorizeRasterBuffer } from ${JSON.stringify(compiledVecUrl)};
const png = Buffer.from(${JSON.stringify(pngBuf.toString("base64"))}, "base64");
const res = await vectorizeRasterBuffer(png, { engine: "imagetracer", workerScriptOverride: ${JSON.stringify(probeWorker)} });
console.log(JSON.stringify({ shapeCount: res.shapeCount }));
    `;

    // Parent compiled runtime invokes dist/ vectorizeRasterBuffer under --import offlineGuardUrl without extra test flags
    const res = await spawnNodeCaptured(["--import", offlineGuardUrl, "--input-type=module", "-e", parentScript]);
    expect(res.code).toBe(0);
    expect(JSON.parse(res.stdout).shapeCount).toBe(1);
    const probe = JSON.parse(fs.readFileSync(probeReport, "utf8")) as Record<string, unknown>;
    expect(probe.guardInstalled).toBe(true);
    for (const k of ["fetch", "httpGet", "httpReq", "httpNamedGet", "httpsReq", "httpsNamedGet", "httpsNamedReq"]) {
      expect(String(probe[k])).toContain("OFFLINE_NETWORK_BLOCKED");
    }
  }, 20_000);

  it("TASK-004-BIN-E2E-01: runs compiled favicon and brand-kit offline cleanly with Vietnamese typography, A4 PDF, CRC-valid ZIP, and ICO verification", async () => {
    const workDir = makeTempDir("lc-bk-bin-e2e-");
    const inputLogo = path.join(workDir, "master.png");
    const pngBuf = await createFlatWhiteLogoPng(256, 256);
    fs.writeFileSync(inputLogo, pngBuf);

    const noCredEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CLOUDFLARE_API_TOKEN: "",
      CLOUDFLARE_ACCOUNT_ID: "",
    };

    const favDir = path.join(workDir, "fav-e2e");
    const favRun = await runCompiledSubprocess(
      ["favicon", "--input", inputLogo, "--output", favDir, "--name", "Logo Crafter", "--json"],
      noCredEnv,
    );
    expect(favRun.code).toBe(0);
    expect(favRun.stderr).toBe("");
    const favJson = JSON.parse(favRun.stdout);
    expect(favJson.success).toBe(true);
    expect(favJson.data.outputs).toHaveLength(8);
    expect(fs.existsSync(path.join(favDir, "favicon.ico"))).toBe(true);

    const kitDir = path.join(workDir, "kit-e2e");
    const kitRun = await runCompiledSubprocess(
      [
        "brand-kit",
        "--input",
        inputLogo,
        "--output",
        kitDir,
        "--name",
        "Thương hiệu Việt",
        "--tagline",
        "Sáng tạo không giới hạn",
        "--json",
      ],
      noCredEnv,
    );
    expect(kitRun.code).toBe(0);
    expect(kitRun.stderr).toBe("");
    const kitJson = JSON.parse(kitRun.stdout);
    expect(kitJson.success).toBe(true);
    expect(kitJson.data.artifactCount).toBe(22);
    expect(kitJson.data.usage).toBeUndefined();
    expect(fs.existsSync(path.join(kitDir, "brand-guide.pdf"))).toBe(true);
    expect(fs.existsSync(path.join(kitDir, "brand-kit.zip"))).toBe(true);
    expect(fs.existsSync(path.join(kitDir, "brand-kit.json"))).toBe(true);
    expect(fs.existsSync(path.join(kitDir, "logos", "logo.svg"))).toBe(true);
  }, 45_000);

  it("TASK-004-DEPS-E2E-01 (A04/B04): isolates Brand Kit dependencies from unrelated commands, truthful doctor readiness, and allows --no-zip when jszip is missing", async () => {
    const workDir = makeTempDir("lc-bk-deps-e2e-");
    const inputLogo = path.join(workDir, "master.png");
    fs.writeFileSync(inputLogo, await createFlatWhiteLogoPng(128, 128));

    const runWithBlockedDep = (blockedDep: string, cliArgs: string[]) =>
      spawnNodeCaptured(
        ["--import", offlineGuardUrl, "--import", failBrandDepsUrl, distEntry, ...cliArgs],
        {
          LC_TEST_FAIL_DEP: blockedDep,
          LOGO_CRAFTER_CREDENTIALS_FILE: path.join(workDir, "missing-creds.txt"),
          LOGO_CRAFTER_CLOUDFLARE_API_TOKEN: "",
          LOGO_CRAFTER_CLOUDFLARE_ACCOUNT_ID: "",
          CLOUDFLARE_API_TOKEN: "",
          CLOUDFLARE_ACCOUNT_ID: "",
        },
      );

    // 1) Missing pdf-lib -> doctor reports readiness.brandKit=false cleanly, unrelated commands & favicon PASS, brand-kit fails cleanly
    const docNoPdf = await runWithBlockedDep("pdf-lib", ["doctor", "--json"]);
    expect(docNoPdf.code).toBe(0);
    const docNoPdfJson = JSON.parse(docNoPdf.stdout);
    expect(docNoPdfJson.data.readiness).toEqual({
      localProcessing: true,
      brandKit: false,
      aiInference: false,
    });
    expect(docNoPdfJson.data.checks.brandKit.pdf.ok).toBe(false);
    expect(docNoPdfJson.data.checks.brandKit.fonts.ok).toBe(true);
    expect(docNoPdfJson.data.checks.brandKit.zip.ok).toBe(true);

    const insNoPdf = await runWithBlockedDep("pdf-lib", ["inspect", "--input", inputLogo, "--json"]);
    expect(insNoPdf.code).toBe(0);
    const favNoPdf = await runWithBlockedDep("pdf-lib", [
      "favicon",
      "--input",
      inputLogo,
      "--output",
      path.join(workDir, "fav-no-pdf"),
      "--json",
    ]);
    expect(favNoPdf.code).toBe(0);
    expect(JSON.parse(favNoPdf.stdout).data.outputs).toHaveLength(8);

    const kitNoPdf = await runWithBlockedDep("pdf-lib", [
      "brand-kit",
      "--input",
      inputLogo,
      "--output",
      path.join(workDir, "kit-no-pdf"),
      "--json",
    ]);
    expect(kitNoPdf.code).toBe(1);
    expect(JSON.parse(kitNoPdf.stdout).error.code).toBe("INTERNAL_ERROR");

    // 2) Missing @pdf-lib/fontkit -> doctor reports fonts.ok=false & pdf.ok=false cleanly, capabilities/favicon PASS, brand-kit fails cleanly
    const docNoFontkit = await runWithBlockedDep("@pdf-lib/fontkit", ["doctor", "--json"]);
    expect(docNoFontkit.code).toBe(0);
    const docNoFontkitJson = JSON.parse(docNoFontkit.stdout);
    expect(docNoFontkitJson.data.readiness.brandKit).toBe(false);
    expect(docNoFontkitJson.data.checks.brandKit.fonts.ok).toBe(false);
    expect(docNoFontkitJson.data.checks.brandKit.pdf.ok).toBe(false);

    const capsNoFontkit = await runWithBlockedDep("@pdf-lib/fontkit", ["capabilities", "--json"]);
    expect(capsNoFontkit.code).toBe(0);
    const kitNoFontkit = await runWithBlockedDep("@pdf-lib/fontkit", [
      "brand-kit",
      "--input",
      inputLogo,
      "--output",
      path.join(workDir, "kit-no-fk"),
      "--json",
    ]);
    expect(kitNoFontkit.code).toBe(1);
    expect(JSON.parse(kitNoFontkit.stdout).error.code).toBe("INTERNAL_ERROR");

    // 3) Missing jszip -> doctor reports zip.ok=false cleanly, default brand-kit fails, BUT --no-zip succeeds cleanly with 21 artifacts!
    const docNoZip = await runWithBlockedDep("jszip", ["doctor", "--json"]);
    expect(docNoZip.code).toBe(0);
    const docNoZipJson = JSON.parse(docNoZip.stdout);
    expect(docNoZipJson.data.readiness.brandKit).toBe(false);
    expect(docNoZipJson.data.checks.brandKit.zip.ok).toBe(false);
    expect(docNoZipJson.data.checks.brandKit.pdf.ok).toBe(true);

    const kitZipFail = await runWithBlockedDep("jszip", [
      "brand-kit",
      "--input",
      inputLogo,
      "--output",
      path.join(workDir, "kit-zip-blocked"),
      "--json",
    ]);
    expect(kitZipFail.code).toBe(1);
    expect(JSON.parse(kitZipFail.stdout).error.code).toBe("INTERNAL_ERROR");

    const kitNoZipDir = path.join(workDir, "kit-no-zip-ok");
    const kitNoZipOk = await runWithBlockedDep("jszip", [
      "brand-kit",
      "--input",
      inputLogo,
      "--output",
      kitNoZipDir,
      "--no-zip",
      "--json",
    ]);
    expect(kitNoZipOk.code).toBe(0);
    const kitNoZipJson = JSON.parse(kitNoZipOk.stdout);
    expect(kitNoZipJson.data.artifactCount).toBe(21);
    expect(kitNoZipJson.data.zipEnabled).toBe(false);
    expect(fs.existsSync(path.join(kitNoZipDir, "brand-guide.pdf"))).toBe(true);
    expect(fs.existsSync(path.join(kitNoZipDir, "brand-kit.zip"))).toBe(false);

    // A11/B10: When jszip IS unavailable and destination already has brand-kit.zip, --no-zip --overwrite MUST fail closed!
    const existingZipDest = path.join(workDir, "existing-zip-dest");
    const seedRun = await runCompiledSubprocess(
      ["brand-kit", "--input", inputLogo, "--output", existingZipDest, "--json"],
      {
        ...process.env,
        LOGO_CRAFTER_CREDENTIALS_FILE: path.join(workDir, "missing-creds.txt"),
        LOGO_CRAFTER_CLOUDFLARE_API_TOKEN: "",
        LOGO_CRAFTER_CLOUDFLARE_ACCOUNT_ID: "",
        CLOUDFLARE_API_TOKEN: "",
        CLOUDFLARE_ACCOUNT_ID: "",
      },
    );
    expect(seedRun.code).toBe(0);
    const origZipSha = crypto
      .createHash("sha256")
      .update(fs.readFileSync(path.join(existingZipDest, "brand-kit.zip")))
      .digest("hex");
    const overwriteBlockedZip = await runWithBlockedDep("jszip", [
      "brand-kit",
      "--input",
      inputLogo,
      "--output",
      existingZipDest,
      "--no-zip",
      "--overwrite",
      "--json",
    ]);
    expect(overwriteBlockedZip.code).toBe(1);
    expect(JSON.parse(overwriteBlockedZip.stdout).error.code).toBe("INTERNAL_ERROR");
    expect(
      crypto
        .createHash("sha256")
        .update(fs.readFileSync(path.join(existingZipDest, "brand-kit.zip")))
        .digest("hex"),
    ).toBe(origZipSha);
  }, 60_000);

  it("A14 / B12 / TASK-004-PROC-LIVENESS-01: standalone compiled termination helper & runCli Promise-chain emit TIMEOUT/confirmation without premature loop exit", async () => {
    const workDir = makeTempDir("lc-bk-liveness-e2e-");
    const brandKitDistUrl = pathToFileURL(
      path.join(pkgRoot, "dist", "brand-kit", "brand-kit.js"),
    ).href;
    const indexDistUrl = pathToFileURL(distEntry).href;

    const runStandalone = (scriptCode: string, watchdogMs = 10_000) =>
      new Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>(
        (resolve, reject) => {
          const child = spawn(
            process.execPath,
            ["--import", offlineGuardUrl, "--input-type=module", "-e", scriptCode],
            {
              cwd: pkgRoot,
              env: { ...process.env },
              stdio: ["ignore", "pipe", "pipe"],
              detached: process.platform !== "win32",
            },
          );
          let stdout = "";
          let stderr = "";
          let timedOut = false;
          const timer = setTimeout(() => {
            timedOut = true;
            if (child.pid && process.platform !== "win32") {
              try {
                process.kill(-child.pid, "SIGKILL");
              } catch {
                // ignore
              }
            } else {
              try {
                child.kill("SIGKILL");
              } catch {
                // ignore
              }
            }
          }, watchdogMs);
          child.stdout.on("data", (d) => {
            stdout += d.toString("utf8");
          });
          child.stderr.on("data", (d) => {
            stderr += d.toString("utf8");
          });
          child.on("error", (err) => {
            clearTimeout(timer);
            reject(err);
          });
          child.on("close", (code) => {
            clearTimeout(timer);
            if (child.pid && process.platform !== "win32") {
              try {
                process.kill(-child.pid, "SIGKILL");
              } catch {
                // ignore
              }
            }
            resolve({ code, stdout, stderr, timedOut });
          });
        },
      );

    // 1) Standalone compiled terminateProcessTreeAndAwaitExit() with zero keepalive handles:
    if (process.platform !== "win32") {
      const nestedPidFile = path.join(workDir, "standalone-nested.pid");
      const outerPgFile = path.join(workDir, "standalone-outer.pid");
      const descendantScript = path.join(workDir, "standalone-ignore-sigterm.mjs");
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
      const outerScript = path.join(workDir, "standalone-outer.mjs");
      fs.writeFileSync(
        outerScript,
        `
import { spawn } from "node:child_process";
import fs from "node:fs";
const child = spawn(process.execPath, [${JSON.stringify(descendantScript)}], {
  stdio: "ignore",
  windowsHide: true,
});
process.on("SIGTERM", () => { process.exit(0); });
setInterval(() => { void child.pid; }, 1000);
        `,
        "utf8",
      );

      let outerPidToClean: number | undefined;
      try {
        const res = await runStandalone(`
          import { spawn } from "node:child_process";
          import fs from "node:fs";
          import { terminateProcessTreeAndAwaitExit } from ${JSON.stringify(brandKitDistUrl)};
          const outer = spawn(process.execPath, [${JSON.stringify(outerScript)}], {
            stdio: ["pipe", "pipe", "pipe"],
            detached: true,
          });
          fs.writeFileSync(${JSON.stringify(outerPgFile)}, String(outer.pid), "utf8");
          const waitForNested = () => {
            if (fs.existsSync(${JSON.stringify(nestedPidFile)})) {
              terminateProcessTreeAndAwaitExit(outer, 2000).then((confirmed) => {
                process.stdout.write(JSON.stringify({ confirmed }) + "\\n");
                process.exitCode = confirmed ? 0 : 1;
              });
              return;
            }
            setTimeout(waitForNested, 25);
          };
          waitForNested();
        `);
        if (fs.existsSync(outerPgFile)) {
          outerPidToClean = Number(fs.readFileSync(outerPgFile, "utf8").trim());
        }
        expect(res.timedOut).toBe(false);
        expect(res.stderr).toBe("");
        expect(res.code).toBe(0);
        expect(JSON.parse(res.stdout.trim())).toEqual({ confirmed: true });

        await new Promise((r) => setTimeout(r, 150));
        const nestedPid = Number(fs.readFileSync(nestedPidFile, "utf8").trim());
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
        if (outerPidToClean) {
          try {
            process.kill(-outerPidToClean, "SIGKILL");
          } catch {
            // already dead
          }
        }
      }
    } else {
      // Windows standalone check: child already exited before terminateProcessTreeAndAwaitExit runs -> MUST NOT early-confirm `true`!
      const winEarlyExitRes = await runStandalone(`
        import { spawn } from "node:child_process";
        import { terminateProcessTreeAndAwaitExit } from ${JSON.stringify(brandKitDistUrl)};
        const child = spawn(process.execPath, ["-e", "process.exit(0)"], {
          stdio: "ignore",
          windowsHide: true,
        });
        child.once("close", () => {
          terminateProcessTreeAndAwaitExit(child, 2000).then((confirmed) => {
            process.stdout.write(JSON.stringify({ confirmed }) + "\\n");
            process.exitCode = 0;
          });
        });
      `);
      expect(winEarlyExitRes.timedOut).toBe(false);
      expect(winEarlyExitRes.stderr).toBe("");
      expect(winEarlyExitRes.code).toBe(0);
      expect(JSON.parse(winEarlyExitRes.stdout.trim())).toEqual({ confirmed: false });
    }

    // 2) Full compiled runCli Promise-chain TIMEOUT Exit 5 test (valid 1024x1024 input + 100ms timeout -> single JSON on stdout, empty stderr)
    const bigInputPng = path.join(workDir, "slow-1024.png");
    fs.writeFileSync(bigInputPng, await createFlatWhiteLogoPng(1024, 1024));
    const timeoutOutDir = path.join(workDir, "cli-timeout-out");

    const cliTimeoutRes = await runStandalone(
      `
        import { runCli } from ${JSON.stringify(indexDistUrl)};
        runCli([
          "node",
          "logocrafter",
          "brand-kit",
          "--input",
          ${JSON.stringify(bigInputPng)},
          "--output",
          ${JSON.stringify(timeoutOutDir)},
          "--max-colors",
          "10",
          "--timeout-ms",
          "100",
          "--json",
        ]).then((code) => {
          process.exitCode = code;
        });
      `,
      15_000,
    );
    expect(cliTimeoutRes.timedOut).toBe(false);
    expect(cliTimeoutRes.stderr).toBe("");
    expect(cliTimeoutRes.code).toBe(5);
    const rawStdout = cliTimeoutRes.stdout.trim();
    expect(rawStdout.startsWith("{")).toBe(true);
    expect(rawStdout.endsWith("}")).toBe(true);
    const parsedErr = JSON.parse(rawStdout) as { success?: boolean; error?: { code?: string } };
    expect(parsedErr.success).toBe(false);
    expect(parsedErr.error?.code).toBe("TIMEOUT");
    expect(fs.existsSync(timeoutOutDir)).toBe(false);
    expect(fs.readdirSync(workDir).filter((n) => n.includes(".logo-crafter"))).toEqual([]);
  }, 45_000);

  it("SETUP-E2E-01: runs subprocess setup --stdin --skip-verify, preserves existing ledger, clears cleanly, and rejects --api-token flags", async () => {
    const setupStateDir = makeTempDir("lc-e2e-setup-");
    const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
    const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");
    const e2eAcct = ["acct", "e2e", "setup", "12345678"].join("_");
    const e2eTok = ["tok", "e2e", "setup", "secret1234"].join("_");
    const e2eTok2 = ["tok", "e2e", "setup", "updated567"].join("_");

    const noCredEnv: NodeJS.ProcessEnv = {
      [acctKey]: "",
      [tokKey]: "",
      LOGO_CRAFTER_CLOUDFLARE_ACCOUNT_ID: "",
      LOGO_CRAFTER_CLOUDFLARE_API_TOKEN: "",
      LOGO_CRAFTER_CREDENTIALS_FILE: "",
    };

    // 1. Non-TTY setup without --stdin/--clear fails closed immediately (Exit 2)
    const nonTtyRes = await runIsolatedSubprocess(setupStateDir, ["setup", "--json"], noCredEnv);
    expect(nonTtyRes.code).toBe(2);
    expect(JSON.parse(nonTtyRes.stdout).error.code).toBe("INVALID_INPUT");

    // 2. Reject --api-token & --account-id flags without echoing secrets
    const badFlagRes = await runCompiledSubprocess(
      ["setup", "--api-token", e2eTok, "--json"],
      noCredEnv,
    );
    expect(badFlagRes.code).toBe(2);
    expect(badFlagRes.stdout).not.toContain(e2eTok);
    expect(badFlagRes.stderr).not.toContain(e2eTok);

    // 3. First-time setup --stdin --skip-verify --daily-limit 4200 writes credentials.txt and auto-inits ledger
    const setupRes = await runIsolatedSubprocessWithStdin(
      setupStateDir,
      ["setup", "--stdin", "--skip-verify", "--daily-limit", "4200", "--json"],
      `${acctKey}=${e2eAcct}\n${tokKey}=${e2eTok}\n`,
      noCredEnv,
    );
    expect(setupRes.code).toBe(0);
    expect(setupRes.stderr).toBe("");
    expect(setupRes.stdout).not.toContain(e2eAcct);
    expect(setupRes.stdout).not.toContain(e2eTok);
    const setupJson = JSON.parse(setupRes.stdout);
    expect(setupJson.data).toEqual({
      configured: true,
      cleared: false,
      source: "canonical-store",
      verified: false,
      ledgerInitialized: true,
      ledgerAlreadyInitialized: false,
      dailyLimit: 4200,
      stateDir: setupStateDir,
    });

    // 4. doctor --json detects canonical-store & initialized 4200-Neuron ledger
    const docRes = await runIsolatedSubprocess(setupStateDir, ["doctor", "--json"], noCredEnv);
    expect(docRes.code).toBe(0);
    const docJson = JSON.parse(docRes.stdout);
    expect(docJson.data.readiness.aiInference).toBe(true);
    expect(docJson.data.checks.credentials).toEqual({
      ok: true,
      source: "canonical-store",
      errorCode: null,
    });
    expect(docJson.data.checks.ledger.initialized).toBe(true);

    // 5. Re-running setup --stdin updates credentials while preserving existing 4200-Neuron ledger
    const ledgerPath = path.join(setupStateDir, "ledger.json");
    const ledgerBefore = fs.readFileSync(ledgerPath, "utf8");
    const setupAgain = await runIsolatedSubprocessWithStdin(
      setupStateDir,
      ["setup", "--stdin", "--skip-verify", "--daily-limit", "5000", "--json"],
      JSON.stringify({ accountId: e2eAcct, apiToken: e2eTok2 }),
      noCredEnv,
    );
    expect(setupAgain.code).toBe(0);
    const setupAgainJson = JSON.parse(setupAgain.stdout);
    expect(setupAgainJson.data.ledgerAlreadyInitialized).toBe(true);
    expect(setupAgainJson.data.dailyLimit).toBe(4200);
    expect(fs.readFileSync(ledgerPath, "utf8")).toBe(ledgerBefore);
    expect(fs.readFileSync(path.join(setupStateDir, "credentials.txt"), "utf8")).toContain(e2eTok2);

    // 6. --clear removes credentials.txt while preserving ledger.json
    const clearRes = await runIsolatedSubprocess(setupStateDir, ["setup", "--clear", "--json"], noCredEnv);
    expect(clearRes.code).toBe(0);
    const clearJson = JSON.parse(clearRes.stdout);
    expect(clearJson.data).toEqual({
      configured: false,
      cleared: true,
      removed: true,
      source: "canonical-store",
      verified: false,
      ledgerInitialized: true,
      ledgerAlreadyInitialized: true,
      stateDir: setupStateDir,
    });
    expect(fs.existsSync(path.join(setupStateDir, "credentials.txt"))).toBe(false);
    expect(fs.readFileSync(ledgerPath, "utf8")).toBe(ledgerBefore);
  }, 45_000);
});
