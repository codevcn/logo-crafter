#!/usr/bin/env node

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SCHEMA_VERSION = 1;
const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 12;

const EXPECTED_COMMANDS = Object.freeze([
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

const MAX_STDOUT_BYTES = 1024 * 1024;
const MAX_STDERR_BYTES = 256 * 1024;
const PER_COMMAND_TIMEOUT_MS = 25_000;
const OVERALL_BUDGET_MS = 60_000;
const MAX_PATH_ENTRIES = 256;
const MAX_PACKAGE_JSON_BYTES = 64 * 1024;
const MAX_WORKSPACE_YAML_BYTES = 16 * 1024;
const TERMINATE_GRACE_MS = 500;
const TERMINATE_CONFIRM_MS = 2_000;
const TERMINATE_POLL_MS = 40;
const TASKKILL_TIMEOUT_MS = 3_000;
const STRICT_SEMVER_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const NODE_REQ_RE = /^>=\s*(\d{1,3})\.(\d{1,3})(?:\.(\d{1,3}))?$/;
const UTC_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STRICT_WIN_ABS_RE = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/;
const UTF8_FATAL_DECODER = new TextDecoder("utf-8", { fatal: true });

const STRIPPED_CHILD_ENV_KEYS = Object.freeze([
  "NODE_OPTIONS",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
]);

const STATIC_DIAGNOSTICS = Object.freeze({
  INVALID_ARGS: "Invalid check-tool arguments. Run with --help to view supported flags.",
  NODE_INCOMPATIBLE: "Node.js >=22.12.0 is required by the Logo Crafter CLI.",
  CLI_NOT_FOUND: "Unable to locate a compatible Logo Crafter CLI executable or entry point.",
  EXPLICIT_CLI_INVALID: "The provided --cli-path or LOGOCRAFTER_CLI_BIN target is missing, inaccessible, or unsupported.",
  UNSUPPORTED_SHIM_LAYOUT: "Windows .cmd/.bat shims are not executed directly and no trusted @logo-crafter/cli entry was found adjacent to the shim. Pass --cli-path <path-to-index.js>.",
  CLI_INCOMPATIBLE: "The resolved Logo Crafter CLI failed schema v1, Node version, or 14-command compatibility checks.",
  SUBPROCESS_TIMEOUT: "CLI subprocess exceeded the bounded execution timeout.",
  SUBPROCESS_SIGNALLED: "CLI subprocess terminated abnormally via OS signal.",
  SUBPROCESS_OUTPUT_EXCEEDED: "CLI subprocess output exceeded bounded stdout/stderr buffer limits.",
  SUBPROCESS_TERMINATION_UNCONFIRMED: "CLI subprocess tree termination could not be confirmed within the bounded cleanup window.",
  INVALID_CLI_JSON: "CLI subprocess emitted malformed UTF-8, non-JSON, or multiple JSON payloads.",
  UNEXPECTED_CLI_COMMAND: "CLI subprocess returned a different command name than requested.",
  INVALID_CLI_ENVELOPE: "CLI subprocess response failed required JSON envelope schema validation.",
  SUBPROCESS_EXEC_FAILED: "CLI subprocess failed to start or exited unexpectedly.",
  LOCAL_PROCESSING_NOT_READY: "CLI reported local processing dependencies are not ready.",
  CREDENTIALS_NOT_CONFIGURED: "Cloudflare Workers AI credentials are not configured cleanly for AI inference.",
  LEDGER_NOT_INITIALIZED: "Canonical local quota ledger is not initialized yet. Run `logocrafter setup` (or `logocrafter init`) before AI inference.",
  LEDGER_CORRUPT: "Canonical local quota ledger reported an unhealthy or corrupted state.",
  QUOTA_READ_FAILED: "Read-only CLI quota inspection failed.",
  AI_NOT_READY: "CLI AI inference prerequisites are not satisfied.",
  OPTIONAL_CAPABILITY_NOT_READY: "Optional local capabilities required by --mode all (Neplex or Brand Kit runtime) are unavailable.",
  INTERNAL_HELPER_ERROR: "Unexpected internal helper error occurred.",
});

const STATIC_WARNINGS = Object.freeze({
  NEPLEX_UNAVAILABLE: "Optional vectorizer engine 'neplex' is unavailable on this runtime; default 'imagetracer' remains usable.",
  ZIP_RUNTIME_UNAVAILABLE: "Brand Kit ZIP dependency ('jszip') is unavailable; `favicon` and `brand-kit --no-zip` remain usable when fonts & PDF are available.",
  BRAND_KIT_RUNTIME_INCOMPLETE: "Optional Brand Kit runtime prerequisites (bundled fonts, PDF, or ZIP) are incomplete.",
});

class HelperFailure extends Error {
  /**
   * @param {number} exitCode
   * @param {keyof typeof STATIC_DIAGNOSTICS} code
   */
  constructor(exitCode, code) {
    super(STATIC_DIAGNOSTICS[code] ?? STATIC_DIAGNOSTICS.INTERNAL_HELPER_ERROR);
    this.exitCode = exitCode;
    this.code = code;
  }
}

function makeDiagnostic(code) {
  return {
    code,
    message: STATIC_DIAGNOSTICS[code] ?? STATIC_DIAGNOSTICS.INTERNAL_HELPER_ERROR,
  };
}

function makeWarning(code) {
  return {
    code,
    message: STATIC_WARNINGS[code] ?? code,
  };
}

function createEmptyEnvelope(mode) {
  return {
    schemaVersion: SCHEMA_VERSION,
    tool: "logo-crafter",
    mode,
    success: false,
    cli: {
      reachable: false,
      version: null,
      source: "none",
      invocation: null,
    },
    readiness: {
      cliReady: false,
      localReady: false,
      neplexReady: false,
      brandKitReady: false,
      aiReady: null,
    },
    checks: {
      nodeCompatible: null,
      capabilitiesCompatible: false,
      credentialsConfigured: null,
      ledgerInitialized: null,
      ledgerHealthy: null,
      quotaReadable: null,
      cloudAuthVerified: null,
    },
    diagnostics: [],
    warnings: [],
  };
}

function isNodeVersionAtLeast(versionStr, reqMajor, reqMinor) {
  const clean = String(versionStr).replace(/^[^0-9]*/, "");
  const parts = clean.split(".").map((s) => Number.parseInt(s, 10));
  if (parts.length < 2 || !Number.isInteger(parts[0]) || !Number.isInteger(parts[1])) {
    return false;
  }
  return parts[0] > reqMajor || (parts[0] === reqMajor && parts[1] >= reqMinor);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isStrictAbsolutePath(candidate, platform = process.platform) {
  if (typeof candidate !== "string") return false;
  const trimmed = candidate.trim();
  if (!trimmed || hasUnsafeControlChars(trimmed) || trimmed === "." || trimmed === "..") {
    return false;
  }
  if (platform === "win32") {
    return path.win32.isAbsolute(trimmed) && STRICT_WIN_ABS_RE.test(trimmed);
  }
  return trimmed.startsWith("/") && path.posix.isAbsolute(trimmed);
}

function checkNodeAgainstRequirement(currentNodeVersion, requiredConstraint) {
  if (!isNodeVersionAtLeast(currentNodeVersion, MIN_NODE_MAJOR, MIN_NODE_MINOR)) {
    return false;
  }
  if (typeof requiredConstraint !== "string") {
    return false;
  }
  const match = requiredConstraint.trim().match(NODE_REQ_RE);
  if (!match) {
    return false;
  }
  const reqMajor = Number.parseInt(match[1], 10);
  const reqMinor = Number.parseInt(match[2], 10);
  const reqPatch = match[3] ? Number.parseInt(match[3], 10) : 0;
  const curParts = String(currentNodeVersion)
    .split(".")
    .map((s) => Number.parseInt(s, 10));
  const cMajor = curParts[0] ?? 0;
  const cMinor = curParts[1] ?? 0;
  const cPatch = curParts[2] ?? 0;
  if (cMajor !== reqMajor) return cMajor > reqMajor;
  if (cMinor !== reqMinor) return cMinor > reqMinor;
  return cPatch >= reqPatch;
}

function isPathInsideDir(targetPath, parentDir, platform = process.platform) {
  const norm = (p) => (platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  const rel = path.relative(norm(parentDir), norm(targetPath));
  if (rel === "") return false;
  if (path.isAbsolute(rel)) return false;
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || rel.startsWith("../")) {
    return false;
  }
  return true;
}

function hasUnsafeControlChars(raw) {
  return /[\u0000-\u001F\u007F]/.test(raw);
}

function readBoundedRegularFileUtf8(filePath, maxBytes) {
  let lstat;
  try {
    lstat = fs.lstatSync(filePath);
  } catch {
    return null;
  }
  let realPath;
  try {
    realPath = fs.realpathSync(filePath);
  } catch {
    return null;
  }
  let stat;
  try {
    stat = lstat.isSymbolicLink() ? fs.statSync(realPath) : lstat;
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) {
    return null;
  }
  try {
    return { realPath, content: fs.readFileSync(realPath, "utf8") };
  } catch {
    return null;
  }
}

/**
 * Resolve a safe JavaScript CLI entry adjacent to a Windows `.cmd` shim without
 * enabling OS shell execution or interpreting arbitrary batch file commands.
 */
function resolveInstalledPackageEntryFromShimDir(shimDir) {
  const candidates = [
    path.join(shimDir, "node_modules", "@logo-crafter", "cli"),
    path.resolve(shimDir, "..", "node_modules", "@logo-crafter", "cli"),
  ];
  if (
    path.basename(shimDir).toLowerCase() === ".bin" &&
    path.basename(path.resolve(shimDir, "..")).toLowerCase() === "node_modules"
  ) {
    candidates.push(path.resolve(shimDir, "..", "@logo-crafter", "cli"));
  }
  for (const pkgDir of candidates) {
    let realPkgDir;
    try {
      realPkgDir = fs.realpathSync(pkgDir);
      if (!fs.statSync(realPkgDir).isDirectory()) continue;
    } catch {
      continue;
    }
    const pkgJson = readBoundedRegularFileUtf8(
      path.join(realPkgDir, "package.json"),
      MAX_PACKAGE_JSON_BYTES,
    );
    if (!pkgJson) continue;
    let parsedPkg;
    try {
      parsedPkg = JSON.parse(pkgJson.content);
    } catch {
      continue;
    }
    if (!parsedPkg || parsedPkg.name !== "@logo-crafter/cli") {
      continue;
    }
    let binRel = null;
    if (typeof parsedPkg.bin === "string") {
      binRel = parsedPkg.bin;
    } else if (parsedPkg.bin && typeof parsedPkg.bin.logocrafter === "string") {
      binRel = parsedPkg.bin.logocrafter;
    }
    if (!binRel || hasUnsafeControlChars(binRel)) {
      continue;
    }
    const joinedEntry = path.resolve(realPkgDir, binRel);
    if (!isPathInsideDir(joinedEntry, realPkgDir)) {
      continue;
    }
    let realEntry;
    try {
      realEntry = fs.realpathSync(joinedEntry);
      if (!isPathInsideDir(realEntry, realPkgDir)) continue;
      if (!fs.statSync(realEntry).isFile()) continue;
    } catch {
      continue;
    }
    const lower = realEntry.toLowerCase();
    if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
      return {
        executable: process.execPath,
        prefixArgs: [realEntry],
      };
    }
  }
  return null;
}

/**
 * Validate a resolved filesystem candidate target and build a shell-free invocation plan.
 */
function resolveTargetToInvocation(rawCandidatePath, strictExplicit) {
  if (typeof rawCandidatePath !== "string") {
    return { ok: false, code: strictExplicit ? "EXPLICIT_CLI_INVALID" : "CLI_NOT_FOUND" };
  }
  const trimmed = rawCandidatePath.trim();
  if (trimmed.length === 0 || hasUnsafeControlChars(trimmed)) {
    return { ok: false, code: strictExplicit ? "EXPLICIT_CLI_INVALID" : "CLI_NOT_FOUND" };
  }
  const resolved = path.resolve(trimmed);

  let stat;
  let realTarget;
  try {
    const lstat = fs.lstatSync(resolved);
    realTarget = fs.realpathSync(resolved);
    stat = lstat.isSymbolicLink() ? fs.statSync(realTarget) : lstat;
  } catch {
    return { ok: false, code: strictExplicit ? "EXPLICIT_CLI_INVALID" : "CLI_NOT_FOUND" };
  }
  if (!stat.isFile()) {
    return { ok: false, code: strictExplicit ? "EXPLICIT_CLI_INVALID" : "CLI_NOT_FOUND" };
  }

  const lowerReal = realTarget.toLowerCase();
  const lowerOrig = resolved.toLowerCase();

  if (lowerReal.endsWith(".js") || lowerReal.endsWith(".mjs") || lowerReal.endsWith(".cjs")) {
    return {
      ok: true,
      invocation: {
        executable: process.execPath,
        prefixArgs: [realTarget],
      },
    };
  }

  if (lowerReal.endsWith(".cmd") || lowerReal.endsWith(".bat") || lowerOrig.endsWith(".cmd") || lowerOrig.endsWith(".bat")) {
    if (process.platform === "win32") {
      const fromShimDir = resolveInstalledPackageEntryFromShimDir(path.dirname(resolved));
      if (fromShimDir) {
        return { ok: true, invocation: fromShimDir };
      }
    }
    return { ok: false, code: "UNSUPPORTED_SHIM_LAYOUT" };
  }

  if (lowerReal.endsWith(".ps1") || lowerOrig.endsWith(".ps1")) {
    return { ok: false, code: strictExplicit ? "EXPLICIT_CLI_INVALID" : "CLI_NOT_FOUND" };
  }

  if (process.platform === "win32") {
    if (lowerReal.endsWith(".exe")) {
      return {
        ok: true,
        invocation: {
          executable: realTarget,
          prefixArgs: [],
        },
      };
    }
    return { ok: false, code: strictExplicit ? "EXPLICIT_CLI_INVALID" : "CLI_NOT_FOUND" };
  }

  try {
    fs.accessSync(realTarget, fs.constants.X_OK);
  } catch {
    return { ok: false, code: strictExplicit ? "EXPLICIT_CLI_INVALID" : "CLI_NOT_FOUND" };
  }

  return {
    ok: true,
    invocation: {
      executable: realTarget,
      prefixArgs: [],
    },
  };
}

function readBoundedRegularJson(filePath, maxBytes, expectedParentDir) {
  const file = readBoundedRegularFileUtf8(filePath, maxBytes);
  if (!file) return null;
  if (expectedParentDir && !isPathInsideDir(file.realPath, expectedParentDir)) {
    return null;
  }
  try {
    const parsed = JSON.parse(file.content);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function resolveCoLocatedCheckoutCli() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const checkoutRoot = path.resolve(scriptDir, "..", "..", "..");
  let realCheckoutRoot;
  let realCliDir;
  try {
    realCheckoutRoot = fs.realpathSync(checkoutRoot);
    if (!fs.statSync(realCheckoutRoot).isDirectory()) return null;
    realCliDir = fs.realpathSync(path.join(realCheckoutRoot, "packages", "cli"));
    if (!isPathInsideDir(realCliDir, realCheckoutRoot) || !fs.statSync(realCliDir).isDirectory()) {
      return null;
    }
  } catch {
    return null;
  }

  // Require full recognized monorepo root + workspace declaration before trusting co-located checkout.
  const rootPkg = readBoundedRegularJson(
    path.join(realCheckoutRoot, "package.json"),
    MAX_PACKAGE_JSON_BYTES,
    realCheckoutRoot,
  );
  if (
    !rootPkg ||
    rootPkg.name !== "logo-crafter-monorepo" ||
    !isPlainObject(rootPkg.scripts) ||
    typeof rootPkg.scripts["build:cli"] !== "string" ||
    typeof rootPkg.scripts["test:cli"] !== "string"
  ) {
    return null;
  }

  const workspaceFile = readBoundedRegularFileUtf8(
    path.join(realCheckoutRoot, "pnpm-workspace.yaml"),
    MAX_WORKSPACE_YAML_BYTES,
  );
  if (
    !workspaceFile ||
    !isPathInsideDir(workspaceFile.realPath, realCheckoutRoot) ||
    !/^\s*-\s*["']?packages\/\*["']?\s*$/m.test(workspaceFile.content)
  ) {
    return null;
  }

  const cliPkg = readBoundedRegularJson(
    path.join(realCliDir, "package.json"),
    MAX_PACKAGE_JSON_BYTES,
    realCliDir,
  );
  if (!cliPkg || cliPkg.name !== "@logo-crafter/cli") {
    return null;
  }
  const declaredBin = isPlainObject(cliPkg.bin) ? cliPkg.bin.logocrafter : cliPkg.bin;
  if (typeof declaredBin !== "string" || hasUnsafeControlChars(declaredBin)) {
    return null;
  }
  const expectedBin = path.resolve(realCliDir, declaredBin);
  const distEntry = path.join(realCliDir, "dist", "index.js");
  if (
    (process.platform === "win32"
      ? expectedBin.toLowerCase() !== distEntry.toLowerCase()
      : expectedBin !== distEntry) ||
    !isPathInsideDir(expectedBin, realCliDir)
  ) {
    return null;
  }

  let realDist;
  try {
    const lstat = fs.lstatSync(distEntry);
    realDist = fs.realpathSync(distEntry);
    const stat = lstat.isSymbolicLink() ? fs.statSync(realDist) : lstat;
    if (!stat.isFile() || !isPathInsideDir(realDist, realCliDir)) {
      return null;
    }
  } catch {
    return null;
  }
  return {
    source: "repo",
    invocation: {
      executable: process.execPath,
      prefixArgs: [realDist],
    },
  };
}

function resolveCliFromBoundedPath() {
  const rawPath = process.env.PATH ?? process.env.Path ?? "";
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
    return null;
  }
  const entries = rawPath.split(path.delimiter).filter((p) => p.trim().length > 0);
  const limit = Math.min(entries.length, MAX_PATH_ENTRIES);
  const candidateNames =
    process.platform === "win32"
      ? ["logocrafter.exe", "logocrafter.cmd"]
      : ["logocrafter"];

  let sawUnsupportedShim = false;
  for (let i = 0; i < limit; i++) {
    const rawDir = entries[i].trim().replace(/^"(.*)"$/, "$1");
    // Never resolve implicit cwd-relative entries such as ".", "./bin", or Windows drive-relative paths.
    if (!isStrictAbsolutePath(rawDir)) continue;
    let dirStat;
    try {
      dirStat = fs.statSync(rawDir);
    } catch {
      continue;
    }
    if (!dirStat.isDirectory()) continue;

    for (const binName of candidateNames) {
      const candidatePath = path.join(rawDir, binName);
      if (!fs.existsSync(candidatePath)) continue;
      const resolved = resolveTargetToInvocation(candidatePath, false);
      if (resolved.ok) {
        return { source: "path", invocation: resolved.invocation };
      }
      if (resolved.code === "UNSUPPORTED_SHIM_LAYOUT") {
        sawUnsupportedShim = true;
      }
    }
  }

  if (sawUnsupportedShim) {
    return { errorCode: "UNSUPPORTED_SHIM_LAYOUT" };
  }
  return null;
}

function resolveCliInvocation(explicitCliPath) {
  if (explicitCliPath !== undefined) {
    const res = resolveTargetToInvocation(explicitCliPath, true);
    if (!res.ok) {
      throw new HelperFailure(3, res.code);
    }
    return { source: "explicit", invocation: res.invocation };
  }

  const envBin = process.env.LOGOCRAFTER_CLI_BIN;
  if (envBin !== undefined) {
    const res = resolveTargetToInvocation(envBin, true);
    if (!res.ok) {
      throw new HelperFailure(3, res.code);
    }
    return { source: "env", invocation: res.invocation };
  }

  const repoCli = resolveCoLocatedCheckoutCli();
  if (repoCli) {
    return repoCli;
  }

  const pathCli = resolveCliFromBoundedPath();
  if (pathCli && "invocation" in pathCli) {
    return pathCli;
  }
  if (pathCli && "errorCode" in pathCli) {
    throw new HelperFailure(3, pathCli.errorCode);
  }

  throw new HelperFailure(3, "CLI_NOT_FOUND");
}

function buildSafeChildEnv() {
  const clean = { ...process.env };
  const strippedUpper = new Set(STRIPPED_CHILD_ENV_KEYS.map((k) => k.toUpperCase()));
  for (const key of Object.keys(clean)) {
    const match =
      process.platform === "win32"
        ? strippedUpper.has(key.toUpperCase())
        : STRIPPED_CHILD_ENV_KEYS.includes(key) || strippedUpper.has(key);
    if (match) {
      delete clean[key];
    }
  }
  return clean;
}

function destroyChildPipes(child) {
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    if (!stream) continue;
    try {
      stream.removeAllListeners("data");
      stream.destroy();
    } catch {
      // ignore
    }
  }
}

function isPidAlive(targetPid) {
  try {
    process.kill(targetPid, 0);
    return true;
  } catch (err) {
    return !(err && err.code === "ESRCH");
  }
}

function isPosixGroupDead(pgid) {
  try {
    process.kill(-pgid, 0);
    return false;
  } catch (err) {
    return Boolean(err && err.code === "ESRCH");
  }
}

function resolveTrustedWindowsTaskkillPath() {
  const roots = [process.env.SystemRoot, process.env.SYSTEMROOT, process.env.WINDIR, "C:\\Windows"];
  for (const root of roots) {
    if (!isStrictAbsolutePath(root, "win32")) continue;
    const candidate = path.win32.join(root.trim(), "System32", "taskkill.exe");
    try {
      const real = fs.realpathSync(candidate);
      if (fs.statSync(real).isFile()) {
        return real;
      }
    } catch {
      continue;
    }
  }
  return null;
}

function waitMsReferenced(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitForDeadCondition(checkDeadFn, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (checkDeadFn()) return true;
    await waitMsReferenced(Math.min(TERMINATE_POLL_MS, Math.max(1, deadline - Date.now())));
  }
  return checkDeadFn();
}

async function terminateProcessTreeBounded(child, getChildExited) {
  const pid = child.pid;
  destroyChildPipes(child);
  if (!pid) return { confirmed: true };

  if (process.platform === "win32") {
    const taskkillPath = resolveTrustedWindowsTaskkillPath();
    if (!taskkillPath) {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      await waitForDeadCondition(() => getChildExited() && !isPidAlive(pid), 400);
      return { confirmed: false };
    }

    const killerRes = await new Promise((resolve) => {
      let killer;
      try {
        killer = spawn(taskkillPath, ["/PID", String(pid), "/T", "/F"], {
          shell: false,
          windowsHide: true,
          stdio: "ignore",
        });
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        resolve({ ok: false });
        return;
      }

      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        try {
          killer.kill("SIGKILL");
        } catch {
          // ignore
        }
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        resolve({ ok: false });
      }, TASKKILL_TIMEOUT_MS);

      killer.once("close", (killerCode, killerSignal) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const ok = killerSignal === null && killerCode === 0;
        if (!ok) {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
        resolve({ ok });
      });

      killer.once("error", () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        resolve({ ok: false });
      });
    });

    const treeDead = await waitForDeadCondition(() => getChildExited() && !isPidAlive(pid), 1_500);
    return { confirmed: Boolean(killerRes.ok && treeDead) };
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }

  if (await waitForDeadCondition(() => getChildExited() && isPosixGroupDead(pid), TERMINATE_GRACE_MS)) {
    return { confirmed: true };
  }

  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore
    }
  }

  const confirmed = await waitForDeadCondition(
    () => getChildExited() && isPosixGroupDead(pid),
    TERMINATE_CONFIRM_MS,
  );
  return { confirmed };
}

