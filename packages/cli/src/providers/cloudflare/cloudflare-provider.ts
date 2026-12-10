import { AppError } from "../../errors/codes.js";
import { summarizeNumericProviderCodes } from "../../errors/redact.js";
import {
  normalizeRasterToPng,
  validateRasterBuffer,
} from "../../image/validation/raster.js";
import {
  MAX_AUTH_RESPONSE_BYTES,
  MAX_BASE64_CHARS,
  MAX_DECODED_IMAGE_BYTES,
  MAX_DECODED_PIXELS,
  MAX_OUTPUT_DIMENSION,
  MAX_RESPONSE_BYTES,
  MODEL_ID,
  PROVIDER_ID,
} from "../../schemas/constants.js";
import type { CloudflareCredentials } from "../../config/credentials.js";
import type {
  AllowlistedAccountType,
  AllowlistedModelTask,
  AllowlistedTokenStatus,
  ImageProvider,
  ProviderAuthResult,
  ProviderDispatchRequest,
  ProviderImageResponse,
} from "../image-provider.js";
import { executeBoundedHttpRequest, type HttpTransport } from "./http.js";

const ALLOWED_MODEL_TASKS = new Set<string>(["Text-to-Image", "Image-to-Image"]);
const ALLOWED_TOKEN_STATUSES = new Set<string>(["active", "disabled", "expired"]);
const ALLOWED_ACCOUNT_TYPES = new Set<string>(["standard", "enterprise"]);

function allowlistEnum<T extends string>(val: unknown, allowed: Set<string>): T {
  if (typeof val === "string" && allowed.has(val)) {
    return val as T;
  }
  return "unrecognized" as T;
}

const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function decodeStrictBase64Image(raw: unknown): Buffer {
  if (typeof raw !== "string") {
    throw new AppError("MALFORMED_RESPONSE", "Provider JSON response missing result.image string.");
  }
  const compact = raw.replace(/\s+/g, "");
  if (compact.length === 0 || compact.length > MAX_BASE64_CHARS) {
    throw new AppError(
      "MALFORMED_RESPONSE",
      `Provider Base64 image length is empty or exceeds ${MAX_BASE64_CHARS} characters.`,
    );
  }
  if (!STRICT_BASE64_RE.test(compact)) {
    throw new AppError("MALFORMED_RESPONSE", "Provider Base64 image contains invalid characters.");
  }
  const buf = Buffer.from(compact, "base64");
  if (buf.length === 0 || buf.length > MAX_DECODED_IMAGE_BYTES) {
    throw new AppError(
      "MALFORMED_IMAGE",
      `Decoded image byte length (${buf.length}) exceeds ${MAX_DECODED_IMAGE_BYTES} bytes.`,
    );
  }
  return buf;
}

/**
 * Production Cloudflare Workers AI adapter (`@cf/black-forest-labs/flux-2-klein-4b`).
 */
export class CloudflareFluxProvider implements ImageProvider {
  readonly id = PROVIDER_ID;
  readonly model = MODEL_ID;
  private readonly credentials: CloudflareCredentials;
  private readonly transport: HttpTransport;
  private readonly apiBaseUrl: string;

  constructor(options: {
    credentials: CloudflareCredentials;
    transport: HttpTransport;
    apiBaseUrl?: string;
  }) {
    this.credentials = options.credentials;
    this.transport = options.transport;
    this.apiBaseUrl = (options.apiBaseUrl ?? "https://api.cloudflare.com/client/v4").replace(
      /\/+$/,
      "",
    );
  }

