import sharp from "sharp";
import { AppError } from "../errors/codes.js";
import { removeBackgroundDeterministic } from "../image/background/remove-bg.js";
import { MAX_LOCAL_PNG_OUTPUT_BYTES } from "../schemas/constants.js";

export interface IconRegionExtractionResult {
  croppedPngBuffer: Buffer;
  mode: "standalone-square" | "horizontal-lockup" | "stacked-lockup";
  width: number;
  height: number;
  cropBox: { left: number; top: number; width: number; height: number };
}

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  pixelCount: number;
}

function measureComponents(
  alpha: Uint8Array,
  width: number,
  height: number,
): {
  overall: BBox;
  components: BBox[];
} {
  const visited = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  const components: BBox[] = [];
  let gMinX = width;
  let gMinY = height;
  let gMaxX = -1;
  let gMaxY = -1;
  let totalFg = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (alpha[idx]! < 16 || visited[idx]) continue;

      let sp = 0;
      stack[sp++] = idx;
      visited[idx] = 1;

      let cMinX = x;
      let cMaxX = x;
      let cMinY = y;
      let cMaxY = y;
      let cCount = 0;

      while (sp > 0) {
        const cur = stack[--sp]!;
        const cx = cur % width;
        const cy = (cur / width) | 0;
        cCount++;
        if (cx < cMinX) cMinX = cx;
        if (cx > cMaxX) cMaxX = cx;
        if (cy < cMinY) cMinY = cy;
        if (cy > cMaxY) cMaxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= width) continue;
            const nIdx = ny * width + nx;
            if (!visited[nIdx] && alpha[nIdx]! >= 16) {
              visited[nIdx] = 1;
              stack[sp++] = nIdx;
            }
          }
        }
      }

      if (cCount >= 4) {
        components.push({
          minX: cMinX,
          minY: cMinY,
          maxX: cMaxX,
          maxY: cMaxY,
          pixelCount: cCount,
        });
        totalFg += cCount;
        if (cMinX < gMinX) gMinX = cMinX;
        if (cMaxX > gMaxX) gMaxX = cMaxX;
        if (cMinY < gMinY) gMinY = cMinY;
        if (cMaxY > gMaxY) gMaxY = cMaxY;
      }
    }
  }

  return {
    overall: {
      minX: gMinX,
      minY: gMinY,
      maxX: gMaxX,
      maxY: gMaxY,
      pixelCount: totalFg,
    },
    components,
  };
}

function findWidestZeroRun(
  counts: Int32Array,
  start: number,
  end: number,
): { gapStart: number; gapEnd: number; gapWidth: number } | null {
  let bestStart = -1;
  let bestEnd = -1;
  let bestLen = 0;
  let runStart = -1;

  for (let i = start; i <= end; i++) {
    if (counts[i] === 0) {
      if (runStart < 0) runStart = i;
    } else if (runStart >= 0) {
      const len = i - runStart;
      if (len > bestLen) {
        bestLen = len;
        bestStart = runStart;
        bestEnd = i - 1;
      }
      runStart = -1;
    }
  }

  if (bestStart < 0) return null;
  return { gapStart: bestStart, gapEnd: bestEnd, gapWidth: bestLen };
}

function subBoxFromMask(
  alpha: Uint8Array,
  width: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): BBox | null {
  let bMinX = maxX + 1;
  let bMinY = maxY + 1;
  let bMaxX = -1;
  let bMaxY = -1;
  let count = 0;

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (alpha[y * width + x]! >= 16) {
        count++;
        if (x < bMinX) bMinX = x;
        if (x > bMaxX) bMaxX = x;
        if (y < bMinY) bMinY = y;
        if (y > bMaxY) bMaxY = y;
      }
    }
  }
  if (count === 0) return null;
  return { minX: bMinX, minY: bMinY, maxX: bMaxX, maxY: bMaxY, pixelCount: count };
}

