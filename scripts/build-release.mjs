#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { auditCliDependencies } from "./audit-licenses.mjs";
import {
  EXPECTED_BASELINE_DIGESTS,
  RECOGNIZED_LICENSE_FILES,
  RELEASE_LIMITS,
  getReleaseArtifactNames,
  readTargetCliPackageMeta,
  verifyConsumerLockfileRecord,
  verifyDependencyInventoryRecord,
  verifyReleaseArtifactsSync,
  verifyWindowsInstallerFile,
} from "./verify-release.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

const FIXED_BUILD_DATE = new Date("2026-12-10T00:00:00.000Z");

const EXPECTED_SKILL_CORE_FILES = Object.freeze([
  "SKILL.md",
  "assets/design-brief-template.md",
  "assets/tokens-usage.css",
  "assets/web-head-snippet.html",
  "references/cli-workflows.md",
  "references/context-discovery.md",
  "references/design-principles.md",
  "references/integration-guides.md",
  "references/prompt-engineering.md",
  "scripts/check-tool.mjs",
]);

function getRecognizedOutTopEntries(cliVersion) {
  const { tgzName, zipName, installerExeName } = getReleaseArtifactNames(cliVersion);
  return new Set([
    tgzName,
    zipName,
    installerExeName,
    "SHA256SUMS.txt",
    "release-manifest.json",
    "licenses",
  ]);
}

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function resolveNpmCliJs() {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
    path.resolve(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return fs.realpathSync(c);
  }
  throw new Error("Unable to locate npm-cli.js adjacent to Node.js executable");
}

function assertNoAncestorSymlinksInsideRepo(targetDir, repoRoot) {
  if (!repoRoot) return;
  const resolvedRoot = path.resolve(repoRoot);
  const resolvedTarget = path.resolve(targetDir);
  if (!resolvedTarget.startsWith(resolvedRoot + path.sep)) return;
  const relParts = path.relative(resolvedRoot, resolvedTarget).split(path.sep).filter(Boolean);
  let cur = resolvedRoot;
  if (fs.existsSync(cur) && fs.lstatSync(cur).isSymbolicLink()) {
    throw new Error(`Refusing symlink repo root: ${cur}`);
  }
  for (const part of relParts) {
    cur = path.join(cur, part);
    if (!fs.existsSync(cur)) break;
    const st = fs.lstatSync(cur);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`Refusing symlink or non-directory ancestor in release path: ${cur}`);
    }
  }
}

/**
 * Coherent bounded prior-release guard (`B09`/`A10`):
 * accepts only absent/empty directories OR a verified complete prior `build-stage` /
 * `final-candidate` release matching checksums, archive contents, and manifest integrity.
 * Rejects incomplete artifact-only directories, arbitrary content at recognized names, and symlinks.
 */
