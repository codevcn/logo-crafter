#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

const LICENSE_FILE_RE = /^(?:license|licence|notice|copying|ofl|unlicense)(?:\.[a-z0-9]+)?$/i;
const README_FILE_RE = /^readme(?:\.[a-z0-9]+)?$/i;
const COPYRIGHT_LINE_RE = /(?:copyright\s*(?:\(c\)|©)?|\(c\)\s*\d{4}|©\s*\d{4}|reserved font name)/i;
const MAX_NOTICE_READ_BYTES = 256 * 1024;

const EXPECTED_BUNDLED_FONTS = Object.freeze({
  "NotoSans-Regular.ttf": {
    bytes: 621572,
    sha256: "478c558ea716033cd60c03438f628dfa75694dcf6b5f6d505a2f05fd2b4f3823",
  },
  "NotoSans-Bold.ttf": {
    bytes: 631484,
    sha256: "1df075a380fc7cb898acf64c1f7b3b4dd780de3caa860178bf929de35817a913",
  },
  "OFL.txt": {
    bytes: 4396,
    sha256: "cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a",
  },
});

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function normalizeSpdx(raw) {
  if (typeof raw === "string") return raw.trim();
  if (raw && typeof raw === "object" && typeof raw.type === "string") {
    return raw.type.trim();
  }
  return "UNKNOWN";
}

function normalizeAuthor(raw) {
  if (typeof raw === "string") return raw.trim();
  if (raw && typeof raw === "object") {
    const parts = [raw.name, raw.email ? `<${raw.email}>` : "", raw.url ? `(${raw.url})` : ""].filter(
      Boolean,
    );
    return parts.join(" ").trim() || null;
  }
  return null;
}

function normalizeRepo(raw) {
  if (typeof raw === "string") return raw.trim();
  if (raw && typeof raw === "object" && typeof raw.url === "string") {
    return raw.url.trim();
  }
  return null;
}

function resolveDependencyPkgJson(fromPkgDir, depName) {
  let cursor = path.resolve(fromPkgDir);
  while (true) {
    const candidate = path.join(cursor, "node_modules", ...depName.split("/"), "package.json");
    if (fs.existsSync(candidate)) {
      return fs.realpathSync(candidate);
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return null;
}

function extractCopyrights(text) {
  const notices = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.length > 220) continue;
    if (COPYRIGHT_LINE_RE.test(trimmed) && !notices.includes(trimmed)) {
      notices.push(trimmed);
      if (notices.length >= 10) break;
    }
  }
  return notices;
}

function inspectPackageNotices(pkgDir) {
  const licenseFiles = [];
  let readmeNotice = null;
  let bundledNativeVersions = null;

  let entries = [];
  try {
    entries = fs.readdirSync(pkgDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return { licenseFiles, readmeNotice, bundledNativeVersions };
  }

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = path.join(pkgDir, entry.name);
    let lstat;
    try {
      lstat = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size > MAX_NOTICE_READ_BYTES) continue;

    if (LICENSE_FILE_RE.test(entry.name)) {
      const buf = fs.readFileSync(full);
      licenseFiles.push({
        filename: entry.name,
        bytes: buf.length,
        sha256: sha256Buffer(buf),
        copyrightNotices: extractCopyrights(buf.toString("utf8")),
      });
    } else if (README_FILE_RE.test(entry.name) && readmeNotice === null) {
      const buf = fs.readFileSync(full);
      const text = buf.toString("utf8");
      if (/(?:licens|third-party|lgpl|copyright|\(mit\))/i.test(text)) {
        readmeNotice = {
          filename: entry.name,
          bytes: buf.length,
          sha256: sha256Buffer(buf),
          copyrightNotices: extractCopyrights(text),
          mentionsLgpl: /lgpl/i.test(text),
        };
      }
    } else if (entry.name === "versions.json") {
      try {
        bundledNativeVersions = JSON.parse(fs.readFileSync(full, "utf8"));
      } catch {
        // ignore non-JSON
      }
    }
  }
  return { licenseFiles, readmeNotice, bundledNativeVersions };
}

