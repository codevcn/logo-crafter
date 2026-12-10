import fs from "node:fs";
import http, { get as httpGet, request as httpRequest } from "node:http";
import https, { get as httpsGet, request as httpsRequest } from "node:https";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApplication } from "../../src/composition-root.js";
import { runCliWithApp } from "../../src/cli/commands/register-commands.js";
import { detectMagicRasterFormat } from "../../src/image/validation/raster.js";
import { CloudflareFluxProvider } from "../../src/providers/cloudflare/cloudflare-provider.js";
import {
  executeBoundedHttpRequest,
  type HttpTransport,
} from "../../src/providers/cloudflare/http.js";
import type { QuotaRecord } from "../../src/quota/ledger-schema.js";
import { MAX_SEED } from "../../src/schemas/constants.js";
import { createSolidRaster } from "../fixtures/raster-fixtures.js";

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("Expected promise to reject, but it resolved.");
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Stage 4 & 5 Integration Tests: HTTP, LIMIT, SEC, Partial Batch, R25", () => {
  it("HTTP-01 & SEC-01 & R25: zero native fetch leak, static diagnostics, allowlisted metadata, conservative 401/429/timeout/mismatch", async () => {
    const stateDir = makeTempDir("lc-int-state-");
    const outDir = makeTempDir("lc-int-out-");

    const origFetch = globalThis.fetch;
    let nativeFetchCalls = 0;
    globalThis.fetch = (async () => {
      nativeFetchCalls += 1;
      throw new Error("OFFLINE_GUARD_VIOLATION: real network must not run in offline tests");
    }) as typeof fetch;

    try {
      const validPng256 = await createSolidRaster(256, 256, "png");
      const validJpg1024 = await createSolidRaster(1024, 1024, "jpeg");
      const wrongDimPng = await createSolidRaster(512, 512, "png");
      const logs: string[] = [];

      let mode:
        | "auth-weird"
        | "401"
        | "429"
        | "500-raw-secret"
        | "timeout"
        | "net-err"
        | "dim-mismatch"
        | "ok-jpeg-extra-keys" = "auth-weird";
      let httpCallCount = 0;

      const mockTransport: HttpTransport = {
        fetch: async (url) => {
          httpCallCount += 1;
          if (url.includes("/user/tokens/verify")) {
            return new Response(
              JSON.stringify({
                success: true,
                result: { status: "secret_custom_status_marker" },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (url.includes("/ai/models/search")) {
            return new Response(
              JSON.stringify({
                success: true,
                result: [
                  {
                    name: "@cf/black-forest-labs/flux-2-klein-4b",
                    task: { name: "custom_weird_task_marker" },
                  },
                ],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (url.includes("/accounts/") && !url.includes("/ai/run/")) {
            return new Response(
              JSON.stringify({
                success: true,
                result: { type: "custom_account_type_marker" },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }

          if (mode === "401") {
            return new Response(
              JSON.stringify({ success: false, errors: [{ code: 10000, message: "secret_raw_auth_err" }] }),
              { status: 401, headers: { "content-type": "application/json" } },
            );
          }
          if (mode === "429") {
            return new Response(
              JSON.stringify({ success: false, errors: [{ code: 3040, message: "rate limited" }] }),
              { status: 429, headers: { "content-type": "application/json" } },
            );
          }
          if (mode === "500-raw-secret") {
            return new Response(
              JSON.stringify({
                success: false,
                errors: [{ code: 9001, message: "leak_raw_err_msg" }, { code: "arbitrary_string_code" }],
              }),
              { status: 500, headers: { "content-type": "application/json" } },
            );
          }
          if (mode === "timeout") {
            const abortErr = new Error("raw_timeout_secret_details");
            abortErr.name = "AbortError";
            throw abortErr;
          }
          if (mode === "net-err") {
            throw new Error("raw_socket_path_or_proxy_secret");
          }
          if (mode === "dim-mismatch") {
            return new Response(
              JSON.stringify({
                success: true,
                result: { image: wrongDimPng.toString("base64") },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(
            JSON.stringify({
              success: true,
              envelopeExtraField: "unexpected_envelope_marker",
              result: {
                image: validJpg1024.toString("base64"),
                extraResultKey: "do_not_expose_result",
              },
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                "x-provider-debug-header": "unexpected_header_marker",
              },
            },
          );
        },
      };

      const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
      const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");
      const app = createApplication({
        stateDirectory: stateDir,
        transport: mockTransport,
        env: {
          [acctKey]: ["acct", "real", "like", "1234567890abcdef1234"].join("_"),
          [tokKey]: ["tok", "real", "like", "secret", "token", "abcdef1234"].join("_"),
        },
        stdout: (t) => logs.push(t),
        stderr: (t) => logs.push(t),
      });

      await app.init({ dailyLimitNeurons: 5000, dryRun: false });

      // Allowlisted auth enum mapping (D05)
      const doc = await app.doctor({ checkAuth: true });
      expect(doc.checks.auth?.tokenStatus).toBe("unrecognized");
      expect(doc.checks.auth?.modelTask).toBe("unrecognized");
      expect(doc.checks.auth?.accountType).toBe("unrecognized");
      expect(JSON.stringify(doc)).not.toContain("secret_custom_status_marker");

      // 401 retains 100% reserved Neurons
      mode = "401";
      await expect(
        app.generate({
          taskId: "task-http-01",
          round: 1,
          prompt: "clean geometric mark",
          width: 256,
          height: 256,
          count: 1,
          output: path.join(outDir, "a.png"),
        }),
      ).rejects.toMatchObject({ code: "AUTH_FAILED" });

      // 429 fails immediately without auto-retry and retains 100% Neurons
      mode = "429";
      const callsBefore429 = httpCallCount;
      await expect(
        app.generate({
          taskId: "task-http-01",
          round: 1,
          prompt: "clean geometric mark",
          width: 256,
          height: 256,
          count: 1,
          output: path.join(outDir, "b.png"),
        }),
      ).rejects.toMatchObject({ code: "RATE_LIMITED" });
      expect(httpCallCount - callsBefore429).toBe(1);

      // 500 drops arbitrary message & non-numeric error codes
      mode = "500-raw-secret";
      const err500 = await captureRejection(
        app.generate({
          taskId: "task-http-01",
          round: 1,
          prompt: "clean geometric mark",
          width: 256,
          height: 256,
          count: 1,
          output: path.join(outDir, "c.png"),
        }),
      );
      expect(JSON.stringify(err500)).not.toContain("leak_raw_err_msg");
      expect(JSON.stringify(err500)).not.toContain("arbitrary_string_code");

      // Timeout & network error emit static strings only
      mode = "timeout";
      const errTimeout = (await captureRejection(
        app.generate({
          taskId: "task-http-01",
          round: 2,
          prompt: "clean geometric mark",
          width: 256,
          height: 256,
          count: 1,
          output: path.join(outDir, "d.png"),
        }),
      )) as Error;
      expect(errTimeout.message).not.toContain("raw_timeout_secret_details");

      mode = "net-err";
      const errNet = (await captureRejection(
        app.generate({
          taskId: "task-http-01",
          round: 2,
          prompt: "clean geometric mark",
          width: 256,
          height: 256,
          count: 1,
          output: path.join(outDir, "e.png"),
        }),
      )) as Error;
      expect(errNet.message).not.toContain("raw_socket_path");

      // Dimension mismatch -> MALFORMED_IMAGE + retained quota
      mode = "dim-mismatch";
      await expect(
        app.generate({
          taskId: "task-http-01",
          round: 2,
          prompt: "clean geometric mark",
          width: 256,
          height: 256,
          count: 1,
          output: path.join(outDir, "f.png"),
        }),
      ).rejects.toMatchObject({ code: "MALFORMED_IMAGE" });

      // All 6 failures across 256x256 (26.05 Neurons each) retained 100%
      const q = app.quota({ taskId: "task-http-01" });
      expect(q.usage.requests).toBe(6);
      expect(q.usage.estimatedUsage).toBe(156.3);

      // Success JPEG normalizes to PNG (D03) and drops unknown provider keys (D05)
      mode = "ok-jpeg-extra-keys";
      const okPath = path.join(outDir, "ok-normalized.png");
      const genOk = await app.generate({
        taskId: "task-http-02",
        round: 1,
        prompt: "prism logo icon",
        width: 1024,
        height: 1024,
        count: 1,
        output: okPath,
      });
      const jsonStr = JSON.stringify(genOk);
      expect(jsonStr).not.toContain("unexpected_envelope_marker");
      expect(jsonStr).not.toContain("do_not_expose_result");
      expect(jsonStr).not.toContain("unexpected_header_marker");
      expect(genOk.data.outputs?.[0]?.metadata.sourceFormat).toBe("jpeg");
      expect(genOk.data.outputs?.[0]?.metadata.outputFormat).toBe("png");
      expect(detectMagicRasterFormat(fs.readFileSync(okPath))).toBe("png");
      expect(nativeFetchCalls).toBe(0);
      void validPng256;
    } finally {
      globalThis.fetch = origFetch;
    }
  }, 20_000);

  it("LIMIT-02 & PARTIAL-BATCH: aborts oversized response streams without Content-Length and emits accurate partial failure details", async () => {
    const stateDir = makeTempDir("lc-limit-state-");
    const outDir = makeTempDir("lc-limit-out-");
    const validPng = await createSolidRaster(256, 256, "png");
    let callIdx = 0;

    const mockTransport: HttpTransport = {
      fetch: async () => {
        callIdx += 1;
        if (callIdx === 1) {
          return new Response(
            JSON.stringify({ success: true, result: { image: validPng.toString("base64") } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (callIdx === 2) {
          // Stream >24 MiB without Content-Length header (R22)
          let chunksSent = 0;
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (chunksSent < 26) {
                chunksSent += 1;
                controller.enqueue(new Uint8Array(1024 * 1024));
              } else {
                controller.close();
              }
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("unexpected", { status: 500 });
      },
    };

    const stdoutLines: string[] = [];
    const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
    const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");
    const app = createApplication({
      stateDirectory: stateDir,
      transport: mockTransport,
      env: {
        [acctKey]: ["acct", "test", "1234567890abcdef"].join("_"),
        [tokKey]: ["tok", "test", "1234567890abcdef"].join("_"),
      },
      stdout: (t) => stdoutLines.push(t),
      stderr: (t) => stdoutLines.push(t),
    });

    await app.init({ dailyLimitNeurons: 5000, dryRun: false });

    const batchDir = path.join(outDir, "batch-partial");
    const exitCode = await runCliWithApp(
      [
        "node",
        "logocrafter",
        "generate",
        "--task-id",
        "task-partial-01",
        "--round",
        "1",
        "--prompt",
        "minimal cube",
        "--width",
        "256",
        "--height",
        "256",
        "--count",
        "3",
        "--output",
        batchDir,
        "--json",
      ],
      app,
    );

    expect(exitCode).toBe(5); // MALFORMED_RESPONSE
    const envelope = JSON.parse(stdoutLines.join(""));
    expect(envelope.success).toBe(false);
    expect(envelope.error.code).toBe("MALFORMED_RESPONSE");
    expect(envelope.error.details.completedOutputs).toHaveLength(1);
    expect(envelope.error.details.completedOutputs[0].path).toBe(
      path.join(batchDir, "concept-01.png"),
    );
    expect(fs.existsSync(path.join(batchDir, "concept-01.png"))).toBe(true);
    expect(fs.existsSync(path.join(batchDir, "concept-02.png"))).toBe(false);
    // All 3 batch reservations retained conservatively (1 success + 1 malformed + 1 crashed_unresolved)
    expect(envelope.error.details.usage.requests).toBe(3);

    const ledgerRecords: QuotaRecord[] = app.quotaService.store.readValidatedSync().records;
    expect(ledgerRecords.map((r) => r.status)).toEqual([
      "settled_success",
      "settled_malformed",
      "crashed_unresolved",
    ]);
  });

  it("A04 / UTC-01: halts dispatch before transport.fetch when UTC day rolls over after reservation", async () => {
    const stateDir = makeTempDir("lc-a04-state-");
    const outDir = makeTempDir("lc-a04-out-");
    const validPng = await createSolidRaster(256, 256, "png");

    let clockMs = Date.parse("2026-12-08T23:59:59.000Z");
    let fetchCalls = 0;
    const mockTransport: HttpTransport = {
      fetch: async () => {
        fetchCalls += 1;
        return new Response(
          JSON.stringify({ success: true, result: { image: validPng.toString("base64") } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    };

    const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
    const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");
    let reserveSeen = false;
    const dynamicClock = {
      now: () => {
        // Flip across UTC midnight immediately after reserveBatch establishes 2026-12-08
        if (reserveSeen) {
          clockMs = Date.parse("2026-12-09T00:00:01.000Z");
        }
        return new Date(clockMs);
      },
    };

    const app = createApplication({
      stateDirectory: stateDir,
      transport: mockTransport,
      clock: dynamicClock,
      env: {
        [acctKey]: ["acct", "test", "utc01abcdef123456"].join("_"),
        [tokKey]: ["tok", "test", "utc01abcdef123456"].join("_"),
      },
    });
    await app.init({ dailyLimitNeurons: 5000, dryRun: false });

    const origReserve = app.quotaService.reserveBatch.bind(app.quotaService);
    app.quotaService.reserveBatch = async (req) => {
      const res = await origReserve(req);
      reserveSeen = true;
      return res;
    };

    const err = await captureRejection(
      app.generate({
        taskId: "task-utc-01",
        round: 1,
        prompt: "utc rollover test",
        width: 256,
        height: 256,
        count: 1,
        output: path.join(outDir, "utc.png"),
      }),
    );

    expect(err).toMatchObject({ code: "BUDGET_EXHAUSTED" });
    expect(fetchCalls).toBe(0);
    expect(fs.existsSync(path.join(outDir, "utc.png"))).toBe(false);
    const records = app.quotaService.store.readValidatedSync().records;
    expect(records.map((r) => r.status)).toEqual(["crashed_unresolved"]);
  });

  it("A05 / HTTP-TIMEOUT-01: full-lifecycle deadline aborts slow headers, stalled body streams, and slow verifyAuth", async () => {
    const stateDir = makeTempDir("lc-a05-state-");
    const outDir = makeTempDir("lc-a05-out-");
    const validPng = await createSolidRaster(256, 256, "png");

    // 1. Direct executeBoundedHttpRequest: slow headers timeout & signal aborted
    let seenSignal: AbortSignal | null | undefined;
    const slowHeaderTransport: HttpTransport = {
      fetch: (_url, init) => {
        seenSignal = init.signal;
        return new Promise((resolve) => {
          setTimeout(() => resolve(new Response("ok", { status: 200 })), 200);
        });
      },
    };
    const headerErr = await captureRejection(
      executeBoundedHttpRequest({
        transport: slowHeaderTransport,
        url: "https://example.invalid/headers",
        init: { method: "GET" },
        timeoutMs: 30,
        maxResponseBytes: 1024,
      }),
    );
    expect(headerErr).toMatchObject({ code: "TIMEOUT" });
    expect(seenSignal?.aborted).toBe(true);

    // 2. End-to-end provider dispatch: immediate 200 headers + stalled body chunk -> TIMEOUT + settled_timeout
    let dispatchSignal: AbortSignal | null | undefined;
    const stalledBodyTransport: HttpTransport = {
      fetch: (_url, init) => {
        dispatchSignal = init.signal;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(Buffer.from('{"success":true,"result":{"image":"', "utf8"));
          },
          pull() {
            return new Promise(() => {
              // Never closes until cancelled by timeout
            });
          },
        });
        return Promise.resolve(
          new Response(stream, { status: 200, headers: { "content-type": "application/json" } }),
        );
      },
    };

    const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
    const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");
    const app = createApplication({
      stateDirectory: stateDir,
      transport: stalledBodyTransport,
      env: {
        [acctKey]: ["acct", "test", "time01abcdef1234"].join("_"),
        [tokKey]: ["tok", "test", "time01abcdef1234"].join("_"),
      },
      providerFactory: (credentials, transport) => {
        const inner = new CloudflareFluxProvider({ credentials, transport });
        return {
          id: inner.id,
          model: inner.model,
          verifyAuth: () => inner.verifyAuth(35),
          dispatchInference: (req) => inner.dispatchInference({ ...req, timeoutMs: 35 }),
        };
      },
    });
    await app.init({ dailyLimitNeurons: 5000, dryRun: false });

    // verifyAuth stalling on body stream must also throw TIMEOUT
    const authErr = await captureRejection(app.doctor({ checkAuth: true }));
    expect(authErr).toMatchObject({ code: "TIMEOUT" });

    // Inference dispatch stalling on body stream throws TIMEOUT and retains 100% Neurons
    const startMs = Date.now();
    const genErr = await captureRejection(
      app.generate({
        taskId: "task-timeout-01",
        round: 1,
        prompt: "stalled body test",
        width: 256,
        height: 256,
        count: 1,
        output: path.join(outDir, "stalled.png"),
      }),
    );
    expect(Date.now() - startMs).toBeLessThan(1000);
    expect(genErr).toMatchObject({ code: "TIMEOUT" });
    expect(dispatchSignal?.aborted).toBe(true);
    const records = app.quotaService.store.readValidatedSync().records;
    expect(records.map((r) => r.status)).toEqual(["settled_timeout"]);

    // 3. Multi-chunk response finishing within timeout succeeds cleanly
    const payloadBuf = Buffer.from(
      JSON.stringify({ success: true, result: { image: validPng.toString("base64") } }),
      "utf8",
    );
    const fastBounded = await executeBoundedHttpRequest({
      transport: {
        fetch: async () => {
          const mid = Math.floor(payloadBuf.length / 2);
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(payloadBuf.subarray(0, mid));
              setTimeout(() => {
                controller.enqueue(payloadBuf.subarray(mid));
                controller.close();
              }, 15);
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
      url: "https://example.invalid/fast",
      init: { method: "POST" },
      timeoutMs: 500,
      maxResponseBytes: 1024 * 1024,
    });
    expect(fastBounded.bodyBytes.equals(payloadBuf)).toBe(true);
  });

  it("A13 / B12: bounded cancellation handles never-settling cancel, cancel rejection, oversized Content-Length, and streamed overflow within bounded time", async () => {
    // 1. Timeout + pending pull + never-settling cancel()
    const stalledCancelTransport: HttpTransport = {
      fetch: async () => {
        const stream = new ReadableStream<Uint8Array>({
          pull: () => new Promise(() => {}),
          cancel: () => new Promise(() => {}),
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    };
    const t0 = Date.now();
    const stalledErr = await captureRejection(
      executeBoundedHttpRequest({
        transport: stalledCancelTransport,
        url: "https://example.invalid/never-cancel",
        init: { method: "POST" },
        timeoutMs: 30,
        maxResponseBytes: 4096,
      }),
    );
    expect(stalledErr).toMatchObject({ code: "TIMEOUT" });
    expect(Date.now() - t0).toBeLessThan(180);

    // 2. Timeout + cancel() rejecting asynchronously must not cause unhandledRejection
    const unhandledReasons: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandledReasons.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const rejectCancelErr = await captureRejection(
        executeBoundedHttpRequest({
          transport: {
            fetch: async () => {
              const stream = new ReadableStream<Uint8Array>({
                pull: () => new Promise(() => {}),
                cancel: () => Promise.reject(new Error("simulated cancel failure")),
              });
              return new Response(stream, {
                status: 200,
                headers: { "content-type": "application/json" },
              });
            },
          },
          url: "https://example.invalid/reject-cancel",
          init: { method: "POST" },
          timeoutMs: 30,
          maxResponseBytes: 4096,
        }),
      );
      expect(rejectCancelErr).toMatchObject({ code: "TIMEOUT" });
      await new Promise((r) => setTimeout(r, 25));
      expect(unhandledReasons).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }

    // 3. Oversized Content-Length + stalled body.cancel()
    const tCl = Date.now();
    const clErr = await captureRejection(
      executeBoundedHttpRequest({
        transport: {
          fetch: async () => {
            const stream = new ReadableStream<Uint8Array>({
              pull: () => new Promise(() => {}),
              cancel: () => new Promise(() => {}),
            });
            return new Response(stream, {
              status: 200,
              headers: {
                "content-type": "application/json",
                "content-length": "99999999",
              },
            });
          },
        },
        url: "https://example.invalid/oversized-cl",
        init: { method: "POST" },
        timeoutMs: 500,
        maxResponseBytes: 1024,
      }),
    );
    expect(clErr).toMatchObject({ code: "MALFORMED_RESPONSE" });
    expect(Date.now() - tCl).toBeLessThan(150);

    // 4. Streamed overflow + stalled reader.cancel()
    const tOv = Date.now();
    const ovErr = await captureRejection(
      executeBoundedHttpRequest({
        transport: {
          fetch: async () => {
            let chunkSent = false;
            const stream = new ReadableStream<Uint8Array>({
              pull(controller) {
                if (!chunkSent) {
                  chunkSent = true;
                  controller.enqueue(new Uint8Array(2048));
                }
              },
              cancel: () => new Promise(() => {}),
            });
            return new Response(stream, {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          },
        },
        url: "https://example.invalid/stream-overflow",
        init: { method: "POST" },
        timeoutMs: 500,
        maxResponseBytes: 1024,
      }),
    );
    expect(ovErr).toMatchObject({ code: "MALFORMED_RESPONSE" });
    expect(Date.now() - tOv).toBeLessThan(150);
  });

  it("A08 / POST-PUBLISH-LEDGER-01: preserves completedOutputs, sets accountingUncertain, never marks post_write_error or fabricates usage", async () => {
    const stateDir = makeTempDir("lc-a08-state-");
    const outDir = makeTempDir("lc-a08-out-");
    const validPng = await createSolidRaster(256, 256, "png");

    const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
    const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");
    const app = createApplication({
      stateDirectory: stateDir,
      transport: {
        fetch: async () =>
          new Response(
            JSON.stringify({ success: true, result: { image: validPng.toString("base64") } }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      },
      env: {
        [acctKey]: ["acct", "test", "a08abcdef1234567"].join("_"),
        [tokKey]: ["tok", "test", "a08abcdef1234567"].join("_"),
      },
    });
    await app.init({ dailyLimitNeurons: 5000, dryRun: false });

    let postPublishCorrupt = false;
    const settleOutcomes: string[] = [];
    const origRead = app.quotaService.store.readValidatedSync.bind(app.quotaService.store);
    app.quotaService.store.readValidatedSync = () => {
      if (postPublishCorrupt) {
        throw new Error("Unreadable ledger");
      }
      return origRead();
    };
    app.quotaService.settle = async (_reservationId, outcome) => {
      settleOutcomes.push(outcome);
      postPublishCorrupt = true;
      throw new Error("Simulated ledger I/O corruption after publish");
    };

    const batchDir = path.join(outDir, "a08-batch");
    const err = (await captureRejection(
      app.generate({
        taskId: "task-a08-01",
        round: 1,
        prompt: "minimal prism",
        width: 256,
        height: 256,
        count: 2,
        output: batchDir,
      }),
    )) as {
      code: string;
      details: {
        completedOutputs: Array<{ path: string }>;
        accountingUncertain?: boolean;
        usage?: unknown;
      };
    };

    expect(err.code).toBe("BUDGET_LEDGER_CORRUPT");
    expect(err.details.completedOutputs).toHaveLength(1);
    expect(err.details.completedOutputs[0]!.path).toBe(path.join(batchDir, "concept-01.png"));
    expect(fs.existsSync(path.join(batchDir, "concept-01.png"))).toBe(true);
    expect(err.details.accountingUncertain).toBe(true);
    expect(err.details.usage).toBeUndefined();
    expect(settleOutcomes).toEqual(["success", "crashed_unresolved"]);
    expect(settleOutcomes).not.toContain("post_write_error");
  });

  it("A09 / SEED-01 & A10 & A11: rejects seed batch overflow pre-reserve, handles --help/--version --json, sanitizes unknown-command, and blocks native fetch via offline guard", async () => {
    const stateDir = makeTempDir("lc-a09-state-");
    const outDir = makeTempDir("lc-a09-out-");
    let httpCalls = 0;

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
    const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");

    const app = createApplication({
      stateDirectory: stateDir,
      transport: {
        fetch: async () => {
          httpCalls += 1;
          return new Response("unexpected", { status: 500 });
        },
      },
      env: {
        [acctKey]: ["acct", "test", "a09abcdef1234567"].join("_"),
        [tokKey]: ["tok", "test", "a09abcdef1234567"].join("_"),
      },
      stdout: (t) => stdoutChunks.push(t),
      stderr: (t) => stderrChunks.push(t),
    });
    await app.init({ dailyLimitNeurons: 5000, dryRun: false });

    // A09: MAX_SEED + count 2 overflows MAX_SEED -> rejected BEFORE ledger reservation or HTTP
    const seedErr = await captureRejection(
      app.generate({
        taskId: "task-seed-01",
        round: 1,
        prompt: "seed boundary",
        width: 256,
        height: 256,
        count: 2,
        seed: MAX_SEED,
        output: path.join(outDir, "seed-batch"),
      }),
    );
    expect(seedErr).toMatchObject({ code: "INVALID_INPUT" });
    expect(httpCalls).toBe(0);
    expect(app.quotaService.store.readValidatedSync().records).toHaveLength(0);

    // A14 (B13): Dangling final PNG symlink & dangling ancestor rejected pre-reserve (0 reservations, 0 HTTP)
    const symOut = path.join(outDir, "sym-dangling-out.png");
    fs.symlinkSync(path.join(outDir, "missing-sym-target.png"), symOut, "file");
    const symErrNoOw = await captureRejection(
      app.generate({
        taskId: "task-sym-01",
        round: 1,
        prompt: "symlink preflight",
        width: 256,
        height: 256,
        count: 1,
        output: symOut,
        overwrite: false,
      }),
    );
    expect(symErrNoOw).toMatchObject({ code: "INVALID_INPUT" });
    const symErrOw = await captureRejection(
      app.generate({
        taskId: "task-sym-01",
        round: 1,
        prompt: "symlink preflight overwrite",
        width: 256,
        height: 256,
        count: 1,
        output: symOut,
        overwrite: true,
      }),
    );
    expect(symErrOw).toMatchObject({ code: "INVALID_INPUT" });
    expect(httpCalls).toBe(0);
    expect(app.quotaService.store.readValidatedSync().records).toHaveLength(0);

    // A10: --version --json, --help --json, generate --help --json, unknown secret subcommand --json
    for (const argv of [
      ["node", "logocrafter", "--version", "--json"],
      ["node", "logocrafter", "--help", "--json"],
      ["node", "logocrafter", "generate", "--help", "--json"],
    ]) {
      stdoutChunks.length = 0;
      stderrChunks.length = 0;
      const code = await runCliWithApp(argv, app);
      expect(code).toBe(0);
      expect(stderrChunks.join("")).toBe("");
      const parsed = JSON.parse(stdoutChunks.join(""));
      expect(parsed.success).toBe(true);
    }

    stdoutChunks.length = 0;
    stderrChunks.length = 0;
    const unknownCode = await runCliWithApp(
      ["node", "logocrafter", "secret-tok-echo-check", "--json"],
      app,
    );
    expect(unknownCode).toBe(2);
    expect(stderrChunks.join("")).toBe("");
    const unknownJson = JSON.parse(stdoutChunks.join(""));
    expect(unknownJson.command).toBe("unknown-command");
    expect(stdoutChunks.join("")).not.toContain("secret-tok-echo-check");

    // A11: Production default transport without mock hits offline-network-guard
    const guardCountBefore = Number(
      (globalThis as Record<string, unknown>).__logoCrafterOfflineBlockedCount ?? 0,
    );
    const liveGuardedApp = createApplication({
      stateDirectory: makeTempDir("lc-a11-guard-"),
      env: {
        [acctKey]: ["acct", "test", "a11abcdef1234567"].join("_"),
        [tokKey]: ["tok", "test", "a11abcdef1234567"].join("_"),
      },
    });
    const guardErr = await captureRejection(liveGuardedApp.doctor({ checkAuth: true }));
    expect(guardErr).toMatchObject({ code: "NETWORK_ERROR" });
    const guardCountAfter = Number(
      (globalThis as Record<string, unknown>).__logoCrafterOfflineBlockedCount ?? 0,
    );
    expect(guardCountAfter).toBeGreaterThan(guardCountBefore);

    // A15 / B14: Named ESM imports AND default node:http/https methods must emit OFFLINE_NETWORK_BLOCKED
    const blockedBeforeEsm = guardCountAfter;
    expect(() =>
      (http.request as unknown as (url: string) => unknown)("https://example.invalid"),
    ).toThrowError(/OFFLINE_NETWORK_BLOCKED/);
    expect(() =>
      (https.request as unknown as (url: string) => unknown)("https://example.invalid"),
    ).toThrowError(/OFFLINE_NETWORK_BLOCKED/);
    expect(() =>
      (httpRequest as unknown as (url: string) => unknown)("https://example.invalid"),
    ).toThrowError(/OFFLINE_NETWORK_BLOCKED/);
    expect(() =>
      (httpGet as unknown as (url: string) => unknown)("https://example.invalid"),
    ).toThrowError(/OFFLINE_NETWORK_BLOCKED/);
    expect(() =>
      (httpsRequest as unknown as (url: string) => unknown)("https://example.invalid"),
    ).toThrowError(/OFFLINE_NETWORK_BLOCKED/);
    expect(() =>
      (httpsGet as unknown as (url: string) => unknown)("https://example.invalid"),
    ).toThrowError(/OFFLINE_NETWORK_BLOCKED/);
    const blockedAfterEsm = Number(
      (globalThis as Record<string, unknown>).__logoCrafterOfflineBlockedCount ?? 0,
    );
    expect(blockedAfterEsm - blockedBeforeEsm).toBe(6);
  });
});
