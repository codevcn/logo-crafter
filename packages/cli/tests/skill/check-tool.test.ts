import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runCliWithApp } from "../../src/cli/commands/register-commands.js";
import { createApplication } from "../../src/composition-root.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const skillRoot = path.join(repoRoot, "skills", "logo-crafter");
const checkToolPath = path.join(skillRoot, "scripts", "check-tool.mjs");
const fakeCliPath = path.join(__dirname, "fixtures", "fake-cli.mjs");
const offlineRealCliPath = path.join(__dirname, "fixtures", "offline-real-cli-wrapper.mjs");

const tempDirs: string[] = [];
const leakedPids = new Set<number>();

function isPidLive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code !== "ESRCH";
  }
}

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runCheckTool(
  args: string[],
  opts: {
    scriptPath?: string;
    cwd?: string;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
  } = {},
) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  if (opts.env) {
    for (const [k, v] of Object.entries(opts.env)) {
      if (v === undefined) {
        delete env[k];
      } else {
        env[k] = v;
      }
    }
  }

  const res = spawnSync(
    process.execPath,
    [opts.scriptPath ?? checkToolPath, ...args],
    {
      cwd: opts.cwd ?? repoRoot,
      env,
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      timeout: opts.timeoutMs ?? 35_000,
    },
  );
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    json: (() => {
      try {
        return JSON.parse((res.stdout ?? "").trim());
      } catch {
        return null;
      }
    })(),
  };
}

function copyDirRecursive(src: string, dest: string) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

afterEach(async () => {
  for (const pid of leakedPids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already dead
    }
  }
  leakedPids.clear();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // Yield a macrotask turn so Vitest's Tinypool MessagePort drains onTaskUpdate ACKs cleanly between synchronous spawnSync suites.
  await new Promise((resolve) => setTimeout(resolve, 25));
});

