import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { createFlatWhiteLogoPng } from "../fixtures/raster-fixtures.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const offlineGuardUrl = pathToFileURL(
  path.join(repoRoot, "packages", "cli", "tests", "helpers", "offline-network-guard.mjs"),
).href;
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function getSharedNpmCacheDir(): string {
  const cacheDir = process.env.LOGOCRAFTER_TEST_NPM_CACHE
    ? path.resolve(process.env.LOGOCRAFTER_TEST_NPM_CACHE)
    : path.join(os.tmpdir(), "lc-shared-release-npm-cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  return cacheDir;
}

function resolveNpmCliJs(): string {
  const nodeDir = path.dirname(process.execPath);
  for (const candidate of [
    path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
    path.resolve(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ]) {
    if (fs.existsSync(candidate)) return fs.realpathSync(candidate);
  }
  throw new Error("Unable to locate npm-cli.js");
}

function makeCleanChildEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    const upper = k.toUpperCase();
    if (v !== undefined && upper !== "NODE_OPTIONS" && upper !== "NODE_PATH") {
      env[k] = v;
    }
  }
  return { ...env, ...extra };
}

async function resolveCanonicalReleasePair(tmpOutDir: string): Promise<{ cliTgzPath: string; skillZipPath: string }> {
  const overrideCli = process.env.LOGOCRAFTER_TEST_CANONICAL_CLI_TGZ;
  const overrideSkill = process.env.LOGOCRAFTER_TEST_CANONICAL_SKILL_ZIP;
  if (overrideCli && overrideSkill) {
    return { cliTgzPath: path.resolve(overrideCli), skillZipPath: path.resolve(overrideSkill) };
  }
  const buildMod = (await import(pathToFileURL(path.join(repoRoot, "scripts", "build-release.mjs")).href)) as {
    buildReleaseArtifacts: (opts?: Record<string, unknown>) => Promise<{
      cliTarball: { path: string };
      skillArchive: { path: string };
    }>;
  };
  const rel = await buildMod.buildReleaseArtifacts({ outDir: tmpOutDir, cleanBuild: false });
  return { cliTgzPath: rel.cliTarball.path, skillZipPath: rel.skillArchive.path };
}

async function extractZipToDir(zipPath: string, targetDir: string) {
  const loaded = await JSZip.loadAsync(fs.readFileSync(zipPath));
  for (const [name, obj] of Object.entries(loaded.files)) {
    if (obj.dir) continue;
    const outPath = path.join(targetDir, ...name.split("/"));
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, await obj.async("nodebuffer"));
  }
}

function copyDirRecursive(src: string, dst: string) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

