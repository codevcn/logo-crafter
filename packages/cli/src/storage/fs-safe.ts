import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AppError } from "../errors/codes.js";

export interface SafeFileOps {
  openSync?: typeof fs.openSync;
  writeFileSync?: typeof fs.writeFileSync;
  fsyncSync?: typeof fs.fsyncSync;
  closeSync?: typeof fs.closeSync;
  linkSync?: typeof fs.linkSync;
  renameSync?: typeof fs.renameSync;
  rmSync?: typeof fs.rmSync;
}

/**
 * Create directory safely (including nested parents) without throwing raw OS errors.
 */
export function ensureDirSafe(dirPath: string): void {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
  } catch {
    throw new AppError("IO_ERROR", "Failed to create required directory safely.");
  }
}

function writeAndFsyncTempFile(
  resolvedTarget: string,
  content: Buffer | string,
  mode: number,
  ops?: SafeFileOps,
): string {
  const openFn = ops?.openSync ?? fs.openSync;
  const writeFn = ops?.writeFileSync ?? fs.writeFileSync;
  const fsyncFn = ops?.fsyncSync ?? fs.fsyncSync;
  const closeFn = ops?.closeSync ?? fs.closeSync;
  const rmFn = ops?.rmSync ?? fs.rmSync;

  ensureDirSafe(path.dirname(resolvedTarget));
  const tmpPath = `${resolvedTarget}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  let fd: number | undefined;

  try {
    fd = openFn(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, mode);
    if (typeof content === "string") {
      writeFn(fd, content, "utf8");
    } else {
      writeFn(fd, content);
    }
    fsyncFn(fd);
    closeFn(fd);
    fd = undefined;
    return tmpPath;
  } catch {
    if (fd !== undefined) {
      try {
        closeFn(fd);
      } catch {
        // Ignore close failure
      }
    }
    try {
      if (fs.existsSync(tmpPath)) {
        rmFn(tmpPath, { force: true });
      }
    } catch {
      // Ignore cleanup error
    }
    throw new AppError("IO_ERROR", "Failed to write and sync temporary output file.");
  }
}

/**
 * Atomic file write via temp file -> fsync -> close -> rename.
 */
export function atomicWriteFileSync(
  targetPath: string,
  content: Buffer | string,
  mode = 0o600,
  ops?: SafeFileOps,
): void {
  const resolved = path.resolve(targetPath);
  const renameFn = ops?.renameSync ?? fs.renameSync;
  const rmFn = ops?.rmSync ?? fs.rmSync;
  const tmpPath = writeAndFsyncTempFile(resolved, content, mode, ops);

  try {
    renameFn(tmpPath, resolved);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) {
        rmFn(tmpPath, { force: true });
      }
    } catch {
      // Ignore cleanup error
    }
    throw new AppError("IO_ERROR", "Failed to publish output file atomically.");
  }
}

export function tryLstatSync(targetPath: string, errorContext: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return null;
    }
    if (code === "ENOTDIR") {
      throw new AppError(
        "INVALID_INPUT",
        "Output ancestor path must not be a regular file or symbolic link.",
      );
    }
    throw new AppError("IO_ERROR", `Unable to inspect ${errorContext}.`);
  }
}

export function assertValidExistingAncestors(targetPath: string): void {
  let cursor = path.dirname(path.resolve(targetPath));
  const ancestors: string[] = [];
  for (;;) {
    ancestors.push(cursor);
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  for (const anc of ancestors) {
    const lstat = tryLstatSync(anc, "output parent directory");
    if (!lstat) continue;
    if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
      throw new AppError(
        "INVALID_INPUT",
        "Output ancestor path must not be a regular file or symbolic link.",
      );
    }
  }
}

export function normalizeComparablePath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const dir = path.dirname(resolved);
  const base = path.basename(resolved);
  let realDir = dir;
  try {
    realDir = fs.realpathSync(dir);
  } catch {
    // Use resolved dir if parent doesn't exist yet
  }
  let full = path.join(realDir, base);
  try {
    if (fs.lstatSync(resolved)) {
      full = fs.realpathSync(resolved);
    }
  } catch {
    // Target might not exist yet
  }
  return process.platform === "win32" ? full.toLowerCase() : full;
}

/**
 * Guard against overwriting any input file with output (even when `--overwrite` is supplied).
 */
export function assertNotSameFileAsInputs(outputPath: string, inputPaths: readonly string[]): void {
  const normOut = normalizeComparablePath(outputPath);
  for (const inputPath of inputPaths) {
    if (!inputPath) continue;
    const normIn = normalizeComparablePath(inputPath);
    if (normOut === normIn) {
      throw new AppError(
        "INVALID_INPUT",
        "Output destination must not point to the same file as an input image.",
      );
    }
  }
}

function assertSingleDestinationWritable(targetPath: string, overwrite: boolean): void {
  assertValidExistingAncestors(targetPath);
  const lstat = tryLstatSync(targetPath, "output file target");
  if (!lstat) return;

  if (lstat.isSymbolicLink()) {
    throw new AppError("INVALID_INPUT", "Output target must not be a symbolic link or junction.");
  }
  if (lstat.isDirectory()) {
    throw new AppError("INVALID_INPUT", "Output destination cannot be an existing directory.");
  }
  if (!lstat.isFile()) {
    throw new AppError("INVALID_INPUT", "Output destination must be a regular file path.");
  }
  if (!overwrite) {
    throw new AppError(
      "FILE_EXISTS",
      "Output destination already exists. Pass --overwrite to replace existing files.",
    );
  }
}

/**
 * Generic single-output preflight helper (`D01`, `D07`, `R40`) for local processing commands
 * (`.png`, `.svg`, `.json`, `.css`) reusing `tryLstatSync` and same-input guards without altering
 * `resolveAndPreflightOutputPaths()` strict `.png` inference contracts.
 */
export function resolveSingleOutputPath(
  outputSpec: string,
  requiredExt: ".png" | ".svg" | ".json" | ".css",
  overwrite: boolean,
  inputPaths: readonly string[] = [],
): string {
  const resolved = path.resolve(outputSpec);
  if (!resolved.toLowerCase().endsWith(requiredExt)) {
    throw new AppError(
      "INVALID_INPUT",
      `Output target must use a ${requiredExt} file extension.`,
    );
  }
  assertNotSameFileAsInputs(resolved, inputPaths);
  assertSingleDestinationWritable(resolved, overwrite);
  return resolved;
}

/**
 * Resolve deterministic planned output `.png` paths for single (`--count 1`)
 * or batch (`--count > 1`) operations, enforce same-input destination protection,
 * and verify all ancestors and target types prior to inference.
 */
export function resolveAndPreflightOutputPaths(
  outputSpec: string,
  count: number,
  overwrite: boolean,
  inputPaths: readonly string[] = [],
): string[] {
  const resolved = path.resolve(outputSpec);
  const targets: string[] = [];

  if (count === 1) {
    if (!resolved.toLowerCase().endsWith(".png")) {
      throw new AppError(
        "INVALID_INPUT",
        "Single-image --output target must use a .png file extension.",
      );
    }
    assertNotSameFileAsInputs(resolved, inputPaths);
    assertSingleDestinationWritable(resolved, overwrite);
    targets.push(resolved);
  } else {
    assertValidExistingAncestors(path.join(resolved, "concept-01.png"));
    const lstat = tryLstatSync(resolved, "multi-output directory");
    if (lstat && (lstat.isSymbolicLink() || !lstat.isDirectory())) {
      throw new AppError(
        "INVALID_INPUT",
        "Multi-concept --output target must be a regular directory path.",
      );
    }
    for (let i = 1; i <= count; i++) {
      const suffix = String(i).padStart(2, "0");
      const candidate = path.join(resolved, `concept-${suffix}.png`);
      assertNotSameFileAsInputs(candidate, inputPaths);
      assertSingleDestinationWritable(candidate, overwrite);
      targets.push(candidate);
    }
  }

  return targets;
}

/**
 * Publish output Buffer or UTF-8 string content safely (`png`, `svg`, `json`, `css`).
 * When `overwrite=false`, writes & fsyncs a temp file first and publishes via atomic `linkSync`
 * (fail-closed on `EEXIST`) so incomplete bytes can never appear at `targetPath`.
 */
export function writeOutputFileSafe(
  targetPath: string,
  content: Buffer | string,
  overwrite: boolean,
  ops?: SafeFileOps,
): void {
  const buffer = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  const resolved = path.resolve(targetPath);
  assertSingleDestinationWritable(resolved, overwrite);

  const linkFn = ops?.linkSync ?? fs.linkSync;
  const rmFn = ops?.rmSync ?? fs.rmSync;

  if (!overwrite) {
    const tmpPath = writeAndFsyncTempFile(resolved, buffer, 0o644, ops);
    try {
      linkFn(tmpPath, resolved);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "EEXIST") {
        throw new AppError(
          "FILE_EXISTS",
          "Output destination was created concurrently. Pass --overwrite to replace existing files.",
        );
      }
      throw new AppError("IO_ERROR", "Failed to publish output file atomically without overwrite.");
    } finally {
      try {
        if (fs.existsSync(tmpPath)) {
          rmFn(tmpPath, { force: true });
        }
      } catch {
        // Ignore cleanup error
      }
    }
    return;
  }

  atomicWriteFileSync(resolved, buffer, 0o644, ops);
}
