import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanDirectorySecrets } from "../../../../scripts/check-secrets.mjs";
import { loadCloudflareCredentials } from "../../src/config/credentials.js";
import {
  findWorkspaceRoot,
  getProtectedWorkspaceRoots,
  isPathInsideDir,
  resolveCanonicalStateDir,
} from "../../src/config/paths.js";
import { AppError } from "../../src/errors/codes.js";
import { redactSecrets } from "../../src/errors/redact.js";
import { inspectRasterFile } from "../../src/image/inspect/inspect-raster.js";
import {
  detectMagicRasterFormat,
  loadAndValidateReferenceImage,
  normalizeRasterToPng,
  readBoundedRegularFile,
  validateRasterBuffer,
} from "../../src/image/validation/raster.js";
import { MAX_INPUT_BYTES, MAX_REFERENCE_DIMENSION, MAX_REFERENCE_PIXELS } from "../../src/schemas/constants.js";
import { resolveAndPreflightOutputPaths, writeOutputFileSafe } from "../../src/storage/fs-safe.js";
import { createAnimatedWebp, createSolidRaster } from "../fixtures/raster-fixtures.js";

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

describe("Stage 2 & 4 Unit Tests: CFG, SEC-SCAN, BOUND-READ, FILE-PREFLIGHT, IMG, LIMIT", () => {
  it("A01/CFG-01: protects outermost nested monorepo root & sibling packages even when cwd is inside packages/cli", () => {
    const base = makeTempDir("lc-monorepo-");
    const monoRoot = path.join(base, "monorepo");
    const pkgCli = path.join(monoRoot, "packages", "cli");
    const pkgSibling = path.join(monoRoot, "packages", "sibling");
    const external = path.join(base, "..external-creds");

    fs.mkdirSync(path.join(monoRoot, ".git"), { recursive: true });
    fs.writeFileSync(path.join(monoRoot, "pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n");
    fs.writeFileSync(path.join(monoRoot, "package.json"), JSON.stringify({ name: "root" }));
    fs.mkdirSync(pkgCli, { recursive: true });
    fs.writeFileSync(path.join(pkgCli, "package.json"), JSON.stringify({ name: "@app/cli" }));
    fs.mkdirSync(pkgSibling, { recursive: true });
    fs.writeFileSync(path.join(pkgSibling, "package.json"), JSON.stringify({ name: "@app/sib" }));
    fs.mkdirSync(path.join(monoRoot, "..cache"), { recursive: true });
    fs.mkdirSync(external, { recursive: true });

    expect(findWorkspaceRoot(pkgCli)).toBe(path.resolve(monoRoot));
    const protectedRoots = getProtectedWorkspaceRoots(pkgCli);
    expect(protectedRoots).toContain(path.resolve(monoRoot));

    const acctKey = ["CLOUDFLARE", "ACCOUNT", "ID"].join("_");
    const tokKey = ["CLOUDFLARE", "API", "TOKEN"].join("_");
    const sampleAcct = ["acct", "test", "1234567890abcdef"].join("_");
    const sampleTok = ["tok", "test", "1234567890abcdef"].join("_");

    // Neutral-named credential files inside monorepo root, sibling package, and ..cache MUST all fail before read
    const rootLeak = path.join(monoRoot, "data.json");
    const siblingLeak = path.join(pkgSibling, "data.json");
    const dotLeak = path.join(monoRoot, "..cache", "data.txt");
    fs.writeFileSync(rootLeak, JSON.stringify({ accountId: sampleAcct, apiToken: sampleTok }));
    fs.writeFileSync(siblingLeak, JSON.stringify({ accountId: sampleAcct, apiToken: sampleTok }));
    fs.writeFileSync(dotLeak, `${acctKey}=${sampleAcct}\n${tokKey}=${sampleTok}\n`);

    const origCwd = process.cwd();
    process.chdir(pkgCli);
    try {
      for (const badTarget of [rootLeak, siblingLeak, dotLeak]) {
        try {
          loadCloudflareCredentials({ env: { LOGO_CRAFTER_CREDENTIALS_FILE: badTarget } });
          throw new Error(`Expected FORBIDDEN_IN_REPO_CREDENTIALS for ${badTarget}`);
        } catch (err) {
          expect(err).toBeInstanceOf(AppError);
          expect((err as AppError).code).toBe("FORBIDDEN_IN_REPO_CREDENTIALS");
        }
      }

      // Valid external sibling directory succeeds
      const extCred = path.join(external, "settings.json");
      fs.writeFileSync(extCred, JSON.stringify({ accountId: sampleAcct, apiToken: sampleTok }));
      const loaded = loadCloudflareCredentials({
        env: { LOGO_CRAFTER_CREDENTIALS_FILE: extCred },
      });
      expect(loaded.accountId).toBe(sampleAcct);
      expect(loaded.apiToken).toBe(sampleTok);
    } finally {
      process.chdir(origCwd);
    }
  });

  it("CFG-01b & A03: dot-prefixed paths, symlink escape rejection, and env-immutable canonical state dir", () => {
    const base = makeTempDir("lc-cfg-");
    const repo = path.join(base, "repo");
    const external = path.join(base, "..external-creds");
    fs.mkdirSync(path.join(repo, "..cache"), { recursive: true });
    fs.mkdirSync(external, { recursive: true });

    expect(isPathInsideDir(path.join(repo, "..cache", "c.txt"), repo)).toBe(true);
    expect(isPathInsideDir(external, repo)).toBe(false);

    const inRepoCred = path.join(repo, "..cache", "c.txt");
    fs.writeFileSync(inRepoCred, "plain");

    const extLink = path.join(external, "link-to-inrepo.txt");
    try {
      fs.symlinkSync(inRepoCred, extLink, "file");
      expect(() =>
        loadCloudflareCredentials({
          env: { LOGO_CRAFTER_CREDENTIALS_FILE: extLink },
          workspaceRoots: [repo],
        }),
      ).toThrowError(/resolves inside the project workspace/);
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "EPERM") throw e;
    }

    // Production canonical dir uses explicit trusted OS user home, completely ignoring env overrides
    const prevLocalAppData = process.env.LOCALAPPDATA;
    const prevXdg = process.env.XDG_STATE_HOME;
    const prevHome = process.env.HOME;
    try {
      process.env.LOCALAPPDATA = "C:\\EvilShadowLocal";
      process.env.XDG_STATE_HOME = "/tmp/evil-xdg";
      process.env.HOME = "/tmp/evil-home";
      expect(resolveCanonicalStateDir("win32", "C:\\Users\\Alice")).toBe(
        path.win32.join("C:\\Users\\Alice", "AppData", "Local", "LogoCrafter"),
      );
      expect(resolveCanonicalStateDir("linux", "/home/alice")).toBe(
        path.posix.join("/home/alice", ".local", "state", "logo-crafter"),
      );
    } finally {
      process.env.LOCALAPPDATA = prevLocalAppData;
      process.env.XDG_STATE_HOME = prevXdg;
      process.env.HOME = prevHome;
    }
  });

  it("A02/SEC-SCAN-01: scanner detects camelCase and snake_case JSON aliases in neutral filenames", () => {
    const scanRoot = makeTempDir("lc-scan-");
    const camelKey = ["api", "Token"].join("");
    const acctCamelKey = ["account", "Id"].join("");
    const snakeTokKey = ["api", "token"].join("_");
    const snakeAcctKey = ["account", "id"].join("_");
    const valA = ["secret", "value", "1234567890"].join("_");

    fs.writeFileSync(
      path.join(scanRoot, "data.json"),
      JSON.stringify({ nested: { [camelKey]: valA, [acctCamelKey]: valA } }),
    );
    fs.writeFileSync(
      path.join(scanRoot, "config-neutral.json"),
      JSON.stringify({ [snakeTokKey]: valA, [snakeAcctKey]: valA }),
    );
    fs.mkdirSync(path.join(scanRoot, "..cache"), { recursive: true });
    fs.writeFileSync(
      path.join(scanRoot, "..cache", "leak.json"),
      JSON.stringify({ [camelKey]: valA }),
    );

    const report = scanDirectorySecrets(scanRoot);
    expect(report.scannedFiles).toBe(3);
    expect(report.findings.length).toBeGreaterThanOrEqual(5);
    expect(report.findings.some((f) => f.file === "data.json" && f.issue.includes("APITOKEN"))).toBe(
      true,
    );
    expect(
      report.findings.some((f) => f.file === "config-neutral.json" && f.issue.includes("ACCOUNT_ID")),
    ).toBe(true);
    expect(report.findings.some((f) => f.file === "..cache/leak.json")).toBe(true);
  });

  it("CFG-02: redacts raw, trimmed, URL-encoded, and Base64 token variants", () => {
    const token = "cf_secret_tok_987654321+abc=";
    const raw = `Authorization: Bearer ${token} b64=${Buffer.from(token).toString("base64")} enc=${encodeURIComponent(token)}`;
    const cleaned = redactSecrets(raw, [token]);
    expect(cleaned).not.toContain(token);
    expect(cleaned).not.toContain(Buffer.from(token).toString("base64"));
    expect(cleaned).not.toContain(encodeURIComponent(token));
  });

  it("A06/BOUND-READ-01: readBoundedRegularFile enforces byte limits via descriptor chunks", () => {
    const dir = makeTempDir("lc-bound-");
    const exactFile = path.join(dir, "exact.bin");
    const overFile = path.join(dir, "over.bin");
    const emptyFile = path.join(dir, "empty.bin");

    fs.writeFileSync(exactFile, Buffer.alloc(128, 0x41));
    fs.writeFileSync(overFile, Buffer.alloc(129, 0x42));
    fs.writeFileSync(emptyFile, Buffer.alloc(0));

    expect(readBoundedRegularFile(exactFile, 128).length).toBe(128);
    expect(() => readBoundedRegularFile(overFile, 128)).toThrowError(/must not exceed 128 bytes/);
    expect(() => readBoundedRegularFile(emptyFile, 128)).toThrowError(/must not be empty/);
  });

  it("A07 & A08/FILE-01: preflight rejects regular-file parents & directory PNG targets even with overwrite; atomic publish leaves zero partial files", () => {
    const dir = makeTempDir("lc-file-");
    const parentFile = path.join(dir, "parent-file");
    fs.writeFileSync(parentFile, "i am a regular file");

    // Case 1 (B07): regular file used as parent directory
    expect(() =>
      resolveAndPreflightOutputPaths(path.join(parentFile, "out.png"), 1, false),
    ).toThrowError(/must not be a regular file/);
    expect(() =>
      resolveAndPreflightOutputPaths(path.join(parentFile, "batch"), 2, false),
    ).toThrowError(/must not be a regular file/);

    // Case 2 (B07): directory named concept-01.png even with overwrite=true
    const conceptsDir = path.join(dir, "concepts");
    fs.mkdirSync(path.join(conceptsDir, "concept-01.png"), { recursive: true });
    expect(() => resolveAndPreflightOutputPaths(conceptsDir, 2, true)).toThrowError(
      /cannot be an existing directory/,
    );
    expect(() =>
      resolveAndPreflightOutputPaths(path.join(conceptsDir, "concept-01.png"), 1, true),
    ).toThrowError(/cannot be an existing directory/);

    // Valid missing nested parents succeed in preflight
    expect(resolveAndPreflightOutputPaths(path.join(dir, "a", "b", "ok.png"), 1, false)).toHaveLength(
      1,
    );

    // Case A14 (B13): Dangling symbolic link at final PNG target (both overwrite=false & overwrite=true) and dangling ancestor directory
    const danglingTargetPng = path.join(dir, "dangling-out.png");
    fs.symlinkSync(path.join(dir, "does-not-exist-target.png"), danglingTargetPng, "file");
    expect(() => resolveAndPreflightOutputPaths(danglingTargetPng, 1, false)).toThrowError(
      /must not be a symbolic link/,
    );
    expect(() => resolveAndPreflightOutputPaths(danglingTargetPng, 1, true)).toThrowError(
      /must not be a symbolic link/,
    );
    expect(() =>
      writeOutputFileSafe(danglingTargetPng, Buffer.from("png-bytes"), true),
    ).toThrowError(/must not be a symbolic link/);

    const danglingDir = path.join(dir, "dangling-dir");
    fs.symlinkSync(
      path.join(dir, "does-not-exist-dir"),
      danglingDir,
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(() =>
      resolveAndPreflightOutputPaths(path.join(danglingDir, "sub", "out.png"), 1, false),
    ).toThrowError(/must not be a regular file or symbolic link/);
    expect(() =>
      resolveAndPreflightOutputPaths(path.join(danglingDir, "sub", "out.png"), 1, true),
    ).toThrowError(/must not be a regular file or symbolic link/);
    expect(() => resolveAndPreflightOutputPaths(danglingDir, 2, false)).toThrowError(
      /must not be a regular file or symbolic link/,
    );
    if (process.platform === "win32") {
      const danglingWinDirSym = path.join(dir, "dangling-win-dir-sym");
      fs.symlinkSync(path.join(dir, "does-not-exist-dir-sym"), danglingWinDirSym, "dir");
      expect(() =>
        resolveAndPreflightOutputPaths(path.join(danglingWinDirSym, "out.png"), 1, true),
      ).toThrowError(/must not be a regular file or symbolic link/);
    }

    // Case A08: fault-injected writeFileSync or fsyncSync error leaves NO partial file at target path
    const faultOut = path.join(dir, "atomic-fault.png");
    expect(() =>
      writeOutputFileSafe(faultOut, Buffer.from("png-bytes"), false, {
        writeFileSync: () => {
          throw new Error("simulated disk full");
        },
      }),
    ).toThrowError(/write and sync temporary/);
    expect(fs.existsSync(faultOut)).toBe(false);

    expect(() =>
      writeOutputFileSafe(faultOut, Buffer.from("png-bytes"), false, {
        fsyncSync: () => {
          throw new Error("simulated fsync EIO");
        },
      }),
    ).toThrowError(/write and sync temporary/);
    expect(fs.existsSync(faultOut)).toBe(false);

    // Normal publish succeeds & subsequent/concurrent non-overwrite fails cleanly
    writeOutputFileSafe(faultOut, Buffer.from("png-bytes-1"), false);
    expect(() => writeOutputFileSafe(faultOut, Buffer.from("png-bytes-2"), false)).toThrowError(
      /Output destination already exists/,
    );
    expect(fs.readFileSync(faultOut, "utf8")).toBe("png-bytes-1");

    const raceOut = path.join(dir, "atomic-race.png");
    expect(() =>
      writeOutputFileSafe(raceOut, Buffer.from("png-bytes-race"), false, {
        linkSync: () => {
          const e = new Error("EEXIST") as NodeJS.ErrnoException;
          e.code = "EEXIST";
          throw e;
        },
      }),
    ).toThrowError(/created concurrently/);
    expect(fs.existsSync(raceOut)).toBe(false);
  });

  it("IMG-01 & LIMIT-01: validates <=512x512 refs, rejects >512px, normalizes JPEG -> PNG, rejects animated WebP & SVG", async () => {
    const dir = makeTempDir("lc-img-");
    const okPng = await createSolidRaster(512, 256, "png");
    const oversizedPng = await createSolidRaster(513, 512, "png");
    const outJpg = await createSolidRaster(256, 256, "jpeg");
    const animWebp = await createAnimatedWebp(64, 64);

    const okPath = path.join(dir, "ok.png");
    const oversizedPath = path.join(dir, "oversized.png");
    const jpgPath = path.join(dir, "out.jpg");
    const animPath = path.join(dir, "anim.webp");
    const svgPath = path.join(dir, "icon.svg");

    fs.writeFileSync(okPath, okPng);
    fs.writeFileSync(oversizedPath, oversizedPng);
    fs.writeFileSync(jpgPath, outJpg);
    fs.writeFileSync(animPath, animWebp);
    fs.writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>');

    const loaded = await loadAndValidateReferenceImage(okPath, 0);
    expect(loaded.width).toBe(512);
    expect(loaded.height).toBe(256);

    await expect(loadAndValidateReferenceImage(oversizedPath, 0)).rejects.toThrowError(
      /exceed allowed limits/,
    );
    await expect(loadAndValidateReferenceImage(animPath, 0)).rejects.toThrowError(
      /Animated or multi-page/,
    );

    const meta = await inspectRasterFile(jpgPath);
    expect(meta).toMatchObject({
      format: "jpeg",
      width: 256,
      height: 256,
      channels: 3,
      hasAlpha: false,
      aspectRatio: 1,
    });
    await expect(inspectRasterFile(svgPath)).rejects.toThrowError(/PNG, JPEG, or WebP/);

    const norm = await normalizeRasterToPng(outJpg, 3_686_400);
    expect(detectMagicRasterFormat(norm.pngBuffer)).toBe("png");

    await expect(
      validateRasterBuffer(okPng.subarray(0, 64), {
        maxBytes: MAX_INPUT_BYTES,
        maxDimension: MAX_REFERENCE_DIMENSION,
        maxPixels: MAX_REFERENCE_PIXELS,
        errorMode: "provider",
      }),
    ).rejects.toBeInstanceOf(AppError);
  });
});
