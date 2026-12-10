import { createRequire } from "node:module";
import { pickSafeChromaKey, type QuantizedVectorInput } from "./quantize.js";

const require = createRequire(import.meta.url);
const ImageTracer = require("imagetracerjs") as {
  imagedataToSVG: (
    imgd: { width: number; height: number; data: Uint8ClampedArray },
    options?: Record<string, unknown>,
  ) => string;
};

function rgbDist(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

/**
 * Trace raster pixels to SVG using `imagetracerjs@^1.2.6` (`Unlicense`).
 * Uses maximally-distant chroma key (`R35`) for transparent regions and strips ONLY exact/closest
 * chroma-key paths so foreground colors matching traditional chroma shades cannot be deleted.
 */
export function runImageTracerEngine(
  quantized: QuantizedVectorInput,
  maxColors: number,
): string {
  const { rgba, width, height, hasTransparent, palette } = quantized;
  const traceBuf = new Uint8ClampedArray(rgba);
  let key: [number, number, number] | null = null;

  if (hasTransparent) {
    key = pickSafeChromaKey(traceBuf, width * height);
    for (let i = 0; i < traceBuf.length; i += 4) {
      if (traceBuf[i + 3]! === 0) {
        traceBuf[i] = key[0];
        traceBuf[i + 1] = key[1];
        traceBuf[i + 2] = key[2];
        traceBuf[i + 3] = 255;
      }
    }
  }

  const tracerColors = hasTransparent
    ? Math.min(256, Math.max(palette.length, Math.min(maxColors, palette.length)) + 1)
    : Math.min(maxColors, Math.max(1, palette.length));

  // Explicit deterministic palette prevents color drift on flat logos
  const palSpec = [
    ...palette.slice(0, maxColors).map(([r, g, b]) => ({ r, g, b, a: 255 })),
    ...(key ? [{ r: key[0], g: key[1], b: key[2], a: 255 }] : []),
  ];

  let svg = ImageTracer.imagedataToSVG(
    { width, height, data: traceBuf },
    {
      pal: palSpec,
      numberofcolors: tracerColors,
      colorquantcycles: 1,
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
    const targetKey = key;
    svg = svg.replace(/<path\b[^>]*\/>/gi, (tag) => {
      const dMatch = tag.match(/\bd="([^"]*)"/i);
      if (!dMatch || dMatch[1]!.trim().length === 0) return "";
      const m = tag.match(/fill="rgb\((\d+),\s*(\d+),\s*(\d+)\)"/i);
      if (!m) return tag;
      const fillRgb: [number, number, number] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const distToKey = rgbDist(fillRgb, targetKey);
      let minFgDist = Infinity;
      for (const fg of palette) {
        const df = rgbDist(fillRgb, fg);
        if (df < minFgDist) minFgDist = df;
      }
      return distToKey <= 24 && distToKey < minFgDist ? "" : tag;
    });
  } else {
    svg = svg.replace(/<path\b[^>]*\/>/gi, (tag) => {
      const dMatch = tag.match(/\bd="([^"]*)"/i);
      return !dMatch || dMatch[1]!.trim().length === 0 ? "" : tag;
    });
  }

  return svg;
}