async function cropAlphaSafePng(
  rgba: Buffer,
  width: number,
  height: number,
  box: BBox,
): Promise<IconRegionExtractionResult["cropBox"] & { pngBuffer: Buffer }> {
  const left = Math.max(0, box.minX);
  const top = Math.max(0, box.minY);
  const w = Math.min(width - left, box.maxX - box.minX + 1);
  const h = Math.min(height - top, box.maxY - box.minY + 1);
  const pngBuffer = await sharp(rgba, {
    raw: { width, height, channels: 4 },
  })
    .extract({ left, top, width: w, height: h })
    .png()
    .toBuffer();

  if (pngBuffer.byteLength > MAX_LOCAL_PNG_OUTPUT_BYTES) {
    throw new AppError("INVALID_INPUT", "Extracted icon PNG exceeds maximum local PNG output bytes.");
  }

  return { left, top, width: w, height: h, pngBuffer };
}

/**
 * Conservative opt-in `--icon-only` extraction (`D05`, `R54`).
 * Separates a clear square-proportioned icon from horizontal or stacked lockups,
 * accepts clean single unified square marks, and fails closed with INVALID_INPUT on ambiguous wordmarks/scenes.
 */
export async function extractIconRegionConservative(
  inputPngBuffer: Buffer,
): Promise<IconRegionExtractionResult> {
  // Prepare transparent cutout if input lacks transparent corners
  const rawMeta = await sharp(inputPngBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = rawMeta.info.width;
  const height = rawMeta.info.height;
  let workingPng = inputPngBuffer;
  let workingRgba = rawMeta.data;

  // Check if border/corner already transparent; otherwise run deterministic bg removal in memory
  let transparentBorder = 0;
  const cornerIdx = [
    0,
    width - 1,
    (height - 1) * width,
    height * width - 1,
  ];
  for (const ci of cornerIdx) {
    if (workingRgba[ci * 4 + 3]! < 16) transparentBorder++;
  }
  if (transparentBorder < 2) {
    const bgRemoved = await removeBackgroundDeterministic(inputPngBuffer);
    if (bgRemoved.processingApplied) {
      workingPng = bgRemoved.pngBuffer;
      const decodedCutout = await sharp(workingPng)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      workingRgba = decodedCutout.data;
    }
  }

  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    alpha[i] = workingRgba[i * 4 + 3]!;
  }

  const { overall, components } = measureComponents(alpha, width, height);
  if (overall.pixelCount < 25 || overall.maxX < overall.minX) {
    throw new AppError(
      "INVALID_INPUT",
      "Unable to reliably isolate an icon region: insufficient foreground ink found.",
    );
  }

  const bw = overall.maxX - overall.minX + 1;
  const bh = overall.maxY - overall.minY + 1;
  const aspect = bw / bh;

  // Build horizontal & vertical ink projections inside overall bounds
  const colCounts = new Int32Array(width);
  const rowCounts = new Int32Array(height);
  for (let y = overall.minY; y <= overall.maxY; y++) {
    let rowSum = 0;
    for (let x = overall.minX; x <= overall.maxX; x++) {
      if (alpha[y * width + x]! >= 16) {
        colCounts[x] = (colCounts[x] ?? 0) + 1;
        rowSum++;
      }
    }
    rowCounts[y] = rowSum;
  }

  const xGap = findWidestZeroRun(colCounts, overall.minX, overall.maxX);
  const yGap = findWidestZeroRun(rowCounts, overall.minY, overall.maxY);

  // 1) Stacked lockup check (icon on top, text row on bottom separated by horizontal gutter)
  if (yGap && yGap.gapWidth >= Math.max(4, Math.round(bw * 0.03))) {
    const topBox = subBoxFromMask(
      alpha,
      width,
      overall.minX,
      overall.minY,
      overall.maxX,
      yGap.gapStart - 1,
    );
    const botBox = subBoxFromMask(
      alpha,
      width,
      overall.minX,
      yGap.gapEnd + 1,
      overall.maxX,
      overall.maxY,
    );
    if (topBox && botBox) {
      const topW = topBox.maxX - topBox.minX + 1;
      const topH = topBox.maxY - topBox.minY + 1;
      const botW = botBox.maxX - botBox.minX + 1;
      const botH = botBox.maxY - botBox.minY + 1;
      const topAspect = topW / topH;
      const topFrac = topBox.pixelCount / overall.pixelCount;
      const botComponents = components.filter((c) => c.minY > yGap.gapEnd).length;
      if (
        topFrac >= 0.25 &&
        topFrac <= 0.88 &&
        topAspect >= 0.55 &&
        topAspect <= 1.6 &&
        topH >= botH * 0.9 &&
        (botW > topW * 0.95 || botComponents >= 2)
      ) {
        const cropped = await cropAlphaSafePng(workingRgba, width, height, topBox);
        return {
          croppedPngBuffer: cropped.pngBuffer,
          mode: "stacked-lockup",
          width: cropped.width,
          height: cropped.height,
          cropBox: {
            left: cropped.left,
            top: cropped.top,
            width: cropped.width,
            height: cropped.height,
          },
        };
      }
    }
  }

  // 2) Horizontal lockup check (icon on left, multi-glyph wordmark on right separated by clear widest vertical gap)
  if (xGap && xGap.gapWidth >= Math.max(6, Math.round(bh * 0.08))) {
    const leftBox = subBoxFromMask(
      alpha,
      width,
      overall.minX,
      overall.minY,
      xGap.gapStart - 1,
      overall.maxY,
    );
    const rightBox = subBoxFromMask(
      alpha,
      width,
      xGap.gapEnd + 1,
      overall.minY,
      overall.maxX,
      overall.maxY,
    );
    if (leftBox && rightBox) {
      const leftW = leftBox.maxX - leftBox.minX + 1;
      const leftH = leftBox.maxY - leftBox.minY + 1;
      const rightW = rightBox.maxX - rightBox.minX + 1;
      const rightH = rightBox.maxY - rightBox.minY + 1;
      const leftAspect = leftW / leftH;
      const rightAspect = rightW / rightH;
      const leftFrac = leftBox.pixelCount / overall.pixelCount;
      const rightComps = components.filter((c) => c.minX > xGap.gapEnd);

      // Guard against wordmarks ("ACME"): require either wider trailing glyph group (>=2 comps) OR strong square-vs-wide contrast & clear dominant gutter
      const otherGaps: number[] = [];
      let curStart = -1;
      for (let x = overall.minX; x <= overall.maxX; x++) {
        if (colCounts[x] === 0) {
          if (curStart < 0) curStart = x;
        } else if (curStart >= 0) {
          if (curStart !== xGap.gapStart) {
            otherGaps.push(x - curStart);
          }
          curStart = -1;
        }
      }
      const secondWidestGap = otherGaps.length > 0 ? Math.max(...otherGaps) : 0;
      const gutterDominanceOk = secondWidestGap === 0 || xGap.gapWidth >= secondWidestGap * 1.35;

      if (
        leftFrac >= 0.2 &&
        leftFrac <= 0.85 &&
        leftAspect >= 0.55 &&
        leftAspect <= 1.55 &&
        rightComps.length >= 2 &&
        rightAspect >= 1.15 &&
        leftH >= rightH * 0.9 &&
        gutterDominanceOk
      ) {
        const cropped = await cropAlphaSafePng(workingRgba, width, height, leftBox);
        return {
          croppedPngBuffer: cropped.pngBuffer,
          mode: "horizontal-lockup",
          width: cropped.width,
          height: cropped.height,
          cropBox: {
            left: cropped.left,
            top: cropped.top,
            width: cropped.width,
            height: cropped.height,
          },
        };
      }
    }
  }

  // 3) Standalone square icon (nearly square silhouette, no clear multi-glyph horizontal wordmark)
  if (aspect >= 0.68 && aspect <= 1.45 && components.length <= 4) {
    const significantComps = components.filter((c) => c.pixelCount >= overall.pixelCount * 0.1);
    if (significantComps.length <= 2) {
      const cropped = await cropAlphaSafePng(workingRgba, width, height, overall);
      return {
        croppedPngBuffer: cropped.pngBuffer,
        mode: "standalone-square",
        width: cropped.width,
        height: cropped.height,
        cropBox: {
          left: cropped.left,
          top: cropped.top,
          width: cropped.width,
          height: cropped.height,
        },
      };
    }
  }

  throw new AppError(
    "INVALID_INPUT",
    "Could not reliably separate an isolated icon region from integrated or wordmark artwork.",
  );
}
