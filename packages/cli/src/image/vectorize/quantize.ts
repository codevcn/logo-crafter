import sharp from "sharp";
import { AppError } from "../../errors/codes.js";
import { rgbToHexUpper } from "../palette/extract-palette.js";

export interface QuantizedVectorInput {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  hasTransparent: boolean;
  hadPartialAlpha: boolean;
  palette: Array<[number, number, number]>;
}

/**
 * Select a chroma-key RGB guaranteed to have maximum Manhattan distance from all
 * occupied opaque 15-bit color buckets (`R35`), preventing accidental foreground erasure.
 */
export function pickSafeChromaKey(
  rgba: Uint8ClampedArray,
  totalPixels: number,
): [number, number, number] {
  const occupied = new Uint8Array(32_768);
  const bucketList: Array<[number, number, number]> = [];

  for (let p = 0; p < totalPixels; p++) {
    const i = p * 4;
    if ((rgba[i + 3] ?? 0) < 16) continue;
    const r = rgba[i]!;
    const g = rgba[i + 1]!;
    const b = rgba[i + 2]!;
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    if (!occupied[key]) {
      occupied[key] = 1;
      bucketList.push([r, g, b]);
    }
  }

  const candidates: Array<[number, number, number]> = [
    [255, 0, 255],
    [0, 255, 0],
    [0, 255, 255],
    [255, 128, 0],
    [255, 255, 0],
    [255, 0, 0],
    [0, 0, 255],
    [1, 254, 1],
    [254, 1, 254],
  ];
  for (let r = 0; r <= 255; r += 51) {
    for (let g = 0; g <= 255; g += 51) {
      for (let b = 0; b <= 255; b += 51) {
        candidates.push([r, g, b]);
      }
    }
  }

  let best = candidates[0]!;
  let bestScore = -1;

  for (const cand of candidates) {
    let minDist = Infinity;
    for (const fg of bucketList) {
      const dist =
        Math.abs(fg[0] - cand[0]) +
        Math.abs(fg[1] - cand[1]) +
        Math.abs(fg[2] - cand[2]);
      if (dist < minDist) {
        minDist = dist;
        if (minDist <= bestScore) break;
      }
    }
    if (minDist > bestScore) {
      bestScore = minDist;
      best = cand;
    }
  }

  return best;
}

/**
 * Quantize opaque pixels deterministically to at most `maxColors` centroids (`D11`) while
 * binarizing alpha cleanly (`< 128 -> 0`, `>= 128 -> 255`) and keeping exact flat colors unchanged
 * whenever unique foreground colors are already `<= maxColors`.
 */
