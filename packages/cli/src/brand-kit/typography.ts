import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Font } from "@pdf-lib/fontkit";
import { AppError } from "../errors/codes.js";
import { readBoundedRegularFile } from "../image/validation/raster.js";
import {
  BUNDLED_FONT_FILES,
  MAX_FONT_FILE_BYTES,
} from "../schemas/constants.js";
import { BrandNameSchema, TaglineSchema } from "../schemas/contracts.js";

const requireFn = createRequire(import.meta.url);

type FontkitModule = {
  create: (buffer: Uint8Array, postscriptName?: string) => Font;
};

function loadFontkitRuntime(): FontkitModule {
  try {
    const mod = requireFn("@pdf-lib/fontkit") as FontkitModule;
    if (typeof mod?.create !== "function") {
      throw new Error("Invalid @pdf-lib/fontkit module.");
    }
    return mod;
  } catch {
    throw new AppError(
      "INTERNAL_ERROR",
      "Required Brand Kit typography engine (@pdf-lib/fontkit) could not be loaded.",
    );
  }
}

export interface BundledFonts {
  fontsDir: string;
  regularBytes: Buffer;
  boldBytes: Buffer;
  regularFont: Font;
  boldFont: Font;
  regularSha256: string;
  boldSha256: string;
}

export interface TextLinePlacement {
  text: string;
  widthPx: number;
}

export interface TextBoxLayout {
  normalizedText: string;
  weight: "regular" | "bold";
  fontSize: number;
  lineHeightPx: number;
  lines: TextLinePlacement[];
  totalWidthPx: number;
  totalHeightPx: number;
}

let cachedFonts: BundledFonts | null = null;

export function resolveBundledFontsDir(): string {
  const thisFile = fileURLToPath(import.meta.url);
  const thisDir = path.dirname(thisFile);
  return path.resolve(thisDir, "../../assets/fonts");
}

function loadBoundedFontFile(filePath: string): { buffer: Buffer; sha256: string } {
  let buffer: Buffer;
  try {
    buffer = readBoundedRegularFile(
      filePath,
      MAX_FONT_FILE_BYTES,
      "Bundled typography font asset is empty.",
    );
  } catch {
    throw new AppError(
      "INTERNAL_ERROR",
      "Required bundled typography font asset is missing or invalid.",
    );
  }
  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  return { buffer, sha256 };
}

export function loadBundledFonts(): BundledFonts {
  if (cachedFonts) {
    return cachedFonts;
  }
  const fontkit = loadFontkitRuntime();
  const fontsDir = resolveBundledFontsDir();
  const regularPath = path.join(fontsDir, BUNDLED_FONT_FILES.regular);
  const boldPath = path.join(fontsDir, BUNDLED_FONT_FILES.bold);
  const licensePath = path.join(fontsDir, BUNDLED_FONT_FILES.license);

  let licenseStat: fs.Stats;
  try {
    licenseStat = fs.lstatSync(licensePath);
  } catch {
    throw new AppError("INTERNAL_ERROR", "Required bundled font license file (OFL.txt) is missing.");
  }
  if (licenseStat.isSymbolicLink() || !licenseStat.isFile() || licenseStat.size <= 0) {
    throw new AppError("INTERNAL_ERROR", "Bundled OFL.txt license file is invalid.");
  }

  const reg = loadBoundedFontFile(regularPath);
  const bold = loadBoundedFontFile(boldPath);
  let regularFont: Font;
  let boldFont: Font;
  try {
    regularFont = fontkit.create(reg.buffer);
    boldFont = fontkit.create(bold.buffer);
  } catch {
    throw new AppError("INTERNAL_ERROR", "Failed to parse bundled Noto Sans font assets.");
  }

  cachedFonts = {
    fontsDir,
    regularBytes: reg.buffer,
    boldBytes: bold.buffer,
    regularFont,
    boldFont,
    regularSha256: reg.sha256,
    boldSha256: bold.sha256,
  };
  return cachedFonts;
}

export function checkBundledFontReadiness(): {
  ok: boolean;
  family: string;
  weights: number[];
  errorCode: string | null;
} {
  try {
    loadBundledFonts();
    return {
      ok: true,
      family: "Noto Sans",
      weights: [400, 700],
      errorCode: null,
    };
  } catch (err) {
    return {
      ok: false,
      family: "Noto Sans",
      weights: [],
      errorCode: err instanceof AppError ? err.code : "INTERNAL_ERROR",
    };
  }
}