function deriveObligations(name, spdx, optional, viaChain) {
  const obligations = [];
  const unresolved = [];
  const lower = spdx.toLowerCase();

  if (lower.includes("unknown")) {
    unresolved.push(`Missing SPDX license field in package.json for ${name}`);
  }
  if (spdx === "GPL-2.0" || spdx === "GPL-2.0-only" || spdx === "GPL-3.0" || spdx === "GPL-3.0-only") {
    unresolved.push(`Strong copyleft license detected: ${spdx}`);
  }
  if (name === "jszip" && spdx.includes("MIT") && spdx.includes("GPL-3.0")) {
    obligations.push("Dual-licensed (MIT OR GPL-3.0-or-later); Logo Crafter explicitly elects MIT.");
  }
  if (lower.includes("lgpl")) {
    obligations.push(
      "Includes prebuilt native C libraries (including libvips components under LGPL-3.0-or-later); installed dynamically by npm per target OS/CPU (NOT bundled inside Logo Crafter CLI tarball or Skill ZIP). Preserve upstream LGPL/Apache notices.",
    );
  } else if (lower.includes("apache-2.0")) {
    obligations.push("Apache-2.0: preserve upstream copyright, license text, and NOTICE statements.");
  } else if (lower.includes("mit") || lower.includes("isc") || lower.includes("0bsd")) {
    obligations.push(`${spdx}: preserve upstream copyright and permission notice in redistributions.`);
  } else if (lower.includes("unlicense")) {
    obligations.push("Unlicense: public-domain equivalent; attribute upstream provenance accurately.");
  }
  if (viaChain.some((c) => c.startsWith("sharp@")) && optional) {
    obligations.push("Platform-specific optional binary resolved automatically by npm during installation.");
  }
  if (viaChain.some((c) => c.startsWith("@neplex/vectorizer@")) && optional) {
    obligations.push("Platform-specific optional Rust N-API binary paired with @neplex/vectorizer MIT LICENSE.");
  }
  return { obligations, unresolved };
}

function readTargetCliVersion(repoRoot) {
  const pkgPath = path.join(path.resolve(repoRoot), "packages", "cli", "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(pkg.version.trim())) {
    throw new Error(`Invalid CLI version in ${pkgPath}: ${pkg.version}`);
  }
  return pkg.version.trim();
}