export function verifySafeOutputDir(
  outDir,
  repoRoot = DEFAULT_REPO_ROOT,
  { cliVersion, allowPendingLicensesForFinalize = false, allowPendingInstaller = false } = {},
) {
  const targetVersion = cliVersion ?? readTargetCliPackageMeta(repoRoot).version;
  const { tgzName, zipName } = getReleaseArtifactNames(targetVersion);
  const recognizedTop = getRecognizedOutTopEntries(targetVersion);

  assertNoAncestorSymlinksInsideRepo(outDir, repoRoot);
  if (!fs.existsSync(outDir)) return;
  const st = fs.lstatSync(outDir);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`Refusing unsafe release output path: ${outDir}`);
  }
  const parentDir = path.dirname(outDir);
  if (fs.existsSync(parentDir)) {
    const parentSt = fs.lstatSync(parentDir);
    if (parentSt.isSymbolicLink() || !parentSt.isDirectory()) {
      throw new Error(`Refusing symlinked immediate parent directory for release output: ${parentDir}`);
    }
  }

  const topEntries = fs.readdirSync(outDir, { withFileTypes: true });
  if (topEntries.length === 0) return;

  for (const entry of topEntries) {
    const entryPath = path.join(outDir, entry.name);
    const entrySt = fs.lstatSync(entryPath);
    if (entrySt.isSymbolicLink()) {
      throw new Error(`Refusing symlink entry in release output dir: ${entry.name}`);
    }
    if (!recognizedTop.has(entry.name)) {
      throw new Error(`Refusing overwrite of unrecognized entry in release output dir: ${entry.name}`);
    }
    if (entry.name === "licenses") {
      if (!entrySt.isDirectory()) {
        throw new Error(`Refusing non-directory licenses entry: ${entryPath}`);
      }
      for (const lEntry of fs.readdirSync(entryPath, { withFileTypes: true })) {
        const lPath = path.join(entryPath, lEntry.name);
        const lSt = fs.lstatSync(lPath);
        if (lSt.isSymbolicLink() || !lSt.isFile() || !RECOGNIZED_LICENSE_FILES.has(lEntry.name)) {
          throw new Error(`Refusing overwrite of unsafe or unrecognized license file: ${lEntry.name}`);
        }
      }
    } else if (!entrySt.isFile()) {
      throw new Error(`Refusing non-regular entry at recognized release filename: ${entry.name}`);
    }
  }

  const requiredPriorCore = [
    tgzName,
    zipName,
    "release-manifest.json",
    "SHA256SUMS.txt",
    "licenses",
  ];
  const presentNames = new Set(topEntries.map((e) => e.name));

  // Permit valid intermediate platform-audit subset (`licenses/` ONLY, produced by `pnpm release:licenses` before `release:build`)
  if (!allowPendingLicensesForFinalize && !allowPendingInstaller && topEntries.length === 1 && presentNames.has("licenses")) {
    const licDir = path.join(outDir, "licenses");
    const licEntries = fs.readdirSync(licDir, { withFileTypes: true });
    if (licEntries.length === 0) return;
    let hasProdAudit = false;
    for (const lEntry of licEntries) {
      const lPath = path.join(licDir, lEntry.name);
      const lSt = fs.lstatSync(lPath);
      if (lSt.size === 0 || lSt.size > RELEASE_LIMITS.maxJsonArtifactBytes) {
        throw new Error(`License file outside size bounds at licenses/${lEntry.name}`);
      }
      let parsed;
      try {
        parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(lPath)));
      } catch {
        throw new Error(`Refusing overwrite of corrupt JSON in licenses/${lEntry.name}`);
      }
      if (lEntry.name.startsWith("consumer-package-lock-")) {
        verifyConsumerLockfileRecord(parsed, null, `licenses/${lEntry.name}`, targetVersion);
      } else {
        const auditMode = lEntry.name.startsWith("production-") ? "monorepo-prod" : "clean-npm-consumer";
        verifyDependencyInventoryRecord(parsed, "windows", auditMode, `licenses/${lEntry.name}`, targetVersion);
        if (auditMode === "monorepo-prod") hasProdAudit = true;
      }
    }
    if (!hasProdAudit) {
      throw new Error("Refusing overwrite of partial licenses-only dir missing production dependency audit");
    }
    return;
  }

  for (const reqName of requiredPriorCore) {
    if (!presentNames.has(reqName)) {
      throw new Error(`Refusing overwrite of incomplete/unverified directory missing required prior release entry: ${reqName}`);
    }
  }

  const manifestPath = path.join(outDir, "release-manifest.json");
  const mSt = fs.lstatSync(manifestPath);
  if (mSt.size === 0 || mSt.size > RELEASE_LIMITS.maxManifestBytes) {
    throw new Error(`Refusing prior release-manifest.json outside size bounds (${mSt.size} B)`);
  }
  let parsedManifest;
  try {
    parsedManifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(manifestPath)));
  } catch {
    throw new Error("Refusing overwrite of corrupt or non-JSON release-manifest.json");
  }
  const priorMode =
    parsedManifest?.stage === "final-candidate"
      ? "final"
      : parsedManifest?.stage === "build-stage"
        ? "stage-build"
        : null;
  if (!priorMode) {
    throw new Error(`Refusing overwrite of unrecognized prior release-manifest stage: ${parsedManifest?.stage}`);
  }

  try {
    verifyReleaseArtifactsSync({
      repoRoot,
      releaseDir: outDir,
      mode: priorMode,
      requireExactDiskCoverage: true,
      allowPendingLicensesInDir: allowPendingLicensesForFinalize,
      allowPendingInstaller,
    });
  } catch (err) {
    throw new Error(
      `Refusing overwrite of invalid or unverified prior release directory (${err instanceof Error ? err.message : String(err)})`,
    );
  }
}

