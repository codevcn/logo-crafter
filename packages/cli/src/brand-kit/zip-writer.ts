import crypto from "node:crypto";
import zlib from "node:zlib";
import type JSZipType from "jszip";
import { AppError } from "../errors/codes.js";
import {
  BRAND_KIT_DETERMINISTIC_DATE_ISO,
  MAX_KIT_ARTIFACTS,
  MAX_KIT_CONTENT_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_BYTES,
  MAX_ZIP_OUTPUT_BYTES,
  MAX_ZIP_UNCOMPRESSED_BYTES,
} from "../schemas/constants.js";

type JsZipConstructor = typeof JSZipType;

async function loadJsZipConstructor(): Promise<JsZipConstructor> {
  try {
    const mod = (await import("jszip")) as { default?: JsZipConstructor } & Partial<JsZipConstructor>;
    const ctor = (mod?.default ?? mod) as JsZipConstructor;
    if (typeof ctor !== "function" || typeof ctor.loadAsync !== "function") {
      throw new Error("Invalid JSZip module export.");
    }
    return ctor;
  } catch {
    throw new AppError(
      "INTERNAL_ERROR",
      "Required Brand Kit archive engine (jszip) could not be loaded.",
    );
  }
}

export async function checkZipRuntimeAvailable(): Promise<boolean> {
  try {
    await loadJsZipConstructor();
    return true;
  } catch {
    return false;
  }
}

export interface ZipInputEntry {
  relativePath: string;
  content: Buffer;
}

const BINARY_STORED_EXTENSIONS = [".png", ".ico", ".pdf"];

function assertSafeZipEntryPath(rawPath: string): string {
  if (
    !rawPath ||
    rawPath.includes("\\") ||
    rawPath.startsWith("/") ||
    rawPath.startsWith("./") ||
    rawPath.includes("..") ||
    /^[a-zA-Z]:/.test(rawPath) ||
    rawPath === "brand-kit.zip"
  ) {
    throw new AppError("INVALID_INPUT", `Unsafe or forbidden ZIP archive entry path: ${rawPath}`);
  }
  return rawPath;
}

function chooseZipCompression(relativePath: string): "STORE" | "DEFLATE" {
  const lower = relativePath.toLowerCase();
  if (BINARY_STORED_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return "STORE";
  }
  return "DEFLATE";
}

/**
 * Deterministic PKZIP builder backed by `jszip` under explicit MIT license election (`D01`, `D10`).
 * Enforces explicit allowlisted inventory, path traversal prevention, fixed timestamps,
 * stable entry ordering, and size/count limits (`D12`).
 */
export async function buildDeterministicBrandKitZip(
  entries: readonly ZipInputEntry[],
): Promise<Buffer> {
  if (entries.length === 0 || entries.length > MAX_ZIP_ENTRIES) {
    throw new AppError(
      "INVALID_INPUT",
      `Brand kit ZIP entry count (${entries.length}) must be between 1 and ${MAX_ZIP_ENTRIES}.`,
    );
  }

  const fixedDate = new Date(BRAND_KIT_DETERMINISTIC_DATE_ISO);
  const seen = new Set<string>();
  const sorted = [...entries]
    .map((entry) => ({
      relativePath: assertSafeZipEntryPath(entry.relativePath),
      content: entry.content,
    }))
    .sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));

  let totalUncompressed = 0;
  const JSZipCtor = await loadJsZipConstructor();
  const zip = new JSZipCtor();

  for (const item of sorted) {
    if (seen.has(item.relativePath)) {
      throw new AppError("INVALID_INPUT", `Duplicate ZIP archive entry path: ${item.relativePath}`);
    }
    seen.add(item.relativePath);

    if (item.content.byteLength > MAX_ZIP_ENTRY_BYTES) {
      throw new AppError(
        "INVALID_INPUT",
        `ZIP entry ${item.relativePath} exceeds ${MAX_ZIP_ENTRY_BYTES}-byte limit.`,
      );
    }
    totalUncompressed += item.content.byteLength;
    if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new AppError(
        "INVALID_INPUT",
        `Total uncompressed ZIP payload exceeds ${MAX_ZIP_UNCOMPRESSED_BYTES}-byte limit.`,
      );
    }

    const compression = chooseZipCompression(item.relativePath);
    zip.file(item.relativePath, item.content, {
      date: fixedDate,
      compression,
      compressionOptions: compression === "DEFLATE" ? { level: 6 } : undefined,
      createFolders: false,
      unixPermissions: "644",
    });
  }

  const zipBuf = await zip.generateAsync({
    type: "nodebuffer",
    platform: "UNIX",
  });

  if (zipBuf.byteLength > MAX_ZIP_OUTPUT_BYTES) {
    throw new AppError(
      "INVALID_INPUT",
      `Generated brand-kit.zip (${zipBuf.byteLength} bytes) exceeds ${MAX_ZIP_OUTPUT_BYTES}-byte limit.`,
    );
  }

  return zipBuf;
}

