import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { loadCloudflareCredentials } from "./credentials.js";
import { openHistoricalPhase0Guard } from "./budget-guard.js";
import { runFluxKlein4B, verifyCloudflareAuth } from "./client.js";

const OUT_DIR = path.resolve(import.meta.dirname, "../.out/cloudflare");
const FIXTURES_DIR = path.resolve(import.meta.dirname, "../fixtures");

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const ledgerPath = path.join(OUT_DIR, "cloudflare-ledger.json");
  const allowInitialBootstrap = process.argv.includes("--init-ledger");

  const creds = loadCloudflareCredentials();
  const guard = openHistoricalPhase0Guard({
    maxRequests: 6,
    maxNeurons: 1000,
    ledgerPath,
    allowInitialBootstrap,
  });

  console.log("C4: Verifying Cloudflare auth & model availability (0 Neurons)...");
  const authResult = await verifyCloudflareAuth(creds);
  console.log("C4 result:", JSON.stringify(authResult));

  const results: Array<Record<string, unknown>> = [];

  // CF-01: Text-to-Image 1024x1024 geometric emblem (no text)
  console.log("Running CF-01: Text-to-Image 1024x1024 geometric icon...");
  const cf01 = await runFluxKlein4B(
    creds,
    {
      testId: "CF-01",
      prompt:
        "Flat 2D vector logo, built from solid-color shapes with crisp, clean edges: an abstract geometric hexagon prism icon for a developer tool. Color: the symbol is cobalt blue (#2563EB) with a teal (#14B8A6) accent facet. Place it on a perfectly even, flat white (#FFFFFF) background, uniform across the whole frame with no vignette, gradient, shadow or texture. Centered, balanced composition.",
      width: 1024,
      height: 1024,
      guidance: 7,
      seed: 42,
    },
    guard,
  );
  const cf01Meta = await sharp(cf01.imageBuffer).metadata();
  const cf01Ext = cf01.format === "jpeg" ? "jpg" : cf01.format;
  const cf01Path = path.join(OUT_DIR, `cf01-icon.${cf01Ext}`);
  fs.writeFileSync(cf01Path, cf01.imageBuffer);
  results.push({
    testId: "CF-01",
    httpStatus: cf01.httpStatus,
    contentType: cf01.contentType,
    envelopeKeys: cf01.envelopeKeys,
    resultKeys: cf01.resultKeys,
    magicFormat: cf01.format,
    actualWidth: cf01Meta.width,
    actualHeight: cf01Meta.height,
    bytes: cf01.imageBuffer.length,
    estimatedNeurons: cf01.estimatedNeurons,
    elapsedMs: cf01.elapsedMs,
    outputFile: path.basename(cf01Path),
  });

  // CF-02: Text-to-Image 1024x1024 logo with brand text
  console.log("Running CF-02: Text-to-Image 1024x1024 with brand text...");
  const cf02 = await runFluxKlein4B(
    creds,
    {
      testId: "CF-02",
      prompt:
        'Flat 2D vector logo, built from solid-color shapes with crisp, clean edges: a combination mark pairing a minimalist geometric spark emblem with the company name "LOGO CRAFTER" in clean, evenly-spaced sans-serif lettering. Color: both the icon and the company-name text are deep navy (#1E3A8A) on a perfectly even, flat white (#FFFFFF) background with no vignette, gradient, shadow or texture.',
      width: 1024,
      height: 1024,
      guidance: 7,
      seed: 101,
    },
    guard,
  );
  const cf02Meta = await sharp(cf02.imageBuffer).metadata();
  const cf02Ext = cf02.format === "jpeg" ? "jpg" : cf02.format;
  const cf02Path = path.join(OUT_DIR, `cf02-text.${cf02Ext}`);
  fs.writeFileSync(cf02Path, cf02.imageBuffer);
  results.push({
    testId: "CF-02",
    httpStatus: cf02.httpStatus,
    contentType: cf02.contentType,
    magicFormat: cf02.format,
    actualWidth: cf02Meta.width,
    actualHeight: cf02Meta.height,
    bytes: cf02.imageBuffer.length,
    estimatedNeurons: cf02.estimatedNeurons,
    elapsedMs: cf02.elapsedMs,
    outputFile: path.basename(cf02Path),
  });

  // CF-03: Edit using 1 reference fixture image (<= 512x512)
  console.log("Running CF-03: Single-reference edit (512x512 fixture)...");
  const refFlatBuf = fs.readFileSync(
    path.join(FIXTURES_DIR, "sample-flat-logo.png"),
  );
  const refFlatMeta = await sharp(refFlatBuf).metadata();
  const cf03 = await runFluxKlein4B(
    creds,
    {
      testId: "CF-03",
      prompt:
        "Keep the exact circular ring and triangle geometric composition from the reference image, recolor the ring to emerald green (#10B981) and the triangle to deep navy (#1E293B), on a perfectly flat pure white (#FFFFFF) background.",
      width: 1024,
      height: 1024,
      inputImages: [
        {
          buffer: refFlatBuf,
          mimeType: "image/png",
          filename: "sample-flat-logo.png",
          width: refFlatMeta.width ?? 512,
          height: refFlatMeta.height ?? 512,
        },
      ],
    },
    guard,
  );
  const cf03Meta = await sharp(cf03.imageBuffer).metadata();
  const cf03Ext = cf03.format === "jpeg" ? "jpg" : cf03.format;
  const cf03Path = path.join(OUT_DIR, `cf03-edit-single.${cf03Ext}`);
  fs.writeFileSync(cf03Path, cf03.imageBuffer);
  results.push({
    testId: "CF-03",
    httpStatus: cf03.httpStatus,
    magicFormat: cf03.format,
    actualWidth: cf03Meta.width,
    actualHeight: cf03Meta.height,
    bytes: cf03.imageBuffer.length,
    estimatedNeurons: cf03.estimatedNeurons,
    elapsedMs: cf03.elapsedMs,
    outputFile: path.basename(cf03Path),
  });

  // CF-04: Generate -> Resize (<512x512) -> Edit pipeline
  console.log("Running CF-04: Generate (CF-01 1024x1024) -> Resize 384x384 -> Edit...");
  const cf01ResizedBuf = await sharp(cf01.imageBuffer)
    .resize(384, 384, { fit: "contain" })
    .png()
    .toBuffer();
  const cf01ResizedPath = path.join(OUT_DIR, "cf01-resized-384.png");
  fs.writeFileSync(cf01ResizedPath, cf01ResizedBuf);

  const cf04 = await runFluxKlein4B(
    creds,
    {
      testId: "CF-04",
      prompt:
        "Refine the geometric emblem from the reference image by changing its primary color to warm amber orange (#F59E0B) with dark charcoal (#1F2937) accents on a perfectly flat pure white (#FFFFFF) background.",
      width: 1024,
      height: 1024,
      inputImages: [
        {
          buffer: cf01ResizedBuf,
          mimeType: "image/png",
          filename: "cf01-resized-384.png",
          width: 384,
          height: 384,
        },
      ],
    },
    guard,
  );
  const cf04Meta = await sharp(cf04.imageBuffer).metadata();
  const cf04Ext = cf04.format === "jpeg" ? "jpg" : cf04.format;
  const cf04Path = path.join(OUT_DIR, `cf04-edit-resized.${cf04Ext}`);
  fs.writeFileSync(cf04Path, cf04.imageBuffer);
  results.push({
    testId: "CF-04",
    httpStatus: cf04.httpStatus,
    magicFormat: cf04.format,
    actualWidth: cf04Meta.width,
    actualHeight: cf04Meta.height,
    bytes: cf04.imageBuffer.length,
    estimatedNeurons: cf04.estimatedNeurons,
    elapsedMs: cf04.elapsedMs,
    outputFile: path.basename(cf04Path),
  });

  // CF-05: Multi-reference edit with 2 reference images (input_image_0 + input_image_1)
  console.log("Running CF-05: Multi-reference edit (input_image_0 + input_image_1)...");
  const refBadgeBuf = fs.readFileSync(
    path.join(FIXTURES_DIR, "sample-badge-384.png"),
  );
  const cf05 = await runFluxKlein4B(
    creds,
    {
      testId: "CF-05",
      prompt:
        "Combine the geometric hexagon icon structure from the first image with the rounded square badge container and teal-amber color palette from the second image, centered on a perfectly flat pure white (#FFFFFF) background.",
      width: 1024,
      height: 1024,
      inputImages: [
        {
          buffer: cf01ResizedBuf,
          mimeType: "image/png",
          filename: "cf01-resized-384.png",
          width: 384,
          height: 384,
        },
        {
          buffer: refBadgeBuf,
          mimeType: "image/png",
          filename: "sample-badge-384.png",
          width: 384,
          height: 384,
        },
      ],
    },
    guard,
  );
  const cf05Meta = await sharp(cf05.imageBuffer).metadata();
  const cf05Ext = cf05.format === "jpeg" ? "jpg" : cf05.format;
  const cf05Path = path.join(OUT_DIR, `cf05-edit-multi.${cf05Ext}`);
  fs.writeFileSync(cf05Path, cf05.imageBuffer);
  results.push({
    testId: "CF-05",
    httpStatus: cf05.httpStatus,
    magicFormat: cf05.format,
    actualWidth: cf05Meta.width,
    actualHeight: cf05Meta.height,
    bytes: cf05.imageBuffer.length,
    estimatedNeurons: cf05.estimatedNeurons,
    elapsedMs: cf05.elapsedMs,
    outputFile: path.basename(cf05Path),
  });

  const finalReport = {
    executedAt: new Date().toISOString(),
    credentialSource: creds.source,
    c4AuthCheck: authResult,
    liveTests: results,
    ledger: guard.getState(),
  };

  fs.writeFileSync(
    path.join(OUT_DIR, "cloudflare-live-report.json"),
    JSON.stringify(finalReport, null, 2),
    "utf8",
  );
  console.log("Live PoC completed! Ledger summary:", {
    requestsUsed: guard.getState().requestsUsed,
    maxRequests: guard.getState().maxRequests,
    estimatedNeuronsUsed: guard.getState().estimatedNeuronsUsed,
    maxNeurons: guard.getState().maxNeurons,
  });
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isEntrypoint) {
  main().catch(() => {
    console.error("Live PoC failed; inspect ledger and run diagnostics safely.");
    process.exit(1);
  });
}