export function auditCliDependencies({
  rootPkgJsonPath,
  fontsDir,
  platformName = process.platform === "win32" ? "windows" : "linux",
  mode = "monorepo-prod",
}) {
  const realRootPkgPath = fs.realpathSync(rootPkgJsonPath);
  const rootPkg = JSON.parse(fs.readFileSync(realRootPkgPath, "utf8"));
  const resolvedMap = new Map();

  const queue = [];
  for (const [dep, range] of Object.entries(rootPkg.dependencies ?? {})) {
    queue.push({ fromDir: path.dirname(realRootPkgPath), dep, range, optional: false, chain: [rootPkg.name] });
  }
  for (const [dep, range] of Object.entries(rootPkg.optionalDependencies ?? {})) {
    queue.push({ fromDir: path.dirname(realRootPkgPath), dep, range, optional: true, chain: [rootPkg.name] });
  }

  while (queue.length > 0) {
    const item = queue.shift();
    const depPkgJson = resolveDependencyPkgJson(item.fromDir, item.dep);
    if (!depPkgJson) {
      if (!item.optional) {
        const missingKey = `${item.dep}@MISSING`;
        if (!resolvedMap.has(missingKey)) {
          resolvedMap.set(missingKey, {
            name: item.dep,
            version: "MISSING",
            requestedRange: item.range,
            relation: item.chain.length === 1 ? "direct" : "transitive",
            optional: false,
            introducedBy: item.chain,
            spdx: "MISSING",
            author: null,
            repository: null,
            homepage: null,
            platform: "unknown",
            redistributionStatus: "installed-separately-by-npm",
            licenseEvidenceType: "missing",
            licenseFiles: [],
            readmeNotice: null,
            bundledNativeVersions: null,
            obligations: [],
            unresolvedFindings: [`Required production dependency ${item.dep} could not be resolved on disk.`],
          });
        }
      }
      continue;
    }

    const depPkg = JSON.parse(fs.readFileSync(depPkgJson, "utf8"));
    const key = `${depPkg.name}@${depPkg.version}`;
    if (resolvedMap.has(key)) {
      const existing = resolvedMap.get(key);
      if (!item.optional && existing.optional) {
        existing.optional = false;
      }
      continue;
    }

    const depDir = path.dirname(depPkgJson);
    const spdx = normalizeSpdx(depPkg.license);
    const { licenseFiles, readmeNotice, bundledNativeVersions } = inspectPackageNotices(depDir);
    const { obligations, unresolved } = deriveObligations(depPkg.name, spdx, item.optional, item.chain);

    let licenseEvidenceType = "package-json-spdx-only";
    if (licenseFiles.length > 0) {
      licenseEvidenceType = "standalone-license-file";
    } else if (readmeNotice !== null) {
      licenseEvidenceType = "readme-license-notice";
    } else if (depPkg.name.startsWith("@neplex/vectorizer-")) {
      licenseEvidenceType = "parent-package-license";
    } else if (spdx !== "UNKNOWN" && (normalizeRepo(depPkg.repository) || typeof depPkg.homepage === "string")) {
      obligations.push(
        "Upstream npm tarball omits a standalone LICENSE file; verified SPDX metadata in package.json and upstream repository provenance.",
      );
    } else {
      unresolved.push(`No LICENSE, README notice, or upstream provenance found for ${key}.`);
    }

    const platformSpec =
      Array.isArray(depPkg.os) || Array.isArray(depPkg.cpu)
        ? `os=${(depPkg.os ?? ["any"]).join(",")} cpu=${(depPkg.cpu ?? ["any"]).join(",")}`
        : "platform-independent";

    resolvedMap.set(key, {
      name: depPkg.name,
      version: depPkg.version,
      requestedRange: item.range,
      relation: item.chain.length === 1 ? "direct" : "transitive",
      optional: item.optional,
      introducedBy: item.chain,
      spdx,
      author: normalizeAuthor(depPkg.author),
      repository: normalizeRepo(depPkg.repository),
      homepage: typeof depPkg.homepage === "string" ? depPkg.homepage : null,
      platform: platformSpec,
      redistributionStatus: "installed-separately-by-npm",
      licenseEvidenceType,
      licenseFiles,
      readmeNotice,
      bundledNativeVersions,
      obligations,
      unresolvedFindings: unresolved,
    });

    const nextChain = [...item.chain, key];
    for (const [subDep, subRange] of Object.entries(depPkg.dependencies ?? {})) {
      queue.push({ fromDir: depDir, dep: subDep, range: subRange, optional: item.optional, chain: nextChain });
    }
    for (const [subDep, subRange] of Object.entries(depPkg.optionalDependencies ?? {})) {
      queue.push({ fromDir: depDir, dep: subDep, range: subRange, optional: true, chain: nextChain });
    }
  }

  // Audit bundled Noto Sans OFL fonts inside assets/fonts/
  const bundledAssets = [];
  for (const [fname, expected] of Object.entries(EXPECTED_BUNDLED_FONTS)) {
    const fpath = path.join(fontsDir, fname);
    if (!fs.existsSync(fpath)) {
      bundledAssets.push({
        file: `assets/fonts/${fname}`,
        exists: false,
        matchesBaseline: false,
      });
      continue;
    }
    const buf = fs.readFileSync(fpath);
    const sha256 = sha256Buffer(buf);
    const entry = {
      file: `assets/fonts/${fname}`,
      exists: true,
      bytes: buf.length,
      sha256,
      license: "OFL-1.1",
      redistributionStatus: "directly-redistributed-in-cli-tarball",
      matchesBaseline: buf.length === expected.bytes && sha256 === expected.sha256,
    };
    if (fname === "OFL.txt") {
      const oflText = buf.toString("utf8");
      entry.copyrightStatements = extractCopyrights(oflText);
      entry.hasReservedFontNameClause = /Reserved Font Name/i.test(oflText);
    }
    bundledAssets.push(entry);
  }

  const packages = [...resolvedMap.values()].sort((a, b) =>
    a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name),
  );
  const missingFontAssetCount = bundledAssets.filter((a) => !a.exists || !a.matchesBaseline).length;
  const unresolvedCount =
    packages.reduce((acc, p) => acc + p.unresolvedFindings.length, 0) + missingFontAssetCount;
  const licenseSummary = {};
  for (const p of packages) {
    licenseSummary[p.spdx] = (licenseSummary[p.spdx] ?? 0) + 1;
  }

  return {
    schemaVersion: 1,
    auditScope: "technical-dependency-and-notice-audit",
    mode,
    platform: platformName,
    nodeVersion: process.version,
    rootPackage: {
      name: rootPkg.name,
      version: rootPkg.version,
      license: rootPkg.license,
      os: Array.isArray(rootPkg.os) ? rootPkg.os : null,
    },
    packageCount: packages.length,
    unresolvedCount,
    licenseSummary,
    bundledAssets,
    packages,
  };
}

