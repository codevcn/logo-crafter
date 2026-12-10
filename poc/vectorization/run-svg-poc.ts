import fs from "node:fs";
import path from "node:path";
import {
  vectorizeWithImageTracer,
  vectorizeWithNeplex,
  verifySvgRenders,
} from "./vectorize.js";

const BG_OUT = path.resolve(import.meta.dirname, "../.out/bg");
const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");
const OUT_DIR = path.resolve(import.meta.dirname, "../.out/svg");

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const candidates: Array<{ name: string; filePath: string }> = [];
  const flatCutout = path.join(BG_OUT, "fixture-flat-cutout.png");
  candidates.push({
    name: "fixture-flat",
    filePath: fs.existsSync(flatCutout)
      ? flatCutout
      : path.join(FIXTURES, "sample-flat-logo.png"),
  });

  const fluxCutout = path.join(BG_OUT, "flux-cf01-cutout.png");
  if (fs.existsSync(fluxCutout)) {
    candidates.push({ name: "flux-cf01", filePath: fluxCutout });
  }

  const report = [];
  for (const item of candidates) {
    const tracerRes = await vectorizeWithImageTracer(item.filePath);
    const tracerPath = path.join(OUT_DIR, `${item.name}-imagetracer.svg`);
    fs.writeFileSync(tracerPath, tracerRes.svg, "utf8");
    const tracerRenders = await verifySvgRenders(tracerRes.svg, [64, 512]);

    const neplexRes = await vectorizeWithNeplex(item.filePath);
    const neplexPath = path.join(OUT_DIR, `${item.name}-neplex.svg`);
    fs.writeFileSync(neplexPath, neplexRes.svg, "utf8");
    const neplexRenders = await verifySvgRenders(neplexRes.svg, [64, 512]);

    report.push({
      input: item.name,
      imagetracerjs: {
        byteLength: tracerRes.byteLength,
        pathCount: tracerRes.pathCount,
        hasViewBox: tracerRes.hasViewBox,
        hasEmbeddedRasterImage: tracerRes.hasEmbeddedRasterImage,
        elapsedMs: tracerRes.elapsedMs,
        renders: tracerRenders,
      },
      neplexVectorizer: {
        byteLength: neplexRes.byteLength,
        pathCount: neplexRes.pathCount,
        hasViewBox: neplexRes.hasViewBox,
        hasEmbeddedRasterImage: neplexRes.hasEmbeddedRasterImage,
        elapsedMs: neplexRes.elapsedMs,
        renders: neplexRenders,
      },
    });
  }

  fs.writeFileSync(
    path.join(OUT_DIR, "svg-poc-report.json"),
    JSON.stringify(report, null, 2),
    "utf8",
  );
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
