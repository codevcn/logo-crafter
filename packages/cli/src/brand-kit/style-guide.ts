import { createRequire } from "node:module";
import type { PDFFont, PDFPage, RGB } from "pdf-lib";
import sharp from "sharp";
import { AppError } from "../errors/codes.js";
import { parseResizeBackground } from "../image/resize/resize-image.js";
import {
  BRAND_KIT_DETERMINISTIC_DATE_ISO,
  CLI_VERSION,
  MAX_PDF_BYTES,
  MAX_PDF_PAGES,
} from "../schemas/constants.js";
import type { PaletteColorEntry, VectorizeEngine } from "../schemas/contracts.js";
import { computeContrastRatio, computeSrgbRelativeLuminance, type DarkVariantMetadata } from "./dark-variant.js";
import {
  layoutTextInBox,
  loadBundledFonts,
  type BundledFonts,
} from "./typography.js";

const requireFn = createRequire(import.meta.url);

async function loadPdfRuntime(): Promise<{
  pdfLib: typeof import("pdf-lib");
  fontkit: Parameters<import("pdf-lib").PDFDocument["registerFontkit"]>[0];
}> {
  try {
    const pdfLib = await import("pdf-lib");
    const fontkit = requireFn("@pdf-lib/fontkit") as Parameters<
      import("pdf-lib").PDFDocument["registerFontkit"]
    >[0];
    if (
      typeof pdfLib?.PDFDocument?.create !== "function" ||
      typeof pdfLib?.rgb !== "function" ||
      typeof (fontkit as { create?: unknown })?.create !== "function"
    ) {
      throw new Error("Invalid PDF runtime exports.");
    }
    return { pdfLib, fontkit };
  } catch {
    throw new AppError(
      "INTERNAL_ERROR",
      "Required Brand Kit PDF dependencies (pdf-lib / @pdf-lib/fontkit) could not be loaded.",
    );
  }
}

export async function checkPdfRuntimeAvailable(): Promise<boolean> {
  try {
    await loadPdfRuntime();
    return true;
  } catch {
    return false;
  }
}

export interface BrandGuidePdfParams {
  brandName?: string;
  tagline?: string;
  sourceFormat: string;
  sourceWidth: number;
  sourceHeight: number;
  lightBg: string;
  darkBg: string;
  engine: VectorizeEngine;
  palette: readonly PaletteColorEntry[];
  lightPngBuffer: Buffer;
  darkPngBuffer: Buffer;
  transparentPngBuffer: Buffer;
  darkVariant: DarkVariantMetadata;
  hasZipArchive: boolean;
  fonts?: BundledFonts;
}

function toPdfRgb(rgbFn: (r: number, g: number, b: number) => RGB, hex: string): RGB {
  const { r, g, b } = parseResizeBackground(hex);
  return rgbFn(r / 255, g / 255, b / 255);
}

function drawFittedSingleLineText(params: {
  page: PDFPage;
  font: PDFFont;
  text: string;
  x: number;
  y: number;
  maxWidth: number;
  maxSize: number;
  minSize: number;
  color: RGB;
}): number {
  let chosenSize = params.minSize;
  for (let s = params.maxSize; s >= params.minSize; s -= 0.25) {
    if (params.font.widthOfTextAtSize(params.text, s) <= params.maxWidth) {
      chosenSize = s;
      break;
    }
  }
  params.page.drawText(params.text, {
    x: params.x,
    y: params.y,
    size: chosenSize,
    font: params.font,
    color: params.color,
  });
  return chosenSize;
}

async function preparePdfPreviewPng(pngBuffer: Buffer, maxDim = 480): Promise<Buffer> {
  return sharp(pngBuffer)
    .ensureAlpha()
    .resize({
      width: maxDim,
      height: maxDim,
      fit: "inside",
      withoutEnlargement: true,
    })
    .png()
    .toBuffer();
}

function drawFittedImageInBox(
  page: PDFPage,
  image: Awaited<ReturnType<import("pdf-lib").PDFDocument["embedPng"]>>,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  pad = 14,
): void {
  const availW = Math.max(10, boxW - pad * 2);
  const availH = Math.max(10, boxH - pad * 2);
  const scale = Math.min(availW / image.width, availH / image.height);
  const drawW = image.width * scale;
  const drawH = image.height * scale;
  page.drawImage(image, {
    x: boxX + (boxW - drawW) / 2,
    y: boxY + (boxH - drawH) / 2,
    width: drawW,
    height: drawH,
  });
}

