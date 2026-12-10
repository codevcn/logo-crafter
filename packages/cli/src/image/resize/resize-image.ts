import sharp from "sharp";
import { AppError } from "../../errors/codes.js";
import {
  MAX_AUTO_RESIZE_SOURCE_DIMENSION,
  MAX_AUTO_RESIZE_SOURCE_PIXELS,
  MAX_INPUT_BYTES,
  MAX_LOCAL_INPUT_PIXELS,
  MAX_LOCAL_PNG_OUTPUT_BYTES,
  MAX_REFERENCE_DIMENSION,
  MAX_REFERENCE_PIXELS,
  MAX_RESIZE_DIMENSION,
  MAX_RESIZE_OUTPUT_PIXELS,
  MAX_TOTAL_REFERENCE_BYTES,
  MIN_RESIZE_DIMENSION,
} from "../../schemas/constants.js";
import type { ResizeMode } from "../../schemas/contracts.js";
import {
  detectMagicRasterFormat,
  formatToMimeType,
  readBoundedRegularFile,
  validateRasterBuffer,
  type LoadedReferenceImage,
} from "../validation/raster.js";

export interface AutoResizedReferenceMetadata {
  index: number;
  originalWidth: number;
  originalHeight: number;
  width: number;
  height: number;
  format: "png";
}

export interface ResizeImageResult {
  pngBuffer: Buffer;
  width: number;
  height: number;
  byteSize: number;
  mode: ResizeMode;
  background: string;
}

export function parseResizeBackground(raw: string): {
  r: number;
  g: number;
  b: number;
  alpha: number;
} {
  const trimmed = raw.trim();
  if (trimmed.toLowerCase() === "transparent") {
    return { r: 0, g: 0, b: 0, alpha: 0 };
  }
  const hexMatch = trimmed.match(/^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/);
  if (!hexMatch) {
    throw new AppError(
      "INVALID_INPUT",
      "Background must be 'transparent', '#RRGGBB', or '#RRGGBBAA'.",
    );
  }
  const rgbHex = hexMatch[1]!;
  const alphaHex = hexMatch[2];
  return {
    r: Number.parseInt(rgbHex.slice(0, 2), 16),
    g: Number.parseInt(rgbHex.slice(2, 4), 16),
    b: Number.parseInt(rgbHex.slice(4, 6), 16),
    alpha: alphaHex ? Number((Number.parseInt(alphaHex, 16) / 255).toFixed(4)) : 1,
  };
}

/**
 * Deterministic `sharp` raster resize supporting `contain`, `cover`, `fill`, and `square-pad` (`D07`).
 * Guarantees exact requested dimensions (`16..4096`, `<= 16 MP`) and normalized PNG output.
 */
