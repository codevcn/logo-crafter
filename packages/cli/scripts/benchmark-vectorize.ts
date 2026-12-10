import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { fileURLToPath } from "node:url";
import {
  validateAndInspectStaticSvg,
} from "../src/image/svg/validate-svg.js";
import { validateSvgPathData } from "../src/image/svg/validate-geometry.js";
import { vectorizeRasterBuffer } from "../src/image/vectorize/vectorize.js";
import { removeBackgroundDeterministic } from "../src/image/background/remove-bg.js";
import {
  createFlatWhiteLogoPng,
  createNoisyJpegLogo,
  createThinStrokeLogoPng,
  createTransparentHoleLogoPng,
  measureVectorFidelity,
} from "../tests/fixtures/raster-fixtures.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(cliRoot, "../..");
const outDir = path.join(cliRoot, ".live-out");

function sha256(buf: Buffer | string): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

interface BenchmarkEntry {
  fixture: string;
  sourceKind: "synthetic" | "preserved-flux-cutout";
  sourceSha256: string;
  width: number;
  height: number;
  engine: "imagetracer" | "neplex";
  maxColors: number;
  pathCount: number;
  shapeCount: number;
  colorCount: number;
  byteSize: number;
  svgSha256: string;
  representativeSvgFile?: string;
  durationMs: number;
  hasEmbeddedRaster: boolean;
  silhouetteIoU: number;
  meanAbsRgbErrorNormalized: number;
  meanChannelErrorOutOf255: number;
  holePreserved?: boolean;
  centerAlphaAfterReraster?: number;
}

async function runCase(params: {
  fixture: string;
  sourceKind: "synthetic" | "preserved-flux-cutout";
  pngBuffer: Buffer;
  width: number;
  height: number;
  maxColors: number;
  checkHoleAtCenter?: boolean;
  saveSamplePrefix?: string;
}): Promise<BenchmarkEntry[]> {
  const sourceHash = sha256(params.pngBuffer);
  const results: BenchmarkEntry[] = [];

  for (const engine of ["imagetracer", "neplex"] as const) {
    const vec = await vectorizeRasterBuffer(params.pngBuffer, {
      engine,
      maxColors: params.maxColors,
    });
    const vecCheck = validateAndInspectStaticSvg(Buffer.from(vec.svg, "utf8"));
    const fidelity = await measureVectorFidelity(
      params.pngBuffer,
      vec.svg,
      params.width,
      params.height,
    );

    let holePreserved: boolean | undefined;
    let centerAlphaAfterReraster: number | undefined;
    if (params.checkHoleAtCenter) {
      const cx = Math.floor(params.width / 2);
      const cy = Math.floor(params.height / 2);
      const raw = await sharp(Buffer.from(vec.svg, "utf8"))
        .resize(params.width, params.height)
        .ensureAlpha()
        .raw()
        .toBuffer();
      centerAlphaAfterReraster = raw[(cy * params.width + cx) * 4 + 3] ?? 255;
      holePreserved = centerAlphaAfterReraster < 32;
    }

    let representativeSvgFile: string | undefined;
    if (params.saveSamplePrefix) {
      representativeSvgFile = `${params.saveSamplePrefix}-${engine}.svg`;
      fs.writeFileSync(path.join(outDir, representativeSvgFile), vec.svg, "utf8");
    }

    results.push({
      fixture: params.fixture,
      sourceKind: params.sourceKind,
      sourceSha256: sourceHash,
      width: params.width,
      height: params.height,
      engine,
      maxColors: params.maxColors,
      pathCount: vec.pathCount,
      shapeCount: vec.shapeCount,
      colorCount: vec.colorCount,
      byteSize: vec.byteSize,
      svgSha256: sha256(vec.svg),
      ...(representativeSvgFile ? { representativeSvgFile } : {}),
      durationMs: vec.durationMs,
      hasEmbeddedRaster: vecCheck.hasEmbeddedRaster,
      silhouetteIoU: fidelity.silhouetteIoU,
      meanAbsRgbErrorNormalized: fidelity.meanAbsRgbErrorNormalized,
      meanChannelErrorOutOf255: Number((fidelity.meanAbsRgbErrorNormalized * 255).toFixed(2)),
      ...(holePreserved !== undefined ? { holePreserved, centerAlphaAfterReraster } : {}),
    });
  }

  return results;
}

