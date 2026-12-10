import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { parseAndVerifyIcoBuffer } from "../brand-kit/ico-writer.js";
import { verifyBrandKitZipArchive } from "../brand-kit/zip-writer.js";
import { AppError } from "../errors/codes.js";
import {
  MAX_BRAND_INPUT_BYTES,
  MAX_BRAND_INPUT_PIXELS,
  MAX_ICO_BYTES,
  MAX_KIT_ARTIFACTS,
  MAX_KIT_CONTENT_BYTES,
  MAX_KIT_TOTAL_OUTPUT_BYTES,
  MAX_PDF_BYTES,
  MAX_ZIP_OUTPUT_BYTES,
  MAX_ZIP_UNCOMPRESSED_BYTES,
} from "../schemas/constants.js";
import {
  assertValidExistingAncestors,
  ensureDirSafe,
  normalizeComparablePath,
  tryLstatSync,
} from "./fs-safe.js";

export type DestinationKind = "favicon" | "brand-kit";

export type DestinationClassification =
  | { mode: "new" }
  | { mode: "replace-empty" }
  | { mode: "replace-kit" };

export interface DirectoryPublisherOps {
  lstatSync?: typeof fs.lstatSync;
  mkdirSync?: typeof fs.mkdirSync;
  openSync?: typeof fs.openSync;
  writeFileSync?: typeof fs.writeFileSync;
  fsyncSync?: typeof fs.fsyncSync;
  closeSync?: typeof fs.closeSync;
  renameSync?: typeof fs.renameSync;
  rmSync?: typeof fs.rmSync;
  readdirSync?: typeof fs.readdirSync;
  readFileSync?: typeof fs.readFileSync;
  realpathSync?: typeof fs.realpathSync;
}

export interface StagedOutputArtifact {
  relativePath: string;
  content: Buffer | string;
}

export interface BrandKitPublishVerifyInput {
  expectedSourceSha256: string;
  expectedWorkerManifestSha256: string;
  expectedWorkerZipSha256: string | null;
  hasZipArchive: boolean;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND_CHUNK = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

const EXPECTED_FAVICON_PNG_DIMENSIONS: Record<string, { width: number; height: number }> = {
  "favicon-16x16.png": { width: 16, height: 16 },
  "favicon-32x32.png": { width: 32, height: 32 },
  "favicon-48x48.png": { width: 48, height: 48 },
  "apple-touch-icon.png": { width: 180, height: 180 },
  "android-chrome-192x192.png": { width: 192, height: 192 },
  "android-chrome-512x512.png": { width: 512, height: 512 },
};

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function hasValidPngChunkStructureAndIdat(
  buf: Buffer,
  expectedWidth: number,
  expectedHeight: number,
): boolean {
  if (buf.byteLength < 67 || buf.byteLength > MAX_BRAND_INPUT_BYTES) return false;
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) return false;

  let offset = 8;
  let chunkIndex = 0;
  let hasIdat = false;
  let sawIend = false;

  while (offset + 12 <= buf.byteLength) {
    if (sawIend) return false;
    const length = buf.readUInt32BE(offset);
    if (length > 0x7fffffff) return false;
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const crcOffset = dataEnd;
    if (crcOffset + 4 > buf.byteLength) return false;

    const chunkType = buf.subarray(offset + 4, dataStart).toString("ascii");
    if (!/^[A-Za-z]{4}$/.test(chunkType)) return false;

    const expectedCrc = computeCrc32(buf.subarray(offset + 4, dataEnd));
    const actualCrc = buf.readUInt32BE(crcOffset);
    if (expectedCrc !== actualCrc) return false;

    if (chunkIndex === 0) {
      if (chunkType !== "IHDR" || length !== 13) return false;
      const width = buf.readUInt32BE(dataStart);
      const height = buf.readUInt32BE(dataStart + 4);
      if (width !== expectedWidth || height !== expectedHeight) return false;
    } else if (chunkType === "IDAT") {
      if (length > 0) hasIdat = true;
    } else if (chunkType === "IEND") {
      if (length !== 0) return false;
      if (!buf.subarray(offset, crcOffset + 4).equals(PNG_IEND_CHUNK)) return false;
      sawIend = true;
    }

    chunkIndex++;
    offset = crcOffset + 4;
  }

  return sawIend && hasIdat && offset === buf.byteLength;
}

async function isValidDecodedPngBufferWithSize(
  buf: Buffer,
  expectedWidth: number,
  expectedHeight: number,
): Promise<boolean> {
  if (!hasValidPngChunkStructureAndIdat(buf, expectedWidth, expectedHeight)) {
    return false;
  }
  try {
    const decoded = await sharp(buf, {
      limitInputPixels: MAX_BRAND_INPUT_PIXELS,
      failOn: "error",
    })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return (
      decoded.info.width === expectedWidth &&
      decoded.info.height === expectedHeight &&
      decoded.data.byteLength === expectedWidth * expectedHeight * 4
    );
  } catch {
    return false;
  }
}

const BrandKitManifestArtifactRecordSchema = z
  .object({
    role: z.string().min(1).max(128),
    path: z.string().min(1).max(256),
    mediaType: z.string().min(1).max(128),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    byteSize: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

const BrandKitManifestDiskSchema = z
  .object({
    schemaVersion: z.literal(1),
    generator: z
      .object({
        name: z.literal("logo-crafter"),
        version: z.string().min(1).max(64),
      })
      .strict(),
    brand: z.record(z.string(), z.unknown()),
    source: z
      .object({
        format: z.string().min(1),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        inkPolarity: z.string().min(1),
      })
      .strict(),
    appearance: z.record(z.string(), z.unknown()),
    iconExtraction: z.record(z.string(), z.unknown()),
    vectorization: z.record(z.string(), z.unknown()),
    typography: z.record(z.string(), z.unknown()),
    artifacts: z.array(BrandKitManifestArtifactRecordSchema).min(20).max(MAX_KIT_ARTIFACTS),
    warnings: z.array(z.string()),
  })
  .strict();

const WebManifestSchema = z
  .object({
    name: z.string().min(1),
    short_name: z.string().min(1),
    display: z.string().min(1),
    icons: z.array(
      z.object({
        src: z.string().min(1),
        sizes: z.string().min(1),
        type: z.literal("image/png"),
        purpose: z.string().min(1),
      }),
    ),
  })
  .passthrough();

export function isTerminationUnconfirmedError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === "object" &&
      (err as { terminationUnconfirmed?: unknown }).terminationUnconfirmed === true,
  );
}

