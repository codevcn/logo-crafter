import fs from "node:fs";
import path from "node:path";
import sharp, { type Metadata } from "sharp";
import { AppError } from "../../errors/codes.js";
import {
  MAX_INPUT_BYTES,
  MAX_REFERENCE_DIMENSION,
  MAX_REFERENCE_PIXELS,
} from "../../schemas/constants.js";

export type SupportedRasterFormat = "png" | "jpeg" | "webp";

export interface RasterValidationPolicy {
  maxBytes: number;
  maxDimension: number;
  maxPixels: number;
  expectedWidth?: number;
  expectedHeight?: number;
  errorMode: "input" | "provider";
}

export interface ValidatedRaster {
  format: SupportedRasterFormat;
  width: number;
  height: number;
  channels: number;
  hasAlpha: boolean;
  byteSize: number;
}

/**
 * Detect raster container strictly via magic file signature bytes.
 */
export function detectMagicRasterFormat(buf: Buffer): SupportedRasterFormat | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "jpeg";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

function makeRasterError(errorMode: "input" | "provider", message: string): AppError {
  return new AppError(errorMode === "input" ? "INVALID_INPUT" : "MALFORMED_IMAGE", message);
}

/**
 * Full `D04` raster validation: byte limit -> magic bytes -> metadata & animated/page
 * rejection -> pixel/dimension ceiling -> full pixel buffer decode.
 */
export async function validateRasterBuffer(
  buf: Buffer,
  policy: RasterValidationPolicy,
): Promise<ValidatedRaster> {
  if (buf.length === 0 || buf.length > policy.maxBytes) {
    throw makeRasterError(
      policy.errorMode,
      `Image byte size (${buf.length}) is empty or exceeds ${policy.maxBytes} bytes.`,
    );
  }

  const magicFormat = detectMagicRasterFormat(buf);
  if (!magicFormat) {
    throw makeRasterError(
      policy.errorMode,
      "Unsupported or malformed image signature (expected PNG, JPEG, or WebP).",
    );
  }

  let metadata: Metadata;
  const headerCap = Math.max(policy.maxPixels, 64_000_000);
  try {
    metadata = await sharp(buf, {
      failOn: "error",
      limitInputPixels: headerCap,
    }).metadata();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (/pixel limit/i.test(msg)) {
      throw makeRasterError(
        policy.errorMode,
        `Image dimensions exceed allowed pixel limit (${policy.maxPixels} pixels).`,
      );
    }
    throw makeRasterError(policy.errorMode, "Image header could not be decoded safely.");
  }

  if (metadata.format !== magicFormat) {
    throw makeRasterError(
      policy.errorMode,
      "Image container format does not match magic bytes signature.",
    );
  }

  const pages = metadata.pages ?? 1;
  if (pages > 1 || metadata.pageHeight !== undefined || metadata.loop !== undefined) {
    throw makeRasterError(
      policy.errorMode,
      "Animated or multi-page raster images are not supported.",
    );
  }

  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  const channels = metadata.channels ?? 0;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > policy.maxDimension ||
    height > policy.maxDimension ||
    width * height > policy.maxPixels
  ) {
    throw makeRasterError(
      policy.errorMode,
      `Image dimensions (${width}x${height}) exceed allowed limits (${policy.maxDimension}px max, ${policy.maxPixels} pixels).`,
    );
  }

  if (
    (policy.expectedWidth !== undefined && width !== policy.expectedWidth) ||
    (policy.expectedHeight !== undefined && height !== policy.expectedHeight)
  ) {
    throw makeRasterError(
      policy.errorMode,
      `Decoded image dimensions (${width}x${height}) do not match expected ${policy.expectedWidth}x${policy.expectedHeight}.`,
    );
  }

  // Force full pixel decode before trusting raster integrity.
  try {
    await sharp(buf, {
      failOn: "error",
      limitInputPixels: policy.maxPixels,
    })
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw makeRasterError(policy.errorMode, "Image pixel payload failed full decode validation.");
  }

  return {
    format: magicFormat,
    width,
    height,
    channels: channels > 0 ? channels : metadata.hasAlpha ? 4 : 3,
    hasAlpha: Boolean(metadata.hasAlpha),
    byteSize: buf.length,
  };
}

/**
 * Normalize a validated raster buffer into canonical PNG bytes (`D03`).
 */