async function invokeBoundedCliJson(invocation, commandName, overallDeadlineMs) {
  const remaining = overallDeadlineMs - Date.now();
  if (remaining <= 0) {
    throw new HelperFailure(5, "SUBPROCESS_TIMEOUT");
  }
  const timeoutMs = Math.min(PER_COMMAND_TIMEOUT_MS, remaining);
  const args = [...invocation.prefixArgs, commandName, "--json"];

  return await new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(invocation.executable, args, {
        shell: false,
        windowsHide: true,
        detached: process.platform !== "win32",
        env: buildSafeChildEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      reject(new HelperFailure(5, "SUBPROCESS_EXEC_FAILED"));
      return;
    }

    const stdoutChunks = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let abortReason = null;
    let childExited = false;

    const finishReject = (failure) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(failure);
    };

    const abortAndReject = (failure) => {
      if (abortReason !== null) return;
      abortReason = failure;
      clearTimeout(timer);
      stdoutChunks.length = 0;
      terminateProcessTreeBounded(child, () => childExited)
        .then((termRes) => {
          finishReject(
            termRes.confirmed
              ? failure
              : new HelperFailure(5, "SUBPROCESS_TERMINATION_UNCONFIRMED"),
          );
        })
        .catch(() => {
          finishReject(new HelperFailure(5, "SUBPROCESS_TERMINATION_UNCONFIRMED"));
        });
    };

    const timer = setTimeout(() => {
      abortAndReject(new HelperFailure(5, "SUBPROCESS_TIMEOUT"));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      if (abortReason !== null) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        abortAndReject(new HelperFailure(5, "SUBPROCESS_OUTPUT_EXCEEDED"));
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on("data", (chunk) => {
      if (abortReason !== null) return;
      stderrBytes += chunk.length;
      if (stderrBytes > MAX_STDERR_BYTES) {
        abortAndReject(new HelperFailure(5, "SUBPROCESS_OUTPUT_EXCEEDED"));
      }
    });

    child.once("exit", () => {
      childExited = true;
    });

    child.once("error", () => {
      if (abortReason) return;
      destroyChildPipes(child);
      finishReject(new HelperFailure(5, "SUBPROCESS_EXEC_FAILED"));
    });

    child.once("close", (code, signal) => {
      childExited = true;
      clearTimeout(timer);
      if (abortReason) return;
      if (signal !== null) {
        finishReject(new HelperFailure(5, "SUBPROCESS_SIGNALLED"));
        return;
      }

      let rawOut;
      try {
        rawOut = UTF8_FATAL_DECODER.decode(Buffer.concat(stdoutChunks)).trim();
      } catch {
        finishReject(new HelperFailure(5, "INVALID_CLI_JSON"));
        return;
      }

      if (rawOut.length === 0) {
        finishReject(new HelperFailure(5, "INVALID_CLI_JSON"));
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(rawOut);
      } catch {
        finishReject(new HelperFailure(5, "INVALID_CLI_JSON"));
        return;
      }

      if (
        !isPlainObject(parsed) ||
        parsed.schemaVersion !== SCHEMA_VERSION ||
        typeof parsed.success !== "boolean" ||
        typeof parsed.command !== "string"
      ) {
        finishReject(new HelperFailure(5, "INVALID_CLI_ENVELOPE"));
        return;
      }

      if (parsed.command !== commandName) {
        finishReject(new HelperFailure(5, "UNEXPECTED_CLI_COMMAND"));
        return;
      }

      if (code === 0) {
        if (parsed.success !== true || !isPlainObject(parsed.data) || parsed.error !== undefined) {
          finishReject(new HelperFailure(5, "INVALID_CLI_ENVELOPE"));
          return;
        }
        settled = true;
        resolve({ exitCode: 0, envelope: parsed });
        return;
      }

      if (parsed.success !== false || !isPlainObject(parsed.error) || typeof parsed.error.code !== "string") {
        finishReject(new HelperFailure(5, "INVALID_CLI_ENVELOPE"));
        return;
      }

      settled = true;
      resolve({ exitCode: code ?? 1, envelope: parsed });
    });
  });
}

