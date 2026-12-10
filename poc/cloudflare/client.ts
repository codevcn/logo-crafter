import sharp from "sharp";
import { type CloudflareCredentials } from "./credentials.js";
import {
  estimateFluxKleinNeurons,
  type Phase0BudgetGuard,
} from "./budget-guard.js";

export const FLUX_MODEL_ID = "@cf/black-forest-labs/flux-2-klein-4b";
export const MIN_OUTPUT_DIMENSION = 256;
export const MAX_OUTPUT_DIMENSION = 1920;
export const MAX_REFERENCE_DIMENSION = 512;

const ALLOWED_MODEL_TASKS = new Set(["Text-to-Image", "Image-to-Image"]);
const ALLOWED_TOKEN_STATUSES = new Set(["active", "disabled", "expired"]);
const ALLOWED_ACCOUNT_TYPES = new Set(["standard", "enterprise"]);

export interface InputImagePart {
  buffer: Buffer;
  mimeType: string;
  filename: string;
  width?: number;
  height?: number;
}

export interface FluxRequestOptions {
  testId: string;
  prompt: string;
  width?: number;
  height?: number;
  seed?: number;
  guidance?: number;
  inputImages?: InputImagePart[];
  timeoutMs?: number;
}

export type ImageMagicFormat = "png" | "jpeg" | "webp" | "unknown";

export interface FluxSuccessResult {
  imageBuffer: Buffer;
  format: ImageMagicFormat;
  decodedWidth: number;
  decodedHeight: number;
  contentType: string;
  envelopeKeys: string[];
  resultKeys: string[];
  estimatedNeurons: number;
  reservationId: string;
  elapsedMs: number;
  httpStatus: number;
}

export class CloudflareApiError extends Error {
  readonly code: string;
  readonly httpStatus?: number;

  constructor(code: string, message: string, httpStatus?: number) {
    super(message);
    this.name = "CloudflareApiError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function detectImageFormat(buf: Buffer): ImageMagicFormat {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "jpeg";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  return "unknown";
}

function normalizeMimeToFormat(mimeType: string): "png" | "jpeg" | "webp" | null {
  const norm = mimeType.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  if (norm === "image/png") return "png";
  if (norm === "image/jpeg" || norm === "image/jpg") return "jpeg";
  if (norm === "image/webp") return "webp";
  return null;
}

function sanitizeAllowlistedField(
  rawValue: unknown,
  allowed: Set<string>,
  caseInsensitive = false,
): string | undefined {
  if (typeof rawValue !== "string") return undefined;
  const trimmed = rawValue.trim();
  if (!trimmed) return undefined;
  const candidate = caseInsensitive ? trimmed.toLowerCase() : trimmed;
  return allowed.has(candidate) ? candidate : "unrecognized";
}

// Strict allowlist: accept ONLY non-negative integers or 1..6 digit numeric strings;
// never pass arbitrary provider-controlled strings into diagnostics.
export function summarizeProviderErrorCodes(rawBody: string): string {
  try {
    const parsed = JSON.parse(rawBody) as {
      errors?: Array<{ code?: unknown }>;
    };
    if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
      const safeNumericCodes: string[] = [];
      for (const entry of parsed.errors) {
        if (!entry || typeof entry !== "object") continue;
        const c = entry.code;
        if (
          typeof c === "number" &&
          Number.isInteger(c) &&
          c >= 0 &&
          c <= 999_999
        ) {
          safeNumericCodes.push(String(c));
        } else if (typeof c === "string" && /^[0-9]{1,6}$/.test(c.trim())) {
          safeNumericCodes.push(c.trim());
        }
        if (safeNumericCodes.length >= 5) break;
      }
      if (safeNumericCodes.length > 0) {
        return `provider numeric error codes: [${safeNumericCodes.join(", ")}]`;
      }
    }
  } catch {
    // non-JSON provider body omitted
  }
  return "raw provider body and non-numeric strings omitted";
}

