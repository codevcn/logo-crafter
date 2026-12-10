import { AppError } from "../../errors/codes.js";
import {
  MAX_VECTORIZE_DIMENSION,
  MAX_VECTORIZE_INPUT_BYTES,
  MAX_VECTORIZE_PIXELS,
} from "../../schemas/constants.js";
import type { VectorizeEngine } from "../../schemas/contracts.js";
import { validateRasterBuffer } from "../validation/raster.js";
import { snapSvgPaintColorsToPalette } from "../svg/validate-svg.js";
import { prepareQuantizedRasterForVectorization } from "./quantize.js";
import { runImageTracerEngine } from "./imagetracer-engine.js";
import { runNeplexEngine } from "./neplex-engine.js";

interface WorkerRequest {
  engine: VectorizeEngine;
  maxColors: number;
  imageBase64: string;
}

interface WorkerResponse {
  ok: boolean;
  svg?: string;
  durationMs?: number;
  warnings?: string[];
  code?: "INVALID_INPUT" | "INTERNAL_ERROR";
  message?: string;
}

async function readStdinBounded(maxChars: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    process.stdin.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      total += buf.length;
      if (total > maxChars) {
        reject(new AppError("INVALID_INPUT", "Vectorization worker IPC payload exceeded bounds."));
        return;
      }
      chunks.push(buf);
    });
    process.stdin.on("end", () => {
      resolve(Buffer.concat(chunks, total).toString("utf8"));
    });
    process.stdin.on("error", () => {
      reject(new AppError("INTERNAL_ERROR", "Vectorization worker failed reading stdin payload."));
    });
  });
}

async function main(): Promise<void> {
  const start = Date.now();
  let resp: WorkerResponse;

  try {
    const rawPayload = await readStdinBounded(MAX_VECTORIZE_INPUT_BYTES * 2);
    const req = JSON.parse(rawPayload) as WorkerRequest;
    const imgBuf = Buffer.from(req.imageBase64, "base64");

    await validateRasterBuffer(imgBuf, {
      maxBytes: MAX_VECTORIZE_INPUT_BYTES,
      maxDimension: MAX_VECTORIZE_DIMENSION,
      maxPixels: MAX_VECTORIZE_PIXELS,
      errorMode: "input",
    });

    const quantized = await prepareQuantizedRasterForVectorization(
      imgBuf,
      MAX_VECTORIZE_PIXELS,
      req.maxColors,
    );

    const warnings: string[] = [];
    if (quantized.hadPartialAlpha) {
      warnings.push(
        "Input contains partial transparency gradients; vectorization uses binary alpha thresholding approximation.",
      );
    }

    const rawSvg =
      req.engine === "imagetracer"
        ? runImageTracerEngine(quantized, req.maxColors)
        : await runNeplexEngine(quantized);

    // Ensure unified --max-colors parity across engines without mutating vector geometry
    const svg = snapSvgPaintColorsToPalette(rawSvg, quantized.palette);

    resp = {
      ok: true,
      svg,
      durationMs: Date.now() - start,
      warnings,
    };
  } catch (err) {
    const appErr =
      err instanceof AppError
        ? err
        : new AppError("INTERNAL_ERROR", "Vectorization engine failed unexpectedly.");
    resp = {
      ok: false,
      code: appErr.code === "INVALID_INPUT" ? "INVALID_INPUT" : "INTERNAL_ERROR",
      message: appErr.message,
    };
  }

  process.stdout.write(JSON.stringify(resp) + "\n", () => {
    process.exit(resp.ok ? 0 : 1);
  });
}

void main();
