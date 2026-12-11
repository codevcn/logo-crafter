import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const cliPkgMeta = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "packages", "cli", "package.json"), "utf8"),
) as { version: string; os?: string[] };
const cliVersion = cliPkgMeta.version;
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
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

function cleanChildEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    const upper = k.toUpperCase();
    if (v !== undefined && upper !== "NODE_OPTIONS" && upper !== "NODE_PATH") {
      env[k] = v;
    }
  }
  return env;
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

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await new Promise((r) => setTimeout(r, 20));
});

describe("Windows-only License, Native Binary & OFL-1.1 Font Attribution Audit", () => {
  it("LICENSE-01: verifies Windows monorepo and actual clean npm consumer dependency trees contain zero unresolved conflicts", async () => {
    expect(process.platform).toBe("win32");
    const auditMod = (await import(pathToFileURL(path.join(repoRoot, "scripts", "audit-licenses.mjs")).href)) as {
      auditCliDependencies: (opts: {
        rootPkgJsonPath: string;
        fontsDir: string;
        platformName?: string;
        mode?: string;
      }) => {
        unresolvedCount: number;
        packageCount: number;
        rootPackage: { version: string; os: string[] | null };
        packages: Array<{
          name: string;
          version: string;
          spdx: string;
          optional: boolean;
          unresolvedFindings: string[];
          licenseEvidenceType: string;
        }>;
      };
    };

    const buildMod = (await import(pathToFileURL(path.join(repoRoot, "scripts", "build-release.mjs")).href)) as {
      buildReleaseArtifacts: (opts?: Record<string, unknown>) => Promise<{
        cliTarball: { path: string };
      }>;
    };

    const platformName = "windows";
    const monorepoAudit = auditMod.auditCliDependencies({
      rootPkgJsonPath: path.join(repoRoot, "packages", "cli", "package.json"),
      fontsDir: path.join(repoRoot, "packages", "cli", "assets", "fonts"),
      platformName,
      mode: "monorepo-prod",
    });
    expect(monorepoAudit.unresolvedCount).toBe(0);
    expect(monorepoAudit.packageCount).toBeGreaterThanOrEqual(30);
    expect(monorepoAudit.rootPackage.version).toBe(cliVersion);
    if (cliVersion !== "0.1.0") {
      expect(monorepoAudit.rootPackage.os).toEqual(["win32"]);
    }
    expect(monorepoAudit.packages.some((p) => p.name === "potrace")).toBe(false);
    expect(
      monorepoAudit.packages.every(
        (p) => p.spdx !== "GPL-2.0" && p.spdx !== "GPL-2.0-only" && p.spdx !== "GPL-3.0" && p.spdx !== "GPL-3.0-only",
      ),
    ).toBe(true);

    // Audit an actual clean npm-installed consumer tree from built CLI tarball
    const tmp = makeTempDir("lc-lic-consumer-");
    const relDir = path.join(tmp, "release");
    const rel = await buildMod.buildReleaseArtifacts({ outDir: relDir, cleanBuild: false });
    const proj = path.join(tmp, "consumer");
    const cacheDir = path.join(os.tmpdir(), "lc-shared-release-npm-cache");
    const tgzName = `logo-crafter-cli-${cliVersion}.tgz`;
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.copyFileSync(rel.cliTarball.path, path.join(proj, tgzName));
    fs.writeFileSync(
      path.join(proj, "package.json"),
      JSON.stringify({
        name: "consumer-license-audit",
        private: true,
        dependencies: { "@logo-crafter/cli": `file:./${tgzName}` },
      }),
    );

    const npmCli = resolveNpmCliJs();
    await execFileAsync(
      process.execPath,
      [npmCli, "install", "--cache", cacheDir, "--prefer-offline", "--no-audit", "--no-fund", "--quiet"],
      { cwd: proj, env: cleanChildEnv() },
    );

    const consumerAudit = auditMod.auditCliDependencies({
      rootPkgJsonPath: path.join(proj, "node_modules", "@logo-crafter", "cli", "package.json"),
      fontsDir: path.join(proj, "node_modules", "@logo-crafter", "cli", "assets", "fonts"),
      platformName,
      mode: "clean-npm-consumer",
    });
    expect(consumerAudit.unresolvedCount).toBe(0);
    expect(consumerAudit.packages.some((p) => p.name === "sharp")).toBe(true);
    expect(consumerAudit.packages.some((p) => p.name === "jszip")).toBe(true);
    expect(consumerAudit.packages.some((p) => p.name === "@img/sharp-win32-x64" && p.spdx.includes("LGPL-3.0-or-later"))).toBe(true);
    expect(consumerAudit.packages.some((p) => p.name === "@neplex/vectorizer-win32-x64-msvc" && p.spdx === "MIT")).toBe(true);
  }, 120_000);

  it("LICENSE-02: verifies MIT LICENSE, OFL-1.1 Noto Sans hashes, LGPL-3.0-or-later boundary, and THIRD-PARTY-NOTICES sync", () => {
    const rootLicense = fs.readFileSync(path.join(repoRoot, "LICENSE"), "utf8");
    const cliLicense = fs.readFileSync(path.join(repoRoot, "packages", "cli", "LICENSE"), "utf8");
    expect(rootLicense).toBe(cliLicense);
    expect(rootLicense).toContain("MIT License");
    expect(rootLicense).toContain("Copyright (c) 2026 Logo Crafter Contributors");

    const rootNotices = fs.readFileSync(path.join(repoRoot, "THIRD-PARTY-NOTICES.md"), "utf8");
    const cliNotices = fs.readFileSync(path.join(repoRoot, "packages", "cli", "THIRD-PARTY-NOTICES.md"), "utf8");
    expect(rootNotices).toBe(cliNotices);
    expect(rootNotices).toContain("LGPL-3.0-or-later");
    expect(rootNotices).toContain("NotoSans-v2.015");
    expect(rootNotices).toContain("MIT");
    expect(rootNotices).toContain("not formal legal advice");

    const oflBuf = fs.readFileSync(path.join(repoRoot, "packages", "cli", "assets", "fonts", "OFL.txt"));
    expect(crypto.createHash("sha256").update(oflBuf).digest("hex")).toBe(
      "cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a",
    );
    expect(oflBuf.toString("utf8")).toContain("Copyright 2022 The Noto Project Authors");
  });
});
