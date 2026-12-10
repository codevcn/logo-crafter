import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import sharp from "sharp";
import { z } from "zod";
import { AppError, type ErrorCode } from "../errors/codes.js";
import { extractPaletteFromRasterBuffer } from "../image/palette/extract-palette.js";
import {
  createCleanWorkerEnv,
  resolveIsolatedSiblingWorkerCommand,
  vectorizeRasterBuffer,
} from "../image/vectorize/vectorize.js";
import {
  DEFAULT_BRAND_KIT_TIMEOUT_MS,
  DEFAULT_DARK_BACKGROUND,
  DEFAULT_ICON_1024_PADDING,
  DEFAULT_LIGHT_BACKGROUND,
  MAX_KIT_ARTIFACTS,
  MAX_KIT_CONTENT_BYTES,
  MAX_KIT_TOTAL_OUTPUT_BYTES,
  MAX_VECTORIZE_DIMENSION,
  MAX_VECTORIZE_INPUT_BYTES,
  MAX_VECTORIZE_PIXELS,
  MAX_VECTORIZE_TIMEOUT_MS,
  MAX_ZIP_OUTPUT_BYTES,
  MAX_ZIP_UNCOMPRESSED_BYTES,
} from "../schemas/constants.js";
import type { VectorizeEngine } from "../schemas/contracts.js";
import {
  buildBrandColorTokens,
  buildBrandKitManifestBuffer,
  buildBrandKitReadme,
  type BrandKitManifestBuildParams,
  type StagedArtifactInput,
} from "./artifact-manifest.js";
import { generateLogoVariants, type DarkVariantMetadata } from "./dark-variant.js";
import { generateFaviconBundle, renderSquareAssetWithPadding } from "./favicon.js";
import { extractIconRegionConservative } from "./icon-region.js";
import { generateSocialAssets } from "./social.js";
import { generateBrandGuidePdf } from "./style-guide.js";
import {
  loadBundledFonts,
  validateAndNormalizeBrandText,
} from "./typography.js";
import { buildDeterministicBrandKitZip } from "./zip-writer.js";

export interface ProcessTreeTerminateOps {
  confirmTimeoutMs?: number;
  posixGracefulMs?: number;
  pollIntervalMs?: number;
  isPosixGroupAlive?: (pgid: number) => boolean;
  runWindowsTaskkill?: (
    pid: number,
    timeoutMs: number,
  ) => Promise<{ ok: boolean; notFound: boolean; timedOut: boolean }>;
}

export interface BrandKitOptions {
  name?: string;
  tagline?: string;
  engine: VectorizeEngine;
  maxColors: number;
  lightBg?: string;
  darkBg?: string;
  padding?: number;
  iconOnly?: boolean;
  zip?: boolean;
  timeoutMs?: number;
  workerScriptOverride?: string;
  workerImportUrls?: readonly string[];
  terminateOpsForTest?: ProcessTreeTerminateOps;
}

export interface GeneratedBrandKitBundle {
  artifacts: Array<{
    role: string;
    relativePath: string;
    mediaType: string;
    width?: number;
    height?: number;
    content: Buffer;
  }>;
  manifestSha256: string;
  zipSha256: string | null;
  darkVariant: DarkVariantMetadata;
  vectorization: {
    engine: VectorizeEngine;
    maxColors: number;
    pathCount: number;
    shapeCount: number;
    byteSize: number;
    sourceWidth: number;
    sourceHeight: number;
    tracedWidth: number;
    tracedHeight: number;
  };
  iconRegionMode: string;
  warnings: string[];
}