function parseHelperArgs(argv) {
  let mode = "local";
  let modeSet = false;
  let cliPath;
  let cliPathSet = false;
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--mode" || arg.startsWith("--mode=")) {
      if (modeSet) {
        throw new HelperFailure(2, "INVALID_ARGS");
      }
      const val = arg === "--mode" ? argv[++i] : arg.slice("--mode=".length);
      if (val !== "local" && val !== "ai" && val !== "all") {
        throw new HelperFailure(2, "INVALID_ARGS");
      }
      mode = val;
      modeSet = true;
      continue;
    }
    if (arg === "--cli-path" || arg.startsWith("--cli-path=")) {
      if (cliPathSet) {
        throw new HelperFailure(2, "INVALID_ARGS");
      }
      const val = arg === "--cli-path" ? argv[++i] : arg.slice("--cli-path=".length);
      if (val === undefined || val.trim().length === 0) {
        throw new HelperFailure(2, "INVALID_ARGS");
      }
      cliPath = val;
      cliPathSet = true;
      continue;
    }
    throw new HelperFailure(2, "INVALID_ARGS");
  }

  return { mode, cliPath, json, help };
}

function formatHelpText() {
  return [
    "Logo Crafter Pre-Flight Helper (check-tool.mjs)",
    "",
    "Usage:",
    "  node check-tool.mjs [--mode local|ai|all] [--cli-path <path>] [--json] [--help]",
    "",
    "Options:",
    "  --mode <local|ai|all>   Readiness scope to evaluate (default: local)",
    "  --cli-path <path>       Explicit Logo Crafter CLI executable or index.js entry",
    "  --json                  Emit one structured JSON readiness envelope on stdout",
    "  --help, -h              Show help",
    "",
    "Notes:",
    "  - Strictly read-only and offline: never calls init, Cloudflare API, or --check-auth.",
    "  - Supports LOGOCRAFTER_CLI_BIN when --cli-path is omitted.",
  ].join("\n");
}

