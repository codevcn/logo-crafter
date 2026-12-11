import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { parseAndVerifyIcoBuffer } from "../../src/brand-kit/ico-writer.js";
import { verifyBrandKitZipArchive } from "../../src/brand-kit/zip-writer.js";
import { validateAndInspectStaticSvg } from "../../src/image/svg/validate-svg.js";
import {
  BRAND_KIT_NO_ZIP_RELATIVE_PATHS,
  BRAND_KIT_WITH_ZIP_RELATIVE_PATHS,
  FAVICON_RELATIVE_PATHS,
} from "../../src/storage/directory-publisher.js";
import { CLI_VERSION, IMPLEMENTED_COMMANDS } from "../../src/schemas/constants.js";
import { createFlatWhiteLogoPng } from "../fixtures/raster-fixtures.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const cliPkgMeta = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "packages", "cli", "package.json"), "utf8"),
) as { version: string; os?: string[] };
const cliVersion = cliPkgMeta.version;
const offlineGuardUrl = pathToFileURL(
  path.join(repoRoot, "packages", "cli", "tests", "helpers", "offline-network-guard.mjs"),
).href;
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function getSharedNpmCacheDir(): string {
  const cacheDir = process.env.LOGOCRAFTER_TEST_NPM_CACHE
    ? path.resolve(process.env.LOGOCRAFTER_TEST_NPM_CACHE)
    : path.join(os.tmpdir(), "lc-shared-release-npm-cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  return cacheDir;
}

function resolveNpmCliJs(): string {
  const nodeDir = path.dirname(process.execPath);
  for (const candidate of [
    path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
    path.resolve(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ]) {
    if (fs.existsSync(candidate)) return fs.realpathSync(candidate);
  }
  throw new Error("Unable to locate npm-cli.js");
}

function makeCleanChildEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    const upper = k.toUpperCase();
    if (v !== undefined && upper !== "NODE_OPTIONS" && upper !== "NODE_PATH") {
      env[k] = v;
    }
  }
  return { ...env, ...extra };
}

function collectRelFilesSorted(rootDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else out.push(path.relative(rootDir, full).replace(/\\/g, "/"));
    }
  };
  walk(rootDir);
  return out.sort();
}

