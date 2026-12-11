import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const cliPkgMeta = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "packages", "cli", "package.json"), "utf8"),
) as { version: string; os?: string[] };
const cliVersion = cliPkgMeta.version;
const tgzName = `logo-crafter-cli-${cliVersion}.tgz`;
const zipName = `logo-crafter-skill-${cliVersion}.zip`;
const exeName = `logo-crafter-setup-${cliVersion}-win-x64.exe`;
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("TASK-006 Release Documentation, Manifest Integrity & Safe Overwrite Guard", () => {
  it("RELEASE-DOCS-01: verifies all required release/user docs, R70-R81 risk register entries, unpublished status, and safe release dir guard", async () => {
    const requiredDocs = [
      "README.md",
      "LICENSE",
      "THIRD-PARTY-NOTICES.md",
      "packages/cli/README.md",
      "packages/cli/LICENSE",
      "packages/cli/THIRD-PARTY-NOTICES.md",
      "scripts/release-assets/SKILL-DISTRIBUTION-README.md",
      "docs/user-guide.md",
      "docs/release-checklist.md",
      "docs/roadmap.md",
      "docs/architecture.md",
      "docs/license-audit.md",
      "docs/security-policy.md",
      "docs/risk-register.md",
      "docs/work-orders/TASK-006.md",
    ];
    for (const rel of requiredDocs) {
      expect(fs.existsSync(path.join(repoRoot, ...rel.split("/")))).toBe(true);
    }

    const rootReadme = fs.readFileSync(path.join(repoRoot, "README.md"), "utf8");
    const cliReadme = fs.readFileSync(path.join(repoRoot, "packages", "cli", "README.md"), "utf8");
    const userGuide = fs.readFileSync(path.join(repoRoot, "docs", "user-guide.md"), "utf8");
    const checklist = fs.readFileSync(path.join(repoRoot, "docs", "release-checklist.md"), "utf8");
    const riskReg = fs.readFileSync(path.join(repoRoot, "docs", "risk-register.md"), "utf8");

    expect(cliReadme).toContain("published: false");
    expect(cliReadme).toContain(tgzName);
    expect(cliReadme).toContain("trademark");
    expect(userGuide).toContain("published");
    expect(userGuide).toContain("trademark");
    expect(userGuide).toContain("billing telemetry");
    expect(checklist).toContain("Not Published");
    if (cliVersion === "0.1.0") {
      expect(rootReadme).toContain("TASK-006");
    } else {
      expect(rootReadme).toContain(tgzName);
      expect(rootReadme).toContain(exeName);
    }

    for (let id = 70; id <= 81; id++) {
      expect(riskReg).toContain(`\`R${id}\``);
    }

    const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    expect(rootPkg.scripts["release:build"]).toBeDefined();
    expect(rootPkg.scripts["release:verify"]).toBeDefined();
    expect(rootPkg.scripts["release:licenses"]).toBeDefined();
    expect(rootPkg.scripts["test:release"]).toBeDefined();

    // Verify safe release output overwrite protection + manifest published=false
    const buildMod = (await import(pathToFileURL(path.join(repoRoot, "scripts", "build-release.mjs")).href)) as {
      buildReleaseArtifacts: (opts?: Record<string, unknown>) => Promise<{ manifestPath: string }>;
    };
    const outDir = makeTempDir("lc-safe-guard-");
    const built = await buildMod.buildReleaseArtifacts({ outDir, cleanBuild: false });
    const manifest = JSON.parse(fs.readFileSync(built.manifestPath, "utf8"));
    expect(manifest.published).toBe(false);
    expect(manifest.stage).toBe("build-stage");
    expect(manifest.manifestSha256).toBeUndefined();

    // Repeated same-version build-stage replacement succeeds cleanly
    const builtAgain = await buildMod.buildReleaseArtifacts({ outDir, cleanBuild: false });
    expect(JSON.parse(fs.readFileSync(builtAgain.manifestPath, "utf8")).stage).toBe("build-stage");

    // Unrecognized user file blocks overwrite & remains preserved
    const userFile = path.join(outDir, "unrecognized-user-file.txt");
    fs.writeFileSync(userFile, "do not overwrite", "utf8");
    await expect(buildMod.buildReleaseArtifacts({ outDir, cleanBuild: false })).rejects.toThrow(/unrecognized/i);
    expect(fs.readFileSync(userFile, "utf8")).toBe("do not overwrite");
    fs.rmSync(userFile, { force: true });

    // B09/A10 negative controls: incomplete/superficial recognized-name artifacts must NOT be overwritten
    // 1. Standalone SHA256SUMS.txt arbitrary text
    const arbOutDir = makeTempDir("lc-arb-guard-");
    const arbSums = path.join(arbOutDir, "SHA256SUMS.txt");
    fs.writeFileSync(arbSums, "user personal notes not checksums\n", "utf8");
    await expect(buildMod.buildReleaseArtifacts({ outDir: arbOutDir, cleanBuild: false })).rejects.toThrow(/incomplete|missing required/i);
    expect(fs.readFileSync(arbSums, "utf8")).toBe("user personal notes not checksums\n");

    // 2. Standalone fake CLI tarball with gzip magic header bytes (`0x1f, 0x8b, 0x08`) + ordinary text (B09 reproducer)
    const fakeGzipDir = makeTempDir("lc-arbtgz-guard-");
    const fakeGzipPath = path.join(fakeGzipDir, tgzName);
    const fakeGzipBytes = Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08]), Buffer.from("not a valid archive", "utf8")]);
    fs.writeFileSync(fakeGzipPath, fakeGzipBytes);
    await expect(buildMod.buildReleaseArtifacts({ outDir: fakeGzipDir, cleanBuild: false })).rejects.toThrow(/incomplete|missing required/i);
    expect(Buffer.compare(fs.readFileSync(fakeGzipPath), fakeGzipBytes)).toBe(0);

    // Standalone fake Windows installer .exe must also reject without overwriting
    const fakeStandaloneExeDir = makeTempDir("lc-arbexe-guard-");
    const fakeExePath = path.join(fakeStandaloneExeDir, exeName);
    const fakeExeBytes = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(2046, 0x55)]);
    fs.writeFileSync(fakeExePath, fakeExeBytes);
    await expect(buildMod.buildReleaseArtifacts({ outDir: fakeStandaloneExeDir, cleanBuild: false })).rejects.toThrow(/incomplete|missing required/i);
    expect(Buffer.compare(fs.readFileSync(fakeExePath), fakeExeBytes)).toBe(0);

    // 3. Complete-looking directory where tgz has gzip magic bytes + garbage, Skill ZIP has fake PK/EOCD, or manifest is unrelated JSON
    const copyTree = (src: string, dst: string) => {
      fs.mkdirSync(dst, { recursive: true });
      for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name);
        const d = path.join(dst, e.name);
        if (e.isDirectory()) copyTree(s, d);
        else fs.copyFileSync(s, d);
      }
    };

    const fullFakeTgzDir = makeTempDir("lc-full-faketgz-");
    copyTree(outDir, fullFakeTgzDir);
    const fullFakeTgzPath = path.join(fullFakeTgzDir, tgzName);
    fs.writeFileSync(fullFakeTgzPath, fakeGzipBytes);
    await expect(buildMod.buildReleaseArtifacts({ outDir: fullFakeTgzDir, cleanBuild: false })).rejects.toThrow(/unverified prior release/i);
    expect(Buffer.compare(fs.readFileSync(fullFakeTgzPath), fakeGzipBytes)).toBe(0);

    const fakeZipDir = makeTempDir("lc-fakezip-guard-");
    copyTree(outDir, fakeZipDir);
    const fakeZipBytes = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.alloc(32, 0x42),
      Buffer.from([0x50, 0x4b, 0x05, 0x06]),
      Buffer.alloc(18, 0),
    ]);
    const fakeZipPath = path.join(fakeZipDir, zipName);
    fs.writeFileSync(fakeZipPath, fakeZipBytes);
    await expect(buildMod.buildReleaseArtifacts({ outDir: fakeZipDir, cleanBuild: false })).rejects.toThrow(/unverified prior release/i);
    expect(Buffer.compare(fs.readFileSync(fakeZipPath), fakeZipBytes)).toBe(0);

    const fakeManifestDir = makeTempDir("lc-fakemanifest-");
    const fakeManifestPath = path.join(fakeManifestDir, "release-manifest.json");
    const fakeManifestStr = JSON.stringify({ schemaVersion: 1, taskId: "TASK-006", releaseVersion: cliVersion, published: false });
    fs.writeFileSync(fakeManifestPath, fakeManifestStr, "utf8");
    await expect(buildMod.buildReleaseArtifacts({ outDir: fakeManifestDir, cleanBuild: false })).rejects.toThrow(/incomplete|missing required/i);
    expect(fs.readFileSync(fakeManifestPath, "utf8")).toBe(fakeManifestStr);

    const badSumDir = makeTempDir("lc-badsum-guard-");
    copyTree(outDir, badSumDir);
    const badSumsPath = path.join(badSumDir, "SHA256SUMS.txt");
    const corruptSums = fs.readFileSync(badSumsPath, "utf8").replace(/^[a-f0-9]{64}/m, "0".repeat(64));
    fs.writeFileSync(badSumsPath, corruptSums, "utf8");
    await expect(buildMod.buildReleaseArtifacts({ outDir: badSumDir, cleanBuild: false })).rejects.toThrow(/unverified prior release/i);
    expect(fs.readFileSync(badSumsPath, "utf8")).toBe(corruptSums);

    const noLicDir = makeTempDir("lc-nolic-guard-");
    copyTree(outDir, noLicDir);
    fs.rmSync(path.join(noLicDir, "licenses"), { recursive: true, force: true });
    await expect(buildMod.buildReleaseArtifacts({ outDir: noLicDir, cleanBuild: false })).rejects.toThrow(/incomplete|missing required/i);

    // Valid two-stage pre-build workflow: `audit-licenses` creates licenses/production-dependencies-windows.json, then `buildReleaseArtifacts` succeeds
    const preAuditDir = makeTempDir("lc-preaudit-guard-");
    const preLicDir = path.join(preAuditDir, "licenses");
    fs.mkdirSync(preLicDir, { recursive: true });
    const srcLicName = "production-dependencies-windows.json";
    fs.copyFileSync(path.join(outDir, "licenses", srcLicName), path.join(preLicDir, srcLicName));
    const preBuilt = await buildMod.buildReleaseArtifacts({ outDir: preAuditDir, cleanBuild: false });
    expect(fs.existsSync(preBuilt.manifestPath)).toBe(true);

    // Incomplete artifact-only mix (licenses + .tgz without manifest/sums/zip) still rejects
    const mixIncomplete = makeTempDir("lc-mix-guard-");
    fs.mkdirSync(path.join(mixIncomplete, "licenses"), { recursive: true });
    fs.copyFileSync(path.join(outDir, "licenses", srcLicName), path.join(mixIncomplete, "licenses", srcLicName));
    fs.writeFileSync(path.join(mixIncomplete, tgzName), fakeGzipBytes);
    await expect(buildMod.buildReleaseArtifacts({ outDir: mixIncomplete, cleanBuild: false })).rejects.toThrow(/incomplete|missing required/i);

    // B10/A12 negative controls: malformed `packages: [null]` in licenses-only dir & non-JSON audit in stage-build dir reject without overwrite
    const fakeNullAuditDir = makeTempDir("lc-nullaudit-guard-");
    fs.mkdirSync(path.join(fakeNullAuditDir, "licenses"), { recursive: true });
    const fakeNullAuditPath = path.join(fakeNullAuditDir, "licenses", "production-dependencies-windows.json");
    const fakeNullPayload = JSON.stringify({
      platform: "windows",
      mode: "monorepo-prod",
      unresolvedCount: 0,
      packageCount: 1,
      packages: [null],
    });
    fs.writeFileSync(fakeNullAuditPath, fakeNullPayload, "utf8");
    await expect(buildMod.buildReleaseArtifacts({ outDir: fakeNullAuditDir, cleanBuild: false })).rejects.toThrow(/schema|metadata|invalid/i);
    expect(fs.readFileSync(fakeNullAuditPath, "utf8")).toBe(fakeNullPayload);

    const stageBadAuditDir = makeTempDir("lc-stagebad-guard-");
    copyTree(outDir, stageBadAuditDir);
    const stageAuditPath = path.join(stageBadAuditDir, "licenses", srcLicName);
    const stageFakeText = "corrupt non-json text pretending to be audit\n";
    fs.writeFileSync(stageAuditPath, stageFakeText, "utf8");
    const stageCrypto = await import("node:crypto");
    const stageSumsTargets = [
      tgzName,
      zipName,
      "release-manifest.json",
      `licenses/${srcLicName}`,
    ];
    const recompStageSums =
      stageSumsTargets
        .map((r) => `${stageCrypto.createHash("sha256").update(fs.readFileSync(path.join(stageBadAuditDir, ...r.split("/")))).digest("hex")}  ${r}`)
        .join("\n") + "\n";
    fs.writeFileSync(path.join(stageBadAuditDir, "SHA256SUMS.txt"), recompStageSums, "utf8");
    await expect(buildMod.buildReleaseArtifacts({ outDir: stageBadAuditDir, cleanBuild: false })).rejects.toThrow(/unverified prior release/i);
    expect(fs.readFileSync(stageAuditPath, "utf8")).toBe(stageFakeText);

    // Symlink at recognized filename (e.g. SHA256SUMS.txt -> outside file) must reject WITHOUT mutating outside target
    const outsideDir = makeTempDir("lc-outside-target-");
    const outsideVictim = path.join(outsideDir, "victim.txt");
    fs.writeFileSync(outsideVictim, "ORIGINAL_OUTSIDE_SECRET_CONTENT", "utf8");

    const symOutDir = makeTempDir("lc-sym-guard-");
    const symSums = path.join(symOutDir, "SHA256SUMS.txt");
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideVictim, symSums, "file");
      symlinkCreated = true;
    } catch {
      // Unprivileged Windows without Developer Mode may disallow file symlinks; directory junction still fails safely
      const symLicDir = path.join(symOutDir, "licenses");
      fs.symlinkSync(outsideDir, symLicDir, "junction");
      symlinkCreated = true;
    }
    expect(symlinkCreated).toBe(true);
    await expect(buildMod.buildReleaseArtifacts({ outDir: symOutDir, cleanBuild: false })).rejects.toThrow(/symlink|unsafe/i);
    expect(fs.readFileSync(outsideVictim, "utf8")).toBe("ORIGINAL_OUTSIDE_SECRET_CONTENT");
  }, 120_000);
});