function collectFilesSorted(rootDir) {
  const out = [];
  function walk(cur) {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(cur, entry.name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new Error(`Symlink not allowed in release tree: ${full}`);
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        out.push(path.relative(rootDir, full).replace(/\\/g, "/"));
      }
    }
  }
  walk(rootDir);
  return out.sort((a, b) => a.localeCompare(b));
}

function copyTreeNormalized(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    const st = fs.lstatSync(srcPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Symlink rejected while staging CLI pack: ${srcPath}`);
    }
    if (st.isDirectory()) {
      copyTreeNormalized(srcPath, dstPath);
    } else if (st.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      fs.utimesSync(dstPath, FIXED_BUILD_DATE, FIXED_BUILD_DATE);
    }
  }
  fs.utimesSync(dstDir, FIXED_BUILD_DATE, FIXED_BUILD_DATE);
}

function checkImmutableBaselines(repoRoot) {
  const records = {};
  for (const [rel, expected] of Object.entries(EXPECTED_BASELINE_DIGESTS)) {
    const full = path.join(repoRoot, ...rel.split("/"));
    if (!fs.existsSync(full)) {
      if (expected.optionalIfAbsent) {
        records[rel] = { bytes: null, sha256: null, present: false, matches: null };
        continue;
      }
      throw new Error(`Missing immutable baseline file: ${rel}`);
    }
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`Unsafe symlink or non-regular baseline file: ${rel}`);
    }
    const buf = fs.readFileSync(full);
    const sha256 = sha256Buffer(buf);
    if (buf.length !== expected.bytes || sha256 !== expected.sha256) {
      throw new Error(
        `Immutable baseline mismatch for ${rel}: got ${buf.length}B/${sha256}, expected ${expected.bytes}B/${expected.sha256}`,
      );
    }
    records[rel] = { bytes: buf.length, sha256, present: true, matches: true };
  }
  return records;
}

export async function buildReleaseArtifacts({
  repoRoot = DEFAULT_REPO_ROOT,
  outDir,
  cleanBuild = true,
  platformName = process.platform === "win32" ? "windows" : "linux",
} = {}) {
  if (platformName !== "windows") {
    throw new Error(`Unsupported release platform '${platformName}': v0.4.0 pipeline is Windows-only ('windows').`);
  }
  const resolvedRoot = path.resolve(repoRoot);
  const cliMeta = readTargetCliPackageMeta(resolvedRoot);
  const cliVersion = cliMeta.version;
  const { tgzName, zipName, installerExeName } = getReleaseArtifactNames(cliVersion);
  const resolvedOutDir = path.resolve(
    outDir ?? path.join(resolvedRoot, ".out", "release", `v${cliVersion}`),
  );
  verifySafeOutputDir(resolvedOutDir, resolvedRoot, { cliVersion });

  // Run all preflight validations (baselines + legal + dependencies) BEFORE modifying resolvedOutDir
  const baselines = checkImmutableBaselines(resolvedRoot);

  const cliDir = path.join(resolvedRoot, "packages", "cli");
  const cliDistDir = path.join(cliDir, "dist");
  const cliPkgJson = cliMeta.raw;

  // Ensure root LICENSE & packages/cli/LICENSE + THIRD-PARTY-NOTICES.md are present & synced
  for (const required of [
    path.join(resolvedRoot, "LICENSE"),
    path.join(resolvedRoot, "THIRD-PARTY-NOTICES.md"),
    path.join(cliDir, "LICENSE"),
    path.join(cliDir, "THIRD-PARTY-NOTICES.md"),
    path.join(cliDir, "README.md"),
    path.join(resolvedRoot, "scripts", "release-assets", "SKILL-DISTRIBUTION-README.md"),
  ]) {
    if (!fs.existsSync(required)) {
      throw new Error(`Missing required release metadata/legal file: ${required}`);
    }
  }

  // 1. Clean build CLI TypeScript bundle (never reuse stale dist/ on full release build)
  const reqFromCli = createRequire(path.join(cliDir, "package.json"));
  if (cleanBuild) {
    fs.rmSync(cliDistDir, { recursive: true, force: true });
    const tscBin = reqFromCli.resolve("typescript/bin/tsc");
    execFileSync(process.execPath, [tscBin, "-p", path.join(cliDir, "tsconfig.json")], {
      cwd: cliDir,
      stdio: "pipe",
    });
  }
  if (!fs.existsSync(path.join(cliDistDir, "index.js"))) {
    throw new Error("Compiled packages/cli/dist/index.js missing after build");
  }

  // 2. Verify npm pack --dry-run on actual packages/cli matches allowlisted package layout
  const npmCliJs = resolveNpmCliJs();
  const dryJsonRaw = execFileSync(process.execPath, [npmCliJs, "pack", "--dry-run", "--json"], {
    cwd: cliDir,
    encoding: "utf8",
  });
  const dryMeta = JSON.parse(dryJsonRaw.trim())[0];
  const dryEntries = dryMeta.files.map((f) => f.path).sort((a, b) => a.localeCompare(b));
  for (const rel of dryEntries) {
    const allowed =
      rel === "package.json" ||
      rel === "README.md" ||
      rel === "LICENSE" ||
      rel === "THIRD-PARTY-NOTICES.md" ||
      rel.startsWith("dist/") ||
      rel.startsWith("assets/fonts/");
    if (!allowed) {
      throw new Error(`Unexpected file included in @logo-crafter/cli npm pack: ${rel}`);
    }
  }
  for (const mustHave of [
    "package.json",
    "README.md",
    "LICENSE",
    "THIRD-PARTY-NOTICES.md",
    "dist/index.js",
    "dist/index.d.ts",
    "assets/fonts/NotoSans-Regular.ttf",
    "assets/fonts/NotoSans-Bold.ttf",
    "assets/fonts/OFL.txt",
  ]) {
    if (!dryEntries.includes(mustHave)) {
      throw new Error(`Missing required file in @logo-crafter/cli npm pack: ${mustHave}`);
    }
  }

  // Stage packed CLI tarball & Skill archive in isolated temp before committing to resolvedOutDir
  const tgzOutPath = path.join(resolvedOutDir, tgzName);
  const tmpPackStage = fs.mkdtempSync(path.join(os.tmpdir(), "lc-cli-pack-"));
  let cliEntries = [];
  let cliFileDigests = [];
  let tgzBuf;
  try {
    for (const rootFile of ["package.json", "README.md", "LICENSE", "THIRD-PARTY-NOTICES.md"]) {
      const dst = path.join(tmpPackStage, rootFile);
      fs.copyFileSync(path.join(cliDir, rootFile), dst);
      fs.utimesSync(dst, FIXED_BUILD_DATE, FIXED_BUILD_DATE);
    }
    copyTreeNormalized(cliDistDir, path.join(tmpPackStage, "dist"));
    copyTreeNormalized(path.join(cliDir, "assets", "fonts"), path.join(tmpPackStage, "assets", "fonts"));
    fs.utimesSync(path.join(tmpPackStage, "assets"), FIXED_BUILD_DATE, FIXED_BUILD_DATE);
    fs.utimesSync(tmpPackStage, FIXED_BUILD_DATE, FIXED_BUILD_DATE);

    cliEntries = collectFilesSorted(tmpPackStage);
    if (JSON.stringify(cliEntries) !== JSON.stringify(dryEntries)) {
      throw new Error("Staged CLI pack entries differ from npm pack --dry-run allowlist");
    }
    cliFileDigests = cliEntries.map((rel) => {
      const buf = fs.readFileSync(path.join(tmpPackStage, ...rel.split("/")));
      return { path: rel, bytes: buf.length, sha256: sha256Buffer(buf) };
    });

    const packTmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "lc-cli-out-"));
    try {
      execFileSync(process.execPath, [npmCliJs, "pack", "--pack-destination", packTmpOut, "--quiet"], {
        cwd: tmpPackStage,
        stdio: "pipe",
      });
      const builtTgz = path.join(packTmpOut, tgzName);
      if (!fs.existsSync(builtTgz)) {
        throw new Error(`Expected packed tarball missing: ${builtTgz}`);
      }
      tgzBuf = fs.readFileSync(builtTgz);
    } finally {
      fs.rmSync(packTmpOut, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpPackStage, { recursive: true, force: true });
  }

  // 4. Deterministic Standalone Skill ZIP archive (`13` files = 3 root docs/notices + 10 exact core files)
  const skillDir = path.join(resolvedRoot, "skills", "logo-crafter");
  const actualSkillFiles = collectFilesSorted(skillDir);
  if (JSON.stringify(actualSkillFiles) !== JSON.stringify([...EXPECTED_SKILL_CORE_FILES].sort((a, b) => a.localeCompare(b)))) {
    throw new Error(`Skill core file set drift detected: ${JSON.stringify(actualSkillFiles)}`);
  }

  const JSZip = reqFromCli("jszip");
  const zip = new JSZip();
  const skillEntries = [];
  const rootDocs = [
    ["LICENSE", path.join(resolvedRoot, "LICENSE")],
    ["README.md", path.join(resolvedRoot, "scripts", "release-assets", "SKILL-DISTRIBUTION-README.md")],
    ["THIRD-PARTY-NOTICES.md", path.join(resolvedRoot, "THIRD-PARTY-NOTICES.md")],
  ];
  const allSkillMembers = [
    ...rootDocs,
    ...actualSkillFiles.map((rel) => [`logo-crafter/${rel}`, path.join(skillDir, ...rel.split("/"))]),
  ].sort((a, b) => a[0].localeCompare(b[0]));

  for (const [arcName, srcPath] of allSkillMembers) {
    const content = fs.readFileSync(srcPath);
    const isExec = arcName === "logo-crafter/scripts/check-tool.mjs";
    zip.file(arcName, content, {
      date: FIXED_BUILD_DATE,
      unixPermissions: isExec ? 0o755 : 0o644,
      dosPermissions: 0,
      compression: "DEFLATE",
      compressionOptions: { level: 9 },
      createFolders: false,
    });
    skillEntries.push({
      path: arcName,
      bytes: content.length,
      sha256: sha256Buffer(content),
    });
  }

  const zipOutPath = path.join(resolvedOutDir, zipName);
  const zipBuf = await zip.generateAsync({
    type: "nodebuffer",
    platform: "UNIX",
    compression: "DEFLATE",
    compressionOptions: { level: 9 },
  });

  // 5. Platform production dependency license audit (verified BEFORE writing outputs)
  const licReport = auditCliDependencies({
    rootPkgJsonPath: path.join(cliDir, "package.json"),
    fontsDir: path.join(cliDir, "assets", "fonts"),
    platformName,
    mode: "monorepo-prod",
  });
  if (licReport.unresolvedCount > 0) {
    throw new Error(`License audit failed with ${licReport.unresolvedCount} unresolved finding(s)`);
  }

  // Re-verify output directory boundary right before writing staged artifacts
  verifySafeOutputDir(resolvedOutDir, resolvedRoot, { cliVersion });
  fs.mkdirSync(resolvedOutDir, { recursive: true });
  const licOutDir = path.join(resolvedOutDir, "licenses");
  fs.mkdirSync(licOutDir, { recursive: true });

  // Remove any stale prior installer executable so a fresh installer build matches the new tarball
  const priorExePath = path.join(resolvedOutDir, installerExeName);
  if (fs.existsSync(priorExePath)) {
    fs.rmSync(priorExePath, { force: true });
  }

  fs.writeFileSync(tgzOutPath, tgzBuf);
  fs.writeFileSync(zipOutPath, zipBuf);
  const licReportFile = `licenses/production-dependencies-${platformName}.json`;
  fs.writeFileSync(
    path.join(resolvedOutDir, ...licReportFile.split("/")),
    JSON.stringify(licReport, null, 2) + "\n",
    "utf8",
  );

  // 6. Toolchain versions & hashes
  const npmVersion = execFileSync(process.execPath, [npmCliJs, "--version"], { encoding: "utf8" }).trim();
  const rootPkg = JSON.parse(fs.readFileSync(path.join(resolvedRoot, "package.json"), "utf8"));

  const tgzHash = sha256Buffer(tgzBuf);
  const zipHash = sha256Buffer(zipBuf);

  // 7. Release Manifest (`stage: "build-stage"`, `published: false`, zero self-hash circularity)
  const manifest = {
    schemaVersion: 1,
    releaseVersion: cliVersion,
    taskId: "TASK-006",
    stage: "build-stage",
    published: false,
    approvedBaseline: {
      taskId: "TASK-005",
      round: 3,
      manifestSha256: "302ae6a502420092763f4ff8a969286e70e2e5e6a25e8905cfae9404a2ac05c6",
    },
    toolchain: {
      nodeVersion: process.version,
      npmVersion,
      packageManager: rootPkg.packageManager,
      buildPlatform: platformName,
    },
    artifacts: {
      cliTarball: {
        filename: tgzName,
        bytes: tgzBuf.length,
        sha256: tgzHash,
        sriSha512: `sha512-${crypto.createHash("sha512").update(tgzBuf).digest("base64")}`,
        entryCount: cliEntries.length,
        entries: cliEntries,
        fileDigests: cliFileDigests,
      },
      skillArchive: {
        filename: zipName,
        bytes: zipBuf.length,
        sha256: zipHash,
        entryCount: skillEntries.length,
        entries: skillEntries,
      },
    },
    dependencyAudit: {
      targetPlatform: "windows",
      windowsInventoryPath: "licenses/production-dependencies-windows.json",
      windowsConsumerInventoryPath: "licenses/consumer-dependencies-windows.json",
      windowsConsumerLockPath: "licenses/consumer-package-lock-windows.json",
      activePlatformInventory: {
        path: licReportFile,
        packageCount: licReport.packageCount,
        unresolvedCount: licReport.unresolvedCount,
        licenseSummary: licReport.licenseSummary,
      },
    },
    hostCompatibilityPolicy: {
      structuralAndLayoutTargetHosts: ["Antigravity", "Codex CLI", "Claude Code", "Gemini CLI"],
      missingHostsReportedHonestlyAsUnverified: true,
    },
    immutableBaselines: baselines,
  };

  const manifestPath = path.join(resolvedOutDir, "release-manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  // 8. Final SHA256SUMS.txt computed strictly over final output files
  writeSha256Sums(resolvedOutDir, cliVersion);

  return {
    version: cliVersion,
    outDir: resolvedOutDir,
    cliTarball: { path: tgzOutPath, bytes: tgzBuf.length, sha256: tgzHash, entryCount: cliEntries.length },
    skillArchive: { path: zipOutPath, bytes: zipBuf.length, sha256: zipHash, entryCount: skillEntries.length },
    manifestPath,
  };
}

function writeSha256Sums(resolvedOutDir, cliVersion) {
  const licOutDir = path.join(resolvedOutDir, "licenses");
  const { tgzName, zipName, installerExeName } = getReleaseArtifactNames(cliVersion);
  const licFiles = fs.existsSync(licOutDir)
    ? fs
        .readdirSync(licOutDir)
        .filter((f) => f.endsWith(".json"))
        .sort((a, b) => a.localeCompare(b))
        .map((f) => `licenses/${f}`)
    : [];
  const sumTargets = [tgzName, zipName];
  if (fs.existsSync(path.join(resolvedOutDir, installerExeName))) {
    sumTargets.push(installerExeName);
  }
  sumTargets.push("release-manifest.json", ...licFiles);
  const sumLines = sumTargets.map((rel) => {
    const buf = fs.readFileSync(path.join(resolvedOutDir, ...rel.split("/")));
    return `${sha256Buffer(buf)}  ${rel}`;
  });
  fs.writeFileSync(path.join(resolvedOutDir, "SHA256SUMS.txt"), sumLines.join("\n") + "\n", "utf8");
  return sumTargets.length;
}

export function syncInstallerArtifact({
  repoRoot = DEFAULT_REPO_ROOT,
  releaseDir,
} = {}) {
  const resolvedRoot = path.resolve(repoRoot);
  const cliVersion = readTargetCliPackageMeta(resolvedRoot).version;
  const { installerExeName } = getReleaseArtifactNames(cliVersion);
  const resolvedOutDir = path.resolve(
    releaseDir ?? path.join(resolvedRoot, ".out", "release", `v${cliVersion}`),
  );
  verifySafeOutputDir(resolvedOutDir, resolvedRoot, { cliVersion, allowPendingInstaller: true });

  const releaseReal = fs.realpathSync(resolvedOutDir);
  const exePath = path.join(resolvedOutDir, installerExeName);
  const installerMeta = verifyWindowsInstallerFile(exePath, installerExeName, releaseReal);

  const manifestPath = path.join(resolvedOutDir, "release-manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.stage !== "build-stage") {
    throw new Error(`--sync-installer requires build-stage manifest; got ${manifest.stage}`);
  }
  manifest.artifacts.windowsInstaller = installerMeta;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  const checksumCount = writeSha256Sums(resolvedOutDir, cliVersion);
  return { manifestPath, checksumCount, windowsInstaller: installerMeta };
}

export function finalizeReleaseManifest({
  repoRoot = DEFAULT_REPO_ROOT,
  releaseDir,
  outcomes,
} = {}) {
  const resolvedRoot = path.resolve(repoRoot);
  const cliVersion = readTargetCliPackageMeta(resolvedRoot).version;
  const { tgzName, zipName, installerExeName } = getReleaseArtifactNames(cliVersion);
  const resolvedOutDir = path.resolve(
    releaseDir ?? path.join(resolvedRoot, ".out", "release", `v${cliVersion}`),
  );
  verifySafeOutputDir(resolvedOutDir, resolvedRoot, {
    cliVersion,
    allowPendingLicensesForFinalize: true,
    allowPendingInstaller: true,
  });

  const manifestPath = path.join(resolvedOutDir, "release-manifest.json");
  const tgzPath = path.join(resolvedOutDir, tgzName);
  const zipPath = path.join(resolvedOutDir, zipName);
  const exePath = path.join(resolvedOutDir, installerExeName);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const tgzBuf = fs.readFileSync(tgzPath);
  const zipBuf = fs.readFileSync(zipPath);
  const tgzSha = sha256Buffer(tgzBuf);
  const zipSha = sha256Buffer(zipBuf);
  const tgzSri = `sha512-${crypto.createHash("sha512").update(tgzBuf).digest("base64")}`;

  if (outcomes.canonicalCliSha256 !== tgzSha || outcomes.canonicalSkillSha256 !== zipSha || outcomes.canonicalCliSriSha512 !== tgzSri) {
    throw new Error("Finalize outcomes canonical hashes do not match actual release artifacts");
  }
  const licOutDir = path.join(resolvedOutDir, "licenses");
  const actualLics = fs
    .readdirSync(licOutDir)
    .filter((f) => f.endsWith(".json"))
    .sort((a, b) => a.localeCompare(b));
  const expectedLics = [...RECOGNIZED_LICENSE_FILES].sort((a, b) => a.localeCompare(b));
  if (JSON.stringify(actualLics) !== JSON.stringify(expectedLics)) {
    throw new Error(`Finalize requires all 3 Windows license artifacts; got [${actualLics.join(", ")}]`);
  }

  let windowsInstaller = null;
  if (fs.existsSync(exePath)) {
    windowsInstaller = verifyWindowsInstallerFile(exePath, installerExeName, fs.realpathSync(resolvedOutDir));
    if (outcomes.windowsInstallerSha256 !== undefined && outcomes.windowsInstallerSha256 !== windowsInstaller.sha256) {
      throw new Error("Finalize outcomes.windowsInstallerSha256 does not match actual installer executable");
    }
    manifest.artifacts.windowsInstaller = windowsInstaller;
  } else {
    if (outcomes.windowsInstallerSha256 !== undefined) {
      throw new Error("Finalize outcomes.windowsInstallerSha256 provided, but installer executable is missing on disk");
    }
    delete manifest.artifacts.windowsInstaller;
  }

  manifest.stage = "final-candidate";
  manifest.published = false;
  manifest.immutableBaselines = checkImmutableBaselines(resolvedRoot);
  manifest.verificationOutcomes = outcomes;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  const sumCount = writeSha256Sums(resolvedOutDir, cliVersion);
  return { manifestPath, checksumCount: sumCount, tgzSha, zipSha, windowsInstaller };
}

async function main() {
  const cliVersion = readTargetCliPackageMeta(DEFAULT_REPO_ROOT).version;
  let outDir = path.join(DEFAULT_REPO_ROOT, ".out", "release", `v${cliVersion}`);
  let json = false;
  let finalizeOutcomesPath = null;
  let syncInstaller = false;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out-dir") outDir = path.resolve(argv[++i]);
    else if (argv[i] === "--finalize") finalizeOutcomesPath = path.resolve(argv[++i]);
    else if (argv[i] === "--sync-installer") syncInstaller = true;
    else if (argv[i] === "--json") json = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  if (finalizeOutcomesPath) {
    const outcomes = JSON.parse(fs.readFileSync(finalizeOutcomesPath, "utf8"));
    const fin = finalizeReleaseManifest({ releaseDir: outDir, outcomes });
    if (json) {
      process.stdout.write(JSON.stringify({ ok: true, finalized: true, ...fin }) + "\n");
    } else {
      console.log("Finalized release manifest:", JSON.stringify(fin));
    }
    return;
  }
  if (syncInstaller) {
    const synced = syncInstallerArtifact({ releaseDir: outDir });
    if (json) {
      process.stdout.write(JSON.stringify({ ok: true, syncedInstaller: true, ...synced }) + "\n");
    } else {
      console.log("Synced Windows installer:", JSON.stringify(synced));
    }
    return;
  }
  const result = await buildReleaseArtifacts({ outDir });
  if (json) {
    process.stdout.write(
      JSON.stringify({
        ok: true,
        version: result.version,
        cliTarball: {
          bytes: result.cliTarball.bytes,
          sha256: result.cliTarball.sha256,
          entryCount: result.cliTarball.entryCount,
        },
        skillArchive: {
          bytes: result.skillArchive.bytes,
          sha256: result.skillArchive.sha256,
          entryCount: result.skillArchive.entryCount,
        },
      }) + "\n",
    );
  } else {
    console.log("Built CLI tarball:", result.cliTarball.sha256);
    console.log("Built Skill ZIP:  ", result.skillArchive.sha256);
  }
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err?.message ?? String(err));
    process.exitCode = 1;
  });
}