function formatHumanSummary(envelope) {
  const lines = [
    `Logo Crafter Tool Check (mode=${envelope.mode}, success=${envelope.success})`,
    `CLI: reachable=${envelope.cli.reachable} source=${envelope.cli.source} version=${envelope.cli.version ?? "unknown"}`,
    `Readiness: cliReady=${envelope.readiness.cliReady} localReady=${envelope.readiness.localReady} neplexReady=${envelope.readiness.neplexReady} brandKitReady=${envelope.readiness.brandKitReady} aiReady=${String(envelope.readiness.aiReady)}`,
  ];
  for (const w of envelope.warnings) {
    lines.push(`Warning [${w.code}]: ${w.message}`);
  }
  for (const d of envelope.diagnostics) {
    lines.push(`Diagnostic [${d.code}]: ${d.message}`);
  }
  return lines.join("\n");
}

function emitResult(envelope, wantJson, exitCode) {
  if (wantJson) {
    process.stdout.write(JSON.stringify(envelope) + "\n");
  } else {
    process.stdout.write(formatHumanSummary(envelope) + "\n");
  }
  return exitCode;
}

function validateCapabilitiesData(capData) {
  if (!isPlainObject(capData)) {
    return { valid: false, version: null, nodeOk: false };
  }
  const versionOk = typeof capData.version === "string" && STRICT_SEMVER_RE.test(capData.version);
  const nodeOk = checkNodeAgainstRequirement(process.versions.node, capData.nodeRequired);
  const implCmds = Array.isArray(capData.implementedCommands) ? capData.implementedCommands : null;
  const cmdsOk = Boolean(
    implCmds &&
      implCmds.length === EXPECTED_COMMANDS.length &&
      new Set(implCmds).size === EXPECTED_COMMANDS.length &&
      EXPECTED_COMMANDS.every((c) => implCmds.includes(c)),
  );
  const compatible = versionOk && nodeOk && cmdsOk && capData.provider === "cloudflare";
  // Never echo free-form child suffix strings into envelope.cli.version.
  return { valid: compatible, version: versionOk ? capData.version : null, nodeOk };
}

