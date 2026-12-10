import sharp from "sharp";
import { parseResizeBackground } from "../image/resize/resize-image.js";
import {
  DEFAULT_APPLE_TOUCH_PADDING,
  DEFAULT_FAVICON_PADDING,
} from "../schemas/constants.js";
import { buildMultiSizeIcoBuffer } from "./ico-writer.js";
import { extractIconRegionConservative } from "./icon-region.js";

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  alpha: number;
}

export interface GeneratedFaviconFile {
  relativePath:
    | "favicon.ico"
    | "favicon-16x16.png"
    | "favicon-32x32.png"
    | "favicon-48x48.png"
    | "apple-touch-icon.png"
    | "android-chrome-192x192.png"
    | "android-chrome-512x512.png"
    | "site.webmanifest";
  mediaType: "image/x-icon" | "image/png" | "application/manifest+json";
  width?: number;
  height?: number;
  content: Buffer;
}

export interface FaviconBundleResult {
  files: GeneratedFaviconFile[];
  iconRegionApplied: boolean;
  iconRegionMode: "none" | "standalone-square" | "horizontal-lockup" | "stacked-lockup";
  defaultPaddingApplied: number;
  appleTouchPaddingApplied: number;
  appleTouchBackground: string;
}

/**
 * Resolve Apple Touch Icon opaque background per D04:
 * transparent -> #FFFFFF, semi-transparent -> composited onto #FFFFFF, opaque -> used directly.
 */
export function resolveOpaqueAppleTouchBackground(rawBg: string): {
  rgba: RgbaColor;
  hex: string;
} {
  const parsed = parseResizeBackground(rawBg);
  if (parsed.alpha >= 1) {
    const hex = `#${parsed.r.toString(16).padStart(2, "0")}${parsed.g
      .toString(16)
      .padStart(2, "0")}${parsed.b.toString(16).padStart(2, "0")}`.toUpperCase();
    return { rgba: { ...parsed, alpha: 1 }, hex };
  }
  if (parsed.alpha <= 0) {
    return { rgba: { r: 255, g: 255, b: 255, alpha: 1 }, hex: "#FFFFFF" };
  }
  const a = parsed.alpha;
  const r = Math.round(parsed.r * a + 255 * (1 - a));
  const g = Math.round(parsed.g * a + 255 * (1 - a));
  const b = Math.round(parsed.b * a + 255 * (1 - a));
  const hex = `#${r.toString(16).padStart(2, "0")}${g
    .toString(16)
    .padStart(2, "0")}${b.toString(16).padStart(2, "0")}`.toUpperCase();
  return { rgba: { r, g, b, alpha: 1 }, hex };
}

/**
 * Render an exact `size x size` square PNG centering `sourceBuffer` inside `(1 - 2*padding)` margins
 * without distorting aspect ratio.
 */
export async function renderSquareAssetWithPadding(
  sourceBuffer: Buffer,
  size: number,
  padding: number,
  background: RgbaColor,
): Promise<Buffer> {
  const padPx = Math.floor(size * padding);
  const innerSize = Math.max(1, size - padPx * 2);

  const contained = await sharp(sourceBuffer)
    .ensureAlpha()
    .resize({
      width: innerSize,
      height: innerSize,
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();

  const innerMeta = await sharp(contained).metadata();
  const iw = innerMeta.width ?? innerSize;
  const ih = innerMeta.height ?? innerSize;
  const left = Math.floor((size - iw) / 2);
  const top = Math.floor((size - ih) / 2);

  const compositePipe = sharp({
    create: {
      width: size,
      height: size,
      channels: 4,
      background,
    },
  }).composite([{ input: contained, left, top }]);

  if (background.alpha >= 1) {
    return compositePipe
      .flatten({ background: { r: background.r, g: background.g, b: background.b } })
      .removeAlpha()
      .png()
      .toBuffer();
  }

  return compositePipe.png().toBuffer();
}

export async function generateFaviconBundle(
  sourceBuffer: Buffer,
  options: {
    background?: string;
    padding?: number;
    iconOnly?: boolean;
    name?: string;
  } = {},
): Promise<FaviconBundleResult> {
  const bgSpec = options.background ?? "transparent";
  const parsedBg = parseResizeBackground(bgSpec);
  const standardPadding = options.padding ?? DEFAULT_FAVICON_PADDING;
  const applePadding = options.padding ?? DEFAULT_APPLE_TOUCH_PADDING;

  let workingSource = sourceBuffer;
  let iconRegionMode: FaviconBundleResult["iconRegionMode"] = "none";

  if (options.iconOnly) {
    const extracted = await extractIconRegionConservative(sourceBuffer);
    workingSource = extracted.croppedPngBuffer;
    iconRegionMode = extracted.mode;
  }

  const [png16, png32, png48, png192, png512] = await Promise.all([
    renderSquareAssetWithPadding(workingSource, 16, standardPadding, parsedBg),
    renderSquareAssetWithPadding(workingSource, 32, standardPadding, parsedBg),
    renderSquareAssetWithPadding(workingSource, 48, standardPadding, parsedBg),
    renderSquareAssetWithPadding(workingSource, 192, standardPadding, parsedBg),
    renderSquareAssetWithPadding(workingSource, 512, standardPadding, parsedBg),
  ]);

  const appleBg = resolveOpaqueAppleTouchBackground(bgSpec);
  const png180 = await renderSquareAssetWithPadding(
    workingSource,
    180,
    applePadding,
    appleBg.rgba,
  );

  const icoBuffer = buildMultiSizeIcoBuffer([
    { size: 16, pngBuffer: png16 },
    { size: 32, pngBuffer: png32 },
    { size: 48, pngBuffer: png48 },
  ]);

  const appName = options.name?.trim() || "Logo Crafter";
  const manifestObj = {
    name: appName,
    short_name: appName,
    icons: [
      {
        src: "./android-chrome-192x192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "./android-chrome-512x512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
    ],
    display: "standalone",
  };
  const manifestBuf = Buffer.from(JSON.stringify(manifestObj, null, 2) + "\n", "utf8");

  return {
    files: [
      {
        relativePath: "favicon.ico",
        mediaType: "image/x-icon",
        content: icoBuffer,
      },
      {
        relativePath: "favicon-16x16.png",
        mediaType: "image/png",
        width: 16,
        height: 16,
        content: png16,
      },
      {
        relativePath: "favicon-32x32.png",
        mediaType: "image/png",
        width: 32,
        height: 32,
        content: png32,
      },
      {
        relativePath: "favicon-48x48.png",
        mediaType: "image/png",
        width: 48,
        height: 48,
        content: png48,
      },
      {
        relativePath: "apple-touch-icon.png",
        mediaType: "image/png",
        width: 180,
        height: 180,
        content: png180,
      },
      {
        relativePath: "android-chrome-192x192.png",
        mediaType: "image/png",
        width: 192,
        height: 192,
        content: png192,
      },
      {
        relativePath: "android-chrome-512x512.png",
        mediaType: "image/png",
        width: 512,
        height: 512,
        content: png512,
      },
      {
        relativePath: "site.webmanifest",
        mediaType: "application/manifest+json",
        content: manifestBuf,
      },
    ],
    iconRegionApplied: Boolean(options.iconOnly),
    iconRegionMode,
    defaultPaddingApplied: standardPadding,
    appleTouchPaddingApplied: applePadding,
    appleTouchBackground: appleBg.hex,
  };
}