export async function prepareQuantizedRasterForVectorization(
  inputPngOrRaster: Buffer,
  maxPixels: number,
  maxColors: number,
): Promise<QuantizedVectorInput> {
  const { data, info } = await sharp(inputPngOrRaster, {
    failOn: "error",
    limitInputPixels: maxPixels,
  })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const totalPixels = width * height;
  const out = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);

  let opaqueCount = 0;
  let partialAlphaCount = 0;
  const exactMap = new Map<number, number>();
  let exceedsExact = false;

  for (let p = 0; p < totalPixels; p++) {
    const i = p * 4;
    const a = out[i + 3]!;
    if (a >= 16 && a <= 239) {
      partialAlphaCount++;
    }
    if (a < 128) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
    } else {
      out[i + 3] = 255;
      opaqueCount++;
      if (!exceedsExact) {
        const rgbInt = (out[i]! << 16) | (out[i + 1]! << 8) | out[i + 2]!;
        if (!exactMap.has(rgbInt)) {
          if (exactMap.size >= maxColors) {
            exceedsExact = true;
          } else {
            exactMap.set(rgbInt, 1);
          }
        }
      }
    }
  }

  if (opaqueCount === 0) {
    throw new AppError(
      "INVALID_INPUT",
      "Cannot vectorize an image with zero visible foreground pixels.",
    );
  }

  const hasTransparent = opaqueCount < totalPixels;
  const hadPartialAlpha = partialAlphaCount / totalPixels >= 0.01;

  if (!exceedsExact) {
    const palette = Array.from(exactMap.keys())
      .sort((a, b) => a - b)
      .map((k): [number, number, number] => [(k >> 16) & 0xff, (k >> 8) & 0xff, k & 0xff]);
    return { rgba: out, width, height, hasTransparent, hadPartialAlpha, palette };
  }

  // Deterministic median-cut quantization across opaque pixels to <= maxColors exact centroids
  const bucketCounts = new Map<number, { sumR: number; sumG: number; sumB: number; count: number }>();
  for (let p = 0; p < totalPixels; p++) {
    const i = p * 4;
    if (out[i + 3] === 0) continue;
    const r = out[i]!;
    const g = out[i + 1]!;
    const b = out[i + 2]!;
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const entry = bucketCounts.get(key);
    if (entry) {
      entry.sumR += r;
      entry.sumG += g;
      entry.sumB += b;
      entry.count++;
    } else {
      bucketCounts.set(key, { sumR: r, sumG: g, sumB: b, count: 1 });
    }
  }

  interface Bucket {
    r: number;
    g: number;
    b: number;
    count: number;
  }

  const initialBuckets: Bucket[] = Array.from(bucketCounts.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => ({
      r: Math.round(v.sumR / v.count),
      g: Math.round(v.sumG / v.count),
      b: Math.round(v.sumB / v.count),
      count: v.count,
    }));

  const boxes: Bucket[][] = [initialBuckets];

  const boxRange = (box: Bucket[]): { channel: "r" | "g" | "b"; span: number; weight: number } => {
    let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0, weight = 0;
    for (const px of box) {
      if (px.r < minR) minR = px.r;
      if (px.r > maxR) maxR = px.r;
      if (px.g < minG) minG = px.g;
      if (px.g > maxG) maxG = px.g;
      if (px.b < minB) minB = px.b;
      if (px.b > maxB) maxB = px.b;
      weight += px.count;
    }
    const sr = maxR - minR;
    const sg = maxG - minG;
    const sb = maxB - minB;
    if (sg >= sr && sg >= sb) return { channel: "g", span: sg, weight };
    if (sr >= sg && sr >= sb) return { channel: "r", span: sr, weight };
    return { channel: "b", span: sb, weight };
  };

  while (boxes.length < maxColors) {
    let bestIdx = -1;
    let bestScore = -1;
    let bestChannel: "r" | "g" | "b" = "r";

    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i]!;
      if (box.length < 2) continue;
      const infoBox = boxRange(box);
      const score = infoBox.span * Math.log2(infoBox.weight + 1);
      if (infoBox.span > 0 && score > bestScore) {
        bestScore = score;
        bestIdx = i;
        bestChannel = infoBox.channel;
      }
    }

    if (bestIdx === -1) break;
    const target = boxes.splice(bestIdx, 1)[0]!;
    target.sort((a, b) => a[bestChannel] - b[bestChannel] || a.r - b.r || a.g - b.g || a.b - b.b);
    let totalW = 0;
    for (const px of target) totalW += px.count;
    const halfW = totalW / 2;
    let acc = 0;
    let split = 1;
    for (let i = 0; i < target.length - 1; i++) {
      acc += target[i]!.count;
      if (acc >= halfW) {
        split = Math.max(1, i + 1);
        break;
      }
    }
    boxes.push(target.slice(0, split), target.slice(split));
  }

  const palette: Array<[number, number, number]> = boxes
    .map((box) => {
      let sr = 0, sg = 0, sb = 0, sc = 0;
      for (const px of box) {
        sr += px.r * px.count;
        sg += px.g * px.count;
        sb += px.b * px.count;
        sc += px.count;
      }
      return [Math.round(sr / sc), Math.round(sg / sc), Math.round(sb / sc)] as [
        number,
        number,
        number,
      ];
    })
    .sort((a, b) => rgbToHexUpper(a[0], a[1], a[2]).localeCompare(rgbToHexUpper(b[0], b[1], b[2])));

  // Map every opaque pixel deterministically to its nearest centroid
  const nearestCache = new Map<number, [number, number, number]>();
  for (let p = 0; p < totalPixels; p++) {
    const i = p * 4;
    if (out[i + 3] === 0) continue;
    const r = out[i]!;
    const g = out[i + 1]!;
    const b = out[i + 2]!;
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let mapped = nearestCache.get(key);
    if (!mapped) {
      let bestDist = Infinity;
      mapped = palette[0]!;
      for (const c of palette) {
        const dr = r - c[0];
        const dg = g - c[1];
        const db = b - c[2];
        const d2 = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
        if (d2 < bestDist) {
          bestDist = d2;
          mapped = c;
        }
      }
      nearestCache.set(key, mapped);
    }
    out[i] = mapped[0];
    out[i + 1] = mapped[1];
    out[i + 2] = mapped[2];
  }

  return { rgba: out, width, height, hasTransparent, hadPartialAlpha, palette };
}