const BrandKitWorkerSuccessSchema = z
  .object({
    ok: z.literal(true),
    durationMs: z.number().finite().min(0).max(86_400_000),
    manifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    zipSha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    darkVariant: z.object({
      recolorApplied: z.boolean(),
      recoloredPixelFraction: z.number().min(0).max(1),
      chromaticColorsPreserved: z.boolean(),
      background: z.string().regex(/^#[0-9A-F]{6}$/),
    }),
    vectorization: z.object({
      engine: z.enum(["imagetracer", "neplex"]),
      maxColors: z.number().int().min(2).max(16),
      pathCount: z.number().int().positive(),
      shapeCount: z.number().int().positive(),
      byteSize: z.number().int().positive(),
      sourceWidth: z.number().int().positive(),
      sourceHeight: z.number().int().positive(),
      tracedWidth: z.number().int().positive(),
      tracedHeight: z.number().int().positive(),
    }),
    iconRegionMode: z.string().min(1).max(64),
    warnings: z.array(z.string().min(1).max(512)).max(32),
  })
  .strict();

const BrandKitWorkerErrorSchema = z
  .object({
    ok: z.literal(false),
    code: z.enum([
      "INVALID_INPUT",
      "INTERNAL_ERROR",
      "MALFORMED_IMAGE",
      "IO_ERROR",
      "FILE_EXISTS",
      "TIMEOUT",
    ]),
    message: z.string().min(1).max(512).optional(),
  })
  .strict();

const BrandKitWorkerResponseSchema = z.discriminatedUnion("ok", [
  BrandKitWorkerSuccessSchema,
  BrandKitWorkerErrorSchema,
]);

export type BrandKitWorkerSuccessResponse = z.infer<typeof BrandKitWorkerSuccessSchema>;

export interface StagedArtifactBudgetDescriptor {
  relativePath: string;
  byteSize: number;
}

/**
 * Enforce Brand Kit count, per-artifact, cumulative non-archive (`128 MiB`, including `--no-zip`
 * uncompressed parity), and cumulative total (`256 MiB`) limits BEFORE writing to staging disk (`A07`).
 */
export function assertStagedArtifactsWithinBudgets(
  artifacts: readonly StagedArtifactBudgetDescriptor[],
  includeZip: boolean,
): { contentBytes: number; totalBytes: number } {
  if (artifacts.length === 0 || artifacts.length > MAX_KIT_ARTIFACTS) {
    throw new AppError(
      "INVALID_INPUT",
      `Brand Kit artifact count (${artifacts.length}) exceeds ${MAX_KIT_ARTIFACTS}-artifact limit.`,
    );
  }
  const nonArchiveCap = includeZip
    ? MAX_KIT_CONTENT_BYTES
    : Math.min(MAX_KIT_CONTENT_BYTES, MAX_ZIP_UNCOMPRESSED_BYTES);

  let contentBytes = 0;
  let totalBytes = 0;
  for (const art of artifacts) {
    if (!art.relativePath || !Number.isFinite(art.byteSize) || art.byteSize < 0) {
      throw new AppError("INVALID_INPUT", "Invalid staged Brand Kit artifact descriptor.");
    }
    if (art.relativePath !== "brand-kit.zip") {
      if (art.byteSize > nonArchiveCap) {
        throw new AppError(
          "INVALID_INPUT",
          `Brand Kit artifact ${art.relativePath} (${art.byteSize} bytes) exceeds ${nonArchiveCap}-byte limit.`,
        );
      }
      contentBytes += art.byteSize;
      if (contentBytes > nonArchiveCap) {
        throw new AppError(
          "INVALID_INPUT",
          `Brand Kit non-archive staged content (${contentBytes} bytes) exceeds ${nonArchiveCap}-byte limit.`,
        );
      }
    } else if (art.byteSize > MAX_ZIP_OUTPUT_BYTES) {
      throw new AppError(
        "INVALID_INPUT",
        `Brand Kit archive (${art.byteSize} bytes) exceeds ${MAX_ZIP_OUTPUT_BYTES}-byte limit.`,
      );
    }

    totalBytes += art.byteSize;
    if (totalBytes > MAX_KIT_TOTAL_OUTPUT_BYTES) {
      throw new AppError(
        "INVALID_INPUT",
        `Brand Kit total staged output (${totalBytes} bytes) exceeds ${MAX_KIT_TOTAL_OUTPUT_BYTES}-byte limit.`,
      );
    }
  }
  return { contentBytes, totalBytes };
}

const SAFE_BRAND_KIT_ERROR_PREFIXES = [
  "Source artwork has no visible foreground pixels",
  "Brand name ",
  "Brand text ",
  "Brand Kit artifact ",
  "Brand Kit non-archive ",
  "Brand Kit total ",
  "Brand Kit archive ",
  "Tagline ",
  "Could not reliably separate an isolated icon region",
  "Unable to reliably isolate an icon region",
  "Extracted icon PNG exceeds",
  "ICO ",
  "Generated favicon.ico",
  "Generated brand-guide.pdf",
  "Generated brand-kit.zip",
  "Brand kit ZIP ",
  "ZIP entry ",
  "Total uncompressed ZIP ",
  "Requested vectorization engine ",
  "Vectorization ",
  "Input ",
] as const;

function mapSafeBrandKitErrorMessage(
  code: ErrorCode,
  rawMessage?: string,
): string {
  if (rawMessage && SAFE_BRAND_KIT_ERROR_PREFIXES.some((p) => rawMessage.startsWith(p))) {
    return rawMessage;
  }
  switch (code) {
    case "TIMEOUT":
      return "Brand Kit or nested vectorization exceeded processing timeout.";
    case "INVALID_INPUT":
      return "Brand Kit worker rejected the input or text parameters.";
    case "MALFORMED_IMAGE":
      return "Brand Kit worker could not decode or process the raster image.";
    case "IO_ERROR":
      return "Brand Kit worker failed staging output artifacts safely.";
    case "FILE_EXISTS":
      return "Brand Kit worker encountered a conflicting destination file.";
    default:
      return "Brand Kit processing engine failed cleanly inside worker.";
  }
}

async function prepareBoundedRasterForVectorize(
  pngBuffer: Buffer,
  width: number,
  height: number,
): Promise<{ buffer: Buffer; tracedWidth: number; tracedHeight: number }> {
  let working = pngBuffer;
  let curW = width;
  let curH = height;

  if (
    curW > MAX_VECTORIZE_DIMENSION ||
    curH > MAX_VECTORIZE_DIMENSION ||
    curW * curH > MAX_VECTORIZE_PIXELS
  ) {
    working = await sharp(working)
      .ensureAlpha()
      .resize({
        width: MAX_VECTORIZE_DIMENSION,
        height: MAX_VECTORIZE_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .png({ compressionLevel: 9 })
      .toBuffer();
    const meta = await sharp(working).metadata();
    curW = meta.width ?? curW;
    curH = meta.height ?? curH;
  }

  for (let step = 0; step < 3 && working.byteLength > MAX_VECTORIZE_INPUT_BYTES; step++) {
    const nextMax = Math.max(256, Math.floor(Math.max(curW, curH) * 0.75));
    working = await sharp(working)
      .ensureAlpha()
      .resize({
        width: nextMax,
        height: nextMax,
        fit: "inside",
        withoutEnlargement: true,
      })
      .png({ compressionLevel: 9 })
      .toBuffer();
    const meta = await sharp(working).metadata();
    curW = meta.width ?? curW;
    curH = meta.height ?? curH;
  }

  if (working.byteLength > MAX_VECTORIZE_INPUT_BYTES) {
    throw new AppError(
      "INVALID_INPUT",
      `Vectorization-prepared artwork still exceeds ${MAX_VECTORIZE_INPUT_BYTES} bytes.`,
    );
  }

  return { buffer: working, tracedWidth: curW, tracedHeight: curH };
}

/**
 * Pure deterministic in-memory Brand Kit generation pipeline (`D01`–`D10`).
 * Invoked directly in unit tests and executed inside `brand-kit-worker` in production for
 * true OS-level SIGKILL deadline enforcement (`D12`).
 */
export async function generateBrandKitArtifacts(params: {
  sourceBuffer: Buffer;
  sourceFormat: string;
  sourceWidth: number;
  sourceHeight: number;
  sourceSha256: string;
  options: BrandKitOptions;
}): Promise<GeneratedBrandKitBundle> {
  const { options } = params;
  const fonts = loadBundledFonts();
  const normalizedName =
    options.name !== undefined
      ? validateAndNormalizeBrandText(options.name, "name", fonts)
      : undefined;
  const normalizedTagline =
    options.tagline !== undefined
      ? validateAndNormalizeBrandText(options.tagline, "tagline", fonts)
      : undefined;

  const lightBg = (options.lightBg ?? DEFAULT_LIGHT_BACKGROUND).toUpperCase();
  const darkBg = (options.darkBg ?? DEFAULT_DARK_BACKGROUND).toUpperCase();
  const includeZip = options.zip ?? true;
  const timeoutMs = options.timeoutMs ?? DEFAULT_BRAND_KIT_TIMEOUT_MS;

  const variants = await generateLogoVariants(params.sourceBuffer, { lightBg, darkBg });
  if (variants.transparentInkPolarity === "empty-transparent") {
    throw new AppError(
      "INVALID_INPUT",
      "Source artwork has no visible foreground pixels for Brand Kit generation.",
    );
  }

  const warnings = [...variants.warnings];
  const paletteResult = await extractPaletteFromRasterBuffer(
    variants.transparentPngBuffer,
    options.maxColors,
  );
  for (const w of paletteResult.warnings) {
    warnings.push(w);
  }

  let iconSourcePng = variants.transparentPngBuffer;
  let iconRegionMode = "none";
  if (options.iconOnly) {
    const extracted = await extractIconRegionConservative(variants.transparentPngBuffer);
    iconSourcePng = extracted.croppedPngBuffer;
    iconRegionMode = extracted.mode;
  }

  const icon1024Padding = options.padding ?? DEFAULT_ICON_1024_PADDING;
  const icon1024Buffer = await renderSquareAssetWithPadding(
    iconSourcePng,
    1024,
    icon1024Padding,
    { r: 0, g: 0, b: 0, alpha: 0 },
  );

  // Reuse already-extracted iconSourcePng inside favicon bundle (no duplicate extraction)
  const faviconBundle = await generateFaviconBundle(iconSourcePng, {
    background: "transparent",
    padding: options.padding,
    iconOnly: false,
    name: normalizedName,
  });

  const vectorizeMaxColors = Math.max(2, options.maxColors);
  const preparedForVec = await prepareBoundedRasterForVectorize(
    variants.transparentPngBuffer,
    variants.width,
    variants.height,
  );
  const vecResult = await vectorizeRasterBuffer(preparedForVec.buffer, {
    engine: options.engine,
    maxColors: vectorizeMaxColors,
    timeoutMs: Math.min(timeoutMs, MAX_VECTORIZE_TIMEOUT_MS),
    workerImportUrls: options.workerImportUrls,
  });
  for (const w of vecResult.warnings) {
    warnings.push(w);
  }
  const logoSvgBuffer = Buffer.from(vecResult.svg, "utf8");

  const social = await generateSocialAssets({
    avatarSourcePng: iconSourcePng,
    bannerLogoPng: variants.transparentPngBuffer,
    lightBg,
    palette: paletteResult.colors,
    padding: options.padding,
    normalizedName,
    normalizedTagline,
    fonts,
  });

  const { tokensJsonBuffer, tokensCssBuffer } = buildBrandColorTokens({
    paletteColors: paletteResult.colors,
    lightBg,
    darkBg,
  });

  const manifestParams: BrandKitManifestBuildParams = {
    brandName: normalizedName,
    tagline: normalizedTagline,
    sourceFormat: params.sourceFormat,
    sourceWidth: params.sourceWidth,
    sourceHeight: params.sourceHeight,
    sourceSha256: params.sourceSha256,
    transparentInkPolarity: variants.transparentInkPolarity,
    lightBg,
    darkBg,
    darkVariant: variants.darkVariant,
    engine: options.engine,
    paletteMaxColors: options.maxColors,
    vectorizeMaxColors,
    tracedWidth: preparedForVec.tracedWidth,
    tracedHeight: preparedForVec.tracedHeight,
    iconOnly: Boolean(options.iconOnly),
    iconRegionMode,
    paletteColors: paletteResult.colors,
    warnings,
    hasZipArchive: includeZip,
  };

  const pdfBuffer = await generateBrandGuidePdf({
    brandName: normalizedName,
    tagline: normalizedTagline,
    sourceFormat: params.sourceFormat,
    sourceWidth: params.sourceWidth,
    sourceHeight: params.sourceHeight,
    lightBg,
    darkBg,
    engine: options.engine,
    palette: paletteResult.colors,
    lightPngBuffer: variants.lightPngBuffer,
    darkPngBuffer: variants.darkPngBuffer,
    transparentPngBuffer: variants.transparentPngBuffer,
    darkVariant: variants.darkVariant,
    hasZipArchive: includeZip,
    fonts,
  });

  const readmeBuffer = buildBrandKitReadme(manifestParams);

  const coreArtifacts: StagedArtifactInput[] = [
    {
      role: "logo.transparent",
      relativePath: "logos/logo-transparent.png",
      mediaType: "image/png",
      width: variants.width,
      height: variants.height,
      content: variants.transparentPngBuffer,
    },
    {
      role: "logo.light",
      relativePath: "logos/logo-light.png",
      mediaType: "image/png",
      width: variants.width,
      height: variants.height,
      content: variants.lightPngBuffer,
    },
    {
      role: "logo.dark",
      relativePath: "logos/logo-dark.png",
      mediaType: "image/png",
      width: variants.width,
      height: variants.height,
      content: variants.darkPngBuffer,
    },
    {
      role: "logo.svg",
      relativePath: "logos/logo.svg",
      mediaType: "image/svg+xml",
      width: Math.round(vecResult.width),
      height: Math.round(vecResult.height),
      content: logoSvgBuffer,
    },
    {
      role: "logo.icon1024",
      relativePath: "logos/icon-1024.png",
      mediaType: "image/png",
      width: 1024,
      height: 1024,
      content: icon1024Buffer,
    },
    ...faviconBundle.files.map((f) => ({
      role: `favicon.${f.relativePath.replace(/\./g, "_").replace(/-/g, "_")}`,
      relativePath: `favicons/${f.relativePath}`,
      mediaType: f.mediaType,
      width: f.width,
      height: f.height,
      content: f.content,
    })),
    {
      role: "social.avatar",
      relativePath: "social/avatar-400x400.png",
      mediaType: "image/png",
      width: 400,
      height: 400,
      content: social.avatar400,
    },
    {
      role: "social.og",
      relativePath: "social/og-1200x630.png",
      mediaType: "image/png",
      width: 1200,
      height: 630,
      content: social.og1200x630,
    },
    {
      role: "social.banner",
      relativePath: "social/banner-1500x500.png",
      mediaType: "image/png",
      width: 1500,
      height: 500,
      content: social.banner1500x500,
    },
    {
      role: "tokens.json",
      relativePath: "tokens/brand-colors.json",
      mediaType: "application/json",
      content: tokensJsonBuffer,
    },
    {
      role: "tokens.css",
      relativePath: "tokens/brand-colors.css",
      mediaType: "text/css",
      content: tokensCssBuffer,
    },
    {
      role: "document.styleGuidePdf",
      relativePath: "brand-guide.pdf",
      mediaType: "application/pdf",
      content: pdfBuffer,
    },
    {
      role: "document.readme",
      relativePath: "README.md",
      mediaType: "text/markdown",
      content: readmeBuffer,
    },
  ];

  const manifestBuffer = buildBrandKitManifestBuffer(manifestParams, coreArtifacts);
  const manifestSha256 = crypto.createHash("sha256").update(manifestBuffer).digest("hex");

  const fullArtifacts: StagedArtifactInput[] = [
    ...coreArtifacts,
    {
      role: "manifest.json",
      relativePath: "brand-kit.json",
      mediaType: "application/json",
      content: manifestBuffer,
    },
  ];

  let zipSha256: string | null = null;
  if (includeZip) {
    const zipBuffer = await buildDeterministicBrandKitZip(
      fullArtifacts.map((item) => ({
        relativePath: item.relativePath,
        content: item.content,
      })),
    );
    zipSha256 = crypto.createHash("sha256").update(zipBuffer).digest("hex");
    fullArtifacts.push({
      role: "archive.zip",
      relativePath: "brand-kit.zip",
      mediaType: "application/zip",
      content: zipBuffer,
    });
  }

  return {
    artifacts: fullArtifacts,
    manifestSha256,
    zipSha256,
    darkVariant: variants.darkVariant,
    vectorization: {
      engine: options.engine,
      maxColors: vectorizeMaxColors,
      pathCount: vecResult.pathCount,
      shapeCount: vecResult.shapeCount,
      byteSize: vecResult.byteSize,
      sourceWidth: variants.width,
      sourceHeight: variants.height,
      tracedWidth: preparedForVec.tracedWidth,
      tracedHeight: preparedForVec.tracedHeight,
    },
    iconRegionMode,
    warnings,
  };
}

function tryFindLivePosixGroupPids(pgid: number): { readable: boolean; pids: number[] } {
  const live: number[] = [];
  let entries: string[];
  try {
    entries = fs.readdirSync("/proc");
  } catch {
    return { readable: false, pids: live };
  }
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${name}/stat`, "utf8");
      const rparen = stat.lastIndexOf(")");
      if (rparen < 0) continue;
      const fields = stat.slice(rparen + 2).trim().split(/\s+/);
      const state = fields[0];
      const entryPgrp = Number(fields[2]);
      if (entryPgrp === pgid && state !== "Z" && state !== "X") {
        live.push(Number(name));
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" || code === "ESRCH") {
        // Process vanished cleanly while scanning
        continue;
      }
      // Permission/inspection errors should conservatively fail closed (`readable: false`)
      return { readable: false, pids: live };
    }
  }
  return { readable: true, pids: live };
}

function defaultIsPosixGroupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ESRCH") {
      return false;
    }
    return true;
  }

  // On Linux, ignore exited/unreaped zombie (`Z`/`X`) entries that cannot execute
  const scan = tryFindLivePosixGroupPids(pgid);
  if (!scan.readable) {
    return true;
  }
  return scan.pids.length > 0;
}

async function defaultRunWindowsTaskkill(
  pid: number,
  timeoutMs: number,
): Promise<{ ok: boolean; notFound: boolean; timedOut: boolean }> {
  return await new Promise((resolve) => {
    let settled = false;
    let stderrText = "";
    const finish = (res: { ok: boolean; notFound: boolean; timedOut: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(tkTimer);
      resolve(res);
    };

    let tk: ReturnType<typeof spawn>;
    try {
      tk = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch {
      finish({ ok: false, notFound: false, timedOut: false });
      return;
    }

    // Keep timer referenced while taskkill completion is pending (`B12`/`A14`)
    const tkTimer = setTimeout(() => {
      try {
        tk.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish({ ok: false, notFound: false, timedOut: true });
    }, timeoutMs);

    tk.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderrText.length < 4096) {
        stderrText += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : chunk;
      }
    });
    tk.once("error", () => {
      finish({ ok: false, notFound: false, timedOut: false });
    });
    tk.once("close", (code, signal) => {
      const notFound = code === 128 && /not found|no running instance/i.test(stderrText);
      finish({
        ok: code === 0 && signal === null,
        notFound,
        timedOut: false,
      });
    });
  });
}

export async function terminateProcessTreeAndAwaitExit(
  child: ReturnType<typeof spawn>,
  confirmTimeoutMsArg = 3_000,
  ops?: ProcessTreeTerminateOps,
): Promise<boolean> {
  const pid = child.pid;
  if (!pid) {
    return true;
  }
  const confirmTimeoutMs = ops?.confirmTimeoutMs ?? confirmTimeoutMsArg;

  if (process.platform === "win32") {
    // NEVER early-confirm whole-tree termination merely because direct child already exited (`A14`).
    // Always run/await taskkill confirmation or timeout to `false` (`terminationUnconfirmed`).
    const runTaskkill = ops?.runWindowsTaskkill ?? defaultRunWindowsTaskkill;
    return await new Promise<boolean>((resolve) => {
      let finished = false;
      let directClosed = child.exitCode !== null || child.signalCode !== null;
      let taskkillSettled = false;
      let taskkillOk = false;

      const finish = (confirmed: boolean) => {
        if (finished) return;
        finished = true;
        child.off("close", onClose);
        clearTimeout(confirmTimer);
        resolve(confirmed);
      };

      const tryComplete = () => {
        if (directClosed && taskkillSettled) {
          finish(taskkillOk);
        }
      };

      const onClose = () => {
        directClosed = true;
        tryComplete();
      };
      if (!directClosed) {
        child.once("close", onClose);
      }

      // Referenced deadline handle preserves standalone Node event loop liveness (`B12`/`A14`)
      const confirmTimer = setTimeout(() => {
        finish(false);
      }, confirmTimeoutMs);

      void runTaskkill(pid, confirmTimeoutMs).then((res) => {
        taskkillSettled = true;
        taskkillOk = res.ok && !res.timedOut;
        if (!taskkillOk) {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
        tryComplete();
      });
    });
  }

  // POSIX process-group branch (`A12`, `A14` / `B11`, `B12`):
  // Wait for BOTH direct child close AND confirmation that no live non-zombie group members remain;
  // keep deadline/escalation/polling timers referenced while pending so standalone Node CLIs never exit prematurely.
  const isGroupAlive = ops?.isPosixGroupAlive ?? defaultIsPosixGroupAlive;
  const posixGracefulMs =
    ops?.posixGracefulMs ?? Math.min(150, Math.max(20, Math.floor(confirmTimeoutMs / 3)));
  const pollIntervalMs = ops?.pollIntervalMs ?? 20;

  if ((child.exitCode !== null || child.signalCode !== null) && !isGroupAlive(pid)) {
    return true;
  }

  return await new Promise<boolean>((resolve) => {
    let finished = false;
    let directClosed = child.exitCode !== null || child.signalCode !== null;
    let escalated = false;

    const finish = (confirmed: boolean) => {
      if (finished) return;
      finished = true;
      child.off("close", onClose);
      clearTimeout(confirmTimer);
      clearTimeout(escalateTimer);
      clearInterval(pollTimer);
      resolve(confirmed);
    };

    const sendSigkill = () => {
      if (escalated) return;
      escalated = true;
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
      if (!ops?.isPosixGroupAlive) {
        const scan = tryFindLivePosixGroupPids(pid);
        for (const livePid of scan.pids) {
          try {
            process.kill(livePid, "SIGKILL");
          } catch {
            // ignore
          }
        }
      }
    };

    const checkDone = () => {
      if (finished) return;
      if (directClosed && !isGroupAlive(pid)) {
        finish(true);
      }
    };

    const onClose = () => {
      directClosed = true;
      checkDone();
    };
    if (!directClosed) {
      child.once("close", onClose);
    }

    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }

    // Referenced timers ensure standalone callers complete escalation & promise resolution cleanly
    const escalateTimer = setTimeout(() => {
      if (finished) return;
      if (!directClosed || isGroupAlive(pid)) {
        sendSigkill();
        checkDone();
      }
    }, posixGracefulMs);

    const pollTimer = setInterval(() => {
      checkDone();
    }, pollIntervalMs);

    const confirmTimer = setTimeout(() => {
      if (directClosed && !isGroupAlive(pid)) {
        finish(true);
        return;
      }
      finish(false);
    }, confirmTimeoutMs);

    checkDone();
  });
}

async function runBoundedBrandKitWorkerProcess(params: {
  execPath: string;
  args: readonly string[];
  stdinPayload: string;
  timeoutMs: number;
  maxStdoutBytes: number;
  maxStderrBytes: number;
  terminateOpsForTest?: ProcessTreeTerminateOps;
}): Promise<BrandKitWorkerSuccessResponse> {
  return await new Promise<BrandKitWorkerSuccessResponse>((resolve, reject) => {
    let settled = false;
    let killing = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];

    const child = spawn(params.execPath, [...params.args], {
      cwd: process.cwd(),
      env: createCleanWorkerEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });

    const failAndKill = (code: ErrorCode, message: string) => {
      if (settled || killing) return;
      killing = true;
      clearTimeout(timer);
      void terminateProcessTreeAndAwaitExit(child, 3_000, params.terminateOpsForTest).then(
        (confirmed) => {
          if (settled) return;
          settled = true;
          const appErr = new AppError(code, message) as AppError & {
            terminationUnconfirmed?: boolean;
          };
          if (!confirmed) {
            appErr.terminationUnconfirmed = true;
          }
          reject(appErr);
        },
      );
    };

    const timer = setTimeout(() => {
      failAndKill(
        "TIMEOUT",
        `Brand Kit worker exceeded ${params.timeoutMs}ms timeout limit.`,
      );
    }, params.timeoutMs);

    child.stdout.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      stdoutBytes += buf.length;
      if (stdoutBytes > params.maxStdoutBytes) {
        failAndKill("INTERNAL_ERROR", "Brand Kit worker exceeded maximum stdout IPC byte limit.");
        return;
      }
      stdoutChunks.push(buf);
    });

    child.stderr.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      stderrBytes += buf.length;
      if (stderrBytes > params.maxStderrBytes) {
        failAndKill("INTERNAL_ERROR", "Brand Kit worker exceeded stderr byte limit.");
      }
    });

    child.once("error", () => {
      if (settled || killing) return;
      settled = true;
      clearTimeout(timer);
      reject(new AppError("INTERNAL_ERROR", "Failed to spawn Brand Kit worker process."));
    });

    child.stdin.on("error", () => {
      // Handled via child close/timeout
    });

    child.once("close", (code, signal) => {
      if (settled || killing) return;
      settled = true;
      clearTimeout(timer);

      if (signal !== null) {
        reject(new AppError("INTERNAL_ERROR", "Brand Kit worker terminated unexpectedly by signal."));
        return;
      }

      const rawStdout = Buffer.concat(stdoutChunks, stdoutBytes).toString("utf8").trim();
      if (!rawStdout) {
        reject(new AppError("INTERNAL_ERROR", "Brand Kit worker exited without a response payload."));
        return;
      }

      let rawJson: unknown;
      try {
        rawJson = JSON.parse(rawStdout);
      } catch {
        reject(new AppError("INTERNAL_ERROR", "Brand Kit worker emitted malformed JSON IPC payload."));
        return;
      }

      const parsed = BrandKitWorkerResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        reject(new AppError("INTERNAL_ERROR", "Brand Kit worker emitted invalid IPC response shape."));
        return;
      }

      if (!parsed.data.ok) {
        const mappedMsg = mapSafeBrandKitErrorMessage(parsed.data.code, parsed.data.message);
        reject(new AppError(parsed.data.code, mappedMsg));
        return;
      }

      if (code !== 0) {
        reject(new AppError("INTERNAL_ERROR", "Brand Kit worker exited non-zero after ok response."));
        return;
      }

      resolve(parsed.data);
    });

    child.stdin.end(params.stdinPayload, "utf8");
  });
}

/**
 * Execute the Brand Kit pipeline inside a bounded isolated child process (`D12`) so deadlines
 * cleanly terminate the process tree and await confirmed exit before staging cleanup (`A08`).
 */
export async function runBrandKitChildWorker(params: {
  inputPath: string;
  stagingDir: string;
  sourceFormat: string;
  sourceWidth: number;
  sourceHeight: number;
  sourceSha256: string;
  options: BrandKitOptions;
}): Promise<BrandKitWorkerSuccessResponse> {
  const timeoutMs = params.options.timeoutMs ?? DEFAULT_BRAND_KIT_TIMEOUT_MS;
  const { execPath, args } = resolveIsolatedSiblingWorkerCommand(
    import.meta.url,
    "brand-kit-worker.js",
    "brand-kit-worker.ts",
    ["dist", "brand-kit", "brand-kit-worker.js"],
    1024,
    params.options.workerScriptOverride,
    params.options.workerImportUrls,
  );

  const workerPayload = JSON.stringify({
    inputPath: params.inputPath,
    stagingDir: params.stagingDir,
    sourceFormat: params.sourceFormat,
    sourceWidth: params.sourceWidth,
    sourceHeight: params.sourceHeight,
    sourceSha256: params.sourceSha256,
    options: {
      name: params.options.name,
      tagline: params.options.tagline,
      engine: params.options.engine,
      maxColors: params.options.maxColors,
      lightBg: params.options.lightBg,
      darkBg: params.options.darkBg,
      padding: params.options.padding,
      iconOnly: params.options.iconOnly,
      zip: params.options.zip,
      timeoutMs,
      workerImportUrls: params.options.workerImportUrls,
    },
  });

  return runBoundedBrandKitWorkerProcess({
    execPath,
    args,
    stdinPayload: workerPayload,
    timeoutMs,
    maxStdoutBytes: 256 * 1024,
    maxStderrBytes: 32 * 1024,
    terminateOpsForTest: params.options.terminateOpsForTest,
  });
}