/**
 * Normalize to NFC, enforce brand text length/control-char contract, and fail closed
 * if any codepoint lacks glyph coverage in bundled Noto Sans Regular & Bold (`D02`, `R50`).
 */
export function validateAndNormalizeBrandText(
  rawText: string,
  kind: "name" | "tagline",
  fonts: BundledFonts = loadBundledFonts(),
): string {
  const schema = kind === "name" ? BrandNameSchema : TaglineSchema;
  const parsed = schema.safeParse(rawText);
  if (!parsed.success) {
    const msg = parsed.error.issues[0]?.message ?? "Invalid brand text input.";
    throw new AppError("INVALID_INPUT", msg);
  }

  const normalized = parsed.data.replace(/\s+/g, " ").trim();
  for (const ch of normalized) {
    const cp = ch.codePointAt(0)!;
    if (ch !== " " && /\s/.test(ch)) {
      throw new AppError(
        "INVALID_INPUT",
        "Brand text contains unsupported whitespace or control characters.",
      );
    }
    if (!fonts.regularFont.hasGlyphForCodePoint(cp) || !fonts.boldFont.hasGlyphForCodePoint(cp)) {
      throw new AppError(
        "INVALID_INPUT",
        "Brand text contains characters not supported by bundled Noto Sans typography profile.",
      );
    }
  }

  for (const font of [fonts.regularFont, fonts.boldFont]) {
    const run = font.layout(normalized);
    if (run.glyphs.some((g) => g.id === 0)) {
      throw new AppError(
        "INVALID_INPUT",
        "Brand text contains unrenderable glyphs under bundled Noto Sans font.",
      );
    }
  }

  return normalized;
}

export function measureLineWidthPx(font: Font, lineText: string, fontSize: number): number {
  const run = font.layout(lineText);
  let widthUnits = 0;
  for (const pos of run.positions) {
    widthUnits += pos.xAdvance ?? 0;
  }
  return (widthUnits * fontSize) / font.unitsPerEm;
}

function wrapWordsIntoLines(
  font: Font,
  words: readonly string[],
  fontSize: number,
  maxWidthPx: number,
  maxLines: number,
): TextLinePlacement[] | null {
  const lines: TextLinePlacement[] = [];
  let currentWords: string[] = [];

  for (const word of words) {
    const singleWidth = measureLineWidthPx(font, word, fontSize);
    if (singleWidth > maxWidthPx) {
      return null;
    }

    if (currentWords.length === 0) {
      currentWords.push(word);
      continue;
    }

    const candidate = `${currentWords.join(" ")} ${word}`;
    if (measureLineWidthPx(font, candidate, fontSize) <= maxWidthPx) {
      currentWords.push(word);
    } else {
      const committed = currentWords.join(" ");
      lines.push({
        text: committed,
        widthPx: measureLineWidthPx(font, committed, fontSize),
      });
      currentWords = [word];
      if (lines.length >= maxLines) {
        return null;
      }
    }
  }

  if (currentWords.length > 0) {
    const committed = currentWords.join(" ");
    lines.push({
      text: committed,
      widthPx: measureLineWidthPx(font, committed, fontSize),
    });
  }

  if (lines.length > maxLines) {
    return null;
  }
  return lines;
}

/**
 * Deterministic fit-to-box word layout without truncation or ellipsis (`D02`).
 * Steps fontSize downward within `[minFontSize, maxFontSize]` or throws `INVALID_INPUT`.
 */
export function layoutTextInBox(params: {
  text: string;
  weight: "regular" | "bold";
  maxWidthPx: number;
  maxHeightPx: number;
  maxFontSize: number;
  minFontSize: number;
  maxLines: number;
  lineHeightRatio?: number;
  fonts?: BundledFonts;
}): TextBoxLayout {
  const fonts = params.fonts ?? loadBundledFonts();
  const font = params.weight === "bold" ? fonts.boldFont : fonts.regularFont;
  const normalized = params.text.normalize("NFC").replace(/\s+/g, " ").trim();
  const lineHeightRatio = params.lineHeightRatio ?? 1.24;
  const words = normalized.split(" ").filter((w) => w.length > 0);
  if (words.length === 0) {
    throw new AppError("INVALID_INPUT", "Brand text must not be empty.");
  }

  for (let size = Math.floor(params.maxFontSize); size >= Math.ceil(params.minFontSize); size--) {
    const lines = wrapWordsIntoLines(font, words, size, params.maxWidthPx, params.maxLines);
    if (!lines) continue;
    const lineHeightPx = size * lineHeightRatio;
    const totalHeightPx = lines.length * lineHeightPx;
    if (totalHeightPx <= params.maxHeightPx) {
      const totalWidthPx = Math.max(...lines.map((l) => l.widthPx));
      return {
        normalizedText: normalized,
        weight: params.weight,
        fontSize: size,
        lineHeightPx,
        lines,
        totalWidthPx,
        totalHeightPx,
      };
    }
  }

  throw new AppError(
    "INVALID_INPUT",
    "Brand name or tagline cannot fit within minimum font-size layout bounds without truncation.",
  );
}

