import sharp from "sharp";
import { AppError } from "../errors/codes.js";
import { removeBackgroundDeterministic } from "../image/background/remove-bg.js";
import { analyzeTransparencyAndPolarity } from "../image/palette/extract-palette.js";
import { parseResizeBackground } from "../image/resize/resize-image.js";
import {
  DARK_VARIANT_LIGHT_NEUTRAL,
  DARK_VARIANT_LUMA_THRESHOLD,
  DARK_VARIANT_NEUTRAL_SPREAD,
  DARK_VARIANT_TARGET_CONTRAST,
  DEFAULT_DARK_BACKGROUND,
  DEFAULT_LIGHT_BACKGROUND,
} from "../schemas/constants.js";
import type { InkPolarity } from "../schemas/contracts.js";

export interface DarkVariantMetadata {
  recolorApplied: boolean;
  recoloredPixelFraction: number;
  chromaticColorsPreserved: boolean;
  background: string;
}

export interface BrandLogoVariantsResult {
  transparentPngBuffer: Buffer;
  lightPngBuffer: Buffer;
  darkPngBuffer: Buffer;
  width: number;
  height: number;
  transparentInkPolarity: InkPolarity;
  darkVariant: DarkVariantMetadata;
  warnings: string[];
}

function linearizeSrgbChannel(channel255: number): number {
  const s = channel255 / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/**
 * WCAG / IEC 61966-2-1 linearized sRGB relative luminance (`D06`).
 */
export function computeSrgbRelativeLuminance(r: number, g: number, b: number): number {
  const rl = linearizeSrgbChannel(r);
  const gl = linearizeSrgbChannel(g);
  const bl = linearizeSrgbChannel(b);
  return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
}

export function computeContrastRatio(lumA: number, lumB: number): number {
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

async function flattenTransparentOverOpaqueBg(
  transparentPng: Buffer,
  width: number,
  height: number,
  bgHex: string,
): Promise<Buffer> {
  const bg = parseResizeBackground(bgHex);
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: bg.r, g: bg.g, b: bg.b, alpha: 1 },
    },
  })
    .composite([{ input: transparentPng }])
    .flatten({ background: { r: bg.r, g: bg.g, b: bg.b } })
    .removeAlpha()
    .png()
    .toBuffer();
}

/**
 * Generate normalized `logo-transparent.png`, `logo-light.png`, and conservative contrast-aware
 * `logo-dark.png` variants (`D06`, `R53`). Never invokes blind `sharp.negate()`.
 */