function inspectPdfA4FontsAndVietnamese(doc: PDFDocument): {
  pageCount: number;
  pageSizesPt: Array<{ width: number; height: number }>;
  fontNamesByPage: string[][];
  decodedTextByPage: string[];
} {
  const extractStream = (pageIdx: number): string => {
    const page = doc.getPage(pageIdx);
    const contents = page.node.normalizedEntries().Contents;
    const chunks: string[] = [];
    for (const ref of contents ? contents.asArray() : []) {
      const stream = doc.context.lookup(ref);
      if (stream instanceof PDFRawStream) {
        chunks.push(zlib.inflateSync(Buffer.from(stream.contents)).toString("latin1"));
      }
    }
    return chunks.join("\n");
  };

  const decodeUtf16BeHex = (hex: string): string => {
    const clean = hex.length % 4 === 0 ? hex : hex.padStart(4, "0");
    const buf = Buffer.from(clean, "hex");
    buf.swap16();
    return buf.toString("utf16le");
  };

  const pageCount = doc.getPageCount();
  const pageSizesPt: Array<{ width: number; height: number }> = [];
  const fontNamesByPage: string[][] = [];
  const decodedTextByPage: string[] = [];

  for (let p = 0; p < pageCount; p++) {
    const page = doc.getPage(p);
    pageSizesPt.push(page.getSize());
    const fontRes = page.node.normalizedEntries().Resources.lookup(PDFName.of("Font"), PDFDict);
    const baseNames: string[] = [];
    const resourceMaps = new Map<string, Map<string, string>>();

    for (const [keyObj, valRef] of fontRes.entries()) {
      const fontKey = keyObj.asString().replace(/^\//, "");
      const fontDict = doc.context.lookupMaybe(valRef, PDFDict);
      const baseFont = fontDict?.get(PDFName.of("BaseFont"))?.toString() ?? "";
      if (baseFont) baseNames.push(baseFont.replace(/^\//, ""));

      const charMap = new Map<string, string>();
      const toUnicodeRef = fontDict?.get(PDFName.of("ToUnicode"));
      const toUnicodeStream = toUnicodeRef ? doc.context.lookup(toUnicodeRef) : null;
      if (toUnicodeStream instanceof PDFRawStream) {
        const s = zlib.inflateSync(Buffer.from(toUnicodeStream.contents)).toString("latin1");
        for (const blk of s.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
          for (const m of blk[1]!.matchAll(/<([0-9A-F]+)>\s+<([0-9A-F]+)>/gi)) {
            charMap.set(m[1]!.toUpperCase(), decodeUtf16BeHex(m[2]!));
          }
        }
        for (const blk of s.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
          for (const m of blk[1]!.matchAll(/<([0-9A-F]+)>\s+<([0-9A-F]+)>\s+<([0-9A-F]+)>/gi)) {
            const start = parseInt(m[1]!, 16);
            const end = parseInt(m[2]!, 16);
            const dst = parseInt(m[3]!, 16);
            for (let g = start; g <= end; g++) {
              const keyHex = g.toString(16).toUpperCase().padStart(m[1]!.length, "0");
              charMap.set(keyHex, String.fromCodePoint(dst + (g - start)));
            }
          }
        }
      }
      resourceMaps.set(fontKey, charMap);
    }
    fontNamesByPage.push(baseNames);

    const streamText = extractStream(p);
    let activeFont = "";
    const pieces: string[] = [];
    for (const op of streamText.matchAll(/\/([^\s/]+)\s+[\d.]+\s+Tf|<([0-9A-F]+)>\s*Tj/gi)) {
      if (op[1]) activeFont = op[1];
      else if (op[2]) {
        const cmap = resourceMaps.get(activeFont);
        const hex = op[2];
        for (let i = 0; i + 4 <= hex.length; i += 4) {
          pieces.push(cmap?.get(hex.slice(i, i + 4).toUpperCase()) ?? "");
        }
        pieces.push("\n");
      }
    }
    decodedTextByPage.push(pieces.join(""));
  }

  return { pageCount, pageSizesPt, fontNamesByPage, decodedTextByPage };
}

async function resolveCliTarballForTest(tmpOutDir: string): Promise<{ path: string; sha256: string; sriSha512: string }> {
  const overrideTgz = process.env.LOGOCRAFTER_TEST_CANONICAL_CLI_TGZ;
  if (overrideTgz) {
    const resolved = path.resolve(overrideTgz);
    const buf = fs.readFileSync(resolved);
    return {
      path: resolved,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
      sriSha512: `sha512-${crypto.createHash("sha512").update(buf).digest("base64")}`,
    };
  }
  const buildMod = (await import(pathToFileURL(path.join(repoRoot, "scripts", "build-release.mjs")).href)) as {
    buildReleaseArtifacts: (opts?: Record<string, unknown>) => Promise<{
      cliTarball: { path: string; sha256: string };
    }>;
  };
  const rel = await buildMod.buildReleaseArtifacts({ outDir: tmpOutDir, cleanBuild: false });
  const buf = fs.readFileSync(rel.cliTarball.path);
  return {
    path: rel.cliTarball.path,
    sha256: rel.cliTarball.sha256,
    sriSha512: `sha512-${crypto.createHash("sha512").update(buf).digest("base64")}`,
  };
}

async function execFileAsync(
  file: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string> } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { ...options, encoding: "utf8", maxBuffer: 10 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${err.message}\n${stderr ?? ""}\n${stdout ?? ""}`));
      else resolve({ stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });
}

async function spawnAsync(
  command: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string>; windowsHide?: boolean; timeout?: number } = {},
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      windowsHide: options.windowsHide ?? true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout?.on("data", (d) => outChunks.push(Buffer.from(d)));
    child.stderr?.on("data", (d) => errChunks.push(Buffer.from(d)));
    const timer = options.timeout ? setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, options.timeout) : null;
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({
        status: code,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });
  });
}

async function invokeInstalledCliDirect(
  installedCliEntry: string,
  args: string[],
  cwd: string,
  extraEnv: Record<string, string> = {},
) {
  const res = await spawnAsync(process.execPath, [installedCliEntry, ...args], {
    cwd,
    env: makeCleanChildEnv({
      NODE_OPTIONS: `--import ${offlineGuardUrl}`,
      ...extraEnv,
    }),
    windowsHide: true,
    timeout: 60_000,
  });
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json: (() => {
      try {
        return JSON.parse(res.stdout.trim());
      } catch {
        return null;
      }
    })(),
  };
}

async function invokeInstalledShim(binDir: string, args: string[], cwd: string) {
  const nodeDir = path.dirname(process.execPath);
  const envPath = `${binDir}${path.delimiter}${nodeDir}${path.delimiter}${process.env.PATH ?? ""}`;
  const cmdBin = path.join(binDir, "logocrafter.cmd");
  return spawnAsync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", cmdBin, ...args], {
    cwd,
    env: makeCleanChildEnv({
      PATH: envPath,
      Path: envPath,
      NODE_OPTIONS: `--import ${offlineGuardUrl}`,
    }),
    windowsHide: true,
    timeout: 30_000,
  });
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await new Promise((r) => setTimeout(r, 20));
});

describe("Windows-only Clean-Prefix Installations, .cmd Shims & Installed Offline Runtime", () => {
  it("INSTALL-GLOBAL-01, INSTALL-LOCAL-01, INSTALL-CLEAN-01, SHIM-WIN-01: verifies isolated global/local Windows npm installs, consumer lockfile npm ci, .cmd shims, uninstall & reinstall", async () => {
    expect(process.platform).toBe("win32");
    expect(cliVersion).toBe(CLI_VERSION);
    if (cliVersion !== "0.1.0") {
      expect(cliPkgMeta.os).toEqual(["win32"]);
    }

    const savedNodePath = process.env.NODE_PATH;
    process.env.NODE_PATH = "/tmp/poisoned-node-path";
    try {
      const cleaned = makeCleanChildEnv();
      expect(cleaned.NODE_PATH).toBeUndefined();
      expect(cleaned.NODE_OPTIONS).toBeUndefined();
    } finally {
      if (savedNodePath === undefined) delete process.env.NODE_PATH;
      else process.env.NODE_PATH = savedNodePath;
    }

    const tmp = makeTempDir("lc-inst-matrix-");
    const cliTarball = await resolveCliTarballForTest(path.join(tmp, "release"));
    const npmCli = resolveNpmCliJs();
    const cacheDir = getSharedNpmCacheDir();
    const tgzName = `logo-crafter-cli-${cliVersion}.tgz`;

    // 1. Isolated local project prefix install + consumer lockfile sanitization + npm ci --offline
    const proj = path.join(tmp, "consumer-proj");
    fs.mkdirSync(proj, { recursive: true });
    fs.copyFileSync(cliTarball.path, path.join(proj, tgzName));
    fs.writeFileSync(
      path.join(proj, "package.json"),
      JSON.stringify(
        {
          name: "logo-crafter-consumer-local",
          version: "1.0.0",
          private: true,
          dependencies: {
            "@logo-crafter/cli": `file:./${tgzName}`,
          },
        },
        null,
        2,
      ) + "\n",
    );

    await execFileAsync(
      process.execPath,
      [npmCli, "install", "--cache", cacheDir, "--prefer-offline", "--no-audit", "--no-fund", "--quiet"],
      { cwd: proj, env: makeCleanChildEnv() },
    );

    const lockPath = path.join(proj, "package-lock.json");
    expect(fs.existsSync(lockPath)).toBe(true);
    const lockJson = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    const pkgNode = lockJson.packages?.["node_modules/@logo-crafter/cli"];
    expect(pkgNode).toBeDefined();
    expect(pkgNode.version).toBe(cliVersion);
    expect(pkgNode.resolved).toBe(`file:${tgzName}`);
    expect(pkgNode.integrity).toBe(cliTarball.sriSha512);

    const localInstalledPkg = JSON.parse(
      fs.readFileSync(path.join(proj, "node_modules", "@logo-crafter", "cli", "package.json"), "utf8"),
    ) as { version: string; os?: string[] };
    expect(localInstalledPkg.version).toBe(cliVersion);
    if (cliVersion !== "0.1.0") {
      expect(localInstalledPkg.os).toEqual(["win32"]);
    }

    const localBinDir = path.join(proj, "node_modules", ".bin");
    expect(fs.existsSync(path.join(localBinDir, "logocrafter.cmd"))).toBe(true);
    const localShimCheck = await invokeInstalledShim(localBinDir, ["--version", "--json"], proj);
    expect(localShimCheck.status).toBe(0);
    expect(JSON.parse(localShimCheck.stdout.trim()).data.version).toBe(cliVersion);

    // Reinstall cleanly from consumer package-lock.json strictly offline
    fs.rmSync(path.join(proj, "node_modules"), { recursive: true, force: true });
    await execFileAsync(
      process.execPath,
      [npmCli, "ci", "--offline", "--cache", cacheDir, "--no-audit", "--no-fund", "--quiet"],
      { cwd: proj, env: makeCleanChildEnv() },
    );
    const afterCiCheck = await invokeInstalledShim(localBinDir, ["--version", "--json"], proj);
    expect(afterCiCheck.status).toBe(0);
    expect(JSON.parse(afterCiCheck.stdout.trim()).data.version).toBe(cliVersion);

    // 2. Isolated global prefix install + Windows .cmd shim checks + uninstall/reinstall
    const globalPrefix = path.join(tmp, "global-prefix");
    await execFileAsync(
      process.execPath,
      [
        npmCli,
        "install",
        "-g",
        "--prefix",
        globalPrefix,
        "--offline",
        "--cache",
        cacheDir,
        cliTarball.path,
        "--no-audit",
        "--no-fund",
        "--quiet",
      ],
      { cwd: tmp, env: makeCleanChildEnv() },
    );

    const globalBinDir = globalPrefix;
    const globalEntry = path.join(globalPrefix, "node_modules", "@logo-crafter", "cli", "dist", "index.js");

    expect(fs.existsSync(globalEntry)).toBe(true);
    expect(fs.readFileSync(globalEntry, "utf8").startsWith("#!/usr/bin/env node")).toBe(true);
    expect(fs.existsSync(path.join(globalBinDir, "logocrafter.cmd"))).toBe(true);

    const globalInstalledPkg = JSON.parse(
      fs.readFileSync(path.join(globalPrefix, "node_modules", "@logo-crafter", "cli", "package.json"), "utf8"),
    ) as { version: string; os?: string[] };
    expect(globalInstalledPkg.version).toBe(cliVersion);
    if (cliVersion !== "0.1.0") {
      expect(globalInstalledPkg.os).toEqual(["win32"]);
    }

    const globalShimCheck = await invokeInstalledShim(globalBinDir, ["capabilities", "--json"], tmp);
    expect(globalShimCheck.status).toBe(0);
    expect(JSON.parse(globalShimCheck.stdout.trim()).data.implementedCommands).toEqual([...IMPLEMENTED_COMMANDS]);

    // Uninstall & verify global binary vanishes cleanly, then reinstall offline
    await execFileAsync(
      process.execPath,
      [npmCli, "uninstall", "-g", "--prefix", globalPrefix, "@logo-crafter/cli", "--quiet"],
      { cwd: tmp, env: makeCleanChildEnv() },
    );
    expect(fs.existsSync(globalEntry)).toBe(false);
    expect(fs.existsSync(path.join(globalBinDir, "logocrafter.cmd"))).toBe(false);

    await execFileAsync(
      process.execPath,
      [
        npmCli,
        "install",
        "-g",
        "--prefix",
        globalPrefix,
        "--offline",
        "--cache",
        cacheDir,
        cliTarball.path,
        "--no-audit",
        "--no-fund",
        "--quiet",
      ],
      { cwd: tmp, env: makeCleanChildEnv() },
    );
    expect(fs.existsSync(globalEntry)).toBe(true);
    expect(fs.existsSync(path.join(globalBinDir, "logocrafter.cmd"))).toBe(true);
  }, 360_000);

  it("RUNTIME-CLI-01, RUNTIME-FONTS-01 & RELEASE-OFFLINE-01: executes all implemented commands, installed Noto Sans PDF/ZIP Brand Kit, and isolated AI dry-runs strictly offline from installed package", async () => {
    const tmp = makeTempDir("lc-runtime-inst-");
    const cliTarball = await resolveCliTarballForTest(path.join(tmp, "release"));
    const proj = path.join(tmp, "proj");
    fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(proj, "package.json"), JSON.stringify({ name: "runtime-consumer", private: true }));

    const npmCli = resolveNpmCliJs();
    const cacheDir = getSharedNpmCacheDir();
    await execFileAsync(
      process.execPath,
      [npmCli, "install", "--cache", cacheDir, "--prefer-offline", cliTarball.path, "--no-audit", "--no-fund", "--quiet"],
      { cwd: proj, env: makeCleanChildEnv() },
    );

    const installedPkgDir = path.join(proj, "node_modules", "@logo-crafter", "cli");
    // Verify bundled installed font binaries & OFL.txt match approved hashes strictly
    const expectedFonts: Array<[string, number, string]> = [
      ["assets/fonts/NotoSans-Regular.ttf", 621572, "478c558ea716033cd60c03438f628dfa75694dcf6b5f6d505a2f05fd2b4f3823"],
      ["assets/fonts/NotoSans-Bold.ttf", 631484, "1df075a380fc7cb898acf64c1f7b3b4dd780de3caa860178bf929de35817a913"],
      ["assets/fonts/OFL.txt", 4396, "cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a"],
    ];
    for (const [fRel, fBytes, fSha] of expectedFonts) {
      const fBuf = fs.readFileSync(path.join(installedPkgDir, ...fRel.split("/")));
      expect(fBuf.length).toBe(fBytes);
      expect(crypto.createHash("sha256").update(fBuf).digest("hex")).toBe(fSha);
    }
    const installedEntry = path.join(installedPkgDir, "dist", "index.js");
    const workDir = path.join(tmp, "work-outside-monorepo");
    fs.mkdirSync(workDir, { recursive: true });

    const samplePng = path.join(workDir, "master.png");
    fs.writeFileSync(samplePng, await createFlatWhiteLogoPng(512, 512));

    const ver = await invokeInstalledCliDirect(installedEntry, ["--version", "--json"], workDir);
    expect(ver.status).toBe(0);
    expect(ver.json.data.version).toBe(cliVersion);

    const help = await invokeInstalledCliDirect(installedEntry, ["--help"], workDir);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("brand-kit");

    const caps = await invokeInstalledCliDirect(installedEntry, ["capabilities", "--json"], workDir);
    expect(caps.status).toBe(0);
    expect(caps.json.data.implementedCommands).toEqual([...IMPLEMENTED_COMMANDS]);
    if ((IMPLEMENTED_COMMANDS as readonly string[]).includes("setup")) {
      const setupHelp = await invokeInstalledCliDirect(installedEntry, ["setup", "--help", "--json"], workDir);
      expect(setupHelp.status).toBe(0);
      expect(setupHelp.json.data.command).toBe("setup");

      const setupBadFlag = await invokeInstalledCliDirect(
        installedEntry,
        ["setup", "--api-token", "fake-token-flag-rejected", "--json"],
        workDir,
      );
      expect(setupBadFlag.status).toBe(2);
      expect(setupBadFlag.json.error.code).toBe("INVALID_INPUT");
    }

    const doc = await invokeInstalledCliDirect(installedEntry, ["doctor", "--json"], workDir);
    expect(doc.status).toBe(0);
    expect(doc.json.data.readiness.localProcessing).toBe(true);
    expect(doc.json.data.readiness.brandKit).toBe(true);

    const insp = await invokeInstalledCliDirect(installedEntry, ["inspect", "--input", samplePng, "--json"], workDir);
    expect(insp.status).toBe(0);

    const cleanPng = path.join(workDir, "clean.png");
    const rmbg = await invokeInstalledCliDirect(
      installedEntry,
      ["remove-bg", "--input", samplePng, "--output", cleanPng, "--json"],
      workDir,
    );
    expect(rmbg.status).toBe(0);
    expect(fs.existsSync(cleanPng)).toBe(true);

    const resPng = path.join(workDir, "resized.png");
    const res = await invokeInstalledCliDirect(
      installedEntry,
      ["resize", "--input", cleanPng, "--width", "256", "--height", "256", "--mode", "square-pad", "--output", resPng, "--json"],
      workDir,
    );
    expect(res.status).toBe(0);

    const palCss = path.join(workDir, "palette.css");
    const pal = await invokeInstalledCliDirect(
      installedEntry,
      ["palette", "--input", cleanPng, "--format", "css", "--output", palCss, "--json"],
      workDir,
    );
    expect(pal.status).toBe(0);
    expect(fs.readFileSync(palCss, "utf8")).toContain("--logo-color-01");

    const vecIt = await invokeInstalledCliDirect(
      installedEntry,
      ["vectorize", "--input", cleanPng, "--engine", "imagetracer", "--output", path.join(workDir, "it.svg"), "--json"],
      workDir,
    );
    expect(vecIt.status).toBe(0);
    const itSvgRes = validateAndInspectStaticSvg(fs.readFileSync(path.join(workDir, "it.svg")));
    expect(itSvgRes.shapeCount).toBeGreaterThan(0);

    const vecNx = await invokeInstalledCliDirect(
      installedEntry,
      ["vectorize", "--input", cleanPng, "--engine", "neplex", "--output", path.join(workDir, "nx.svg"), "--json"],
      workDir,
    );
    expect(vecNx.status).toBe(0);
    const nxSvgRes = validateAndInspectStaticSvg(fs.readFileSync(path.join(workDir, "nx.svg")));
    expect(nxSvgRes.shapeCount).toBeGreaterThan(0);

    const favDir = path.join(workDir, "favicons");
    const fav = await invokeInstalledCliDirect(
      installedEntry,
      ["favicon", "--input", cleanPng, "--output", favDir, "--name", "Việt Logo", "--json"],
      workDir,
    );
    expect(fav.status).toBe(0);
    expect(collectRelFilesSorted(favDir)).toEqual([...FAVICON_RELATIVE_PATHS].sort());
    const parsedFavIco = parseAndVerifyIcoBuffer(fs.readFileSync(path.join(favDir, "favicon.ico")));
    expect(parsedFavIco.entries.map((e) => e.width)).toEqual([16, 32, 48]);
    expect((await sharp(path.join(favDir, "apple-touch-icon.png")).metadata()).width).toBe(180);
    expect(JSON.parse(fs.readFileSync(path.join(favDir, "site.webmanifest"), "utf8")).name).toBe("Việt Logo");

    const kitDir = path.join(workDir, "brand-kit");
    const kitDry = await invokeInstalledCliDirect(
      installedEntry,
      ["brand-kit", "--input", cleanPng, "--output", kitDir, "--name", "Cáo Xanh Việt Ắ", "--tagline", "Thiết kế bền vững", "--dry-run", "--json"],
      workDir,
    );
    expect(kitDry.status).toBe(0);

    const kitLive = await invokeInstalledCliDirect(
      installedEntry,
      ["brand-kit", "--input", cleanPng, "--output", kitDir, "--name", "Cáo Xanh Việt Ắ", "--tagline", "Thiết kế bền vững", "--json"],
      workDir,
    );
    expect(kitLive.status).toBe(0);
    expect(collectRelFilesSorted(kitDir)).toEqual([...BRAND_KIT_WITH_ZIP_RELATIVE_PATHS].sort());

    const manifest = JSON.parse(fs.readFileSync(path.join(kitDir, "brand-kit.json"), "utf8"));
    expect(manifest.artifacts).toHaveLength(20);
    const expectedZipMap = new Map<string, { byteSize: number; sha256: string }>();
    const kitManifestBuf = fs.readFileSync(path.join(kitDir, "brand-kit.json"));
    expectedZipMap.set("brand-kit.json", {
      byteSize: kitManifestBuf.length,
      sha256: crypto.createHash("sha256").update(kitManifestBuf).digest("hex"),
    });
    for (const art of manifest.artifacts) {
      const fbuf = fs.readFileSync(path.join(kitDir, ...art.path.split("/")));
      expect(fbuf.length).toBe(art.byteSize);
      expect(crypto.createHash("sha256").update(fbuf).digest("hex")).toBe(art.sha256);
      expectedZipMap.set(art.path, { byteSize: art.byteSize, sha256: art.sha256 });
    }

    const zipVerified = await verifyBrandKitZipArchive(fs.readFileSync(path.join(kitDir, "brand-kit.zip")), expectedZipMap);
    expect(zipVerified).toBe(true);

    const kitIco = parseAndVerifyIcoBuffer(fs.readFileSync(path.join(kitDir, "favicons", "favicon.ico")));
    expect(kitIco.entries.map((e) => [e.pngIhdrWidth, e.pngIhdrHeight])).toEqual([
      [16, 16],
      [32, 32],
      [48, 48],
    ]);
    for (const [pngRel, expWidth] of [
      ["logos/logo-transparent.png", 512],
      ["favicons/android-chrome-512x512.png", 512],
      ["social/og-1200x630.png", 1200],
    ] as const) {
      const meta = await sharp(path.join(kitDir, ...pngRel.split("/"))).metadata();
      expect(meta.format).toBe("png");
      expect(meta.width).toBe(expWidth);
    }
    const kitSvg = validateAndInspectStaticSvg(fs.readFileSync(path.join(kitDir, "logos", "logo.svg")));
    expect(kitSvg.shapeCount).toBeGreaterThan(0);

    const pdfBytes = fs.readFileSync(path.join(kitDir, "brand-guide.pdf"));
    expect(pdfBytes.subarray(0, 5).toString("utf8")).toBe("%PDF-");
    const pdfDoc = await PDFDocument.load(pdfBytes);
    const pdfReport = inspectPdfA4FontsAndVietnamese(pdfDoc);
    expect(pdfReport.pageCount).toBe(2);
    for (const sz of pdfReport.pageSizesPt) {
      expect(Math.abs(sz.width - 595.28)).toBeLessThan(0.6);
      expect(Math.abs(sz.height - 841.89)).toBeLessThan(0.6);
    }
    expect(pdfReport.fontNamesByPage[0]!.some((n) => /NotoSans/i.test(n))).toBe(true);
    expect(pdfReport.fontNamesByPage[1]!.some((n) => /NotoSans/i.test(n))).toBe(true);
    const page1Normalized = pdfReport.decodedTextByPage[0]!.normalize("NFC");
    expect(page1Normalized).toContain("Cáo Xanh Việt Ắ");
    expect(page1Normalized).toContain("Thiết kế bền vững");
    expect(pdfReport.decodedTextByPage[1]!).toMatch(/#[0-9A-F]{6}/i);

    const kitNoZipDir = path.join(workDir, "brand-kit-nozip");
    const kitNoZip = await invokeInstalledCliDirect(
      installedEntry,
      ["brand-kit", "--input", cleanPng, "--output", kitNoZipDir, "--name", "Cáo Xanh", "--no-zip", "--json"],
      workDir,
    );
    expect(kitNoZip.status).toBe(0);
    expect(fs.existsSync(path.join(kitNoZipDir, "brand-kit.zip"))).toBe(false);
    expect(collectRelFilesSorted(kitNoZipDir)).toEqual([...BRAND_KIT_NO_ZIP_RELATIVE_PATHS].sort());
    const noZipManifest = JSON.parse(fs.readFileSync(path.join(kitNoZipDir, "brand-kit.json"), "utf8"));
    expect(noZipManifest.artifacts).toHaveLength(20);
    for (const art of noZipManifest.artifacts) {
      const fbuf = fs.readFileSync(path.join(kitNoZipDir, ...art.path.split("/")));
      expect(fbuf.length).toBe(art.byteSize);
      expect(crypto.createHash("sha256").update(fbuf).digest("hex")).toBe(art.sha256);
    }

    if (process.env.LOGOCRAFTER_INSTALLED_ASSETS_REPORT) {
      const reportOut = path.resolve(process.env.LOGOCRAFTER_INSTALLED_ASSETS_REPORT);
      fs.mkdirSync(path.dirname(reportOut), { recursive: true });
      fs.writeFileSync(
        reportOut,
        JSON.stringify(
          {
            platform: "windows",
            version: cliVersion,
            testedCliTarballSha256: cliTarball.sha256,
            testedCliTarballSriSha512: cliTarball.sriSha512,
            fontsOfl11Verified: true,
            commandsVerifiedCount: IMPLEMENTED_COMMANDS.length,
            faviconIcoWidths: parsedFavIco.entries.map((e) => e.width),
            brandKitDefaultFileCount: 22,
            brandKitZipVerified: zipVerified,
            brandKitNoZipFileCount: 21,
            pdfPageCount: pdfReport.pageCount,
            pdfPageSizesPt: pdfReport.pageSizesPt,
            pdfEmbeddedFontNamesByPage: pdfReport.fontNamesByPage,
            pdfVietnameseNormalizedMatch: true,
          },
          null,
          2,
        ) + "\n",
        "utf8",
      );
    }

    // Stateful init --dry-run / init / quota / generate --dry-run / edit --auto-resize-ref --dry-run via installed dist/ with synthetic isolated state
    const statefulRunner = path.join(workDir, "verify-stateful-installed.mjs");
    const compUrl = pathToFileURL(path.join(installedPkgDir, "dist", "composition-root.js")).href;
    const regUrl = pathToFileURL(path.join(installedPkgDir, "dist", "cli", "commands", "register-commands.js")).href;
    const synthPng = path.join(workDir, "ref-1024.png");
    fs.writeFileSync(synthPng, await createFlatWhiteLogoPng(1024, 1024));

    fs.writeFileSync(
      statefulRunner,
      `import { createApplication } from ${JSON.stringify(compUrl)};
import { runCliWithApp } from ${JSON.stringify(regUrl)};
const stateDir = ${JSON.stringify(path.join(workDir, "synthetic-state"))};
const capture = async (argv) => {
  let out = "";
  const app = createApplication({
    stateDirectory: stateDir,
    transport: { async fetch() { throw new Error("OFFLINE_GUARD_INSTALLED_STATEFUL"); } },
    stdout: (s) => { out += s; },
    stderr: () => {},
  });
  const code = await runCliWithApp(["node", "logocrafter", ...argv, "--json"], app);
  return { code, json: JSON.parse(out.trim()) };
};
const rInitDry = await capture(["init", "--daily-limit", "5000", "--dry-run"]);
const rInit = await capture(["init", "--daily-limit", "5000"]);
const rQuota = await capture(["quota", "--task-id", "inst-rel-01"]);
const rGen = await capture(["generate", "--task-id", "inst-rel-01", "--round", "1", "--count", "3", "--prompt", "Cobalt fox emblem on #FFFFFF", "--output", ${JSON.stringify(path.join(workDir, "gen-out"))}, "--dry-run"]);
const rEdit = await capture(["edit", "--task-id", "inst-rel-01", "--round", "2", "--input", ${JSON.stringify(synthPng)}, "--auto-resize-ref", "--prompt", "Refine symmetry on #FFFFFF", "--output", ${JSON.stringify(path.join(workDir, "edit-out.png"))}, "--dry-run"]);
console.log(JSON.stringify({ rInitDry, rInit, rQuota, rGen, rEdit }));
`,
      "utf8",
    );

    const statefulRes = await spawnAsync(process.execPath, [statefulRunner], {
      cwd: workDir,
      env: makeCleanChildEnv({ NODE_OPTIONS: `--import ${offlineGuardUrl}` }),
      timeout: 30_000,
    });
    expect(statefulRes.status).toBe(0);
    const stJson = JSON.parse(statefulRes.stdout.trim());
    expect(stJson.rInitDry.code).toBe(0);
    expect(stJson.rInitDry.json.data.dryRun).toBe(true);
    expect(stJson.rInit.code).toBe(0);
    expect(stJson.rQuota.code).toBe(0);
    expect(stJson.rQuota.json.data.usage.providerReportedUsage).toBeNull();
    expect(stJson.rGen.code).toBe(0);
    expect(stJson.rGen.json.data.estimatedBatchNeurons).toBeCloseTo(312.6, 2);
    expect(stJson.rEdit.code).toBe(0);
    expect(stJson.rEdit.json.data.estimatedBatchNeurons).toBeCloseTo(109.57, 2);
  }, 180_000);
});
