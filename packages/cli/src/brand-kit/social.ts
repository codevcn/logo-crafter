import sharp, { type OverlayOptions } from "sharp";
import { parseResizeBackground } from "../image/resize/resize-image.js";
import { validateAndInspectStaticSvg } from "../image/svg/validate-svg.js";
import { DEFAULT_AVATAR_PADDING, DEFAULT_LIGHT_BACKGROUND } from "../schemas/constants.js";
import type { PaletteColorEntry } from "../schemas/contracts.js";
import { computeContrastRatio, computeSrgbRelativeLuminance } from "./dark-variant.js";
import { renderSquareAssetWithPadding } from "./favicon.js";
import {
  layoutTextInBox,
  loadBundledFonts,
  renderTextLayoutToSvgPaths,
  type BundledFonts,
  type TextBoxLayout,
} from "./typography.js";

export interface GeneratedSocialAssets {
  avatar400: Buffer;
  og1200x630: Buffer;
  banner1500x500: Buffer;
  typographyUsed: boolean;
  nameLayout?: TextBoxLayout;
  taglineLayout?: TextBoxLayout;
}

function chooseReadableInkOnBg(bgHex: string): {
  primaryInk: string;
  secondaryInk: string;
} {
  const bg = parseResizeBackground(bgHex);
  const bgLum = computeSrgbRelativeLuminance(bg.r, bg.g, bg.b);
  const darkLum = computeSrgbRelativeLuminance(17, 24, 39);
  const lightLum = computeSrgbRelativeLuminance(245, 245, 245);
  if (computeContrastRatio(bgLum, darkLum) >= computeContrastRatio(bgLum, lightLum)) {
    return { primaryInk: "#111827", secondaryInk: "#4B5563" };
  }
  return { primaryInk: "#F5F5F5", secondaryInk: "#D1D5DB" };
}

function chooseAccentBarColor(
  palette: readonly PaletteColorEntry[],
  bgHex: string,
): string {
  const bg = parseResizeBackground(bgHex);
  const bgLum = computeSrgbRelativeLuminance(bg.r, bg.g, bg.b);
  for (const entry of palette) {
    const [r, g, b] = entry.rgb;
    if (computeContrastRatio(computeSrgbRelativeLuminance(r, g, b), bgLum) >= 2.2) {
      return entry.hex;
    }
  }
  return bgLum >= 0.5 ? "#1848B8" : "#38BDF8";
}

async function renderValidatedStaticOverlayPng(
  width: number,
  height: number,
  svgElements: readonly string[],
): Promise<Buffer> {
  const svgText = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    ...svgElements,
    `</svg>`,
  ].join("");
  const svgBuf = Buffer.from(svgText, "utf8");
  validateAndInspectStaticSvg(svgBuf, Math.max(svgBuf.byteLength, 1024));
  return sharp(svgBuf).png().toBuffer();
}