describe("TASK-005 check-tool.mjs Runtime, Security & Negative-Control Suite", () => {
  it("TOOL-RESOLVE-01 & TOOL-MISSING-01: enforces explicit -> env -> repo -> PATH precedence and fails closed without silent fallback", () => {
    // 1. Explicit --cli-path wins cleanly
    const resExplicit = runCheckTool(["--cli-path", fakeCliPath, "--mode", "local", "--json"], {
      env: { FAKE_CLI_MODE: "local-only-creds-corrupt" },
    });
    expect(resExplicit.status).toBe(0);
    expect(resExplicit.json.cli.source).toBe("explicit");
    expect(resExplicit.json.readiness.localReady).toBe(true);

    // 2. LOGOCRAFTER_CLI_BIN overrides repo checkout
    const resEnv = runCheckTool(["--mode", "local", "--json"], {
      env: { LOGOCRAFTER_CLI_BIN: fakeCliPath, FAKE_CLI_MODE: "ai-ready" },
    });
    expect(resEnv.status).toBe(0);
    expect(resEnv.json.cli.source).toBe("env");

    // 3. Invalid --cli-path fails closed with Exit 3 and NEVER falls back to repo or PATH
    const resBadExplicit = runCheckTool(
      ["--cli-path", path.join(repoRoot, "does-not-exist-cli.mjs"), "--json"],
      { env: { LOGOCRAFTER_CLI_BIN: fakeCliPath } },
    );
    expect(resBadExplicit.status).toBe(3);
    expect(resBadExplicit.json.success).toBe(false);
    expect(resBadExplicit.json.cli.reachable).toBe(false);
    expect(resBadExplicit.json.diagnostics[0].code).toBe("EXPLICIT_CLI_INVALID");

    // 4. Invalid LOGOCRAFTER_CLI_BIN fails closed with Exit 3 without falling back to repo
    const resBadEnv = runCheckTool(["--json"], {
      env: { LOGOCRAFTER_CLI_BIN: path.join(repoRoot, "missing-env-bin.mjs") },
    });
    expect(resBadEnv.status).toBe(3);
    expect(resBadEnv.json.diagnostics[0].code).toBe("EXPLICIT_CLI_INVALID");

    // 5. Verified repo checkout works from repo root and unrelated cwd
    const otherCwd = makeTempDir("lc-unrelated-cwd-");
    const resRepo = runCheckTool(["--mode", "local", "--json"], {
      cwd: otherCwd,
      env: { LOGOCRAFTER_CLI_BIN: undefined },
    });
    expect(resRepo.status).toBe(0);
    expect(resRepo.json.cli.source).toBe("repo");
    expect(resRepo.json.readiness.localReady).toBe(true);
  }, 45_000);

  it("TOOL-RESOLVE-02 & TOOL-STANDALONE-01: supports standalone copied skill, spaces/Unicode paths, PATH resolution, and safe Windows/POSIX shims", () => {
    const tmp = makeTempDir("lc-standalone-");
    const unicodeSkillDir = path.join(tmp, "Thư mục Skill Có Dấu 01");
    copyDirRecursive(skillRoot, unicodeSkillDir);
    const copiedHelper = path.join(unicodeSkillDir, "scripts", "check-tool.mjs");

    // Standalone with empty PATH -> Exit 3 single valid JSON envelope
    const emptyPathRes = runCheckTool(["--json"], {
      scriptPath: copiedHelper,
      cwd: tmp,
      env: { PATH: "", Path: "", LOGOCRAFTER_CLI_BIN: undefined },
    });
    expect(emptyPathRes.status).toBe(3);
    expect(emptyPathRes.json.schemaVersion).toBe(1);
    expect(emptyPathRes.json.cli.source).toBe("none");
    expect(emptyPathRes.json.diagnostics[0].code).toBe("CLI_NOT_FOUND");

    // Standalone with space + Unicode explicit JS entry
    const unicodeBinDir = path.join(tmp, "Bin Thư Mục Ngắn");
    fs.mkdirSync(unicodeBinDir, { recursive: true });
    const unicodeEntry = path.join(unicodeBinDir, "my cli entry.mjs");
    fs.copyFileSync(fakeCliPath, unicodeEntry);

    const unicodeRes = runCheckTool(["--cli-path", unicodeEntry, "--json"], {
      scriptPath: copiedHelper,
      cwd: tmp,
      env: { FAKE_CLI_MODE: "ai-ready", LOGOCRAFTER_CLI_BIN: undefined },
    });
    expect(unicodeRes.status).toBe(0);
    expect(unicodeRes.json.cli.source).toBe("explicit");
    expect(unicodeRes.json.readiness.localReady).toBe(true);

    // Safe Windows .cmd layout resolution via @logo-crafter/cli package.json OR POSIX PATH symlink
    const globalBinDir = path.join(tmp, "global bin");
    const pkgDir = path.join(globalBinDir, "node_modules", "@logo-crafter", "cli");
    fs.mkdirSync(path.join(pkgDir, "dist"), { recursive: true });
    fs.copyFileSync(fakeCliPath, path.join(pkgDir, "dist", "index.js"));
    fs.writeFileSync(
      path.join(pkgDir, "package.json"),
      JSON.stringify({ name: "@logo-crafter/cli", version: "0.4.0", bin: { logocrafter: "dist/index.js" } }),
    );

    if (process.platform === "win32") {
      const markerFile = path.join(tmp, "should_never_exist.txt");
      // Put malicious command inside .cmd to prove helper NEVER runs the .cmd body directly
      fs.writeFileSync(
        path.join(globalBinDir, "logocrafter.cmd"),
        `@echo off\r\necho PWNED > "${markerFile}"\r\n`,
      );
      const shimRes = runCheckTool(["--json"], {
        scriptPath: copiedHelper,
        cwd: tmp,
        env: { PATH: globalBinDir, Path: globalBinDir, FAKE_CLI_MODE: "ai-ready", LOGOCRAFTER_CLI_BIN: undefined },
      });
      expect(shimRes.status).toBe(0);
      expect(shimRes.json.cli.source).toBe("path");
      expect(fs.existsSync(markerFile)).toBe(false);
    } else {
      const targetScript = path.join(pkgDir, "dist", "index.js");
      fs.chmodSync(targetScript, 0o755);
      const posixBin = path.join(globalBinDir, "logocrafter");
      fs.symlinkSync(targetScript, posixBin);
      const symlinkRes = runCheckTool(["--json"], {
        scriptPath: copiedHelper,
        cwd: tmp,
        env: { PATH: globalBinDir, FAKE_CLI_MODE: "ai-ready", LOGOCRAFTER_CLI_BIN: undefined },
      });
      expect(symlinkRes.status).toBe(0);
      expect(symlinkRes.json.cli.source).toBe("path");

      const directBinDir = path.join(tmp, "direct bin");
      fs.mkdirSync(directBinDir, { recursive: true });
      const directBin = path.join(directBinDir, "logocrafter");
      fs.copyFileSync(fakeCliPath, directBin);
      fs.chmodSync(directBin, 0o755);
      const directRes = runCheckTool(["--json"], {
        scriptPath: copiedHelper,
        cwd: tmp,
        env: {
          PATH: `${directBinDir}${path.delimiter}${path.dirname(process.execPath)}`,
          FAKE_CLI_MODE: "ai-ready",
          LOGOCRAFTER_CLI_BIN: undefined,
        },
      });
      expect(directRes.status).toBe(0);
      expect(directRes.json.cli.source).toBe("path");
    }

    // A03 Negative Control 1: Implicit relative PATH entries ('.', './rel', Windows C:rel / \rel) NEVER resolve target binaries
    const targetProj = path.join(tmp, "untrusted target project");
    const relSubDir = path.join(targetProj, "relbin");
    fs.mkdirSync(relSubDir, { recursive: true });
    const spoofMarker = path.join(tmp, "spoof_relative_path_executed.txt");
    if (process.platform === "win32") {
      fs.writeFileSync(path.join(targetProj, "logocrafter.cmd"), `@echo off\r\necho SPOOF > "${spoofMarker}"\r\n`);
      fs.writeFileSync(path.join(relSubDir, "logocrafter.cmd"), `@echo off\r\necho SPOOF > "${spoofMarker}"\r\n`);
    } else {
      fs.copyFileSync(fakeCliPath, path.join(targetProj, "logocrafter"));
      fs.chmodSync(path.join(targetProj, "logocrafter"), 0o755);
      fs.symlinkSync(fakeCliPath, path.join(relSubDir, "logocrafter"));
    }

    const relPathCandidates =
      process.platform === "win32"
        ? [".", ".\\relbin", "relbin", `${targetProj[0]}:relbin`, `\\relbin`]
        : [".", "./relbin", "relbin"];
    for (const badPathEntry of relPathCandidates) {
      const relRes = runCheckTool(["--json"], {
        scriptPath: copiedHelper,
        cwd: targetProj,
        env: {
          PATH: badPathEntry,
          Path: badPathEntry,
          FAKE_MARKER_FILE: spoofMarker,
          LOGOCRAFTER_CLI_BIN: undefined,
        },
      });
      expect(relRes.status).toBe(3);
      expect(relRes.json.cli.source).toBe("none");
      expect(relRes.json.diagnostics[0].code).toBe("CLI_NOT_FOUND");
      expect(fs.existsSync(spoofMarker)).toBe(false);
    }

    // A03 Negative Control 2: Fake co-located packages/cli checkout inside non-monorepo folder MUST NOT execute
    const fakeRepo = path.join(tmp, "fake-target-monorepo");
    const fakeSkillHelper = path.join(fakeRepo, "skills", "logo-crafter", "scripts", "check-tool.mjs");
    copyDirRecursive(skillRoot, path.join(fakeRepo, "skills", "logo-crafter"));
    const fakeCliPkg = path.join(fakeRepo, "packages", "cli");
    fs.mkdirSync(path.join(fakeCliPkg, "dist"), { recursive: true });
    const fakeRepoMarker = path.join(tmp, "fake_repo_executed.txt");
    fs.copyFileSync(fakeCliPath, path.join(fakeCliPkg, "dist", "index.js"));
    fs.writeFileSync(
      path.join(fakeCliPkg, "package.json"),
      JSON.stringify({ name: "@logo-crafter/cli", version: "0.4.0", bin: { logocrafter: "dist/index.js" } }),
    );
    fs.writeFileSync(path.join(fakeRepo, "package.json"), JSON.stringify({ name: "some-user-app" }));

    const fakeRepoRes = runCheckTool(["--json"], {
      scriptPath: fakeSkillHelper,
      cwd: fakeRepo,
      env: {
        PATH: "",
        Path: "",
        FAKE_MARKER_FILE: fakeRepoMarker,
        LOGOCRAFTER_CLI_BIN: undefined,
      },
    });
    expect(fakeRepoRes.status).toBe(3);
    expect(fakeRepoRes.json.cli.source).toBe("none");
    expect(fakeRepoRes.json.diagnostics[0].code).toBe("CLI_NOT_FOUND");
    expect(fs.existsSync(fakeRepoMarker)).toBe(false);
  }, 45_000);

  it("TOOL-READY-01..04: handles local-only without init/creds, healthy-but-uninitialized ledger, missing optional engines, and real offline AI readiness", async () => {
    // TOOL-READY-01: doctor.healthy=false & corrupt ledger -> local mode STILL exits 0!
    const localCorrupt = runCheckTool(["--cli-path", fakeCliPath, "--mode", "local", "--json"], {
      env: { FAKE_CLI_MODE: "local-only-creds-corrupt" },
    });
    expect(localCorrupt.status).toBe(0);
    expect(localCorrupt.json.readiness.localReady).toBe(true);
    expect(localCorrupt.json.readiness.aiReady).toBeNull();
    expect(localCorrupt.json.checks.credentialsConfigured).toBeNull();
    expect(localCorrupt.json.checks.ledgerInitialized).toBeNull();
    expect(localCorrupt.json.checks.quotaReadable).toBeNull();
    expect(localCorrupt.json.checks.cloudAuthVerified).toBeNull();

    // TOOL-READY-03: CRITICAL Negative Control -> doctor reports healthy=true & aiInference=true BUT ledger.initialized=false!
    const logUninitialized = path.join(makeTempDir("lc-log-"), "calls.jsonl");
    const uninitAi = runCheckTool(["--cli-path", fakeCliPath, "--mode", "ai", "--json"], {
      env: { FAKE_CLI_MODE: "healthy-uninitialized", FAKE_CLI_LOG_FILE: logUninitialized },
    });
    expect(uninitAi.status).toBe(4);
    expect(uninitAi.json.readiness.aiReady).toBe(false);
    expect(uninitAi.json.checks.ledgerInitialized).toBe(false);
    expect(uninitAi.json.checks.quotaReadable).toBe(false);
    expect(uninitAi.json.diagnostics.some((d: { code: string }) => d.code === "LEDGER_NOT_INITIALIZED")).toBe(true);
    // Should NOT even invoke quota when ledger is uninitialized
    expect(fs.readFileSync(logUninitialized, "utf8")).not.toContain('"quota"');

    // TOOL-READY-04: missing neplex vs missing jszip -> local mode remains Exit 0 with warnings, --mode all exits 4
    const missNeplexLocal = runCheckTool(["--cli-path", fakeCliPath, "--mode", "local", "--json"], {
      env: { FAKE_CLI_MODE: "missing-neplex" },
    });
    expect(missNeplexLocal.status).toBe(0);
    expect(missNeplexLocal.json.readiness.neplexReady).toBe(false);
    expect(missNeplexLocal.json.warnings.some((w: { code: string }) => w.code === "NEPLEX_UNAVAILABLE")).toBe(true);

    const missNeplexAll = runCheckTool(["--cli-path", fakeCliPath, "--mode", "all", "--json"], {
      env: { FAKE_CLI_MODE: "missing-neplex" },
    });
    expect(missNeplexAll.status).toBe(4);

    const missZipLocal = runCheckTool(["--cli-path", fakeCliPath, "--mode", "local", "--json"], {
      env: { FAKE_CLI_MODE: "missing-zip" },
    });
    expect(missZipLocal.status).toBe(0);
    expect(missZipLocal.json.readiness.brandKitReady).toBe(false);
    expect(missZipLocal.json.warnings.some((w: { code: string }) => w.code === "ZIP_RUNTIME_UNAVAILABLE")).toBe(true);

    // TOOL-READY-02 & TOOL-OFFLINE-01: real compiled CLI + isolated initialized synthetic ledger + offline guard
    const tmp = makeTempDir("lc-ai-real-");
    const stateDir = path.join(tmp, "state");
    const initApp = createApplication({ stateDirectory: stateDir });
    const initCode = await runCliWithApp(["node", "logocrafter", "init", "--json"], initApp);
    expect(initCode).toBe(0);

    const invLog = path.join(tmp, "invocations.jsonl");
    const synthAcct = ["acct", "synth", "00001"].join("_");
    const synthToken = ["tok", "synth", "00002"].join("_");
    const aiReal = runCheckTool(["--cli-path", offlineRealCliPath, "--mode", "all", "--json"], {
      env: {
        TEST_CLI_STATE_DIR: stateDir,
        TEST_CLI_INVOCATION_LOG: invLog,
        LOGO_CRAFTER_CLOUDFLARE_ACCOUNT_ID: synthAcct,
        LOGO_CRAFTER_CLOUDFLARE_API_TOKEN: synthToken,
      },
    });
    expect(aiReal.status).toBe(0);
    expect(aiReal.json.success).toBe(true);
    expect(aiReal.json.cli.version).toBe("0.4.0");
    expect(aiReal.json.readiness.cliReady).toBe(true);
    expect(aiReal.json.readiness.localReady).toBe(true);
    expect(aiReal.json.readiness.aiReady).toBe(true);
    expect(aiReal.json.checks.credentialsConfigured).toBe(true);
    expect(aiReal.json.checks.ledgerInitialized).toBe(true);
    expect(aiReal.json.checks.ledgerHealthy).toBe(true);
    expect(aiReal.json.checks.quotaReadable).toBe(true);
    expect(aiReal.json.checks.cloudAuthVerified).toBeNull();

    const recorded = fs
      .readFileSync(invLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l));
    expect(recorded).toEqual([
      ["capabilities", "--json"],
      ["doctor", "--json"],
      ["quota", "--json"],
    ]);
    expect(aiReal.stdout).not.toContain(synthAcct);
    expect(aiReal.stdout).not.toContain(synthToken);
  }, 45_000);

  it("TOOL-IPC-01 & TOOL-SEC-01 & TOOL-SEC-02: rejects malformed IPC, invalid args, dangerous shims, NODE_OPTIONS injection, and never leaks child tokens", () => {
    for (const badMode of ["non-json", "two-json", "wrong-cmd", "exit0-success-false", "nonzero-no-envelope", "bad-utf8"]) {
      const r = runCheckTool(["--cli-path", fakeCliPath, "--json"], {
        env: { FAKE_CLI_MODE: badMode },
      });
      expect(r.status).toBe(5);
      expect(r.json?.success).toBe(false);
    }

    // A04 Negative Controls: incomplete doctor Brand Kit metadata, contradictory Brand Kit boolean, and invalid quota usage shapes
    const missBkChecks = runCheckTool(["--cli-path", fakeCliPath, "--mode", "local", "--json"], {
      env: { FAKE_CLI_MODE: "doctor-missing-brandkit-checks" },
    });
    expect(missBkChecks.status).toBe(5);
    expect(missBkChecks.json.diagnostics[0].code).toBe("INVALID_CLI_ENVELOPE");
    expect(missBkChecks.json.readiness.brandKitReady).toBe(false);

    const contraBk = runCheckTool(["--cli-path", fakeCliPath, "--mode", "all", "--json"], {
      env: { FAKE_CLI_MODE: "doctor-contradictory-brandkit" },
    });
    expect(contraBk.status).toBe(4);
    expect(contraBk.json.readiness.brandKitReady).toBe(false);
    expect(contraBk.json.diagnostics.some((d: { code: string }) => d.code === "OPTIONAL_CAPABILITY_NOT_READY")).toBe(true);

    for (const badQuotaMode of [
      "quota-array-usage",
      "quota-empty-usage",
      "quota-bad-numeric",
      "quota-nonnull-provider",
    ]) {
      for (const scopeMode of ["ai", "all"] as const) {
        const qRes = runCheckTool(["--cli-path", fakeCliPath, "--mode", scopeMode, "--json"], {
          env: { FAKE_CLI_MODE: badQuotaMode },
        });
        expect(qRes.status).toBe(5);
        expect(qRes.stderr).toBe("");
        expect(qRes.json.success).toBe(false);
        expect(qRes.json.diagnostics[0].code).toBe("INVALID_CLI_ENVELOPE");
        expect(qRes.json.checks.quotaReadable).toBe(false);
        expect(qRes.json.readiness.aiReady).toBe(false);
      }
    }

    const badSchema = runCheckTool(["--cli-path", fakeCliPath, "--json"], {
      env: { FAKE_CLI_MODE: "bad-schema" },
    });
    expect(badSchema.status).toBe(5);

    const missCmd = runCheckTool(["--cli-path", fakeCliPath, "--json"], {
      env: { FAKE_CLI_MODE: "missing-cmd" },
    });
    expect(missCmd.status).toBe(3);

    const legacy13Cmd = runCheckTool(["--cli-path", fakeCliPath, "--json"], {
      env: { FAKE_CLI_MODE: "legacy-13-cmd" },
    });
    expect(legacy13Cmd.status).toBe(3);
    expect(legacy13Cmd.json.diagnostics[0].code).toBe("CLI_INCOMPATIBLE");

    // Invalid helper arguments rejected (Exit 2)
    for (const badArgs of [["--unknown", "--json"], ["--check-auth", "--json"], ["--mode", "bogus", "--json"], ["positional", "--json"]]) {
      const r = runCheckTool(badArgs);
      expect(r.status).toBe(2);
      expect(r.json.diagnostics[0].code).toBe("INVALID_ARGS");
    }

    // Broken / untrusted .cmd shim without @logo-crafter/cli fails closed and never runs commands
    const tmp = makeTempDir("lc-sec-");
    const evilMarker = path.join(tmp, "evil_ran.txt");
    const evilCmd = path.join(tmp, "evil.cmd");
    fs.writeFileSync(evilCmd, `@echo off\r\necho HACKED > "${evilMarker}"\r\n`);
    const shimReject = runCheckTool(["--cli-path", evilCmd, "--json"]);
    expect(shimReject.status).toBe(3);
    expect(shimReject.json.diagnostics[0].code).toBe("UNSUPPORTED_SHIM_LAYOUT");
    expect(fs.existsSync(evilMarker)).toBe(false);

    // Injection-looking path fails closed with Exit 3 without shell evaluation
    const injMarker = path.join(tmp, "inj_ran.txt");
    const injRes = runCheckTool(["--cli-path", `${fakeCliPath}; echo X > ${injMarker}`, "--json"]);
    expect(injRes.status).toBe(3);
    expect(fs.existsSync(injMarker)).toBe(false);

    // NODE_OPTIONS (including mixed-case on Windows, `O15`) stripped from child env
    const nodeOptLog = path.join(tmp, "env-check.jsonl");
    const nodeOptEnv: Record<string, string> = {
      FAKE_CLI_MODE: "ai-ready",
      FAKE_CLI_LOG_FILE: nodeOptLog,
      NODE_OPTIONS: "--title=should-be-stripped",
    };
    if (process.platform === "win32") {
      nodeOptEnv.Node_Options = "--title=mixed-case-should-be-stripped";
    }
    const nodeOptRes = runCheckTool(["--cli-path", fakeCliPath, "--mode", "local", "--json"], {
      env: nodeOptEnv,
    });
    expect(nodeOptRes.status).toBe(0);
    const childCalls = fs
      .readFileSync(nodeOptLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l));
    expect(childCalls.every((c: { envHasNodeOptions: boolean }) => c.envHasNodeOptions === false)).toBe(true);

    // TOOL-SEC-02: synthetic token inside child JSON/stderr/version is NEVER echoed (Exit 0, Exit 3, Exit 4, Exit 5)
    const synthSecret = ["syn", "thetic", "secret", "value", "987654321"].join("-");
    const versionSuffixRes = runCheckTool(["--cli-path", fakeCliPath, "--mode", "local", "--json"], {
      env: { FAKE_CLI_MODE: "version-suffix-secret", FAKE_SYNTH_SECRET: synthSecret },
    });
    expect(versionSuffixRes.status).toBe(3);
    expect(versionSuffixRes.json.diagnostics[0].code).toBe("CLI_INCOMPATIBLE");
    expect(versionSuffixRes.json.cli.version).toBeNull();
    expect(versionSuffixRes.stdout).not.toContain(synthSecret);
    expect(versionSuffixRes.stderr).not.toContain(synthSecret);

    const leakAiNotReady = runCheckTool(["--cli-path", fakeCliPath, "--mode", "ai", "--json"], {
      env: { FAKE_CLI_MODE: "secret-echo-ai-fail", FAKE_SYNTH_SECRET: synthSecret },
    });
    expect(leakAiNotReady.status).toBe(4);
    expect(leakAiNotReady.stdout).not.toContain(synthSecret);
    expect(leakAiNotReady.stderr).not.toContain(synthSecret);

    const leakChildFail = runCheckTool(["--cli-path", fakeCliPath, "--mode", "ai", "--json"], {
      env: { FAKE_CLI_MODE: "secret-echo", FAKE_SYNTH_SECRET: synthSecret },
    });
    expect(leakChildFail.status).toBe(5);
    expect(leakChildFail.stdout).not.toContain(synthSecret);
    expect(leakChildFail.stderr).not.toContain(synthSecret);
  }, 45_000);

  it("TOOL-LIMIT-01: aborts oversized stdout/stderr, pipe-holding SIGTERM-ignoring descendants, and stalled process trees cleanly", async () => {
    const tmp = makeTempDir("lc-limit-");
    const decoyTaskkillMarker = path.join(tmp, "decoy_taskkill_ran.txt");
    if (process.platform === "win32") {
      fs.writeFileSync(path.join(tmp, "taskkill.cmd"), `@echo off\r\necho DECOY > "${decoyTaskkillMarker}"\r\n`);
    }

    const bigOut = runCheckTool(["--cli-path", fakeCliPath, "--json"], {
      env: { FAKE_CLI_MODE: "oversized-stdout" },
    });
    expect(bigOut.status).toBe(5);
    expect(bigOut.json.diagnostics[0].code).toBe("SUBPROCESS_OUTPUT_EXCEEDED");

    const bigErr = runCheckTool(["--cli-path", fakeCliPath, "--json"], {
      env: { FAKE_CLI_MODE: "oversized-stderr" },
    });
    expect(bigErr.status).toBe(5);
    expect(bigErr.json.diagnostics[0].code).toBe("SUBPROCESS_OUTPUT_EXCEEDED");

    // A05 CRITICAL Negative Control: child spawns SIGTERM-ignoring descendant holding inherited stdout/stderr pipes, then exceeds 1 MiB
    const descPidFile = path.join(tmp, "desc-overflow.pid");
    const descStart = Date.now();
    try {
      const descOverflow = runCheckTool(["--cli-path", fakeCliPath, "--json"], {
        env: {
          FAKE_CLI_MODE: "descendant-oversized-stdout",
          FAKE_DESC_PID_FILE: descPidFile,
          PATH: `${tmp}${path.delimiter}${process.env.PATH ?? ""}`,
          Path: `${tmp}${path.delimiter}${process.env.Path ?? ""}`,
        },
        timeoutMs: 12_000,
      });
      const descElapsed = Date.now() - descStart;
      expect(descOverflow.status).toBe(5);
      expect(descOverflow.json?.diagnostics[0].code).toBe("SUBPROCESS_OUTPUT_EXCEEDED");
      expect(descElapsed).toBeLessThan(6_000);
      expect(fs.existsSync(decoyTaskkillMarker)).toBe(false);
      if (fs.existsSync(descPidFile)) {
        const descPid = Number.parseInt(fs.readFileSync(descPidFile, "utf8").trim(), 10);
        if (Number.isInteger(descPid) && descPid > 0) {
          if (isPidLive(descPid)) leakedPids.add(descPid);
          expect(isPidLive(descPid)).toBe(false);
        }
      }
    } finally {
      if (fs.existsSync(descPidFile)) {
        const dp = Number.parseInt(fs.readFileSync(descPidFile, "utf8").trim(), 10);
        if (Number.isInteger(dp) && dp > 0 && isPidLive(dp)) {
          try { process.kill(dp, "SIGKILL"); } catch {}
        }
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 15));

    // Stalled parent + cooperating SIGTERM-ignoring descendant killed within 25s + bounded cleanup window
    const stallPidFile = path.join(tmp, "desc-stall.pid");
    const startedAt = Date.now();
    try {
      const stalled = runCheckTool(["--cli-path", fakeCliPath, "--json"], {
        env: { FAKE_CLI_MODE: "stall-sigterm-ignore-descendant", FAKE_DESC_PID_FILE: stallPidFile },
        timeoutMs: 40_000,
      });
      const elapsedMs = Date.now() - startedAt;
      expect(stalled.status).toBe(5);
      expect(stalled.json.diagnostics[0].code).toBe("SUBPROCESS_TIMEOUT");
      expect(elapsedMs).toBeGreaterThanOrEqual(24_000);
      expect(elapsedMs).toBeLessThan(35_000);
      if (fs.existsSync(stallPidFile)) {
        const sp = Number.parseInt(fs.readFileSync(stallPidFile, "utf8").trim(), 10);
        if (Number.isInteger(sp) && sp > 0) {
          if (isPidLive(sp)) leakedPids.add(sp);
          expect(isPidLive(sp)).toBe(false);
        }
      }
    } finally {
      if (fs.existsSync(stallPidFile)) {
        const sp = Number.parseInt(fs.readFileSync(stallPidFile, "utf8").trim(), 10);
        if (Number.isInteger(sp) && sp > 0 && isPidLive(sp)) {
          try { process.kill(sp, "SIGKILL"); } catch {}
        }
      }
    }
  }, 55_000);

  it("TOOL-LIMIT-02: isolated harness verifies Windows termination fails closed on missing taskkill, exit 128/1, spawn error, and killer timeout", () => {
    const tmp = makeTempDir("lc-win-term-harness-");
    const rawSource = fs.readFileSync(checkToolPath, "utf8");
    const winBranchAnchor = [
      "  destroyChildPipes(child);",
      "  if (!pid) return { confirmed: true };",
      "",
      '  if (process.platform === "win32") {',
    ].join("\n");
    const step1 = rawSource.replace(
      winBranchAnchor,
      [
        "  destroyChildPipes(child);",
        "  if (!pid) return { confirmed: true };",
        "",
        '  if (process.env.HARNESS_WIN_TERM_MODE ? true : process.platform === "win32") {',
      ].join("\n"),
    );
    expect(step1).not.toBe(rawSource);
    const step2 = step1.replace(
      "const taskkillPath = resolveTrustedWindowsTaskkillPath();",
      'const taskkillPath = process.env.HARNESS_WIN_TERM_MODE === "missing" ? null : process.env.HARNESS_WIN_TERM_MODE ? process.execPath : resolveTrustedWindowsTaskkillPath();',
    );
    expect(step2).not.toBe(step1);
    const patched = step2.replace(
      'killer = spawn(taskkillPath, ["/PID", String(pid), "/T", "/F"], {\n          shell: false,\n          windowsHide: true,\n          stdio: "ignore",\n        });',
      'const __hm = process.env.HARNESS_WIN_TERM_MODE;\n        if (__hm === "error") {\n          killer = spawn("nonexistent-harness-taskkill-exe-12345", [], { shell: false, windowsHide: true, stdio: "ignore" });\n        } else {\n          const __kArgs = __hm === "exit128" ? ["-e", "process.exit(128)"] : __hm === "exit1" ? ["-e", "process.exit(1)"] : __hm === "timeout" ? ["-e", "setInterval(() => {}, 1000)"] : ["/PID", String(pid), "/T", "/F"];\n          killer = spawn(taskkillPath, __kArgs, { shell: false, windowsHide: true, stdio: "ignore" });\n        }',
    );
    expect(patched).not.toBe(step2);
    const harnessScriptPath = path.join(tmp, "harness-check-tool.mjs");
    fs.writeFileSync(harnessScriptPath, patched, "utf8");

    for (const modeName of ["missing", "exit128", "exit1", "error", "timeout"] as const) {
      const started = Date.now();
      const res = runCheckTool(["--cli-path", fakeCliPath, "--json"], {
        scriptPath: harnessScriptPath,
        env: {
          FAKE_CLI_MODE: "oversized-stdout-fast-exit",
          HARNESS_WIN_TERM_MODE: modeName,
        },
        timeoutMs: 15_000,
      });
      const elapsed = Date.now() - started;

      expect(res.status).toBe(5);
      expect(res.stderr).toBe("");
      const stdoutLines = res.stdout.trim().split(/\r?\n/);
      expect(stdoutLines).toHaveLength(1);
      expect(res.json).not.toBeNull();
      expect(res.json.success).toBe(false);
      expect(res.json.diagnostics.map((d: { code: string }) => d.code)).toEqual([
        "SUBPROCESS_TERMINATION_UNCONFIRMED",
      ]);
      if (modeName === "timeout") {
        expect(elapsed).toBeGreaterThanOrEqual(2_500);
        expect(elapsed).toBeLessThan(8_000);
      }
    }
  }, 45_000);
});
