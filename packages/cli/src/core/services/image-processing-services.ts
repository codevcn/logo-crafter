import { AppError } from "../../errors/codes.js";
import { removeBackgroundDeterministic } from "../../image/background/remove-bg.js";
import {
  extractPaletteFromRasterBuffer,
  formatPaletteCss,
} from "../../image/palette/extract-palette.js";
import { resizeImageBuffer } from "../../image/resize/resize-image.js";
import { loadAndValidateLocalRaster } from "../../image/validation/raster.js";
import { vectorizeRasterBuffer } from "../../image/vectorize/vectorize.js";
import {
  MAX_LOCAL_INPUT_BYTES,
  MAX_LOCAL_INPUT_DIMENSION,
  MAX_LOCAL_INPUT_PIXELS,
  MAX_VECTORIZE_DIMENSION,
  MAX_VECTORIZE_INPUT_BYTES,
  MAX_VECTORIZE_PIXELS,
  SCHEMA_VERSION,
} from "../../schemas/constants.js";
import {
  PaletteCommandInputSchema,
  RemoveBgCommandInputSchema,
  ResizeCommandInputSchema,
  VectorizeCommandInputSchema,
  type PaletteDocument,
} from "../../schemas/contracts.js";
import { resolveSingleOutputPath, writeOutputFileSafe } from "../../storage/fs-safe.js";

/**
 * Orchestrate `logocrafter remove-bg` completely offline with zero ledger/credential coupling (`D05`, `D06`).
 */
export async function runRemoveBgService(rawInput: unknown) {
  const parsed = RemoveBgCommandInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(
      "INVALID_INPUT",
      parsed.error.issues[0]?.message ?? "Invalid remove-bg options.",
    );
  }
  const d = parsed.data;
  const outPath = resolveSingleOutputPath(d.output, ".png", d.overwrite, [d.input]);
  const loaded = await loadAndValidateLocalRaster(d.input, {
    maxBytes: MAX_LOCAL_INPUT_BYTES,
    maxDimension: MAX_LOCAL_INPUT_DIMENSION,
    maxPixels: MAX_LOCAL_INPUT_PIXELS,
  });

  if (d.dryRun) {
    return {
      data: {
        ...(d.taskId ? { taskId: d.taskId } : {}),
        dryRun: true,
        plannedOutput: outPath,
        input: {
          width: loaded.width,
          height: loaded.height,
          format: loaded.format,
          byteSize: loaded.byteSize,
        },
        options: {
          tolerance: d.tolerance,
          featherRings: d.featherRings,
          clearPockets: d.clearPockets,
        },
      },
      warnings: [] as string[],
    };
  }

  const res = await removeBackgroundDeterministic(loaded.buffer, {
    tolerance: d.tolerance,
    featherRings: d.featherRings,
    clearPockets: d.clearPockets,
  });

  writeOutputFileSafe(outPath, res.pngBuffer, d.overwrite);

  return {
    data: {
      ...(d.taskId ? { taskId: d.taskId } : {}),
      dryRun: false,
      output: {
        path: outPath,
        width: res.width,
        height: res.height,
        format: "png" as const,
        byteSize: res.byteSize,
      },
      processingApplied: res.processingApplied,
      skipReason: res.skipReason,
      referenceBg: res.referenceBg,
      adaptiveTolerance: res.adaptiveTolerance,
      transparentFractionBefore: res.transparentFractionBefore,
      transparentFractionAfter: res.transparentFractionAfter,
      clearedPixels: res.clearedPixels,
      pocketsClearedCount: res.pocketsClearedCount,
    },
    warnings: res.warnings,
  };
}

/**
 * Orchestrate `logocrafter resize` completely offline with zero ledger/credential coupling (`D05`, `D07`).
 */
export async function runResizeService(rawInput: unknown) {
  const parsed = ResizeCommandInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(
      "INVALID_INPUT",
      parsed.error.issues[0]?.message ?? "Invalid resize options.",
    );
  }
  const d = parsed.data;
  const outPath = resolveSingleOutputPath(d.output, ".png", d.overwrite, [d.input]);
  const loaded = await loadAndValidateLocalRaster(d.input, {
    maxBytes: MAX_LOCAL_INPUT_BYTES,
    maxDimension: MAX_LOCAL_INPUT_DIMENSION,
    maxPixels: MAX_LOCAL_INPUT_PIXELS,
  });

  if (d.dryRun) {
    return {
      data: {
        ...(d.taskId ? { taskId: d.taskId } : {}),
        dryRun: true,
        plannedOutput: outPath,
        mode: d.mode,
        target: {
          width: d.width,
          height: d.height,
          background: d.background,
        },
        input: {
          width: loaded.width,
          height: loaded.height,
          format: loaded.format,
          byteSize: loaded.byteSize,
        },
      },
      warnings: [] as string[],
    };
  }

  const res = await resizeImageBuffer(loaded.buffer, {
    mode: d.mode,
    width: d.width,
    height: d.height,
    background: d.background,
  });

  writeOutputFileSafe(outPath, res.pngBuffer, d.overwrite);

  return {
    data: {
      ...(d.taskId ? { taskId: d.taskId } : {}),
      dryRun: false,
      output: {
        path: outPath,
        width: res.width,
        height: res.height,
        format: "png" as const,
        byteSize: res.byteSize,
      },
      mode: res.mode,
      background: res.background,
    },
    warnings: [] as string[],
  };
}