async function main(): Promise<void> {
  fs.mkdirSync(outDir, { recursive: true });
  const entries: BenchmarkEntry[] = [];

  const flatWhite = await createFlatWhiteLogoPng(512, 512);
  const flatCutout = await removeBackgroundDeterministic(flatWhite);
  entries.push(
    ...(await runCase({
      fixture: "fixture-flat-cutout",
      sourceKind: "synthetic",
      pngBuffer: flatCutout.pngBuffer,
      width: 512,
      height: 512,
      maxColors: 10,
      checkHoleAtCenter: false,
      saveSamplePrefix: "bench-flat",
    })),
  );

  const holePng = await createTransparentHoleLogoPng(512, 512);
  entries.push(
    ...(await runCase({
      fixture: "fixture-hole-chroma",
      sourceKind: "synthetic",
      pngBuffer: holePng,
      width: 512,
      height: 512,
      maxColors: 10,
      checkHoleAtCenter: true,
      saveSamplePrefix: "bench-hole",
    })),
  );

  const thinPng = await createThinStrokeLogoPng(512, 512);
  entries.push(
    ...(await runCase({
      fixture: "fixture-thin-strokes",
      sourceKind: "synthetic",
      pngBuffer: thinPng,
      width: 512,
      height: 512,
      maxColors: 10,
      checkHoleAtCenter: true,
      saveSamplePrefix: "bench-thin",
    })),
  );

  const noisyJpeg = await createNoisyJpegLogo(512, 512);
  const noisyCutout = await removeBackgroundDeterministic(noisyJpeg);
  entries.push(
    ...(await runCase({
      fixture: "fixture-noisy-jpeg-cutout",
      sourceKind: "synthetic",
      pngBuffer: noisyCutout.pngBuffer,
      width: 512,
      height: 512,
      maxColors: 10,
      checkHoleAtCenter: false,
    })),
  );

  const skippedOptionalFixtures: string[] = [];
  const pocFluxCutout = path.join(repoRoot, "poc", ".out", "bg", "flux-cf01-cutout.png");
  if (fs.existsSync(pocFluxCutout)) {
    const fluxBuf = fs.readFileSync(pocFluxCutout);
    const meta = await sharp(fluxBuf).metadata();
    entries.push(
      ...(await runCase({
        fixture: "poc-flux-cf01-cutout",
        sourceKind: "preserved-flux-cutout",
        pngBuffer: fluxBuf,
        width: meta.width ?? 1024,
        height: meta.height ?? 1024,
        maxColors: 10,
      })),
    );
  } else {
    skippedOptionalFixtures.push("poc-flux-cf01-cutout");
  }

  const stage7Live02 = path.join(outDir, "live02-icon-1024.png");
  if (fs.existsSync(stage7Live02)) {
    const liveBuf = fs.readFileSync(stage7Live02);
    const liveCutout = await removeBackgroundDeterministic(liveBuf);
    entries.push(
      ...(await runCase({
        fixture: "stage7-live02-cutout",
        sourceKind: "preserved-flux-cutout",
        pngBuffer: liveCutout.pngBuffer,
        width: liveCutout.width,
        height: liveCutout.height,
        maxColors: 10,
      })),
    );
  } else {
    skippedOptionalFixtures.push("stage7-live02-cutout");
  }

  // Silence unused import check only if kept clean; remove validateSvgPathData if unused
  void validateSvgPathData;

  const report = {
    schemaVersion: 1,
    command: "pnpm benchmark:vectorize",
    liveCloudflareCalls: 0,
    expectedSyntheticRuns: 8,
    expectedFullRunsWithPreservedAssets: 12,
    skippedOptionalFixtures,
    methodology: {
      rasterizer: "sharp@^0.35.6 SVG -> RGBA resize(width,height).ensureAlpha()",
      silhouetteAlphaThreshold: 128,
      iouFormula: "intersection(alpha>=128) / union(alpha>=128)",
      meanChannelErrorFormula: "mean(|dR|+|dG|+|dB|) / (3 * 255 * intersectionPixels)",
      svgValidation: "parseSvgStreamBounded + validateAndInspectStaticSvg + validateElementGeometryAndAttributes",
    },
    targets: {
      minFlatLogoIoU: 0.95,
      maxMeanAbsRgbErrorNormalized: Number((20 / 255).toFixed(6)),
      maxMeanChannelErrorOutOf255: 20,
      maxSvgBytes: 4 * 1024 * 1024,
      zeroEmbeddedRaster: true,
    },
    benchmarks: entries,
  };

  const reportPath = path.join(outDir, "vectorization-fidelity-report.json");
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(
    JSON.stringify(
      {
        reportPath,
        totalRuns: entries.length,
        minIoU: Math.min(...entries.map((e) => e.silhouetteIoU)),
        maxErr255: Math.max(...entries.map((e) => e.meanChannelErrorOutOf255)),
        zeroEmbeddedRaster: entries.every((e) => !e.hasEmbeddedRaster),
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
