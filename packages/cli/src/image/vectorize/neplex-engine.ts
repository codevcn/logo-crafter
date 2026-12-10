import sharp from "sharp";
import { AppError } from "../../errors/codes.js";
import type { QuantizedVectorInput } from "./quantize.js";

/**
 * Trace pre-quantized RGBA pixels to SVG using `@neplex/vectorizer` (`MIT`, VTracer Rust binding).
 * Fails cleanly with `INTERNAL_ERROR` if the native module cannot load on the current platform;
 * never falls back silently to `imagetracer`.
 */
export async function runNeplexEngine(quantized: QuantizedVectorInput): Promise<string> {
  let mod: typeof import("@neplex/vectorizer");
  try {
    mod = await import("@neplex/vectorizer");
  } catch {
    throw new AppError(
      "INTERNAL_ERROR",
      "Requested vectorization engine 'neplex' could not be loaded on this platform.",
    );
  }

  const { vectorize, ColorMode, Hierarchical, PathSimplifyMode } = mod;
  const rawBuf = Buffer.from(
    quantized.rgba.buffer,
    quantized.rgba.byteOffset,
    quantized.rgba.byteLength,
  );
  const pngBuf = await sharp(rawBuf, {
    raw: { width: quantized.width, height: quantized.height, channels: 4 },
  })
    .png()
    .toBuffer();

  return await vectorize(pngBuf, {
    colorMode: ColorMode.Color,
    colorPrecision: 8,
    filterSpeckle: 4,
    spliceThreshold: 45,
    cornerThreshold: 60,
    hierarchical: Hierarchical.Stacked,
    mode: PathSimplifyMode.Spline,
    layerDifference: 0,
    lengthThreshold: 4,
    maxIterations: 10,
    pathPrecision: 2,
  });
}
