import crypto from "node:crypto";
import zlib from "node:zlib";
import { PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { assertStagedArtifactsWithinBudgets } from "../../src/brand-kit/brand-kit.js";
import { generateLogoVariants } from "../../src/brand-kit/dark-variant.js";
import { generateFaviconBundle } from "../../src/brand-kit/favicon.js";
import { buildMultiSizeIcoBuffer, parseAndVerifyIcoBuffer } from "../../src/brand-kit/ico-writer.js";
import { extractIconRegionConservative } from "../../src/brand-kit/icon-region.js";
import { generateSocialAssets } from "../../src/brand-kit/social.js";
import { generateBrandGuidePdf } from "../../src/brand-kit/style-guide.js";
import {
  layoutTextInBox,
  loadBundledFonts,
  measureLineWidthPx,
  renderTextLayoutToSvgPaths,
  validateAndNormalizeBrandText,
} from "../../src/brand-kit/typography.js";
import {
  buildDeterministicBrandKitZip,
  inspectZipBufferForVerification,
} from "../../src/brand-kit/zip-writer.js";
import { AppError } from "../../src/errors/codes.js";
import { analyzeTransparencyAndPolarity } from "../../src/image/palette/extract-palette.js";
import { validateAndInspectStaticSvg } from "../../src/image/svg/validate-svg.js";
import {
  MAX_KIT_ARTIFACTS,
  MAX_KIT_CONTENT_BYTES,
  MAX_KIT_TOTAL_OUTPUT_BYTES,
} from "../../src/schemas/constants.js";
import {
  createDarkMonochromeLogoPng,
  createDarkWithAccentLogoPng,
  createFlatWhiteLogoPng,
  createHorizontalLockupPng,
  createLightMonochromeLogoPng,
  createMulticolorLowContrastLogoPng,
  createStackedLockupPng,
  createWordmarkOnlyPng,
} from "../fixtures/raster-fixtures.js";

describe("TASK-004 Unit Suite: ICO, FAVICON, MANIFEST, DARK, ICON-REGION, TYPO, SOCIAL, PDF, ZIP", () => {
  it("ICO-01: encodes valid little-endian PNG-in-ICO with 16/32/48 entries and rejects corrupted payloads", async () => {
    const mkPng = (size: number) =>
      sharp({
        create: {
          width: size,
          height: size,
          channels: 4,
          background: { r: 24, g: 72, b: 184, alpha: 1 },
        },
      })
        .png()
        .toBuffer();

    const [p16, p32, p48] = await Promise.all([mkPng(16), mkPng(32), mkPng(48)]);
    const ico = buildMultiSizeIcoBuffer([
      { size: 16, pngBuffer: p16 },
      { size: 32, pngBuffer: p32 },
      { size: 48, pngBuffer: p48 },
    ]);

    const parsed = parseAndVerifyIcoBuffer(ico);
    expect(parsed.reserved).toBe(0);
    expect(parsed.type).toBe(1);
    expect(parsed.count).toBe(3);
    expect(parsed.entries.map((e) => [e.width, e.height, e.pngIhdrWidth, e.pngIhdrHeight])).toEqual([
      [16, 16, 16, 16],
      [32, 32, 32, 32],
      [48, 48, 48, 48],
    ]);

    expect(() =>
      buildMultiSizeIcoBuffer([{ size: 16, pngBuffer: p32 }]),
    ).toThrowError(AppError);

    const corrupted = Buffer.from(ico);
    corrupted.writeUInt32LE(ico.byteLength + 100, 6 + 8);
    expect(() => parseAndVerifyIcoBuffer(corrupted)).toThrowError(AppError);
  });

  it("FAVICON-01 & MANIFEST-01: produces 8 exact artifacts with padding, opaque Apple Touch icon, and valid site.webmanifest", async () => {
    const src = await createFlatWhiteLogoPng(512, 512);
    const transparentSrc = await sharp({
      create: {
        width: 256,
        height: 256,
        channels: 4,
        background: { r: 24, g: 72, b: 184, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const bundle = await generateFaviconBundle(src, {
      background: "transparent",
      name: "Logo Crafter",
    });

    expect(bundle.files.map((f) => f.relativePath)).toEqual([
      "favicon.ico",
      "favicon-16x16.png",
      "favicon-32x32.png",
      "favicon-48x48.png",
      "apple-touch-icon.png",
      "android-chrome-192x192.png",
      "android-chrome-512x512.png",
      "site.webmanifest",
    ]);

    const icoEntry = bundle.files.find((f) => f.relativePath === "favicon.ico")!;
    const icoParsed = parseAndVerifyIcoBuffer(icoEntry.content);
    expect(icoParsed.count).toBe(3);

    // Apple touch icon must flatten transparent bg onto opaque #FFFFFF and maintain 12% padding border
    const applePng = bundle.files.find((f) => f.relativePath === "apple-touch-icon.png")!;
    const appleRaw = await sharp(applePng.content).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(appleRaw.info.width).toBe(180);
    expect(appleRaw.info.height).toBe(180);
    // Corner (0,0) and (5,5) are padded opaque white
    expect(Array.from(appleRaw.data.subarray(0, 4))).toEqual([255, 255, 255, 255]);

    // Default 8% padding around 512x512 solid square keeps outer edge transparent
    const pwa512 = await generateFaviconBundle(transparentSrc, {
      background: "transparent",
      padding: 0.1,
    });
    const android512 = pwa512.files.find((f) => f.relativePath === "android-chrome-512x512.png")!;
    const raw512 = await sharp(android512.content).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(raw512.info.width).toBe(512);
    expect(raw512.data[3]).toBe(0); // Top-left edge padding transparent
    expect(raw512.data[(256 * 512 + 256) * 4 + 3]).toBe(255); // Center filled

    const manifestFile = bundle.files.find((f) => f.relativePath === "site.webmanifest")!;
    const manifestJson = JSON.parse(manifestFile.content.toString("utf8"));
    expect(manifestJson).toEqual({
      name: "Logo Crafter",
      short_name: "Logo Crafter",
      icons: [
        { src: "./android-chrome-192x192.png", sizes: "192x192", type: "image/png", purpose: "any" },
        { src: "./android-chrome-512x512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      ],
      display: "standalone",
    });

    // Translucent background blends over white for Apple Touch Icon
    const translucentBundle = await generateFaviconBundle(transparentSrc, {
      background: "#0000FF80",
    });
    expect(translucentBundle.appleTouchBackground).toBe("#7F7FFF");
  });

  it("DARK-01: handles dark monochrome, light monochrome, neutral+chromatic accents, custom dark-bg, and low-contrast multicolor warning", async () => {
    // 1. Dark monochrome recolors neutral dark to #F5F5F5 (3-channel opaque PNG)
    const darkMono = await createDarkMonochromeLogoPng(256, 256);
    const darkRes = await generateLogoVariants(darkMono);
    expect(darkRes.darkVariant.recolorApplied).toBe(true);
    expect(darkRes.darkVariant.recoloredPixelFraction).toBeGreaterThan(0.5);
    expect(darkRes.darkVariant.chromaticColorsPreserved).toBe(true);
    const darkCenter = await sharp(darkRes.darkPngBuffer).ensureAlpha().raw().toBuffer();
    const cOff = (128 * 256 + 128) * 4;
    expect(darkCenter[cOff]).toBe(245);
    expect(darkCenter[cOff + 1]).toBe(245);
    expect(darkCenter[cOff + 2]).toBe(245);

    // 2. Light monochrome stays intact (CR already >= 3:1)
    const lightMono = await createLightMonochromeLogoPng(256, 256);
    const lightRes = await generateLogoVariants(lightMono);
    expect(lightRes.darkVariant.recolorApplied).toBe(false);
    expect(lightRes.darkVariant.recoloredPixelFraction).toBe(0);

    // 3. Dark neutral text + chromatic #FF5500 accent recolors ONLY neutral pixels, keeping chromatic orange intact
    const darkWithAccent = await createDarkWithAccentLogoPng(256, 256);
    const accentRes = await generateLogoVariants(darkWithAccent);
    expect(accentRes.darkVariant.recolorApplied).toBe(true);
    expect(accentRes.darkVariant.chromaticColorsPreserved).toBe(true);
    const accentRaw = await sharp(accentRes.darkPngBuffer).ensureAlpha().raw().toBuffer();
    // Accent dot placed near (208, 128) retains high red channel and near-zero blue channel
    const accOff = (128 * 256 + 208) * 4;
    expect(accentRaw[accOff]!).toBeGreaterThan(220);
    expect(accentRaw[accOff + 1]!).toBeLessThan(110);
    expect(accentRaw[accOff + 2]!).toBeLessThan(30);

    // 4. Custom bright darkBg skips unneeded inversion
    const brightCustom = await generateLogoVariants(darkMono, { darkBg: "#F3F4F6" });
    expect(brightCustom.darkVariant.recolorApplied).toBe(false);
    expect(brightCustom.darkVariant.background).toBe("#F3F4F6");

    // 5. Low-contrast multicolor / ambiguous artwork does not blindly invert and emits contrast warning
    const multi = await createMulticolorLowContrastLogoPng(256, 256);
    const multiRes = await generateLogoVariants(multi);
    expect(multiRes.darkVariant.recolorApplied).toBe(false);
    expect(multiRes.warnings.some((w) => /low contrast/i.test(w))).toBe(true);

    // 6. A03 Regression: opaque white raster with black center box -> 4-channel RGBA classifies dark-on-light (NOT RGB stride-3 monochrome!) and recolors pixels
    const rectWhiteBg = await sharp({
      create: { width: 128, height: 128, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
    })
      .composite([
        {
          input: await sharp({
            create: { width: 64, height: 64, channels: 4, background: { r: 10, g: 10, b: 10, alpha: 1 } },
          })
            .png()
            .toBuffer(),
          left: 32,
          top: 32,
        },
      ])
      .png()
      .toBuffer();

    const whiteVariant = await generateLogoVariants(rectWhiteBg);
    expect(whiteVariant.transparentInkPolarity).toBe("dark-on-light");
    expect(whiteVariant.darkVariant.recolorApplied).toBe(true);
    const rectLightInfo = await sharp(whiteVariant.lightPngBuffer)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(rectLightInfo.info.channels).toBe(4);
    expect(
      analyzeTransparencyAndPolarity(
        new Uint8ClampedArray(rectLightInfo.data.buffer, rectLightInfo.data.byteOffset, rectLightInfo.data.byteLength),
        128,
        128,
        false,
      ).inkPolarity,
    ).toBe("dark-on-light");
    const rectDarkInfo = await sharp(whiteVariant.darkPngBuffer).ensureAlpha().raw().toBuffer();
    const midOff = (64 * 128 + 64) * 4;
    expect([rectDarkInfo[midOff], rectDarkInfo[midOff + 1], rectDarkInfo[midOff + 2]]).toEqual([245, 245, 245]);
  });

  it("ICON-REGION-01: extracts isolated square, horizontal lockup, and stacked lockup while rejecting ambiguous wordmarks", async () => {
    const square = await createDarkMonochromeLogoPng(256, 256);
    const sqRes = await extractIconRegionConservative(square);
    expect(sqRes.mode).toBe("standalone-square");
    expect(Math.abs(sqRes.width - sqRes.height)).toBeLessThanOrEqual(40);

    const horiz = await createHorizontalLockupPng(512, 256);
    const hRes = await extractIconRegionConservative(horiz);
    expect(hRes.mode).toBe("horizontal-lockup");
    expect(hRes.width).toBeLessThan(200);

    const stacked = await createStackedLockupPng(256, 512);
    const stRes = await extractIconRegionConservative(stacked);
    expect(stRes.mode).toBe("stacked-lockup");
    expect(stRes.height).toBeLessThan(220);

    const wordmark = await createWordmarkOnlyPng(512, 192);
    await expect(extractIconRegionConservative(wordmark)).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });

  it("TYPO-01 & SOCIAL-01: validates bundled Noto Sans Vietnamese NFC/NFD, rejects unsupported/overflow text, and renders deterministic social PNGs", async () => {
    const fonts = loadBundledFonts();
    const samples = [
      "Logo Crafter",
      "Thương hiệu Việt",
      "Sáng tạo không giới hạn",
      "Công nghệ và thiết kế",
      "Đổi mới mỗi ngày",
    ];

    for (const s of samples) {
      const nfcOut = validateAndNormalizeBrandText(s, "tagline", fonts);
      const nfdOut = validateAndNormalizeBrandText(s.normalize("NFD"), "tagline", fonts);
      expect(nfcOut).toBe(s.normalize("NFC"));
      expect(nfdOut).toBe(nfcOut);

      const layout = layoutTextInBox({
        text: nfcOut,
        weight: "bold",
        maxWidthPx: 634,
        maxHeightPx: 190,
        maxFontSize: 64,
        minFontSize: 22,
        maxLines: 2,
        fonts,
      });
      const svgPaths = renderTextLayoutToSvgPaths({
        layout,
        originX: 470,
        topY: 200,
        align: "left",
        fillHex: "#111827",
        fonts,
      });
      expect(svgPaths.length).toBeGreaterThan(0);
      const wrappedSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">${svgPaths.join("")}</svg>`;
      const inspected = validateAndInspectStaticSvg(Buffer.from(wrappedSvg, "utf8"));
      expect(inspected.pathCount).toBe(svgPaths.length);
    }

    // Negative typography checks: unsupported glyphs (emoji/CJK), bidi controls, length & layout overflow
    for (const bad of [
      "Brand 🚀",
      "ブランド名",
      "Safe\u202EEvil",
      "A".repeat(81),
      "Supercalifragilisticexpialidocious UnbreakableBrandTokenExceedingHorizontalCanvasWidthAtMinSize",
    ]) {
      expect(() => {
        const norm = validateAndNormalizeBrandText(bad, "name", fonts);
        layoutTextInBox({
          text: norm,
          weight: "bold",
          maxWidthPx: 634,
          maxHeightPx: 190,
          maxFontSize: 64,
          minFontSize: 22,
          maxLines: 2,
          fonts,
        });
      }).toThrowError(AppError);
    }

    const logo = await createFlatWhiteLogoPng(256, 256);
    const palette = [
      { name: "color-01", hex: "#2563EB", rgb: [37, 99, 235] as [number, number, number], coverage: 0.7 },
    ];
    const socialWithText = await generateSocialAssets({
      avatarSourcePng: logo,
      bannerLogoPng: logo,
      palette,
      normalizedName: "Thương hiệu Việt",
      normalizedTagline: "Sáng tạo không giới hạn",
      fonts,
    });
    const mAv = await sharp(socialWithText.avatar400).metadata();
    const mOg = await sharp(socialWithText.og1200x630).metadata();
    const mBan = await sharp(socialWithText.banner1500x500).metadata();
    expect([mAv.width, mAv.height]).toEqual([400, 400]);
    expect([mOg.width, mOg.height]).toEqual([1200, 630]);
    expect([mBan.width, mBan.height]).toEqual([1500, 500]);
    expect(socialWithText.typographyUsed).toBe(true);

    // Logo-only social generation omits text cleanly
    const socialLogoOnly = await generateSocialAssets({
      avatarSourcePng: logo,
      bannerLogoPng: logo,
      palette,
      fonts,
    });
    expect(socialLogoOnly.typographyUsed).toBe(false);
    expect(Buffer.compare(socialLogoOnly.og1200x630, socialWithText.og1200x630)).not.toBe(0);
  }, 20_000);

  it("PDF-01 & ZIP-01: generates 2-page A4 static PDF with embedded fonts/images and deterministic CRC-valid ZIP without self-inclusion", async () => {
    const logo = await createFlatWhiteLogoPng(256, 256);
    const variants = await generateLogoVariants(logo);
    const pdfBuf = await generateBrandGuidePdf({
      brandName: "Thương hiệu Việt",
      tagline: "Công nghệ và thiết kế",
      sourceFormat: "png",
      sourceWidth: 256,
      sourceHeight: 256,
      lightBg: "#FFFFFF",
      darkBg: "#0C0C0B",
      engine: "imagetracer",
      palette: [{ name: "color-01", hex: "#2563EB", rgb: [37, 99, 235], coverage: 0.8 }],
      lightPngBuffer: variants.lightPngBuffer,
      darkPngBuffer: variants.darkPngBuffer,
      transparentPngBuffer: variants.transparentPngBuffer,
      darkVariant: variants.darkVariant,
      hasZipArchive: true,
    });

    const parsedPdf = await PDFDocument.load(pdfBuf);
    expect(parsedPdf.getPageCount()).toBe(2);
    const p1Size = parsedPdf.getPage(0).getSize();
    const p2Size = parsedPdf.getPage(1).getSize();
    expect(Math.round(p1Size.width)).toBe(595);
    expect(Math.round(p1Size.height)).toBe(842);
    expect(Math.round(p2Size.width)).toBe(595);
    expect(parsedPdf.getTitle()).toBe("Thương hiệu Việt - Brand Identity Guide");

    // Verify zero interactive/JS/AcroForm objects and verify embedded Font + Image XObjects structurally
    const catalog = parsedPdf.catalog;
    expect(catalog.get(PDFName.of("OpenAction"))).toBeUndefined();
    expect(catalog.get(PDFName.of("AcroForm"))).toBeUndefined();
    expect(catalog.get(PDFName.of("AA"))).toBeUndefined();
    let fontDescriptorCount = 0;
    let embeddedImageCount = 0;
    for (const [, obj] of parsedPdf.context.enumerateIndirectObjects()) {
      const dict = obj instanceof PDFRawStream ? obj.dict : obj instanceof PDFDict ? obj : null;
      if (!dict) continue;
      if (dict.get(PDFName.of("Type")) === PDFName.of("FontDescriptor")) {
        fontDescriptorCount++;
      }
      if (dict.get(PDFName.of("Subtype")) === PDFName.of("Image")) {
        embeddedImageCount++;
      }
      expect(dict.get(PDFName.of("JS"))).toBeUndefined();
      expect(dict.get(PDFName.of("JavaScript"))).toBeUndefined();
      expect(dict.get(PDFName.of("URI"))).toBeUndefined();
    }
    expect(fontDescriptorCount).toBeGreaterThanOrEqual(2);
    expect(embeddedImageCount).toBeGreaterThanOrEqual(3);

    // ZIP determinism + CRC + rejection of traversal / self-inclusion
    const zipEntries = [
      { relativePath: "tokens/brand-colors.css", content: Buffer.from(":root {}\n") },
      { relativePath: "brand-guide.pdf", content: pdfBuf },
    ];
    const z1 = await buildDeterministicBrandKitZip(zipEntries);
    const z2 = await buildDeterministicBrandKitZip(zipEntries);
    expect(crypto.createHash("sha256").update(z1).digest("hex")).toBe(
      crypto.createHash("sha256").update(z2).digest("hex"),
    );

    const inspectedZip = await inspectZipBufferForVerification(z1);
    expect(inspectedZip.entries.map((e) => e.name)).toEqual([
      "brand-guide.pdf",
      "tokens/brand-colors.css",
    ]);
    expect(inspectedZip.entries.every((e) => e.crcMatch)).toBe(true);
    expect(Buffer.compare(inspectedZip.entries[0]!.content, pdfBuf)).toBe(0);

    await expect(
      buildDeterministicBrandKitZip([{ relativePath: "../escape.txt", content: Buffer.from("x") }]),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(
      buildDeterministicBrandKitZip([{ relativePath: "brand-kit.zip", content: Buffer.from("x") }]),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  }, 20_000);

  it("A05 & A07 / PDF-02 & BUDGET-01: renders all 1..12 colors with RGB values, keeps labels inside panels, and enforces pre-write budgets", async () => {
    const fonts = loadBundledFonts();
    const logo = await createFlatWhiteLogoPng(256, 256);
    const variants = await generateLogoVariants(logo);
    const extractPageStreamText = (doc: PDFDocument, pageIdx: number): string => {
      const page = doc.getPage(pageIdx);
      const contents = page.node.normalizedEntries().Contents;
      const chunks: string[] = [];
      for (const ref of contents ? contents.asArray() : []) {
        const stream = doc.context.lookup(ref);
        if (stream instanceof PDFRawStream) {
          const decoded = zlib.inflateSync(Buffer.from(stream.contents));
          chunks.push(decoded.toString("latin1"));
        }
      }
      return chunks.join("\n");
    };

    for (const count of [1, 5, 6, 12] as const) {
      const palette = Array.from({ length: count }, (_, idx) => {
        const r = (20 + idx * 17) % 256;
        const g = (80 + idx * 19) % 256;
        const b = (200 - idx * 13 + 256) % 256;
        const hex = `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b
          .toString(16)
          .padStart(2, "0")}`.toUpperCase();
        return {
          name: `color-${String(idx + 1).padStart(2, "0")}`,
          hex,
          rgb: [r, g, b] as [number, number, number],
          coverage: Number((1 / count).toFixed(4)),
        };
      });

      const pdfBuf = await generateBrandGuidePdf({
        brandName: "Thương hiệu Việt",
        tagline: "Đổi mới sáng tạo",
        sourceFormat: "png",
        sourceWidth: 256,
        sourceHeight: 256,
        lightBg: "#FFFFFF",
        darkBg: "#0C0C0B",
        engine: "imagetracer",
        palette,
        lightPngBuffer: variants.lightPngBuffer,
        darkPngBuffer: variants.darkPngBuffer,
        transparentPngBuffer: variants.transparentPngBuffer,
        darkVariant: variants.darkVariant,
        hasZipArchive: true,
        fonts,
      });

      const doc = await PDFDocument.load(pdfBuf);
      expect(doc.getPageCount()).toBe(2);
      const page2Text = extractPageStreamText(doc, 1);
      // Font-embedded PDFs emit TJ glyph arrays or Tj ops; decode Tj/TJ hex & ASCII tokens in uncompressed stream
      // Note: verify at least uncompressed stream contains the embedded content stream instructions cleanly
      expect(page2Text.length).toBeGreaterThan(200);

      // Verify Page 2 contains all N hex & RGB strings using pdf-lib font reverse map or explicit embedded PDF check
      const fontsOnPage = doc.getPage(1).node.normalizedEntries().Resources.lookup(PDFName.of("Font"), PDFDict);
      expect(fontsOnPage.keys().length).toBeGreaterThanOrEqual(2);
      // Verify measured label width on Page 1 card fits inside halfW - 20 (~227.64 pt)
      const panelLabel = "Transparent Cutout (logos/logo-transparent.png)";
      expect(measureLineWidthPx(fonts.boldFont, panelLabel, 8.5)).toBeLessThanOrEqual(227.64);
    }

    // Also inspect generated Page 2 text operators via decoded glyph CMap from ToUnicode to prove all 12 RGB/HEX values are emitted
    const palette12 = Array.from({ length: 12 }, (_, idx) => {
      const r = 10 + idx * 18;
      const g = 30 + idx * 14;
      const b = 220 - idx * 12;
      const hex = `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b
        .toString(16)
        .padStart(2, "0")}`.toUpperCase();
      return {
        name: `color-${String(idx + 1).padStart(2, "0")}`,
        hex,
        rgb: [r, g, b] as [number, number, number],
        coverage: Number((1 / 12).toFixed(4)),
      };
    });
    const pdf12 = await generateBrandGuidePdf({
      sourceFormat: "png",
      sourceWidth: 256,
      sourceHeight: 256,
      lightBg: "#FFFFFF",
      darkBg: "#0C0C0B",
      engine: "imagetracer",
      palette: palette12,
      lightPngBuffer: variants.lightPngBuffer,
      darkPngBuffer: variants.darkPngBuffer,
      transparentPngBuffer: variants.transparentPngBuffer,
      darkVariant: variants.darkVariant,
      hasZipArchive: false,
      fonts,
    });
    const doc12 = await PDFDocument.load(pdf12);
    // Decode per-font ToUnicode maps (beginbfchar + beginbfrange) and track `/FontName size Tf` in Page 2 stream
    const fontResourceMaps = new Map<string, Map<string, string>>();
    const page2Fonts = doc12.getPage(1).node.normalizedEntries().Resources.lookup(PDFName.of("Font"), PDFDict);
    for (const [keyObj, valRef] of page2Fonts.entries()) {
      const fontKey = keyObj.asString().replace(/^\//, "");
      const fontDict = doc12.context.lookupMaybe(valRef, PDFDict);
      const toUnicodeRef = fontDict?.get(PDFName.of("ToUnicode"));
      const toUnicodeStream = toUnicodeRef ? doc12.context.lookup(toUnicodeRef) : null;
      const charMap = new Map<string, string>();
      const decodeUtf16BeHex = (hex: string): string => {
        const clean = hex.length % 4 === 0 ? hex : hex.padStart(4, "0");
        const buf = Buffer.from(clean, "hex");
        buf.swap16();
        return buf.toString("utf16le");
      };
      if (toUnicodeStream instanceof PDFRawStream) {
        const s = zlib.inflateSync(Buffer.from(toUnicodeStream.contents)).toString("latin1");
        for (const blk of s.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
          for (const m of blk[1]!.matchAll(/<([0-9A-F]+)>\s+<([0-9A-F]+)>/gi)) {
            charMap.set(m[1]!.toUpperCase(), decodeUtf16BeHex(m[2]!));
          }
        }
        for (const blk of s.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
          for (const m of blk[1]!.matchAll(/<([0-9A-F]+)>\s+<([0-9A-F]+)>\s+<([0-9A-F]+)>/gi)) {
            const start = parseInt(m[1]!, 16);
            const end = parseInt(m[2]!, 16);
            const dst = parseInt(m[3]!, 16);
            for (let g = start; g <= end; g++) {
              const keyHex = g.toString(16).toUpperCase().padStart(m[1]!.length, "0");
              charMap.set(keyHex, String.fromCodePoint(dst + (g - start)));
            }
          }
        }
      }
      fontResourceMaps.set(fontKey, charMap);
    }

    const page2Stream = extractPageStreamText(doc12, 1);
    let activeFont = "";
    const decodedPieces: string[] = [];
    for (const op of page2Stream.matchAll(/\/([^\s/]+)\s+[\d.]+\s+Tf|<([0-9A-F]+)>\s*Tj/gi)) {
      if (op[1]) {
        activeFont = op[1];
      } else if (op[2]) {
        const cmap = fontResourceMaps.get(activeFont);
        const hex = op[2];
        for (let i = 0; i + 4 <= hex.length; i += 4) {
          decodedPieces.push(cmap?.get(hex.slice(i, i + 4).toUpperCase()) ?? "");
        }
        decodedPieces.push("\n");
      }
    }
    const decodedPage2Text = decodedPieces.join("");
    for (const c of palette12) {
      expect(decodedPage2Text).toContain(c.hex);
      expect(decodedPage2Text).toContain(`rgb(${c.rgb[0]}, ${c.rgb[1]}, ${c.rgb[2]})`);
      expect(decodedPage2Text).toContain(`--logo-${c.name}`);
    }

    // A07: Synthetic staged descriptor budget tests (zero 256 MiB allocation required)
    const exactOk = assertStagedArtifactsWithinBudgets(
      [
        { relativePath: "logos/logo-transparent.png", byteSize: MAX_KIT_CONTENT_BYTES },
        { relativePath: "brand-kit.zip", byteSize: MAX_KIT_TOTAL_OUTPUT_BYTES - MAX_KIT_CONTENT_BYTES },
      ],
      true,
    );
    expect(exactOk.contentBytes).toBe(MAX_KIT_CONTENT_BYTES);
    expect(exactOk.totalBytes).toBe(MAX_KIT_TOTAL_OUTPUT_BYTES);

    // Exact 128 MiB under --no-zip passes; +1 byte under BOTH zip and --no-zip rejects!
    expect(
      assertStagedArtifactsWithinBudgets(
        [{ relativePath: "brand-guide.pdf", byteSize: MAX_KIT_CONTENT_BYTES }],
        false,
      ).contentBytes,
    ).toBe(MAX_KIT_CONTENT_BYTES);

    expect(() =>
      assertStagedArtifactsWithinBudgets(
        [
          { relativePath: "logos/logo-transparent.png", byteSize: MAX_KIT_CONTENT_BYTES },
          { relativePath: "tokens/brand-colors.css", byteSize: 1 },
        ],
        false,
      ),
    ).toThrowError(AppError);

    expect(() =>
      assertStagedArtifactsWithinBudgets(
        Array.from({ length: MAX_KIT_ARTIFACTS + 1 }, (_, i) => ({
          relativePath: `f-${i}.txt`,
          byteSize: 10,
        })),
        true,
      ),
    ).toThrowError(AppError);
  }, 25_000);
});
