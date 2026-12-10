import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppError } from "../errors/codes.js";

function normalizeForPlatform(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Exact path-segment containment check. Dot-prefixed child folders like `..cache`
 * or `..secrets` inside parentDir evaluate to `true` (inside parentDir).
 */
export function isPathInsideDir(targetPath: string, parentDir: string): boolean {
  const rel = path.relative(normalizeForPlatform(parentDir), normalizeForPlatform(targetPath));
  if (rel === "") return true;
  if (path.isAbsolute(rel)) return false;
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || rel.startsWith("../")) {
    return false;
  }
  return true;
}

/**
 * Walk ancestors up to the filesystem root and collect every containing package,
 * monorepo (`pnpm-workspace.yaml`), and Git root. Ensures nested `cwd` (such as
 * `packages/cli`) still protects the enclosing repository root and sibling packages.
 */
export function getProtectedWorkspaceRoots(startDir = process.cwd()): string[] {
  let current: string;
  try {
    current = path.resolve(startDir);
  } catch {
    return [process.cwd()];
  }

  const found: string[] = [];
  for (;;) {
    let hasMarker = false;
    for (const marker of [".git", "pnpm-workspace.yaml", "package.json"]) {
      try {
        if (fs.existsSync(path.join(current, marker))) {
          hasMarker = true;
          break;
        }
      } catch {
        // Ignore unreadable parent probes
      }
    }
    if (hasMarker) {
      found.push(current);
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return found.length > 0 ? found : [path.resolve(startDir)];
}

/**
 * Find the outermost containing monorepo / Git / package root for `startDir`.
 */
export function findWorkspaceRoot(startDir = process.cwd()): string {
  const roots = getProtectedWorkspaceRoots(startDir);
  return roots[roots.length - 1] ?? path.resolve(startDir);
}

/**
 * Resolve the immutable OS-user canonical state directory for Logo Crafter.
 * Uses `os.userInfo().homedir` (OS token/passwd lookup) directly and ignores
 * invocation-controlled environment variables (`LOCALAPPDATA`, `APPDATA`,
 * `USERPROFILE`, `HOME`, `XDG_STATE_HOME`, `LOGOCRAFTER_STATE_DIR`).
 */
export function resolveCanonicalStateDir(
  platform: NodeJS.Platform = process.platform,
  trustedHomeDir?: string,
): string {
  let homeDir = trustedHomeDir;
  if (homeDir === undefined) {
    try {
      homeDir = os.userInfo().homedir;
    } catch {
      homeDir = "";
    }
  }
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const cleanHome = homeDir.trim();
  if (cleanHome.length === 0 || !pathApi.isAbsolute(cleanHome)) {
    throw new AppError(
      "INTERNAL_ERROR",
      "Unable to resolve trusted OS user home directory for canonical state storage.",
    );
  }

  const baseHome = pathApi.resolve(cleanHome);
  if (platform === "win32") {
    return pathApi.join(baseHome, "AppData", "Local", "LogoCrafter");
  }
  if (platform === "darwin") {
    return pathApi.join(baseHome, "Library", "Application Support", "LogoCrafter");
  }
  return pathApi.join(baseHome, ".local", "state", "logo-crafter");
}

/**
 * Validate that a target file path and its resolved symlink/junction realpath live
 * strictly outside every protected workspace directory.
 */
export function assertExternalFileOutsideRepo(
  candidatePath: string,
  forbiddenRoots: readonly string[],
): string {
  let resolvedCandidate: string;
  try {
    resolvedCandidate = path.resolve(candidatePath);
  } catch {
    throw new AppError(
      "MISSING_CREDENTIALS",
      "Configured credentials path could not be resolved.",
    );
  }

  const normalizedRoots: string[] = [];
  for (const root of forbiddenRoots) {
    try {
      normalizedRoots.push(path.resolve(root));
      try {
        normalizedRoots.push(fs.realpathSync(root));
      } catch {
        // Keep resolved root even if realpath fails
      }
    } catch {
      // Skip invalid root
    }
  }

  for (const root of normalizedRoots) {
    if (isPathInsideDir(resolvedCandidate, root)) {
      throw new AppError(
        "FORBIDDEN_IN_REPO_CREDENTIALS",
        "Credentials files must not reside inside the project workspace.",
      );
    }
  }

  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(resolvedCandidate);
  } catch {
    throw new AppError(
      "MISSING_CREDENTIALS",
      "External credentials file does not exist or cannot be inspected.",
    );
  }

  let realTarget = resolvedCandidate;
  try {
    realTarget = fs.realpathSync(resolvedCandidate);
  } catch {
    throw new AppError(
      "MISSING_CREDENTIALS",
      "External credentials file target could not be resolved.",
    );
  }

  for (const root of normalizedRoots) {
    if (isPathInsideDir(realTarget, root)) {
      throw new AppError(
        "FORBIDDEN_IN_REPO_CREDENTIALS",
        "Credentials symlink or junction target resolves inside the project workspace.",
      );
    }
  }

  let targetStat: fs.Stats;
  try {
    targetStat = lstat.isSymbolicLink() ? fs.statSync(realTarget) : lstat;
  } catch {
    throw new AppError(
      "MISSING_CREDENTIALS",
      "External credentials file metadata could not be verified.",
    );
  }

  if (!targetStat.isFile()) {
    throw new AppError(
      "MISSING_CREDENTIALS",
      "External credentials path must refer to a regular file.",
    );
  }

  return realTarget;
}
