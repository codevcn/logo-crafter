#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

const MAX_CLI_TGZ_BYTES = 4 * 1024 * 1024;
const MAX_CLI_TAR_DECOMPRESSED_BYTES = 16 * 1024 * 1024;
const MAX_INSTALLER_EXE_BYTES = 64 * 1024 * 1024;

export const EXPECTED_SKILL_CORE_FILES = Object.freeze([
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

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function assertRegularFileNoSymlink(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing required ${label}: ${filePath}`);
  }
  const st = fs.lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Refusing non-regular or symlink ${label}: ${filePath}`);
  }
  return st;
}

function assertDirNoSymlink(dirPath, label) {
  if (!fs.existsSync(dirPath)) {
    throw new Error(`Missing required ${label}: ${dirPath}`);
  }
  const st = fs.lstatSync(dirPath);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`Refusing non-directory or symlink ${label}: ${dirPath}`);
  }
}

function collectFilesSortedNoSymlinks(rootDir) {
  const out = [];
  function walk(cur) {
    const entries = fs
      .readdirSync(cur, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new Error(`Symlink rejected inside skill directory: ${full}`);
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        out.push(path.relative(rootDir, full).replace(/\\/g, "/"));
      } else {
        throw new Error(`Unsupported filesystem entry inside skill directory: ${full}`);
      }
    }
  }
  walk(rootDir);
  return out.sort((a, b) => a.localeCompare(b));
}

function parseOctalSize(slice) {
  const raw = slice.toString("ascii").replace(/[\0 ]+$/, "").replace(/^[\0 ]+/, "");
  if (!raw || !/^[0-7]+$/.test(raw)) {
    throw new Error(`Invalid tar entry size field: ${JSON.stringify(raw)}`);
  }
  return Number.parseInt(raw, 8);
}

function validateCliTarball(tgzPath, expectedVersion) {
  const st = assertRegularFileNoSymlink(tgzPath, "CLI tarball");
  if (st.size <= 0 || st.size > MAX_CLI_TGZ_BYTES) {
    throw new Error(`CLI tarball size out of bounds (${st.size} B): ${tgzPath}`);
  }
  const tgzBuf = fs.readFileSync(tgzPath);
  if (tgzBuf.length < 18 || tgzBuf[0] !== 0x1f || tgzBuf[1] !== 0x8b || tgzBuf[2] !== 0x08) {
    throw new Error(`Invalid gzip header in CLI tarball: ${tgzPath}`);
  }

  const tar = zlib.gunzipSync(tgzBuf, { maxOutputLength: MAX_CLI_TAR_DECOMPRESSED_BYTES });
  if (tar.length < 1024 || tar.length % 512 !== 0) {
    throw new Error(`Invalid tar size alignment in CLI tarball: ${tar.length}`);
  }

  let pkgJsonBuf = null;
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((b) => b === 0)) break;

    const rawName = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const rawPrefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const fullName = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
    const typeFlag = header[156];
    const size = parseOctalSize(header.subarray(124, 136));
    const padded = Math.ceil(size / 512) * 512;
    if (offset + padded > tar.length) {
      throw new Error(`Truncated tar entry payload in CLI tarball: ${fullName}`);
    }
    if (typeFlag === 0x30 && fullName === "package/package.json") {
      pkgJsonBuf = tar.subarray(offset, offset + size);
    }
    offset += padded;
  }

  if (!pkgJsonBuf) {
    throw new Error(`CLI tarball missing package/package.json: ${tgzPath}`);
  }
  const pkg = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(pkgJsonBuf));
  if (pkg.name !== "@logo-crafter/cli" || pkg.version !== expectedVersion) {
    throw new Error(
      `CLI tarball metadata mismatch: expected @logo-crafter/cli@${expectedVersion}, got ${pkg.name}@${pkg.version}`,
    );
  }
  return {
    bytes: tgzBuf.length,
    sha256: sha256Buffer(tgzBuf),
  };
}