export const FAVICON_RELATIVE_PATHS = [
  "android-chrome-192x192.png",
  "android-chrome-512x512.png",
  "apple-touch-icon.png",
  "favicon-16x16.png",
  "favicon-32x32.png",
  "favicon-48x48.png",
  "favicon.ico",
  "site.webmanifest",
] as const;

export const BRAND_KIT_NO_ZIP_RELATIVE_PATHS = [
  "README.md",
  "brand-guide.pdf",
  "brand-kit.json",
  "favicons/android-chrome-192x192.png",
  "favicons/android-chrome-512x512.png",
  "favicons/apple-touch-icon.png",
  "favicons/favicon-16x16.png",
  "favicons/favicon-32x32.png",
  "favicons/favicon-48x48.png",
  "favicons/favicon.ico",
  "favicons/site.webmanifest",
  "logos/icon-1024.png",
  "logos/logo-dark.png",
  "logos/logo-light.png",
  "logos/logo-transparent.png",
  "logos/logo.svg",
  "social/avatar-400x400.png",
  "social/banner-1500x500.png",
  "social/og-1200x630.png",
  "tokens/brand-colors.css",
  "tokens/brand-colors.json",
] as const;

export const BRAND_KIT_WITH_ZIP_RELATIVE_PATHS = [
  ...BRAND_KIT_NO_ZIP_RELATIVE_PATHS,
  "brand-kit.zip",
].sort() as readonly string[];

const BRAND_KIT_ALLOWED_DIRS = new Set(["favicons", "logos", "social", "tokens"]);

function normalizeRelPosix(rel: string): string {
  const normalized = rel.replace(/\\/g, "/");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.includes("..") ||
    normalized.startsWith("./") ||
    /^[a-zA-Z]:/.test(normalized)
  ) {
    throw new AppError("INVALID_INPUT", "Invalid relative output artifact path.");
  }
  return normalized;
}

function assertValidDestinationRootAndInput(
  outputDir: string,
  inputPaths: readonly string[],
  ops?: DirectoryPublisherOps,
): { resolvedDest: string; parentDir: string; destBase: string } {
  const resolvedDest = path.resolve(outputDir);
  const parentDir = path.dirname(resolvedDest);
  const destBase = path.basename(resolvedDest);

  if (!destBase || parentDir === resolvedDest || destBase.startsWith(".logo-crafter")) {
    throw new AppError(
      "INVALID_INPUT",
      "Output directory path must name a dedicated non-root directory.",
    );
  }

  assertValidExistingAncestors(resolvedDest);

  const lstatFn = ops?.lstatSync ?? fs.lstatSync;
  const realpathFn = ops?.realpathSync ?? fs.realpathSync;

  let parentStat: fs.Stats;
  try {
    parentStat = lstatFn(parentDir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new AppError(
        "INVALID_INPUT",
        "Output parent directory must exist and be a valid directory.",
      );
    }
    throw new AppError("IO_ERROR", "Unable to inspect output parent directory.");
  }

  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    throw new AppError(
      "INVALID_INPUT",
      "Output parent directory must be a regular directory, not a symbolic link.",
    );
  }

  const destStat = tryLstatSync(resolvedDest, "output directory target");
  if (destStat) {
    if (destStat.isSymbolicLink()) {
      throw new AppError(
        "INVALID_INPUT",
        "Output directory target must not be a symbolic link or junction.",
      );
    }
    if (!destStat.isDirectory()) {
      throw new AppError("INVALID_INPUT", "Output directory path points to a non-directory file.");
    }
  }

  // Reject input paths pointing to or living inside destination tree (even before destination exists)
  const realParent = realpathFn(parentDir);
  const canonicalDest =
    process.platform === "win32"
      ? path.join(realParent, destBase).toLowerCase()
      : path.join(realParent, destBase);
  const destNorm = normalizeComparablePath(resolvedDest);

  for (const inputPath of inputPaths) {
    if (!inputPath) continue;
    const inNorm = normalizeComparablePath(inputPath);
    for (const candidateDest of [canonicalDest, destNorm]) {
      if (
        inNorm === candidateDest ||
        inNorm.startsWith(candidateDest + path.sep) ||
        candidateDest.startsWith(inNorm + path.sep)
      ) {
        throw new AppError(
          "INVALID_INPUT",
          "Input source path must not reside inside or overlap the output directory tree.",
        );
      }
    }
  }

  return { resolvedDest, parentDir, destBase };
}

function getSiblingTransactionPaths(parentDir: string, destBase: string) {
  return {
    lockPath: path.join(parentDir, `.${destBase}.logo-crafter.lock`),
    txPath: path.join(parentDir, `.${destBase}.logo-crafter.tx.json`),
    makeStagingDir: () =>
      path.join(
        parentDir,
        `.${destBase}.logo-crafter.staging.${process.pid}.${crypto.randomBytes(6).toString("hex")}`,
      ),
    makeBackupDir: () =>
      path.join(
        parentDir,
        `.${destBase}.logo-crafter.backup.${process.pid}.${crypto.randomBytes(6).toString("hex")}`,
      ),
  };
}