  private authHeaders(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.credentials.apiToken}`,
    };
  }

  private async getJsonBounded(
    url: string,
    timeoutMs: number,
  ): Promise<{ ok: boolean; status: number; json: Record<string, unknown> | null }> {
    const res = await executeBoundedHttpRequest({
      transport: this.transport,
      url,
      init: { method: "GET", headers: this.authHeaders() },
      timeoutMs,
      maxResponseBytes: MAX_AUTH_RESPONSE_BYTES,
      overflowErrorCode: "API_ERROR",
    });
    let json: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(res.bodyBytes.toString("utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, json };
  }

  async verifyAuth(timeoutMs = 20_000): Promise<ProviderAuthResult> {
    const accountId = encodeURIComponent(this.credentials.accountId);
    const tokenRes = await this.getJsonBounded(`${this.apiBaseUrl}/user/tokens/verify`, timeoutMs);
    if (tokenRes.status === 401 || tokenRes.status === 403) {
      throw new AppError("AUTH_FAILED", "Cloudflare API token authentication failed.");
    }
    if (tokenRes.status === 429) {
      throw new AppError("RATE_LIMITED", "Cloudflare API token verification was rate-limited.", {
        retryable: true,
      });
    }
    if (!tokenRes.ok || !tokenRes.json || tokenRes.json.success !== true) {
      const codes = summarizeNumericProviderCodes(tokenRes.json?.errors);
      throw new AppError("API_ERROR", "Cloudflare token verification failed.", {
        details: codes.length > 0 ? { providerCodes: codes } : undefined,
      });
    }

    const tokenResult = (tokenRes.json.result ?? {}) as Record<string, unknown>;
    const tokenStatus = allowlistEnum<AllowlistedTokenStatus>(
      tokenResult.status,
      ALLOWED_TOKEN_STATUSES,
    );

    const searchRes = await this.getJsonBounded(
      `${this.apiBaseUrl}/accounts/${accountId}/ai/models/search?search=flux-2-klein-4b`,
      timeoutMs,
    );
    if (searchRes.status === 401 || searchRes.status === 403) {
      throw new AppError("AUTH_FAILED", "Cloudflare Workers AI model catalog access denied.");
    }
    if (searchRes.status === 429) {
      throw new AppError("RATE_LIMITED", "Cloudflare model search was rate-limited.", {
        retryable: true,
      });
    }
    if (!searchRes.ok || !searchRes.json || searchRes.json.success !== true) {
      const codes = summarizeNumericProviderCodes(searchRes.json?.errors);
      throw new AppError("API_ERROR", "Cloudflare Workers AI model search failed.", {
        details: codes.length > 0 ? { providerCodes: codes } : undefined,
      });
    }

    const models = Array.isArray(searchRes.json.result) ? searchRes.json.result : [];
    const matched = models.find(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object" && (item as Record<string, unknown>).name === MODEL_ID,
    );
    const modelTask = matched
      ? allowlistEnum<AllowlistedModelTask>(
          (matched.task as Record<string, unknown> | undefined)?.name ?? matched.task_name,
          ALLOWED_MODEL_TASKS,
        )
      : "unrecognized";

    // Optional read-only account info probe; expected to return 403 on least-privilege tokens.
    let accountInfoOk = false;
    let accountType: AllowlistedAccountType = "unrecognized";
    try {
      const accRes = await this.getJsonBounded(`${this.apiBaseUrl}/accounts/${accountId}`, timeoutMs);
      if (accRes.ok && accRes.json?.success === true) {
        accountInfoOk = true;
        const accResult = (accRes.json.result ?? {}) as Record<string, unknown>;
        accountType = allowlistEnum<AllowlistedAccountType>(accResult.type, ALLOWED_ACCOUNT_TYPES);
      }
    } catch {
      accountInfoOk = false;
      accountType = "unrecognized";
    }

    return {
      tokenVerifyOk: true,
      tokenStatus,
      modelFound: Boolean(matched),
      modelTask,
      accountInfoOk,
      accountType,
      providerReportedUsage: null,
    };
  }

  async dispatchInference(req: ProviderDispatchRequest): Promise<ProviderImageResponse> {
    const startMs = Date.now();
    const form = new FormData();
    form.set("prompt", req.prompt);
    form.set("width", String(req.width));
    form.set("height", String(req.height));
    if (req.seed !== undefined) form.set("seed", String(req.seed));
    if (req.guidance !== undefined) form.set("guidance", String(req.guidance));

    for (let i = 0; i < req.references.length; i++) {
      const ref = req.references[i]!;
      const blob = new Blob([Uint8Array.from(ref.buffer)], { type: ref.mimeType });
      form.set(`input_image_${i}`, blob, `ref-${i}.${ref.format}`);
    }

    const url = `${this.apiBaseUrl}/accounts/${encodeURIComponent(
      this.credentials.accountId,
    )}/ai/run/${MODEL_ID}`;

    const res = await executeBoundedHttpRequest({
      transport: this.transport,
      url,
      init: {
        method: "POST",
        headers: this.authHeaders(),
        body: form,
      },
      timeoutMs: req.timeoutMs,
      maxResponseBytes: MAX_RESPONSE_BYTES,
      overflowErrorCode: "MALFORMED_RESPONSE",
      beforeNetworkSend: req.beforeNetworkSend,
    });
    const { bodyBytes, contentType } = res;

    if (!res.ok) {
      let providerCodes: number[] = [];
      if (contentType.includes("json")) {
        try {
          const parsedErr = JSON.parse(bodyBytes.toString("utf8")) as Record<string, unknown>;
          providerCodes = summarizeNumericProviderCodes(parsedErr.errors);
        } catch {
          providerCodes = [];
        }
      }
      const details = providerCodes.length > 0 ? { providerCodes } : undefined;
      if (res.status === 401 || res.status === 403) {
        throw new AppError("AUTH_FAILED", "Cloudflare API rejected request authentication.", {
          details,
        });
      }
      if (res.status === 429) {
        throw new AppError("RATE_LIMITED", "Cloudflare API returned HTTP 429 rate limit.", {
          retryable: true,
          details,
        });
      }
      throw new AppError("API_ERROR", `Cloudflare API returned HTTP ${res.status}.`, { details });
    }

    let responseMode: "json-base64" | "binary";
    let decodedImageBuffer: Buffer;

    if (contentType.startsWith("image/")) {
      responseMode = "binary";
      if (bodyBytes.length > MAX_DECODED_IMAGE_BYTES) {
        throw new AppError(
          "MALFORMED_IMAGE",
          `Binary response image size exceeds ${MAX_DECODED_IMAGE_BYTES} bytes.`,
        );
      }
      decodedImageBuffer = bodyBytes;
    } else {
      responseMode = "json-base64";
      let envelope: Record<string, unknown>;
      try {
        const parsed = JSON.parse(bodyBytes.toString("utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("invalid object");
        }
        envelope = parsed as Record<string, unknown>;
      } catch {
        throw new AppError("MALFORMED_RESPONSE", "Cloudflare response body is not valid JSON.");
      }

      if (envelope.success !== true) {
        const providerCodes = summarizeNumericProviderCodes(envelope.errors);
        throw new AppError("API_ERROR", "Cloudflare JSON envelope reported failure.", {
          details: providerCodes.length > 0 ? { providerCodes } : undefined,
        });
      }

      const resultObj = envelope.result as Record<string, unknown> | undefined;
      decodedImageBuffer = decodeStrictBase64Image(resultObj?.image);
    }

    const validatedSource = await validateRasterBuffer(decodedImageBuffer, {
      maxBytes: MAX_DECODED_IMAGE_BYTES,
      maxDimension: MAX_OUTPUT_DIMENSION,
      maxPixels: MAX_DECODED_PIXELS,
      expectedWidth: req.width,
      expectedHeight: req.height,
      errorMode: "provider",
    });

    const normalized = await normalizeRasterToPng(decodedImageBuffer, MAX_DECODED_PIXELS);
    const durationMs = Math.max(0, Date.now() - startMs);

    return {
      pngBuffer: normalized.pngBuffer,
      metadata: {
        provider: PROVIDER_ID,
        model: MODEL_ID,
        responseMode,
        sourceFormat: validatedSource.format,
        outputFormat: "png",
        width: normalized.width,
        height: normalized.height,
        byteSize: normalized.pngBuffer.length,
        durationMs,
      },
    };
  }
}