export function validateFluxOptions(options: FluxRequestOptions): {
  width: number;
  height: number;
  prompt: string;
  inputImages: InputImagePart[];
  timeoutMs: number;
} {
  const prompt = options.prompt?.trim() ?? "";
  if (!prompt) {
    throw new CloudflareApiError("INVALID_INPUT", "Prompt must be non-empty.");
  }
  const width = options.width ?? 1024;
  const height = options.height ?? 1024;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < MIN_OUTPUT_DIMENSION ||
    width > MAX_OUTPUT_DIMENSION ||
    height < MIN_OUTPUT_DIMENSION ||
    height > MAX_OUTPUT_DIMENSION
  ) {
    throw new CloudflareApiError(
      "INVALID_INPUT",
      `Output dimensions must be integers between ${MIN_OUTPUT_DIMENSION} and ${MAX_OUTPUT_DIMENSION} (got ${width}x${height}).`,
    );
  }

  if (options.seed !== undefined) {
    if (
      !Number.isInteger(options.seed) ||
      options.seed < 0 ||
      options.seed > 4_294_967_295
    ) {
      throw new CloudflareApiError(
        "INVALID_INPUT",
        "Seed must be an integer between 0 and 4294967295.",
      );
    }
  }

  if (options.guidance !== undefined) {
    if (
      typeof options.guidance !== "number" ||
      !Number.isFinite(options.guidance) ||
      options.guidance <= 0 ||
      options.guidance > 30
    ) {
      throw new CloudflareApiError(
        "INVALID_INPUT",
        "Guidance must be a finite number in (0, 30].",
      );
    }
  }

  const timeoutMs = options.timeoutMs ?? 120_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 600_000) {
    throw new CloudflareApiError(
      "INVALID_INPUT",
      "timeoutMs must be an integer between 100 and 600000.",
    );
  }

  const inputImages = options.inputImages ?? [];
  if (inputImages.length > 4) {
    throw new CloudflareApiError(
      "INVALID_INPUT",
      `At most 4 reference images are supported (got ${inputImages.length}).`,
    );
  }

  return { width, height, prompt, inputImages, timeoutMs };
}

async function decodeAndVerifyImageBuffer(
  buf: Buffer,
  errorCode: "INVALID_INPUT" | "MALFORMED_IMAGE",
  contextLabel: string,
): Promise<{
  format: "png" | "jpeg" | "webp";
  width: number;
  height: number;
}> {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new CloudflareApiError(
      errorCode,
      `${contextLabel}: image buffer is empty.`,
    );
  }
  const magicFormat = detectImageFormat(buf);
  if (magicFormat === "unknown") {
    throw new CloudflareApiError(
      errorCode,
      `${contextLabel}: bytes do not match PNG, JPEG, or WebP magic signature.`,
    );
  }

  try {
    const img = sharp(buf, { failOn: "error" });
    const meta = await img.metadata();
    if (
      meta.format !== magicFormat ||
      typeof meta.width !== "number" ||
      !Number.isInteger(meta.width) ||
      meta.width < 1 ||
      typeof meta.height !== "number" ||
      !Number.isInteger(meta.height) ||
      meta.height < 1
    ) {
      throw new CloudflareApiError(
        errorCode,
        `${contextLabel}: decoded metadata is inconsistent or invalid.`,
      );
    }
    await sharp(buf, { failOn: "error" }).raw().toBuffer();
    return {
      format: magicFormat,
      width: meta.width,
      height: meta.height,
    };
  } catch (err) {
    if (err instanceof CloudflareApiError) throw err;
    throw new CloudflareApiError(
      errorCode,
      `${contextLabel}: image failed full binary decode (corrupted or truncated payload).`,
    );
  }
}

