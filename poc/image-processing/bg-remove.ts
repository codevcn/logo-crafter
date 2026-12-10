import sharp from "sharp";

export interface BgRemovalOptions {
  baseTolerance?: number;
  clearEnclosedPockets?: boolean;
  featherRings?: number;
}

export interface BgRemovalResult {
  buffer: Buffer;
  width: number;
  height: number;
  skippedAlreadyTransparent: boolean;
  noSolidCorner: boolean;
  referenceBg: [number, number, number] | null;
  adaptiveTolerance: number;
  transparentFraction: number;
  clearedPixels: number;
  pocketsClearedCount: number;
}

export async function removeBackgroundEdgeFloodFill(
  input: Buffer | string,
  options: BgRemovalOptions = {},
): Promise<BgRemovalResult> {
  const baseTol = options.baseTolerance ?? 30;
  const clearPockets = options.clearEnclosedPockets ?? true;
  const featherRings = options.featherRings ?? 2;

  const { data, info } = await sharp(input)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const totalPixels = w * h;
  const d = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);

  // Guard 1: skip if input is already predominantly transparent (>50%)
  let preTransparent = 0;
  for (let p = 0; p < totalPixels; p++) {
    if ((d[p * 4 + 3] ?? 255) < 16) preTransparent++;
  }
  if (preTransparent / totalPixels > 0.5) {
    const outBuf = await sharp(Buffer.from(d), {
      raw: { width: w, height: h, channels: 4 },
    })
      .png()
      .toBuffer();
    return {
      buffer: outBuf,
      width: w,
      height: h,
      skippedAlreadyTransparent: true,
      noSolidCorner: false,
      referenceBg: null,
      adaptiveTolerance: 0,
      transparentFraction: preTransparent / totalPixels,
      clearedPixels: 0,
      pocketsClearedCount: 0,
    };
  }

  // Sample only opaque corners
  const corners = [0, w - 1, (h - 1) * w, totalPixels - 1];
  let br = 0;
  let bg = 0;
  let bb = 0;
  let opaqueCorners = 0;
  for (const p of corners) {
    const idx = p * 4;
    if ((d[idx + 3] ?? 0) < 200) continue;
    br += d[idx]!;
    bg += d[idx + 1]!;
    bb += d[idx + 2]!;
    opaqueCorners++;
  }

  if (opaqueCorners === 0) {
    const outBuf = await sharp(Buffer.from(d), {
      raw: { width: w, height: h, channels: 4 },
    })
      .png()
      .toBuffer();
    return {
      buffer: outBuf,
      width: w,
      height: h,
      skippedAlreadyTransparent: false,
      noSolidCorner: true,
      referenceBg: null,
      adaptiveTolerance: 0,
      transparentFraction: preTransparent / totalPixels,
      clearedPixels: 0,
      pocketsClearedCount: 0,
    };
  }

  br /= opaqueCorners;
  bg /= opaqueCorners;
  bb /= opaqueCorners;

  const dist = (p: number): number => {
    const i = p * 4;
    return (
      Math.abs(d[i]! - br) +
      Math.abs(d[i + 1]! - bg) +
      Math.abs(d[i + 2]! - bb)
    );
  };

  // Measure border spread (95th percentile) to handle JPEG ringing without eating light artwork
  const borderDists: number[] = [];
  for (let x = 0; x < w; x += 2) {
    if (d[x * 4 + 3]! >= 200) borderDists.push(dist(x));
    const bot = (h - 1) * w + x;
    if (d[bot * 4 + 3]! >= 200) borderDists.push(dist(bot));
  }
  for (let y = 0; y < h; y += 2) {
    const left = y * w;
    const right = y * w + w - 1;
    if (d[left * 4 + 3]! >= 200) borderDists.push(dist(left));
    if (d[right * 4 + 3]! >= 200) borderDists.push(dist(right));
  }
  borderDists.sort((a, b) => a - b);
  const p95 = borderDists.length
    ? borderDists[Math.floor(borderDists.length * 0.95)]!
    : 0;
  const tol = Math.min(Math.max(baseTol * 1.5, p95 * 1.4 + 18), 168);
  const tolSoft = tol * 2.1;

  // Iterative 4-neighbor edge flood fill
  const visited = new Uint8Array(totalPixels);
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
    const x = p % w;
    const y = (p - x) / w;
    if (x > 0) trySeed(p - 1);
    if (x < w - 1) trySeed(p + 1);
    if (y > 0) trySeed(p - w);
    if (y < h - 1) trySeed(p + w);
  }

  // Clear enclosed background pockets (e.g. counters in O/A/P) & tiny JPEG specks via region mean color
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
          d[members[i]! * 4 + 3] = 0;
          clearedPixels++;
        }
      }
    }
  }

  // Soft anti-aliased edge feathering across boundary rings
  for (let ring = 0; ring < featherRings; ring++) {
    const faded: number[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (d[p * 4 + 3] === 0 || visited[p] === 2) continue;
        const touchesCleared =
          (x > 0 && (d[(p - 1) * 4 + 3] === 0 || visited[p - 1] === 2)) ||
          (x < w - 1 && (d[(p + 1) * 4 + 3] === 0 || visited[p + 1] === 2)) ||
          (y > 0 && (d[(p - w) * 4 + 3] === 0 || visited[p - w] === 2)) ||
          (y < h - 1 && (d[(p + w) * 4 + 3] === 0 || visited[p + w] === 2));
        if (!touchesCleared) continue;

        const dd = dist(p);
        if (dd < tolSoft) {
          const k = (dd - tol) / Math.max(1, tolSoft - tol);
          const scale = Math.max(ring === 0 ? 0 : 0.35, Math.min(1, k));
          d[p * 4 + 3] = Math.round(d[p * 4 + 3]! * scale);
          faded.push(p);
        }
      }
    }
    for (const p of faded) visited[p] = 2;
    if (faded.length === 0) break;
  }

  let postClear = 0;
  for (let p = 0; p < totalPixels; p++) {
    if (d[p * 4 + 3]! < 16) postClear++;
  }

  const outBuf = await sharp(Buffer.from(d), {
    raw: { width: w, height: h, channels: 4 },
  })
    .png()
    .toBuffer();

  return {
    buffer: outBuf,
    width: w,
    height: h,
    skippedAlreadyTransparent: false,
    noSolidCorner: false,
    referenceBg: [Math.round(br), Math.round(bg), Math.round(bb)],
    adaptiveTolerance: Number(tol.toFixed(2)),
    transparentFraction: Number((postClear / totalPixels).toFixed(4)),
    clearedPixels,
    pocketsClearedCount,
  };
}
