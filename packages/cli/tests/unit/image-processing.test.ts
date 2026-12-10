import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { removeBackgroundDeterministic } from "../../src/image/background/remove-bg.js";
import { inspectImageFile, inspectRasterFile } from "../../src/image/inspect/inspect-raster.js";
import {
  analyzeTransparencyAndPolarity,
  createBoundedSampleGrid,
  extractPaletteFromRasterBuffer,
  extractPaletteFromRgba,
  formatPaletteCss,
} from "../../src/image/palette/extract-palette.js";
import { resizeImageBuffer } from "../../src/image/resize/resize-image.js";
import { validateSvgPathData, validateSvgTransform } from "../../src/image/svg/validate-geometry.js";
import { validateAndInspectStaticSvg } from "../../src/image/svg/validate-svg.js";
import { PALETTE_MAX_SAMPLE_PIXELS } from "../../src/schemas/constants.js";
import {
  createFlatWhiteLogoPng,
  createNoisyJpegLogo,
  createSolidRaster,
  createThinStrokeLogoPng,
  createWhiteInteriorArtLogoPng,
  renderStaticSvgToPng,
} from "../fixtures/raster-fixtures.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("TASK-003 Unit Suite: BG, RESIZE, PAL, SVG Security & INSPECT", () => {
  it("BG-01/BG-02/BG-03: removeBackgroundDeterministic clears solid & noisy backdrops while protecting white interior pockets by default", async () => {
    const flat = await createFlatWhiteLogoPng(256, 256);
    const resFlat = await removeBackgroundDeterministic(flat);
    expect(resFlat.processingApplied).toBe(true);
    expect(resFlat.skipReason).toBeNull();
    expect(resFlat.transparentFractionAfter).toBeGreaterThan(0.5);

    const interiorWhite = await createWhiteInteriorArtLogoPng(256, 256);
    // Default clearPockets=false keeps the white circle at center opaque while clearing outer #0F172A border
    const keptDefault = await removeBackgroundDeterministic(interiorWhite);
    expect(keptDefault.processingApplied).toBe(true);
    expect(keptDefault.pocketsClearedCount).toBe(0);
    const { data: defRaw } = await sharp(keptDefault.pngBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(defRaw[3]).toBe(0); // outer corner cleared
    expect(defRaw[(128 * 256 + 128) * 4 + 3]).toBe(255); // interior white art preserved

    // Noisy JPEG with enclosed pocket: default keeps interior white pocket, opt-in clears it
    const noisy = await createNoisyJpegLogo(256, 256);
    const clearedOptIn = await removeBackgroundDeterministic(noisy, { clearPockets: true });
    expect(clearedOptIn.processingApplied).toBe(true);
    expect(clearedOptIn.pocketsClearedCount).toBeGreaterThan(0);
  });

  it("BG-04/BG-05/BG-06/BG-07/BG-08: enforces alpha monotonicity and truthful skip semantics", async () => {
    // Partially transparent ring with opaque backdrop strip at corners + soft interior alpha=120:
    const softRaw = Buffer.alloc(64 * 64 * 4);
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const i = (y * 64 + x) * 4;
        if (x >= 20 && x < 44 && y >= 20 && y < 44) {
          softRaw[i] = 20;
          softRaw[i + 1] = 80;
          softRaw[i + 2] = 200;
          softRaw[i + 3] = 120; // partial existing alpha
        } else {
          softRaw[i] = 255;
          softRaw[i + 1] = 255;
          softRaw[i + 2] = 255;
          softRaw[i + 3] = 255;
        }
      }
    }
    const softPng = await sharp(softRaw, { raw: { width: 64, height: 64, channels: 4 } }).png().toBuffer();
    const resMono = await removeBackgroundDeterministic(softPng, { featherRings: 2 });
    const resRaw = await sharp(resMono.pngBuffer).ensureAlpha().raw().toBuffer();
    for (let p = 0; p < 64 * 64; p++) {
      expect(resRaw[p * 4 + 3]!).toBeLessThanOrEqual(softRaw[p * 4 + 3]!);
    }

    // EMPTY_TRANSPARENT (all alpha=0)
    const emptyPng = await createSolidRaster(64, 64, "png", { r: 0, g: 0, b: 0, alpha: 0 });
    const emptyRes = await removeBackgroundDeterministic(emptyPng);
    expect(emptyRes.processingApplied).toBe(false);
    expect(emptyRes.skipReason).toBe("EMPTY_TRANSPARENT");

    // ALREADY_TRANSPARENT (>50% transparent)
    const mostlyTrans = await renderStaticSvgToPng(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="20" y="20" width="24" height="24" fill="#1848B8"/></svg>`,
      64,
      64,
    );
    const alreadyRes = await removeBackgroundDeterministic(mostlyTrans);
    expect(alreadyRes.processingApplied).toBe(false);
    expect(alreadyRes.skipReason).toBe("ALREADY_TRANSPARENT");

    // NO_SOLID_CORNER (opaque foreground fills center leaving all 4 corners slightly transparent)
    const noCornerSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="2" y="2" width="60" height="60" fill="#1848B8"/></svg>`;
    const noCornerPng = await renderStaticSvgToPng(noCornerSvg, 64, 64);
    const noCornerRes = await removeBackgroundDeterministic(noCornerPng);
    expect(noCornerRes.processingApplied).toBe(false);
    expect(noCornerRes.skipReason).toBe("NO_SOLID_CORNER");

    // LOW_CONTRAST (solid uniform #FFFFFF image)
    const flatUniform = await createSolidRaster(64, 64, "png", { r: 255, g: 255, b: 255, alpha: 1 });
    const lowContrastRes = await removeBackgroundDeterministic(flatUniform);
    expect(lowContrastRes.processingApplied).toBe(false);
    expect(lowContrastRes.skipReason).toBe("LOW_CONTRAST");
  });

  it("RESIZE-01/RESIZE-02: supports contain/cover/fill/square-pad with exact bounds and rejects invalid geometry", async () => {
    const rectPng = await createSolidRaster(320, 160, "png", { r: 30, g: 120, b: 220, alpha: 1 });

    const contain = await resizeImageBuffer(rectPng, {
      mode: "contain",
      width: 200,
      height: 200,
      background: "transparent",
    });
    expect(contain.width).toBe(200);
    expect(contain.height).toBe(200);
    const containRaw = await sharp(contain.pngBuffer).ensureAlpha().raw().toBuffer();
    expect(containRaw[3]).toBe(0); // transparent top letterbox pad

    const sq = await resizeImageBuffer(rectPng, {
      mode: "square-pad",
      width: 128,
      height: 128,
      background: "#112233",
    });
    expect(sq.width).toBe(128);
    expect(sq.height).toBe(128);
    const sqRaw = await sharp(sq.pngBuffer).ensureAlpha().raw().toBuffer();
    expect(sqRaw[0]).toBe(0x11);
    expect(sqRaw[1]).toBe(0x22);
    expect(sqRaw[2]).toBe(0x33);

    const cover = await resizeImageBuffer(rectPng, {
      mode: "cover",
      width: 64,
      height: 128,
      background: "transparent",
    });
    expect(cover.width).toBe(64);
    expect(cover.height).toBe(128);

    const fill = await resizeImageBuffer(rectPng, {
      mode: "fill",
      width: 64,
      height: 128,
      background: "transparent",
    });
    expect(fill.width).toBe(64);
    expect(fill.height).toBe(128);

    await expect(
      resizeImageBuffer(rectPng, { mode: "square-pad", width: 128, height: 64, background: "transparent" }),
    ).rejects.toThrowError(/square-pad/);
    await expect(
      resizeImageBuffer(rectPng, { mode: "contain", width: 8, height: 64, background: "transparent" }),
    ).rejects.toThrowError(/outside allowed bounds/);
    await expect(
      resizeImageBuffer(rectPng, { mode: "contain", width: 4096, height: 4096, background: "transparent" }),
    ).rejects.toThrowError(/outside allowed bounds/);
  });

  it("PAL-01/PAL-02: extracts deterministic sRGB palettes, preserves primary neutral logos, and formats CSS", async () => {
    const flat = await createFlatWhiteLogoPng(256, 256);
    const p1 = await extractPaletteFromRasterBuffer(flat, 5);
    const p2 = await extractPaletteFromRasterBuffer(flat, 5);
    expect(p1).toEqual(p2);
    expect(p1.colors.length).toBeGreaterThanOrEqual(2);
    expect(p1.colors[0]!.name).toBe("color-01");
    expect(p1.colors[0]!.hex).toMatch(/^#[0-9A-F]{6}$/);

    // Pure white foreground on transparent surround must NOT erase #FFFFFF
    const whiteLogo = await renderStaticSvgToPng(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect x="32" y="32" width="64" height="64" fill="#FFFFFF"/></svg>`,
      128,
      128,
    );
    const whitePal = await extractPaletteFromRasterBuffer(whiteLogo, 3);
    expect(whitePal.colors).toHaveLength(1);
    expect(whitePal.colors[0]!.hex).toBe("#FFFFFF");
    expect(formatPaletteCss(whitePal.colors)).toContain("--logo-color-01: #FFFFFF;");

    // Empty transparent image returns empty colors + warning
    const empty = await createSolidRaster(64, 64, "png", { r: 0, g: 0, b: 0, alpha: 0 });
    const emptyPal = await extractPaletteFromRasterBuffer(empty, 5);
    expect(emptyPal.colors).toEqual([]);
    expect(emptyPal.warnings.length).toBe(1);
  });

  it("SVG-01/SVG-02: enforces saxes streaming restricted static SVG profile and rejects active/external/unbounded SVGs", async () => {
    const validSvg = `<?xml version="1.0" encoding="UTF-8"?>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">
        <title>Safe Mark</title>
        <desc>Geometric Vector</desc>
        <g id="mark">
          <path d="M10 10 L90 10 L50 80 Z" fill="#1848B8"/>
          <circle cx="150" cy="50" r="30" fill="rgb(0, 175, 165)" stroke="#111111" stroke-width="2"/>
        </g>
      </svg>`;
    const validInfo = validateAndInspectStaticSvg(Buffer.from(validSvg, "utf8"));
    expect(validInfo).toMatchObject({
      format: "svg",
      width: 200,
      height: 100,
      viewBox: [0, 0, 200, 100],
      dimensionSource: "viewBox",
      aspectRatio: 2,
      pathCount: 1,
      shapeCount: 2,
      hasEmbeddedRaster: false,
      colorsPreview: ["#1848B8", "#00AFA5", "#111111"],
    });

    const adversarialCases: string[] = [
      `<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://evil.invalid/svg.dtd"><svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>`,
      `<!DOCTYPE svg [<!ENTITY a "x">]><svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)"><rect width="10" height="10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" onclick="x()"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><foreignObject width="10" height="10"><div/></foreignObject></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><image href="data:image/png;base64,iVBORw==" width="10" height="10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>.a{fill:url(https://evil.test/x)}</style><rect width="10" height="10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="url(#g)"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10"><use xlink:href="#x"/></svg>`,
      `<svg xmlns="http://evil.test/ns" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100" viewBox="0 0 100 100"><rect width="10" height="10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="10em" height="10em" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><![CDATA[<script/>]]></svg>`,
      `<?xml-stylesheet type="text/xsl" href="https://evil.test/x.xsl"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><unclosed>`,
    ];

    for (const payload of adversarialCases) {
      expect(() => validateAndInspectStaticSvg(Buffer.from(payload, "utf8"))).toThrow();
    }

    // Nesting depth > 32
    const deepOpen = "<g>".repeat(33);
    const deepClose = "</g>".repeat(33);
    const deepSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${deepOpen}<rect width="2" height="2"/>${deepClose}</svg>`;
    expect(() => validateAndInspectStaticSvg(Buffer.from(deepSvg, "utf8"))).toThrow(/depth/i);

    // Element count > 20,000
    const manyRects = `<rect width="1" height="1"/>`.repeat(20_005);
    const bloatedSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${manyRects}</svg>`;
    expect(() => validateAndInspectStaticSvg(Buffer.from(bloatedSvg, "utf8"))).toThrow(/element count/i);
  });

  it("INSPECT-01: computes truthful inkPolarity across solid, transparent, monochrome, empty-transparent & preserves inspectRasterFile SVG rejection", async () => {
    const dir = makeTempDir("lc-inspect-unit-");
    const solidWhitePath = path.join(dir, "dark-on-light.png");
    const darkBgPath = path.join(dir, "light-on-dark.png");
    const darkOnTransparentPath = path.join(dir, "dark-on-transparent.png");
    const emptyPath = path.join(dir, "empty.png");
    const svgPath = path.join(dir, "mark.svg");

    fs.writeFileSync(
      solidWhitePath,
      await renderStaticSvgToPng(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="#FFFFFF"/><rect x="32" y="32" width="64" height="64" fill="#111827"/></svg>`,
        128,
        128,
      ),
    );
    fs.writeFileSync(
      darkBgPath,
      await renderStaticSvgToPng(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="#0F172A"/><circle cx="64" cy="64" r="32" fill="#F8FAFC"/></svg>`,
        128,
        128,
      ),
    );
    fs.writeFileSync(
      darkOnTransparentPath,
      await renderStaticSvgToPng(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect x="32" y="32" width="64" height="64" fill="#111827"/></svg>`,
        128,
        128,
      ),
    );
    fs.writeFileSync(emptyPath, await createSolidRaster(64, 64, "png", { r: 0, g: 0, b: 0, alpha: 0 }));
    fs.writeFileSync(
      svgPath,
      `<svg xmlns="http://www.w3.org/2000/svg" width="120px" height="80px"><rect width="120" height="80" fill="#2563EB"/></svg>`,
    );

    const r1 = await inspectImageFile(solidWhitePath);
    expect(r1.format).toBe("png");
    if (r1.format !== "svg") {
      expect(r1.inkPolarity).toBe("dark-on-light");
      expect(r1.transparentFraction).toBe(0);
    }

    const r2 = await inspectImageFile(darkBgPath);
    if (r2.format !== "svg") {
      expect(r2.inkPolarity).toBe("light-on-dark");
    }

    // D10 invariant: dark foreground on transparent bg must NOT be forced to 'dark-on-light'
    const r3 = await inspectImageFile(darkOnTransparentPath);
    if (r3.format !== "svg") {
      expect(r3.inkPolarity).toBe("monochrome");
      expect(r3.transparentFraction).toBeGreaterThan(0.7);
    }

    const r4 = await inspectImageFile(emptyPath);
    if (r4.format !== "svg") {
      expect(r4.inkPolarity).toBe("empty-transparent");
      expect(r4.transparentFraction).toBe(1);
    }

    const rSvg = await inspectImageFile(svgPath);
    expect(rSvg).toMatchObject({
      format: "svg",
      width: 120,
      height: 80,
      dimensionSource: "attributes",
      hasEmbeddedRaster: false,
      shapeCount: 1,
      pathCount: 0,
    });

    await expect(inspectRasterFile(svgPath)).rejects.toThrowError(/PNG, JPEG, or WebP/);
  });

  it("PAL-03 (A02/B02): enforces strict <= 65,536 grid sampling cap on 511x513, rectangular, exact-limit, small & near-max dimensions", () => {
    const cases: Array<[number, number]> = [
      [1, 1],
      [3, 5],
      [64, 64],
      [256, 256],
      [512, 512],
      [1024, 1024],
      [511, 513],
      [17, 4096],
      [4096, 17],
      [1, 100_000],
      [100_000, 1],
      [4096, 3906],
      [4000, 4000],
    ];

    for (const [w, h] of cases) {
      const grid = createBoundedSampleGrid(w, h, PALETTE_MAX_SAMPLE_PIXELS);
      expect(grid.sampleCount).toBe(grid.xs.length * grid.ys.length);
      expect(grid.sampleCount).toBeGreaterThan(0);
      expect(grid.sampleCount).toBeLessThanOrEqual(PALETTE_MAX_SAMPLE_PIXELS);
    }

    // Instrument ACTUAL RGBA reads on 511x513 multi-color raster (reproducing B02 where naive stride=2 sampled 65,792 pixels)
    const width = 511;
    const height = 513;
    const raw = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const isCenter = x >= 150 && x < 350 && y >= 150 && y < 350;
        raw[i] = isCenter ? 20 : 255;
        raw[i + 1] = isCenter ? 40 : 255;
        raw[i + 2] = isCenter ? 180 : 255;
        raw[i + 3] = 255;
      }
    }
    const sampledPixels = new Set<number>();
    let totalAlphaReads = 0;
    const instrumented = new Proxy(raw, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && /^\d+$/.test(prop)) {
          const byteIndex = Number(prop);
          if (byteIndex % 4 === 3) {
            totalAlphaReads++;
            sampledPixels.add(Math.floor(byteIndex / 4));
          }
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const pal = extractPaletteFromRgba(instrumented, width, height, 5);
    expect(pal.colors.length).toBeGreaterThanOrEqual(1);
    expect(sampledPixels.size).toBeLessThanOrEqual(PALETTE_MAX_SAMPLE_PIXELS);
    expect(totalAlphaReads).toBeLessThanOrEqual(PALETTE_MAX_SAMPLE_PIXELS);

    const pol = analyzeTransparencyAndPolarity(raw, width, height, false);
    expect(pol.transparentFraction).toBe(0);
    expect(pol.inkPolarity).toBe("dark-on-light");
  });

  it("INSPECT-02 (A04/B04): only classifies empty-transparent when zero visible pixels exist (single opaque pixel, thin stroke & semi-transparent are not empty)", async () => {
    // 100x100 with exactly 1 opaque pixel (transparentFraction=0.9999)
    const singlePxRgba = new Uint8ClampedArray(100 * 100 * 4);
    singlePxRgba[0] = 24;
    singlePxRgba[1] = 72;
    singlePxRgba[2] = 184;
    singlePxRgba[3] = 255;
    const singlePxRes = analyzeTransparencyAndPolarity(singlePxRgba, 100, 100, true);
    expect(singlePxRes.transparentFraction).toBe(0.9999);
    expect(singlePxRes.inkPolarity).not.toBe("empty-transparent");
    expect(singlePxRes.inkPolarity).toBe("monochrome");

    // 1024x1024 with 1 opaque pixel off the coarse sample grid -> unknown (never empty-transparent)
    const sparseBigRgba = new Uint8ClampedArray(1024 * 1024 * 4);
    const offGridPixel = (1 * 1024 + 1) * 4;
    sparseBigRgba[offGridPixel] = 200;
    sparseBigRgba[offGridPixel + 1] = 50;
    sparseBigRgba[offGridPixel + 2] = 50;
    sparseBigRgba[offGridPixel + 3] = 255;
    const sparseBigRes = analyzeTransparencyAndPolarity(sparseBigRgba, 1024, 1024, true);
    expect(sparseBigRes.transparentFraction).toBeLessThan(1);
    expect(sparseBigRes.inkPolarity).toBe("unknown");

    // Partially transparent artwork (alpha=80: >=16 visible, <128 opaque palette cutoff)
    const semiRgba = new Uint8ClampedArray(64 * 64 * 4);
    for (let y = 16; y < 48; y++) {
      for (let x = 16; x < 48; x++) {
        const i = (y * 64 + x) * 4;
        semiRgba[i] = 30;
        semiRgba[i + 1] = 60;
        semiRgba[i + 2] = 120;
        semiRgba[i + 3] = 80;
      }
    }
    const semiRes = analyzeTransparencyAndPolarity(semiRgba, 64, 64, true);
    expect(semiRes.transparentFraction).toBe(0.75);
    expect(semiRes.inkPolarity).toBe("unknown");

    // Thin stroke transparent PNG
    const thinPng = await createThinStrokeLogoPng(256, 256);
    const thinRaw = await sharp(thinPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const thinPol = analyzeTransparencyAndPolarity(
      new Uint8ClampedArray(thinRaw.data.buffer, thinRaw.data.byteOffset, thinRaw.data.byteLength),
      thinRaw.info.width,
      thinRaw.info.height,
      true,
    );
    expect(thinPol.inkPolarity).not.toBe("empty-transparent");

    // Fully transparent raster (alpha=10 < 16 threshold everywhere) -> empty-transparent
    const trulyEmpty = new Uint8ClampedArray(64 * 64 * 4).fill(10);
    const trulyEmptyRes = analyzeTransparencyAndPolarity(trulyEmpty, 64, 64, true);
    expect(trulyEmptyRes.transparentFraction).toBe(1);
    expect(trulyEmptyRes.inkPolarity).toBe("empty-transparent");
  });

  it("SVG-03 (A05/B05): enforces restricted static SVG geometry syntax, required attributes & finite numeric bounds", () => {
    const richValid = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 -10 220 120">
      <g transform="translate(10, 20) rotate(15 50 50) scale(1.25)">
        <path d="M 0 0 L 40 0 A 5 5 0 0110 10 C 12 14 16 18 20 20 Q 22 24 26 26 T 30 30 H 50 V 60 Z" fill="#1848B8"/>
        <rect x="10" y="10" width="20" height="30" rx="4" ry="4" fill="#14B8A6" opacity="0.9"/>
        <circle cx="80" cy="40" r="15" stroke="#111827" stroke-width="2" stroke-dasharray="4 2" stroke-linecap="round"/>
        <ellipse cx="120" cy="40" rx="10" ry="6" fill="#F97316"/>
        <polygon points="10,10 20,20 15,30" fill="#0F172A"/>
        <polyline points="0 0 10 10 20 5" fill="none" stroke="#111827" stroke-width="1"/>
        <line x1="0" y1="0" x2="50" y2="50" stroke="#111827" stroke-width="1.5"/>
      </g>
    </svg>`;
    const validParsed = validateAndInspectStaticSvg(Buffer.from(richValid, "utf8"));
    expect(validParsed.pathCount).toBe(1);
    expect(validParsed.shapeCount).toBe(7);

    const invalidGeometries: string[] = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d=""/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="garbage"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="L 10 10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M 10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M 10 10 L 999999 10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path fill="#000000"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="-10" height="10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="10" cy="10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><ellipse rx="10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><polygon points="10,20"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><polyline points="10,20,30"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><line x1="0" y1="0" x2="10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-999999 0 100 100"><rect width="10" height="10"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g transform="bogus(1)"><rect width="10" height="10"/></g></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g transform="scale(50000)"><rect width="10" height="10"/></g></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="10" height="10" opacity="2"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="10" height="10" stroke="#000" stroke-width="-1"/></svg>`,
    ];

    for (const bad of invalidGeometries) {
      expect(() => validateAndInspectStaticSvg(Buffer.from(bad, "utf8"))).toThrow();
    }
  });

  it("PAL-04 (A08/B07): enforces actual combined grid + border RGBA read cap <= 65,536 at exact-limit 256x256, 512x128 & near-limit multicolor rasters", () => {
    const testDims: Array<[number, number]> = [
      [256, 256],
      [512, 128],
      [511, 128],
      [511, 513],
    ];

    for (const [width, height] of testDims) {
      const raw = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          const isInner = x >= Math.floor(width / 4) && x < Math.floor((width * 3) / 4) &&
            y >= Math.floor(height / 4) && y < Math.floor((height * 3) / 4);
          raw[i] = isInner ? 24 : 255;
          raw[i + 1] = isInner ? 72 : 255;
          raw[i + 2] = isInner ? 184 : 255;
          raw[i + 3] = 255;
        }
      }

      let totalAlphaReads = 0;
      const uniquePixels = new Set<number>();
      const instrumented = new Proxy(raw, {
        get(target, prop, receiver) {
          if (typeof prop === "string" && /^\d+$/.test(prop)) {
            const byteIndex = Number(prop);
            if (byteIndex % 4 === 3) {
              totalAlphaReads++;
              uniquePixels.add(Math.floor(byteIndex / 4));
            }
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      const pal = extractPaletteFromRgba(instrumented, width, height, 5);
      expect(pal.colors.length).toBeGreaterThanOrEqual(1);
      expect(totalAlphaReads).toBeLessThanOrEqual(PALETTE_MAX_SAMPLE_PIXELS);
      expect(uniquePixels.size).toBeLessThanOrEqual(PALETTE_MAX_SAMPLE_PIXELS);

      totalAlphaReads = 0;
      uniquePixels.clear();
      const pol = analyzeTransparencyAndPolarity(instrumented, width, height, false);
      expect(pol.inkPolarity).toBe("dark-on-light");
      expect(totalAlphaReads).toBeLessThanOrEqual(PALETTE_MAX_SAMPLE_PIXELS);
      expect(uniquePixels.size).toBeLessThanOrEqual(PALETTE_MAX_SAMPLE_PIXELS);
    }
  }, 20_000);

  it("SVG-04 (A09/A10/B08/B09): rejects moveto-only paths, malformed commas, accumulated relative overflow & composed transform blowup", () => {
    // Reject moveto-only and malformed path comma separators at helper AND full SVG levels
    const badPathStrings = [
      "M 10 10",
      "M 10 10 Z",
      "M 0 0 M 10 10 Z",
      "M 0 0,",
      "M 0 0, L 10 10",
      "M, 0 0",
      "M 0 0,, L 10 10",
      "M 0 0 L 10 10 Z,",
      "M0 0 l65536 0 65536 0",
      "M 1000 0 c 0 0 0 0 65000 0",
      "M 0 0 h 40000 h 40000",
    ];
    for (const d of badPathStrings) {
      expect(() => validateSvgPathData(d)).toThrow();
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="${d}" fill="#1848B8"/></svg>`;
      expect(() => validateAndInspectStaticSvg(Buffer.from(svg, "utf8"))).toThrow();
    }

    // Reject malformed transform separators & excessive repeated/nested matrix composition
    const scaleChain16 = Array.from({ length: 16 }, () => "scale(1000)").join(" ");
    const badTransforms = [
      "translate(1),",
      "translate(1),,scale(2)",
      ",translate(1)",
      scaleChain16,
      "scale(100) scale(20)",
      "translate(40000) translate(40000)",
    ];
    for (const tr of badTransforms) {
      expect(() => validateSvgTransform(tr)).toThrow();
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g transform="${tr}"><path d="M0 0 L10 10" fill="#1848B8"/></g></svg>`;
      expect(() => validateAndInspectStaticSvg(Buffer.from(svg, "utf8"))).toThrow();
    }

    // Reject excessive nested ancestor transforms across <g> elements
    const nestedScaleSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g transform="scale(50)"><g transform="scale(50)"><path d="M0 0 L10 10" fill="#1848B8"/></g></g></svg>`;
    expect(() => validateAndInspectStaticSvg(Buffer.from(nestedScaleSvg, "utf8"))).toThrow();

    const nestedTranslateSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g transform="translate(40000 0)"><g transform="translate(40000 0)"><path d="M0 0 L10 10" fill="#1848B8"/></g></g></svg>`;
    expect(() => validateAndInspectStaticSvg(Buffer.from(nestedTranslateSvg, "utf8"))).toThrow();

    // Valid compact numbers, arc flags, comma-separated tuples & modest nested transforms MUST still PASS
    expect(validateSvgPathData("M0 0L10 10,20 20A5 5 0 0130 30z").drawableSegments).toBe(3);
    const validNestedSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g transform="translate(10, 20)"><g transform="scale(1.5) rotate(10)"><path d="M0 0 l10 10 q5 5 10 0 z" fill="#1848B8"/></g></g></svg>`;
    expect(validateAndInspectStaticSvg(Buffer.from(validNestedSvg, "utf8")).pathCount).toBe(1);
  });
});