function drawWrappedLines(
  page: PDFPage,
  font: PDFFont,
  lines: readonly string[],
  startX: number,
  topBaselineY: number,
  fontSize: number,
  lineHeight: number,
  color: RGB,
): number {
  let y = topBaselineY;
  for (const line of lines) {
    page.drawText(line, {
      x: startX,
      y,
      size: fontSize,
      font,
      color,
    });
    y -= lineHeight;
  }
  return y;
}

/**
 * Generate the deterministic two-page A4 printable Brand Identity Guide PDF (`D08`, `C7`).
 * Lazy-loads `pdf-lib` & `@pdf-lib/fontkit` at invocation boundary (`B04`), embeds bundled Noto Sans
 * Regular/Bold, fits card labels inside bounds without overflow, displays all extracted palette
 * swatches (1..12) with HEX + RGB values (`B05`), and omits all JS/forms/remote actions.
 */
export async function generateBrandGuidePdf(params: BrandGuidePdfParams): Promise<Buffer> {
  const { pdfLib, fontkit } = await loadPdfRuntime();
  const { PDFDocument, PageSizes, rgb } = pdfLib;
  const fonts = params.fonts ?? loadBundledFonts();
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.registerFontkit(fontkit);

  const regularFont = await doc.embedFont(fonts.regularBytes);
  const boldFont = await doc.embedFont(fonts.boldBytes);

  const deterministicDate = new Date(BRAND_KIT_DETERMINISTIC_DATE_ISO);
  const displayBrand = params.brandName ?? "Brand Identity";
  doc.setTitle(`${displayBrand} - Brand Identity Guide`);
  doc.setAuthor("Logo Crafter");
  doc.setCreator(`logo-crafter/${CLI_VERSION}`);
  doc.setProducer("logo-crafter / pdf-lib");
  doc.setCreationDate(deterministicDate);
  doc.setModificationDate(deterministicDate);

  const [lightPreview, darkPreview, transPreview] = await Promise.all([
    preparePdfPreviewPng(params.lightPngBuffer),
    preparePdfPreviewPng(params.darkPngBuffer),
    preparePdfPreviewPng(params.transparentPngBuffer),
  ]);

  const [lightImg, darkImg, transImg] = await Promise.all([
    doc.embedPng(lightPreview),
    doc.embedPng(darkPreview),
    doc.embedPng(transPreview),
  ]);

  const [pageW, pageH] = PageSizes.A4; // 595.28 x 841.89 pt
  const margin = 42;
  const contentW = pageW - margin * 2;
  const accentHex = params.palette[0]?.hex ?? "#1848B8";
  const accentPdfColor = toPdfRgb(rgb, accentHex);

  // =========================================================================
  // Page 1: Logo Identity & Variants
  // =========================================================================
  const page1 = doc.addPage(PageSizes.A4);

  // Top accent bar
  page1.drawRectangle({
    x: 0,
    y: pageH - 10,
    width: pageW,
    height: 10,
    color: accentPdfColor,
  });

  let cursorY = pageH - 52;
  page1.drawText("BRAND IDENTITY GUIDE", {
    x: margin,
    y: cursorY,
    size: 10,
    font: boldFont,
    color: accentPdfColor,
  });
  cursorY -= 26;

  if (params.brandName) {
    const nameLayout = layoutTextInBox({
      text: params.brandName,
      weight: "bold",
      maxWidthPx: contentW,
      maxHeightPx: 72,
      maxFontSize: 24,
      minFontSize: 12,
      maxLines: 2,
      fonts,
    });
    cursorY = drawWrappedLines(
      page1,
      boldFont,
      nameLayout.lines.map((l) => l.text),
      margin,
      cursorY,
      nameLayout.fontSize,
      nameLayout.fontSize * 1.24,
      rgb(0.07, 0.09, 0.14),
    );
  } else {
    page1.drawText("Logo Crafter Asset Suite", {
      x: margin,
      y: cursorY,
      size: 22,
      font: boldFont,
      color: rgb(0.07, 0.09, 0.14),
    });
    cursorY -= 28;
  }

  if (params.tagline) {
    const tagLayout = layoutTextInBox({
      text: params.tagline,
      weight: "regular",
      maxWidthPx: contentW,
      maxHeightPx: 48,
      maxFontSize: 13,
      minFontSize: 9,
      maxLines: 2,
      fonts,
    });
    cursorY = drawWrappedLines(
      page1,
      regularFont,
      tagLayout.lines.map((l) => l.text),
      margin,
      cursorY - 2,
      tagLayout.fontSize,
      tagLayout.fontSize * 1.3,
      rgb(0.32, 0.36, 0.43),
    );
  }

  cursorY -= 8;
  page1.drawLine({
    start: { x: margin, y: cursorY },
    end: { x: pageW - margin, y: cursorY },
    thickness: 0.75,
    color: rgb(0.84, 0.87, 0.91),
  });
  cursorY -= 22;

  page1.drawText("1. Logo Variants & Surface Presentations", {
    x: margin,
    y: cursorY,
    size: 13,
    font: boldFont,
    color: rgb(0.07, 0.09, 0.14),
  });
  cursorY -= 16;

  // Two side-by-side cards: Light Variant & Dark Variant
  const cardGap = 16;
  const halfW = (contentW - cardGap) / 2;
  const cardH = 190;
  const cardsBottomY = cursorY - cardH;

  // Light surface card
  page1.drawRectangle({
    x: margin,
    y: cardsBottomY,
    width: halfW,
    height: cardH,
    color: toPdfRgb(rgb, params.lightBg),
    borderColor: rgb(0.82, 0.85, 0.89),
    borderWidth: 1,
  });
  drawFittedImageInBox(page1, lightImg, margin, cardsBottomY + 28, halfW, cardH - 36, 16);
  const lightBgInfo = parseResizeBackground(params.lightBg);
  const lightLabelColor =
    computeSrgbRelativeLuminance(lightBgInfo.r, lightBgInfo.g, lightBgInfo.b) >= 0.5
      ? rgb(0.22, 0.25, 0.32)
      : rgb(0.95, 0.95, 0.95);
  drawFittedSingleLineText({
    page: page1,
    font: boldFont,
    text: `Light Variant (${params.lightBg})`,
    x: margin + 10,
    y: cardsBottomY + 10,
    maxWidth: halfW - 20,
    maxSize: 9,
    minSize: 6.5,
    color: lightLabelColor,
  });

  // Dark surface card
  const darkCardX = margin + halfW + cardGap;
  page1.drawRectangle({
    x: darkCardX,
    y: cardsBottomY,
    width: halfW,
    height: cardH,
    color: toPdfRgb(rgb, params.darkBg),
    borderColor: rgb(0.25, 0.28, 0.34),
    borderWidth: 1,
  });
  drawFittedImageInBox(page1, darkImg, darkCardX, cardsBottomY + 28, halfW, cardH - 36, 16);
  const darkBgInfo = parseResizeBackground(params.darkBg);
  const darkLabelColor =
    computeContrastRatio(
      computeSrgbRelativeLuminance(darkBgInfo.r, darkBgInfo.g, darkBgInfo.b),
      1,
    ) >= 3
      ? rgb(0.92, 0.93, 0.96)
      : rgb(0.11, 0.14, 0.19);
  drawFittedSingleLineText({
    page: page1,
    font: boldFont,
    text: `Dark Variant (${params.darkBg})`,
    x: darkCardX + 10,
    y: cardsBottomY + 10,
    maxWidth: halfW - 20,
    maxSize: 9,
    minSize: 6.5,
    color: darkLabelColor,
  });

  // Transparent cutout + specs card underneath
  cursorY = cardsBottomY - 20;
  const transCardH = 165;
  const transBottomY = cursorY - transCardH;

  page1.drawRectangle({
    x: margin,
    y: transBottomY,
    width: halfW,
    height: transCardH,
    color: rgb(0.95, 0.96, 0.97),
    borderColor: rgb(0.82, 0.85, 0.89),
    borderWidth: 1,
  });
  drawFittedImageInBox(page1, transImg, margin, transBottomY + 26, halfW, transCardH - 34, 16);
  drawFittedSingleLineText({
    page: page1,
    font: boldFont,
    text: "Transparent Cutout (logos/logo-transparent.png)",
    x: margin + 10,
    y: transBottomY + 10,
    maxWidth: halfW - 20,
    maxSize: 8.5,
    minSize: 6.5,
    color: rgb(0.22, 0.25, 0.32),
  });

  // Right spec box
  page1.drawRectangle({
    x: darkCardX,
    y: transBottomY,
    width: halfW,
    height: transCardH,
    color: rgb(0.98, 0.98, 0.99),
    borderColor: rgb(0.86, 0.88, 0.92),
    borderWidth: 1,
  });
  let specY = transBottomY + transCardH - 22;
  page1.drawText("Source & Processing Metadata", {
    x: darkCardX + 12,
    y: specY,
    size: 10,
    font: boldFont,
    color: rgb(0.07, 0.09, 0.14),
  });
  specY -= 18;
  const specLines = [
    `Source Format: ${params.sourceFormat.toUpperCase()} (${params.sourceWidth}x${params.sourceHeight} px)`,
    `Vector Engine: ${params.engine} (logos/logo.svg)`,
    `Extracted Colors: ${params.palette.length} swatches`,
    `Dark Recolor: ${params.darkVariant.recolorApplied ? "Applied neutral light" : "Preserved"}`,
    `Chromatic Accents: ${params.darkVariant.chromaticColorsPreserved ? "Preserved" : "Adjusted"}`,
    `Recolored Fraction: ${(params.darkVariant.recoloredPixelFraction * 100).toFixed(1)}%`,
  ];
  drawWrappedLines(page1, regularFont, specLines, darkCardX + 12, specY, 9, 17, rgb(0.25, 0.29, 0.36));

  // Usage rules at footer of Page 1
  let ruleY = transBottomY - 26;
  page1.drawText("Clearspace & Usage Guidelines", {
    x: margin,
    y: ruleY,
    size: 11,
    font: boldFont,
    color: rgb(0.07, 0.09, 0.14),
  });
  ruleY -= 16;
  const ruleLines = [
    "- Maintain at least 8% canvas clearspace around master icon exports and 12% around Apple Touch icons.",
    "- Never stretch, skew, apply unapproved drop shadows, or invert chromatic accents across colorways.",
    "- Use logos/logo.svg for crisp responsive scaling and favicons/favicon.ico for multi-size browser icons.",
  ];
  drawWrappedLines(page1, regularFont, ruleLines, margin, ruleY, 9.2, 15, rgb(0.27, 0.31, 0.38));

  page1.drawText(`Page 1 of 2  |  Generated deterministically by Logo Crafter v${CLI_VERSION}`, {
    x: margin,
    y: 28,
    size: 8.5,
    font: regularFont,
    color: rgb(0.45, 0.49, 0.55),
  });

  // =========================================================================
  // Page 2: Colors, Typography & Assets
  // =========================================================================
  const page2 = doc.addPage(PageSizes.A4);
  page2.drawRectangle({
    x: 0,
    y: pageH - 10,
    width: pageW,
    height: 10,
    color: accentPdfColor,
  });

  let y2 = pageH - 50;
  page2.drawText("2. Color Palette & Surface Tokens", {
    x: margin,
    y: y2,
    size: 13,
    font: boldFont,
    color: rgb(0.07, 0.09, 0.14),
  });
  y2 -= 20;

  if (params.palette.length === 0) {
    page2.drawText("No opaque dominant swatches extracted (transparent or empty source).", {
      x: margin,
      y: y2,
      size: 9.5,
      font: regularFont,
      color: rgb(0.35, 0.39, 0.45),
    });
    y2 -= 24;
  } else {
    // Render ALL extracted swatches (1..12) on Page 2 without silent omission (`D08`, `B05`/`A05`)
    const shownSwatches = params.palette;
    const compact = shownSwatches.length > 6;
    const cols = 3;
    const swGap = 10;
    const rowGap = compact ? 7 : 10;
    const swW = (contentW - swGap * (cols - 1)) / cols;
    const swH = compact ? 62 : 76;
    const colorBandH = compact ? 22 : 34;

    shownSwatches.forEach((entry, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const sx = margin + col * (swW + swGap);
      const sy = y2 - (row + 1) * swH - row * rowGap;
      const infoH = swH - colorBandH;

      page2.drawRectangle({
        x: sx,
        y: sy + infoH,
        width: swW,
        height: colorBandH,
        color: toPdfRgb(rgb, entry.hex),
        borderColor: rgb(0.82, 0.85, 0.89),
        borderWidth: 0.75,
      });
      page2.drawRectangle({
        x: sx,
        y: sy,
        width: swW,
        height: infoH,
        color: rgb(0.98, 0.99, 1),
        borderColor: rgb(0.82, 0.85, 0.89),
        borderWidth: 0.75,
      });
      drawFittedSingleLineText({
        page: page2,
        font: boldFont,
        text: `${entry.hex}  (${(entry.coverage * 100).toFixed(1)}%)`,
        x: sx + 7,
        y: sy + infoH - 12,
        maxWidth: swW - 14,
        maxSize: compact ? 8 : 8.5,
        minSize: 6.5,
        color: rgb(0.09, 0.12, 0.18),
      });
      drawFittedSingleLineText({
        page: page2,
        font: regularFont,
        text: `rgb(${entry.rgb[0]}, ${entry.rgb[1]}, ${entry.rgb[2]})`,
        x: sx + 7,
        y: sy + infoH - 23,
        maxWidth: swW - 14,
        maxSize: compact ? 7.25 : 7.5,
        minSize: 6,
        color: rgb(0.24, 0.28, 0.35),
      });
      drawFittedSingleLineText({
        page: page2,
        font: regularFont,
        text: `--logo-${entry.name}`,
        x: sx + 7,
        y: sy + 4.5,
        maxWidth: swW - 14,
        maxSize: compact ? 6.75 : 7.25,
        minSize: 5.75,
        color: rgb(0.36, 0.4, 0.47),
      });
    });
    const rows = Math.ceil(shownSwatches.length / cols);
    y2 -= rows * (swH + rowGap) + 8;
  }

  page2.drawText(
    `Surface Backdrop Tokens:  --logo-background-light: ${params.lightBg}   |   --logo-background-dark: ${params.darkBg}`,
    {
      x: margin,
      y: y2,
      size: 9,
      font: regularFont,
      color: rgb(0.25, 0.29, 0.36),
    },
  );
  y2 -= 28;

  // Typography section
  page2.drawText("3. Typography Specification (Bundled Guide Font: Noto Sans)", {
    x: margin,
    y: y2,
    size: 13,
    font: boldFont,
    color: rgb(0.07, 0.09, 0.14),
  });
  y2 -= 16;
  page2.drawText(
    "Note: Noto Sans (Regular 400 / Bold 700, OFL-1.1) is Logo Crafter's deterministic template font for guides and social banners.",
    {
      x: margin,
      y: y2,
      size: 8.5,
      font: regularFont,
      color: rgb(0.36, 0.4, 0.47),
    },
  );
  y2 -= 22;

  page2.drawText("Noto Sans Bold (700) — Aa Bb Cc Đđ  0123456789", {
    x: margin,
    y: y2,
    size: 13,
    font: boldFont,
    color: rgb(0.07, 0.09, 0.14),
  });
  y2 -= 18;
  page2.drawText("Noto Sans Regular (400) — Thương hiệu Việt — Sáng tạo không giới hạn", {
    x: margin,
    y: y2,
    size: 11,
    font: regularFont,
    color: rgb(0.22, 0.25, 0.32),
  });
  y2 -= 28;

  // Asset Usage Inventory section
  page2.drawText("4. Delivered Brand Kit Inventory", {
    x: margin,
    y: y2,
    size: 13,
    font: boldFont,
    color: rgb(0.07, 0.09, 0.14),
  });
  y2 -= 18;

  const inventoryRows = [
    ["logos/", "logo-transparent.png, logo-light.png, logo-dark.png, logo.svg, icon-1024.png"],
    ["favicons/", "favicon.ico (16/32/48), PNGs (16, 32, 48, 180, 192, 512), site.webmanifest"],
    ["social/", "avatar-400x400.png, og-1200x630.png, banner-1500x500.png"],
    ["tokens/", "brand-colors.json, brand-colors.css (CSS custom properties)"],
    [
      "Root Files",
      params.hasZipArchive
        ? "brand-guide.pdf, brand-kit.json, README.md, brand-kit.zip"
        : "brand-guide.pdf, brand-kit.json, README.md (--no-zip)",
    ],
  ];

  for (const [folder, desc] of inventoryRows) {
    page2.drawRectangle({
      x: margin,
      y: y2 - 22,
      width: contentW,
      height: 24,
      color: rgb(0.98, 0.99, 1),
      borderColor: rgb(0.86, 0.89, 0.92),
      borderWidth: 0.6,
    });
    page2.drawText(folder!, {
      x: margin + 8,
      y: y2 - 14,
      size: 9,
      font: boldFont,
      color: rgb(0.09, 0.12, 0.18),
    });
    page2.drawText(desc!, {
      x: margin + 96,
      y: y2 - 14,
      size: 8.5,
      font: regularFont,
      color: rgb(0.25, 0.29, 0.36),
    });
    y2 -= 28;
  }

  page2.drawText(`Page 2 of 2  |  Zero JavaScript / Zero Active PDF Content`, {
    x: margin,
    y: 28,
    size: 8.5,
    font: regularFont,
    color: rgb(0.45, 0.49, 0.55),
  });

  if (doc.getPageCount() !== MAX_PDF_PAGES) {
    throw new AppError(
      "INTERNAL_ERROR",
      `Brand Guide PDF page count must equal ${MAX_PDF_PAGES}.`,
    );
  }

  const pdfUint8 = await doc.save();
  const pdfBuf = Buffer.from(pdfUint8);
  if (pdfBuf.byteLength > MAX_PDF_BYTES) {
    throw new AppError(
      "INVALID_INPUT",
      `Generated brand-guide.pdf (${pdfBuf.byteLength} bytes) exceeds ${MAX_PDF_BYTES}-byte limit.`,
    );
  }
  return pdfBuf;
}
