import crypto from "node:crypto";
import path from "node:path";
import { AppError } from "../../errors/codes.js";
import {
  generateBrandKitArtifacts,
  runBrandKitChildWorker,
  type BrandKitWorkerSuccessResponse,
  type ProcessTreeTerminateOps,
} from "../../brand-kit/brand-kit.js";
import {
  generateFaviconBundle,
  type GeneratedFaviconFile,
} from "../../brand-kit/favicon.js";
import { checkPdfRuntimeAvailable } from "../../brand-kit/style-guide.js";
import {
  checkBundledFontReadiness,
  layoutTextInBox,
  loadBundledFonts,
  validateAndNormalizeBrandText,
} from "../../brand-kit/typography.js";
import { checkZipRuntimeAvailable } from "../../brand-kit/zip-writer.js";
import { loadAndValidateLocalRaster } from "../../image/validation/raster.js";
import {
  DEFAULT_APPLE_TOUCH_PADDING,
  DEFAULT_FAVICON_PADDING,
  MAX_BRAND_INPUT_BYTES,
  MAX_BRAND_INPUT_DIMENSION,
  MAX_BRAND_INPUT_PIXELS,
} from "../../schemas/constants.js";
import {
  BrandKitCommandInputSchema,
  FaviconCommandInputSchema,
} from "../../schemas/contracts.js";
import {
  BRAND_KIT_NO_ZIP_RELATIVE_PATHS,
  BRAND_KIT_WITH_ZIP_RELATIVE_PATHS,
  FAVICON_RELATIVE_PATHS,
  classifyOutputDestination,
  publishDirectoryTransaction,
  type DirectoryPublisherOps,
} from "../../storage/directory-publisher.js";

export async function checkBrandKitRuntimeReadiness(): Promise<{
  fonts: ReturnType<typeof checkBundledFontReadiness>;
  pdf: { ok: boolean; library: string };
  zip: { ok: boolean; library: string };
}> {
  const fonts = checkBundledFontReadiness();
  const [pdfOk, zipOk] = await Promise.all([
    checkPdfRuntimeAvailable(),
    checkZipRuntimeAvailable(),
  ]);

  return {
    fonts,
    pdf: { ok: pdfOk, library: "pdf-lib+@pdf-lib/fontkit" },
    zip: { ok: zipOk, library: "jszip" },
  };
}

/**
 * Execute `logocrafter favicon` (`D03`–`D05`, `C3`–`C4`):
 * completely offline (`0` Cloudflare calls, no init/credentials/ledger required).
 */
export async function runFaviconService(
  rawInput: unknown,
  publisherOps?: DirectoryPublisherOps,
) {
  const parsed = FaviconCommandInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const firstMsg = parsed.error.issues[0]?.message ?? "Invalid favicon options.";
    throw new AppError("INVALID_INPUT", firstMsg);
  }
  const input = parsed.data;

  // Validate raster source cleanly against local brand input bounds
  const loaded = await loadAndValidateLocalRaster(input.input, {
    maxBytes: MAX_BRAND_INPUT_BYTES,
    maxDimension: MAX_BRAND_INPUT_DIMENSION,
    maxPixels: MAX_BRAND_INPUT_PIXELS,
  });

  // Validate destination directory atomically before generating/staging
  const preflight = await classifyOutputDestination(
    input.output,
    "favicon",
    input.overwrite,
    [input.input],
    publisherOps,
  );

  if (input.dryRun) {
    return {
      data: {
        ...(input.taskId ? { taskId: input.taskId } : {}),
        outputDir: preflight.resolvedDest,
        dryRun: true,
        source: {
          format: loaded.format,
          width: loaded.width,
          height: loaded.height,
        },
        iconOnly: input.iconOnly,
        padding: input.padding ?? DEFAULT_FAVICON_PADDING,
        appleTouchPadding: input.padding ?? DEFAULT_APPLE_TOUCH_PADDING,
        outputs: FAVICON_RELATIVE_PATHS.map((relativePath) => ({
          relativePath,
        })),
      },
      warnings: [] as string[],
    };
  }

  let bundleMeta: Awaited<ReturnType<typeof generateFaviconBundle>> | null = null;
  const published = await publishDirectoryTransaction({
    outputDir: input.output,
    kind: "favicon",
    overwrite: input.overwrite,
    inputPaths: [input.input],
    expectedRelativePaths: FAVICON_RELATIVE_PATHS,
    ops: publisherOps,
    buildArtifacts: async ({ writeStaged }) => {
      const bundle = await generateFaviconBundle(loaded.buffer, {
        background: input.background,
        padding: input.padding,
        iconOnly: input.iconOnly,
        name: input.name,
      });
      bundleMeta = bundle;
      for (const f of bundle.files) {
        writeStaged(f.relativePath, f.content);
      }
    },
  });

  const fileMetaByPath = new Map<string, GeneratedFaviconFile>(
    bundleMeta!.files.map((f) => [f.relativePath, f]),
  );

  return {
    data: {
      ...(input.taskId ? { taskId: input.taskId } : {}),
      outputDir: published.resolvedDest,
      dryRun: false,
      source: {
        format: loaded.format,
        width: loaded.width,
        height: loaded.height,
      },
      iconRegionApplied: bundleMeta!.iconRegionApplied,
      iconRegionMode: bundleMeta!.iconRegionMode,
      defaultPadding: bundleMeta!.defaultPaddingApplied,
      appleTouchPadding: bundleMeta!.appleTouchPaddingApplied,
      appleTouchBackground: bundleMeta!.appleTouchBackground,
      outputs: published.publishedFiles.map((f) => {
        const meta = fileMetaByPath.get(f.relativePath);
        return {
          path: f.absolutePath,
          relativePath: f.relativePath,
          mediaType: meta?.mediaType ?? "application/octet-stream",
          ...(meta?.width !== undefined && meta?.height !== undefined
            ? { width: meta.width, height: meta.height }
            : {}),
          bytes: f.byteSize,
          sha256: f.sha256,
        };
      }),
    },
    warnings: [] as string[],
  };
}