function validateDoctorData(docData) {
  if (!isPlainObject(docData)) return false;
  const r = docData.readiness;
  const c = docData.checks;
  if (!isPlainObject(r) || !isPlainObject(c)) return false;
  return (
    typeof r.localProcessing === "boolean" &&
    typeof r.brandKit === "boolean" &&
    typeof r.aiInference === "boolean" &&
    typeof c.vectorizers?.imagetracer?.ok === "boolean" &&
    typeof c.vectorizers?.neplex?.ok === "boolean" &&
    typeof c.brandKit?.fonts?.ok === "boolean" &&
    typeof c.brandKit?.pdf?.ok === "boolean" &&
    typeof c.brandKit?.zip?.ok === "boolean" &&
    typeof c.credentials?.ok === "boolean" &&
    typeof c.ledger?.initialized === "boolean" &&
    typeof c.ledger?.ok === "boolean"
  );
}

function validateQuotaUsage(usage) {
  if (!isPlainObject(usage)) return false;
  if (typeof usage.utcDate !== "string" || !UTC_DATE_RE.test(usage.utcDate)) return false;
  if (!Number.isInteger(usage.requests) || usage.requests < 0) return false;
  if (typeof usage.estimatedUsage !== "number" || !Number.isFinite(usage.estimatedUsage) || usage.estimatedUsage < 0) {
    return false;
  }
  if (typeof usage.localTrackedUsage !== "number" || !Number.isFinite(usage.localTrackedUsage) || usage.localTrackedUsage < 0) {
    return false;
  }
  if (usage.providerReportedUsage !== null) {
    return false;
  }
  if (!Number.isInteger(usage.dailyLimit) || usage.dailyLimit <= 0) return false;
  return true;
}