async function composeSocialCanvas(params: {
  width: number;
  height: number;
  logoPng: Buffer;
  bgHex: string;
  accentHex: string;
  normalizedName?: string;
  normalizedTagline?: string;
  fonts: BundledFonts;
  mode: "og" | "banner";
}): Promise<{
  pngBuffer: Buffer;
  nameLayout?: TextBoxLayout;
  taglineLayout?: TextBoxLayout;
}> {
  const bg = parseResizeBackground(params.bgHex);
  const { primaryInk, secondaryInk } = chooseReadableInkOnBg(params.bgHex);
  const hasText = Boolean(params.normalizedName || params.normalizedTagline);

  const staticElements: string[] = [
    `<rect x="0" y="0" width="${params.width}" height="${params.height}" fill="${params.bgHex}"/>`,
    `<rect x="0" y="0" width="${params.width}" height="${params.mode === "og" ? 12 : 10}" fill="${params.accentHex}"/>`,
  ];

  const composites: OverlayOptions[] = [];

  if (!hasText) {
    // Logo-only centered composition (`D07`)
    const maxLogoBox = params.mode === "og" ? 390 : 330;
    const fittedLogo = await sharp(params.logoPng)
      .ensureAlpha()
      .resize({
        width: maxLogoBox,
        height: maxLogoBox,
        fit: "contain",
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png()
      .toBuffer();

    const meta = await sharp(fittedLogo).metadata();
    const lw = meta.width ?? maxLogoBox;
    const lh = meta.height ?? maxLogoBox;

    const bgOverlay = await renderValidatedStaticOverlayPng(
      params.width,
      params.height,
      staticElements,
    );
    composites.push({ input: bgOverlay, left: 0, top: 0 });
    composites.push({
      input: fittedLogo,
      left: Math.floor((params.width - lw) / 2),
      top: Math.floor((params.height - lh) / 2),
    });

    const pngBuffer = await sharp({
      create: {
        width: params.width,
        height: params.height,
        channels: 4,
        background: { r: bg.r, g: bg.g, b: bg.b, alpha: 1 },
      },
    })
      .composite(composites)
      .flatten({ background: { r: bg.r, g: bg.g, b: bg.b } })
      .png()
      .toBuffer();

    return { pngBuffer };
  }

  // Logo left + deterministic typography right using bundled Noto Sans glyph paths
  const logoSlotSize = params.mode === "og" ? 300 : 280;
  const logoCenterX = params.mode === "og" ? 260 : 265;
  const textX = params.mode === "og" ? 470 : 470;
  const textMaxWidth = params.width - textX - 96;

  const fittedLogo = await sharp(params.logoPng)
    .ensureAlpha()
    .resize({
      width: logoSlotSize,
      height: logoSlotSize,
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();
  const logoMeta = await sharp(fittedLogo).metadata();
  const lw = logoMeta.width ?? logoSlotSize;
  const lh = logoMeta.height ?? logoSlotSize;

  let nameLayout: TextBoxLayout | undefined;
  let taglineLayout: TextBoxLayout | undefined;

  if (params.normalizedName) {
    nameLayout = layoutTextInBox({
      text: params.normalizedName,
      weight: "bold",
      maxWidthPx: textMaxWidth,
      maxHeightPx: params.mode === "og" ? 190 : 165,
      maxFontSize: params.mode === "og" ? 64 : 60,
      minFontSize: 22,
      maxLines: 2,
      fonts: params.fonts,
    });
  }

  if (params.normalizedTagline) {
    taglineLayout = layoutTextInBox({
      text: params.normalizedTagline,
      weight: "regular",
      maxWidthPx: textMaxWidth,
      maxHeightPx: params.mode === "og" ? 130 : 120,
      maxFontSize: params.mode === "og" ? 32 : 28,
      minFontSize: 16,
      maxLines: 2,
      fonts: params.fonts,
    });
  }

  const gapBetween = nameLayout && taglineLayout ? 20 : 0;
  const blockHeight =
    (nameLayout?.totalHeightPx ?? 0) + gapBetween + (taglineLayout?.totalHeightPx ?? 0);
  let cursorY = Math.round((params.height - blockHeight) / 2);

  if (nameLayout) {
    const paths = renderTextLayoutToSvgPaths({
      layout: nameLayout,
      originX: textX,
      topY: cursorY,
      align: "left",
      fillHex: primaryInk,
      fonts: params.fonts,
    });
    staticElements.push(...paths);
    cursorY += Math.round(nameLayout.totalHeightPx + gapBetween);
  }

  if (taglineLayout) {
    const paths = renderTextLayoutToSvgPaths({
      layout: taglineLayout,
      originX: textX,
      topY: cursorY,
      align: "left",
      fillHex: secondaryInk,
      fonts: params.fonts,
    });
    staticElements.push(...paths);
  }

  const backdropOverlay = await renderValidatedStaticOverlayPng(
    params.width,
    params.height,
    staticElements,
  );
  composites.push({ input: backdropOverlay, left: 0, top: 0 });
  composites.push({
    input: fittedLogo,
    left: Math.floor(logoCenterX - lw / 2),
    top: Math.floor((params.height - lh) / 2),
  });

  const pngBuffer = await sharp({
    create: {
      width: params.width,
      height: params.height,
      channels: 4,
      background: { r: bg.r, g: bg.g, b: bg.b, alpha: 1 },
    },
  })
    .composite(composites)
    .flatten({ background: { r: bg.r, g: bg.g, b: bg.b } })
    .png()
    .toBuffer();

  return { pngBuffer, nameLayout, taglineLayout };
}

/**
 * Render social avatar (`400x400`), Open Graph (`1200x630`), and Banner (`1500x500`) assets (`D02`, `D04`, `D07`).
 */
export async function generateSocialAssets(params: {
  avatarSourcePng: Buffer;
  bannerLogoPng: Buffer;
  lightBg?: string;
  palette: readonly PaletteColorEntry[];
  padding?: number;
  normalizedName?: string;
  normalizedTagline?: string;
  fonts?: BundledFonts;
}): Promise<GeneratedSocialAssets> {
  const fonts = params.fonts ?? loadBundledFonts();
  const bgHex = (params.lightBg ?? DEFAULT_LIGHT_BACKGROUND).toUpperCase();
  const accentHex = chooseAccentBarColor(params.palette, bgHex);
  const avatarPadding = params.padding ?? DEFAULT_AVATAR_PADDING;

  const avatar400 = await renderSquareAssetWithPadding(
    params.avatarSourcePng,
    400,
    avatarPadding,
    { r: 0, g: 0, b: 0, alpha: 0 },
  );

  const og = await composeSocialCanvas({
    width: 1200,
    height: 630,
    logoPng: params.bannerLogoPng,
    bgHex,
    accentHex,
    normalizedName: params.normalizedName,
    normalizedTagline: params.normalizedTagline,
    fonts,
    mode: "og",
  });

  const banner = await composeSocialCanvas({
    width: 1500,
    height: 500,
    logoPng: params.bannerLogoPng,
    bgHex,
    accentHex,
    normalizedName: params.normalizedName,
    normalizedTagline: params.normalizedTagline,
    fonts,
    mode: "banner",
  });

  return {
    avatar400,
    og1200x630: og.pngBuffer,
    banner1500x500: banner.pngBuffer,
    typographyUsed: Boolean(params.normalizedName || params.normalizedTagline),
    nameLayout: og.nameLayout ?? banner.nameLayout,
    taglineLayout: og.taglineLayout ?? banner.taglineLayout,
  };
}
