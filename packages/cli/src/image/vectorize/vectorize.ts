import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AppError } from "../../errors/codes.js";
import {
  DEFAULT_VECTORIZE_MAX_COLORS,
  DEFAULT_VECTORIZE_TIMEOUT_MS,
  MAX_SVG_OUTPUT_BYTES,
  MAX_VECTORIZE_DIMENSION,
  MAX_VECTORIZE_INPUT_BYTES,
  MAX_VECTORIZE_PIXELS,
} from "../../schemas/constants.js";
import type { VectorizeEngine } from "../../schemas/contracts.js";
import { validateRasterBuffer } from "../validation/raster.js";
import { normalizeVectorizerSvgToRestrictedProfile } from "../svg/validate-svg.js";

export interface VectorizeOptions {
  engine: VectorizeEngine;
  maxColors?: number;
  timeoutMs?: number;
  workerScriptOverride?: string;
  workerImportUrls?: readonly string[];
}

export interface VectorizeResult {
  svg: string;
  engine: VectorizeEngine;
  pathCount: number;
  shapeCount: number;
  colorCount: number;
  byteSize: number;
  durationMs: number;
  viewBox: [number, number, number, number];
  width: number;
  height: number;
  colorsPreview: string[];
  warnings: string[];
}

const WorkerSuccessSchema = z
  .object({
    ok: z.literal(true),
    svg: z.string().min(1).max(MAX_SVG_OUTPUT_BYTES * 2),
    durationMs: z.number().finite().min(0).max(86_400_000),
    warnings: z.array(z.string().min(1).max(512)).max(16),
  })
  .strict();

const WorkerErrorSchema = z
  .object({
    ok: z.literal(false),
    code: z.enum(["INVALID_INPUT", "INTERNAL_ERROR"]),
    message: z.string().min(1).max(256).optional(),
  })
  .strict();

const WorkerResponseSchema = z.discriminatedUnion("ok", [
  WorkerSuccessSchema,
  WorkerErrorSchema,
]);

type WorkerSuccessResponse = z.infer<typeof WorkerSuccessSchema>;

const SAFE_WORKER_ERROR_MESSAGES = new Set<string>([
  "Requested vectorization engine 'neplex' could not be loaded on this platform.",
  "Vectorization engine failed unexpectedly.",
  "Vectorization worker IPC payload exceeded bounds.",
  "Vectorization worker failed reading stdin payload.",
]);

function mapSafeWorkerErrorMessage(
  code: "INVALID_INPUT" | "INTERNAL_ERROR",
  rawMessage?: string,
): string {
  if (rawMessage && SAFE_WORKER_ERROR_MESSAGES.has(rawMessage)) {
    return rawMessage;
  }
  return code === "INVALID_INPUT"
    ? "Vectorization worker rejected the input raster."
    : "Vectorization engine failed cleanly inside worker.";
}

const WORKER_MAX_STDOUT_BYTES = MAX_SVG_OUTPUT_BYTES + 256 * 1024;
const WORKER_MAX_STDERR_BYTES = 16 * 1024;

export function extractWorkerImportArgs(extraImportUrls: readonly string[] = []): string[] {
  const imports: string[] = [];
  const seen = new Set<string>();
  const addImport = (spec: string) => {
    const trimmed = spec.trim();
    if (!trimmed || trimmed === "tsx" || seen.has(trimmed)) return;
    seen.add(trimmed);
    imports.push("--import", trimmed);
  };

  for (let i = 0; i < process.execArgv.length; i++) {
    const arg = process.execArgv[i]!;
    if (arg === "--import" && i + 1 < process.execArgv.length) {
      addImport(process.execArgv[i + 1]!);
      i++;
    } else if (arg.startsWith("--import=")) {
      addImport(arg.slice("--import=".length));
    }
  }
  for (const spec of extraImportUrls) {
    addImport(spec);
  }
  return imports;
}

function findNearestPackageRoot(startDir: string): string {
  let cursor = path.resolve(startDir);
  for (;;) {
    if (fs.existsSync(path.join(cursor, "package.json"))) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return path.resolve(startDir, "../..");
    }
    cursor = parent;
  }
}