/**
 * Parse and validate an exported ZIP archive for automated test verification (`ZIP`).
 */
export async function inspectZipBufferForVerification(zipBuffer: Buffer): Promise<{
  entries: Array<{ name: string; byteSize: number; crcMatch: boolean; content: Buffer }>;
}> {
  const JSZipCtor = await loadJsZipConstructor();
  const loaded = await JSZipCtor.loadAsync(zipBuffer, { checkCRC32: true });
  const results: Array<{ name: string; byteSize: number; crcMatch: boolean; content: Buffer }> = [];

  for (const [name, obj] of Object.entries(loaded.files)) {
    if (obj.dir) continue;
    const content = await obj.async("nodebuffer");
    results.push({
      name,
      byteSize: content.byteLength,
      crcMatch: true,
      content,
    });
  }

  results.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { entries: results };
}

const ZIP_CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function computeZipCrc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = ZIP_CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipVerifyBudgetOverrides {
  maxEntryBytes?: number;
  maxUncompressedBytes?: number;
  maxArchiveBytes?: number;
}

export interface BoundedPkzipEntrySpec {
  name: string;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  expectedByteSize: number;
  expectedSha256: string;
  dataStart: number;
  dataEnd: number;
}

/**
 * Validate PKZIP Central Directory, Local File Headers, supported STORE/DEFLATE methods,
 * exact declared-vs-expected sizes, restricted layout (zero EOCD comment, contiguous LFH spans,
 * CD ending strictly at EOCD), non-overlapping payload slices, and budget caps BEFORE
 * performing any inflation or CRC work (`A15` / `B13` / `A17` / `B14`).
 */