async function runHelper(argv) {
  let opts;
  try {
    opts = parseHelperArgs(argv);
  } catch (err) {
    const mode = "local";
    const wantJson = argv.includes("--json");
    const env = createEmptyEnvelope(mode);
    const code = err instanceof HelperFailure ? err.code : "INVALID_ARGS";
    env.diagnostics.push(makeDiagnostic(code));
    return emitResult(env, wantJson, err instanceof HelperFailure ? err.exitCode : 2);
  }

  if (opts.help) {
    if (opts.json) {
      const env = createEmptyEnvelope(opts.mode);
      env.success = true;
      process.stdout.write(
        JSON.stringify({
          ...env,
          helpText: formatHelpText(),
        }) + "\n",
      );
    } else {
      process.stdout.write(formatHelpText() + "\n");
    }
    return 0;
  }

  const envelope = createEmptyEnvelope(opts.mode);
  const overallDeadlineMs = Date.now() + OVERALL_BUDGET_MS;

  if (!isNodeVersionAtLeast(process.versions.node, MIN_NODE_MAJOR, MIN_NODE_MINOR)) {
    envelope.checks.nodeCompatible = false;
    envelope.diagnostics.push(makeDiagnostic("NODE_INCOMPATIBLE"));
    return emitResult(envelope, opts.json, 3);
  }

  let resolvedCli;
  try {
    resolvedCli = resolveCliInvocation(opts.cliPath);
  } catch (err) {
    const failure = err instanceof HelperFailure ? err : new HelperFailure(3, "CLI_NOT_FOUND");
    envelope.checks.nodeCompatible = true;
    envelope.diagnostics.push(makeDiagnostic(failure.code));
    return emitResult(envelope, opts.json, failure.exitCode);
  }

  envelope.cli.source = resolvedCli.source;
  envelope.cli.invocation = {
    executable: resolvedCli.invocation.executable,
    prefixArgs: [...resolvedCli.invocation.prefixArgs],
  };

  // Step 1: capabilities --json
  let capRes;
  try {
    capRes = await invokeBoundedCliJson(
      resolvedCli.invocation,
      "capabilities",
      overallDeadlineMs,
    );
  } catch (err) {
    const failure = err instanceof HelperFailure ? err : new HelperFailure(5, "SUBPROCESS_EXEC_FAILED");
    envelope.diagnostics.push(makeDiagnostic(failure.code));
    return emitResult(envelope, opts.json, failure.exitCode);
  }

  if (capRes.exitCode !== 0) {
    envelope.diagnostics.push(makeDiagnostic("CLI_INCOMPATIBLE"));
    return emitResult(envelope, opts.json, 3);
  }

  const capCheck = validateCapabilitiesData(capRes.envelope.data);
  envelope.cli.reachable = true;
  envelope.cli.version = capCheck.version;
  envelope.checks.nodeCompatible = capCheck.nodeOk;
  envelope.checks.capabilitiesCompatible = capCheck.valid;

  if (!envelope.checks.capabilitiesCompatible) {
    envelope.diagnostics.push(makeDiagnostic(capCheck.nodeOk ? "CLI_INCOMPATIBLE" : "NODE_INCOMPATIBLE"));
    return emitResult(envelope, opts.json, 3);
  }

  envelope.readiness.cliReady = true;

  // Step 2: doctor --json (read-only, never passes --check-auth)
  let docRes;
  try {
    docRes = await invokeBoundedCliJson(resolvedCli.invocation, "doctor", overallDeadlineMs);
  } catch (err) {
    const failure = err instanceof HelperFailure ? err : new HelperFailure(5, "SUBPROCESS_EXEC_FAILED");
    envelope.diagnostics.push(makeDiagnostic(failure.code));
    return emitResult(envelope, opts.json, failure.exitCode);
  }

  if (docRes.exitCode !== 0) {
    envelope.diagnostics.push(makeDiagnostic("SUBPROCESS_EXEC_FAILED"));
    return emitResult(envelope, opts.json, 5);
  }

  const docData = docRes.envelope.data;
  if (!validateDoctorData(docData)) {
    envelope.diagnostics.push(makeDiagnostic("INVALID_CLI_ENVELOPE"));
    return emitResult(envelope, opts.json, 5);
  }

  const docReadiness = docData.readiness;
  const docChecks = docData.checks;
  const localReady =
    docReadiness.localProcessing === true && docChecks.vectorizers.imagetracer.ok === true;
  const neplexReady = localReady && docChecks.vectorizers.neplex.ok === true;
  const bkMeta = docChecks.brandKit;
  const bkDepsOk = Boolean(
    bkMeta.fonts.ok === true && bkMeta.pdf.ok === true && bkMeta.zip.ok === true,
  );
  const brandKitReady = localReady && docReadiness.brandKit === true && bkDepsOk;

  envelope.readiness.localReady = localReady;
  envelope.readiness.neplexReady = neplexReady;
  envelope.readiness.brandKitReady = brandKitReady;

  if (localReady && !neplexReady) {
    envelope.warnings.push(makeWarning("NEPLEX_UNAVAILABLE"));
  }
  if (localReady && !brandKitReady) {
    if (bkMeta.fonts.ok === true && bkMeta.pdf.ok === true && bkMeta.zip.ok === false) {
      envelope.warnings.push(makeWarning("ZIP_RUNTIME_UNAVAILABLE"));
    } else {
      envelope.warnings.push(makeWarning("BRAND_KIT_RUNTIME_INCOMPLETE"));
    }
  }

  if (!localReady) {
    envelope.diagnostics.push(makeDiagnostic("LOCAL_PROCESSING_NOT_READY"));
  }

  if (opts.mode === "local") {
    envelope.success = localReady;
    return emitResult(envelope, opts.json, envelope.success ? 0 : 4);
  }

  // Step 3 (ai / all modes): explicit credential + initialized ledger + read-only quota check (`D10`)
  const credsOk = docChecks.credentials.ok === true;
  const ledgerInitialized = docChecks.ledger.initialized === true;
  const ledgerHealthy = docChecks.ledger.ok === true;

  envelope.checks.credentialsConfigured = credsOk;
  envelope.checks.ledgerInitialized = ledgerInitialized;
  envelope.checks.ledgerHealthy = ledgerHealthy;

  if (!credsOk) {
    envelope.diagnostics.push(makeDiagnostic("CREDENTIALS_NOT_CONFIGURED"));
  }
  if (!ledgerInitialized) {
    envelope.diagnostics.push(makeDiagnostic("LEDGER_NOT_INITIALIZED"));
  } else if (!ledgerHealthy) {
    envelope.diagnostics.push(makeDiagnostic("LEDGER_CORRUPT"));
  }

  let quotaReadable = false;
  if (credsOk && ledgerInitialized && ledgerHealthy && docReadiness.aiInference === true) {
    let quotaRes;
    try {
      quotaRes = await invokeBoundedCliJson(resolvedCli.invocation, "quota", overallDeadlineMs);
    } catch (err) {
      const failure = err instanceof HelperFailure ? err : new HelperFailure(5, "SUBPROCESS_EXEC_FAILED");
      envelope.checks.quotaReadable = false;
      envelope.readiness.aiReady = false;
      envelope.diagnostics.push(makeDiagnostic(failure.code));
      return emitResult(envelope, opts.json, failure.exitCode);
    }

    if (quotaRes.exitCode === 0) {
      if (!validateQuotaUsage(quotaRes.envelope.data?.usage)) {
        envelope.checks.quotaReadable = false;
        envelope.readiness.aiReady = false;
        envelope.diagnostics.push(makeDiagnostic("INVALID_CLI_ENVELOPE"));
        return emitResult(envelope, opts.json, 5);
      }
      quotaReadable = true;
    } else {
      envelope.diagnostics.push(makeDiagnostic("QUOTA_READ_FAILED"));
    }
  } else {
    quotaReadable = false;
  }

  envelope.checks.quotaReadable = quotaReadable;
  const aiReady = Boolean(
    envelope.readiness.cliReady &&
      docReadiness.aiInference === true &&
      credsOk &&
      ledgerInitialized &&
      ledgerHealthy &&
      quotaReadable,
  );
  envelope.readiness.aiReady = aiReady;

  if (!aiReady && envelope.diagnostics.length === 0) {
    envelope.diagnostics.push(makeDiagnostic("AI_NOT_READY"));
  }

  if (opts.mode === "ai") {
    envelope.success = aiReady;
    return emitResult(envelope, opts.json, envelope.success ? 0 : 4);
  }

  // opts.mode === "all": requires local, AI, and optional local engines/brand-kit readiness
  const optionalReady = neplexReady && brandKitReady;
  if (!optionalReady) {
    envelope.diagnostics.push(makeDiagnostic("OPTIONAL_CAPABILITY_NOT_READY"));
  }
  envelope.success = Boolean(localReady && aiReady && optionalReady);
  return emitResult(envelope, opts.json, envelope.success ? 0 : 4);
}

runHelper(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch(() => {
    const wantJson = process.argv.slice(2).includes("--json");
    const env = createEmptyEnvelope("local");
    env.diagnostics.push(makeDiagnostic("INTERNAL_HELPER_ERROR"));
    process.exitCode = emitResult(env, wantJson, 1);
  });