export function resolveIsolatedSiblingWorkerCommand(
  callerModuleUrl: string,
  jsWorkerBasename: string,
  tsWorkerBasename: string,
  builtWorkerSegments: readonly string[],
  maxOldSpaceMb: number,
  workerScriptOverride?: string,
  extraImportUrls: readonly string[] = [],
): {
  execPath: string;
  args: string[];
} {
  const importArgs = extractWorkerImportArgs(extraImportUrls);
  const memFlag = `--max-old-space-size=${maxOldSpaceMb}`;
  if (workerScriptOverride) {
    return {
      execPath: process.execPath,
      args: [memFlag, ...importArgs, workerScriptOverride],
    };
  }
  const thisFile = fileURLToPath(callerModuleUrl);
  const thisDir = path.dirname(thisFile);
  if (thisFile.endsWith(".js")) {
    return {
      execPath: process.execPath,
      args: [memFlag, ...importArgs, path.join(thisDir, jsWorkerBasename)],
    };
  }
  const packageRoot = findNearestPackageRoot(thisDir);
  const tsWorker = path.join(thisDir, tsWorkerBasename);
  const tsxCli = path.join(packageRoot, "node_modules", "tsx", "dist", "cli.mjs");
  if (fs.existsSync(tsxCli)) {
    return {
      execPath: process.execPath,
      args: [memFlag, ...importArgs, tsxCli, tsWorker],
    };
  }
  const builtWorker = path.join(packageRoot, ...builtWorkerSegments);
  return {
    execPath: process.execPath,
    args: [memFlag, ...importArgs, builtWorker],
  };
}

function resolveWorkerCommand(
  workerScriptOverride?: string,
  extraImportUrls: readonly string[] = [],
): {
  execPath: string;
  args: string[];
} {
  return resolveIsolatedSiblingWorkerCommand(
    import.meta.url,
    "vectorize-worker.js",
    "vectorize-worker.ts",
    ["dist", "image", "vectorize", "vectorize-worker.js"],
    512,
    workerScriptOverride,
    extraImportUrls,
  );
}

export function createCleanWorkerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    const upper = k.toUpperCase();
    if (upper.includes("CLOUDFLARE") || upper.includes("LOGO_CRAFTER") || upper.includes("TOKEN")) {
      continue;
    }
    env[k] = v;
  }
  return env;
}

export type WorkerIpcErrorCode =
  | "INVALID_INPUT"
  | "INTERNAL_ERROR"
  | "MALFORMED_IMAGE"
  | "IO_ERROR"
  | "FILE_EXISTS";

/**
 * Shared bounded JSON-over-stdio worker runner with hard SIGKILL timeout enforcement (`D03`, `D12`).
 */
export async function runBoundedJsonWorkerProcess<TSuccess extends { ok: true }>(params: {
  execPath: string;
  args: string[];
  stdinPayload: string;
  timeoutMs: number;
  maxStdoutBytes: number;
  maxStderrBytes: number;
  label: string;
  responseSchema: z.ZodType<
    TSuccess | { ok: false; code: WorkerIpcErrorCode; message?: string }
  >;
  mapErrorMessage: (code: WorkerIpcErrorCode, rawMessage?: string) => string;
}): Promise<TSuccess> {
  return new Promise<TSuccess>((resolve, reject) => {
    const child = spawn(params.execPath, params.args, {
      env: createCleanWorkerEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;

    const finishError = (err: AppError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore already-exited child
      }
      reject(err);
    };

    // Keep timer referenced so standalone Promise-chain parent cannot exit silently before deadline (B15 invariant)
    const timer = setTimeout(() => {
      finishError(
        new AppError(
          "TIMEOUT",
          `${params.label} child process exceeded ${params.timeoutMs}ms deadline and was terminated.`,
          { retryable: true },
        ),
      );
    }, params.timeoutMs);

    child.stdout.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      stdoutBytes += buf.length;
      if (stdoutBytes > params.maxStdoutBytes) {
        finishError(
          new AppError(
            "INVALID_INPUT",
            `${params.label} worker output exceeded ${params.maxStdoutBytes} bytes IPC limit.`,
          ),
        );
        return;
      }
      stdoutChunks.push(buf);
    });

    child.stderr.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      stderrBytes += buf.length;
      if (stderrBytes > params.maxStderrBytes) {
        finishError(
          new AppError("INTERNAL_ERROR", `${params.label} worker emitted excessive stderr diagnostics.`),
        );
      }
    });

    child.on("error", () => {
      finishError(new AppError("INTERNAL_ERROR", `Failed to start ${params.label.toLowerCase()} child process.`));
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      if (signal !== null) {
        reject(
          new AppError(
            "INTERNAL_ERROR",
            `${params.label} child process terminated abnormally by signal (${signal}).`,
          ),
        );
        return;
      }

      const rawStdout = Buffer.concat(stdoutChunks, stdoutBytes).toString("utf8").trim();
      if (!rawStdout) {
        reject(
          new AppError(
            "INTERNAL_ERROR",
            `${params.label} child process exited (${code ?? "unknown"}) without returning output.`,
          ),
        );
        return;
      }

      let parsedUnknown: unknown;
      try {
        parsedUnknown = JSON.parse(rawStdout) as unknown;
      } catch {
        reject(
          new AppError(
            "INTERNAL_ERROR",
            `${params.label} child process returned malformed IPC payload.`,
          ),
        );
        return;
      }

      const validated = params.responseSchema.safeParse(parsedUnknown);
      if (!validated.success) {
        reject(
          new AppError(
            "INTERNAL_ERROR",
            `${params.label} child process returned an invalid IPC response schema.`,
          ),
        );
        return;
      }

      const parsed = validated.data;
      if (!parsed.ok) {
        reject(
          new AppError(
            parsed.code,
            params.mapErrorMessage(parsed.code, parsed.message),
          ),
        );
        return;
      }

      if (code !== 0) {
        reject(
          new AppError(
            "INTERNAL_ERROR",
            `${params.label} child process exited abnormally (code ${code ?? "unknown"}) after emitting output.`,
          ),
        );
        return;
      }

      resolve(parsed);
    });

    child.stdin.on("error", () => {
      // Child may exit early on synthetic fault tests; close handler reports outcome.
    });
    child.stdin.end(params.stdinPayload);
  });
}