export function inspectPkzipCentralDirectoryBounds(
  zipBuffer: Buffer,
  expectedDigests: ReadonlyMap<string, { byteSize: number; sha256: string }>,
  budgets?: ZipVerifyBudgetOverrides,
): BoundedPkzipEntrySpec[] | null {
  const maxArchiveBytes = budgets?.maxArchiveBytes ?? MAX_ZIP_OUTPUT_BYTES;
  const maxEntryBytes = Math.min(budgets?.maxEntryBytes ?? MAX_KIT_CONTENT_BYTES, MAX_ZIP_ENTRY_BYTES);
  const maxUncompressedBytes = budgets?.maxUncompressedBytes ?? MAX_ZIP_UNCOMPRESSED_BYTES;
  const expectedSorted = [...expectedDigests.keys()].sort();

  if (
    zipBuffer.byteLength < 22 ||
    zipBuffer.byteLength > maxArchiveBytes ||
    expectedSorted.length === 0 ||
    expectedSorted.length > MAX_KIT_ARTIFACTS
  ) {
    return null;
  }
  if (zipBuffer.readUInt32LE(0) !== 0x04034b50) {
    return null;
  }

  // Restricted generated-profile EOCD (`A17`/`B14`): require 0-length EOCD comment and exact 22-byte tail
  const eocdOffset = zipBuffer.byteLength - 22;
  if (zipBuffer.readUInt32LE(eocdOffset) !== 0x06054b50) {
    return null;
  }
  const eocdCommentLen = zipBuffer.readUInt16LE(eocdOffset + 20);
  if (eocdCommentLen !== 0) {
    return null;
  }

  const diskNum = zipBuffer.readUInt16LE(eocdOffset + 4);
  const cdDisk = zipBuffer.readUInt16LE(eocdOffset + 6);
  const diskEntries = zipBuffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  if (
    diskNum !== 0 ||
    cdDisk !== 0 ||
    diskEntries !== totalEntries ||
    totalEntries !== expectedSorted.length ||
    cdSize === 0 ||
    cdOffset + cdSize !== eocdOffset
  ) {
    return null;
  }

  let cursor = cdOffset;
  let cumulativeDeclared = 0;
  const cdNames = new Set<string>();
  const specs: BoundedPkzipEntrySpec[] = [];
  const dataRanges: Array<{ lfhStart: number; start: number; end: number }> = [];

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdOffset + cdSize) return null;
    if (zipBuffer.readUInt32LE(cursor) !== 0x02014b50) return null;

    const flags = zipBuffer.readUInt16LE(cursor + 8);
    const method = zipBuffer.readUInt16LE(cursor + 10);
    const crc32 = zipBuffer.readUInt32LE(cursor + 16);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const lfhOffset = zipBuffer.readUInt32LE(cursor + 42);
    const headerTotal = 46 + nameLen + extraLen + commentLen;
    if (cursor + headerTotal > cdOffset + cdSize) return null;

    // Reject encrypted (bit 0/6/13) or streaming-descriptor (bit 3) entries and unsupported compression methods
    if ((flags & 0x2049) !== 0 || (method !== 0 && method !== 8)) {
      return null;
    }

    const rawName = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    if (rawName.endsWith("/")) return null;
    let normalized: string;
    try {
      normalized = assertSafeZipEntryPath(rawName);
    } catch {
      return null;
    }
    if (cdNames.has(normalized)) return null;
    cdNames.add(normalized);

    const expected = expectedDigests.get(normalized);
    if (!expected) return null;

    // Crucial A15/B13 check BEFORE inflation: declared uncompressed size must match expected disk size & caps
    if (
      uncompressedSize !== expected.byteSize ||
      uncompressedSize > maxEntryBytes ||
      compressedSize > maxArchiveBytes
    ) {
      return null;
    }
    cumulativeDeclared += uncompressedSize;
    if (cumulativeDeclared > maxUncompressedBytes) {
      return null;
    }
    if (method === 0 && compressedSize !== uncompressedSize) {
      return null;
    }

    if (lfhOffset + 30 > cdOffset || zipBuffer.readUInt32LE(lfhOffset) !== 0x04034b50) {
      return null;
    }
    const lfhFlags = zipBuffer.readUInt16LE(lfhOffset + 6);
    const lfhMethod = zipBuffer.readUInt16LE(lfhOffset + 8);
    const lfhCrc32 = zipBuffer.readUInt32LE(lfhOffset + 14);
    const lfhCompSize = zipBuffer.readUInt32LE(lfhOffset + 18);
    const lfhUncompSize = zipBuffer.readUInt32LE(lfhOffset + 22);
    const lfhNameLen = zipBuffer.readUInt16LE(lfhOffset + 26);
    const lfhExtraLen = zipBuffer.readUInt16LE(lfhOffset + 28);
    const dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (
      dataStart > cdOffset ||
      dataEnd > cdOffset ||
      lfhFlags !== flags ||
      lfhMethod !== method ||
      lfhCrc32 !== crc32 ||
      lfhCompSize !== compressedSize ||
      lfhUncompSize !== uncompressedSize ||
      zipBuffer.subarray(lfhOffset + 30, lfhOffset + 30 + lfhNameLen).toString("utf8") !== rawName
    ) {
      return null;
    }
    for (const prev of dataRanges) {
      if (lfhOffset < prev.end && prev.lfhStart < dataEnd) {
        return null;
      }
    }
    dataRanges.push({ lfhStart: lfhOffset, start: dataStart, end: dataEnd });

    specs.push({
      name: normalized,
      method,
      crc32,
      compressedSize,
      uncompressedSize,
      expectedByteSize: expected.byteSize,
      expectedSha256: expected.sha256,
      dataStart,
      dataEnd,
    });
    cursor += headerTotal;
  }

  if (cursor !== cdOffset + cdSize || cdNames.size !== expectedSorted.length) {
    return null;
  }
  const actualSorted = [...cdNames].sort();
  if (!actualSorted.every((name, idx) => name === expectedSorted[idx])) {
    return null;
  }

  // Require contiguous local-file-header + payload spans covering [0, cdOffset) without hidden gaps/polyglot bytes
  dataRanges.sort((a, b) => a.lfhStart - b.lfhStart);
  let expectedLfhOffset = 0;
  for (const span of dataRanges) {
    if (span.lfhStart !== expectedLfhOffset) {
      return null;
    }
    expectedLfhOffset = span.end;
  }
  if (expectedLfhOffset !== cdOffset) {
    return null;
  }

  specs.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return specs;
}