async function inspectReferenceImages(
  inputImages: InputImagePart[],
): Promise<Array<{ width: number; height: number }>> {
  const verifiedDimensions: Array<{ width: number; height: number }> = [];

  for (let i = 0; i < inputImages.length; i++) {
    const img = inputImages[i]!;
    if (typeof img.filename !== "string" || !img.filename.trim()) {
      throw new CloudflareApiError(
        "INVALID_INPUT",
        `Reference image [${i}] must include a non-empty filename.`,
      );
    }
    if (img.buffer.length > 20 * 1024 * 1024) {
      throw new CloudflareApiError(
        "INVALID_INPUT",
        `Reference image [${i}] exceeds 20 MiB maximum size.`,
      );
    }
    const declaredFormat = normalizeMimeToFormat(img.mimeType);
    if (!declaredFormat) {
      throw new CloudflareApiError(
        "INVALID_INPUT",
        `Reference image [${i}] has unsupported MIME type.`,
      );
    }

    const decoded = await decodeAndVerifyImageBuffer(
      img.buffer,
      "INVALID_INPUT",
      `Reference image [${i}]`,
    );
    if (decoded.format !== declaredFormat) {
      throw new CloudflareApiError(
        "INVALID_INPUT",
        `Reference image [${i}] MIME type does not match binary format (${decoded.format}).`,
      );
    }
    if (
      decoded.width > MAX_REFERENCE_DIMENSION ||
      decoded.height > MAX_REFERENCE_DIMENSION
    ) {
      throw new CloudflareApiError(
        "INVALID_INPUT",
        `Reference image [${i}] decoded dimensions ${decoded.width}x${decoded.height} exceed Phase 0 verified <=${MAX_REFERENCE_DIMENSION}x${MAX_REFERENCE_DIMENSION} limit. Resize input before edit.`,
      );
    }
    if (
      (img.width !== undefined && img.width !== decoded.width) ||
      (img.height !== undefined && img.height !== decoded.height)
    ) {
      throw new CloudflareApiError(
        "INVALID_INPUT",
        `Reference image [${i}] declared dimensions (${img.width}x${img.height}) do not match decoded binary dimensions (${decoded.width}x${decoded.height}).`,
      );
    }

    verifiedDimensions.push({ width: decoded.width, height: decoded.height });
  }

  return verifiedDimensions;
}

