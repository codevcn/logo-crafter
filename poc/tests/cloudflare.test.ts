import { describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http, { get as httpGet, request as httpRequest } from "node:http";
import https, { get as httpsGet, request as httpsRequest } from "node:https";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import {
  CloudflareCredentialError,
  loadCloudflareCredentials,
  redactSecrets,
} from "../cloudflare/credentials.js";
import {
  BudgetExhaustedError,
  BudgetLedgerCorruptError,
  BudgetLockError,
  estimateFluxKleinNeurons,
  openHistoricalPhase0Guard,
  parseAndValidateLedger,
  Phase0BudgetGuard,
} from "../cloudflare/budget-guard.js";
import {
  CloudflareApiError,
  detectImageFormat,
  runFluxKlein4B,
  summarizeProviderErrorCodes,
  verifyCloudflareAuth,
} from "../cloudflare/client.js";
import { scanDirectorySecrets } from "../../scripts/check-secrets.mjs";

const FAKE_CREDS = {
  accountId: "acc_secret_1234567890abcdef",
  apiToken: "tok_super_secret_token_987654321",
  source: "env" as const,
};

const TINY_1X1_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

async function makePng(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 37, g: 99, b: 235, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

function getTsxLoaderUrl(): string {
  const req = createRequire(import.meta.url);
  return pathToFileURL(req.resolve("tsx")).href;
}

function getOfflineGuardUrl(): string {
  return pathToFileURL(
    path.resolve(import.meta.dirname, "../../packages/cli/tests/helpers/offline-network-guard.mjs"),
  ).href;
}

function runTsWorker(
  scriptPath: string,
  args: string[],
  envOverrides: NodeJS.ProcessEnv = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", getOfflineGuardUrl(), "--import", getTsxLoaderUrl(), scriptPath, ...args],
      { env: { ...process.env, ...envOverrides }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe("Cloudflare PoC error, quota, validation & security matrix (TASK-001R)", () => {
  it("CF-06: fails before HTTP when credentials are missing and parses external files cleanly", () => {
    expect(() =>
      loadCloudflareCredentials({ env: {} as NodeJS.ProcessEnv }),
    ).toThrow(/MISSING_CREDENTIALS/);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-cred-"));
    try {
      const credFile = path.join(tmpDir, "creds.txt");
      fs.writeFileSync(
        credFile,
        `CLOUDFLARE_ACCOUNT_ID="acct_abc123"\nCLOUDFLARE_API_TOKEN='tok_xyz789'\n`,
        "utf8",
      );
      const loaded = loadCloudflareCredentials({
        credentialsFile: credFile,
        env: {} as NodeJS.ProcessEnv,
      });
      expect(loaded.accountId).toBe("acct_abc123");
      expect(loaded.apiToken).toBe("tok_xyz789");
      expect(loaded.source).toBe("file");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("CF-06c (A15/A12): blocks dot-prefixed in-repo dirs (..cache/..secrets), nested paths, junctions into ..cache while allowing sibling/external paths", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lc-repo-"));
    try {
      const repoDir = path.join(tmpRoot, "repo");
      const dotCacheDir = path.join(repoDir, "..cache");
      const dotSecretsDir = path.join(repoDir, "..secrets");
      const nestedDir = path.join(repoDir, "a", "b", "c");
      const siblingDir = path.join(tmpRoot, "repo-sibling");
      const outsideDir = path.join(tmpRoot, "outside");
      fs.mkdirSync(dotCacheDir, { recursive: true });
      fs.mkdirSync(dotSecretsDir, { recursive: true });
      fs.mkdirSync(nestedDir, { recursive: true });
      fs.mkdirSync(siblingDir, { recursive: true });
      fs.mkdirSync(outsideDir, { recursive: true });

      const credLines = `CLOUDFLARE_ACCOUNT_ID="acct_synth123"\nCLOUDFLARE_API_TOKEN="tok_synth456"\n`;
      const dotCacheCred = path.join(dotCacheDir, "data.txt");
      const dotSecretsCred = path.join(dotSecretsDir, "data.txt");
      const nestedCred = path.join(nestedDir, "data.txt");
      const siblingCred = path.join(siblingDir, "data.txt");
      fs.writeFileSync(dotCacheCred, credLines, "utf8");
      fs.writeFileSync(dotSecretsCred, credLines, "utf8");
      fs.writeFileSync(nestedCred, credLines, "utf8");
      fs.writeFileSync(siblingCred, credLines, "utf8");

      // External NTFS junction targeting repo/..cache
      const junctionToDotCache = path.join(outsideDir, "link-to-dotcache");
      fs.symlinkSync(dotCacheDir, junctionToDotCache, "junction");
      const linkedDotCacheCred = path.join(junctionToDotCache, "data.txt");

      // Relative in-repo path using cwd override or lexical relative path to ..cache
      const cwdRelDotCache = path.relative(process.cwd(), dotCacheCred);

      for (const forbidden of [
        dotCacheCred,
        dotSecretsCred,
        nestedCred,
        linkedDotCacheCred,
        ...(path.isAbsolute(cwdRelDotCache) ? [] : [cwdRelDotCache]),
      ]) {
        let caught: unknown;
        try {
          loadCloudflareCredentials({
            credentialsFile: forbidden,
            env: {} as NodeJS.ProcessEnv,
            repoRoot: repoDir,
          });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(CloudflareCredentialError);
        expect((caught as CloudflareCredentialError).code).toBe(
          "FORBIDDEN_IN_REPO_CREDENTIALS",
        );
        expect((caught as Error).message).not.toContain("..cache");
        expect((caught as Error).message).not.toContain("..secrets");
        expect((caught as Error).message).not.toContain(repoDir);
      }

      // Sibling directory (exact same prefix `repo` + `-sibling`) MUST succeed as legitimate external path
      const okSibling = loadCloudflareCredentials({
        credentialsFile: siblingCred,
        env: {} as NodeJS.ProcessEnv,
        repoRoot: repoDir,
      });
      expect(okSibling.source).toBe("file");
      expect(okSibling.accountId).toBe("acct_synth123");

      // Traversal out to sibling (`repo/../repo-sibling/data.txt`) MUST succeed
      const okTraversedSibling = loadCloudflareCredentials({
        credentialsFile: path.join(repoDir, "..", "repo-sibling", "data.txt"),
        env: {} as NodeJS.ProcessEnv,
        repoRoot: repoDir,
      });
      expect(okTraversedSibling.source).toBe("file");

      // Non-regular/missing target with synthetic marker never leaks path
      const sensitiveDir = path.join(outsideDir, "SYNTH_SENSITIVE_PATH_MARKER");
      fs.mkdirSync(sensitiveDir, { recursive: true });
      for (const badTarget of [
        sensitiveDir,
        path.join(sensitiveDir, "missing.txt"),
      ]) {
        let fsErr: unknown;
        try {
          loadCloudflareCredentials({
            credentialsFile: badTarget,
            env: {} as NodeJS.ProcessEnv,
            repoRoot: repoDir,
          });
        } catch (err) {
          fsErr = err;
        }
        expect(fsErr).toBeInstanceOf(CloudflareCredentialError);
        expect((fsErr as CloudflareCredentialError).code).toBe(
          "MISSING_CREDENTIALS",
        );
        expect((fsErr as Error).message).not.toContain(
          "SYNTH_SENSITIVE_PATH_MARKER",
        );
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("CF-07: fails validation on empty prompt, bad dimensions, seed, guidance, timeout, or >4 images before HTTP", async () => {
    const fetchSpy = vi.fn();
    const guard = new Phase0BudgetGuard({ maxRequests: 6, maxNeurons: 1000 });

    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-07a", prompt: "   ", width: 1024, height: 1024 },
        guard,
        fetchSpy as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/Prompt must be non-empty/);

    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-07b", prompt: "test logo", width: 128, height: 1024 },
        guard,
        fetchSpy as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/Output dimensions must be integers/);

    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-07-seed", prompt: "test logo", seed: -5 },
        guard,
        fetchSpy as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-07-guid", prompt: "test logo", guidance: 0 },
        guard,
        fetchSpy as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-07-to", prompt: "test logo", timeoutMs: 10 },
        guard,
        fetchSpy as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    const dummyImg = {
      buffer: TINY_1X1_PNG_BYTES,
      mimeType: "image/png",
      filename: "x.png",
    };
    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        {
          testId: "CF-07c",
          prompt: "test logo",
          inputImages: [dummyImg, dummyImg, dummyImg, dummyImg, dummyImg],
        },
        guard,
        fetchSpy as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/At most 4 reference images/);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(guard.getState().requestsUsed).toBe(0);
  });

  it("CF-07d (A03/A10): enforces <=512px reference limit, rejects spoofed/corrupt refs, and bills verified inputs", async () => {
    const out256 = await makePng(256, 256);
    const fetchSpy = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          success: true,
          result: { image: out256.toString("base64") },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const guard = new Phase0BudgetGuard({ maxRequests: 6, maxNeurons: 1000 });

    const oversizedRef = await makePng(600, 600);
    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        {
          testId: "CF-07d-oversize",
          prompt: "logo",
          width: 256,
          height: 256,
          inputImages: [
            {
              buffer: oversizedRef,
              mimeType: "image/png",
              filename: "oversized600.png",
            },
          ],
        },
        guard,
        fetchSpy as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        {
          testId: "CF-07d-spoof",
          prompt: "logo",
          width: 256,
          height: 256,
          inputImages: [
            {
              buffer: TINY_1X1_PNG_BYTES,
              mimeType: "image/png",
              filename: "spoof.png",
              width: 256,
              height: 256,
            },
          ],
        },
        guard,
        fetchSpy as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        {
          testId: "CF-07d-mime",
          prompt: "logo",
          width: 256,
          height: 256,
          inputImages: [
            {
              buffer: TINY_1X1_PNG_BYTES,
              mimeType: "image/jpeg",
              filename: "fake.jpg",
            },
          ],
        },
        guard,
        fetchSpy as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        {
          testId: "CF-07d-trunc",
          prompt: "logo",
          width: 256,
          height: 256,
          inputImages: [
            {
              buffer: TINY_1X1_PNG_BYTES.subarray(0, 28),
              mimeType: "image/png",
              filename: "trunc.png",
            },
          ],
        },
        guard,
        fetchSpy as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(guard.getState().requestsUsed).toBe(0);

    const ref384 = await makePng(384, 384);
    const ref512 = await makePng(512, 512);
    const res = await runFluxKlein4B(
      FAKE_CREDS,
      {
        testId: "CF-07d-valid-refs",
        prompt: "logo",
        width: 256,
        height: 256,
        inputImages: [
          { buffer: ref384, mimeType: "image/png", filename: "ref384.png" },
          { buffer: ref512, mimeType: "image/png", filename: "ref512.png" },
        ],
      },
      guard,
      fetchSpy as unknown as typeof fetch,
    );
    expect(res.estimatedNeurons).toBeCloseTo(36.79, 2);
    expect(res.decodedWidth).toBe(256);
    expect(res.decodedHeight).toBe(256);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("CF-08 (A12/A16/A17): enforces predefined static network errors, allowlisted auth fields, numeric error codes, and full conservative retention on 401/403", async () => {
    const guard = new Phase0BudgetGuard({ maxRequests: 6, maxNeurons: 1000 });

    // 1. HTTP 401 retains full 26.05 reservedNeurons AND drops arbitrary provider strings
    const authFailFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          success: false,
          errors: [
            { code: "SYNTH_STRING_LEAK_MARKER", message: `bad ${FAKE_CREDS.apiToken}` },
            { code: 10000 },
          ],
        }),
        { status: 401, headers: { "content-type": "application/json" } },
      );
    });

    let caught: unknown;
    try {
      await runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-08-401", prompt: "minimal triangle logo", width: 256, height: 256 },
        guard,
        authFailFetch as unknown as typeof fetch,
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(CloudflareApiError);
    const apiErr = caught as CloudflareApiError;
    expect(apiErr.code).toBe("AUTH_FAILED");
    expect(apiErr.httpStatus).toBe(401);
    expect(apiErr.message).toContain("10000");
    expect(apiErr.message).not.toContain("SYNTH_STRING_LEAK_MARKER");
    expect(apiErr.message).not.toContain(FAKE_CREDS.accountId);
    expect(apiErr.message).not.toContain(FAKE_CREDS.apiToken);
    expect(guard.getState().requestsUsed).toBe(1);
    expect(guard.getState().estimatedNeuronsUsed).toBeCloseTo(26.05, 2);

    // 2. Network error containing synthetic sensitive path marker MUST NOT forward raw err.message
    const leakNetFetch = vi.fn(async () => {
      throw new Error(
        "connect ECONNRESET D:\\SYNTH_SENSITIVE_MARKER\\private-secret.txt",
      );
    });
    let netErr: unknown;
    try {
      await runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-08-net", prompt: "logo", width: 256, height: 256 },
        guard,
        leakNetFetch as unknown as typeof fetch,
      );
    } catch (err) {
      netErr = err;
    }
    expect(netErr).toBeInstanceOf(CloudflareApiError);
    expect((netErr as CloudflareApiError).code).toBe("NETWORK_ERROR");
    expect((netErr as Error).message).not.toContain("SYNTH_SENSITIVE_MARKER");
    expect((netErr as Error).message).not.toContain("private-secret");
    expect((netErr as Error).message).not.toContain("ECONNRESET");

    // 3. verifyCloudflareAuth() sanitizes unrecognized provider strings via allowlist
    const dirtyAuthFetch = vi.fn(async (url: string | URL) => {
      const s = String(url);
      if (s.includes("/models/search")) {
        return new Response(
          JSON.stringify({
            success: true,
            result: [
              {
                name: "@cf/black-forest-labs/flux-2-klein-4b",
                task: { name: "SYNTH_EVIL_TASK_MARKER" },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (s.includes("/tokens/verify")) {
        return new Response(
          JSON.stringify({
            success: true,
            result: { status: "SYNTH_EVIL_STATUS_MARKER" },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          success: true,
          result: { type: "SYNTH_EVIL_ACCOUNT_TYPE" },
        }),
        { status: 200 },
      );
    });
    const authRes = await verifyCloudflareAuth(
      FAKE_CREDS,
      dirtyAuthFetch as unknown as typeof fetch,
    );
    expect(authRes.modelFound).toBe(true);
    expect(authRes.modelTask).toBe("unrecognized");
    expect(authRes.tokenStatus).toBe("unrecognized");
    expect(authRes.accountType).toBe("unrecognized");
    expect(JSON.stringify(authRes)).not.toContain("SYNTH_EVIL_");

    expect(
      summarizeProviderErrorCodes(
        JSON.stringify({ errors: [{ code: "EVIL_SECRET" }, { code: "7003" }] }),
      ),
    ).toBe("provider numeric error codes: [7003]");

    const encodedInput = `url=${encodeURIComponent(FAKE_CREDS.apiToken)}&b64=${Buffer.from(FAKE_CREDS.apiToken).toString("base64")}`;
    expect(redactSecrets(encodedInput, [FAKE_CREDS.apiToken])).toBe(
      "url=[REDACTED]&b64=[REDACTED]",
    );
  });

  it("CF-09 (A16): timeout / network failure and stream body failures use predefined static messages and retain reserved usage", async () => {
    const guard = new Phase0BudgetGuard({ maxRequests: 6, maxNeurons: 1000 });

    const timeoutFetch = vi.fn(async () => {
      const err = new Error(
        `Timed out hitting D:\\SYNTH_TIMEOUT_MARKER ${FAKE_CREDS.accountId}`,
      );
      err.name = "TimeoutError";
      throw err;
    });

    let tErr: unknown;
    try {
      await runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-09a", prompt: "minimal circle logo" },
        guard,
        timeoutFetch as unknown as typeof fetch,
      );
    } catch (err) {
      tErr = err;
    }
    expect(tErr).toMatchObject({ code: "TIMEOUT" });
    expect((tErr as Error).message).not.toContain("SYNTH_TIMEOUT_MARKER");
    expect((tErr as Error).message).not.toContain(FAKE_CREDS.accountId);

    const streamAbortFetch = vi.fn(async () => {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "image/png" }),
        arrayBuffer: async () => {
          const err = new Error("Stream read timed out");
          err.name = "TimeoutError";
          throw err;
        },
      } as unknown as Response;
    });

    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-09b", prompt: "stream abort logo" },
        guard,
        streamAbortFetch as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "TIMEOUT" });

    expect(guard.getState().requestsUsed).toBe(2);
    expect(guard.getState().estimatedNeuronsUsed).toBeCloseTo(208.4, 2);
  });

  it("CF-10 (A17): rate limit 429 stops cleanly without retries AND retains 100% of reservedNeurons", async () => {
    const guard = new Phase0BudgetGuard({ maxRequests: 6, maxNeurons: 1000 });
    const mockFetch = vi.fn(async () => {
      return new Response("Too Many Requests", { status: 429 });
    });

    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-10", prompt: "minimal square logo", width: 256, height: 256 },
        guard,
        mockFetch as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "RATE_LIMITED", httpStatus: 429 });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(guard.getState().requestsUsed).toBe(1);
    // Conservative A17 accounting: reserved 26.05 Neurons retained even on 429
    expect(guard.getState().estimatedNeuronsUsed).toBeCloseTo(26.05, 2);
  });

  it("CF-11 (A10): rejects malformed JSON, truncated images, and dimension mismatches while preserving reserved usage", async () => {
    const guard = new Phase0BudgetGuard({ maxRequests: 6, maxNeurons: 1000 });
    const valid256 = await makePng(256, 256);
    const valid1024 = await makePng(1024, 1024);

    const badJsonFetch = vi.fn(async () => {
      return new Response("not-json{{{", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-11a", prompt: "logo", width: 256, height: 256 },
        guard,
        badJsonFetch as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "MALFORMED_RESPONSE" });

    const truncatedPng = valid256.subarray(0, Math.floor(valid256.length / 2));
    const truncJsonFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          success: true,
          result: { image: truncatedPng.toString("base64") },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-11b-trunc-json", prompt: "logo", width: 256, height: 256 },
        guard,
        truncJsonFetch as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "MALFORMED_IMAGE" });

    const smallMismatchFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          success: true,
          result: { image: TINY_1X1_PNG_BYTES.toString("base64") },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-11c-small-mismatch", prompt: "logo", width: 1024, height: 1024 },
        guard,
        smallMismatchFetch as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "MALFORMED_IMAGE" });

    const largeMismatchFetch = vi.fn(async () => {
      return new Response(valid1024, {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    });
    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-11d-large-mismatch", prompt: "logo", width: 256, height: 256 },
        guard,
        largeMismatchFetch as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "MALFORMED_IMAGE" });

    const goodFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          success: true,
          result: { image: valid256.toString("base64") },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const ok = await runFluxKlein4B(
      FAKE_CREDS,
      { testId: "CF-11e-valid", prompt: "logo", width: 256, height: 256 },
      guard,
      goodFetch as unknown as typeof fetch,
    );
    expect(ok.format).toBe("png");
    expect(ok.decodedWidth).toBe(256);
    expect(ok.decodedHeight).toBe(256);
    expect(detectImageFormat(ok.imageBuffer)).toBe("png");
    expect(guard.getState().requestsUsed).toBe(5);
    expect(guard.getState().estimatedNeuronsUsed).toBeCloseTo(
      26.05 * 4 + 104.2,
      2,
    );
  });

  it("CF-12: budget guard blocks BOTH request cap and Neuron cap BEFORE HTTP", async () => {
    expect(
      estimateFluxKleinNeurons({ width: 1024, height: 1024 }),
    ).toBeCloseTo(104.2, 2);

    const valid256 = await makePng(256, 256);
    const reqGuard = new Phase0BudgetGuard({ maxRequests: 2, maxNeurons: 1000 });
    const fetchSpy = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          success: true,
          result: { image: valid256.toString("base64") },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    await runFluxKlein4B(
      FAKE_CREDS,
      { testId: "CF-12-1", prompt: "l1", width: 256, height: 256 },
      reqGuard,
      fetchSpy as unknown as typeof fetch,
    );
    await runFluxKlein4B(
      FAKE_CREDS,
      { testId: "CF-12-2", prompt: "l2", width: 256, height: 256 },
      reqGuard,
      fetchSpy as unknown as typeof fetch,
    );
    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-12-3", prompt: "l3", width: 256, height: 256 },
        reqGuard,
        fetchSpy as unknown as typeof fetch,
      ),
    ).rejects.toBeInstanceOf(BudgetExhaustedError);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const valid1024 = await makePng(1024, 1024);
    const fetch1024Spy = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          success: true,
          result: { image: valid1024.toString("base64") },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const neuronGuard = new Phase0BudgetGuard({ maxRequests: 6, maxNeurons: 200 });
    await runFluxKlein4B(
      FAKE_CREDS,
      { testId: "CF-12-n1", prompt: "n1", width: 1024, height: 1024 },
      neuronGuard,
      fetch1024Spy as unknown as typeof fetch,
    );
    await expect(
      runFluxKlein4B(
        FAKE_CREDS,
        { testId: "CF-12-n2", prompt: "n2", width: 1024, height: 1024 },
        neuronGuard,
        fetch1024Spy as unknown as typeof fetch,
      ),
    ).rejects.toBeInstanceOf(BudgetExhaustedError);
    expect(fetch1024Spy).toHaveBeenCalledTimes(1);
  });

  it("CF-13 (A02): prevents async concurrent races within the same process", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-async-race-"));
    try {
      const ledgerPath = path.join(tmpDir, "ledger.json");
      const guard = new Phase0BudgetGuard({
        maxRequests: 2,
        maxNeurons: 1000,
        ledgerPath,
      });

      const valid256 = await makePng(256, 256);
      const slowFetch = vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 35));
        return new Response(
          JSON.stringify({
            success: true,
            result: { image: valid256.toString("base64") },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      });

      const outcomes = await Promise.allSettled(
        Array.from({ length: 5 }, (_, idx) =>
          runFluxKlein4B(
            FAKE_CREDS,
            { testId: `RACE-${idx}`, prompt: `logo ${idx}`, width: 256, height: 256 },
            guard,
            slowFetch as unknown as typeof fetch,
          ),
        ),
      );

      const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
      const rejected = outcomes.filter((o) => o.status === "rejected");
      expect(fulfilled).toHaveLength(2);
      expect(rejected).toHaveLength(3);
      for (const rej of rejected) {
        expect((rej as PromiseRejectedResult).reason).toBeInstanceOf(
          BudgetExhaustedError,
        );
      }
      expect(slowFetch).toHaveBeenCalledTimes(2);

      const persisted = parseAndValidateLedger(fs.readFileSync(ledgerPath, "utf8"));
      expect(persisted.requestsUsed).toBe(2);
      expect(persisted.estimatedNeuronsUsed).toBeCloseTo(52.1, 2);
      expect(fs.existsSync(`${ledgerPath}.lock`)).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("CF-14 (A02): enforces Windows inter-process locking & conservative crash recovery across OS child processes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-multiproc-"));
    try {
      const ledgerPath = path.join(tmpDir, "shared-ledger.json");
      const budgetModuleUrl = pathToFileURL(
        path.resolve(import.meta.dirname, "../cloudflare/budget-guard.ts"),
      ).href;

      const workerScript = path.join(tmpDir, "worker.mts");
      fs.writeFileSync(
        workerScript,
        `import { Phase0BudgetGuard, BudgetExhaustedError } from ${JSON.stringify(budgetModuleUrl)};
const mode = process.argv[2]!;
const ledgerPath = process.argv[3]!;
const id = process.argv[4]!;
const guard = new Phase0BudgetGuard({ maxRequests: 2, maxNeurons: 1000, ledgerPath });
async function main() {
  try {
    const res = await guard.reserve({
      testId: id,
      mode: "generate",
      width: 1024,
      height: 1024,
      inputImageCount: 0,
      estimatedNeurons: 104.2,
    });
    if (mode === "crash") {
      process.exit(42);
    }
    await new Promise((r) => setTimeout(r, 25));
    await guard.settle(res.reservationId, { outcome: "success", elapsedMs: 25 });
    console.log("OK:" + id);
  } catch (err) {
    if (err instanceof BudgetExhaustedError) {
      console.log("EXHAUSTED:" + id);
      process.exit(0);
    }
    console.error(err);
    process.exit(1);
  }
}
void main();
`,
        "utf8",
      );

      const workers = await Promise.all([
        runTsWorker(workerScript, ["normal", ledgerPath, "P1"]),
        runTsWorker(workerScript, ["normal", ledgerPath, "P2"]),
        runTsWorker(workerScript, ["normal", ledgerPath, "P3"]),
        runTsWorker(workerScript, ["normal", ledgerPath, "P4"]),
      ]);
      for (const w of workers) {
        expect(w.code, `stdout=${w.stdout} stderr=${w.stderr}`).toBe(0);
      }

      const okCount = workers.filter((w) => w.stdout.includes("OK:")).length;
      const exhCount = workers.filter((w) =>
        w.stdout.includes("EXHAUSTED:"),
      ).length;
      expect(okCount).toBe(2);
      expect(exhCount).toBe(2);

      const crashLedgerPath = path.join(tmpDir, "crash-ledger.json");
      const crashRun = await runTsWorker(workerScript, [
        "crash",
        crashLedgerPath,
        "CRASH-1",
      ]);
      expect(crashRun.code).toBe(42);

      const nextGuard = new Phase0BudgetGuard({
        maxRequests: 2,
        maxNeurons: 1000,
        ledgerPath: crashLedgerPath,
      });
      const recovered = await nextGuard.refreshFromDisk();
      expect(recovered.requestsUsed).toBe(1);
      expect(recovered.estimatedNeuronsUsed).toBeCloseTo(104.2, 2);
      expect(recovered.records[0]?.status).toBe("crashed_unresolved");
      expect(recovered.records[0]?.outcome).toBe("interrupted_crash");

      const valid1024 = await makePng(1024, 1024);
      const fetchSpy = vi.fn(async () => {
        return new Response(
          JSON.stringify({
            success: true,
            result: { image: valid1024.toString("base64") },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      });
      await runFluxKlein4B(
        FAKE_CREDS,
        { testId: "AFTER-CRASH-1", prompt: "logo", width: 1024, height: 1024 },
        nextGuard,
        fetchSpy as unknown as typeof fetch,
      );
      await expect(
        runFluxKlein4B(
          FAKE_CREDS,
          { testId: "AFTER-CRASH-2", prompt: "logo", width: 1024, height: 1024 },
          nextGuard,
          fetchSpy as unknown as typeof fetch,
        ),
      ).rejects.toBeInstanceOf(BudgetExhaustedError);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 20_000);

  it("CF-16 (A02/A09): validates untouched Round 1 v1 ledger schema cleanly without resetting", () => {
    const r1LedgerJson = JSON.stringify({
      maxRequests: 6,
      maxNeurons: 1000,
      requestsUsed: 5,
      estimatedNeuronsUsed: 542.48,
      records: [
        { timestamp: "2026-12-08T12:36:39.375Z", testId: "CF-01", mode: "generate", width: 1024, height: 1024, inputImageCount: 0, estimatedNeurons: 104.2, outcome: "success", elapsedMs: 5287 },
        { timestamp: "2026-12-08T12:36:45.510Z", testId: "CF-02", mode: "generate", width: 1024, height: 1024, inputImageCount: 0, estimatedNeurons: 104.2, outcome: "success", elapsedMs: 6046 },
        { timestamp: "2026-12-08T12:36:48.208Z", testId: "CF-03", mode: "edit", width: 1024, height: 1024, inputImageCount: 1, estimatedNeurons: 109.57, outcome: "success", elapsedMs: 2672 },
        { timestamp: "2026-12-08T12:36:51.651Z", testId: "CF-04", mode: "edit", width: 1024, height: 1024, inputImageCount: 1, estimatedNeurons: 109.57, outcome: "success", elapsedMs: 3377 },
        { timestamp: "2026-12-08T12:36:54.954Z", testId: "CF-05", mode: "edit", width: 1024, height: 1024, inputImageCount: 2, estimatedNeurons: 114.94, outcome: "success", elapsedMs: 3275 },
      ],
    });
    const parsed = parseAndValidateLedger(r1LedgerJson);
    expect(parsed.requestsUsed).toBe(5);
    expect(parsed.estimatedNeuronsUsed).toBe(542.48);
  });

  it("CF-17 (A08): timed-out waiter NEVER deletes another owner's live lock", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-lock-own-"));
    try {
      const ledgerPath = path.join(tmpDir, "ledger.json");
      const lockPath = `${ledgerPath}.lock`;
      const ownerPayload = JSON.stringify({
        lockToken: "live-owner-token-001",
        pid: process.pid,
        acquiredAt: new Date().toISOString(),
      });
      fs.writeFileSync(lockPath, ownerPayload, "utf8");

      const waiterGuard = new Phase0BudgetGuard({
        maxRequests: 6,
        maxNeurons: 1000,
        ledgerPath,
        lockTimeoutMs: 60,
      });

      await expect(
        waiterGuard.reserve({
          testId: "WAITER",
          mode: "generate",
          width: 1024,
          height: 1024,
          inputImageCount: 0,
          estimatedNeurons: 104.2,
        }),
      ).rejects.toBeInstanceOf(BudgetLockError);

      expect(fs.existsSync(lockPath)).toBe(true);
      expect(fs.readFileSync(lockPath, "utf8")).toBe(ownerPayload);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("CF-18 (A08): multi-process lock contention (Owner + timed-out Waiter + Contender) & fail-closed stale lock", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-lock-contend-"));
    try {
      const ledgerPath = path.join(tmpDir, "contend-ledger.json");
      const budgetModuleUrl = pathToFileURL(
        path.resolve(import.meta.dirname, "../cloudflare/budget-guard.ts"),
      ).href;

      const scriptPath = path.join(tmpDir, "lock-actor.mts");
      fs.writeFileSync(
        scriptPath,
        `import { Phase0BudgetGuard, BudgetLockError } from ${JSON.stringify(budgetModuleUrl)};
import fs from "node:fs";
const role = process.argv[2]!;
const ledgerPath = process.argv[3]!;
const timeoutMs = Number(process.argv[4]!);
const holdMs = Number(process.argv[5]!);
const guard = new Phase0BudgetGuard({ maxRequests: 6, maxNeurons: 1000, ledgerPath, lockTimeoutMs: timeoutMs });
async function run() {
  if (role === "hold_via_lock_only") {
    const lockFile = ledgerPath + ".lock";
    const ownerPayload = JSON.stringify({ lockToken: "owner-A-live", pid: process.pid, acquiredAt: new Date().toISOString() });
    fs.writeFileSync(lockFile, ownerPayload, { flag: "wx", encoding: "utf8" });
    console.log("OWNER_A_ACQUIRED:" + Date.now());
    await new Promise((r) => setTimeout(r, holdMs));
    console.log("OWNER_A_RELEASING:" + Date.now());
    fs.rmSync(lockFile, { force: true });
    return;
  }
  try {
    const t0 = Date.now();
    const res = await guard.reserve({
      testId: role,
      mode: "generate",
      width: 256,
      height: 256,
      inputImageCount: 0,
      estimatedNeurons: 26.05,
    });
    const t1 = Date.now();
    await guard.settle(res.reservationId, { outcome: "success", elapsedMs: 10 });
    console.log("RESERVED:" + role + ":" + t0 + ":" + t1);
  } catch (err) {
    if (err instanceof BudgetLockError) {
      console.log("TIMEOUT:" + role + ":" + Date.now());
      return;
    }
    throw err;
  }
}
void run();
`,
        "utf8",
      );

      const ownerP = runTsWorker(scriptPath, [
        "hold_via_lock_only",
        ledgerPath,
        "2000",
        "450",
      ]);
      await new Promise((r) => setTimeout(r, 80));
      const waiterP = runTsWorker(scriptPath, ["WAITER_B", ledgerPath, "70", "0"]);
      const contenderP = runTsWorker(scriptPath, [
        "CONTENDER_C",
        ledgerPath,
        "3000",
        "0",
      ]);

      const [ownerRes, waiterRes, contenderRes] = await Promise.all([
        ownerP,
        waiterP,
        contenderP,
      ]);
      expect(ownerRes.code).toBe(0);
      expect(waiterRes.code).toBe(0);
      expect(contenderRes.code).toBe(0);
      expect(waiterRes.stdout).toContain("TIMEOUT:WAITER_B:");
      expect(contenderRes.stdout).toContain("RESERVED:CONTENDER_C:");

      const releaseTs = Number(
        ownerRes.stdout.match(/OWNER_A_RELEASING:(\d+)/)![1],
      );
      const contenderDoneTs = Number(
        contenderRes.stdout.match(/RESERVED:CONTENDER_C:\d+:(\d+)/)![1],
      );
      expect(contenderDoneTs).toBeGreaterThanOrEqual(releaseTs);

      const staleLedger = path.join(tmpDir, "stale-ledger.json");
      const staleLockPath = `${staleLedger}.lock`;
      const staleBody = JSON.stringify({
        lockToken: "dead-owner-999999",
        pid: 999999,
        acquiredAt: "2020-01-01T00:00:00.000Z",
      });
      fs.writeFileSync(staleLockPath, staleBody, "utf8");

      const contenders = await Promise.all([
        runTsWorker(scriptPath, ["STALE_1", staleLedger, "60", "0"]),
        runTsWorker(scriptPath, ["STALE_2", staleLedger, "60", "0"]),
        runTsWorker(scriptPath, ["STALE_3", staleLedger, "60", "0"]),
      ]);
      for (const c of contenders) {
        expect(c.code).toBe(0);
        expect(c.stdout).toContain("TIMEOUT:");
      }
      expect(fs.existsSync(staleLockPath)).toBe(true);
      expect(fs.readFileSync(staleLockPath, "utf8")).toBe(staleBody);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 20_000);

  it("CF-19 (A09/A17): rejects under-accounting across ALL statuses (incl. rejected_no_charge), duplicate IDs, bad pairs & missing ledger after init", async () => {
    const underV1 = JSON.stringify({
      maxRequests: 6,
      maxNeurons: 1000,
      requestsUsed: 5,
      estimatedNeuronsUsed: 438.28,
      records: [
        { timestamp: "2026-12-08T12:36:39.375Z", testId: "CF-01", mode: "generate", width: 1024, height: 1024, inputImageCount: 0, estimatedNeurons: 0, outcome: "success", elapsedMs: 5287 },
        { timestamp: "2026-12-08T12:36:45.510Z", testId: "CF-02", mode: "generate", width: 1024, height: 1024, inputImageCount: 0, estimatedNeurons: 104.2, outcome: "success", elapsedMs: 6046 },
        { timestamp: "2026-12-08T12:36:48.208Z", testId: "CF-03", mode: "edit", width: 1024, height: 1024, inputImageCount: 1, estimatedNeurons: 109.57, outcome: "success", elapsedMs: 2672 },
        { timestamp: "2026-12-08T12:36:51.651Z", testId: "CF-04", mode: "edit", width: 1024, height: 1024, inputImageCount: 1, estimatedNeurons: 109.57, outcome: "success", elapsedMs: 3377 },
        { timestamp: "2026-12-08T12:36:54.954Z", testId: "CF-05", mode: "edit", width: 1024, height: 1024, inputImageCount: 2, estimatedNeurons: 114.94, outcome: "success", elapsedMs: 3275 },
      ],
    });
    expect(() => parseAndValidateLedger(underV1)).toThrow(BudgetLedgerCorruptError);

    for (const [status, outcome] of [
      ["settled_success", "success"],
      ["settled_api_error", "api_error"],
      ["settled_timeout", "timeout"],
      ["settled_malformed", "malformed"],
      ["crashed_unresolved", "interrupted_crash"],
      ["settled_rejected_no_charge", "rejected_no_charge"],
    ]) {
      const tamperedV2 = JSON.stringify({
        schemaVersion: 2,
        maxRequests: 6,
        maxNeurons: 1000,
        requestsUsed: 1,
        estimatedNeuronsUsed: 0,
        records: [
          {
            reservationId: "id-1",
            timestamp: "2026-12-08T12:00:00.000Z",
            testId: "T1",
            mode: "generate",
            width: 1024,
            height: 1024,
            inputImageCount: 0,
            reservedNeurons: 104.2,
            estimatedNeurons: 0,
            status,
            outcome,
            elapsedMs: 10,
            pid: 1,
          },
        ],
      });
      expect(() => parseAndValidateLedger(tamperedV2)).toThrow(
        BudgetLedgerCorruptError,
      );
    }

    const dupId = JSON.stringify({
      schemaVersion: 2,
      maxRequests: 6,
      maxNeurons: 1000,
      requestsUsed: 2,
      estimatedNeuronsUsed: 208.4,
      records: [
        { reservationId: "same-id", timestamp: "2026-12-08T12:00:00.000Z", testId: "T1", mode: "generate", width: 1024, height: 1024, inputImageCount: 0, reservedNeurons: 104.2, estimatedNeurons: 104.2, status: "settled_success", outcome: "success", elapsedMs: 10, pid: 1 },
        { reservationId: "same-id", timestamp: "2026-12-08T12:00:01.000Z", testId: "T2", mode: "generate", width: 1024, height: 1024, inputImageCount: 0, reservedNeurons: 104.2, estimatedNeurons: 104.2, status: "settled_success", outcome: "success", elapsedMs: 10, pid: 1 },
      ],
    });
    expect(() => parseAndValidateLedger(dupId)).toThrow(BudgetLedgerCorruptError);

    const badPair = JSON.stringify({
      schemaVersion: 2,
      maxRequests: 6,
      maxNeurons: 1000,
      requestsUsed: 1,
      estimatedNeuronsUsed: 104.2,
      records: [
        { reservationId: "id-bad-pair", timestamp: "2026-12-08T12:00:00.000Z", testId: "T1", mode: "generate", width: 1024, height: 1024, inputImageCount: 0, reservedNeurons: 104.2, estimatedNeurons: 104.2, status: "settled_success", outcome: "timeout", elapsedMs: 10, pid: 1 },
      ],
    });
    expect(() => parseAndValidateLedger(badPair)).toThrow(BudgetLedgerCorruptError);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-sem-"));
    try {
      const ledgerPath = path.join(tmpDir, "ledger.json");
      const guard = new Phase0BudgetGuard({
        maxRequests: 6,
        maxNeurons: 1000,
        ledgerPath,
      });
      const r = await guard.reserve({
        testId: "R1",
        mode: "generate",
        width: 256,
        height: 256,
        inputImageCount: 0,
        estimatedNeurons: 26.05,
      });
      await guard.settle(r.reservationId, { outcome: "success", elapsedMs: 5 });
      await expect(
        guard.settle(r.reservationId, { outcome: "api_error", elapsedMs: 6 }),
      ).rejects.toBeInstanceOf(BudgetLedgerCorruptError);

      fs.rmSync(ledgerPath, { force: true });
      await expect(
        guard.reserve({
          testId: "AFTER-DELETE",
          mode: "generate",
          width: 256,
          height: 256,
          inputImageCount: 0,
          estimatedNeurons: 26.05,
        }),
      ).rejects.toBeInstanceOf(BudgetLedgerCorruptError);

      expect(
        () =>
          new Phase0BudgetGuard({
            maxRequests: 6,
            maxNeurons: 1000,
            ledgerPath,
          }),
      ).toThrow(BudgetLedgerCorruptError);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("CF-20 (A18): historical Phase 0 guard fails closed with BUDGET_LEDGER_CORRUPT if historical ledger disappears (0 HTTP calls)", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-hist-"));
    try {
      const missingHistoricalPath = path.join(tmpDir, "cloudflare-ledger.json");
      // Without --init-ledger bootstrap flag, missing historical ledger MUST fail closed
      expect(() =>
        openHistoricalPhase0Guard({
          ledgerPath: missingHistoricalPath,
          allowInitialBootstrap: false,
        }),
      ).toThrow(BudgetLedgerCorruptError);

      // Clean bootstrap initializes ONLY when ledger & .init are absent, and refuses re-bootstrap once present
      const fresh = openHistoricalPhase0Guard({
        ledgerPath: missingHistoricalPath,
        allowInitialBootstrap: true,
      });
      expect(fresh.getState().requestsUsed).toBe(0);
      fs.writeFileSync(
        missingHistoricalPath,
        JSON.stringify({
          maxRequests: 6,
          maxNeurons: 1000,
          requestsUsed: 0,
          estimatedNeuronsUsed: 0,
          records: [],
        }),
        "utf8",
      );
      expect(() =>
        openHistoricalPhase0Guard({
          ledgerPath: missingHistoricalPath,
          allowInitialBootstrap: true,
        }),
      ).toThrow(BudgetLedgerCorruptError);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("CF-15 (A02): fails closed on malformed/truncated ledger or persistence failure BEFORE HTTP", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-corrupt-"));
    try {
      const truncatedPath = path.join(tmpDir, "truncated.json");
      fs.writeFileSync(truncatedPath, '{"maxRequests": 6', "utf8");
      expect(
        () =>
          new Phase0BudgetGuard({
            maxRequests: 6,
            maxNeurons: 1000,
            ledgerPath: truncatedPath,
          }),
      ).toThrow(BudgetLedgerCorruptError);

      const cleanPath = path.join(tmpDir, "mutated.json");
      const guard = new Phase0BudgetGuard({
        maxRequests: 6,
        maxNeurons: 1000,
        ledgerPath: cleanPath,
      });
      fs.writeFileSync(cleanPath, "{ corrupt-json", "utf8");
      const fetchSpy = vi.fn();
      await expect(
        runFluxKlein4B(
          FAKE_CREDS,
          { testId: "CORRUPT", prompt: "logo", width: 256, height: 256 },
          guard,
          fetchSpy as unknown as typeof fetch,
        ),
      ).rejects.toBeInstanceOf(BudgetLedgerCorruptError);
      expect(fetchSpy).not.toHaveBeenCalled();

      const blockerFile = path.join(tmpDir, "not-a-dir");
      fs.writeFileSync(blockerFile, "file", "utf8");
      const unwritableGuard = new Phase0BudgetGuard({
        maxRequests: 6,
        maxNeurons: 1000,
        ledgerPath: path.join(blockerFile, "ledger.json"),
      });
      await expect(
        runFluxKlein4B(
          FAKE_CREDS,
          { testId: "PERSIST-ERR", prompt: "logo", width: 256, height: 256 },
          unwritableGuard,
          fetchSpy as unknown as typeof fetch,
        ),
      ).rejects.toThrow();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("SEC-01 (A11/A15): catches quoted JSON creds, all aliases, .out/.log, valid ..cache dir leaks & blocks junctions", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lc-sec-scan-"));
    try {
      const scanDir = path.join(tmpRoot, "workspace");
      const dotCacheDir = path.join(scanDir, "..cache");
      const externalDir = path.join(tmpRoot, "external-secret-store");
      const outDir = path.join(scanDir, ".out", "cloudflare");
      fs.mkdirSync(dotCacheDir, { recursive: true });
      fs.mkdirSync(outDir, { recursive: true });
      fs.mkdirSync(externalDir, { recursive: true });

      const cleanFile = path.join(scanDir, "safe.md");
      fs.writeFileSync(cleanFile, "# Safe Doc\nToken: <TOKEN>\n", "utf8");
      expect(scanDirectorySecrets(scanDir).passed).toBe(true);

      const synthTok = ["tok", "synthetic", "secret", "0123456789abcdef"].join("_");
      const synthAcct = "0123456789abcdef0123456789abcdef";

      // Quoted JSON properties + dot-prefixed valid ..cache directory inside scanDir
      fs.writeFileSync(
        path.join(scanDir, "config-leak.json"),
        JSON.stringify(
          {
            CLOUDFLARE_API_TOKEN: synthTok,
            CLOUDFLARE_ACCOUNT_ID: synthAcct,
            nested: { API_TOKEN: synthTok, ACCOUNT_ID: synthAcct },
          },
          null,
          2,
        ),
        "utf8",
      );
      fs.writeFileSync(
        path.join(dotCacheDir, "cached.txt"),
        `API_TOKEN=${synthTok}\n`,
        "utf8",
      );

      fs.writeFileSync(
        path.join(scanDir, "verification.log"),
        `API_TOKEN=${synthTok}\nACCOUNT_ID=${synthAcct}\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(outDir, "leak-report.json"),
        `{"LOGO_CRAFTER_CLOUDFLARE_API_TOKEN":"${synthTok}"}\n`,
        "utf8",
      );

      fs.writeFileSync(path.join(scanDir, ".env.production"), "FOO=bar\n", "utf8");
      fs.writeFileSync(path.join(scanDir, "server.key"), "keydata", "utf8");
      fs.writeFileSync(path.join(scanDir, "my-credentials.json"), "{}", "utf8");

      fs.writeFileSync(
        path.join(externalDir, "real-like.txt"),
        "MARKER_MUST_NEVER_BE_READ_BY_SCANNER\n",
        "utf8",
      );
      fs.symlinkSync(externalDir, path.join(scanDir, "ext-junction"), "junction");

      const scanRes = scanDirectorySecrets(scanDir);
      expect(scanRes.passed).toBe(false);
      expect(scanRes.mechanism).toBe("bounded-heuristic-v2");
      const filesFound = scanRes.findings.map((f) => f.file);
      expect(filesFound).toContain("config-leak.json");
      expect(filesFound).toContain("..cache/cached.txt");
      expect(filesFound).toContain("verification.log");
      expect(filesFound).toContain(".out/cloudflare/leak-report.json");
      expect(filesFound).toContain(".env.production");
      expect(filesFound).toContain("server.key");
      expect(filesFound).toContain("my-credentials.json");
      expect(filesFound).toContain("ext-junction");

      expect(JSON.stringify(scanRes)).not.toContain(
        "MARKER_MUST_NEVER_BE_READ_BY_SCANNER",
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("CF-21 (A15/B14): default PoC Vitest & child-process workers enforce OFFLINE_NETWORK_BLOCKED across fetch, default & named ESM HTTP/HTTPS exports", async () => {
    await expect(globalThis.fetch("https://example.invalid/poc-guard")).rejects.toThrow(
      /OFFLINE_NETWORK_BLOCKED/,
    );
    expect(() => (http.request as unknown as (u: string) => unknown)("https://example.invalid")).toThrow(
      /OFFLINE_NETWORK_BLOCKED/,
    );
    expect(() => (https.request as unknown as (u: string) => unknown)("https://example.invalid")).toThrow(
      /OFFLINE_NETWORK_BLOCKED/,
    );
    expect(() => (httpRequest as unknown as (u: string) => unknown)("https://example.invalid")).toThrow(
      /OFFLINE_NETWORK_BLOCKED/,
    );
    expect(() => (httpGet as unknown as (u: string) => unknown)("https://example.invalid")).toThrow(
      /OFFLINE_NETWORK_BLOCKED/,
    );
    expect(() => (httpsRequest as unknown as (u: string) => unknown)("https://example.invalid")).toThrow(
      /OFFLINE_NETWORK_BLOCKED/,
    );
    expect(() => (httpsGet as unknown as (u: string) => unknown)("https://example.invalid")).toThrow(
      /OFFLINE_NETWORK_BLOCKED/,
    );

    // Ambient synthetic credentials inside a PoC worker still hit OFFLINE_NETWORK_BLOCKED
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-poc-netguard-"));
    try {
      const workerScript = path.join(tmpDir, "guard-worker.mts");
      const credModuleUrl = pathToFileURL(
        path.resolve(import.meta.dirname, "../cloudflare/credentials.ts"),
      ).href;
      fs.writeFileSync(
        workerScript,
        `import { request as namedReq } from "node:http";
import { loadCloudflareCredentials } from ${JSON.stringify(credModuleUrl)};
const loaded = loadCloudflareCredentials();
if (loaded.source !== "env") process.exit(3);
try {
  await globalThis.fetch("https://example.invalid/poc-child");
  process.exit(1);
} catch (err) {
  console.log("FETCH_ERR=" + String((err as Error).message));
}
try {
  (namedReq as unknown as (u: string) => unknown)("https://example.invalid/poc-child-named");
  process.exit(2);
} catch (err) {
  console.log("NAMED_ERR=" + String((err as Error).message));
}
`,
        "utf8",
      );
      const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
      const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");
      const res = await runTsWorker(workerScript, [], {
        [acctKey]: ["acct", "poc", "ambient1234567890"].join("_"),
        [tokKey]: ["tok", "poc", "ambient1234567890"].join("_"),
      });
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("FETCH_ERR=OFFLINE_NETWORK_BLOCKED");
      expect(res.stdout).toContain("NAMED_ERR=OFFLINE_NETWORK_BLOCKED");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