function scanExistingDirectoryFiles(
  dirPath: string,
  ops?: DirectoryPublisherOps,
): { files: string[]; dirs: string[] } | null {
  const readdirFn = ops?.readdirSync ?? fs.readdirSync;
  const lstatFn = ops?.lstatSync ?? fs.lstatSync;
  const files: string[] = [];
  const dirs: string[] = [];

  const walk = (currentAbs: string, relPrefix: string): boolean => {
    const entries = readdirFn(currentAbs, { withFileTypes: false }) as string[];
    for (const entry of entries) {
      const abs = path.join(currentAbs, entry);
      const rel = relPrefix ? `${relPrefix}/${entry}` : entry;
      let stat: fs.Stats;
      try {
        stat = lstatFn(abs);
      } catch {
        return false;
      }
      if (stat.isSymbolicLink()) {
        return false;
      }
      if (stat.isDirectory()) {
        dirs.push(rel);
        if (!walk(abs, rel)) return false;
      } else if (stat.isFile()) {
        files.push(rel);
      } else {
        return false;
      }
    }
    return true;
  };

  if (!walk(dirPath, "")) {
    return null;
  }
  return {
    files: files.sort(),
    dirs: dirs.sort(),
  };
}

function setsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function tryLstatWithOps(
  targetPath: string,
  label: string,
  ops?: DirectoryPublisherOps,
): fs.Stats | null {
  if (!ops?.lstatSync) {
    return tryLstatSync(targetPath, label);
  }
  try {
    return ops.lstatSync(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") return null;
    throw new AppError("IO_ERROR", `Failed to inspect ${label}.`);
  }
}

function readBoundedFileBytesWithOps(
  absPath: string,
  maxBytes: number,
  ops?: DirectoryPublisherOps,
): Buffer | null {
  const lstatFn = ops?.lstatSync ?? fs.lstatSync;
  let st: fs.Stats;
  try {
    st = lstatFn(absPath);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size > maxBytes) {
    return null;
  }
  if (ops?.readFileSync) {
    try {
      const buf = ops.readFileSync(absPath);
      const out = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, "utf8");
      return out.byteLength <= maxBytes ? out : null;
    } catch {
      return null;
    }
  }
  const openFn = ops?.openSync ?? fs.openSync;
  const closeFn = ops?.closeSync ?? fs.closeSync;
  const flags =
    fs.constants.O_RDONLY |
    (typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0);
  let fd: number | undefined;
  try {
    fd = openFn(absPath, flags, 0o600);
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile() || fstat.size > maxBytes) {
      return null;
    }
    const chunks: Buffer[] = [];
    const scratch = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    while (true) {
      const n = fs.readSync(fd, scratch, 0, scratch.length, null);
      if (n <= 0) break;
      total += n;
      if (total > maxBytes) {
        return null;
      }
      chunks.push(Buffer.from(scratch.subarray(0, n)));
    }
    return Buffer.concat(chunks, total);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeFn(fd);
      } catch {
        // ignore
      }
    }
  }
}

function hashAndVerifyBoundedFile(
  absPath: string,
  expectedStatSize: number,
  maxBytesAllowed: number,
  ops?: DirectoryPublisherOps,
): { byteSize: number; sha256: string } {
  if (expectedStatSize > maxBytesAllowed) {
    throw new AppError("INVALID_INPUT", "Staged output artifact exceeds allowed byte limit.");
  }
  if (ops?.readFileSync) {
    const raw = ops.readFileSync(absPath);
    const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, "utf8");
    if (bytes.byteLength > maxBytesAllowed || bytes.byteLength !== expectedStatSize) {
      throw new AppError(
        "INVALID_INPUT",
        "Staged artifact size changed concurrently or exceeded allowed byte limit.",
      );
    }
    return {
      byteSize: bytes.byteLength,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    };
  }
  const openFn = ops?.openSync ?? fs.openSync;
  const closeFn = ops?.closeSync ?? fs.closeSync;
  const flags =
    fs.constants.O_RDONLY |
    (typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0);
  let fd: number | undefined;
  try {
    fd = openFn(absPath, flags, 0o600);
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile() || fstat.size > maxBytesAllowed || fstat.size !== expectedStatSize) {
      throw new AppError(
        "INVALID_INPUT",
        "Staged artifact type or size changed concurrently before commit.",
      );
    }
    const hash = crypto.createHash("sha256");
    const buf = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      total += n;
      if (total > maxBytesAllowed || total > expectedStatSize) {
        throw new AppError(
          "INVALID_INPUT",
          "Staged artifact grew concurrently beyond allowed byte budget.",
        );
      }
      hash.update(buf.subarray(0, n));
    }
    if (total !== expectedStatSize) {
      throw new AppError("IO_ERROR", "Staged artifact length mismatched lstat before commit.");
    }
    return {
      byteSize: total,
      sha256: hash.digest("hex"),
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("IO_ERROR", "Failed streaming validation of staged output artifact.");
  } finally {
    if (fd !== undefined) {
      try {
        closeFn(fd);
      } catch {
        // ignore
      }
    }
  }
}

const ALLOWED_WEBMANIFEST_ICONS: Record<string, ReadonlySet<string>> = {
  "192x192": new Set(["./android-chrome-192x192.png", "android-chrome-192x192.png"]),
  "512x512": new Set(["./android-chrome-512x512.png", "android-chrome-512x512.png"]),
};

function isValidWebManifestBuffer(buf: Buffer): boolean {
  if (buf.byteLength === 0 || buf.byteLength > 64 * 1024) return false;
  try {
    const parsedJson = JSON.parse(buf.toString("utf8"));
    const parsed = WebManifestSchema.safeParse(parsedJson);
    if (!parsed.success) return false;
    const icons = parsed.data.icons;
    if (icons.length < 2) return false;
    let seen192 = false;
    let seen512 = false;
    for (const icon of icons) {
      const allowedSrcs = ALLOWED_WEBMANIFEST_ICONS[icon.sizes];
      if (!allowedSrcs || !allowedSrcs.has(icon.src)) {
        return false;
      }
      if (!icon.purpose.split(/\s+/).includes("any")) {
        return false;
      }
      if (icon.sizes === "192x192") seen192 = true;
      if (icon.sizes === "512x512") seen512 = true;
    }
    return seen192 && seen512;
  } catch {
    return false;
  }
}

