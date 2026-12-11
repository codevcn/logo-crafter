import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { runCliWithApp } from "../../src/cli/commands/register-commands.js";
import type { TtyReadableStream } from "../../src/cli/prompts/credential-prompt.js";
import { createApplication, type ApplicationDependencies } from "../../src/composition-root.js";
import { loadCloudflareCredentials } from "../../src/config/credentials.js";
import { getProtectedWorkspaceRoots, resolveCanonicalStateDir } from "../../src/config/paths.js";
import type { HttpTransport } from "../../src/providers/cloudflare/http.js";
import { MODEL_ID } from "../../src/schemas/constants.js";
import { createSolidRaster } from "../fixtures/raster-fixtures.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createVerifiedAuthTransport(
  options: {
    onUrl?: (url: string, method?: string) => void;
    tokenStatus?: string;
    verifyHttpStatus?: number;
    modelFound?: boolean;
    failNetwork?: boolean;
  } = {},
): HttpTransport {
  return {
    fetch: async (url, init) => {
      options.onUrl?.(url, init?.method);
      if (options.failNetwork) {
        throw new Error("simulated_network_error_secret");
      }
      if (url.includes("/user/tokens/verify")) {
        const status = options.verifyHttpStatus ?? 200;
        if (status !== 200) {
          return new Response(
            JSON.stringify({ success: false, errors: [{ code: 10000, message: "auth_err" }] }),
            { status, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            success: true,
            result: { status: options.tokenStatus ?? "active" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/ai/models/search")) {
        const found = options.modelFound ?? true;
        return new Response(
          JSON.stringify({
            success: true,
            result: found ? [{ name: MODEL_ID, task: { name: "Text-to-Image" } }] : [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/accounts/") && !url.includes("/ai/run/")) {
        return new Response(
          JSON.stringify({ success: true, result: { type: "standard" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected provider URL during setup: ${url}`);
    },
  };
}

async function runCliCapture(argv: readonly string[], deps: ApplicationDependencies = {}) {
  let stdout = "";
  let stderr = "";
  const app = createApplication({
    ...deps,
    stdout: (s) => {
      stdout += s;
    },
    stderr: (s) => {
      stderr += s;
    },
  });
  const code = await runCliWithApp(["node", "logocrafter", ...argv], app);
  return {
    code,
    stdout,
    stderr,
    json: stdout.trim().startsWith("{") ? JSON.parse(stdout) : null,
  };
}

describe("Integration Tests: logocrafter setup", () => {
  it("SETUP-INT-01: configures via --stdin (JSON and KEY=VALUE), verifies auth with 0 inference calls, auto-inits quota, and works with doctor", async () => {
    const base = makeTempDir("lc-setup-stdin-");
    const stateDir = path.join(base, "state-json");
    const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
    const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");
    const sampleAcct = ["acct", "setup", "json", "1234567890"].join("_");
    const sampleTok = ["tok", "setup", "json", "1234567890"].join("_");

    const seenCalls: Array<{ url: string; method?: string }> = [];
    const transport = createVerifiedAuthTransport({
      onUrl: (url, method) => seenCalls.push({ url, method }),
    });

    const jsonRes = await runCliCapture(["setup", "--stdin", "--daily-limit", "3500", "--json"], {
      stateDirectory: stateDir,
      transport,
      env: {},
      readStdinText: async () =>
        JSON.stringify({
          [acctKey]: sampleAcct,
          [tokKey]: sampleTok,
        }),
    });

    expect(jsonRes.code).toBe(0);
    expect(jsonRes.stderr).toBe("");
    expect(jsonRes.stdout).not.toContain(sampleAcct);
    expect(jsonRes.stdout).not.toContain(sampleTok);
    expect(jsonRes.json.success).toBe(true);
    expect(jsonRes.json.command).toBe("setup");
    expect(jsonRes.json.data).toEqual({
      configured: true,
      cleared: false,
      source: "canonical-store",
      verified: true,
      ledgerInitialized: true,
      ledgerAlreadyInitialized: false,
      dailyLimit: 3500,
      stateDir,
    });
    expect(seenCalls.every((c) => c.method === "GET" && !c.url.includes("/ai/run/"))).toBe(true);
    expect(fs.existsSync(path.join(stateDir, "credentials.txt"))).toBe(true);
    expect(fs.existsSync(path.join(stateDir, "ledger.json"))).toBe(true);
    expect(fs.existsSync(path.join(stateDir, "ledger.json.init"))).toBe(true);

    // Doctor & quota recognize the canonical store immediately
    const docRes = await runCliCapture(["doctor", "--json"], {
      stateDirectory: stateDir,
      transport,
      env: {},
    });
    expect(docRes.code).toBe(0);
    expect(docRes.json.data.readiness.aiInference).toBe(true);
    expect(docRes.json.data.checks.credentials).toEqual({
      ok: true,
      source: "canonical-store",
      errorCode: null,
    });
    expect(docRes.json.data.checks.ledger.initialized).toBe(true);

    const quotaRes = await runCliCapture(["quota", "--json"], {
      stateDirectory: stateDir,
      env: {},
    });
    expect(quotaRes.code).toBe(0);
    expect(quotaRes.json.usage.dailyLimit).toBe(3500);

    // KEY=VALUE stdin input also works cleanly
    const stateKv = path.join(base, "state-kv");
    const kvAcct = ["acct", "setup", "kv", "abcdef123456"].join("_");
    const kvTok = ["tok", "setup", "kv", "abcdef123456"].join("_");
    const kvRes = await runCliCapture(["setup", "--stdin", "--json"], {
      stateDirectory: stateKv,
      transport,
      env: {},
      readStdinText: async () => `${acctKey}=${kvAcct}\n${tokKey}=${kvTok}\n`,
    });
    expect(kvRes.code).toBe(0);
    expect(kvRes.stdout).not.toContain(kvAcct);
    expect(kvRes.stdout).not.toContain(kvTok);
    expect(loadCloudflareCredentials({ env: {}, stateDirectory: stateKv })).toEqual({
      accountId: kvAcct,
      apiToken: kvTok,
      source: "canonical-store",
    });
  }, 20_000);

  it("SETUP-INT-02: supports interactive TTY masking without stdout leaks, and fails closed on non-TTY without --stdin", async () => {
    const base = makeTempDir("lc-setup-tty-");
    const stateDir = path.join(base, "state-tty");
    const sampleAcct = ["acct", "tty", "int", "12345678"].join("_");
    const sampleTok = ["tok", "tty", "int", "secret9876"].join("_");

    // Non-TTY without --stdin or --clear fails closed immediately
    const nonTtyRes = await runCliCapture(["setup", "--json"], {
      stateDirectory: stateDir,
      env: {},
      isInteractiveTty: () => false,
    });
    expect(nonTtyRes.code).toBe(2);
    expect(nonTtyRes.json.error.code).toBe("INVALID_INPUT");
    expect(fs.existsSync(path.join(stateDir, "credentials.txt"))).toBe(false);

    // Interactive TTY writes masked prompts to stderr and clean single JSON to stdout
    const ttyStream = new PassThrough() as PassThrough & TtyReadableStream;
    ttyStream.isTTY = true;
    ttyStream.setRawMode = (m: boolean) => {
      ttyStream.isRaw = m;
      return ttyStream;
    };

    const runPromise = runCliCapture(["setup", "--json"], {
      stateDirectory: stateDir,
      transport: createVerifiedAuthTransport(),
      env: {},
      stdin: ttyStream,
    });

    ttyStream.write(`${sampleAcct}\r\n${sampleTok}\r\n`);
    const ttyRes = await runPromise;
    expect(ttyRes.code).toBe(0);
    expect(ttyRes.stderr).toContain("Cloudflare Account ID: ");
    expect(ttyRes.stderr).toContain("Cloudflare API Token (hidden): ");
    expect(ttyRes.stderr).toContain("*".repeat(sampleTok.length));
    expect(ttyRes.stderr).not.toContain(sampleTok);
    expect(ttyRes.stdout).not.toContain(sampleAcct);
    expect(ttyRes.stdout).not.toContain(sampleTok);
    expect(ttyRes.json.data).toMatchObject({
      configured: true,
      cleared: false,
      source: "canonical-store",
      verified: true,
      ledgerInitialized: true,
      ledgerAlreadyInitialized: false,
    });
  }, 15_000);

  it("SETUP-INT-03: preserves existing ledger untouched, supports --skip-verify, and clears safely with --clear", async () => {
    const base = makeTempDir("lc-setup-preserve-");
    const stateDir = path.join(base, "state");
    const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
    const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");
    const acct1 = ["acct", "first", "1234567890ab"].join("_");
    const tok1 = ["tok", "first", "1234567890ab"].join("_");
    const acct2 = ["acct", "second", "1234567890cd"].join("_");
    const tok2 = ["tok", "second", "1234567890cd"].join("_");

    // Pre-initialize ledger with custom daily limit 2000
    const initRes = await runCliCapture(["init", "--daily-limit", "2000", "--json"], {
      stateDirectory: stateDir,
      env: {},
    });
    expect(initRes.code).toBe(0);
    const ledgerPath = path.join(stateDir, "ledger.json");
    const ledgerBefore = fs.readFileSync(ledgerPath, "utf8");

    // Setup with --skip-verify and --daily-limit 5000 preserves existing 2000-Neuron ledger!
    let verifyCalls = 0;
    const trackingTransport = createVerifiedAuthTransport({
      onUrl: () => {
        verifyCalls += 1;
      },
    });
    const setupSkip = await runCliCapture(
      ["setup", "--stdin", "--skip-verify", "--daily-limit", "5000", "--json"],
      {
        stateDirectory: stateDir,
        transport: trackingTransport,
        env: {},
        readStdinText: async () => `${acctKey}=${acct1}\n${tokKey}=${tok1}\n`,
      },
    );
    expect(setupSkip.code).toBe(0);
    expect(verifyCalls).toBe(0);
    expect(setupSkip.json.data).toEqual({
      configured: true,
      cleared: false,
      source: "canonical-store",
      verified: false,
      ledgerInitialized: true,
      ledgerAlreadyInitialized: true,
      dailyLimit: 2000,
      stateDir,
    });
    expect(fs.readFileSync(ledgerPath, "utf8")).toBe(ledgerBefore);

    // Re-running setup updates credentials.txt and still preserves existing ledger
    const setupUpdate = await runCliCapture(["setup", "--stdin", "--skip-verify", "--json"], {
      stateDirectory: stateDir,
      transport: trackingTransport,
      env: {},
      readStdinText: async () => `${acctKey}=${acct2}\n${tokKey}=${tok2}\n`,
    });
    expect(setupUpdate.code).toBe(0);
    expect(setupUpdate.json.data.ledgerAlreadyInitialized).toBe(true);
    expect(loadCloudflareCredentials({ env: {}, stateDirectory: stateDir })).toMatchObject({
      accountId: acct2,
      apiToken: tok2,
      source: "canonical-store",
    });
    expect(fs.readFileSync(ledgerPath, "utf8")).toBe(ledgerBefore);

    // --clear deletes ONLY credentials.txt and keeps ledger.json intact
    const clearRes = await runCliCapture(["setup", "--clear", "--json"], {
      stateDirectory: stateDir,
      env: {},
    });
    expect(clearRes.code).toBe(0);
    expect(clearRes.json.data).toEqual({
      configured: false,
      cleared: true,
      removed: true,
      source: "canonical-store",
      verified: false,
      ledgerInitialized: true,
      ledgerAlreadyInitialized: true,
      stateDir,
    });
    expect(fs.existsSync(path.join(stateDir, "credentials.txt"))).toBe(false);
    expect(fs.readFileSync(ledgerPath, "utf8")).toBe(ledgerBefore);

    // Second --clear is idempotent
    const clearAgain = await runCliCapture(["setup", "--clear", "--json"], {
      stateDirectory: stateDir,
      env: {},
    });
    expect(clearAgain.code).toBe(0);
    expect(clearAgain.json.data.removed).toBe(false);

    // --clear on uninitialized dir does not create ledger.json
    const freshClearDir = path.join(base, "fresh-clear");
    const clearFresh = await runCliCapture(["setup", "--clear", "--json"], {
      stateDirectory: freshClearDir,
      env: {},
    });
    expect(clearFresh.code).toBe(0);
    expect(clearFresh.json.data).toMatchObject({
      configured: false,
      cleared: true,
      removed: false,
      ledgerInitialized: false,
      ledgerAlreadyInitialized: false,
    });
    expect(fs.existsSync(path.join(freshClearDir, "ledger.json"))).toBe(false);
  }, 15_000);

  it("SETUP-INT-04: rejects --api-token/--account-id flags, placeholders, failed verifyAuth, and in-repo paths with zero secret leakage", async () => {
    const base = makeTempDir("lc-setup-sec-");
    const stateDir = path.join(base, "state");
    const repoDir = path.join(base, "fake-repo");
    fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });

    const secretTok = ["tok", "secret", "leak", "probe", "987654321"].join("_");
    const secretAcct = ["acct", "secret", "leak", "probe", "123456"].join("_");

    // 1) Reject --api-token / --account-id argv flags fail-closed (JSON & human modes) with 0 secret echo
    for (const badArgv of [
      ["setup", "--api-token", secretTok, "--json"],
      ["setup", "--account-id", secretAcct, "--json"],
      ["setup", "--api-token", secretTok],
      ["setup", "--account-id", secretAcct],
      ["setup", "--clear", "--stdin", "--json"],
      ["setup", "--clear", "--skip-verify", "--json"],
      ["setup", "--stdin", "--daily-limit", "0", "--json"],
      ["setup", "--stdin", "--daily-limit", "5001", "--json"],
    ]) {
      const r = await runCliCapture(badArgv, {
        stateDirectory: stateDir,
        env: {},
        readStdinText: async () => JSON.stringify({ accountId: secretAcct, apiToken: secretTok }),
      });
      expect(r.code).toBe(2);
      expect(r.stdout).not.toContain(secretTok);
      expect(r.stdout).not.toContain(secretAcct);
      expect(r.stderr).not.toContain(secretTok);
      expect(r.stderr).not.toContain(secretAcct);
      if (r.json) {
        expect(r.json.error.code).toBe("INVALID_INPUT");
      }
    }

    // 2) Reject malformed JSON / placeholder / short stdin inputs without secret echo
    for (const badStdin of [
      `{"apiToken":"${secretTok}"`,
      JSON.stringify({ accountId: "<YOUR_ACCOUNT_ID>", apiToken: secretTok }),
      JSON.stringify({ accountId: secretAcct, apiToken: "short" }),
      JSON.stringify({ accountId: secretAcct, apiToken: "placeholder_token_1234" }),
    ]) {
      const r = await runCliCapture(["setup", "--stdin", "--json"], {
        stateDirectory: stateDir,
        env: {},
        readStdinText: async () => badStdin,
      });
      expect(r.code).toBe(2);
      expect(r.json.error.code).toBe("INVALID_INPUT");
      expect(r.stdout).not.toContain(secretTok);
      expect(r.stderr).not.toContain(secretTok);
    }

    // 3) Failed verifyAuth (401 / disabled token / model missing / network error) never writes credentials.txt or ledger.json
    for (const transport of [
      createVerifiedAuthTransport({ verifyHttpStatus: 401 }),
      createVerifiedAuthTransport({ tokenStatus: "disabled" }),
      createVerifiedAuthTransport({ modelFound: false }),
      createVerifiedAuthTransport({ failNetwork: true }),
    ]) {
      const r = await runCliCapture(["setup", "--stdin", "--json"], {
        stateDirectory: stateDir,
        transport,
        env: {},
        readStdinText: async () => JSON.stringify({ accountId: secretAcct, apiToken: secretTok }),
      });
      expect(r.code).toBeGreaterThanOrEqual(3);
      expect(r.stdout).not.toContain(secretTok);
      expect(r.stdout).not.toContain(secretAcct);
      expect(r.stderr).not.toContain(secretTok);
      expect(fs.existsSync(path.join(stateDir, "credentials.txt"))).toBe(false);
      expect(fs.existsSync(path.join(stateDir, "ledger.json"))).toBe(false);
    }

    // 4) In-repo canonical state dir fails closed with Exit 3 FORBIDDEN_IN_REPO_CREDENTIALS before any network call
    let netCalls = 0;
    const inRepoRes = await runCliCapture(["setup", "--stdin", "--json"], {
      stateDirectory: path.join(repoDir, "nested"),
      workspaceRoots: [repoDir],
      transport: createVerifiedAuthTransport({
        onUrl: () => {
          netCalls += 1;
        },
      }),
      env: {},
      readStdinText: async () => JSON.stringify({ accountId: secretAcct, apiToken: secretTok }),
    });
    expect(inRepoRes.code).toBe(3);
    expect(inRepoRes.json.error.code).toBe("FORBIDDEN_IN_REPO_CREDENTIALS");
    expect(netCalls).toBe(0);
    expect(inRepoRes.stdout).not.toContain(secretTok);

    // 5) Existing env & LOGO_CRAFTER_CREDENTIALS_FILE precedence stays isolated over canonical-store
    const extCredFile = path.join(base, "override-creds.txt");
    const envAcct = ["acct", "env", "override", "123456"].join("_");
    const envTok = ["tok", "env", "override", "123456"].join("_");
    const fileAcct = ["acct", "file", "override", "123456"].join("_");
    const fileTok = ["tok", "file", "override", "123456"].join("_");
    const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
    const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");
    fs.writeFileSync(extCredFile, `${acctKey}=${fileAcct}\n${tokKey}=${fileTok}\n`, "utf8");

    const saved = await runCliCapture(["setup", "--stdin", "--skip-verify", "--json"], {
      stateDirectory: stateDir,
      env: {},
      readStdinText: async () => JSON.stringify({ accountId: secretAcct, apiToken: secretTok }),
    });
    expect(saved.code).toBe(0);

    expect(
      loadCloudflareCredentials({
        stateDirectory: stateDir,
        env: { [acctKey]: envAcct, [tokKey]: envTok, LOGO_CRAFTER_CREDENTIALS_FILE: extCredFile },
      }).source,
    ).toBe("env");
    expect(
      loadCloudflareCredentials({
        stateDirectory: stateDir,
        env: { LOGO_CRAFTER_CREDENTIALS_FILE: extCredFile },
      }).source,
    ).toBe("external-file");
    expect(
      loadCloudflareCredentials({
        stateDirectory: stateDir,
        env: {},
      }).source,
    ).toBe("canonical-store");
  }, 15_000);

  it("SETUP-INT-05 / HOTFIX-021: allows setup/doctor/clear from OS home, drive root, and canonical parent cwds while blocking repo and unmarked-sibling cwds", async () => {
    const base = makeTempDir("lc-setup-cwd-");
    const fakeHome = path.join(base, "fake-home");
    const fakeStateDir = resolveCanonicalStateDir(process.platform, fakeHome);
    const fakeStateParent = path.dirname(fakeStateDir);
    const unmarkedSibling = path.join(base, "unmarked-site");
    const unmarkedStateInside = path.join(unmarkedSibling, "state-inside");
    const markedRepo = path.join(base, "marked-repo");
    const markedStateInside = path.join(markedRepo, "state-inside");

    fs.mkdirSync(fakeStateParent, { recursive: true });
    fs.mkdirSync(unmarkedSibling, { recursive: true });
    fs.mkdirSync(path.join(markedRepo, ".git"), { recursive: true });

    const acct = ["acct", "cwd", "test", "12345678"].join("_");
    const tok = ["tok", "cwd", "test", "secret987"].join("_");

    let netCalls = 0;
    const transport = createVerifiedAuthTransport({
      onUrl: () => {
        netCalls += 1;
      },
    });

    const origCwd = process.cwd();
    try {
      // 1) cwd = drive root of temp dir (no repo markers) -> PASS without passing workspaceRoots
      const tempDriveRoot = path.parse(base).root;
      const rootHasMarker = [".git", "pnpm-workspace.yaml", "package.json"].some((m) =>
        fs.existsSync(path.join(tempDriveRoot, m)),
      );
      if (!rootHasMarker) {
        const rootStateDir = path.join(base, "drive-root-state");
        process.chdir(tempDriveRoot);
        const setupRootRes = await runCliCapture(["setup", "--stdin", "--json"], {
          stateDirectory: rootStateDir,
          transport,
          env: {},
          readStdinText: async () => JSON.stringify({ accountId: acct, apiToken: tok }),
        });
        expect(setupRootRes.code).toBe(0);
        expect(setupRootRes.json.data.configured).toBe(true);

        const docRootRes = await runCliCapture(["doctor", "--json"], {
          stateDirectory: rootStateDir,
          transport,
          env: {},
        });
        expect(docRootRes.code).toBe(0);
        expect(docRootRes.json.data.checks.credentials.ok).toBe(true);

        const clearRootRes = await runCliCapture(["setup", "--clear", "--json"], {
          stateDirectory: rootStateDir,
          env: {},
        });
        expect(clearRootRes.code).toBe(0);
        expect(clearRootRes.json.data.removed).toBe(true);
      }

      // 2) cwd = real OS user home (no repo markers) -> PASS
      const realHome = os.userInfo().homedir;
      const homeHasMarker = [".git", "pnpm-workspace.yaml", "package.json"].some((m) =>
        fs.existsSync(path.join(realHome, m)),
      );
      if (!homeHasMarker) {
        const homeTestState = path.join(base, "from-real-home-state");
        process.chdir(realHome);
        const setupHomeRes = await runCliCapture(["setup", "--stdin", "--skip-verify", "--json"], {
          stateDirectory: homeTestState,
          env: {},
          readStdinText: async () => JSON.stringify({ accountId: acct, apiToken: tok }),
        });
        expect(setupHomeRes.code).toBe(0);
        expect(setupHomeRes.json.data.configured).toBe(true);

        const clearHomeRes = await runCliCapture(["setup", "--clear", "--json"], {
          stateDirectory: homeTestState,
          env: {},
        });
        expect(clearHomeRes.code).toBe(0);
        expect(clearHomeRes.json.data.removed).toBe(true);
      }

      // 3) cwd = synthetic OS home / parent of canonical state dir -> PASS
      const homeRoots = getProtectedWorkspaceRoots(fakeHome, {
        osHomeDir: fakeHome,
        canonicalStateDir: fakeStateDir,
      });
      expect(homeRoots).toEqual([]);
      const parentRoots = getProtectedWorkspaceRoots(fakeStateParent, {
        osHomeDir: fakeHome,
        canonicalStateDir: fakeStateDir,
      });
      expect(parentRoots).toEqual([]);

      const setupFakeHome = await runCliCapture(["setup", "--stdin", "--json"], {
        stateDirectory: fakeStateDir,
        workspaceRoots: parentRoots,
        transport,
        env: {},
        readStdinText: async () => JSON.stringify({ accountId: acct, apiToken: tok }),
      });
      expect(setupFakeHome.code).toBe(0);
      expect(setupFakeHome.json.data.configured).toBe(true);

      const docFakeHome = await runCliCapture(["doctor", "--json"], {
        stateDirectory: fakeStateDir,
        workspaceRoots: homeRoots,
        transport,
        env: {},
      });
      expect(docFakeHome.code).toBe(0);
      expect(docFakeHome.json.data.checks.credentials).toEqual({
        ok: true,
        source: "canonical-store",
        errorCode: null,
      });

      const clearFakeHome = await runCliCapture(["setup", "--clear", "--json"], {
        stateDirectory: fakeStateDir,
        workspaceRoots: homeRoots,
        env: {},
      });
      expect(clearFakeHome.code).toBe(0);
      expect(clearFakeHome.json.data.removed).toBe(true);

      // Re-save and verify generate & edit both load canonical-store cleanly when workspaceRoots is []
      const png256 = await createSolidRaster(256, 256, "png");
      const infTransport: HttpTransport = {
        fetch: async (url, init) => {
          if (url.includes("/ai/run/")) {
            return new Response(
              JSON.stringify({ success: true, result: { image: png256.toString("base64") } }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return transport.fetch(url, init);
        },
      };
      const reSetup = await runCliCapture(["setup", "--stdin", "--skip-verify", "--json"], {
        stateDirectory: fakeStateDir,
        workspaceRoots: homeRoots,
        env: {},
        readStdinText: async () => JSON.stringify({ accountId: acct, apiToken: tok }),
      });
      expect(reSetup.code).toBe(0);

      const genOut = path.join(base, "gen-cwd-ok.png");
      const genRes = await runCliCapture(
        [
          "generate",
          "--task-id",
          "cwd-hotfix-01",
          "--round",
          "1",
          "--prompt",
          "minimal geometric icon",
          "--width",
          "256",
          "--height",
          "256",
          "--output",
          genOut,
          "--json",
        ],
        {
          stateDirectory: fakeStateDir,
          workspaceRoots: homeRoots,
          transport: infTransport,
          env: {},
        },
      );
      expect(genRes.code).toBe(0);
      expect(fs.existsSync(genOut)).toBe(true);

      const editOut = path.join(base, "edit-cwd-ok.png");
      const editRes = await runCliCapture(
        [
          "edit",
          "--task-id",
          "cwd-hotfix-01",
          "--round",
          "2",
          "--input",
          genOut,
          "--prompt",
          "sharpen icon lines",
          "--width",
          "256",
          "--height",
          "256",
          "--output",
          editOut,
          "--json",
        ],
        {
          stateDirectory: fakeStateDir,
          workspaceRoots: homeRoots,
          transport: infTransport,
          env: {},
        },
      );
      expect(editRes.code).toBe(0);
      expect(fs.existsSync(editOut)).toBe(true);

      const finalClear = await runCliCapture(["setup", "--clear", "--json"], {
        stateDirectory: fakeStateDir,
        workspaceRoots: homeRoots,
        env: {},
      });
      expect(finalClear.code).toBe(0);
      expect(finalClear.json.data.removed).toBe(true);

      // 4) cwd = unmarked project folder containing stateDir -> FAIL with FORBIDDEN_IN_REPO_CREDENTIALS (0 net calls)
      const callsBeforeUnmarked = netCalls;
      process.chdir(unmarkedSibling);
      const unmarkedFail = await runCliCapture(["setup", "--stdin", "--json"], {
        stateDirectory: unmarkedStateInside,
        transport,
        env: {},
        readStdinText: async () => JSON.stringify({ accountId: acct, apiToken: tok }),
      });
      expect(unmarkedFail.code).toBe(3);
      expect(unmarkedFail.json.error.code).toBe("FORBIDDEN_IN_REPO_CREDENTIALS");
      expect(netCalls).toBe(callsBeforeUnmarked);

      // 5) cwd = marked repository containing stateDir -> FAIL with FORBIDDEN_IN_REPO_CREDENTIALS (0 net calls)
      process.chdir(markedRepo);
      const markedFail = await runCliCapture(["setup", "--stdin", "--json"], {
        stateDirectory: markedStateInside,
        transport,
        env: {},
        readStdinText: async () => JSON.stringify({ accountId: acct, apiToken: tok }),
      });
      expect(markedFail.code).toBe(3);
      expect(markedFail.json.error.code).toBe("FORBIDDEN_IN_REPO_CREDENTIALS");
      expect(netCalls).toBe(callsBeforeUnmarked);
    } finally {
      process.chdir(origCwd);
    }
  }, 20_000);
});
