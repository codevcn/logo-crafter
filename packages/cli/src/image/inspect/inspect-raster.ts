import sharp from "sharp";
import { AppError } from "../../errors/codes.js";
import {
  INSPECT_MAX_BYTES,
  INSPECT_MAX_PIXELS,
  MAX_SVG_INPUT_BYTES,
} from "../../schemas/constants.js";
import type { InspectRasterResult, InspectResult } from "../../schemas/contracts.js";
import { analyzeTransparencyAndPolarity, extractPaletteFromRgba } from "../palette/extract-palette.js";
import {
  detectMagicRasterFormat,
  readBoundedRegularFile,
  validateRasterBuffer,
} from "../validation/raster.js";
import { inspectSvgBuffer } from "./inspect-svg.js";

/**
 * Inspect a validated raster buffer (`PNG`, `JPEG`, `WebP`) up to 16 MiB / 16 MP (`D01`, `D10`).
 */
export async function inspectRasterBuffer(buf: Buffer): Promise<InspectRasterResult> {
  const info = await validateRasterBuffer(buf, {
    maxBytes: INSPECT_MAX_BYTES,
    maxDimension: 16_384,
    maxPixels: INSPECT_MAX_PIXELS,
    errorMode: "input",
  });

  const { data } = await sharp(buf, {
    failOn: "error",
    limitInputPixels: INSPECT_MAX_PIXELS,
  })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const rgba = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
  const { transparentFraction, inkPolarity } = analyzeTransparencyAndPolarity(
    rgba,
    info.width,
    info.height,
    info.hasAlpha,
  );
  const { colors: palettePreview } = extractPaletteFromRgba(rgba, info.width, info.height, 5);
  const aspectRatio = Number((info.width / info.height).toFixed(4));

  return {
    format: info.format,
    width: info.width,
    height: info.height,
    channels: info.channels,
    hasAlpha: info.hasAlpha,
    byteSize: info.byteSize,
    aspectRatio,
    transparentFraction,
    inkPolarity,
    palettePreview,
  };
}

/**
 * Inspect strictly raster images (`PNG`, `JPEG`, `WebP`), rejecting SVG or other formats.
 */
export async function inspectRasterFile(filePath: string): Promise<InspectRasterResult> {
  const buf = readBoundedRegularFile(filePath, INSPECT_MAX_BYTES);
  return inspectRasterBuffer(buf);
}

/**
 * Inspect either raster (`PNG`, `JPEG`, `WebP`) or restricted static `SVG` files (`D04`, `D10`)
 * detected via file content rather than extension alone.
 */
export async function inspectImageFile(filePath: string): Promise<InspectResult> {
  const buf = readBoundedRegularFile(filePath, INSPECT_MAX_BYTES);
  if (detectMagicRasterFormat(buf) !== null) {
    return inspectRasterBuffer(buf);
  }
  const headText = buf.subarray(0, Math.min(buf.length, 512)).toString("utf8").replace(/^\uFEFF/, "").trimStart();
  if (headText.startsWith("<")) {
    if (buf.length > MAX_SVG_INPUT_BYTES) {
      throw new AppError(
        "INVALID_INPUT",
        `SVG file size (${buf.length} bytes) must not exceed ${MAX_SVG_INPUT_BYTES} bytes.`,
      );
    }
    return inspectSvgBuffer(buf);
  }
  throw new AppError(
    "INVALID_INPUT",
    "Unsupported or malformed image signature (expected PNG, JPEG, WebP, or static SVG).",
  );
}