export function resolveInnoSetupCompiler(explicitPath) {
  if (explicitPath) {
    const resolved = path.resolve(explicitPath);
    assertRegularFileNoSymlink(resolved, "Inno Setup compiler (ISCC.exe)");
    return resolved;
  }

  const envPath = process.env.ISCC_PATH?.trim();
  if (envPath) {
    const resolved = path.resolve(envPath);
    assertRegularFileNoSymlink(resolved, "ISCC_PATH");
    return resolved;
  }

  try {
    const whereOut = execFileSync("where.exe", ["ISCC.exe"], {
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const first = whereOut
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    if (first && fs.existsSync(first) && fs.lstatSync(first).isFile()) {
      return fs.realpathSync(first);
    }
  } catch {
    // Fallback to standard Inno Setup 6 installation locations
  }

  const candidates = [
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, "Programs", "Inno Setup 6", "ISCC.exe")
      : null,
    process.env["ProgramFiles(x86)"]
      ? path.join(process.env["ProgramFiles(x86)"], "Inno Setup 6", "ISCC.exe")
      : "C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe",
    process.env.ProgramFiles
      ? path.join(process.env.ProgramFiles, "Inno Setup 6", "ISCC.exe")
      : "C:\\Program Files\\Inno Setup 6\\ISCC.exe",
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.lstatSync(candidate).isFile()) {
      return fs.realpathSync(candidate);
    }
  }

  throw new Error(
    "Inno Setup 6 compiler (ISCC.exe) not found. Install Inno Setup 6 (`winget install --id JRSoftware.InnoSetup -e`) or set ISCC_PATH / --iscc <path>.",
  );
}

export function buildWindowsInstaller({
  repoRoot = DEFAULT_REPO_ROOT,
  version,
  tgzPath,
  outDir,
  isccPath,
} = {}) {
  if (process.platform !== "win32") {
    throw new Error(`Windows installer build requires win32 host (current platform: ${process.platform})`);
  }

  const resolvedRoot = path.resolve(repoRoot);
  const cliPkgPath = path.join(resolvedRoot, "packages", "cli", "package.json");
  assertRegularFileNoSymlink(cliPkgPath, "packages/cli/package.json");
  const cliPkg = JSON.parse(fs.readFileSync(cliPkgPath, "utf8"));
  const targetVersion = version ?? cliPkg.version;
  if (typeof targetVersion !== "string" || !/^\d+\.\d+\.\d+$/.test(targetVersion)) {
    throw new Error(`Invalid target installer version: ${JSON.stringify(targetVersion)}`);
  }

  const resolvedOutDir = path.resolve(
    outDir ?? path.join(resolvedRoot, ".out", "release", `v${targetVersion}`),
  );
  const resolvedTgzPath = path.resolve(
    tgzPath ?? path.join(resolvedOutDir, `logo-crafter-cli-${targetVersion}.tgz`),
  );

  const issPath = path.join(resolvedRoot, "scripts", "installer", "logo-crafter.iss");
  assertRegularFileNoSymlink(issPath, "Inno Setup script (scripts/installer/logo-crafter.iss)");
  assertRegularFileNoSymlink(path.join(resolvedRoot, "LICENSE"), "LICENSE");
  assertRegularFileNoSymlink(
    path.join(resolvedRoot, "THIRD-PARTY-NOTICES.md"),
    "THIRD-PARTY-NOTICES.md",
  );
  assertRegularFileNoSymlink(
    path.join(resolvedRoot, "assets", "brand", "favicons", "favicon.ico"),
    "installer icon (assets/brand/favicons/favicon.ico)",
  );
  assertRegularFileNoSymlink(
    path.join(resolvedRoot, "assets", "brand", "installer", "wizard-panel.png"),
    "installer wizard panel image (assets/brand/installer/wizard-panel.png)",
  );
  assertRegularFileNoSymlink(
    path.join(resolvedRoot, "assets", "brand", "installer", "wizard-small.png"),
    "installer wizard small image (assets/brand/installer/wizard-small.png)",
  );

  const skillDir = path.join(resolvedRoot, "skills", "logo-crafter");
  assertDirNoSymlink(skillDir, "skills/logo-crafter");
  const actualSkillFiles = collectFilesSortedNoSymlinks(skillDir);
  const expectedSkillFiles = [...EXPECTED_SKILL_CORE_FILES].sort((a, b) => a.localeCompare(b));
  if (JSON.stringify(actualSkillFiles) !== JSON.stringify(expectedSkillFiles)) {
    throw new Error(
      `Skill core file set mismatch in ${skillDir}: expected [${expectedSkillFiles.join(", ")}], got [${actualSkillFiles.join(", ")}]`,
    );
  }

  const tgzInfo = validateCliTarball(resolvedTgzPath, targetVersion);
  const resolvedIscc = resolveInnoSetupCompiler(isccPath);

  if (fs.existsSync(resolvedOutDir)) {
    assertDirNoSymlink(resolvedOutDir, "installer output directory");
  } else {
    fs.mkdirSync(resolvedOutDir, { recursive: true });
  }

  const outputBaseFilename = `logo-crafter-setup-${targetVersion}-win-x64`;
  const installerFilename = `${outputBaseFilename}.exe`;
  const installerPath = path.join(resolvedOutDir, installerFilename);

  const isccArgs = [
    "/Q",
    `/DAppVersion=${targetVersion}`,
    `/DRepoRoot=${resolvedRoot}`,
    `/DCliTarballPath=${resolvedTgzPath}`,
    `/DOutputDir=${resolvedOutDir}`,
    `/DOutputBaseFilename=${outputBaseFilename}`,
    issPath,
  ];

  try {
    execFileSync(resolvedIscc, isccArgs, {
      cwd: resolvedRoot,
      encoding: "utf8",
      windowsHide: true,
      stdio: "pipe",
    });
  } catch (err) {
    const details = [err?.stdout, err?.stderr]
      .filter((s) => typeof s === "string" && s.trim().length > 0)
      .join("\n")
      .trim();
    throw new Error(
      `ISCC.exe compilation failed (${err instanceof Error ? err.message : String(err)})${details ? `\n${details}` : ""}`,
    );
  }

  const exeStat = assertRegularFileNoSymlink(installerPath, "compiled installer executable");
  if (exeStat.size <= 0 || exeStat.size > MAX_INSTALLER_EXE_BYTES) {
    throw new Error(`Compiled installer size out of bounds (${exeStat.size} B): ${installerPath}`);
  }
  const exeBuf = fs.readFileSync(installerPath);
  const exeSha256 = sha256Buffer(exeBuf);

  return {
    ok: true,
    version: targetVersion,
    installerFilename,
    installerPath,
    bytes: exeBuf.length,
    sha256: exeSha256,
    cliTarball: {
      path: resolvedTgzPath,
      bytes: tgzInfo.bytes,
      sha256: tgzInfo.sha256,
    },
    skillFileCount: actualSkillFiles.length,
    isccPath: resolvedIscc,
  };
}