/**
 * Vectorize a validated raster image in an isolated standalone child process (`D03`, `D11`)
 * with bounded IPC, `<= 60_000 ms` execution deadline, restricted static SVG verification,
 * unified `--max-colors`, and non-empty vector enforcement.
 */
export async function vectorizeRasterBuffer(
  inputBuffer: Buffer,
  options: VectorizeOptions,
): Promise<VectorizeResult> {
  const maxColors = options.maxColors ?? DEFAULT_VECTORIZE_MAX_COLORS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_VECTORIZE_TIMEOUT_MS;

  const info = await validateRasterBuffer(inputBuffer, {
    maxBytes: MAX_VECTORIZE_INPUT_BYTES,
    maxDimension: MAX_VECTORIZE_DIMENSION,
    maxPixels: MAX_VECTORIZE_PIXELS,
    errorMode: "input",
  });

  const { execPath, args } = resolveWorkerCommand(
    options.workerScriptOverride,
    options.workerImportUrls,
  );
  const workerPayload = JSON.stringify({
    engine: options.engine,
    maxColors,
    imageBase64: inputBuffer.toString("base64"),
  });

  const rawResp = await runBoundedJsonWorkerProcess<WorkerSuccessResponse>({
    execPath,
    args,
    stdinPayload: workerPayload,
    timeoutMs,
    maxStdoutBytes: WORKER_MAX_STDOUT_BYTES,
    maxStderrBytes: WORKER_MAX_STDERR_BYTES,
    label: "Vectorization",
    responseSchema: WorkerResponseSchema,
    mapErrorMessage: (code, msg) =>
      mapSafeWorkerErrorMessage(
        code === "INVALID_INPUT" ? "INVALID_INPUT" : "INTERNAL_ERROR",
        msg,
      ),
  });

  if (typeof rawResp.svg !== "string" || rawResp.svg.trim().length === 0) {
    throw new AppError("INTERNAL_ERROR", "Vectorization engine produced an empty SVG payload.");
  }

  const normalized = normalizeVectorizerSvgToRestrictedProfile(rawResp.svg, info.width, info.height);
  if (normalized.inspection.pathCount <= 0 || normalized.inspection.shapeCount <= 0) {
    throw new AppError(
      "INVALID_INPUT",
      "Vectorization produced zero vector shapes; refusing empty SVG output.",
    );
  }
  if (normalized.inspection.colorsPreview.length > maxColors) {
    throw new AppError(
      "INTERNAL_ERROR",
      `Vectorized SVG paint count (${normalized.inspection.colorsPreview.length}) exceeded --max-colors (${maxColors}).`,
    );
  }

  return {
    svg: normalized.svg,
    engine: options.engine,
    pathCount: normalized.inspection.pathCount,
    shapeCount: normalized.inspection.shapeCount,
    colorCount: normalized.inspection.colorsPreview.length,
    byteSize: normalized.inspection.byteSize,
    durationMs: rawResp.durationMs,
    viewBox: normalized.inspection.viewBox,
    width: normalized.inspection.width,
    height: normalized.inspection.height,
    colorsPreview: normalized.inspection.colorsPreview,
    warnings: rawResp.warnings,
  };
}
