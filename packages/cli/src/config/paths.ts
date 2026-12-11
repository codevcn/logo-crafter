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

const REPO_MARKERS = [".git", "pnpm-workspace.yaml", "package.json"] as const;

export interface ProtectedWorkspaceRootOptions {
  osHomeDir?: string;
  canonicalStateDir?: string;
}

function tryRealpath(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function tryResolveTrustedHomeDir(): string | null {
  try {
    const raw = os.userInfo().homedir;
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (trimmed.length > 0 && path.isAbsolute(trimmed)) {
      return path.resolve(trimmed);
    }
  } catch {
    // Ignore os.userInfo() errors and fall back cleanly
  }
  return null;
}

function tryResolveCanonicalStateDirSafe(trustedHomeDir?: string): string | null {
  try {
    return path.resolve(resolveCanonicalStateDir(process.platform, trustedHomeDir));
  } catch {
    return null;
  }
}

function findAncestorRepoMarkers(startDir: string): string[] {
  let current: string;
  try {
    current = path.resolve(startDir);
  } catch {
    return [];
  }

  const found: string[] = [];
  for (;;) {
    let hasMarker = false;
    for (const marker of REPO_MARKERS) {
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

  return found;
}

function isNonProjectSystemOrAncestorDir(
  resolvedStart: string,
  options?: ProtectedWorkspaceRootOptions,
): boolean {
  // Filesystem roots (e.g., "C:\\" or "/") are never treated as unmarked project folders.
  if (path.dirname(resolvedStart) === resolvedStart) {
    return true;
  }

  const resolvedRealStart = tryRealpath(resolvedStart);
  const osHomeDir =
    options?.osHomeDir !== undefined
      ? path.isAbsolute(options.osHomeDir)
        ? path.resolve(options.osHomeDir)
        : null
      : tryResolveTrustedHomeDir();
  if (
    osHomeDir &&
    (isPathInsideDir(osHomeDir, resolvedStart) ||
      isPathInsideDir(tryRealpath(osHomeDir), resolvedRealStart))
  ) {
    return true;
  }

  const canonicalStateDir =
    options?.canonicalStateDir !== undefined
      ? path.isAbsolute(options.canonicalStateDir)
        ? path.resolve(options.canonicalStateDir)
        : null
      : options?.osHomeDir !== undefined
        ? osHomeDir
          ? tryResolveCanonicalStateDirSafe(osHomeDir)
          : null
        : tryResolveCanonicalStateDirSafe();
  if (
    canonicalStateDir &&
    (isPathInsideDir(canonicalStateDir, resolvedStart) ||
      isPathInsideDir(tryRealpath(canonicalStateDir), resolvedRealStart))
  ) {
    return true;
  }

  return false;
}

function isPathInsideWorkspace(targetPath: string, normalizedRoots: readonly string[]): boolean {
  return (
    normalizedRoots.some((root) => isPathInsideDir(targetPath, root)) ||
    findAncestorRepoMarkers(targetPath).length > 0
  );
}

/**
 * Walk ancestors up to the filesystem root and collect every containing package,
 * monorepo (`pnpm-workspace.yaml`), and Git root. Ensures nested `cwd` (such as
 * `packages/cli`) still protects the enclosing repository root and sibling packages.
 *
 * When no repository markers exist in any ancestor, filesystem roots and ancestors
 * enclosing the OS user home directory or canonical state directory return `[]` so
 * running from `%USERPROFILE%`, `C:\Users`, `AppData`, or `C:\` does not mistakenly
 * classify `<UserHome>\AppData\Local\LogoCrafter` as inside a project workspace.
 */
export function getProtectedWorkspaceRoots(
  startDir = process.cwd(),
  options?: ProtectedWorkspaceRootOptions,
): string[] {
  let resolvedStart: string;
  try {
    resolvedStart = path.resolve(startDir);
  } catch {
    return [];
  }

  const found = findAncestorRepoMarkers(resolvedStart);
  if (found.length > 0) {
    return found;
  }

  if (isNonProjectSystemOrAncestorDir(resolvedStart, options)) {
    return [];
  }

  return [resolvedStart];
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

function normalizeWorkspaceRoots(forbiddenRoots: readonly string[]): string[] {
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
  return normalizedRoots;
}

function tryLstatPath(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      return null;
    }
    throw new AppError("IO_ERROR", "Credentials path metadata could not be inspected.");
  }
}

function resolveAnySymlinkOrRealTarget(targetPath: string): string | null {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    try {
      const linkTarget = fs.readlinkSync(targetPath);
      return path.resolve(path.dirname(targetPath), linkTarget);
    } catch {
      return null;
    }
  }
}

/**
 * Validate that a canonical state directory and credentials target path (including any existing
 * symlinks, junctions, or ancestor segments) resolve strictly outside every protected workspace root.
 */
export function assertExternalDirOutsideRepo(
  stateDir: string,
  forbiddenRoots: readonly string[],
  fileName = "credentials.txt",
): { resolvedDir: string; resolvedFile: string } {
  let resolvedDir: string;
  let resolvedFile: string;
  try {
    resolvedDir = path.resolve(stateDir);
    resolvedFile = path.join(resolvedDir, fileName);
  } catch {
    throw new AppError("IO_ERROR", "Credentials directory path could not be resolved.");
  }

  const normalizedRoots = normalizeWorkspaceRoots([
    ...forbiddenRoots,
    ...findAncestorRepoMarkers(resolvedDir),
  ]);
  for (const root of normalizedRoots) {
    if (isPathInsideDir(resolvedDir, root) || isPathInsideDir(resolvedFile, root)) {
      throw new AppError(
        "FORBIDDEN_IN_REPO_CREDENTIALS",
        "Credentials files must not reside inside the project workspace.",
      );
    }
  }

  const fileLstat = tryLstatPath(resolvedFile);
  if (fileLstat) {
    const fileTarget = resolveAnySymlinkOrRealTarget(resolvedFile);
    if (fileTarget && isPathInsideWorkspace(fileTarget, normalizedRoots)) {
      throw new AppError(
        "FORBIDDEN_IN_REPO_CREDENTIALS",
        "Credentials symlink or junction target resolves inside the project workspace.",
      );
    }
    if (fileLstat.isSymbolicLink()) {
      throw new AppError(
        "FORBIDDEN_IN_REPO_CREDENTIALS",
        "Credentials file path must not be a symbolic link or junction.",
      );
    }
    if (!fileLstat.isFile()) {
      throw new AppError("IO_ERROR", "Credentials path must refer to a regular file.");
    }
  }

  const dirLstat = tryLstatPath(resolvedDir);
  if (dirLstat) {
    const dirTarget = resolveAnySymlinkOrRealTarget(resolvedDir);
    if (dirTarget && isPathInsideWorkspace(dirTarget, normalizedRoots)) {
      throw new AppError(
        "FORBIDDEN_IN_REPO_CREDENTIALS",
        "Credentials directory symlink or junction resolves inside the project workspace.",
      );
    }
    if (dirLstat.isSymbolicLink()) {
      throw new AppError(
        "FORBIDDEN_IN_REPO_CREDENTIALS",
        "Credentials directory path must not be a symbolic link or junction.",
      );
    }
    if (!dirLstat.isDirectory()) {
      throw new AppError("IO_ERROR", "Credentials state directory path must be a directory.");
    }
  }

  let cursor = path.dirname(resolvedDir);
  for (;;) {
    const ancLstat = tryLstatPath(cursor);
    if (ancLstat) {
      const ancTarget = resolveAnySymlinkOrRealTarget(cursor);
      if (ancTarget && isPathInsideWorkspace(ancTarget, normalizedRoots)) {
        throw new AppError(
          "FORBIDDEN_IN_REPO_CREDENTIALS",
          "Credentials directory ancestor resolves inside the project workspace.",
        );
      }
      if (!ancLstat.isDirectory()) {
        throw new AppError("IO_ERROR", "Credentials state directory ancestor must be a directory.");
      }
      break;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  return { resolvedDir, resolvedFile };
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

  const normalizedRoots = normalizeWorkspaceRoots([
    ...forbiddenRoots,
    ...findAncestorRepoMarkers(resolvedCandidate),
  ]);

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

  if (isPathInsideWorkspace(realTarget, normalizedRoots)) {
    throw new AppError(
      "FORBIDDEN_IN_REPO_CREDENTIALS",
      "Credentials symlink or junction target resolves inside the project workspace.",
    );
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
