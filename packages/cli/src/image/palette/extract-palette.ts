import sharp from "sharp";
import {
  DEFAULT_PALETTE_MAX_COLORS,
  MAX_LOCAL_INPUT_PIXELS,
  PALETTE_MAX_SAMPLE_PIXELS,
} from "../../schemas/constants.js";
import type { InkPolarity, PaletteColorEntry } from "../../schemas/contracts.js";

interface ColorBin {
  sumR: number;
  sumG: number;
  sumB: number;
  count: number;
}

interface ColorCluster {
  rgb: [number, number, number];
  hex: string;
  count: number;
}

export function rgbToHexUpper(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)]
      .map((c) => c.toString(16).toUpperCase().padStart(2, "0"))
      .join("")
  );
}

function relativeLuminance(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function weightedRgbDistance(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(2 * dr * dr + 4 * dg * dg + 3 * db * db);
}

interface CollectedBorderSamples {
  opaqueCorners: number;
  borderSamples: number;
  opaqueBorder: number;
  borderR: number[];
  borderG: number[];
  borderB: number[];
  borderLums: number[];
}

function finalizeBackdropStats(
  stats: CollectedBorderSamples,
): { hasSolidBackdrop: boolean; bgRgb: [number, number, number]; bgLum: number } | null {
  if (stats.opaqueCorners < 3) {
    return null;
  }
  if (stats.borderSamples === 0 || stats.opaqueBorder / stats.borderSamples < 0.6) {
    return null;
  }

  stats.borderLums.sort((a, b) => a - b);
  const p10 = stats.borderLums[Math.floor(stats.borderLums.length * 0.1)]!;
  const p90 = stats.borderLums[Math.floor(stats.borderLums.length * 0.9)]!;
  if (p90 - p10 > 0.18) {
    return null;
  }

  stats.borderR.sort((a, b) => a - b);
  stats.borderG.sort((a, b) => a - b);
  stats.borderB.sort((a, b) => a - b);
  const mid = Math.floor(stats.borderR.length / 2);
  const bgRgb: [number, number, number] = [
    stats.borderR[mid]!,
    stats.borderG[mid]!,
    stats.borderB[mid]!,
  ];
  return {
    hasSolidBackdrop: true,
    bgRgb,
    bgLum: relativeLuminance(bgRgb[0], bgRgb[1], bgRgb[2]),
  };
}

function detectSolidCanvasBackground(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): { hasSolidBackdrop: boolean; bgRgb: [number, number, number]; bgLum: number } | null {
  const totalPixels = width * height;
  const cornerIdx = new Set([0, width - 1, (height - 1) * width, totalPixels - 1]);
  let opaqueCorners = 0;
  for (const p of cornerIdx) {
    const i = p * 4;
    if ((rgba[i + 3] ?? 0) >= 200) {
      opaqueCorners++;
    }
  }
  if (opaqueCorners < 3) {
    return null;
  }

  const stats: CollectedBorderSamples = {
    opaqueCorners,
    borderSamples: 0,
    opaqueBorder: 0,
    borderR: [],
    borderG: [],
    borderB: [],
    borderLums: [],
  };
  const stepX = Math.max(1, Math.ceil(width / 32));
  const stepY = Math.max(1, Math.ceil(height / 32));

  const pushBorderPixel = (p: number) => {
    stats.borderSamples++;
    const i = p * 4;
    if ((rgba[i + 3] ?? 0) >= 200) {
      stats.opaqueBorder++;
      const r = rgba[i]!;
      const g = rgba[i + 1]!;
      const b = rgba[i + 2]!;
      stats.borderR.push(r);
      stats.borderG.push(g);
      stats.borderB.push(b);
      stats.borderLums.push(relativeLuminance(r, g, b));
    }
  };

  for (let x = 0; x < width; x += stepX) {
    pushBorderPixel(x);
    pushBorderPixel((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += stepY) {
    pushBorderPixel(y * width);
    pushBorderPixel(y * width + width - 1);
  }

  return finalizeBackdropStats(stats);
}

const MAX_BORDER_SAMPLE_BUDGET = 256 as const;

export interface SampleGridPlan {
  xs: number[];
  ys: number[];
  sampleCount: number;
  isFullImage: boolean;
}

/**
 * Compute deterministic evenly-spaced `(xs, ys)` grid coordinates strictly bounded by
 * `xs.length * ys.length <= maxSamples` across all aspect ratios (`A02`, `D09`).
 */
export function createBoundedSampleGrid(
  width: number,
  height: number,
  maxSamples: number = PALETTE_MAX_SAMPLE_PIXELS,
): SampleGridPlan {
  if (width <= 0 || height <= 0 || maxSamples <= 0) {
    return { xs: [], ys: [], sampleCount: 0, isFullImage: false };
  }
  if (width * height <= maxSamples) {
    const xs = Array.from({ length: width }, (_, x) => x);
    const ys = Array.from({ length: height }, (_, y) => y);
    return { xs, ys, sampleCount: width * height, isFullImage: true };
  }

  const cols = Math.max(
    1,
    Math.min(width, maxSamples, Math.floor(Math.sqrt((maxSamples * width) / height))),
  );
  const rows = Math.max(1, Math.min(height, Math.floor(maxSamples / cols)));
  const finalCols = cols * rows > maxSamples ? Math.max(1, Math.floor(maxSamples / rows)) : cols;
  const xs = Array.from({ length: finalCols }, (_, c) => Math.floor((c * width) / finalCols));
  const ys = Array.from({ length: rows }, (_, r) => Math.floor((r * height) / rows));
  return { xs, ys, sampleCount: xs.length * ys.length, isFullImage: false };
}

function collectSampledBinsAndBackdrop(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  collectBackdropStats: boolean,
): {
  grid: SampleGridPlan;
  bins: Map<number, ColorBin>;
  totalEligible: number;
  fullImageBackdrop: ReturnType<typeof finalizeBackdropStats> | undefined;
} {
  // Reserve explicit border allowance BEFORE constructing grid when totalPixels > (65536 - 256)
  // except on isFullImage (<= 65536) where border pixels are collected in the exact single pass (0 extra reads).
  const isFullImage = width * height <= PALETTE_MAX_SAMPLE_PIXELS;
  const gridBudget = isFullImage
    ? PALETTE_MAX_SAMPLE_PIXELS
    : PALETTE_MAX_SAMPLE_PIXELS - MAX_BORDER_SAMPLE_BUDGET;
  const grid = createBoundedSampleGrid(width, height, gridBudget);
  const bins = new Map<number, ColorBin>();
  let totalEligible = 0;

  const stepX = Math.max(1, Math.ceil(width / 32));
  const stepY = Math.max(1, Math.ceil(height / 32));
  const borderStats: CollectedBorderSamples | null =
    isFullImage && collectBackdropStats
      ? {
          opaqueCorners: 0,
          borderSamples: 0,
          opaqueBorder: 0,
          borderR: [],
          borderG: [],
          borderB: [],
          borderLums: [],
        }
      : null;

  for (const y of grid.ys) {
    const rowOffset = y * width;
    const isTopRow = y === 0;
    const isBottomRow = y === height - 1;
    const isYBorderSample = y % stepY === 0;

    for (const x of grid.xs) {
      const i = (rowOffset + x) * 4;
      const a = rgba[i + 3] ?? 255;

      if (borderStats) {
        const isLeftCol = x === 0;
        const isRightCol = x === width - 1;
        const isCorner = (isTopRow || isBottomRow) && (isLeftCol || isRightCol);
        const topBottomHits = (isTopRow ? 1 : 0) + (isBottomRow ? 1 : 0);
        const leftRightHits = (isLeftCol ? 1 : 0) + (isRightCol ? 1 : 0);
        const borderMult =
          (x % stepX === 0 ? topBottomHits : 0) + (isYBorderSample ? leftRightHits : 0);

        if (isCorner || borderMult > 0) {
          const r = rgba[i]!;
          const g = rgba[i + 1]!;
          const b = rgba[i + 2]!;
          const isOpaque200 = a >= 200;

          if (isCorner) {
            const cornerWeight = (isTopRow && isBottomRow ? 2 : 1) * (isLeftCol && isRightCol ? 2 : 1);
            if (isOpaque200) borderStats.opaqueCorners += cornerWeight;
          }
          if (borderMult > 0) {
            borderStats.borderSamples += borderMult;
            if (isOpaque200) {
              borderStats.opaqueBorder += borderMult;
              const lum = relativeLuminance(r, g, b);
              for (let k = 0; k < borderMult; k++) {
                borderStats.borderR.push(r);
                borderStats.borderG.push(g);
                borderStats.borderB.push(b);
                borderStats.borderLums.push(lum);
              }
            }
          }

          if (a < 128) continue;
          totalEligible++;
          const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
          const existing = bins.get(key);
          if (existing) {
            existing.sumR += r;
            existing.sumG += g;
            existing.sumB += b;
            existing.count++;
          } else {
            bins.set(key, { sumR: r, sumG: g, sumB: b, count: 1 });
          }
          continue;
        }
      }

      if (a < 128) continue;
      totalEligible++;
      const r = rgba[i]!;
      const g = rgba[i + 1]!;
      const b = rgba[i + 2]!;
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      const existing = bins.get(key);
      if (existing) {
        existing.sumR += r;
        existing.sumG += g;
        existing.sumB += b;
        existing.count++;
      } else {
        bins.set(key, { sumR: r, sumG: g, sumB: b, count: 1 });
      }
    }
  }

  return {
    grid,
    bins,
    totalEligible,
    fullImageBackdrop: borderStats ? finalizeBackdropStats(borderStats) : undefined,
  };
}

function clusterColorBinsToPalette(
  bins: Map<number, ColorBin>,
  totalEligible: number,
  maxColors: number,
  solidBg: { hasSolidBackdrop: boolean; bgRgb: [number, number, number]; bgLum: number } | null,
): PaletteColorEntry[] {
  const binList = Array.from(bins.entries())
    .map(([key, b]) => ({
      key,
      rgb: [
        Math.round(b.sumR / b.count),
        Math.round(b.sumG / b.count),
        Math.round(b.sumB / b.count),
      ] as [number, number, number],
      count: b.count,
    }))
    .sort((a, b) => b.count - a.count || a.key - b.key);

  const clusters: ColorCluster[] = [];
  for (const bin of binList) {
    let target: ColorCluster | undefined;
    let bestDist = Infinity;
    for (const c of clusters) {
      const d = weightedRgbDistance(bin.rgb, c.rgb);
      if (d <= 56 && d < bestDist) {
        bestDist = d;
        target = c;
      }
    }
    if (target) {
      target.count += bin.count;
    } else {
      clusters.push({
        rgb: bin.rgb,
        hex: rgbToHexUpper(bin.rgb[0], bin.rgb[1], bin.rgb[2]),
        count: bin.count,
      });
    }
  }

  // Only exclude solid corner backdrop when distinct foreground ink also exists
  let filtered = clusters;
  if (solidBg && clusters.length > 1) {
    const nonBg = clusters.filter(
      (c) => weightedRgbDistance(c.rgb, solidBg.bgRgb) > 48 && c.count / totalEligible >= 0.003,
    );
    if (nonBg.length > 0 && nonBg.some((c) => c.count / totalEligible >= 0.01)) {
      filtered = nonBg;
    }
  }

  filtered.sort((a, b) => b.count - a.count || a.hex.localeCompare(b.hex));
  return filtered.slice(0, maxColors).map((c, idx) => ({
    name: `color-${String(idx + 1).padStart(2, "0")}`,
    hex: c.hex,
    rgb: c.rgb,
    coverage: Number((c.count / totalEligible).toFixed(4)),
  }));
}

/**
 * Deterministic grid sampling (`<= 65,536` combined grid + border pixel budget, `D09`, `A08`)
 * and stable sRGB clustering. Coverage denominator is ALL eligible sampled pixels (`alpha >= 128`)
 * before background exclusion.
 */
export function extractPaletteFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxColors: number = DEFAULT_PALETTE_MAX_COLORS,
): { colors: PaletteColorEntry[]; warnings: string[] } {
  const { bins, totalEligible, fullImageBackdrop } = collectSampledBinsAndBackdrop(
    rgba,
    width,
    height,
    true,
  );

  if (totalEligible === 0) {
    return {
      colors: [],
      warnings: ["Input image contains no visible opaque pixels; extracted palette is empty."],
    };
  }

  const solidBg =
    fullImageBackdrop !== undefined
      ? fullImageBackdrop
      : bins.size > 1
        ? detectSolidCanvasBackground(rgba, width, height)
        : null;

  return {
    colors: clusterColorBinsToPalette(bins, totalEligible, maxColors, solidBg),
    warnings: [],
  };
}

/**
 * Compute exact `transparentFraction` (`alpha < 16`, clamped `< 1` if any visible pixel exists)
 * and bounded `inkPolarity` (`<= 65,536` color/backdrop sampling budget, `D10`, `A04`, `A08`).
 */
export function analyzeTransparencyAndPolarity(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  hasAlphaChannel: boolean,
): { transparentFraction: number; inkPolarity: InkPolarity } {
  const totalPixels = width * height;
  let transparentCount = 0;
  if (hasAlphaChannel) {
    for (let p = 0; p < totalPixels; p++) {
      if ((rgba[p * 4 + 3] ?? 255) < 16) transparentCount++;
    }
  }
  let transparentFraction = hasAlphaChannel
    ? Number((transparentCount / totalPixels).toFixed(4))
    : 0;
  if (hasAlphaChannel && transparentCount < totalPixels && transparentFraction >= 1) {
    transparentFraction = 0.9999;
  }

  if (hasAlphaChannel && transparentCount === totalPixels) {
    return { transparentFraction, inkPolarity: "empty-transparent" };
  }

  const { bins, totalEligible, fullImageBackdrop } = collectSampledBinsAndBackdrop(
    rgba,
    width,
    height,
    true,
  );
  const solidBg =
    fullImageBackdrop !== undefined
      ? fullImageBackdrop
      : detectSolidCanvasBackground(rgba, width, height);

  if (solidBg) {
    let fgCount = 0;
    let fgDark = 0;
    let fgLight = 0;
    const fgBuckets = new Set<number>();

    // Classify directly from already-collected color bins without re-reading `rgba` pixels (`A08`)
    for (const bin of bins.values()) {
      const r = Math.round(bin.sumR / bin.count);
      const g = Math.round(bin.sumG / bin.count);
      const b = Math.round(bin.sumB / bin.count);
      if (weightedRgbDistance([r, g, b], solidBg.bgRgb) <= 44) continue;
      fgCount += bin.count;
      const lum = relativeLuminance(r, g, b);
      if (lum < 0.52) fgDark += bin.count;
      else fgLight += bin.count;
      fgBuckets.add(((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5));
    }

    if (fgCount === 0) {
      return { transparentFraction, inkPolarity: "unknown" };
    }
    if (solidBg.bgLum >= 0.7 && fgDark / fgCount >= 0.75) {
      return { transparentFraction, inkPolarity: "dark-on-light" };
    }
    if (solidBg.bgLum <= 0.3 && fgLight / fgCount >= 0.75) {
      return { transparentFraction, inkPolarity: "light-on-dark" };
    }
    if (fgBuckets.size <= 2) {
      return { transparentFraction, inkPolarity: "monochrome" };
    }
    return { transparentFraction, inkPolarity: "mixed" };
  }

  // No determinable solid backdrop: reuse already-collected bins (0 redundant pixel scans)
  if (totalEligible === 0) {
    return { transparentFraction, inkPolarity: "unknown" };
  }
  const colors = clusterColorBinsToPalette(bins, totalEligible, 6, null);
  if (colors.length === 0) {
    return { transparentFraction, inkPolarity: "unknown" };
  }
  const topCoverage = colors[0]!.coverage;
  if (colors.length === 1 || topCoverage >= 0.85) {
    return { transparentFraction, inkPolarity: "monochrome" };
  }
  if (colors.length >= 2) {
    return { transparentFraction, inkPolarity: "mixed" };
  }
  return { transparentFraction, inkPolarity: "unknown" };
}

export async function extractPaletteFromRasterBuffer(
  inputBuffer: Buffer,
  maxColors: number = DEFAULT_PALETTE_MAX_COLORS,
): Promise<{ colors: PaletteColorEntry[]; warnings: string[] }> {
  const { data, info } = await sharp(inputBuffer, {
    failOn: "error",
    limitInputPixels: MAX_LOCAL_INPUT_PIXELS,
  })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const rgba = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
  return extractPaletteFromRgba(rgba, info.width, info.height, maxColors);
}

export function formatPaletteCss(colors: readonly PaletteColorEntry[]): string {
  const lines = [":root {"];
  for (const c of colors) {
    lines.push(`  --logo-${c.name}: ${c.hex};`);
  }
  lines.push("}");
  return lines.join("\n") + "\n";
}