export async function generateLogoVariants(
  sourceBuffer: Buffer,
  options: {
    lightBg?: string;
    darkBg?: string;
  } = {},
): Promise<BrandLogoVariantsResult> {
  const lightBg = (options.lightBg ?? DEFAULT_LIGHT_BACKGROUND).toUpperCase();
  const darkBg = (options.darkBg ?? DEFAULT_DARK_BACKGROUND).toUpperCase();
  const warnings: string[] = [];

  const cutout = await removeBackgroundDeterministic(sourceBuffer);
  const transparentPngBuffer = cutout.pngBuffer;
  for (const w of cutout.warnings) {
    warnings.push(w);
  }

  const { data: rgba, info } = await sharp(transparentPngBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const totalPixels = width * height;

  const cutoutPolarity = analyzeTransparencyAndPolarity(
    new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength),
    width,
    height,
    true,
  );

  // Measure foreground polarity against light canvas when background was already transparent
  const lightPngBuffer = await flattenTransparentOverOpaqueBg(
    transparentPngBuffer,
    width,
    height,
    lightBg,
  );

  let effectivePolarity: InkPolarity = cutoutPolarity.inkPolarity;
  if (cutoutPolarity.inkPolarity === "monochrome" || cutoutPolarity.transparentFraction >= 0.05) {
    const { data: lightRgba, info: lightInfo } = await sharp(lightPngBuffer)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (lightInfo.channels !== 4 || lightRgba.byteLength !== lightInfo.width * lightInfo.height * 4) {
      throw new AppError("INTERNAL_ERROR", "Expected 4-channel RGBA buffer during light-surface polarity analysis.");
    }
    const lightMeasured = analyzeTransparencyAndPolarity(
      new Uint8ClampedArray(lightRgba.buffer, lightRgba.byteOffset, lightRgba.byteLength),
      lightInfo.width,
      lightInfo.height,
      false,
    );
    if (
      lightMeasured.inkPolarity === "dark-on-light" ||
      lightMeasured.inkPolarity === "light-on-dark" ||
      lightMeasured.inkPolarity === "mixed"
    ) {
      effectivePolarity = lightMeasured.inkPolarity;
    }
  }

  const darkBgRgb = parseResizeBackground(darkBg);
  const darkBgLum = computeSrgbRelativeLuminance(darkBgRgb.r, darkBgRgb.g, darkBgRgb.b);

  const replRgb = parseResizeBackground(DARK_VARIANT_LIGHT_NEUTRAL);
  const replLum = computeSrgbRelativeLuminance(replRgb.r, replRgb.g, replRgb.b);

  let foregroundCount = 0;
  let lowContrastOnDarkCount = 0;
  let darkNeutralEligibleCount = 0;

  for (let p = 0; p < totalPixels; p++) {
    const off = p * 4;
    const a = rgba[off + 3]!;
    if (a < 16) continue;
    foregroundCount++;
    const r = rgba[off]!;
    const g = rgba[off + 1]!;
    const b = rgba[off + 2]!;
    const lum = computeSrgbRelativeLuminance(r, g, b);
    const spread = Math.max(r, g, b) - Math.min(r, g, b);
    const curContrast = computeContrastRatio(lum, darkBgLum);
    const replContrast = computeContrastRatio(replLum, darkBgLum);

    if (curContrast < DARK_VARIANT_TARGET_CONTRAST) {
      lowContrastOnDarkCount++;
    }
    if (
      spread <= DARK_VARIANT_NEUTRAL_SPREAD &&
      lum <= DARK_VARIANT_LUMA_THRESHOLD &&
      curContrast < DARK_VARIANT_TARGET_CONTRAST &&
      replContrast > curContrast
    ) {
      darkNeutralEligibleCount++;
    }
  }

  const canRecolorDarkNeutral =
    (effectivePolarity === "dark-on-light" ||
      (cutoutPolarity.inkPolarity === "monochrome" &&
        foregroundCount > 0 &&
        darkNeutralEligibleCount / foregroundCount >= 0.7)) &&
    darkNeutralEligibleCount > 0;

  const darkCutoutRgba = Buffer.from(rgba);
  let recoloredCount = 0;

  if (canRecolorDarkNeutral) {
    for (let p = 0; p < totalPixels; p++) {
      const off = p * 4;
      const a = darkCutoutRgba[off + 3]!;
      if (a < 16) continue;
      const r = darkCutoutRgba[off]!;
      const g = darkCutoutRgba[off + 1]!;
      const b = darkCutoutRgba[off + 2]!;
      const lum = computeSrgbRelativeLuminance(r, g, b);
      const spread = Math.max(r, g, b) - Math.min(r, g, b);
      const curContrast = computeContrastRatio(lum, darkBgLum);
      const replContrast = computeContrastRatio(replLum, darkBgLum);
      if (
        spread <= DARK_VARIANT_NEUTRAL_SPREAD &&
        lum <= DARK_VARIANT_LUMA_THRESHOLD &&
        curContrast < DARK_VARIANT_TARGET_CONTRAST &&
        replContrast > curContrast
      ) {
        darkCutoutRgba[off] = replRgb.r;
        darkCutoutRgba[off + 1] = replRgb.g;
        darkCutoutRgba[off + 2] = replRgb.b;
        // Alpha byte off+3 strictly preserved (`D06`)
        recoloredCount++;
      }
    }
  } else if (
    !canRecolorDarkNeutral &&
    foregroundCount > 0 &&
    lowContrastOnDarkCount / foregroundCount >= 0.15
  ) {
    warnings.push(
      `Dark variant on ${darkBg} may have low contrast for ${(lowContrastOnDarkCount / foregroundCount * 100).toFixed(0)}% of foreground pixels; chromatic brand colors were preserved without blind inversion.`,
    );
  }

  const darkCutoutPng = await sharp(darkCutoutRgba, {
    raw: { width, height, channels: 4 },
  })
    .png()
    .toBuffer();

  const darkPngBuffer = await flattenTransparentOverOpaqueBg(
    darkCutoutPng,
    width,
    height,
    darkBg,
  );

  const recoloredPixelFraction =
    foregroundCount > 0 ? Number((recoloredCount / foregroundCount).toFixed(4)) : 0;

  return {
    transparentPngBuffer,
    lightPngBuffer,
    darkPngBuffer,
    width,
    height,
    transparentInkPolarity: effectivePolarity,
    darkVariant: {
      recolorApplied: recoloredCount > 0,
      recoloredPixelFraction,
      chromaticColorsPreserved: true,
      background: darkBg,
    },
    warnings,
  };
}