export async function normalizeRasterToPng(
  buf: Buffer,
  maxPixels: number,
): Promise<{ pngBuffer: Buffer; width: number; height: number }> {
  try {
    const out = await sharp(buf, { failOn: "error", limitInputPixels: maxPixels })
      .png({ compressionLevel: 9 })
      .toBuffer({ resolveWithObject: true });
    if (detectMagicRasterFormat(out.data) !== "png") {
      throw new AppError("MALFORMED_IMAGE", "Normalized output did not produce valid PNG bytes.");
    }
    return {
      pngBuffer: out.data,
      width: out.info.width,
      height: out.info.height,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("MALFORMED_IMAGE", "Failed to normalize provider image to PNG.");
  }
}

export interface LoadedReferenceImage {
  index: number;
  buffer: Buffer;
  format: SupportedRasterFormat;
  mimeType: string;
  width: number;
  height: number;
  byteSize: number;
}

export function formatToMimeType(format: SupportedRasterFormat): string {
  switch (format) {
    case "png":
      return "image/png";
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
  }
}

/**
 * Bounded regular-file reader using an opened descriptor and strict chunk cap (`maxBytes + 1`
 * sentinel) so file growth or lying metadata can never trigger unbounded memory allocation.
 */
export function readBoundedRegularFile(
  filePath: string,
  maxBytes: number,
  emptyMessage = "Input file must not be empty.",
): Buffer {
  const resolved = path.resolve(filePath);
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(resolved);
  } catch {
    throw new AppError("FILE_NOT_FOUND", "Input file was not found or cannot be inspected.");
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw new AppError("INVALID_INPUT", "Input path must refer to a regular non-symlink file.");
  }

  let fd: number | undefined;
  try {
    const oNoFollow = (fs.constants as Record<string, number>).O_NOFOLLOW ?? 0;
    fd = fs.openSync(resolved, fs.constants.O_RDONLY | oNoFollow);
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile()) {
      throw new AppError("INVALID_INPUT", "Opened descriptor must refer to a regular file.");
    }
    if (fstat.size > maxBytes) {
      throw new AppError(
        "INVALID_INPUT",
        `Input file size (${fstat.size} bytes) must not exceed ${maxBytes} bytes.`,
      );
    }

    const chunkSize = Math.min(65_536, maxBytes + 1);
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let position = 0;

    for (;;) {
      const remainingAllowance = maxBytes + 1 - totalBytes;
      if (remainingAllowance <= 0) {
        throw new AppError("INVALID_INPUT", `Input file size exceeds ${maxBytes} bytes.`);
      }
      const chunk = Buffer.allocUnsafe(Math.min(chunkSize, remainingAllowance));
      const bytesRead = fs.readSync(fd, chunk, 0, chunk.length, position);
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
      position += bytesRead;
      if (totalBytes > maxBytes) {
        throw new AppError(
          "INVALID_INPUT",
          `Input file size exceeds ${maxBytes} bytes during bounded read.`,
        );
      }
      chunks.push(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
    }

    if (totalBytes === 0) {
      throw new AppError("INVALID_INPUT", emptyMessage);
    }

    return Buffer.concat(chunks, totalBytes);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("IO_ERROR", "Unable to read input file safely within byte limits.");
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore secondary close error
      }
    }
  }
}

/**
 * Load and validate any local raster file (`PNG`, `JPEG`, `WebP`) within explicit byte/dimension/pixel limits.
 */
export async function loadAndValidateLocalRaster(
  filePath: string,
  policy: {
    maxBytes: number;
    maxDimension: number;
    maxPixels: number;
  },
): Promise<{
  buffer: Buffer;
  format: SupportedRasterFormat;
  width: number;
  height: number;
  channels: number;
  hasAlpha: boolean;
  byteSize: number;
}> {
  const buf = readBoundedRegularFile(filePath, policy.maxBytes);
  const info = await validateRasterBuffer(buf, {
    maxBytes: policy.maxBytes,
    maxDimension: policy.maxDimension,
    maxPixels: policy.maxPixels,
    errorMode: "input",
  });
  return {
    buffer: buf,
    ...info,
  };
}

/**
 * Load and strictly validate an editing reference image (`D02`: <= 512x512).
 */
export async function loadAndValidateReferenceImage(
  filePath: string,
  index: number,
): Promise<LoadedReferenceImage> {
  const buf = readBoundedRegularFile(filePath, MAX_INPUT_BYTES);
  const info = await validateRasterBuffer(buf, {
    maxBytes: MAX_INPUT_BYTES,
    maxDimension: MAX_REFERENCE_DIMENSION,
    maxPixels: MAX_REFERENCE_PIXELS,
    errorMode: "input",
  });
  return {
    index,
    buffer: buf,
    format: info.format,
    mimeType: formatToMimeType(info.format),
    width: info.width,
    height: info.height,
    byteSize: info.byteSize,
  };
}
