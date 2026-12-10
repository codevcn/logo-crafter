import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { AppError } from "../errors/codes.js";
import { loadAndValidateLocalRaster } from "../image/validation/raster.js";
import {
  MAX_BRAND_INPUT_BYTES,
  MAX_BRAND_INPUT_DIMENSION,
  MAX_BRAND_INPUT_PIXELS,
  MAX_BRAND_KIT_TIMEOUT_MS,
  MAX_PALETTE_COLORS,
  MIN_TIMEOUT_MS,
} from "../schemas/constants.js";
import { ensureDirSafe } from "../storage/fs-safe.js";
import {
  assertStagedArtifactsWithinBudgets,
  generateBrandKitArtifacts,
} from "./brand-kit.js";

const WorkerInputSchema = z
  .object({
    inputPath: z.string().min(1),
    stagingDir: z.string().min(1),
    sourceFormat: z.string().min(1),
    sourceWidth: z.number().int().positive(),
    sourceHeight: z.number().int().positive(),
    sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
    options: z.object({
      name: z.string().optional(),
      tagline: z.string().optional(),
      engine: z.enum(["imagetracer", "neplex"]),
      maxColors: z.number().int().min(1).max(MAX_PALETTE_COLORS),
      lightBg: z.string().optional(),
      darkBg: z.string().optional(),
      padding: z.number().finite().min(0).max(0.3).optional(),
      iconOnly: z.boolean().optional(),
      zip: z.boolean().optional(),
      timeoutMs: z.number().int().min(MIN_TIMEOUT_MS).max(MAX_BRAND_KIT_TIMEOUT_MS),
      workerImportUrls: z.array(z.string().min(1)).optional(),
    }),
  })
  .strict();

function readBoundedStdinUtf8(maxBytes = 256 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    process.stdin.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      total += buf.length;
      if (total > maxBytes) {
        reject(new AppError("INVALID_INPUT", "Brand Kit worker IPC payload exceeded bounds."));
        return;
      }
      chunks.push(buf);
    });
    process.stdin.on("error", () => {
      reject(new AppError("INTERNAL_ERROR", "Brand Kit worker failed reading stdin payload."));
    });
    process.stdin.on("end", () => {
      resolve(Buffer.concat(chunks, total).toString("utf8"));
    });
  });
}

function writeStagedArtifactFile(stagingDir: string, relativePath: string, content: Buffer): void {
  const norm = relativePath.replace(/\\/g, "/");
  if (!norm || norm.startsWith("/") || norm.includes("..")) {
    throw new AppError("INVALID_INPUT", "Brand Kit worker attempted invalid staging relative path.");
  }
  const absStaging = path.resolve(stagingDir);
  const absTarget = path.resolve(absStaging, norm);
  if (!absTarget.startsWith(absStaging + path.sep)) {
    throw new AppError("INVALID_INPUT", "Brand Kit worker output escaped staging directory.");
  }
  ensureDirSafe(path.dirname(absTarget));
  let fd: number | undefined;
  try {
    fd = fs.openSync(absTarget, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC, 0o644);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
  } catch {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    throw new AppError("IO_ERROR", "Brand Kit worker failed writing staged output artifact.");
  }
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  let shuttingDown = false;
  process.once("SIGTERM", () => {
    shuttingDown = true;
    process.exit(143);
  });

  try {
    const rawStdin = await readBoundedStdinUtf8();
    const parsedInput = WorkerInputSchema.parse(JSON.parse(rawStdin));
    const deadlineAt = startedAt + parsedInput.options.timeoutMs;

    const loaded = await loadAndValidateLocalRaster(parsedInput.inputPath, {
      maxBytes: MAX_BRAND_INPUT_BYTES,
      maxDimension: MAX_BRAND_INPUT_DIMENSION,
      maxPixels: MAX_BRAND_INPUT_PIXELS,
    });
    const actualSha256 = crypto.createHash("sha256").update(loaded.buffer).digest("hex");
    if (
      loaded.format !== parsedInput.sourceFormat ||
      loaded.width !== parsedInput.sourceWidth ||
      loaded.height !== parsedInput.sourceHeight ||
      actualSha256 !== parsedInput.sourceSha256
    ) {
      throw new AppError(
        "INVALID_INPUT",
        "Input source file changed or mismatched validated source identity before worker execution.",
      );
    }

    const remainingBeforeGen = deadlineAt - Date.now();
    if (remainingBeforeGen <= 0 || shuttingDown) {
      throw new AppError("TIMEOUT", "Brand Kit worker exceeded deadline before generation.");
    }

    const bundle = await generateBrandKitArtifacts({
      sourceBuffer: loaded.buffer,
      sourceFormat: loaded.format,
      sourceWidth: loaded.width,
      sourceHeight: loaded.height,
      sourceSha256: actualSha256,
      options: {
        ...parsedInput.options,
        timeoutMs: Math.max(MIN_TIMEOUT_MS, remainingBeforeGen),
      },
    });

    if (shuttingDown || Date.now() > deadlineAt) {
      throw new AppError("TIMEOUT", "Brand Kit worker exceeded deadline before staging writes.");
    }

    // Enforce aggregate artifact count, per-artifact, content (128 MiB incl. --no-zip) & total (256 MiB)
    // limits BEFORE writing any staged file to disk (`A07`)!
    const includeZip = parsedInput.options.zip ?? true;
    assertStagedArtifactsWithinBudgets(
      bundle.artifacts.map((art) => ({
        relativePath: art.relativePath,
        byteSize: art.content.byteLength,
      })),
      includeZip,
    );

    for (const art of bundle.artifacts) {
      if (shuttingDown) {
        throw new AppError("TIMEOUT", "Brand Kit worker terminated during staging write.");
      }
      writeStagedArtifactFile(parsedInput.stagingDir, art.relativePath, art.content);
    }

    process.stdout.write(
      JSON.stringify({
        ok: true,
        durationMs: Math.max(1, Date.now() - startedAt),
        manifestSha256: bundle.manifestSha256,
        zipSha256: bundle.zipSha256,
        darkVariant: bundle.darkVariant,
        vectorization: bundle.vectorization,
        iconRegionMode: bundle.iconRegionMode,
        warnings: bundle.warnings,
      }),
    );
  } catch (err) {
    const code = err instanceof AppError ? err.code : "INTERNAL_ERROR";
    const safeCode =
      code === "INVALID_INPUT" ||
      code === "MALFORMED_IMAGE" ||
      code === "IO_ERROR" ||
      code === "FILE_EXISTS" ||
      code === "TIMEOUT"
        ? code
        : "INTERNAL_ERROR";
    process.stdout.write(
      JSON.stringify({
        ok: false,
        code: safeCode,
        message: err instanceof Error ? err.message.slice(0, 500) : "Brand Kit worker failed cleanly.",
      }),
    );
  }
}

void main();
