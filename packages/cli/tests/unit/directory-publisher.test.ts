import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { buildMultiSizeIcoBuffer } from "../../src/brand-kit/ico-writer.js";
import {
  buildDeterministicBrandKitZip,
  inspectPkzipCentralDirectoryBounds,
  verifyBrandKitZipArchive,
} from "../../src/brand-kit/zip-writer.js";
import { AppError } from "../../src/errors/codes.js";
import { MAX_KIT_CONTENT_BYTES } from "../../src/schemas/constants.js";
import {
  BRAND_KIT_NO_ZIP_RELATIVE_PATHS,
  BRAND_KIT_WITH_ZIP_RELATIVE_PATHS,
  FAVICON_RELATIVE_PATHS,
  classifyOutputDestination,
  publishDirectoryTransaction,
  type BrandKitPublishVerifyInput,
  type DirectoryPublisherOps,
} from "../../src/storage/directory-publisher.js";

const tempDirs: string[] = [];

function createTempParent(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-pub-"));
  tempDirs.push(dir);
  return dir;
}

const FAVICON_SIZES: Record<string, number> = {
  "favicon-16x16.png": 16,
  "favicon-32x32.png": 32,
  "favicon-48x48.png": 48,
  "apple-touch-icon.png": 180,
  "android-chrome-192x192.png": 192,
  "android-chrome-512x512.png": 512,
};

function createCrc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeHeaderOnly45BytePng(validPng: Buffer): Buffer {
  // Exact 45-byte malformed PNG: PNG signature + 25-byte IHDR + 12-byte IEND (zero IDAT chunks)
  return Buffer.concat([validPng.subarray(0, 33), validPng.subarray(validPng.byteLength - 12)]);
}

function makeCorruptIdatPngWithValidCrcs(validPng: Buffer): Buffer {
  const out = Buffer.from(validPng);
  const idatIdx = out.indexOf(Buffer.from("IDAT", "ascii"));
  if (idatIdx < 4) throw new Error("Expected IDAT in fixture PNG");
  const len = out.readUInt32BE(idatIdx - 4);
  if (len <= 2) throw new Error("Expected non-trivial IDAT payload");
  // Flip middle payload byte and recompute chunk CRC32 so header/CRC checks pass but decoder fails
  const payloadMid = idatIdx + 4 + Math.floor(len / 2);
  out[payloadMid]! ^= 0xff;
  const crcOffset = idatIdx + 4 + len;
  out.writeUInt32BE(createCrc32(out.subarray(idatIdx, crcOffset)), crcOffset);
  return out;
}
async function makeSolidPng(size: number, r = 10, g = 20, b = 30): Promise<Buffer> {
  return sharp({
    create: { width: size, height: size, channels: 4, background: { r, g, b, alpha: 1 } },
  })
    .png()
    .toBuffer();
}