/**
 * Orchestrate `logocrafter palette` completely offline with optional `.json` or `.css` token export (`D05`, `D09`).
 */
export async function runPaletteService(rawInput: unknown) {
  const parsed = PaletteCommandInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(
      "INVALID_INPUT",
      parsed.error.issues[0]?.message ?? "Invalid palette options.",
    );
  }
  const d = parsed.data;
  const outPath = d.output
    ? resolveSingleOutputPath(
        d.output,
        d.format === "css" ? ".css" : ".json",
        d.overwrite,
        [d.input],
      )
    : undefined;

  const loaded = await loadAndValidateLocalRaster(d.input, {
    maxBytes: MAX_LOCAL_INPUT_BYTES,
    maxDimension: MAX_LOCAL_INPUT_DIMENSION,
    maxPixels: MAX_LOCAL_INPUT_PIXELS,
  });

  if (d.dryRun) {
    return {
      data: {
        ...(d.taskId ? { taskId: d.taskId } : {}),
        dryRun: true,
        ...(outPath ? { plannedOutput: outPath } : {}),
        format: d.format,
        maxColors: d.maxColors,
        input: {
          width: loaded.width,
          height: loaded.height,
          format: loaded.format,
          byteSize: loaded.byteSize,
        },
      },
      warnings: [] as string[],
    };
  }

  const { colors, warnings } = await extractPaletteFromRasterBuffer(loaded.buffer, d.maxColors);
  const doc: PaletteDocument = {
    schemaVersion: SCHEMA_VERSION,
    colorSpace: "srgb",
    colors,
  };

  let outputInfo: { path: string; format: "json" | "css"; byteSize: number } | undefined;
  if (outPath) {
    const serialized =
      d.format === "css" ? formatPaletteCss(colors) : JSON.stringify(doc, null, 2) + "\n";
    writeOutputFileSafe(outPath, serialized, d.overwrite);
    outputInfo = {
      path: outPath,
      format: d.format,
      byteSize: Buffer.byteLength(serialized, "utf8"),
    };
  }

  return {
    data: {
      ...(d.taskId ? { taskId: d.taskId } : {}),
      dryRun: false,
      schemaVersion: doc.schemaVersion,
      colorSpace: doc.colorSpace,
      format: d.format,
      colors: doc.colors,
      ...(outputInfo ? { output: outputInfo } : {}),
    },
    warnings,
  };
}

/**
 * Orchestrate `logocrafter vectorize` completely offline via child-process isolation (`D03`, `D05`, `D11`).
 */
export async function runVectorizeService(
  rawInput: unknown,
  opts: { workerScriptOverride?: string; workerImportUrls?: readonly string[] } = {},
) {
  const parsed = VectorizeCommandInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(
      "INVALID_INPUT",
      parsed.error.issues[0]?.message ?? "Invalid vectorize options.",
    );
  }
  const d = parsed.data;
  const outPath = resolveSingleOutputPath(d.output, ".svg", d.overwrite, [d.input]);
  const loaded = await loadAndValidateLocalRaster(d.input, {
    maxBytes: MAX_VECTORIZE_INPUT_BYTES,
    maxDimension: MAX_VECTORIZE_DIMENSION,
    maxPixels: MAX_VECTORIZE_PIXELS,
  });

  if (d.dryRun) {
    return {
      data: {
        ...(d.taskId ? { taskId: d.taskId } : {}),
        dryRun: true,
        plannedOutput: outPath,
        engine: d.engine,
        maxColors: d.maxColors,
        timeoutMs: d.timeoutMs,
        input: {
          width: loaded.width,
          height: loaded.height,
          format: loaded.format,
          byteSize: loaded.byteSize,
        },
      },
      warnings: [] as string[],
    };
  }

  const res = await vectorizeRasterBuffer(loaded.buffer, {
    engine: d.engine,
    maxColors: d.maxColors,
    timeoutMs: d.timeoutMs,
    workerScriptOverride: opts.workerScriptOverride,
    workerImportUrls: opts.workerImportUrls,
  });

  writeOutputFileSafe(outPath, res.svg, d.overwrite);

  return {
    data: {
      ...(d.taskId ? { taskId: d.taskId } : {}),
      dryRun: false,
      output: {
        path: outPath,
        format: "svg" as const,
        byteSize: res.byteSize,
        width: res.width,
        height: res.height,
      },
      engine: res.engine,
      pathCount: res.pathCount,
      shapeCount: res.shapeCount,
      colorCount: res.colorCount,
      byteSize: res.byteSize,
      durationMs: res.durationMs,
      viewBox: res.viewBox,
      colorsPreview: res.colorsPreview,
    },
    warnings: res.warnings,
  };
}