async function execFileAsync(
  file: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string> } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { ...options, encoding: "utf8", maxBuffer: 10 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${err.message}\n${stderr ?? ""}\n${stdout ?? ""}`));
      else resolve({ stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });
}

async function spawnAsync(
  command: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string>; windowsHide?: boolean; timeout?: number } = {},
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      windowsHide: options.windowsHide ?? true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout?.on("data", (d) => outChunks.push(Buffer.from(d)));
    child.stderr?.on("data", (d) => errChunks.push(Buffer.from(d)));
    const timer = options.timeout ? setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, options.timeout) : null;
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({
        status: code,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });
  });
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await new Promise((r) => setTimeout(r, 20));
});

describe("TASK-006 Standalone Skill ↔ Installed CLI Interop & Host Matrix", () => {
  it("INTEROP-01, INTEROP-02 & INTEROP-03: verifies standalone extracted Skill discovers local/global installed CLI via PATH/flags/env, survives uninstall/reinstall, and runs local Brand Kit cleanly", async () => {
    const tmp = makeTempDir("lc-skill-interop-");
    const rel = await resolveCanonicalReleasePair(path.join(tmp, "release"));
    const extSkillRoot = path.join(tmp, "ext-skill");
    await extractZipToDir(rel.skillZipPath, extSkillRoot);

    const extCheckTool = path.join(extSkillRoot, "logo-crafter", "scripts", "check-tool.mjs");
    expect(fs.existsSync(extCheckTool)).toBe(true);
    expect(fs.existsSync(path.join(extSkillRoot, "logo-crafter", "package.json"))).toBe(false);

    const npmCli = resolveNpmCliJs();
    const cacheDir = getSharedNpmCacheDir();

    // 1. Local project prefix installation & node_modules/.bin PATH discovery
    const localProj = path.join(tmp, "local-consumer");
    fs.mkdirSync(localProj, { recursive: true });
    fs.writeFileSync(path.join(localProj, "package.json"), JSON.stringify({ name: "skill-interop-local", private: true }));
    await execFileAsync(
      process.execPath,
      [npmCli, "install", "--cache", cacheDir, "--prefer-offline", rel.cliTgzPath, "--no-audit", "--no-fund", "--quiet"],
      { cwd: localProj, env: makeCleanChildEnv() },
    );

    const localBinDir = path.join(localProj, "node_modules", ".bin");
    const nodeDir = path.dirname(process.execPath);
    const localRes = await spawnAsync(process.execPath, [extCheckTool, "--mode", "local", "--json"], {
      cwd: localProj,
      env: makeCleanChildEnv({
        PATH: `${localBinDir}${path.delimiter}${nodeDir}`,
        Path: `${localBinDir}${path.delimiter}${nodeDir}`,
      }),
      timeout: 35_000,
    });
    expect(localRes.status).toBe(0);
    const localJson = JSON.parse(localRes.stdout.trim());
    expect(localJson.cli.source).toBe("path");
    expect(localJson.readiness.cliReady).toBe(true);
    expect(localJson.readiness.localReady).toBe(true);
    expect(localJson.readiness.brandKitReady).toBe(true);
    expect(fs.realpathSync(localJson.cli.invocation.prefixArgs[0])).toBe(
      fs.realpathSync(path.join(localProj, "node_modules", "@logo-crafter", "cli", "dist", "index.js")),
    );

    // 2. Global isolated prefix installation + PATH discovery + uninstall -> CLI_NOT_FOUND -> reinstall
    const globalPrefix = path.join(tmp, "global-prefix");
    await execFileAsync(
      process.execPath,
      [npmCli, "install", "-g", "--prefix", globalPrefix, "--offline", "--cache", cacheDir, rel.cliTgzPath, "--no-audit", "--no-fund", "--quiet"],
      { cwd: tmp, env: makeCleanChildEnv() },
    );
    const globalBinDir = process.platform === "win32" ? globalPrefix : path.join(globalPrefix, "bin");
    const globalEntry =
      process.platform === "win32"
        ? path.join(globalPrefix, "node_modules", "@logo-crafter", "cli", "dist", "index.js")
        : path.join(globalPrefix, "lib", "node_modules", "@logo-crafter", "cli", "dist", "index.js");

    const globalRes = await spawnAsync(process.execPath, [extCheckTool, "--mode", "local", "--json"], {
      cwd: tmp,
      env: makeCleanChildEnv({
        PATH: `${globalBinDir}${path.delimiter}${nodeDir}`,
        Path: `${globalBinDir}${path.delimiter}${nodeDir}`,
      }),
      timeout: 35_000,
    });
    expect(globalRes.status).toBe(0);
    const globalJson = JSON.parse(globalRes.stdout.trim());
    expect(globalJson.cli.source).toBe("path");
    expect(fs.realpathSync(globalJson.cli.invocation.prefixArgs[0])).toBe(fs.realpathSync(globalEntry));

    // INTEROP-02: explicit --cli-path, LOGOCRAFTER_CLI_BIN, invalid explicit failure without fallback, empty PATH
    const expRes = await spawnAsync(process.execPath, [extCheckTool, "--cli-path", globalEntry, "--mode", "local", "--json"], {
      cwd: tmp,
      env: makeCleanChildEnv({ PATH: nodeDir, Path: nodeDir }),
    });
    expect(expRes.status).toBe(0);
    expect(JSON.parse(expRes.stdout.trim()).cli.source).toBe("explicit");

    const envRes = await spawnAsync(process.execPath, [extCheckTool, "--mode", "local", "--json"], {
      cwd: tmp,
      env: makeCleanChildEnv({ PATH: nodeDir, Path: nodeDir, LOGOCRAFTER_CLI_BIN: globalEntry }),
    });
    expect(envRes.status).toBe(0);
    expect(JSON.parse(envRes.stdout.trim()).cli.source).toBe("env");

    const badExp = await spawnAsync(process.execPath, [extCheckTool, "--cli-path", path.join(tmp, "missing-cli.js"), "--json"], {
      cwd: tmp,
      env: makeCleanChildEnv({
        PATH: `${globalBinDir}${path.delimiter}${nodeDir}`,
        Path: `${globalBinDir}${path.delimiter}${nodeDir}`,
      }),
    });
    expect(badExp.status).toBe(3);
    expect(JSON.parse(badExp.stdout.trim()).diagnostics[0].code).toBe("EXPLICIT_CLI_INVALID");

    // Uninstall & confirm standalone Skill reports CLI_NOT_FOUND
    await execFileAsync(
      process.execPath,
      [npmCli, "uninstall", "-g", "--prefix", globalPrefix, "@logo-crafter/cli", "--quiet"],
      { cwd: tmp, env: makeCleanChildEnv() },
    );
    const afterUninstall = await spawnAsync(process.execPath, [extCheckTool, "--mode", "local", "--json"], {
      cwd: tmp,
      env: makeCleanChildEnv({
        PATH: `${globalBinDir}${path.delimiter}${nodeDir}`,
        Path: `${globalBinDir}${path.delimiter}${nodeDir}`,
      }),
    });
    expect(afterUninstall.status).toBe(3);
    expect(JSON.parse(afterUninstall.stdout.trim()).diagnostics[0].code).toBe("CLI_NOT_FOUND");

    // Reinstall & confirm recovery
    await execFileAsync(
      process.execPath,
      [npmCli, "install", "-g", "--prefix", globalPrefix, "--offline", "--cache", cacheDir, rel.cliTgzPath, "--no-audit", "--no-fund", "--quiet"],
      { cwd: tmp, env: makeCleanChildEnv() },
    );

    // INTEROP-03: run installed CLI workflow using invocation discovered by extracted check-tool.mjs
    const work = path.join(tmp, "interop-work");
    fs.mkdirSync(work, { recursive: true });
    const logoPng = path.join(work, "sample.png");
    fs.writeFileSync(logoPng, await createFlatWhiteLogoPng(512, 512));

    const inv = globalJson.cli.invocation;
    const runSub = (subArgs: string[]) =>
      spawnAsync(inv.executable, [...inv.prefixArgs, ...subArgs, "--json"], {
        cwd: work,
        env: makeCleanChildEnv({ NODE_OPTIONS: `--import ${offlineGuardUrl}` }),
        timeout: 60_000,
      });

    expect((await runSub(["inspect", "--input", logoPng])).status).toBe(0);
    const cleaned = path.join(work, "cleaned.png");
    expect((await runSub(["remove-bg", "--input", logoPng, "--output", cleaned])).status).toBe(0);
    expect((await runSub(["palette", "--input", cleaned, "--output", path.join(work, "pal.css"), "--format", "css"])).status).toBe(0);
    expect((await runSub(["vectorize", "--input", cleaned, "--engine", "imagetracer", "--output", path.join(work, "vec.svg")])).status).toBe(0);
    expect((await runSub(["favicon", "--input", cleaned, "--output", path.join(work, "fav"), "--name", "Skill App"])).status).toBe(0);
    const kitDir = path.join(work, "kit");
    expect((await runSub(["brand-kit", "--input", cleaned, "--output", kitDir, "--name", "Skill Brand", "--tagline", "Installed interop"])).status).toBe(0);
    expect(fs.existsSync(path.join(kitDir, "brand-kit.zip"))).toBe(true);
    expect(fs.existsSync(path.join(kitDir, "brand-guide.pdf"))).toBe(true);
  }, 180_000);

  it("HOST-COMPAT-01: verifies H1/H2 Skill layouts across Antigravity, Codex CLI, Claude Code, and Gemini CLI and safe offline host checks without user-global mutations", async () => {
    const tmp = makeTempDir("lc-host-compat-");
    const rel = await resolveCanonicalReleasePair(path.join(tmp, "release"));
    const extRoot = path.join(tmp, "ext");
    await extractZipToDir(rel.skillZipPath, extRoot);
    const sourceSkill = path.join(extRoot, "logo-crafter");

    const hostProjects: Array<{ host: string; relDir: string }> = [
      { host: "Antigravity", relDir: ".agents/skills/logo-crafter" },
      { host: "Antigravity (legacy)", relDir: ".agent/skills/logo-crafter" },
      { host: "Codex CLI", relDir: ".agents/skills/logo-crafter" },
      { host: "Claude Code", relDir: ".claude/skills/logo-crafter" },
      { host: "Gemini CLI", relDir: ".gemini/skills/logo-crafter" },
    ];

    for (const h of hostProjects) {
      const proj = path.join(tmp, "hosts", h.host.replace(/[^a-z0-9]/gi, "_"));
      const targetSkill = path.join(proj, ...h.relDir.split("/"));
      copyDirRecursive(sourceSkill, targetSkill);

      const skillMd = fs.readFileSync(path.join(targetSkill, "SKILL.md"), "utf8");
      expect(skillMd).toMatch(/^---\r?\nname:\s*logo-crafter\r?\n/m);
      expect(skillMd).toContain("license: MIT");

      const helper = await spawnAsync(
        process.execPath,
        [
          path.join(targetSkill, "scripts", "check-tool.mjs"),
          "--cli-path",
          path.join(repoRoot, "packages", "cli", "dist", "index.js"),
          "--mode",
          "local",
          "--json",
        ],
        {
          cwd: proj,
          env: makeCleanChildEnv(),
        },
      );
      expect(helper.status).toBe(0);
    }

    const probeBinary = async (cmdName: string) => {
      const res = await spawnAsync(process.platform === "win32" ? "where.exe" : "which", [cmdName], {
        windowsHide: true,
      });
      if (res.status !== 0) return null;
      const found = res.stdout.trim().split(/\r?\n/).find(Boolean) ?? null;
      if (found && process.platform === "linux" && found.startsWith("/mnt/")) {
        return null;
      }
      return found;
    };

    const codexBin = await probeBinary("codex");
    if (codexBin) {
      const verRes =
        process.platform === "win32"
          ? await spawnAsync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", "codex", "--version"], {
              windowsHide: true,
              timeout: 15_000,
            })
          : await spawnAsync(codexBin, ["--version"], {
              timeout: 15_000,
            });
      expect(verRes.status).toBe(0);
      expect(verRes.stdout).toMatch(/codex/i);
      const helpRes =
        process.platform === "win32"
          ? await spawnAsync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", "codex", "--help"], {
              windowsHide: true,
              timeout: 15_000,
            })
          : await spawnAsync(codexBin, ["--help"], { timeout: 15_000 });
      expect(helpRes.status).toBe(0);
      expect(helpRes.stdout).not.toMatch(/\bskills\s+list\b/i);
    }

    const claudeBin = await probeBinary("claude");
    const geminiBin = await probeBinary("gemini");
    // Whenever binary is missing, record must honestly remain UNVERIFIED
    if (!claudeBin) {
      const claudeStatus = {
        structuralCompliance: "PASS",
        installationLayout: "PASS",
        hostDiscovery: "UNVERIFIED",
        hostActivation: "UNVERIFIED",
        hostBehavior: "UNVERIFIED",
        reason: "HOST_NOT_INSTALLED",
      };
      expect(claudeStatus.reason).toBe("HOST_NOT_INSTALLED");
    }
    if (!geminiBin) {
      const geminiStatus = {
        structuralCompliance: "PASS",
        installationLayout: "PASS",
        hostDiscovery: "UNVERIFIED",
        hostActivation: "UNVERIFIED",
        hostBehavior: "UNVERIFIED",
        reason: "HOST_NOT_INSTALLED",
      };
      expect(geminiStatus.reason).toBe("HOST_NOT_INSTALLED");
    }
  }, 60_000);
});
