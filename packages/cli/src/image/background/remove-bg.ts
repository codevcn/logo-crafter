import sharp from "sharp";
import { AppError } from "../../errors/codes.js";
import {
  DEFAULT_REMOVE_BG_FEATHER_RINGS,
  DEFAULT_REMOVE_BG_TOLERANCE,
  MAX_LOCAL_INPUT_PIXELS,
  MAX_LOCAL_PNG_OUTPUT_BYTES,
} from "../../schemas/constants.js";

export type RemoveBgSkipReason =
  | "ALREADY_TRANSPARENT"
  | "NO_SOLID_CORNER"
  | "LOW_CONTRAST"
  | "EMPTY_TRANSPARENT";

export interface RemoveBgOptions {
  tolerance?: number;
  featherRings?: number;
  clearPockets?: boolean;
}

export interface RemoveBgResult {
  pngBuffer: Buffer;
  width: number;
  height: number;
  byteSize: number;
  processingApplied: boolean;
  skipReason: RemoveBgSkipReason | null;
  referenceBg: [number, number, number] | null;
  adaptiveTolerance: number;
  transparentFractionBefore: number;
  transparentFractionAfter: number;
  clearedPixels: number;
  pocketsClearedCount: number;
  warnings: string[];
}

async function encodeRawRgbaToPng(
  rgba: Buffer | Uint8ClampedArray,
  width: number,
  height: number,
): Promise<Buffer> {
  const buf = Buffer.isBuffer(rgba)
    ? rgba
    : Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  const out = await sharp(buf, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
  if (out.length > MAX_LOCAL_PNG_OUTPUT_BYTES) {
    throw new AppError(
      "INVALID_INPUT",
      `Normalized output PNG (${out.length} bytes) exceeds ${MAX_LOCAL_PNG_OUTPUT_BYTES} bytes.`,
    );
  }
  return out;
}

/**
 * Deterministic edge flood-fill background removal with adaptive border spread tolerance,
 * monotonic alpha preservation, opt-in enclosed pocket cleanup (`--clear-pockets`),
 * soft boundary feathering, and truthful skip reporting (`D06`).
 */
export async function removeBackgroundDeterministic(
  inputBuffer: Buffer,
  options: RemoveBgOptions = {},
): Promise<RemoveBgResult> {
  const baseTol = options.tolerance ?? DEFAULT_REMOVE_BG_TOLERANCE;
  const featherRings = options.featherRings ?? DEFAULT_REMOVE_BG_FEATHER_RINGS;
  const clearPockets = options.clearPockets ?? false;

  const { data, info } = await sharp(inputBuffer, {
    failOn: "error",
    limitInputPixels: MAX_LOCAL_INPUT_PIXELS,
  })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const totalPixels = w * h;
  const origRgba = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
  const d = new Uint8ClampedArray(origRgba);

  let preTransparent = 0;
  for (let p = 0; p < totalPixels; p++) {
    if ((origRgba[p * 4 + 3] ?? 255) < 16) preTransparent++;
  }
  const transparentFractionBefore = Number((preTransparent / totalPixels).toFixed(4));

  const buildSkippedResult = async (
    skipReason: RemoveBgSkipReason,
    warning: string,
  ): Promise<RemoveBgResult> => {
    const outPng = await encodeRawRgbaToPng(origRgba, w, h);
    return {
      pngBuffer: outPng,
      width: w,
      height: h,
      byteSize: outPng.length,
      processingApplied: false,
      skipReason,
      referenceBg: null,
      adaptiveTolerance: 0,
      transparentFractionBefore,
      transparentFractionAfter: transparentFractionBefore,
      clearedPixels: 0,
      pocketsClearedCount: 0,
      warnings: [warning],
    };
  };

  if (preTransparent === totalPixels) {
    return buildSkippedResult(
      "EMPTY_TRANSPARENT",
      "Input image is completely transparent; background removal skipped.",
    );
  }

  if (preTransparent / totalPixels > 0.5) {
    return buildSkippedResult(
      "ALREADY_TRANSPARENT",
      "Input image already has substantial transparency (>50%); background removal skipped.",
    );
  }

  const cornerIndices = [0, w - 1, (h - 1) * w, totalPixels - 1];
  const solidCornerRgb: Array<[number, number, number]> = [];
  for (const p of cornerIndices) {
    const idx = p * 4;
    if ((origRgba[idx + 3] ?? 0) >= 200) {
      solidCornerRgb.push([origRgba[idx]!, origRgba[idx + 1]!, origRgba[idx + 2]!]);
    }
  }

  if (solidCornerRgb.length === 0) {
    return buildSkippedResult(
      "NO_SOLID_CORNER",
      "Background could not be identified reliably (no solid corner pixels found).",
    );
  }

  let maxCornerSpread = 0;
  for (let i = 0; i < solidCornerRgb.length; i++) {
    for (let j = i + 1; j < solidCornerRgb.length; j++) {
      const a = solidCornerRgb[i]!;
      const b = solidCornerRgb[j]!;
      const spread = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
      if (spread > maxCornerSpread) maxCornerSpread = spread;
    }
  }
  if (maxCornerSpread > 180) {
    return buildSkippedResult(
      "NO_SOLID_CORNER",
      "Background could not be identified reliably (inconsistent corner colors).",
    );
  }

  let br = 0;
  let bg = 0;
  let bb = 0;
  for (const [r, g, b] of solidCornerRgb) {
    br += r;
    bg += g;
    bb += b;
  }
  br /= solidCornerRgb.length;
  bg /= solidCornerRgb.length;
  bb /= solidCornerRgb.length;

  const dist = (p: number): number => {
    const i = p * 4;
    return Math.abs(d[i]! - br) + Math.abs(d[i + 1]! - bg) + Math.abs(d[i + 2]! - bb);
  };

  const borderDists: number[] = [];
  for (let x = 0; x < w; x += 2) {
    if (origRgba[x * 4 + 3]! >= 200) borderDists.push(dist(x));
    const bot = (h - 1) * w + x;
    if (origRgba[bot * 4 + 3]! >= 200) borderDists.push(dist(bot));
  }
  for (let y = 0; y < h; y += 2) {
    const left = y * w;
    const right = y * w + w - 1;
    if (origRgba[left * 4 + 3]! >= 200) borderDists.push(dist(left));
    if (origRgba[right * 4 + 3]! >= 200) borderDists.push(dist(right));
  }
  borderDists.sort((a, b) => a - b);
  const p95 = borderDists.length > 0 ? borderDists[Math.floor(borderDists.length * 0.95)]! : 0;

  const minFloor = Math.min(18, baseTol * 0.6);
  const tol = Math.min(Math.max(baseTol * 1.5, p95 * 1.4 + minFloor), 168);
  const tolSoft = tol * 2.1;

  const visited = new Uint8Array(totalPixels);
  const bgMask = new Uint8Array(totalPixels);
  const stack = new Int32Array(totalPixels);
  let sp = 0;
  let clearedPixels = 0;

  const trySeed = (p: number) => {
    if (visited[p]) return;
    if (d[p * 4 + 3]! < 16 || dist(p) < tol) {
      visited[p] = 1;
      stack[sp++] = p;
    }
  };

  for (let x = 0; x < w; x++) {
    trySeed(x);
    trySeed((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    trySeed(y * w);
    trySeed(y * w + w - 1);
  }

  while (sp > 0) {
    const p = stack[--sp]!;
    if (d[p * 4 + 3]! !== 0) {
      d[p * 4 + 3] = 0;
      clearedPixels++;
    }
    bgMask[p] = 1;
    const x = p % w;
    const y = (p - x) / w;
    if (x > 0) trySeed(p - 1);
    if (x < w - 1) trySeed(p + 1);
    if (y > 0) trySeed(p - w);
    if (y < h - 1) trySeed(p + w);
  }

  // Opt-in enclosed pocket cleanup ONLY when clearPockets === true (D06)
  let pocketsClearedCount = 0;
  if (clearPockets) {
    const speckMax = Math.max(64, Math.round(totalPixels * 0.0002));
    const meanTol = tol * 1.3;
    const areaCap = Math.round(totalPixels * 0.2);
    const comp = new Uint8Array(totalPixels);
    const members = new Int32Array(totalPixels);

    for (let start = 0; start < totalPixels; start++) {
      if (comp[start] || d[start * 4 + 3] === 0 || dist(start) >= tolSoft) {
        continue;
      }
      let count = 0;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sp2 = 0;
      stack[sp2++] = start;
      comp[start] = 1;

      while (sp2 > 0) {
        const p = stack[--sp2]!;
        members[count++] = p;
        sumR += d[p * 4]!;
        sumG += d[p * 4 + 1]!;
        sumB += d[p * 4 + 2]!;
        const x = p % w;
        const y = (p - x) / w;
        const neighbors = [
          x > 0 ? p - 1 : -1,
          x < w - 1 ? p + 1 : -1,
          y > 0 ? p - w : -1,
          y < h - 1 ? p + w : -1,
        ];
        for (const q of neighbors) {
          if (q < 0 || comp[q] || d[q * 4 + 3] === 0) continue;
          if (dist(q) >= tolSoft) continue;
          comp[q] = 1;
          stack[sp2++] = q;
        }
      }

      const meanDist =
        Math.abs(sumR / count - br) +
        Math.abs(sumG / count - bg) +
        Math.abs(sumB / count - bb);
      if (count <= speckMax || (meanDist < meanTol && count < areaCap)) {
        pocketsClearedCount++;
        for (let i = 0; i < count; i++) {
          const idx = members[i]!;
          d[idx * 4 + 3] = 0;
          bgMask[idx] = 1;
          clearedPixels++;
        }
      }
    }
  }

  // Soft anti-aliased edge feathering strictly around cleared background mask + monotonic alpha
  for (let ring = 0; ring < featherRings; ring++) {
    const faded: number[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (d[p * 4 + 3] === 0 || bgMask[p] !== 0) continue;
        const touchesBgMask =
          (x > 0 && bgMask[p - 1] !== 0) ||
          (x < w - 1 && bgMask[p + 1] !== 0) ||
          (y > 0 && bgMask[p - w] !== 0) ||
          (y < h - 1 && bgMask[p + w] !== 0);
        if (!touchesBgMask) continue;

        const dd = dist(p);
        if (dd < tolSoft) {
          const k = (dd - tol) / Math.max(1, tolSoft - tol);
          const scale = Math.max(ring === 0 ? 0 : 0.35, Math.min(1, k));
          const nextAlpha = Math.round(d[p * 4 + 3]! * scale);
          // Enforce monotonic alpha: never make any pixel more opaque than original
          d[p * 4 + 3] = Math.min(origRgba[p * 4 + 3]!, nextAlpha);
          faded.push(p);
        }
      }
    }
    for (const p of faded) bgMask[p] = 2;
    if (faded.length === 0) break;
  }

  let postClear = 0;
  for (let p = 0; p < totalPixels; p++) {
    // Safety clamp on every pixel's alpha
    if (d[p * 4 + 3]! > origRgba[p * 4 + 3]!) {
      d[p * 4 + 3] = origRgba[p * 4 + 3]!;
    }
    if (d[p * 4 + 3]! < 16) postClear++;
  }
  const postOpaque = totalPixels - postClear;

  if (clearedPixels === 0 || postOpaque / totalPixels < 0.005) {
    return buildSkippedResult(
      "LOW_CONTRAST",
      "Background contrast against foreground is too low or edges prevent safe isolation; background removal skipped.",
    );
  }

  const outPng = await encodeRawRgbaToPng(d, w, h);
  return {
    pngBuffer: outPng,
    width: w,
    height: h,
    byteSize: outPng.length,
    processingApplied: true,
    skipReason: null,
    referenceBg: [Math.round(br), Math.round(bg), Math.round(bb)],
    adaptiveTolerance: Number(tol.toFixed(2)),
    transparentFractionBefore,
    transparentFractionAfter: Number((postClear / totalPixels).toFixed(4)),
    clearedPixels,
    pocketsClearedCount,
    warnings: [],
  };
}