async function seedTinyRecognizedFaviconKit(destDir: string): Promise<Record<string, string>> {
  fs.mkdirSync(destDir, { recursive: true });
  const hashes: Record<string, string> = {};
  const png16 = await makeSolidPng(16);
  const png32 = await makeSolidPng(32);
  const png48 = await makeSolidPng(48);
  const png180 = await makeSolidPng(180);
  const png192 = await makeSolidPng(192);
  const png512 = await makeSolidPng(512);

  const fileMap: Record<string, Buffer> = {
    "favicon.ico": buildMultiSizeIcoBuffer([
      { size: 16, pngBuffer: png16 },
      { size: 32, pngBuffer: png32 },
      { size: 48, pngBuffer: png48 },
    ]),
    "favicon-16x16.png": png16,
    "favicon-32x32.png": png32,
    "favicon-48x48.png": png48,
    "apple-touch-icon.png": png180,
    "android-chrome-192x192.png": png192,
    "android-chrome-512x512.png": png512,
    "site.webmanifest": Buffer.from(
      JSON.stringify({
        name: "Seed App",
        short_name: "Seed",
        icons: [
          { src: "./android-chrome-192x192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "./android-chrome-512x512.png", sizes: "512x512", type: "image/png", purpose: "any" },
        ],
        display: "standalone",
      }) + "\n",
      "utf8",
    ),
  };

  for (const rel of FAVICON_RELATIVE_PATHS) {
    const abs = path.join(destDir, rel);
    const data = fileMap[rel]!;
    fs.writeFileSync(abs, data);
    hashes[rel] = crypto.createHash("sha256").update(data).digest("hex");
  }
  return hashes;
}

async function seedRecognizedBrandKit(
  destDir: string,
  withZip = true,
): Promise<{
  manifestRaw: string;
  integrity: BrandKitPublishVerifyInput;
  fileBuffers: Map<string, Buffer>;
}> {
  const doc = await PDFDocument.create();
  doc.addPage([595.28, 841.89]);
  doc.addPage([595.28, 841.89]);
  const pdfBytes = Buffer.from(await doc.save());

  const png16 = await makeSolidPng(16, 20, 40, 80);
  const png32 = await makeSolidPng(32, 20, 40, 80);
  const png48 = await makeSolidPng(48, 20, 40, 80);
  const icoBytes = buildMultiSizeIcoBuffer([
    { size: 16, pngBuffer: png16 },
    { size: 32, pngBuffer: png32 },
    { size: 48, pngBuffer: png48 },
  ]);

  const buffers = new Map<string, Buffer>([
    ["README.md", Buffer.from("# Brand Kit Seed\n", "utf8")],
    ["brand-guide.pdf", pdfBytes],
    ["favicons/android-chrome-192x192.png", await makeSolidPng(192)],
    ["favicons/android-chrome-512x512.png", await makeSolidPng(512)],
    ["favicons/apple-touch-icon.png", await makeSolidPng(180)],
    ["favicons/favicon-16x16.png", png16],
    ["favicons/favicon-32x32.png", png32],
    ["favicons/favicon-48x48.png", png48],
    ["favicons/favicon.ico", icoBytes],
    [
      "favicons/site.webmanifest",
      Buffer.from(
        JSON.stringify({
          name: "Seed",
          short_name: "Seed",
          icons: [
            { src: "./android-chrome-192x192.png", sizes: "192x192", type: "image/png", purpose: "any" },
            { src: "./android-chrome-512x512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          ],
          display: "standalone",
        }) + "\n",
        "utf8",
      ),
    ],
    ["logos/icon-1024.png", await makeSolidPng(64)],
    ["logos/logo-dark.png", await makeSolidPng(64)],
    ["logos/logo-light.png", await makeSolidPng(64)],
    ["logos/logo-transparent.png", await makeSolidPng(64)],
    ["logos/logo.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"/>', "utf8")],
    ["social/avatar-400x400.png", await makeSolidPng(64)],
    ["social/banner-1500x500.png", await makeSolidPng(64)],
    ["social/og-1200x630.png", await makeSolidPng(64)],
    ["tokens/brand-colors.css", Buffer.from(":root {}\n", "utf8")],
    ["tokens/brand-colors.json", Buffer.from('{"schemaVersion":1}\n', "utf8")],
  ]);

  const trackedPaths = BRAND_KIT_NO_ZIP_RELATIVE_PATHS.filter((r) => r !== "brand-kit.json").sort();
  const artifacts = trackedPaths.map((rel, idx) => {
    const content = buffers.get(rel)!;
    return {
      role: `role.${idx}.${rel}`,
      path: rel,
      mediaType: rel.endsWith(".png") ? "image/png" : "application/octet-stream",
      byteSize: content.byteLength,
      sha256: crypto.createHash("sha256").update(content).digest("hex"),
    };
  });

  const sourceSha = "b".repeat(64);
  const manifestObj = {
    schemaVersion: 1,
    generator: { name: "logo-crafter", version: "0.4.0" },
    brand: {},
    source: {
      format: "png",
      width: 64,
      height: 64,
      sha256: sourceSha,
      inkPolarity: "dark-on-light",
    },
    appearance: {},
    iconExtraction: {},
    vectorization: {},
    typography: {},
    artifacts,
    warnings: [],
  };
  const manifestBuf = Buffer.from(JSON.stringify(manifestObj, null, 2) + "\n", "utf8");
  buffers.set("brand-kit.json", manifestBuf);

  let zipSha: string | null = null;
  if (withZip) {
    const zipEntries = BRAND_KIT_NO_ZIP_RELATIVE_PATHS.map((rel) => ({
      relativePath: rel,
      content: buffers.get(rel)!,
    }));
    const realZip = await buildDeterministicBrandKitZip(zipEntries);
    buffers.set("brand-kit.zip", realZip);
    zipSha = crypto.createHash("sha256").update(realZip).digest("hex");
  }

  for (const [rel, buf] of buffers.entries()) {
    const abs = path.join(destDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buf);
  }

  return {
    manifestRaw: manifestBuf.toString("utf8"),
    integrity: {
      expectedSourceSha256: sourceSha,
      expectedWorkerManifestSha256: crypto.createHash("sha256").update(manifestBuf).digest("hex"),
      expectedWorkerZipSha256: zipSha,
      hasZipArchive: withZip,
    },
    fileBuffers: buffers,
  };
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("TASK-004 Unit Suite: Directory Publisher Preflight, FILE & TRANSACTION Fault-Injection", () => {
  it("FILE-01: enforces dedicated destination policy, rejects unrelated files under --overwrite, symlink/file targets, and source-in-dest", async () => {
    const parent = createTempParent();
    const srcFile = path.join(parent, "logo.png");
    fs.writeFileSync(srcFile, "png");

    // 1) Existing non-empty or empty dir fails FILE_EXISTS when overwrite=false
    const emptyExisting = path.join(parent, "empty-dest");
    fs.mkdirSync(emptyExisting);
    await expect(
      classifyOutputDestination(emptyExisting, "favicon", false, [srcFile]),
    ).rejects.toThrowError(AppError);
    try {
      await classifyOutputDestination(emptyExisting, "favicon", false, [srcFile]);
    } catch (e) {
      expect((e as AppError).code).toBe("FILE_EXISTS");
    }

    // Empty dir allowed when overwrite=true
    const emptyAccepted = await classifyOutputDestination(emptyExisting, "favicon", true, [srcFile]);
    expect(emptyAccepted.classification.mode).toBe("replace-empty");

    // 2) Directory containing unrelated user files MUST reject even under --overwrite true and leave untouched
    const unrelatedDir = path.join(parent, "project-src");
    fs.mkdirSync(unrelatedDir);
    const notePath = path.join(unrelatedDir, "README-user.txt");
    fs.writeFileSync(notePath, "important project notes");
    await expect(
      classifyOutputDestination(unrelatedDir, "brand-kit", true, [srcFile]),
    ).rejects.toThrowError(AppError);
    expect(fs.readFileSync(notePath, "utf8")).toBe("important project notes");

    // 3) Partial previous kit MUST reject even under --overwrite true
    const partialDir = path.join(parent, "partial-fav");
    fs.mkdirSync(partialDir);
    fs.writeFileSync(path.join(partialDir, "favicon.ico"), "partial");
    await expect(
      classifyOutputDestination(partialDir, "favicon", true, [srcFile]),
    ).rejects.toThrowError(AppError);

    // 4) Regular file target rejected
    const regularFile = path.join(parent, "not-a-dir");
    fs.writeFileSync(regularFile, "data");
    await expect(
      classifyOutputDestination(regularFile, "favicon", true, [srcFile]),
    ).rejects.toThrowError(AppError);

    // 5) Input source inside destination tree rejected under BOTH overwrite=false and overwrite=true
    const overlapDest = path.join(parent, "kit-overlap");
    fs.mkdirSync(overlapDest);
    const innerInput = path.join(overlapDest, "source.png");
    fs.writeFileSync(innerInput, "png");
    for (const overwrite of [false, true]) {
      await expect(
        classifyOutputDestination(overlapDest, "brand-kit", overwrite, [innerInput]),
      ).rejects.toThrowError(/reside inside|overlap/i);
    }

    // 6) Recognized complete brand-kit dir accepted cleanly when overwrite=true
    const recognizedKit = path.join(parent, "old-kit");
    await seedRecognizedBrandKit(recognizedKit, true);
    const rec = await classifyOutputDestination(recognizedKit, "brand-kit", true, [srcFile]);
    expect(rec.classification.mode).toBe("replace-kit");
  });

  it("TRANSACTION-01/02/03: mid-pipeline generation failure, staging write/fsync failure, and concurrent dest creation never leave corrupt output", async () => {
    const parent = createTempParent();
    const srcFile = path.join(parent, "logo.png");
    fs.writeFileSync(srcFile, "png");

    // Failure 1: mid-pipeline build error leaves destination absent and cleans staging/lock/tx
    const newDest = path.join(parent, "brand-out-fail");
    await expect(
      publishDirectoryTransaction({
        outputDir: newDest,
        kind: "favicon",
        overwrite: false,
        inputPaths: [srcFile],
        expectedRelativePaths: FAVICON_RELATIVE_PATHS,
        buildArtifacts: async ({ writeStaged }) => {
          writeStaged("favicon.ico", Buffer.from("ico"));
          throw new AppError("INTERNAL_ERROR", "Simulated mid-pipeline crash");
        },
      }),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    expect(fs.existsSync(newDest)).toBe(false);
    expect(fs.readdirSync(parent).filter((n) => n.includes(".logo-crafter"))).toEqual([]);

    // Failure 2: staging write/fsync failure during overwrite keeps previous complete kit 100% intact
    const existingFav = path.join(parent, "fav-existing");
    const origHashes = await seedTinyRecognizedFaviconKit(existingFav);
    let fsyncCount = 0;
    const failFsyncOps: DirectoryPublisherOps = {
      fsyncSync: (fd) => {
        fsyncCount++;
        fs.fsyncSync(fd);
        // 1st fsync acquires destination lock; 2nd fails while fsyncing staged artifact
        if (fsyncCount >= 2) {
          throw new Error("EIO simulated staging fsync fault");
        }
      },
    };
    await expect(
      publishDirectoryTransaction({
        outputDir: existingFav,
        kind: "favicon",
        overwrite: true,
        inputPaths: [srcFile],
        expectedRelativePaths: FAVICON_RELATIVE_PATHS,
        ops: failFsyncOps,
        buildArtifacts: async ({ writeStaged }) => {
          writeStaged("favicon.ico", Buffer.from("new-ico"));
        },
      }),
    ).rejects.toMatchObject({ code: "IO_ERROR" });

    for (const [rel, expectedHash] of Object.entries(origHashes)) {
      const actualHash = crypto
        .createHash("sha256")
        .update(fs.readFileSync(path.join(existingFav, rel)))
        .digest("hex");
      expect(actualHash).toBe(expectedHash);
    }
    expect(fs.readdirSync(parent).filter((n) => n.includes(".logo-crafter"))).toEqual([]);

    // Failure 3: concurrent destination directory appearing right before final new-dir commit never clobbers
    const raceDest = path.join(parent, "race-dest");
    const raceOps: DirectoryPublisherOps = {
      renameSync: (from, to) => {
        if (String(to) === raceDest && !fs.existsSync(raceDest)) {
          fs.mkdirSync(raceDest);
          fs.writeFileSync(path.join(raceDest, "raced.txt"), "winner");
        }
        return fs.renameSync(from, to);
      },
    };
    await expect(
      publishDirectoryTransaction({
        outputDir: raceDest,
        kind: "favicon",
        overwrite: false,
        inputPaths: [srcFile],
        expectedRelativePaths: FAVICON_RELATIVE_PATHS,
        ops: raceOps,
        buildArtifacts: async ({ writeStaged }) => {
          for (const rel of FAVICON_RELATIVE_PATHS) {
            writeStaged(rel, Buffer.from(`data-${rel}`));
          }
        },
      }),
    ).rejects.toMatchObject({ code: "FILE_EXISTS" });
    expect(fs.readFileSync(path.join(raceDest, "raced.txt"), "utf8")).toBe("winner");
  });

  it("TRANSACTION-04/05/06/07: overwrite rollback, rollback-failure recovery preservation, interrupted tx fail-closed, and concurrent lock contention", async () => {
    const parent = createTempParent();
    const srcFile = path.join(parent, "logo.png");
    fs.writeFileSync(srcFile, "png");

    // 4) Replacement rename fails -> automatically restores backup of previous kit
    const dest4 = path.join(parent, "kit-rollback");
    const prevHashes4 = await seedTinyRecognizedFaviconKit(dest4);
    const ops4: DirectoryPublisherOps = {
      renameSync: (from, to) => {
        if (String(from).includes(".staging.") && String(to) === dest4) {
          throw new Error("Simulated EXDEV/EACCES on replacing dest");
        }
        return fs.renameSync(from, to);
      },
    };
    await expect(
      publishDirectoryTransaction({
        outputDir: dest4,
        kind: "favicon",
        overwrite: true,
        inputPaths: [srcFile],
        expectedRelativePaths: FAVICON_RELATIVE_PATHS,
        ops: ops4,
        buildArtifacts: async ({ writeStaged }) => {
          for (const rel of FAVICON_RELATIVE_PATHS) {
            writeStaged(rel, Buffer.from("updated"));
          }
        },
      }),
    ).rejects.toMatchObject({ code: "IO_ERROR" });

    for (const [rel, expectedHash] of Object.entries(prevHashes4)) {
      const actualHash = crypto
        .createHash("sha256")
        .update(fs.readFileSync(path.join(dest4, rel)))
        .digest("hex");
      expect(actualHash).toBe(expectedHash);
    }

    // 5) Replacement rename AND rollback rename both fail -> preserve recovery backup + tx journal & subsequent retry fails closed
    const dest5 = path.join(parent, "kit-double-fail");
    await seedTinyRecognizedFaviconKit(dest5);
    const ops5: DirectoryPublisherOps = {
      renameSync: (from, to) => {
        if (
          (String(from).includes(".staging.") && String(to) === dest5) ||
          (String(from).includes(".backup.") && String(to) === dest5)
        ) {
          throw new Error("Simulated double rename failure");
        }
        return fs.renameSync(from, to);
      },
    };
    await expect(
      publishDirectoryTransaction({
        outputDir: dest5,
        kind: "favicon",
        overwrite: true,
        inputPaths: [srcFile],
        expectedRelativePaths: FAVICON_RELATIVE_PATHS,
        ops: ops5,
        buildArtifacts: async ({ writeStaged }) => {
          for (const rel of FAVICON_RELATIVE_PATHS) {
            writeStaged(rel, Buffer.from("updated"));
          }
        },
      }),
    ).rejects.toMatchObject({ code: "IO_ERROR" });

    const siblingRecovery = fs.readdirSync(parent);
    expect(siblingRecovery.some((n) => n.startsWith(".kit-double-fail.logo-crafter.backup."))).toBe(true);
    const txName = ".kit-double-fail.logo-crafter.tx.json";
    expect(siblingRecovery).toContain(txName);
    const txJson = JSON.parse(fs.readFileSync(path.join(parent, txName), "utf8"));
    expect(txJson.phase).toBe("rollback_failed");

    // 6) Interrupted tx journal makes next invocation fail closed without deleting recovery dirs
    await expect(
      classifyOutputDestination(dest5, "favicon", true, [srcFile]),
    ).rejects.toThrowError(/interrupted publication transaction journal/i);

    // 7) Pre-existing lock held by concurrent cooperating publisher fails closed cleanly
    const dest7 = path.join(parent, "kit-locked");
    fs.writeFileSync(
      path.join(parent, ".kit-locked.logo-crafter.lock"),
      JSON.stringify({ pid: process.pid, token: "other-owner" }),
    );
    await expect(
      publishDirectoryTransaction({
        outputDir: dest7,
        kind: "favicon",
        overwrite: false,
        inputPaths: [srcFile],
        expectedRelativePaths: FAVICON_RELATIVE_PATHS,
        buildArtifacts: async ({ writeStaged }) => {
          for (const rel of FAVICON_RELATIVE_PATHS) {
            writeStaged(rel, Buffer.from("w"));
          }
        },
      }),
    ).rejects.toMatchObject({ code: "IO_ERROR" });
  });

  it("A01 / TRANSACTION-08: handles journal EIO/fsync failures at replacing and committed phases without data loss", async () => {
    const parent = createTempParent();
    const srcFile = path.join(parent, "logo.png");
    fs.writeFileSync(srcFile, "png");

    // 1) Journal write EIO at phase="replacing" (after backup move!) restores original kit & cleans siblings
    const destReplFail = path.join(parent, "tx-replacing-fail");
    const origHashes = await seedTinyRecognizedFaviconKit(destReplFail);
    const txNameRepl = ".tx-replacing-fail.logo-crafter.tx.json";
    let txTmpFds = new Set<number>();
    const opsReplFail: DirectoryPublisherOps = {
      openSync: (p, flags, mode) => {
        const fd = fs.openSync(p, flags, mode);
        if (String(p).includes(txNameRepl)) txTmpFds.add(fd);
        return fd;
      },
      writeFileSync: (fd, data) => {
        const str = Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
        if (typeof fd === "number" && txTmpFds.has(fd) && str.includes('"replacing"')) {
          throw Object.assign(new Error("EIO simulated journal replacing fault"), { code: "EIO" });
        }
        return fs.writeFileSync(fd, data as string | NodeJS.ArrayBufferView);
      },
      closeSync: (fd) => {
        txTmpFds.delete(fd);
        fs.closeSync(fd);
      },
    };

    await expect(
      publishDirectoryTransaction({
        outputDir: destReplFail,
        kind: "favicon",
        overwrite: true,
        inputPaths: [srcFile],
        expectedRelativePaths: FAVICON_RELATIVE_PATHS,
        ops: opsReplFail,
        buildArtifacts: async ({ writeStaged }) => {
          for (const rel of FAVICON_RELATIVE_PATHS) {
            writeStaged(rel, Buffer.from(`new-${rel}`));
          }
        },
      }),
    ).rejects.toMatchObject({ code: "IO_ERROR" });

    for (const [rel, expectedHash] of Object.entries(origHashes)) {
      const actual = crypto.createHash("sha256").update(fs.readFileSync(path.join(destReplFail, rel))).digest("hex");
      expect(actual).toBe(expectedHash);
    }
    expect(fs.readdirSync(parent).filter((n) => n.includes(".logo-crafter"))).toEqual([]);

    // 2) Journal fsync failure at phase="replacing" + rollback failure preserves original atomic tx.json + backup
    const destDouble = path.join(parent, "tx-replacing-double");
    await seedTinyRecognizedFaviconKit(destDouble);
    const txNameDouble = ".tx-replacing-double.logo-crafter.tx.json";
    let txTmpWrites = 0;
    const doubleTxFds = new Set<number>();
    const opsDouble: DirectoryPublisherOps = {
      openSync: (p, flags, mode) => {
        const fd = fs.openSync(p, flags, mode);
        if (String(p).includes(txNameDouble)) doubleTxFds.add(fd);
        return fd;
      },
      fsyncSync: (fd) => {
        fs.fsyncSync(fd);
        if (doubleTxFds.has(fd)) {
          txTmpWrites++;
          // 1=staging, 2=backing_up, 3=replacing
          if (txTmpWrites === 3) {
            throw Object.assign(new Error("EIO simulated replacing fsync"), { code: "EIO" });
          }
        }
      },
      closeSync: (fd) => {
        doubleTxFds.delete(fd);
        fs.closeSync(fd);
      },
      renameSync: (from, to) => {
        if (String(from).includes(".backup.") && String(to) === destDouble) {
          throw new Error("Rollback rename blocked");
        }
        return fs.renameSync(from, to);
      },
    };

    await expect(
      publishDirectoryTransaction({
        outputDir: destDouble,
        kind: "favicon",
        overwrite: true,
        inputPaths: [srcFile],
        expectedRelativePaths: FAVICON_RELATIVE_PATHS,
        ops: opsDouble,
        buildArtifacts: async ({ writeStaged }) => {
          for (const rel of FAVICON_RELATIVE_PATHS) {
            writeStaged(rel, Buffer.from(`new-${rel}`));
          }
        },
      }),
    ).rejects.toMatchObject({ code: "IO_ERROR" });

    expect(fs.existsSync(path.join(parent, txNameDouble))).toBe(true);
    const preservedTx = JSON.parse(fs.readFileSync(path.join(parent, txNameDouble), "utf8"));
    expect(preservedTx.phase).toBe("rollback_failed");
    expect(fs.readdirSync(parent).some((n) => n.startsWith(".tx-replacing-double.logo-crafter.backup."))).toBe(true);

    // 3) Journal failure at phase="committed" (after staging -> dest rename!) keeps live new dest, preserves tx & does NOT falsely claim previous restored
    const destCommittedFail = path.join(parent, "tx-committed-fail");
    await seedTinyRecognizedFaviconKit(destCommittedFail);
    const txNameCommitted = ".tx-committed-fail.logo-crafter.tx.json";
    let commitFailErr: unknown;
    const opsCommitted: DirectoryPublisherOps = {
      openSync: (p, flags, mode) => {
        const fd = fs.openSync(p, flags, mode);
        if (String(p).includes(txNameCommitted)) txTmpFds.add(fd);
        return fd;
      },
      writeFileSync: (fd, data) => {
        const str = Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
        if (typeof fd === "number" && txTmpFds.has(fd) && str.includes('"committed"')) {
          throw Object.assign(new Error("EIO committed journal fail"), { code: "EIO" });
        }
        return fs.writeFileSync(fd, data as string | NodeJS.ArrayBufferView);
      },
      closeSync: (fd) => {
        txTmpFds.delete(fd);
        fs.closeSync(fd);
      },
    };
    try {
      await publishDirectoryTransaction({
        outputDir: destCommittedFail,
        kind: "favicon",
        overwrite: true,
        inputPaths: [srcFile],
        expectedRelativePaths: FAVICON_RELATIVE_PATHS,
        ops: opsCommitted,
        buildArtifacts: async ({ writeStaged }) => {
          for (const rel of FAVICON_RELATIVE_PATHS) {
            writeStaged(rel, Buffer.from(`fresh-${rel}`));
          }
        },
      });
    } catch (e) {
      commitFailErr = e;
    }
    expect(commitFailErr).toBeInstanceOf(AppError);
    expect((commitFailErr as AppError).code).toBe("IO_ERROR");
    expect((commitFailErr as AppError).message).toMatch(/committed at destination/i);
    expect((commitFailErr as AppError).message).not.toMatch(/previous.*restored/i);
    expect(fs.readFileSync(path.join(destCommittedFail, "favicon.ico"), "utf8")).toBe("fresh-favicon.ico");
    expect(fs.existsSync(path.join(parent, txNameCommitted))).toBe(true);
    const prevJournal = JSON.parse(fs.readFileSync(path.join(parent, txNameCommitted), "utf8"));
    expect(prevJournal.phase).toBe("replacing");

    // 4) A10 / B09: Backup rmSync failure AFTER committed journal MUST preserve committed journal + backup & fail truthfully
    const destCleanupFail = path.join(parent, "tx-cleanup-fail");
    const oldHashesCleanup = await seedTinyRecognizedFaviconKit(destCleanupFail);
    const txNameCleanup = ".tx-cleanup-fail.logo-crafter.tx.json";
    let cleanupErr: unknown;
    const opsCleanupFail: DirectoryPublisherOps = {
      rmSync: (target, options) => {
        if (String(target).includes(".backup.")) {
          throw Object.assign(new Error("EIO simulated post-commit backup cleanup failure"), {
            code: "EIO",
          });
        }
        return fs.rmSync(target, options);
      },
    };
    try {
      await publishDirectoryTransaction({
        outputDir: destCleanupFail,
        kind: "favicon",
        overwrite: true,
        inputPaths: [srcFile],
        expectedRelativePaths: FAVICON_RELATIVE_PATHS,
        ops: opsCleanupFail,
        buildArtifacts: async ({ writeStaged }) => {
          for (const rel of FAVICON_RELATIVE_PATHS) {
            writeStaged(rel, Buffer.from(`committed-${rel}`));
          }
        },
      });
    } catch (e) {
      cleanupErr = e;
    }
    expect(cleanupErr).toBeInstanceOf(AppError);
    expect((cleanupErr as AppError).code).toBe("IO_ERROR");
    expect((cleanupErr as AppError).message).toMatch(/committed at destination/i);
    expect((cleanupErr as AppError).message).toMatch(/cleanup failed/i);
    expect((cleanupErr as AppError).message).not.toMatch(/previous.*restored/i);
    expect(fs.readFileSync(path.join(destCleanupFail, "favicon.ico"), "utf8")).toBe(
      "committed-favicon.ico",
    );
    expect(fs.existsSync(path.join(parent, txNameCleanup))).toBe(true);
    const committedTx = JSON.parse(fs.readFileSync(path.join(parent, txNameCleanup), "utf8"));
    expect(committedTx.phase).toBe("committed");
    const pendingBackups = fs
      .readdirSync(parent)
      .filter((n) => n.startsWith(".tx-cleanup-fail.logo-crafter.backup."));
    expect(pendingBackups).toHaveLength(1);
    expect(
      crypto
        .createHash("sha256")
        .update(fs.readFileSync(path.join(parent, pendingBackups[0]!, "favicon-16x16.png")))
        .digest("hex"),
    ).toBe(oldHashesCleanup["favicon-16x16.png"]);
    await expect(
      classifyOutputDestination(destCleanupFail, "favicon", true, [srcFile]),
    ).rejects.toThrowError(/interrupted publication transaction journal/i);
  }, 20_000);

  it("A02 & A11 / FILE-02: rejects fake/header-only/corrupt PNGs, malformed ICO, bad webmanifest URLs, and fake/truncated Brand Kit ZIPs", async () => {
    const parent = createTempParent();
    const srcFile = path.join(parent, "logo.png");
    fs.writeFileSync(srcFile, "png");

    // 1) Arbitrary text files sharing the 8 favicon names MUST be rejected with files untouched
    const fakeFavDir = path.join(parent, "fake-fav-text");
    fs.mkdirSync(fakeFavDir);
    for (const rel of FAVICON_RELATIVE_PATHS) {
      fs.writeFileSync(path.join(fakeFavDir, rel), `user data for ${rel}`);
    }
    await expect(
      classifyOutputDestination(fakeFavDir, "favicon", true, [srcFile]),
    ).rejects.toThrowError(AppError);
    expect(fs.readFileSync(path.join(fakeFavDir, "favicon.ico"), "utf8")).toBe("user data for favicon.ico");

    // 2) Wrong pixel dimensions (apple-touch-icon 16x16 instead of 180x180) MUST be rejected
    const badSizeFav = path.join(parent, "bad-size-fav");
    await seedTinyRecognizedFaviconKit(badSizeFav);
    fs.writeFileSync(path.join(badSizeFav, "apple-touch-icon.png"), await makeSolidPng(16));
    await expect(
      classifyOutputDestination(badSizeFav, "favicon", true, [srcFile]),
    ).rejects.toThrowError(AppError);

    // 3) B10/A11 reproduction: 45-byte header-only PNG (valid sig + IHDR + IEND, zero IDAT) MUST be rejected
    const hdrOnlyFav = path.join(parent, "hdr-only-fav");
    await seedTinyRecognizedFaviconKit(hdrOnlyFav);
    const valid16 = fs.readFileSync(path.join(hdrOnlyFav, "favicon-16x16.png"));
    const headerOnly45 = makeHeaderOnly45BytePng(valid16);
    expect(headerOnly45.byteLength).toBe(45);
    fs.writeFileSync(path.join(hdrOnlyFav, "favicon-16x16.png"), headerOnly45);
    await expect(
      classifyOutputDestination(hdrOnlyFav, "favicon", true, [srcFile]),
    ).rejects.toThrowError(AppError);
    expect(Buffer.compare(fs.readFileSync(path.join(hdrOnlyFav, "favicon-16x16.png")), headerOnly45)).toBe(0);

    // 4) B10/A11: Corrupt IDAT PNG (valid chunk CRCs, broken zlib image payload) MUST be rejected by decoder
    const corruptIdatFav = path.join(parent, "corrupt-idat-fav");
    await seedTinyRecognizedFaviconKit(corruptIdatFav);
    const corruptIdat = makeCorruptIdatPngWithValidCrcs(valid16);
    fs.writeFileSync(path.join(corruptIdatFav, "favicon-16x16.png"), corruptIdat);
    await expect(
      classifyOutputDestination(corruptIdatFav, "favicon", true, [srcFile]),
    ).rejects.toThrowError(AppError);

    // 5) B10/A11: Malformed ICO embedding a 45-byte header-only 16x16 PNG payload MUST be rejected
    const badIcoFav = path.join(parent, "bad-ico-fav");
    await seedTinyRecognizedFaviconKit(badIcoFav);
    const malformedIco = buildMultiSizeIcoBuffer([
      { size: 16, pngBuffer: headerOnly45 },
      { size: 32, pngBuffer: fs.readFileSync(path.join(badIcoFav, "favicon-32x32.png")) },
      { size: 48, pngBuffer: fs.readFileSync(path.join(badIcoFav, "favicon-48x48.png")) },
    ]);
    fs.writeFileSync(path.join(badIcoFav, "favicon.ico"), malformedIco);
    await expect(
      classifyOutputDestination(badIcoFav, "favicon", true, [srcFile]),
    ).rejects.toThrowError(AppError);
    expect(Buffer.compare(fs.readFileSync(path.join(badIcoFav, "favicon.ico")), malformedIco)).toBe(0);

    // 6) B10/A11: Unexpected external/absolute webmanifest icon references MUST be rejected
    const badManifestFav = path.join(parent, "bad-manifest-fav");
    await seedTinyRecognizedFaviconKit(badManifestFav);
    const externalManifest = JSON.stringify({
      name: "Evil App",
      short_name: "Evil",
      icons: [
        { src: "https://evil.example/android-chrome-192x192.png", sizes: "192x192", type: "image/png", purpose: "any" },
        { src: "./android-chrome-512x512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      ],
      display: "standalone",
    });
    fs.writeFileSync(path.join(badManifestFav, "site.webmanifest"), externalManifest, "utf8");
    await expect(
      classifyOutputDestination(badManifestFav, "favicon", true, [srcFile]),
    ).rejects.toThrowError(AppError);
    expect(fs.readFileSync(path.join(badManifestFav, "site.webmanifest"), "utf8")).toBe(externalManifest);

    // 7) Valid Brand Kit accepted; fake PK-prefixed ZIP, mismatched-contents ZIP, tampered PNG & dup manifest roles rejected
    const realKit = path.join(parent, "real-kit");
    const seeded = await seedRecognizedBrandKit(realKit, true);
    expect((await classifyOutputDestination(realKit, "brand-kit", true, [srcFile])).classification.mode).toBe("replace-kit");

    // 7a) B10/A11: Truncated PK-prefixed brand-kit.zip (only 8 bytes starting with PK\x03\x04) MUST be rejected
    const truncPkZip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    fs.writeFileSync(path.join(realKit, "brand-kit.zip"), truncPkZip);
    await expect(
      classifyOutputDestination(realKit, "brand-kit", true, [srcFile]),
    ).rejects.toThrowError(AppError);
    expect(Buffer.compare(fs.readFileSync(path.join(realKit, "brand-kit.zip")), truncPkZip)).toBe(0);

    // 7b) B10/A11: Valid PKZIP structure whose README.md payload differs from disk MUST be rejected
    const alteredEntries = BRAND_KIT_NO_ZIP_RELATIVE_PATHS.map((rel) => ({
      relativePath: rel,
      content:
        rel === "README.md"
          ? Buffer.from("# Forged different README inside ZIP\n", "utf8")
          : seeded.fileBuffers.get(rel)!,
    }));
    const mismatchedZip = await buildDeterministicBrandKitZip(alteredEntries);
    fs.writeFileSync(path.join(realKit, "brand-kit.zip"), mismatchedZip);
    await expect(
      classifyOutputDestination(realKit, "brand-kit", true, [srcFile]),
    ).rejects.toThrowError(AppError);

    // Restore valid zip and test 1-byte tampered PNG
    fs.writeFileSync(path.join(realKit, "brand-kit.zip"), seeded.fileBuffers.get("brand-kit.zip")!);
    const tamperedBytes = Buffer.from(seeded.fileBuffers.get("logos/logo-transparent.png")!);
    tamperedBytes[tamperedBytes.byteLength - 1]! ^= 0xff;
    fs.writeFileSync(path.join(realKit, "logos/logo-transparent.png"), tamperedBytes);
    await expect(
      classifyOutputDestination(realKit, "brand-kit", true, [srcFile]),
    ).rejects.toThrowError(AppError);
    expect(Buffer.compare(fs.readFileSync(path.join(realKit, "logos/logo-transparent.png")), tamperedBytes)).toBe(0);

    // Restore transparent png and seed forged manifest with duplicate roles
    fs.writeFileSync(
      path.join(realKit, "logos/logo-transparent.png"),
      seeded.fileBuffers.get("logos/logo-transparent.png")!,
    );
    const parsedManifest = JSON.parse(seeded.manifestRaw) as { artifacts: Array<{ role: string; path: string }> };
    parsedManifest.artifacts[1]!.role = parsedManifest.artifacts[0]!.role;
    fs.writeFileSync(path.join(realKit, "brand-kit.json"), JSON.stringify(parsedManifest));
    await expect(
      classifyOutputDestination(realKit, "brand-kit", true, [srcFile]),
    ).rejects.toThrowError(AppError);
  }, 20_000);

  it("A06 & A07 / INTEGRITY-01 & LIMIT-PUBLISHER-01: aborts worker digest mismatch before commit and rejects oversized lstat before reading bytes", async () => {
    const parent = createTempParent();
    const srcFile = path.join(parent, "logo.png");
    fs.writeFileSync(srcFile, "png");

    // 1) A06: Existing valid kit stays intact when staged worker digests mismatch before commit
    const targetKit = path.join(parent, "integrity-kit");
    const seeded = await seedRecognizedBrandKit(targetKit, true);
    const origPdfSha = crypto.createHash("sha256").update(seeded.fileBuffers.get("brand-guide.pdf")!).digest("hex");

    await expect(
      publishDirectoryTransaction({
        outputDir: targetKit,
        kind: "brand-kit",
        overwrite: true,
        inputPaths: [srcFile],
        expectedRelativePaths: BRAND_KIT_WITH_ZIP_RELATIVE_PATHS,
        getBrandKitIntegrity: () => ({
          ...seeded.integrity,
          // Deliberate mismatch of worker-reported manifest SHA-256
          expectedWorkerManifestSha256: "f".repeat(64),
        }),
        buildArtifacts: async ({ writeStaged }) => {
          for (const [rel, buf] of seeded.fileBuffers.entries()) {
            writeStaged(rel, buf);
          }
        },
      }),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });

    expect(
      crypto.createHash("sha256").update(fs.readFileSync(path.join(targetKit, "brand-guide.pdf"))).digest("hex"),
    ).toBe(origPdfSha);

    // 2) A07: Synthetic lstat exceeding MAX_KIT_CONTENT_BYTES fails BEFORE opening/reading staged artifact bytes
    const limitDest = path.join(parent, "limit-dest");
    let stagingPdfReadAttempted = false;
    const limitOps: DirectoryPublisherOps = {
      lstatSync: (p) => {
        const s = fs.lstatSync(p);
        if (String(p).includes(".staging.") && String(p).endsWith("brand-guide.pdf")) {
          return Object.assign(Object.create(Object.getPrototypeOf(s)), s, {
            size: MAX_KIT_CONTENT_BYTES + 1,
          });
        }
        return s;
      },
      readFileSync: ((p: fs.PathOrFileDescriptor, opt?: Parameters<typeof fs.readFileSync>[1]) => {
        if (String(p).includes(".staging.") && String(p).endsWith("brand-guide.pdf")) {
          stagingPdfReadAttempted = true;
        }
        return fs.readFileSync(p, opt as never);
      }) as typeof fs.readFileSync,
    };
    await expect(
      publishDirectoryTransaction({
        outputDir: limitDest,
        kind: "brand-kit",
        overwrite: false,
        inputPaths: [srcFile],
        expectedRelativePaths: BRAND_KIT_NO_ZIP_RELATIVE_PATHS,
        ops: limitOps,
        buildArtifacts: async ({ writeStaged }) => {
          for (const [rel, buf] of seeded.fileBuffers.entries()) {
            if (rel !== "brand-kit.zip") writeStaged(rel, buf);
          }
        },
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(stagingPdfReadAttempted).toBe(false);
    expect(fs.existsSync(limitDest)).toBe(false);
  });

  it("A15 / B13 / ZIP-BOMB-01: enforces pre-inflation declared-vs-expected sizes and aborts falsified DEFLATE streams at native decompression boundary", async () => {
    const parent = createTempParent();
    const srcFile = path.join(parent, "logo.png");
    fs.writeFileSync(srcFile, "png");

    // Seed valid Brand Kit whose README.md is 1 byte ("a")
    const oneByteKit = path.join(parent, "bomb-kit");
    const seeded = await seedRecognizedBrandKit(oneByteKit, false);
    const smallReadme = Buffer.from("a", "utf8");
    const manifestObj = JSON.parse(seeded.manifestRaw) as {
      artifacts: Array<{ role: string; path: string; byteSize: number; sha256: string }>;
    };
    const readmeArt = manifestObj.artifacts.find((a) => a.path === "README.md")!;
    readmeArt.byteSize = smallReadme.byteLength;
    readmeArt.sha256 = crypto.createHash("sha256").update(smallReadme).digest("hex");
    const updatedManifestBuf = Buffer.from(JSON.stringify(manifestObj, null, 2) + "\n", "utf8");
    seeded.fileBuffers.set("README.md", smallReadme);
    seeded.fileBuffers.set("brand-kit.json", updatedManifestBuf);
    fs.writeFileSync(path.join(oneByteKit, "README.md"), smallReadme);
    fs.writeFileSync(path.join(oneByteKit, "brand-kit.json"), updatedManifestBuf);

    // 1) Build valid baseline 21-entry ZIP matching exact 1-byte README.md
    const validZip = await buildDeterministicBrandKitZip(
      BRAND_KIT_NO_ZIP_RELATIVE_PATHS.map((rel) => ({
        relativePath: rel,
        content: seeded.fileBuffers.get(rel)!,
      })),
    );
    const digestMap = new Map<string, { byteSize: number; sha256: string }>();
    for (const rel of BRAND_KIT_NO_ZIP_RELATIVE_PATHS) {
      const buf = seeded.fileBuffers.get(rel)!;
      digestMap.set(rel, {
        byteSize: buf.byteLength,
        sha256: crypto.createHash("sha256").update(buf).digest("hex"),
      });
    }
    expect(await verifyBrandKitZipArchive(validZip, digestMap)).toBe(true);

    // 2) Verify reduced budget overrides fail cleanly WITHOUT huge allocations
    expect(
      await verifyBrandKitZipArchive(validZip, digestMap, { maxUncompressedBytes: 256 }),
    ).toBe(false);
    expect(
      inspectPkzipCentralDirectoryBounds(validZip, digestMap, { maxUncompressedBytes: 256 }),
    ).toBeNull();

    // 3) Verify declared vs expected mismatch is caught at preflight BEFORE any decompression
    const mismatchedDigestMap = new Map(digestMap);
    mismatchedDigestMap.set("README.md", {
      byteSize: 16,
      sha256: readmeArt.sha256,
    });
    expect(inspectPkzipCentralDirectoryBounds(validZip, mismatchedDigestMap)).toBeNull();

    // 4) Craft synthetic PKZIP with DEFLATE payload inflating to 65,536 bytes while LFH & CD claim 1 byte!
    const buildSingleOrMultiCustomZip = (
      entries: Array<{ name: string; comp: Buffer; uncompLen: number; crc: number }>,
    ): Buffer => {
      const localParts: Buffer[] = [];
      const cdParts: Buffer[] = [];
      let offset = 0;
      for (const e of entries) {
        const nameBuf = Buffer.from(e.name, "utf8");
        const lfh = Buffer.alloc(30 + nameBuf.byteLength);
        lfh.writeUInt32LE(0x04034b50, 0);
        lfh.writeUInt16LE(20, 4);
        lfh.writeUInt16LE(0, 6); // flags
        lfh.writeUInt16LE(8, 8); // DEFLATE
        lfh.writeUInt32LE(e.crc >>> 0, 14);
        lfh.writeUInt32LE(e.comp.byteLength, 18);
        lfh.writeUInt32LE(e.uncompLen, 22);
        lfh.writeUInt16LE(nameBuf.byteLength, 26);
        nameBuf.copy(lfh, 30);

        const cd = Buffer.alloc(46 + nameBuf.byteLength);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(0, 8);
        cd.writeUInt16LE(8, 10);
        cd.writeUInt32LE(e.crc >>> 0, 16);
        cd.writeUInt32LE(e.comp.byteLength, 20);
        cd.writeUInt32LE(e.uncompLen, 24);
        cd.writeUInt16LE(nameBuf.byteLength, 28);
        cd.writeUInt32LE(offset, 42);
        nameBuf.copy(cd, 46);

        localParts.push(lfh, e.comp);
        cdParts.push(cd);
        offset += lfh.byteLength + e.comp.byteLength;
      }
      const cdBuf = Buffer.concat(cdParts);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(entries.length, 8);
      eocd.writeUInt16LE(entries.length, 10);
      eocd.writeUInt32LE(cdBuf.byteLength, 12);
      eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([...localParts, cdBuf, eocd]);
    };

    const big65k = Buffer.alloc(65_536, 0x41);
    const bigDeflate = zlib.deflateRawSync(big65k);
    const syntheticBombZip = buildSingleOrMultiCustomZip(
      BRAND_KIT_NO_ZIP_RELATIVE_PATHS.map((rel) => {
        if (rel === "README.md") {
          return {
            name: rel,
            comp: bigDeflate,
            uncompLen: 1, // Falsified header matching 1-byte expected disk size!
            crc: createCrc32(smallReadme),
          };
        }
        const raw = seeded.fileBuffers.get(rel)!;
        return {
          name: rel,
          comp: zlib.deflateRawSync(raw),
          uncompLen: raw.byteLength,
          crc: createCrc32(raw),
        };
      }),
    );

    // Fails closed at native zlib decompression boundary (`maxOutputLength: 1`)
    expect(await verifyBrandKitZipArchive(syntheticBombZip, digestMap)).toBe(false);

    // And malformed compressed DEFLATE stream fails closed too
    const corruptCompZip = buildSingleOrMultiCustomZip(
      BRAND_KIT_NO_ZIP_RELATIVE_PATHS.map((rel) => {
        if (rel === "README.md") {
          return {
            name: rel,
            comp: Buffer.from([0xff, 0xff, 0x00, 0x01]),
            uncompLen: 1,
            crc: createCrc32(smallReadme),
          };
        }
        const raw = seeded.fileBuffers.get(rel)!;
        return {
          name: rel,
          comp: zlib.deflateRawSync(raw),
          uncompLen: raw.byteLength,
          crc: createCrc32(raw),
        };
      }),
    );
    expect(await verifyBrandKitZipArchive(corruptCompZip, digestMap)).toBe(false);

    // When written as brand-kit.zip, destructive --overwrite rejects and preserves existing files untouched!
    fs.writeFileSync(path.join(oneByteKit, "brand-kit.zip"), syntheticBombZip);
    await expect(
      classifyOutputDestination(oneByteKit, "brand-kit", true, [srcFile]),
    ).rejects.toThrowError(AppError);
    expect(fs.readFileSync(path.join(oneByteKit, "README.md"), "utf8")).toBe("a");
    expect(Buffer.compare(fs.readFileSync(path.join(oneByteKit, "brand-kit.zip")), syntheticBombZip)).toBe(0);
  }, 20_000);

  it("A17 / B14 / ZIP-INTERPRETATION-01: enforces authoritative restricted ZIP profile, rejects EOCD comment / CD-EOCD gap polyglots, and eliminates secondary decompression", async () => {
    const parent = createTempParent();
    const srcFile = path.join(parent, "logo.png");
    fs.writeFileSync(srcFile, "png");

    // 1) Small 1-entry conflicting parser archive: valid 1-byte "README.txt" primary ZIP + alternate 65,536-byte ZIP inside EOCD comment
    const oneByteBuf = Buffer.from("a", "utf8");
    const smallDigest = new Map([
      [
        "README.txt",
        {
          byteSize: oneByteBuf.byteLength,
          sha256: crypto.createHash("sha256").update(oneByteBuf).digest("hex"),
        },
      ],
    ]);
    const big65k = Buffer.alloc(65_536, 0x42);

    const buildCustomDeflateZip = (
      entries: Array<{ name: string; raw: Buffer }>,
      options?: { baseOffset?: number; eocdComment?: Buffer; cdEocdGap?: Buffer; preCdGap?: Buffer },
    ): Buffer => {
      const baseOffset = options?.baseOffset ?? 0;
      const localParts: Buffer[] = [];
      const cdParts: Buffer[] = [];
      let offset = baseOffset;
      for (const e of entries) {
        const comp = zlib.deflateRawSync(e.raw);
        const crc = createCrc32(e.raw);
        const nameBuf = Buffer.from(e.name, "utf8");
        const lfh = Buffer.alloc(30 + nameBuf.byteLength);
        lfh.writeUInt32LE(0x04034b50, 0);
        lfh.writeUInt16LE(20, 4);
        lfh.writeUInt16LE(8, 8);
        lfh.writeUInt32LE(crc >>> 0, 14);
        lfh.writeUInt32LE(comp.byteLength, 18);
        lfh.writeUInt32LE(e.raw.byteLength, 22);
        lfh.writeUInt16LE(nameBuf.byteLength, 26);
        nameBuf.copy(lfh, 30);

        const cd = Buffer.alloc(46 + nameBuf.byteLength);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(8, 10);
        cd.writeUInt32LE(crc >>> 0, 16);
        cd.writeUInt32LE(comp.byteLength, 20);
        cd.writeUInt32LE(e.raw.byteLength, 24);
        cd.writeUInt16LE(nameBuf.byteLength, 28);
        cd.writeUInt32LE(offset, 42);
        nameBuf.copy(cd, 46);

        localParts.push(lfh, comp);
        cdParts.push(cd);
        offset += lfh.byteLength + comp.byteLength;
      }
      const preCdGap = options?.preCdGap ?? Buffer.alloc(0);
      const cdOffset = offset + preCdGap.byteLength;
      const cdBuf = Buffer.concat(cdParts);
      const cdEocdGap = options?.cdEocdGap ?? Buffer.alloc(0);
      const comment = options?.eocdComment ?? Buffer.alloc(0);
      const eocd = Buffer.alloc(22 + comment.byteLength);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(entries.length, 8);
      eocd.writeUInt16LE(entries.length, 10);
      eocd.writeUInt32LE(cdBuf.byteLength, 12);
      eocd.writeUInt32LE(cdOffset, 16);
      eocd.writeUInt16LE(comment.byteLength, 20);
      comment.copy(eocd, 22);
      return Buffer.concat([...localParts, preCdGap, cdBuf, cdEocdGap, eocd]);
    };

    const primarySmallZip = buildCustomDeflateZip([{ name: "README.txt", raw: oneByteBuf }]);
    expect(await verifyBrandKitZipArchive(primarySmallZip, smallDigest)).toBe(true);

    // Embedded alternate 1-entry 65,536-byte ZIP inside primarySmallZip's EOCD comment
    const embeddedAltZip = buildCustomDeflateZip(
      [{ name: "README.txt", raw: big65k }],
      { baseOffset: primarySmallZip.byteLength },
    );
    expect(embeddedAltZip.byteLength).toBeLessThan(65_535);
    const smallPolyglot = buildCustomDeflateZip([{ name: "README.txt", raw: oneByteBuf }], {
      eocdComment: embeddedAltZip,
    });

    // Demonstrate locked JSZip picks the alternate 65,536-byte interpretation when unchecked, while authoritative verifier rejects!
    const JSZipMod = await import("jszip");
    const JSZipCtor = (JSZipMod.default ?? JSZipMod) as unknown as typeof JSZipMod.default;
    const jszipLoadedSmall = await JSZipCtor.loadAsync(smallPolyglot, { checkCRC32: true });
    expect((await jszipLoadedSmall.file("README.txt")!.async("nodebuffer")).byteLength).toBe(65_536);

    expect(inspectPkzipCentralDirectoryBounds(smallPolyglot, smallDigest)).toBeNull();
    expect(await verifyBrandKitZipArchive(smallPolyglot, smallDigest)).toBe(false);

    // 2) Reject non-contiguous gaps between LFH/payload & CD or CD & EOCD even when commentLen === 0
    const cdEocdGapZip = buildCustomDeflateZip([{ name: "README.txt", raw: oneByteBuf }], {
      cdEocdGap: Buffer.from("gap-before-eocd"),
    });
    const preCdGapZip = buildCustomDeflateZip([{ name: "README.txt", raw: oneByteBuf }], {
      preCdGap: Buffer.from("gap-before-cd"),
    });
    expect(inspectPkzipCentralDirectoryBounds(cdEocdGapZip, smallDigest)).toBeNull();
    expect(await verifyBrandKitZipArchive(cdEocdGapZip, smallDigest)).toBe(false);
    expect(inspectPkzipCentralDirectoryBounds(preCdGapZip, smallDigest)).toBeNull();
    expect(await verifyBrandKitZipArchive(preCdGapZip, smallDigest)).toBe(false);

    // 3) Full 21-entry Brand Kit polyglot previous-kit test (matches B14 reproduction on 21-entry inventory)
    const kitDir = path.join(parent, "polyglot-kit");
    const seeded = await seedRecognizedBrandKit(kitDir, false);
    const fullEntries = BRAND_KIT_NO_ZIP_RELATIVE_PATHS.map((rel) => ({
      relativePath: rel,
      content: seeded.fileBuffers.get(rel)!,
    }));
    const fullDigestMap = new Map<string, { byteSize: number; sha256: string }>();
    for (const e of fullEntries) {
      fullDigestMap.set(e.relativePath, {
        byteSize: e.content.byteLength,
        sha256: crypto.createHash("sha256").update(e.content).digest("hex"),
      });
    }
    const validFullZip = await buildDeterministicBrandKitZip(fullEntries);
    expect(await verifyBrandKitZipArchive(validFullZip, fullDigestMap)).toBe(true);

    // Reuse 20 original LFH payloads in validFullZip, placing only alternate 65,536-byte README.md + alternate CD + EOCD in EOCD comment (<4 KiB)
    const primEocdOff = validFullZip.byteLength - 22;
    const primEntries = validFullZip.readUInt16LE(primEocdOff + 10);
    let primCursor = validFullZip.readUInt32LE(primEocdOff + 16);
    const altCdParts: Buffer[] = [];
    const altReadmeComp = zlib.deflateRawSync(big65k);
    const altReadmeCrc = createCrc32(big65k);
    const altReadmeName = Buffer.from("README.md", "utf8");
    const altReadmeLfh = Buffer.alloc(30 + altReadmeName.byteLength);
    altReadmeLfh.writeUInt32LE(0x04034b50, 0);
    altReadmeLfh.writeUInt16LE(20, 4);
    altReadmeLfh.writeUInt16LE(8, 8);
    altReadmeLfh.writeUInt32LE(altReadmeCrc >>> 0, 14);
    altReadmeLfh.writeUInt32LE(altReadmeComp.byteLength, 18);
    altReadmeLfh.writeUInt32LE(big65k.byteLength, 22);
    altReadmeLfh.writeUInt16LE(altReadmeName.byteLength, 26);
    altReadmeName.copy(altReadmeLfh, 30);

    for (let i = 0; i < primEntries; i++) {
      const nl = validFullZip.readUInt16LE(primCursor + 28);
      const el = validFullZip.readUInt16LE(primCursor + 30);
      const cl = validFullZip.readUInt16LE(primCursor + 32);
      const total = 46 + nl + el + cl;
      const entryName = validFullZip.subarray(primCursor + 46, primCursor + 46 + nl).toString("utf8");
      if (entryName === "README.md") {
        const altCd = Buffer.alloc(46 + altReadmeName.byteLength);
        altCd.writeUInt32LE(0x02014b50, 0);
        altCd.writeUInt16LE(20, 4);
        altCd.writeUInt16LE(20, 6);
        altCd.writeUInt16LE(8, 10);
        altCd.writeUInt32LE(altReadmeCrc >>> 0, 16);
        altCd.writeUInt32LE(altReadmeComp.byteLength, 20);
        altCd.writeUInt32LE(big65k.byteLength, 24);
        altCd.writeUInt16LE(altReadmeName.byteLength, 28);
        altCd.writeUInt32LE(validFullZip.byteLength, 42);
        altReadmeName.copy(altCd, 46);
        altCdParts.push(altCd);
      } else {
        altCdParts.push(Buffer.from(validFullZip.subarray(primCursor, primCursor + total)));
      }
      primCursor += total;
    }
    const altFullCd = Buffer.concat(altCdParts);
    const altCdOff = validFullZip.byteLength + altReadmeLfh.byteLength + altReadmeComp.byteLength;
    const altFullEocd = Buffer.alloc(22);
    altFullEocd.writeUInt32LE(0x06054b50, 0);
    altFullEocd.writeUInt16LE(primEntries, 8);
    altFullEocd.writeUInt16LE(primEntries, 10);
    altFullEocd.writeUInt32LE(altFullCd.byteLength, 12);
    altFullEocd.writeUInt32LE(altCdOff, 16);
    const commentPayload = Buffer.concat([altReadmeLfh, altReadmeComp, altFullCd, altFullEocd]);
    expect(commentPayload.byteLength).toBeLessThan(65_535);

    const fullPolyglot = Buffer.concat([Buffer.from(validFullZip), commentPayload]);
    fullPolyglot.writeUInt16LE(commentPayload.byteLength, validFullZip.byteLength - 2);

    // Locked JSZip sees alternate 65,536-byte README.md; authoritative verifier rejects & --overwrite leaves target files intact!
    const jszipFull = await JSZipCtor.loadAsync(fullPolyglot, { checkCRC32: true });
    expect((await jszipFull.file("README.md")!.async("nodebuffer")).byteLength).toBe(65_536);

    expect(inspectPkzipCentralDirectoryBounds(fullPolyglot, fullDigestMap)).toBeNull();
    expect(await verifyBrandKitZipArchive(fullPolyglot, fullDigestMap)).toBe(false);

    const origReadme = fs.readFileSync(path.join(kitDir, "README.md"));
    fs.writeFileSync(path.join(kitDir, "brand-kit.zip"), fullPolyglot);
    await expect(
      classifyOutputDestination(kitDir, "brand-kit", true, [srcFile]),
    ).rejects.toThrowError(AppError);
    expect(Buffer.compare(fs.readFileSync(path.join(kitDir, "README.md")), origReadme)).toBe(0);
    expect(Buffer.compare(fs.readFileSync(path.join(kitDir, "brand-kit.zip")), fullPolyglot)).toBe(0);
  }, 20_000);
});
