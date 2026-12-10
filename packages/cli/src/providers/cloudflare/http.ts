import { AppError } from "../../errors/codes.js";

export interface HttpTransport {
  fetch(url: string, init: RequestInit): Promise<Response>;
}

export const NATIVE_FETCH_TRANSPORT: HttpTransport = {
  fetch: (url, init) => globalThis.fetch(url, init),
};

export interface BoundedHttpRequestOptions {
  transport: HttpTransport;
  url: string;
  init: RequestInit;
  timeoutMs: number;
  maxResponseBytes: number;
  overflowErrorCode?: "MALFORMED_RESPONSE" | "API_ERROR";
  beforeNetworkSend?: () => Promise<void>;
}

export interface BoundedHttpResponse {
  ok: boolean;
  status: number;
  contentType: string;
  bodyBytes: Buffer;
}

function makeTimeoutError(): AppError {
  return new AppError("TIMEOUT", "Cloudflare Workers AI HTTP request timed out.");
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(makeTimeoutError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(makeTimeoutError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

const STREAM_CANCEL_GRACE_MS = 10;

async function cancelStreamBounded(
  target: { cancel(reason?: unknown): Promise<unknown> } | null | undefined,
): Promise<void> {
  if (!target) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const cancelPromise = Promise.resolve(target.cancel());
    // Prevent unhandledRejection if underlying stream rejects after bounded wait ends.
    cancelPromise.catch(() => {});
    await Promise.race([
      cancelPromise.then(() => undefined),
      new Promise<void>((resolve) => {
        // Keep the 10ms grace timer referenced so standalone CLI event loops settle TIMEOUT cleanly.
        timer = setTimeout(resolve, STREAM_CANCEL_GRACE_MS);
      }),
    ]);
  } catch {
    // Ignore synchronous cancellation failures cleanly
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function readResponseStreamBounded(
  response: Response,
  maxBytes: number,
  overflowErrorCode: "MALFORMED_RESPONSE" | "API_ERROR",
  signal: AbortSignal,
): Promise<Buffer> {
  const rawContentLen = response.headers?.get("content-length");
  if (rawContentLen) {
    const parsedLen = Number.parseInt(rawContentLen, 10);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      await cancelStreamBounded(response.body);
      throw new AppError(
        overflowErrorCode,
        `Upstream HTTP response exceeded maximum allowed size (${maxBytes} bytes).`,
      );
    }
  }

  if (!response.body) {
    const ab = await raceWithAbort(response.arrayBuffer(), signal);
    if (ab.byteLength > maxBytes) {
      throw new AppError(
        overflowErrorCode,
        `Upstream HTTP response exceeded maximum allowed size (${maxBytes} bytes).`,
      );
    }
    return Buffer.from(ab);
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let readerCancelled = false;

  try {
    for (;;) {
      const { done, value } = await raceWithAbort(reader.read(), signal);
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        readerCancelled = true;
        await cancelStreamBounded(reader);
        throw new AppError(
          overflowErrorCode,
          `Upstream HTTP response stream exceeded ${maxBytes} bytes.`,
        );
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } catch (err) {
    if (!readerCancelled) {
      readerCancelled = true;
      await cancelStreamBounded(reader);
    }
    if (err instanceof AppError) throw err;
    if (signal.aborted || (err as { name?: string })?.name === "AbortError") {
      throw makeTimeoutError();
    }
    throw new AppError(
      "NETWORK_ERROR",
      "Network stream error occurred while reading upstream response.",
    );
  }

  return Buffer.concat(chunks, totalBytes);
}

/**
 * Execute an HTTP request with a single unified deadline covering pre-send checks,
 * transport response headers, AND complete bounded response-body streaming.
 */
export async function executeBoundedHttpRequest(
  options: BoundedHttpRequestOptions,
): Promise<BoundedHttpResponse> {
  if (options.beforeNetworkSend) {
    await options.beforeNetworkSend();
  }

  const overflowCode = options.overflowErrorCode ?? "MALFORMED_RESPONSE";
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, options.timeoutMs);

  try {
    const response = await raceWithAbort(
      options.transport.fetch(options.url, {
        ...options.init,
        signal: controller.signal,
      }),
      controller.signal,
    );
    const contentType = (response.headers?.get("content-type") ?? "").toLowerCase();
    const bodyBytes = await readResponseStreamBounded(
      response,
      options.maxResponseBytes,
      overflowCode,
      controller.signal,
    );
    return {
      ok: response.ok,
      status: response.status,
      contentType,
      bodyBytes,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (controller.signal.aborted || (err as { name?: string })?.name === "AbortError") {
      throw makeTimeoutError();
    }
    throw new AppError(
      "NETWORK_ERROR",
      "Network transport error occurred while calling Cloudflare Workers AI.",
    );
  } finally {
    clearTimeout(timer);
  }
}