export async function verifyCloudflareAuth(
  creds: CloudflareCredentials,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  modelSearchOk: boolean;
  modelFound: boolean;
  modelTask?: string;
  tokenVerifyOk: boolean;
  tokenStatus?: string;
  accountInfoOk: boolean;
  accountType?: string;
}> {
  const headers = { Authorization: `Bearer ${creds.apiToken}` };
  const modelUrl = `https://api.cloudflare.com/client/v4/accounts/${creds.accountId}/ai/models/search?search=flux-2-klein-4b`;

  let modelRes: Response;
  try {
    modelRes = await fetchImpl(modelUrl, {
      headers,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError");
    throw new CloudflareApiError(
      isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
      isTimeout
        ? "Model catalog discovery timed out."
        : "Model catalog discovery network request failed.",
    );
  }

  if (!modelRes.ok) {
    const bodyText = await modelRes.text().catch(() => "");
    const diag = summarizeProviderErrorCodes(bodyText);
    throw new CloudflareApiError(
      modelRes.status === 401 || modelRes.status === 403
        ? "AUTH_FAILED"
        : "API_ERROR",
      `Model catalog check failed with HTTP ${modelRes.status} (${diag}).`,
      modelRes.status,
    );
  }

  let modelJson: {
    success?: unknown;
    result?: Array<{ name?: unknown; task?: { name?: unknown } }>;
  };
  try {
    modelJson = (await modelRes.json()) as typeof modelJson;
  } catch {
    throw new CloudflareApiError(
      "MALFORMED_RESPONSE",
      "Model catalog response could not be parsed cleanly.",
      modelRes.status,
    );
  }

  const matched = (Array.isArray(modelJson.result) ? modelJson.result : []).find(
    (m) => m && m.name === FLUX_MODEL_ID,
  );
  const modelTask = matched
    ? sanitizeAllowlistedField(matched.task?.name, ALLOWED_MODEL_TASKS, false)
    : undefined;

  let tokenVerifyOk = false;
  let tokenStatus: string | undefined;
  try {
    const tv = await fetchImpl(
      "https://api.cloudflare.com/client/v4/user/tokens/verify",
      { headers, signal: AbortSignal.timeout(10_000) },
    );
    if (tv.ok) {
      const tvJson = (await tv.json()) as {
        success?: unknown;
        result?: { status?: unknown };
      };
      tokenVerifyOk = tvJson.success === true;
      tokenStatus = sanitizeAllowlistedField(
        tvJson.result?.status,
        ALLOWED_TOKEN_STATUSES,
        true,
      );
    }
  } catch {
    // non-fatal; account-scoped tokens may not access user endpoint
  }

  let accountInfoOk = false;
  let accountType: string | undefined;
  try {
    const acc = await fetchImpl(
      `https://api.cloudflare.com/client/v4/accounts/${creds.accountId}`,
      { headers, signal: AbortSignal.timeout(10_000) },
    );
    if (acc.ok) {
      const accJson = (await acc.json()) as {
        success?: unknown;
        result?: { type?: unknown };
      };
      accountInfoOk = accJson.success === true;
      accountType = sanitizeAllowlistedField(
        accJson.result?.type,
        ALLOWED_ACCOUNT_TYPES,
        true,
      );
    }
  } catch {
    // non-fatal; Workers AI Read/Edit token may not include Account Settings Read
  }

  return {
    modelSearchOk: modelJson.success === true,
    modelFound: !!matched,
    modelTask,
    tokenVerifyOk,
    tokenStatus,
    accountInfoOk,
    accountType,
  };
}

export async function runFluxKlein4B(
  creds: CloudflareCredentials,
  options: FluxRequestOptions,
  budgetGuard: Phase0BudgetGuard,
  fetchImpl: typeof fetch = fetch,
): Promise<FluxSuccessResult> {
  const { width, height, prompt, inputImages, timeoutMs } =
    validateFluxOptions(options);

  const verifiedInputDims = await inspectReferenceImages(inputImages);
  const estimatedNeurons = estimateFluxKleinNeurons({
    width,
    height,
    inputDimensions: verifiedInputDims,
  });

  const mode = inputImages.length > 0 ? "edit" : "generate";

  const reservation = await budgetGuard.reserve({
    testId: options.testId,
    mode,
    width,
    height,
    inputImageCount: inputImages.length,
    estimatedNeurons,
  });

  const started = Date.now();
  let settled = false;

  const settleOnce = async (
    outcome: "success" | "api_error" | "timeout" | "malformed",
  ): Promise<void> => {
    if (settled) return;
    settled = true;
    await budgetGuard.settle(reservation.reservationId, {
      outcome,
      elapsedMs: Date.now() - started,
    });
  };

  try {
    const form = new FormData();
    form.append("prompt", prompt);
    form.append("width", String(width));
    form.append("height", String(height));
    if (options.seed !== undefined) form.append("seed", String(options.seed));
    if (options.guidance !== undefined) {
      form.append("guidance", String(options.guidance));
    }
    inputImages.forEach((img, index) => {
      const bytes = new Uint8Array(img.buffer);
      const blob = new Blob([bytes], { type: img.mimeType });
      form.append(`input_image_${index}`, blob, img.filename);
    });

    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${creds.accountId}/ai/run/${FLUX_MODEL_ID}`;

    let res: Response;
    try {
      res = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${creds.apiToken}`,
        },
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      await settleOnce("timeout");
      const isTimeout =
        err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError");
      // Predefined static diagnostic message ONLY (never forward raw err.message / String(err))
      throw new CloudflareApiError(
        isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
        isTimeout
          ? "Cloudflare inference request timed out; conservative usage retained."
          : "Cloudflare inference network request failed; conservative usage retained.",
      );
    }

    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();

    if (!res.ok) {
      const rawBody = await res.text().catch(() => "");
      const diag = summarizeProviderErrorCodes(rawBody);
      // Conservative accounting (A17): keep 100% of reservedNeurons on ALL HTTP errors incl. 401/403/429
      await settleOnce("api_error");

      if (res.status === 401 || res.status === 403) {
        throw new CloudflareApiError(
          "AUTH_FAILED",
          `Authentication failed (HTTP ${res.status}; ${diag}; [REDACTED]; conservative usage retained).`,
          res.status,
        );
      }
      if (res.status === 429) {
        throw new CloudflareApiError(
          "RATE_LIMITED",
          "Rate limit or quota exceeded (HTTP 429). Stopping without blind retries; conservative usage retained.",
          429,
        );
      }
      throw new CloudflareApiError(
        "API_ERROR",
        `Cloudflare API returned HTTP ${res.status} (${diag}); conservative usage retained.`,
        res.status,
      );
    }

    const verifyOutputMatchesRequest = async (
      buf: Buffer,
      label: string,
    ): Promise<{ format: "png" | "jpeg" | "webp"; width: number; height: number }> => {
      const decoded = await decodeAndVerifyImageBuffer(
        buf,
        "MALFORMED_IMAGE",
        label,
      );
      if (decoded.width !== width || decoded.height !== height) {
        throw new CloudflareApiError(
          "MALFORMED_IMAGE",
          `${label}: decoded output dimensions ${decoded.width}x${decoded.height} do not match requested ${width}x${height}.`,
          res.status,
        );
      }
      return decoded;
    };

    if (contentType.startsWith("image/")) {
      let buf: Buffer;
      try {
        buf = Buffer.from(await res.arrayBuffer());
      } catch (err) {
        await settleOnce("timeout");
        const isTimeout =
          err instanceof Error &&
          (err.name === "TimeoutError" || err.name === "AbortError");
        throw new CloudflareApiError(
          isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
          "Failed while reading binary image response stream; conservative usage retained.",
          res.status,
        );
      }

      let decoded: { format: "png" | "jpeg" | "webp"; width: number; height: number };
      try {
        decoded = await verifyOutputMatchesRequest(buf, "Binary response");
      } catch (err) {
        await settleOnce("malformed");
        if (err instanceof CloudflareApiError) {
          throw new CloudflareApiError(err.code, err.message, res.status);
        }
        throw err;
      }

      await settleOnce("success");
      return {
        imageBuffer: buf,
        format: decoded.format,
        decodedWidth: decoded.width,
        decodedHeight: decoded.height,
        contentType,
        envelopeKeys: [],
        resultKeys: ["<binary>"],
        estimatedNeurons: reservation.estimatedNeurons,
        reservationId: reservation.reservationId,
        elapsedMs: Date.now() - started,
        httpStatus: res.status,
      };
    }

    let parsedJson: unknown;
    try {
      parsedJson = await res.json();
    } catch (err) {
      const isTimeout =
        err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError");
      await settleOnce(isTimeout ? "timeout" : "malformed");
      throw new CloudflareApiError(
        isTimeout ? "TIMEOUT" : "MALFORMED_RESPONSE",
        isTimeout
          ? "Timed out reading Cloudflare JSON response body; conservative usage retained."
          : "Cloudflare response was not valid JSON; conservative usage retained.",
        res.status,
      );
    }

    if (
      !parsedJson ||
      typeof parsedJson !== "object" ||
      !("success" in parsedJson) ||
      (parsedJson as { success?: unknown }).success !== true
    ) {
      await settleOnce("malformed");
      throw new CloudflareApiError(
        "MALFORMED_RESPONSE",
        "Cloudflare JSON response reported success !== true (raw body withheld).",
        res.status,
      );
    }

    const envObj = parsedJson as Record<string, unknown>;
    const resultObj =
      envObj.result && typeof envObj.result === "object"
        ? (envObj.result as Record<string, unknown>)
        : null;
    const b64Raw = resultObj?.image;
    if (typeof b64Raw !== "string" || b64Raw.trim().length < 16) {
      await settleOnce("malformed");
      throw new CloudflareApiError(
        "MALFORMED_RESPONSE",
        "Missing or empty result.image Base64 payload.",
        res.status,
      );
    }

    const stripped = b64Raw
      .replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "")
      .replace(/\s+/g, "");
    if (stripped.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(stripped)) {
      await settleOnce("malformed");
      throw new CloudflareApiError(
        "MALFORMED_IMAGE",
        "result.image contains invalid Base64 characters or padding.",
        res.status,
      );
    }

    const imageBuffer = Buffer.from(stripped, "base64");
    let decoded: { format: "png" | "jpeg" | "webp"; width: number; height: number };
    try {
      decoded = await verifyOutputMatchesRequest(
        imageBuffer,
        "Decoded Base64 response",
      );
    } catch (err) {
      await settleOnce("malformed");
      if (err instanceof CloudflareApiError) {
        throw new CloudflareApiError(err.code, err.message, res.status);
      }
      throw err;
    }

    await settleOnce("success");
    return {
      imageBuffer,
      format: decoded.format,
      decodedWidth: decoded.width,
      decodedHeight: decoded.height,
      contentType,
      envelopeKeys: Object.keys(envObj),
      resultKeys: resultObj ? Object.keys(resultObj) : [],
      estimatedNeurons: reservation.estimatedNeurons,
      reservationId: reservation.reservationId,
      elapsedMs: Date.now() - started,
      httpStatus: res.status,
    };
  } finally {
    if (!settled) {
      await settleOnce("api_error").catch(() => {});
    }
  }
}