/**
 * Single authoritative bounded PKZIP verifier (`A15`/`B13`, `A17`/`B14`): enforces restricted generated-format
 * layout (0 EOCD comment, contiguous LFH spans, CD ending at EOCD), pre-inflation expected-size checks,
 * native `zlib.inflateRawSync({ maxOutputLength })` bounded inflation at the decompression boundary, and
 * CRC32 + SHA-256 verification against all expected disk records without invoking `JSZip.loadAsync`.
 * Retains the lazy `loadJsZipConstructor()` readiness gate so destructive overwrites of existing ZIPs fail closed
 * when `jszip` is unavailable while keeping `--no-zip` on absent/no-zip targets unblocked.
 */
export async function verifyBrandKitZipArchive(
  zipBuffer: Buffer,
  expectedDigests: ReadonlyMap<string, { byteSize: number; sha256: string }>,
  budgets?: ZipVerifyBudgetOverrides,
): Promise<boolean> {
  // Retain lazy JSZip readiness gate so unavailable ZIP dependency fails closed on existing-ZIP overwrite.
  await loadJsZipConstructor();
  const maxEntryBytes = Math.min(budgets?.maxEntryBytes ?? MAX_KIT_CONTENT_BYTES, MAX_ZIP_ENTRY_BYTES);
  const maxUncompressedBytes = budgets?.maxUncompressedBytes ?? MAX_ZIP_UNCOMPRESSED_BYTES;

  const specs = inspectPkzipCentralDirectoryBounds(zipBuffer, expectedDigests, budgets);
  if (!specs) {
    return false;
  }

  let totalDecompressed = 0;
  for (const spec of specs) {
    const remainingBudget = maxUncompressedBytes - totalDecompressed;
    const entryCap = Math.min(spec.expectedByteSize, maxEntryBytes, remainingBudget);
    if (entryCap < 0 || spec.expectedByteSize > entryCap) {
      return false;
    }

    const compressedSlice = zipBuffer.subarray(spec.dataStart, spec.dataEnd);
    let content: Buffer;
    try {
      if (spec.method === 0) {
        if (compressedSlice.byteLength !== spec.expectedByteSize) {
          return false;
        }
        content = compressedSlice;
      } else {
        // Native C++ zlib aborts with ERR_BUFFER_TOO_LARGE before materializing bytes past entryCap!
        content = zlib.inflateRawSync(compressedSlice, { maxOutputLength: entryCap });
      }
    } catch {
      return false;
    }

    totalDecompressed += content.byteLength;
    if (
      content.byteLength !== spec.expectedByteSize ||
      content.byteLength !== spec.uncompressedSize ||
      totalDecompressed > maxUncompressedBytes
    ) {
      return false;
    }
    if (computeZipCrc32(content) !== spec.crc32) {
      return false;
    }
    const actualSha = crypto.createHash("sha256").update(content).digest("hex");
    if (actualSha !== spec.expectedSha256) {
      return false;
    }
  }

  return true;
}
