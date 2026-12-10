import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { ensureFixturesGenerated } from "../fixtures/generate-fixtures.js";
import { removeBackgroundEdgeFloodFill } from "../image-processing/bg-remove.js";
import {
  vectorizeWithImageTracer,
  vectorizeWithNeplex,
  verifySvgRenders,
} from "../vectorization/vectorize.js";

const FIXTURES_DIR = path.resolve(import.meta.dirname, "../fixtures");

describe("Image processing & SVG vectorization PoC (C9, C10)", () => {
  beforeAll(async () => {
    await ensureFixturesGenerated(FIXTURES_DIR);
  });
  it("C9a: clears exterior white backdrop while clearing enclosed pocket and preserving colored mark", async () => {
    const res = await removeBackgroundEdgeFloodFill(
      path.join(FIXTURES_DIR, "sample-flat-logo.png"),
    );
    expect(res.skippedAlreadyTransparent).toBe(false);
    expect(res.transparentFraction).toBeGreaterThan(0.45);
    expect(res.transparentFraction).toBeLessThan(0.9);

    // Verify blue ring pixel (x=120, y=256) stays opaque while corner (0,0) and inner counter (200,256) are cleared
    const { data, info } = await sharp(res.buffer)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const alphaAt = (x: number, y: number) =>
      data[(y * info.width + x) * 4 + 3]!;
    expect(alphaAt(0, 0)).toBe(0); // outer corner cleared
    expect(alphaAt(120, 256)).toBeGreaterThan(240); // blue ring preserved
    expect(alphaAt(200, 256)).toBe(0); // enclosed white counter inside O cleared
  });

  it("C9b: handles JPEG compression ringing on off-white backdrop", async () => {
    const res = await removeBackgroundEdgeFloodFill(
      path.join(FIXTURES_DIR, "sample-noisy-logo.jpg"),
    );
    expect(res.transparentFraction).toBeGreaterThan(0.4);
    expect(res.transparentFraction).toBeLessThan(0.9);
  });

  it("C9c: skips already-transparent input without erasing dark artwork", async () => {
    const res = await removeBackgroundEdgeFloodFill(
      path.join(FIXTURES_DIR, "sample-transparent.png"),
    );
    expect(res.skippedAlreadyTransparent).toBe(true);
    expect(res.clearedPixels).toBe(0);
  });

  it("C9d: adaptive tolerance preserves pale low-contrast artwork on clean backdrop", async () => {
    const res = await removeBackgroundEdgeFloodFill(
      path.join(FIXTURES_DIR, "sample-low-contrast.png"),
    );
    expect(res.transparentFraction).toBeGreaterThan(0.6);
    expect(res.transparentFraction).toBeLessThan(0.85);
  });

  it("C10a: imagetracerjs emits true vector SVG paths with viewBox and no embedded raster", async () => {
    const cutout = await removeBackgroundEdgeFloodFill(
      path.join(FIXTURES_DIR, "sample-flat-logo.png"),
    );
    const svgRes = await vectorizeWithImageTracer(cutout.buffer);
    expect(svgRes.pathCount).toBeGreaterThan(0);
    expect(svgRes.hasViewBox).toBe(true);
    expect(svgRes.hasEmbeddedRasterImage).toBe(false);

    const renders = await verifySvgRenders(svgRes.svg, [64, 512]);
    expect(renders[0]).toMatchObject({ width: 64, height: 64 });
    expect(renders[1]).toMatchObject({ width: 512, height: 512 });
  });

  it("C10b: @neplex/vectorizer emits true vector SVG paths in Node.js on Windows", async () => {
    const cutout = await removeBackgroundEdgeFloodFill(
      path.join(FIXTURES_DIR, "sample-flat-logo.png"),
    );
    const svgRes = await vectorizeWithNeplex(cutout.buffer);
    expect(svgRes.pathCount).toBeGreaterThan(0);
    expect(svgRes.hasViewBox).toBe(true);
    expect(svgRes.hasEmbeddedRasterImage).toBe(false);

    const renders = await verifySvgRenders(svgRes.svg, [64, 512]);
    expect(renders[0]).toMatchObject({ width: 64, height: 64 });
    expect(renders[1]).toMatchObject({ width: 512, height: 512 });
  });

  it("C10c: fixtures exist on disk for reproducible verification", () => {
    expect(
      fs.existsSync(path.join(FIXTURES_DIR, "sample-flat-logo.png")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(FIXTURES_DIR, "sample-badge-384.png")),
    ).toBe(true);
  });
});
