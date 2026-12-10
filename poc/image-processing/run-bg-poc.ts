import fs from "node:fs";
import path from "node:path";
import { ensureFixturesGenerated } from "../fixtures/generate-fixtures.js";
import { removeBackgroundEdgeFloodFill } from "./bg-remove.js";

const FIXTURES_DIR = path.resolve(import.meta.dirname, "../fixtures");
const OUT_DIR = path.resolve(import.meta.dirname, "../.out/bg");

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await ensureFixturesGenerated(FIXTURES_DIR);

  const inputs: Array<{ name: string; filePath: string }> = [
    { name: "fixture-flat", filePath: path.join(FIXTURES_DIR, "sample-flat-logo.png") },
    { name: "fixture-noisy-jpg", filePath: path.join(FIXTURES_DIR, "sample-noisy-logo.jpg") },
    { name: "fixture-transparent", filePath: path.join(FIXTURES_DIR, "sample-transparent.png") },
    { name: "fixture-low-contrast", filePath: path.join(FIXTURES_DIR, "sample-low-contrast.png") },
  ];

  // Include live FLUX output if CF-01 already ran
  const cf01Candidates = ["cf01-icon.png", "cf01-icon.jpg", "cf01-icon.webp"]
    .map((f) => path.resolve(import.meta.dirname, "../.out/cloudflare", f))
    .filter((p) => fs.existsSync(p));
  if (cf01Candidates[0]) {
    inputs.push({ name: "flux-cf01", filePath: cf01Candidates[0] });
  }

  const results = [];
  for (const item of inputs) {
    const start = Date.now();
    const res = await removeBackgroundEdgeFloodFill(item.filePath);
    const outPath = path.join(OUT_DIR, `${item.name}-cutout.png`);
    fs.writeFileSync(outPath, res.buffer);
    results.push({
      name: item.name,
      width: res.width,
      height: res.height,
      skippedAlreadyTransparent: res.skippedAlreadyTransparent,
      referenceBg: res.referenceBg,
      adaptiveTolerance: res.adaptiveTolerance,
      transparentFraction: res.transparentFraction,
      pocketsClearedCount: res.pocketsClearedCount,
      outputBytes: res.buffer.length,
      elapsedMs: Date.now() - start,
    });
  }

  fs.writeFileSync(
    path.join(OUT_DIR, "bg-poc-report.json"),
    JSON.stringify(results, null, 2),
    "utf8",
  );
  console.log(JSON.stringify(results, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