export async function resizeImageBuffer(
  inputBuffer: Buffer,
  options: {
    mode: ResizeMode;
    width: number;
    height: number;
    background: string;
  },
): Promise<ResizeImageResult> {
  if (
    !Number.isInteger(options.width) ||
    !Number.isInteger(options.height) ||
    options.width < MIN_RESIZE_DIMENSION ||
    options.height < MIN_RESIZE_DIMENSION ||
    options.width > MAX_RESIZE_DIMENSION ||
    options.height > MAX_RESIZE_DIMENSION ||
    options.width * options.height > MAX_RESIZE_OUTPUT_PIXELS
  ) {
    throw new AppError(
      "INVALID_INPUT",
      `Target dimensions (${options.width}x${options.height}) are outside allowed bounds (${MIN_RESIZE_DIMENSION}..${MAX_RESIZE_DIMENSION}px, <=${MAX_RESIZE_OUTPUT_PIXELS} pixels).`,
    );
  }
  if (options.mode === "square-pad" && options.width !== options.height) {
    throw new AppError("INVALID_INPUT", "square-pad mode requires equal --width and --height.");
  }

  const bgRgba = parseResizeBackground(options.background);
  const fitMap: Record<ResizeMode, "contain" | "cover" | "fill"> = {
    contain: "contain",
    "square-pad": "contain",
    cover: "cover",
    fill: "fill",
  };

  try {
    const out = await sharp(inputBuffer, {
      failOn: "error",
      limitInputPixels: MAX_LOCAL_INPUT_PIXELS,
    })
      .ensureAlpha()
      .resize(options.width, options.height, {
        fit: fitMap[options.mode],
        position: "centre",
        background: bgRgba,
      })
      .png({ compressionLevel: 9 })
      .toBuffer({ resolveWithObject: true });

    if (
      detectMagicRasterFormat(out.data) !== "png" ||
      out.info.width !== options.width ||
      out.info.height !== options.height
    ) {
      throw new AppError(
        "IO_ERROR",
        "Resized output failed PNG magic-byte or exact dimension verification.",
      );
    }
    if (out.data.length > MAX_LOCAL_PNG_OUTPUT_BYTES) {
      throw new AppError(
        "INVALID_INPUT",
        `Resized PNG (${out.data.length} bytes) exceeds ${MAX_LOCAL_PNG_OUTPUT_BYTES} bytes.`,
      );
    }

    return {
      pngBuffer: out.data,
      width: out.info.width,
      height: out.info.height,
      byteSize: out.data.length,
      mode: options.mode,
      background: options.background.trim(),
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("INVALID_INPUT", "Failed to resize input image cleanly.");
  }
}

/**
 * Prepare 1..4 reference images sequentially for `logocrafter edit` (`D02`, `D08`).
 * Default rejects references >512px with `INVALID_INPUT`. With `autoResizeRef=true`,
 * validates original bounds (<=8 MiB, <=4096px, <=16MP) before sequential in-memory downscale.
 */
export async function prepareEditReferences(
  inputs: readonly string[],
  autoResizeRef: boolean,
): Promise<{
  references: LoadedReferenceImage[];
  autoResizedRefs: AutoResizedReferenceMetadata[];
}> {
  const references: LoadedReferenceImage[] = [];
  const autoResizedRefs: AutoResizedReferenceMetadata[] = [];
  let totalRawInputBytes = 0;

  for (let i = 0; i < inputs.length; i++) {
    const filePath = inputs[i]!;
    const rawBuf = readBoundedRegularFile(filePath, MAX_INPUT_BYTES);
    totalRawInputBytes += rawBuf.length;
    if (totalRawInputBytes > MAX_TOTAL_REFERENCE_BYTES) {
      throw new AppError(
        "INVALID_INPUT",
        `Combined reference image size exceeds ${MAX_TOTAL_REFERENCE_BYTES} bytes.`,
      );
    }

    if (!autoResizeRef) {
      const info = await validateRasterBuffer(rawBuf, {
        maxBytes: MAX_INPUT_BYTES,
        maxDimension: MAX_REFERENCE_DIMENSION,
        maxPixels: MAX_REFERENCE_PIXELS,
        errorMode: "input",
      });
      references.push({
        index: i,
        buffer: rawBuf,
        format: info.format,
        mimeType: formatToMimeType(info.format),
        width: info.width,
        height: info.height,
        byteSize: info.byteSize,
      });
      continue;
    }

    const origInfo = await validateRasterBuffer(rawBuf, {
      maxBytes: MAX_INPUT_BYTES,
      maxDimension: MAX_AUTO_RESIZE_SOURCE_DIMENSION,
      maxPixels: MAX_AUTO_RESIZE_SOURCE_PIXELS,
      errorMode: "input",
    });

    const fitsAlready =
      origInfo.width <= MAX_REFERENCE_DIMENSION &&
      origInfo.height <= MAX_REFERENCE_DIMENSION &&
      origInfo.width * origInfo.height <= MAX_REFERENCE_PIXELS;

    if (fitsAlready) {
      references.push({
        index: i,
        buffer: rawBuf,
        format: origInfo.format,
        mimeType: formatToMimeType(origInfo.format),
        width: origInfo.width,
        height: origInfo.height,
        byteSize: origInfo.byteSize,
      });
      continue;
    }

    const downscaledBuf = await sharp(rawBuf, {
      failOn: "error",
      limitInputPixels: MAX_AUTO_RESIZE_SOURCE_PIXELS,
    })
      .ensureAlpha()
      .resize(MAX_REFERENCE_DIMENSION, MAX_REFERENCE_DIMENSION, {
        fit: "inside",
        withoutEnlargement: true,
      })
      .png({ compressionLevel: 9 })
      .toBuffer();

    const finalInfo = await validateRasterBuffer(downscaledBuf, {
      maxBytes: MAX_INPUT_BYTES,
      maxDimension: MAX_REFERENCE_DIMENSION,
      maxPixels: MAX_REFERENCE_PIXELS,
      errorMode: "input",
    });

    references.push({
      index: i,
      buffer: downscaledBuf,
      format: finalInfo.format,
      mimeType: formatToMimeType(finalInfo.format),
      width: finalInfo.width,
      height: finalInfo.height,
      byteSize: finalInfo.byteSize,
    });
    autoResizedRefs.push({
      index: i,
      originalWidth: origInfo.width,
      originalHeight: origInfo.height,
      width: finalInfo.width,
      height: finalInfo.height,
      format: "png",
    });
  }

  return { references, autoResizedRefs };
}