async function isValidIcoWithDecodedPngPayloads(icoBuf: Buffer): Promise<boolean> {
  try {
    const parsedIco = parseAndVerifyIcoBuffer(icoBuf);
    if (parsedIco.type !== 1 || parsedIco.count !== 3) return false;
    const sizes = parsedIco.entries.map((e) => e.pngIhdrWidth).sort((a, b) => a - b);
    if (sizes[0] !== 16 || sizes[1] !== 32 || sizes[2] !== 48) return false;
    for (const entry of parsedIco.entries) {
      const payload = icoBuf.subarray(entry.imageOffset, entry.imageOffset + entry.bytesInRes);
      if (!(await isValidDecodedPngBufferWithSize(payload, entry.pngIhdrWidth, entry.pngIhdrHeight))) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

async function isRecognizedFaviconDirectory(
  resolvedDest: string,
  ops?: DirectoryPublisherOps,
): Promise<boolean> {
  for (const [rel, dims] of Object.entries(EXPECTED_FAVICON_PNG_DIMENSIONS)) {
    const pngBuf = readBoundedFileBytesWithOps(path.join(resolvedDest, rel), MAX_BRAND_INPUT_BYTES, ops);
    if (!pngBuf || !(await isValidDecodedPngBufferWithSize(pngBuf, dims.width, dims.height))) {
      return false;
    }
  }
  const icoBuf = readBoundedFileBytesWithOps(path.join(resolvedDest, "favicon.ico"), MAX_ICO_BYTES, ops);
  if (!icoBuf || !(await isValidIcoWithDecodedPngPayloads(icoBuf))) {
    return false;
  }
  const wmBuf = readBoundedFileBytesWithOps(
    path.join(resolvedDest, "site.webmanifest"),
    64 * 1024,
    ops,
  );
  return Boolean(wmBuf && isValidWebManifestBuffer(wmBuf));
}

async function verifyBrandKitDirectoryRecords(
  rootDir: string,
  hasZipArchive: boolean,
  fileDigestMap: Map<string, { byteSize: number; sha256: string }>,
  integrity?: BrandKitPublishVerifyInput,
  ops?: DirectoryPublisherOps,
): Promise<boolean> {
  const manifestPath = path.join(rootDir, "brand-kit.json");
  const manifestBuf = readBoundedFileBytesWithOps(manifestPath, 4 * 1024 * 1024, ops);
  if (!manifestBuf) return false;

  const actualManifestInfo = fileDigestMap.get("brand-kit.json");
  if (
    integrity &&
    (!actualManifestInfo || actualManifestInfo.sha256 !== integrity.expectedWorkerManifestSha256)
  ) {
    return false;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(manifestBuf.toString("utf8"));
  } catch {
    return false;
  }
  const parsed = BrandKitManifestDiskSchema.safeParse(parsedJson);
  if (!parsed.success) return false;
  if (integrity && parsed.data.source.sha256 !== integrity.expectedSourceSha256) {
    return false;
  }

  const expectedTrackedPaths = BRAND_KIT_NO_ZIP_RELATIVE_PATHS.filter(
    (p) => p !== "brand-kit.json",
  ).sort();
  if (parsed.data.artifacts.length !== expectedTrackedPaths.length) {
    return false;
  }

  const seenRoles = new Set<string>();
  const seenPaths = new Set<string>();
  for (const rec of parsed.data.artifacts) {
    if (seenRoles.has(rec.role) || seenPaths.has(rec.path)) {
      return false;
    }
    seenRoles.add(rec.role);
    seenPaths.add(rec.path);
    const disk = fileDigestMap.get(rec.path);
    if (!disk || disk.byteSize !== rec.byteSize || disk.sha256 !== rec.sha256) {
      return false;
    }
  }
  if (!setsEqual([...seenPaths].sort(), expectedTrackedPaths)) {
    return false;
  }

  const pdfBuf = readBoundedFileBytesWithOps(path.join(rootDir, "brand-guide.pdf"), MAX_PDF_BYTES, ops);
  if (!pdfBuf || !pdfBuf.subarray(0, 6).toString("ascii").startsWith("%PDF-1")) {
    return false;
  }

  for (const [rel, dims] of Object.entries(EXPECTED_FAVICON_PNG_DIMENSIONS)) {
    const pngBuf = readBoundedFileBytesWithOps(
      path.join(rootDir, "favicons", rel),
      MAX_BRAND_INPUT_BYTES,
      ops,
    );
    if (!pngBuf || !(await isValidDecodedPngBufferWithSize(pngBuf, dims.width, dims.height))) {
      return false;
    }
  }

  const icoBuf = readBoundedFileBytesWithOps(
    path.join(rootDir, "favicons", "favicon.ico"),
    MAX_ICO_BYTES,
    ops,
  );
  if (!icoBuf || !(await isValidIcoWithDecodedPngPayloads(icoBuf))) {
    return false;
  }

  const wmBuf = readBoundedFileBytesWithOps(
    path.join(rootDir, "favicons", "site.webmanifest"),
    64 * 1024,
    ops,
  );
  if (!wmBuf || !isValidWebManifestBuffer(wmBuf)) {
    return false;
  }

  if (hasZipArchive) {
    const zipInfo = fileDigestMap.get("brand-kit.zip");
    const zipBuf = readBoundedFileBytesWithOps(
      path.join(rootDir, "brand-kit.zip"),
      MAX_ZIP_OUTPUT_BYTES,
      ops,
    );
    if (!zipInfo || !zipBuf || zipBuf.byteLength !== zipInfo.byteSize) {
      return false;
    }
    if (
      integrity &&
      (!integrity.expectedWorkerZipSha256 || zipInfo.sha256 !== integrity.expectedWorkerZipSha256)
    ) {
      return false;
    }
    const nonArchiveDigests = new Map<string, { byteSize: number; sha256: string }>();
    for (const rel of BRAND_KIT_NO_ZIP_RELATIVE_PATHS) {
      const entry = fileDigestMap.get(rel);
      if (!entry) return false;
      nonArchiveDigests.set(rel, entry);
    }
    // Note: if JSZip cannot load while verifying an existing ZIP before overwrite,
    // verifyBrandKitZipArchive throws AppError("INTERNAL_ERROR") so we fail closed.
    if (!(await verifyBrandKitZipArchive(zipBuf, nonArchiveDigests))) {
      return false;
    }
  } else if (integrity && integrity.expectedWorkerZipSha256 !== null) {
    return false;
  }

  return true;
}

async function isRecognizedCompleteKit(
  resolvedDest: string,
  kind: DestinationKind,
  ops?: DirectoryPublisherOps,
): Promise<boolean> {
  const scanned = scanExistingDirectoryFiles(resolvedDest, ops);
  if (!scanned) return false;

  if (kind === "favicon") {
    if (scanned.dirs.length > 0) return false;
    if (!setsEqual(scanned.files, [...FAVICON_RELATIVE_PATHS].sort())) return false;
    return await isRecognizedFaviconDirectory(resolvedDest, ops);
  }

  for (const d of scanned.dirs) {
    if (!BRAND_KIT_ALLOWED_DIRS.has(d)) return false;
  }

  const matchesNoZip = setsEqual(scanned.files, [...BRAND_KIT_NO_ZIP_RELATIVE_PATHS].sort());
  const matchesWithZip = setsEqual(scanned.files, [...BRAND_KIT_WITH_ZIP_RELATIVE_PATHS].sort());
  if (!matchesNoZip && !matchesWithZip) {
    return false;
  }

  const lstatFn = ops?.lstatSync ?? fs.lstatSync;
  const fileDigestMap = new Map<string, { byteSize: number; sha256: string }>();
  try {
    let contentBytes = 0;
    let totalBytes = 0;
    for (const rel of scanned.files) {
      const abs = path.join(resolvedDest, rel);
      const st = lstatFn(abs);
      if (!st.isFile() || st.isSymbolicLink()) return false;
      if (rel !== "brand-kit.zip") {
        contentBytes += st.size;
        if (contentBytes > MAX_KIT_CONTENT_BYTES) return false;
      }
      totalBytes += st.size;
      if (totalBytes > MAX_KIT_TOTAL_OUTPUT_BYTES) return false;
      const hashed = hashAndVerifyBoundedFile(
        abs,
        st.size,
        rel === "brand-kit.zip" ? MAX_ZIP_OUTPUT_BYTES : MAX_KIT_CONTENT_BYTES,
        ops,
      );
      fileDigestMap.set(rel, hashed);
    }
  } catch {
    return false;
  }

  return await verifyBrandKitDirectoryRecords(
    resolvedDest,
    matchesWithZip,
    fileDigestMap,
    undefined,
    ops,
  );
}

export async function classifyOutputDestination(
  outputDir: string,
  kind: DestinationKind,
  overwrite: boolean,
  inputPaths: readonly string[],
  ops?: DirectoryPublisherOps,
): Promise<{
  resolvedDest: string;
  parentDir: string;
  destBase: string;
  classification: DestinationClassification;
}> {
  const { resolvedDest, parentDir, destBase } = assertValidDestinationRootAndInput(
    outputDir,
    inputPaths,
    ops,
  );
  const sib = getSiblingTransactionPaths(parentDir, destBase);

  const txStat = tryLstatSync(sib.txPath, "destination transaction journal");
  if (txStat) {
    throw new AppError(
      "IO_ERROR",
      "An interrupted publication transaction journal exists for this output directory. Resolve or inspect recovery state before retrying.",
    );
  }

  const lockStat = tryLstatSync(sib.lockPath, "destination lock");
  if (lockStat) {
    throw new AppError(
      "IO_ERROR",
      "Output destination is currently locked by another active or interrupted operation.",
    );
  }

  const destStat = tryLstatSync(resolvedDest, "output directory");
  if (!destStat) {
    return { resolvedDest, parentDir, destBase, classification: { mode: "new" } };
  }

  if (!overwrite) {
    throw new AppError(
      "FILE_EXISTS",
      "Output directory already exists. Pass --overwrite to replace a recognized prior output directory.",
    );
  }

  const readdirFn = ops?.readdirSync ?? fs.readdirSync;
  const topEntries = readdirFn(resolvedDest);
  if (topEntries.length === 0) {
    return { resolvedDest, parentDir, destBase, classification: { mode: "replace-empty" } };
  }

  if (!(await isRecognizedCompleteKit(resolvedDest, kind, ops))) {
    throw new AppError(
      "INVALID_INPUT",
      "Refusing --overwrite on directory containing unrecognized, partial, or unrelated files.",
    );
  }

  return { resolvedDest, parentDir, destBase, classification: { mode: "replace-kit" } };
}

function writeAndFsyncFileDirect(
  targetPath: string,
  content: Buffer | string,
  ops?: DirectoryPublisherOps,
): void {
  const openFn = ops?.openSync ?? fs.openSync;
  const writeFn = ops?.writeFileSync ?? fs.writeFileSync;
  const fsyncFn = ops?.fsyncSync ?? fs.fsyncSync;
  const closeFn = ops?.closeSync ?? fs.closeSync;

  ensureDirSafe(path.dirname(targetPath));
  const buf = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  let fd: number | undefined;
  try {
    fd = openFn(targetPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC, 0o644);
    writeFn(fd, buf);
    fsyncFn(fd);
    closeFn(fd);
    fd = undefined;
  } catch (err) {
    if (fd !== undefined) {
      try {
        closeFn(fd);
      } catch {
        // ignore
      }
    }
    if (err instanceof AppError) throw err;
    throw new AppError("IO_ERROR", "Failed to write and fsync staged artifact.");
  }
}

function writeTxJournal(
  txPath: string,
  payload: Record<string, unknown>,
  ops?: DirectoryPublisherOps,
): void {
  const openFn = ops?.openSync ?? fs.openSync;
  const writeFn = ops?.writeFileSync ?? fs.writeFileSync;
  const fsyncFn = ops?.fsyncSync ?? fs.fsyncSync;
  const closeFn = ops?.closeSync ?? fs.closeSync;
  const renameFn = ops?.renameSync ?? fs.renameSync;
  const rmFn = ops?.rmSync ?? fs.rmSync;
  const txTmpPath = `${txPath}.tmp`;
  const data = Buffer.from(JSON.stringify(payload, null, 2) + "\n", "utf8");
  let fd: number | undefined;
  try {
    fd = openFn(txTmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC, 0o600);
    writeFn(fd, data);
    fsyncFn(fd);
    closeFn(fd);
    fd = undefined;
    renameFn(txTmpPath, txPath);
  } catch {
    if (fd !== undefined) {
      try {
        closeFn(fd);
      } catch {
        // ignore
      }
    }
    try {
      rmFn(txTmpPath, { force: true });
    } catch {
      // ignore
    }
    throw new AppError("IO_ERROR", "Failed to persist output publication transaction journal.");
  }
}

function tryRemovePath(target: string, recursive: boolean, ops?: DirectoryPublisherOps): void {
  const rmFn = ops?.rmSync ?? fs.rmSync;
  try {
    if (tryLstatWithOps(target, "cleanup path", ops)) {
      rmFn(target, { recursive, force: true });
    }
  } catch {
    // best-effort cleanup
  }
}

function acquireDestinationLock(
  lockPath: string,
  token: string,
  ops?: DirectoryPublisherOps,
): void {
  const openFn = ops?.openSync ?? fs.openSync;
  const writeFn = ops?.writeFileSync ?? fs.writeFileSync;
  const fsyncFn = ops?.fsyncSync ?? fs.fsyncSync;
  const closeFn = ops?.closeSync ?? fs.closeSync;
  const rmFn = ops?.rmSync ?? fs.rmSync;

  let fd: number | undefined;
  let createdByUs = false;
  try {
    fd = openFn(lockPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    createdByUs = true;
    writeFn(
      fd,
      JSON.stringify({ pid: process.pid, token, createdAt: new Date().toISOString() }),
      "utf8",
    );
    fsyncFn(fd);
    closeFn(fd);
    fd = undefined;
  } catch (err) {
    if (fd !== undefined) {
      try {
        closeFn(fd);
      } catch {
        // ignore
      }
    }
    if (createdByUs) {
      try {
        rmFn(lockPath, { force: true });
      } catch {
        // ignore
      }
    }
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "EEXIST") {
      throw new AppError(
        "IO_ERROR",
        "Output destination lock is already held by a concurrent or interrupted publisher.",
      );
    }
    throw new AppError("IO_ERROR", "Failed to acquire output destination publication lock.");
  }
}

function releaseOwnedLock(lockPath: string, token: string, ops?: DirectoryPublisherOps): void {
  const readFileFn = ops?.readFileSync ?? fs.readFileSync;
  const rmFn = ops?.rmSync ?? fs.rmSync;
  try {
    const raw = readFileFn(lockPath, "utf8");
    const parsed = JSON.parse(raw) as { token?: unknown };
    if (parsed?.token === token) {
      rmFn(lockPath, { force: true });
    }
  } catch {
    // Do not break primary error reporting or remove unowned locks
  }
}

/**
 * Staged transactional publication for multi-artifact directories (`favicon`, `brand-kit`, `D11`).
 * Never writes partial outputs directly into the final destination; supports lock acquisition,
 * staging validation, atomic new-dir commit, journaled overwrite backup/restore, and recovery safety.
 */
export async function publishDirectoryTransaction(params: {
  outputDir: string;
  kind: DestinationKind;
  overwrite: boolean;
  inputPaths: readonly string[];
  expectedRelativePaths: readonly string[];
  buildArtifacts: (ctx: {
    stagingDir: string;
    writeStaged: (relativePath: string, content: Buffer | string) => string;
  }) => Promise<readonly StagedOutputArtifact[] | void>;
  getBrandKitIntegrity?: () => BrandKitPublishVerifyInput | undefined;
  ops?: DirectoryPublisherOps;
}): Promise<{
  resolvedDest: string;
  publishedFiles: Array<{ relativePath: string; absolutePath: string; byteSize: number; sha256: string }>;
}> {
  const ops = params.ops;
  const pre = await classifyOutputDestination(
    params.outputDir,
    params.kind,
    params.overwrite,
    params.inputPaths,
    ops,
  );
  const { resolvedDest, parentDir, destBase } = pre;
  const expectedSorted = params.expectedRelativePaths.map(normalizeRelPosix).sort();

  if (expectedSorted.length === 0 || expectedSorted.length > MAX_KIT_ARTIFACTS) {
    throw new AppError("INVALID_INPUT", "Planned output artifact count exceeds allowed kit limits.");
  }

  const sib = getSiblingTransactionPaths(parentDir, destBase);
  const token = crypto.randomBytes(12).toString("hex");
  const stagingDir = sib.makeStagingDir();
  const backupDir = sib.makeBackupDir();
  const renameFn = ops?.renameSync ?? fs.renameSync;
  const mkdirFn = ops?.mkdirSync ?? fs.mkdirSync;
  const lstatFn = ops?.lstatSync ?? fs.lstatSync;

  acquireDestinationLock(sib.lockPath, token, ops);
  let preserveTxForRecovery = false;

  try {
    // Re-check destination under exclusive lock before creating staging dir
    if (tryLstatWithOps(sib.txPath, "transaction journal", ops)) {
      preserveTxForRecovery = true;
      throw new AppError(
        "IO_ERROR",
        "Interrupted publication transaction journal detected under lock.",
      );
    }

    const currentDestStat = tryLstatWithOps(resolvedDest, "output destination under lock", ops);
    let lockedMode: "new" | "replace-empty" | "replace-kit" = "new";
    if (currentDestStat) {
      if (!params.overwrite) {
        throw new AppError(
          "FILE_EXISTS",
          "Output directory appeared before publication. Refusing implicit overwrite.",
        );
      }
      if (currentDestStat.isSymbolicLink() || !currentDestStat.isDirectory()) {
        throw new AppError("INVALID_INPUT", "Output target must remain a regular directory.");
      }
      const readdirFn = ops?.readdirSync ?? fs.readdirSync;
      const entries = readdirFn(resolvedDest);
      if (entries.length === 0) {
        lockedMode = "replace-empty";
      } else if (await isRecognizedCompleteKit(resolvedDest, params.kind, ops)) {
        lockedMode = "replace-kit";
      } else {
        throw new AppError(
          "INVALID_INPUT",
          "Destination changed under lock to contain unrecognized files; refusing overwrite.",
        );
      }
    }

    mkdirFn(stagingDir, { recursive: false, mode: 0o755 });
    writeTxJournal(
      sib.txPath,
      {
        schemaVersion: 1,
        token,
        kind: params.kind,
        dest: resolvedDest,
        stagingDir,
        backupDir,
        phase: "staging",
      },
      ops,
    );

    const hasZipInPlan = expectedSorted.includes("brand-kit.zip");
    const nonArchiveCap = hasZipInPlan
      ? MAX_KIT_CONTENT_BYTES
      : Math.min(MAX_KIT_CONTENT_BYTES, MAX_ZIP_UNCOMPRESSED_BYTES);

    const stagedSeen = new Set<string>();
    let totalContentBytes = 0;
    let totalAllBytes = 0;

    const writeStaged = (relativePath: string, content: Buffer | string): string => {
      const norm = normalizeRelPosix(relativePath);
      if (!expectedSorted.includes(norm)) {
        throw new AppError("INVALID_INPUT", `Unexpected staged artifact path: ${norm}.`);
      }
      if (stagedSeen.has(norm)) {
        throw new AppError("INVALID_INPUT", `Duplicate staged artifact path: ${norm}.`);
      }
      const buf = typeof content === "string" ? Buffer.from(content, "utf8") : content;
      if (norm !== "brand-kit.zip") {
        totalContentBytes += buf.byteLength;
        if (totalContentBytes > nonArchiveCap) {
          throw new AppError(
            "INVALID_INPUT",
            `Staged non-archive kit content exceeds ${nonArchiveCap} bytes.`,
          );
        }
      }
      totalAllBytes += buf.byteLength;
      if (totalAllBytes > MAX_KIT_TOTAL_OUTPUT_BYTES) {
        throw new AppError(
          "INVALID_INPUT",
          `Staged total kit output exceeds ${MAX_KIT_TOTAL_OUTPUT_BYTES} bytes.`,
        );
      }

      const absTarget = path.resolve(stagingDir, norm);
      if (!absTarget.startsWith(stagingDir + path.sep)) {
        throw new AppError("INVALID_INPUT", "Staged artifact escapes staging directory.");
      }
      writeAndFsyncFileDirect(absTarget, buf, ops);
      stagedSeen.add(norm);
      return absTarget;
    };

    let returned: readonly StagedOutputArtifact[] | void;
    try {
      returned = await params.buildArtifacts({ stagingDir, writeStaged });
    } catch (buildErr) {
      if (isTerminationUnconfirmedError(buildErr)) {
        preserveTxForRecovery = true;
        try {
          writeTxJournal(
            sib.txPath,
            {
              schemaVersion: 1,
              token,
              kind: params.kind,
              dest: resolvedDest,
              stagingDir,
              backupDir,
              phase: "termination_unconfirmed",
            },
            ops,
          );
        } catch {
          // Existing staging journal preserved on atomic replace failure
        }
      }
      throw buildErr;
    }

    if (Array.isArray(returned)) {
      for (const art of returned) {
        const norm = normalizeRelPosix(art.relativePath);
        if (!stagedSeen.has(norm)) {
          writeStaged(norm, art.content);
        }
      }
    }

    // Verify complete expected inventory in staging before any publish transition
    const scannedStaging = scanExistingDirectoryFiles(stagingDir, ops);
    if (!scannedStaging || !setsEqual(scannedStaging.files, expectedSorted)) {
      throw new AppError(
        "IO_ERROR",
        "Staged artifact set is incomplete or mismatched; aborting publication safely.",
      );
    }

    if (scannedStaging.files.length > MAX_KIT_ARTIFACTS) {
      throw new AppError("INVALID_INPUT", "Staged artifact count exceeds allowed kit limits.");
    }

    // Pass 1 (A07): enforce cumulative content & total caps from lstat BEFORE opening or reading any bytes
    let statContentBytes = 0;
    let statAllBytes = 0;
    const stagedStats: Array<{ rel: string; abs: string; size: number }> = [];
    for (const rel of scannedStaging.files) {
      const abs = path.join(stagingDir, rel);
      const st = lstatFn(abs);
      if (!st.isFile() || st.isSymbolicLink()) {
        throw new AppError("IO_ERROR", "Staged artifact is not a regular file.");
      }
      if (rel !== "brand-kit.zip") {
        statContentBytes += st.size;
        if (statContentBytes > nonArchiveCap) {
          throw new AppError(
            "INVALID_INPUT",
            `Staged non-archive kit content exceeds ${nonArchiveCap} bytes.`,
          );
        }
      }
      statAllBytes += st.size;
      if (statAllBytes > MAX_KIT_TOTAL_OUTPUT_BYTES) {
        throw new AppError(
          "INVALID_INPUT",
          `Staged total kit output exceeds ${MAX_KIT_TOTAL_OUTPUT_BYTES} bytes.`,
        );
      }
      stagedStats.push({ rel, abs, size: st.size });
    }

    // Pass 2 (A07): bounded streaming descriptor hash/verify without unbounded readFileSync buffers
    let streamContentBytes = 0;
    let streamAllBytes = 0;
    const fileDigestMap = new Map<string, { byteSize: number; sha256: string }>();
    const artifactHashes = stagedStats.map(({ rel, abs, size }) => {
      const remContent = nonArchiveCap - streamContentBytes;
      const remAll = MAX_KIT_TOTAL_OUTPUT_BYTES - streamAllBytes;
      const maxForThisFile =
        rel === "brand-kit.zip"
          ? Math.min(MAX_ZIP_OUTPUT_BYTES, remAll)
          : Math.min(remContent, remAll);
      const verified = hashAndVerifyBoundedFile(abs, size, maxForThisFile, ops);
      if (rel !== "brand-kit.zip") {
        streamContentBytes += verified.byteSize;
      }
      streamAllBytes += verified.byteSize;
      fileDigestMap.set(rel, verified);
      return {
        relativePath: rel,
        absolutePath: path.join(resolvedDest, rel),
        byteSize: verified.byteSize,
        sha256: verified.sha256,
      };
    });

    // Pass 3 (A06): verify staged Brand Kit manifest/source/artifacts/worker digests BEFORE publication
    const brandKitIntegrity = params.getBrandKitIntegrity?.();
    if (params.kind === "brand-kit" && brandKitIntegrity) {
      const ok = await verifyBrandKitDirectoryRecords(
        stagingDir,
        brandKitIntegrity.hasZipArchive,
        fileDigestMap,
        brandKitIntegrity,
        ops,
      );
      if (!ok) {
        throw new AppError(
          "INTERNAL_ERROR",
          "Staged Brand Kit manifest or artifact integrity verification failed before publication.",
        );
      }
    }

    if (lockedMode === "new") {
      if (tryLstatWithOps(resolvedDest, "pre-commit destination check", ops)) {
        throw new AppError(
          "FILE_EXISTS",
          "Output directory was created concurrently before commit. Refusing implicit overwrite.",
        );
      }
      writeTxJournal(
        sib.txPath,
        {
          schemaVersion: 1,
          token,
          kind: params.kind,
          dest: resolvedDest,
          stagingDir,
          backupDir,
          phase: "committing",
        },
        ops,
      );
      try {
        renameFn(stagingDir, resolvedDest);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        let concurrentExists = false;
        try {
          lstatFn(resolvedDest);
          concurrentExists = true;
        } catch (lstatErr) {
          const lCode = (lstatErr as NodeJS.ErrnoException | undefined)?.code;
          if (lCode && lCode !== "ENOENT") {
            concurrentExists =
              tryLstatWithOps(resolvedDest, "concurrent destination check", ops) !== null;
          }
        }
        if (code === "EEXIST" || code === "ENOTEMPTY" || concurrentExists) {
          throw new AppError(
            "FILE_EXISTS",
            "Output directory appeared concurrently during commit.",
          );
        }
        throw new AppError("IO_ERROR", "Failed to publish new output directory atomically.");
      }
    } else {
      // Explicit overwrite transaction state machine (`A01` / `B01`):
      // After backup rename succeeds, ANY subsequent failure enters rollback or preserve-recovery!
      writeTxJournal(
        sib.txPath,
        {
          schemaVersion: 1,
          token,
          kind: params.kind,
          dest: resolvedDest,
          stagingDir,
          backupDir,
          phase: "backing_up",
        },
        ops,
      );
      try {
        renameFn(resolvedDest, backupDir);
      } catch {
        throw new AppError(
          "IO_ERROR",
          "Failed to move existing recognized directory to backup during overwrite.",
        );
      }

      let committedDest = false;
      let preCommitFailureReason = "Overwrite commit failed; previous recognized output directory was restored.";
      try {
        writeTxJournal(
          sib.txPath,
          {
            schemaVersion: 1,
            token,
            kind: params.kind,
            dest: resolvedDest,
            stagingDir,
            backupDir,
            phase: "replacing",
          },
          ops,
        );
        try {
          renameFn(stagingDir, resolvedDest);
          committedDest = true;
        } catch {
          preCommitFailureReason =
            "Overwrite commit failed; previous recognized output directory was restored.";
          throw new AppError("IO_ERROR", preCommitFailureReason);
        }
      } catch (err) {
        if (!committedDest) {
          if (err instanceof AppError && err.message.includes("transaction journal")) {
            preCommitFailureReason =
              "Publication transaction journal update failed before commit; previous recognized output directory was restored.";
          }
          let rollbackFailed = false;
          try {
            renameFn(backupDir, resolvedDest);
          } catch {
            rollbackFailed = true;
          }
          if (rollbackFailed) {
            preserveTxForRecovery = true;
            try {
              writeTxJournal(
                sib.txPath,
                {
                  schemaVersion: 1,
                  token,
                  kind: params.kind,
                  dest: resolvedDest,
                  stagingDir,
                  backupDir,
                  phase: "rollback_failed",
                },
                ops,
              );
            } catch {
              // Atomic write kept previous backing_up/replacing journal on disk!
            }
            throw new AppError(
              "IO_ERROR",
              "Overwrite commit and automatic rollback failed; recovery backup and transaction journal preserved.",
            );
          }
          throw new AppError("IO_ERROR", preCommitFailureReason);
        }
        throw err;
      }

      // Replacement IS live at resolvedDest (`committedDest === true`).
      // Any journal persistence failure here must NOT roll back or claim old kit is intact!
      try {
        writeTxJournal(
          sib.txPath,
          {
            schemaVersion: 1,
            token,
            kind: params.kind,
            dest: resolvedDest,
            stagingDir,
            backupDir,
            phase: "committed",
          },
          ops,
        );
      } catch {
        preserveTxForRecovery = true;
        throw new AppError(
          "IO_ERROR",
          "New output directory was committed at destination, but committed transaction journal update failed; backup and recovery journal preserved.",
        );
      }
      // Strictly remove backup only after committed journal succeeded (`A10` / `B09`):
      // if cleanup throws or leaves backup present, preserve committed journal and report truthful error.
      const rmFn = ops?.rmSync ?? fs.rmSync;
      try {
        if (tryLstatWithOps(backupDir, "backup directory cleanup", ops)) {
          rmFn(backupDir, { recursive: true, force: true });
        }
        if (tryLstatWithOps(backupDir, "post-cleanup backup check", ops)) {
          throw new Error("Backup directory still present after cleanup.");
        }
      } catch {
        preserveTxForRecovery = true;
        throw new AppError(
          "IO_ERROR",
          "New output directory was committed at destination, but backup directory cleanup failed; committed transaction journal and pending backup directory preserved.",
        );
      }
    }

    tryRemovePath(sib.txPath, false, ops);
    return {
      resolvedDest,
      publishedFiles: artifactHashes,
    };
  } finally {
    if (!preserveTxForRecovery) {
      tryRemovePath(stagingDir, true, ops);
      tryRemovePath(sib.txPath, false, ops);
    }
    releaseOwnedLock(sib.lockPath, token, ops);
  }
}