function parseArgs(argv) {
  const opts = {
    repoRoot: DEFAULT_REPO_ROOT,
    consumerDir: null,
    outFile: null,
    platformName: process.platform === "win32" ? "windows" : "linux",
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") opts.json = true;
    else if (arg === "--consumer-dir") opts.consumerDir = path.resolve(argv[++i]);
    else if (arg === "--out") opts.outFile = path.resolve(argv[++i]);
    else if (arg === "--platform") opts.platformName = argv[++i];
    else if (arg === "--repo-root") opts.repoRoot = path.resolve(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.platformName !== "windows") {
    throw new Error(
      `Unsupported target platform '${opts.platformName}': release pipeline targets Windows-only ('windows').`,
    );
  }
  const rootPkgJsonPath = opts.consumerDir
    ? path.join(opts.consumerDir, "node_modules", "@logo-crafter", "cli", "package.json")
    : path.join(opts.repoRoot, "packages", "cli", "package.json");
  const fontsDir = opts.consumerDir
    ? path.join(opts.consumerDir, "node_modules", "@logo-crafter", "cli", "assets", "fonts")
    : path.join(opts.repoRoot, "packages", "cli", "assets", "fonts");

  const report = auditCliDependencies({
    rootPkgJsonPath,
    fontsDir,
    platformName: opts.platformName,
    mode: opts.consumerDir ? "clean-npm-consumer" : "monorepo-prod",
  });

  const pkgPathForVersion = path.join(opts.repoRoot, "packages", "cli", "package.json");
  const cliVersion = fs.existsSync(pkgPathForVersion)
    ? readTargetCliVersion(opts.repoRoot)
    : report.rootPackage.version;

  const outFile =
    opts.outFile ??
    path.join(
      opts.repoRoot,
      ".out",
      "release",
      `v${cliVersion}`,
      "licenses",
      `production-dependencies-${opts.platformName}.json`,
    );
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + "\n", "utf8");

  if (opts.json) {
    process.stdout.write(
      JSON.stringify({
        ok: report.unresolvedCount === 0,
        platform: report.platform,
        mode: report.mode,
        packageCount: report.packageCount,
        unresolvedCount: report.unresolvedCount,
        licenseSummary: report.licenseSummary,
        bundledFontMatches: report.bundledAssets.every((a) => a.exists && a.matchesBaseline),
        outFile: path.relative(opts.repoRoot, outFile).replace(/\\/g, "/"),
      }) + "\n",
    );
  } else {
    console.log(
      `License audit (${report.platform}, ${report.mode}): ${report.packageCount} packages, unresolved=${report.unresolvedCount}`,
    );
    console.log("Summary:", JSON.stringify(report.licenseSummary));
  }

  if (report.unresolvedCount > 0) {
    process.exitCode = 1;
  }
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main();
}