function parseCliArgs(argv) {
  const opts = { json: false, help: false };
  const requireArgValue = (flag, idx) => {
    const val = argv[idx];
    if (val === undefined || val.trim().length === 0 || val.startsWith("-")) {
      throw new Error(`Missing value for argument: ${flag}`);
    }
    return val;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--version") {
      opts.version = requireArgValue(arg, ++i);
    } else if (arg === "--tgz") {
      opts.tgzPath = requireArgValue(arg, ++i);
    } else if (arg === "--out-dir") {
      opts.outDir = requireArgValue(arg, ++i);
    } else if (arg === "--iscc") {
      opts.isccPath = requireArgValue(arg, ++i);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      [
        "Usage: node scripts/build-installer.mjs [options]",
        "",
        "Options:",
        "  --version <ver>    Target version (defaults to packages/cli/package.json version)",
        "  --tgz <path>       Path to logo-crafter-cli-<ver>.tgz",
        "  --out-dir <dir>    Output directory (defaults to .out/release/v<ver>)",
        "  --iscc <path>      Explicit path to ISCC.exe",
        "  --json             Emit structured JSON output",
        "  --help, -h         Show help",
      ].join("\n"),
    );
    return;
  }

  const result = buildWindowsInstaller(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(result) + "\n");
  } else {
    console.log(`Built Windows installer: ${result.installerPath}`);
    console.log(`Size: ${result.bytes} bytes | SHA-256: ${result.sha256}`);
  }
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