function fmtCoord(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  if (Object.is(rounded, -0)) return "0";
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/**
 * Convert shaped Noto Sans glyph outlines into flattened static SVG path `d` strings
 * compatible with the strict static SVG profile (0 `<text>`, 0 `<style>`).
 */
export function renderTextLayoutToSvgPaths(params: {
  layout: TextBoxLayout;
  originX: number;
  topY: number;
  align: "left" | "center";
  fillHex: string;
  fonts?: BundledFonts;
}): string[] {
  const fonts = params.fonts ?? loadBundledFonts();
  const font = params.layout.weight === "bold" ? fonts.boldFont : fonts.regularFont;
  const scale = params.layout.fontSize / font.unitsPerEm;
  const ascentPx = (font.ascent || font.unitsPerEm * 0.8) * scale;
  const pathElements: string[] = [];

  params.layout.lines.forEach((line, lineIdx) => {
    const startX =
      params.align === "center"
        ? params.originX - line.widthPx / 2
        : params.originX;
    const baselineY = params.topY + lineIdx * params.layout.lineHeightPx + ascentPx;

    const run = font.layout(line.text);
    let penX = startX;
    const segments: string[] = [];

    for (let i = 0; i < run.glyphs.length; i++) {
      const glyph = run.glyphs[i]!;
      const pos = run.positions[i]!;
      const pathWithCmds = glyph.path as unknown as {
        commands?: Array<{ command: string; args: number[] }>;
      };
      const cmds = pathWithCmds?.commands ?? [];
      if (cmds.length > 0) {
        const ox = penX + (pos.xOffset ?? 0) * scale;
        const oy = baselineY - (pos.yOffset ?? 0) * scale;
        let hasDrawable = false;

        for (const cmd of cmds) {
          if (cmd.command === "moveTo") {
            const x = ox + cmd.args[0]! * scale;
            const y = oy - cmd.args[1]! * scale;
            segments.push(`M${fmtCoord(x)} ${fmtCoord(y)}`);
          } else if (cmd.command === "lineTo") {
            const x = ox + cmd.args[0]! * scale;
            const y = oy - cmd.args[1]! * scale;
            segments.push(`L${fmtCoord(x)} ${fmtCoord(y)}`);
            hasDrawable = true;
          } else if (cmd.command === "quadraticCurveTo") {
            const cpx = ox + cmd.args[0]! * scale;
            const cpy = oy - cmd.args[1]! * scale;
            const x = ox + cmd.args[2]! * scale;
            const y = oy - cmd.args[3]! * scale;
            segments.push(`Q${fmtCoord(cpx)} ${fmtCoord(cpy)} ${fmtCoord(x)} ${fmtCoord(y)}`);
            hasDrawable = true;
          } else if (cmd.command === "bezierCurveTo") {
            const c1x = ox + cmd.args[0]! * scale;
            const c1y = oy - cmd.args[1]! * scale;
            const c2x = ox + cmd.args[2]! * scale;
            const c2y = oy - cmd.args[3]! * scale;
            const x = ox + cmd.args[4]! * scale;
            const y = oy - cmd.args[5]! * scale;
            segments.push(
              `C${fmtCoord(c1x)} ${fmtCoord(c1y)} ${fmtCoord(c2x)} ${fmtCoord(c2y)} ${fmtCoord(x)} ${fmtCoord(y)}`,
            );
            hasDrawable = true;
          } else if (cmd.command === "closePath") {
            segments.push("Z");
          }
        }
        if (!hasDrawable && segments.length > 0) {
          // Ensure non-drawable degenerate glyph does not emit bare moveto path
        }
      }
      penX += (pos.xAdvance ?? 0) * scale;
    }

    const d = segments.join("");
    if (d.length > 0 && /[LQC]/i.test(d)) {
      pathElements.push(`<path d="${d}" fill="${params.fillHex}"/>`);
    }
  });

  return pathElements;
}