/**
 * Execute `logocrafter brand-kit` (`D01`–`D12`, `C3`–`C10`):
 * completely offline, transactional staged directory publication, isolated child execution deadline.
 */
export async function runBrandKitService(
  rawInput: unknown,
  runtimeDeps?: {
    workerImportUrls?: readonly string[];
    workerScriptOverride?: string;
    publisherOps?: DirectoryPublisherOps;
    inProcessForUnitTest?: boolean;
    terminateOpsForTest?: ProcessTreeTerminateOps;
  },
) {
  const parsed = BrandKitCommandInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const firstMsg = parsed.error.issues[0]?.message ?? "Invalid brand-kit options.";
    throw new AppError("INVALID_INPUT", firstMsg);
  }
  const input = parsed.data;

  // Verify required Brand Kit dependencies lazily (`B04` / `A04`); do NOT require ZIP when `--no-zip`!
  const readiness = await checkBrandKitRuntimeReadiness();
  if (!readiness.fonts.ok || !readiness.pdf.ok) {
    throw new AppError(
      "INTERNAL_ERROR",
      "Required Brand Kit dependencies (bundled Noto Sans fonts or PDF runtime) are unavailable.",
    );
  }
  if (input.zip && !readiness.zip.ok) {
    throw new AppError(
      "INTERNAL_ERROR",
      "Required Brand Kit ZIP runtime (jszip) is unavailable; pass --no-zip to export without archive.",
    );
  }

  const fonts = loadBundledFonts();
  const normalizedName =
    input.name !== undefined
      ? validateAndNormalizeBrandText(input.name, "name", fonts)
      : undefined;
  const normalizedTagline =
    input.tagline !== undefined
      ? validateAndNormalizeBrandText(input.tagline, "tagline", fonts)
      : undefined;

  if (normalizedName) {
    layoutTextInBox({
      text: normalizedName,
      weight: "bold",
      maxWidthPx: 634,
      maxHeightPx: 190,
      maxFontSize: 64,
      minFontSize: 22,
      maxLines: 2,
      fonts,
    });
  }
  if (normalizedTagline) {
    layoutTextInBox({
      text: normalizedTagline,
      weight: "regular",
      maxWidthPx: 634,
      maxHeightPx: 130,
      maxFontSize: 32,
      minFontSize: 16,
      maxLines: 2,
      fonts,
    });
  }

  if (input.engine === "neplex") {
    try {
      const mod = await import("@neplex/vectorizer");
      if (typeof mod?.vectorize !== "function") {
        throw new Error("missing");
      }
    } catch {
      throw new AppError(
        "INTERNAL_ERROR",
        "Requested vectorization engine 'neplex' could not be loaded on this platform.",
      );
    }
  }

  const loaded = await loadAndValidateLocalRaster(input.input, {
    maxBytes: MAX_BRAND_INPUT_BYTES,
    maxDimension: MAX_BRAND_INPUT_DIMENSION,
    maxPixels: MAX_BRAND_INPUT_PIXELS,
  });
  const sourceSha256 = crypto.createHash("sha256").update(loaded.buffer).digest("hex");

  const expectedPaths = input.zip
    ? BRAND_KIT_WITH_ZIP_RELATIVE_PATHS
    : BRAND_KIT_NO_ZIP_RELATIVE_PATHS;

  const preflight = await classifyOutputDestination(
    input.output,
    "brand-kit",
    input.overwrite,
    [input.input],
    runtimeDeps?.publisherOps,
  );

  if (input.dryRun) {
    return {
      data: {
        ...(input.taskId ? { taskId: input.taskId } : {}),
        outputDir: preflight.resolvedDest,
        dryRun: true,
        brand: {
          ...(normalizedName !== undefined ? { name: normalizedName } : {}),
          ...(normalizedTagline !== undefined ? { tagline: normalizedTagline } : {}),
        },
        source: {
          format: loaded.format,
          width: loaded.width,
          height: loaded.height,
        },
        appearance: {
          lightBackground: input.lightBg,
          darkBackground: input.darkBg,
        },
        vectorization: {
          engine: input.engine,
          maxColors: Math.max(2, input.maxColors),
        },
        typography: {
          family: "Noto Sans",
          weights: [400, 700],
        },
        zipEnabled: input.zip,
        outputs: expectedPaths.map((relativePath) => ({ relativePath })),
      },
      warnings: [] as string[],
    };
  }

  let workerMeta: Omit<BrandKitWorkerSuccessResponse, "ok"> | null = null;

  const published = await publishDirectoryTransaction({
    outputDir: input.output,
    kind: "brand-kit",
    overwrite: input.overwrite,
    inputPaths: [input.input],
    expectedRelativePaths: expectedPaths,
    ops: runtimeDeps?.publisherOps,
    getBrandKitIntegrity: () =>
      workerMeta
        ? {
            expectedSourceSha256: sourceSha256,
            expectedWorkerManifestSha256: workerMeta.manifestSha256,
            expectedWorkerZipSha256: workerMeta.zipSha256,
            hasZipArchive: input.zip,
          }
        : undefined,
    buildArtifacts: async ({ stagingDir, writeStaged }) => {
      if (runtimeDeps?.inProcessForUnitTest) {
        const bundle = await generateBrandKitArtifacts({
          sourceBuffer: loaded.buffer,
          sourceFormat: loaded.format,
          sourceWidth: loaded.width,
          sourceHeight: loaded.height,
          sourceSha256,
          options: {
            name: normalizedName,
            tagline: normalizedTagline,
            engine: input.engine,
            maxColors: input.maxColors,
            lightBg: input.lightBg,
            darkBg: input.darkBg,
            padding: input.padding,
            iconOnly: input.iconOnly,
            zip: input.zip,
            timeoutMs: input.timeoutMs,
            workerImportUrls: runtimeDeps?.workerImportUrls,
          },
        });
        for (const art of bundle.artifacts) {
          writeStaged(art.relativePath, art.content);
        }
        workerMeta = {
          durationMs: 1,
          manifestSha256: bundle.manifestSha256,
          zipSha256: bundle.zipSha256,
          darkVariant: bundle.darkVariant,
          vectorization: bundle.vectorization,
          iconRegionMode: bundle.iconRegionMode,
          warnings: bundle.warnings,
        };
        return;
      }

      const resp = await runBrandKitChildWorker({
        inputPath: path.resolve(input.input),
        stagingDir,
        sourceFormat: loaded.format,
        sourceWidth: loaded.width,
        sourceHeight: loaded.height,
        sourceSha256,
        options: {
          name: normalizedName,
          tagline: normalizedTagline,
          engine: input.engine,
          maxColors: input.maxColors,
          lightBg: input.lightBg,
          darkBg: input.darkBg,
          padding: input.padding,
          iconOnly: input.iconOnly,
          zip: input.zip,
          timeoutMs: input.timeoutMs,
          workerScriptOverride: runtimeDeps?.workerScriptOverride,
          workerImportUrls: runtimeDeps?.workerImportUrls,
          terminateOpsForTest: runtimeDeps?.terminateOpsForTest,
        },
      });
      workerMeta = {
        durationMs: resp.durationMs,
        manifestSha256: resp.manifestSha256,
        zipSha256: resp.zipSha256,
        darkVariant: resp.darkVariant,
        vectorization: resp.vectorization,
        iconRegionMode: resp.iconRegionMode,
        warnings: resp.warnings,
      };
    },
  });

  const manifestEntry = published.publishedFiles.find(
    (f) => f.relativePath === "brand-kit.json",
  );
  const zipEntry = published.publishedFiles.find((f) => f.relativePath === "brand-kit.zip");

  return {
    data: {
      ...(input.taskId ? { taskId: input.taskId } : {}),
      outputDir: published.resolvedDest,
      dryRun: false,
      brand: {
        ...(normalizedName !== undefined ? { name: normalizedName } : {}),
        ...(normalizedTagline !== undefined ? { tagline: normalizedTagline } : {}),
      },
      source: {
        format: loaded.format,
        width: loaded.width,
        height: loaded.height,
        sha256: sourceSha256,
      },
      appearance: {
        lightBackground: input.lightBg,
        darkBackground: input.darkBg,
        darkVariant: workerMeta!.darkVariant,
      },
      iconExtraction: {
        enabled: input.iconOnly,
        mode: workerMeta!.iconRegionMode,
      },
      vectorization: workerMeta!.vectorization,
      typography: {
        family: "Noto Sans",
        weights: [400, 700],
      },
      manifestPath: manifestEntry?.absolutePath ?? null,
      manifestSha256: manifestEntry?.sha256 ?? null,
      zipEnabled: input.zip,
      zipPath: zipEntry?.absolutePath ?? null,
      zipSha256: zipEntry?.sha256 ?? null,
      durationMs: workerMeta!.durationMs,
      artifactCount: published.publishedFiles.length,
      outputs: published.publishedFiles.map((f) => ({
        path: f.absolutePath,
        relativePath: f.relativePath,
        bytes: f.byteSize,
        sha256: f.sha256,
      })),
    },
    warnings: workerMeta!.warnings,
  };
}
