import sharp from "sharp";
import { createRequire } from "node:module";
import {
  vectorize as neplexVectorize,
  ColorMode,
  Hierarchical,
  PathSimplifyMode,
} from "@neplex/vectorizer";

const require = createRequire(import.meta.url);
// imagetracerjs is CommonJS UMD; loading via createRequire works cleanly in Node ESM
const ImageTracer = require("imagetracerjs") as {
  imagedataToSVG: (
    imgd: { width: number; height: number; data: Uint8ClampedArray },
    options?: Record<string, unknown>,
  ) => string;
};

export interface VectorizeMetrics {
  engine: "imagetracerjs" | "neplex-vectorizer";
  svg: string;
  byteLength: number;
  pathCount: number;
  hasViewBox: boolean;
  hasEmbeddedRasterImage: boolean;
  elapsedMs: number;
}

function pickChromaKey(
  d: Uint8ClampedArray,
  w: number,
  h: number,
): [number, number, number] {
  const candidates: Array<[number, number, number]> = [
    [255, 0, 255],
    [0, 255, 0],
    [0, 255, 255],
    [255, 128, 0],
  ];
  let best = candidates[0]!;
  let bestScore = -1;
  for (const cand of candidates) {
    let minDist = Infinity;
    for (let p = 0; p < w * h; p += 7) {
      if ((d[p * 4 + 3] ?? 0) < 24) continue;
      const dist =
        Math.abs(d[p * 4]! - cand[0]) +
        Math.abs(d[p * 4 + 1]! - cand[1]) +
        Math.abs(d[p * 4 + 2]! - cand[2]);
      if (dist < minDist) minDist = dist;
    }
    if (minDist > bestScore) {
      bestScore = minDist;
      best = cand;
    }
  }
  return best;
}

function countSvgMetrics(
  engine: VectorizeMetrics["engine"],
  svg: string,
  elapsedMs: number,
): VectorizeMetrics {
  const pathMatches = svg.match(/<path\b/gi);
  const hasViewBox = /\bviewBox\s*=\s*"[^"]+"/i.test(svg);
  const hasEmbeddedRasterImage =
    /<image\b/i.test(svg) || /data:image\//i.test(svg);
  return {
    engine,
    svg,
    byteLength: Buffer.byteLength(svg, "utf8"),
    pathCount: pathMatches ? pathMatches.length : 0,
    hasViewBox,
    hasEmbeddedRasterImage,
    elapsedMs,
  };
}

function ensureViewBox(svg: string, width: number, height: number): string {
  if (/\bviewBox\s*=/i.test(svg)) {
    return svg.replace(
      /<svg\b([^>]*)>/i,
      (_m, attrs: string) =>
        `<svg${attrs.replace(/\s+(?:width|height)="[^"]*"/gi, "")}>`,
    );
  }
  return svg.replace(
    /<svg\b([^>]*)>/i,
    (_m, attrs: string) =>
      `<svg${attrs.replace(/\s+(?:width|height)="[^"]*"/gi, "")} viewBox="0 0 ${width} ${height}">`,
  );
}

export async function vectorizeWithImageTracer(
  input: Buffer | string,
  opts: { stripTransparentKey?: boolean } = {},
): Promise<VectorizeMetrics> {
  const start = Date.now();
  const { data, info } = await sharp(input)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const rgba = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);

  // Clone buffer so we can composite transparent pixels onto a safe chroma key
  const buf = new Uint8ClampedArray(rgba);
  let key: [number, number, number] | null = null;

  if (opts.stripTransparentKey ?? true) {
    let transparentCount = 0;
    for (let i = 3; i < buf.length; i += 4) {
      if (buf[i]! < 16) transparentCount++;
    }
    if (transparentCount / (w * h) > 0.05) {
      key = pickChromaKey(buf, w, h);
      for (let i = 0; i < buf.length; i += 4) {
        if (buf[i + 3]! < 140) {
          buf[i] = key[0];
          buf[i + 1] = key[1];
          buf[i + 2] = key[2];
          buf[i + 3] = 255;
        } else {
          buf[i + 3] = 255;
        }
      }
    }
  }

  let svg = ImageTracer.imagedataToSVG(
    { width: w, height: h, data: buf },
    {
      numberofcolors: 10,
      colorquantcycles: 3,
      mincolorratio: 0,
      pathomit: 24,
      ltres: 1,
      qtres: 1,
      strokewidth: 0,
      linefilter: true,
      roundcoords: 2,
      blurradius: 2,
      blurdelta: 20,
      viewbox: true,
    },
  );

  if (key) {
    const [kr, kg, kb] = key;
    svg = svg.replace(/<path\b[^>]*\/>/gi, (tag) => {
      const m = tag.match(/fill="rgb\((\d+),\s*(\d+),\s*(\d+)\)"/i);
      if (!m) return tag;
      const dist =
        Math.abs(Number(m[1]) - kr) +
        Math.abs(Number(m[2]) - kg) +
        Math.abs(Number(m[3]) - kb);
      return dist < 96 ? "" : tag;
    });
  }

  svg = ensureViewBox(svg, w, h);
  return countSvgMetrics("imagetracerjs", svg, Date.now() - start);
}

export async function vectorizeWithNeplex(
  input: Buffer | string,
): Promise<VectorizeMetrics> {
  const start = Date.now();
  const pngBuf = await sharp(input).png().toBuffer({ resolveWithObject: true });
  const rawSvg = await neplexVectorize(pngBuf.data, {
    colorMode: ColorMode.Color,
    colorPrecision: 6,
    filterSpeckle: 4,
    spliceThreshold: 45,
    cornerThreshold: 60,
    hierarchical: Hierarchical.Stacked,
    mode: PathSimplifyMode.Spline,
    layerDifference: 16,
    lengthThreshold: 4,
    maxIterations: 10,
    pathPrecision: 2,
  });
  const svg = ensureViewBox(rawSvg, pngBuf.info.width, pngBuf.info.height);
  return countSvgMetrics("neplex-vectorizer", svg, Date.now() - start);
}

export async function verifySvgRenders(
  svg: string,
  sizes: number[] = [64, 512],
): Promise<Array<{ size: number; width: number; height: number; bytes: number }>> {
  const out = [];
  for (const size of sizes) {
    const { data, info } = await sharp(Buffer.from(svg, "utf8"))
      .resize(size, size)
      .png()
      .toBuffer({ resolveWithObject: true });
    out.push({
      size,
      width: info.width,
      height: info.height,
      bytes: data.length,
    });
  }
  return out;
}
