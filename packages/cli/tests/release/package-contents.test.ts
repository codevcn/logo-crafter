import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await new Promise((r) => setTimeout(r, 20));
});

describe("TASK-006 Package Contents, Baseline Preservation & Determinism", () => {
  it("RELEASE-BASELINE-01: preserves immutable lockfile, historical live artifacts, 9 direct CLI deps, cli-contract.md, and 10 Skill core files", () => {
    const baselines: Array<[string, number, string]> = [
      ["pnpm-lock.yaml", 57018, "0e27055df5479c9f38a5a525e6067b090a8933fa852593006d1c5089a731ef8f"],
      ["poc/.out/cloudflare/cloudflare-ledger.json", 1444, "2ba7204494874ab2383cf3e5d17b9b484881ac133571634a455f83d9b0729d82"],
      ["packages/cli/.live-out/live-e2e-report.json", 3274, "2758295aa681a0c8f69a7195f02fe28461330de02511904819146a3462945f85"],
      ["packages/cli/.live-out/live02-icon-1024.png", 277287, "0b16349a94430e5d182ff438007852287107b41f9f8713f63a25a2747c8f0580"],
      ["packages/cli/.live-out/live05-edit-single.png", 263400, "a3e72a5d7f027ae31e7f619522c9d47002b67edeb1c8256d6fe30407da03d4e4"],
    ];
    for (const [rel, expectedSize, expectedSha] of baselines) {
      const full = path.join(repoRoot, ...rel.split("/"));
      const buf = fs.readFileSync(full);
      expect(buf.length).toBe(expectedSize);
      expect(crypto.createHash("sha256").update(buf).digest("hex")).toBe(expectedSha);
    }

    const cliPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "packages", "cli", "package.json"), "utf8"));
    expect(Object.keys(cliPkg.dependencies).sort()).toEqual([
      "@neplex/vectorizer",
      "@pdf-lib/fontkit",
      "commander",
      "imagetracerjs",
      "jszip",
      "pdf-lib",
      "saxes",
      "sharp",
      "zod",
    ]);
    expect(cliPkg.files).toEqual([
      "dist",
      "assets/fonts",
      "README.md",
      "LICENSE",
      "THIRD-PARTY-NOTICES.md",
    ]);

    const skillFiles: string[] = [];
    const skillDir = path.join(repoRoot, "skills", "logo-crafter");
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else skillFiles.push(path.relative(skillDir, p).replace(/\\/g, "/"));
      }
    };
    walk(skillDir);
    expect(skillFiles.sort()).toEqual([
      "SKILL.md",
      "assets/design-brief-template.md",
      "assets/tokens-usage.css",
      "assets/web-head-snippet.html",
      "references/cli-workflows.md",
      "references/context-discovery.md",
      "references/design-principles.md",
      "references/integration-guides.md",
      "references/prompt-engineering.md",
      "scripts/check-tool.mjs",
    ]);
  });

  it("PACK-CLI-01, PACK-SKILL-01 & PACK-SEC-01: validates exact CLI tarball, standalone Skill ZIP, clean archive extraction, and secret scans", async () => {
    const tmpOut = makeTempDir("lc-pack-out-");
    const buildMod = (await import(pathToFileURL(path.join(repoRoot, "scripts", "build-release.mjs")).href)) as {
      buildReleaseArtifacts: (opts?: Record<string, unknown>) => Promise<{
        cliTarball: { path: string; bytes: number; sha256: string; entryCount: number };
        skillArchive: { path: string; bytes: number; sha256: string; entryCount: number };
      }>;
    };
    const verifyMod = (await import(pathToFileURL(path.join(repoRoot, "scripts", "verify-release.mjs")).href)) as {
      verifyReleaseArtifacts: (opts?: Record<string, unknown>) => Promise<{
        ok: boolean;
        mode: string;
        releaseReady: boolean;
        checksumCount: number;
      }>;
      readTarGzEntries: (buf: Buffer, limits?: Record<string, unknown>) => Array<{ path: string; typeFlag: string; size: number; data: Buffer }>;
    };
    const secMod = (await import(pathToFileURL(path.join(repoRoot, "scripts", "check-secrets.mjs")).href)) as {
      scanDirectorySecrets: (root: string) => { scannedFiles: number; findings: Array<{ file: string; issue: string }> };
    };

    const res = await buildMod.buildReleaseArtifacts({ outDir: tmpOut, cleanBuild: false });
    expect(res.cliTarball.entryCount).toBeGreaterThanOrEqual(90);
    expect(res.skillArchive.entryCount).toBe(13);

    const verifyRes = await verifyMod.verifyReleaseArtifacts({ releaseDir: tmpOut, mode: "stage-build" });
    expect(verifyRes.ok).toBe(true);
    expect(verifyRes.mode).toBe("stage-build");
    expect(verifyRes.releaseReady).toBe(false);

    // Extract CLI tarball and run bounded heuristic secret scanner over extracted tree
    const extCliDir = makeTempDir("lc-ext-cli-");
    const entries = verifyMod.readTarGzEntries(fs.readFileSync(res.cliTarball.path));
    const relPaths: string[] = [];
    for (const entry of entries) {
      expect(["0", "5"]).toContain(entry.typeFlag);
      if (entry.typeFlag === "5") continue;
      expect(entry.path.startsWith("package/")).toBe(true);
      const rel = entry.path.slice("package/".length);
      relPaths.push(rel);
      const out = path.join(extCliDir, ...rel.split("/"));
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, entry.data);
    }
    expect(relPaths).toContain("package.json");
    expect(relPaths).toContain("README.md");
    expect(relPaths).toContain("LICENSE");
    expect(relPaths).toContain("THIRD-PARTY-NOTICES.md");
    expect(relPaths).toContain("assets/fonts/NotoSans-Regular.ttf");
    expect(relPaths).toContain("assets/fonts/NotoSans-Bold.ttf");
    expect(relPaths).toContain("assets/fonts/OFL.txt");
    expect(relPaths).toContain("dist/index.js");
    expect(relPaths.some((p) => p.startsWith("src/") || p.startsWith("tests/") || p.includes("live-out"))).toBe(false);
    expect(fs.readFileSync(path.join(extCliDir, "LICENSE"), "utf8")).toContain("Copyright (c) 2026 Logo Crafter Contributors");

    // Rename extracted dist/ so check-secrets traverses compiled runtime JS files too (SKIP_DIRS skips dirs named "dist")
    fs.renameSync(path.join(extCliDir, "dist"), path.join(extCliDir, "packed-dist"));
    const cliSec = secMod.scanDirectorySecrets(extCliDir);
    expect(cliSec.findings).toEqual([]);
    expect(cliSec.scannedFiles).toBeGreaterThan(20);

    // Extract Skill ZIP and verify byte-identical 10 core files + 3 legal/readme files + 0 secret findings
    const extSkillDir = makeTempDir("lc-ext-skill-");
    const zip = await JSZip.loadAsync(fs.readFileSync(res.skillArchive.path));
    const zipNames = Object.keys(zip.files).filter((n) => !zip.files[n]!.dir).sort();
    expect(zipNames).toEqual([
      "LICENSE",
      "README.md",
      "THIRD-PARTY-NOTICES.md",
      "logo-crafter/SKILL.md",
      "logo-crafter/assets/design-brief-template.md",
      "logo-crafter/assets/tokens-usage.css",
      "logo-crafter/assets/web-head-snippet.html",
      "logo-crafter/references/cli-workflows.md",
      "logo-crafter/references/context-discovery.md",
      "logo-crafter/references/design-principles.md",
      "logo-crafter/references/integration-guides.md",
      "logo-crafter/references/prompt-engineering.md",
      "logo-crafter/scripts/check-tool.mjs",
    ]);
    for (const name of zipNames) {
      const data = await zip.files[name]!.async("nodebuffer");
      const out = path.join(extSkillDir, ...name.split("/"));
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, data);
    }
    expect(sha256File(path.join(extSkillDir, "LICENSE"))).toBe(sha256File(path.join(repoRoot, "LICENSE")));
    const skillSec = secMod.scanDirectorySecrets(extSkillDir);
    expect(skillSec.findings).toEqual([]);
    // 10 files matched by TEXT_EXTS (.md and .mjs); LICENSE, .css, and .html are additionally verified directly
    expect(skillSec.scannedFiles).toBe(10);
    for (const extraRel of ["LICENSE", "logo-crafter/assets/tokens-usage.css", "logo-crafter/assets/web-head-snippet.html"]) {
      const content = fs.readFileSync(path.join(extSkillDir, ...extraRel.split("/")), "utf8");
      expect(content).not.toMatch(/PRIVATE KEY|CLOUDFLARE_API_TOKEN\s*=/);
    }
  }, 45_000);

  it("PACK-DET-01: repeated clean builds on the same toolchain yield bit-identical tarball and Skill ZIP SHA-256 digests", async () => {
    const buildMod = (await import(pathToFileURL(path.join(repoRoot, "scripts", "build-release.mjs")).href)) as {
      buildReleaseArtifacts: (opts?: Record<string, unknown>) => Promise<{
        cliTarball: { sha256: string; bytes: number };
        skillArchive: { sha256: string; bytes: number };
      }>;
    };
    const out1 = makeTempDir("lc-det-1-");
    const out2 = makeTempDir("lc-det-2-");

    const r1 = await buildMod.buildReleaseArtifacts({ outDir: out1, cleanBuild: true });
    await new Promise((r) => setTimeout(r, 1100));
    const r2 = await buildMod.buildReleaseArtifacts({ outDir: out2, cleanBuild: true });

    expect(r1.cliTarball.sha256).toBe(r2.cliTarball.sha256);
    expect(r1.cliTarball.bytes).toBe(r2.cliTarball.bytes);
    expect(r1.skillArchive.sha256).toBe(r2.skillArchive.sha256);
    expect(r1.skillArchive.bytes).toBe(r2.skillArchive.bytes);
  }, 60_000);

  it("PACK-VERIFIER-SEC-01: final verification enforces 9/9 checksums, exact Skill inventory, safe paths, and bounded tar/ZIP parsing", async () => {
    const zlib = await import("node:zlib");
    const buildMod = (await import(pathToFileURL(path.join(repoRoot, "scripts", "build-release.mjs")).href)) as {
      buildReleaseArtifacts: (opts?: Record<string, unknown>) => Promise<{
        cliTarball: { path: string; bytes: number; sha256: string };
        skillArchive: { path: string; bytes: number; sha256: string };
        manifestPath: string;
      }>;
      finalizeReleaseManifest: (opts?: Record<string, unknown>) => { checksumCount: number; tgzSha: string; zipSha: string };
    };
    const verifyMod = (await import(pathToFileURL(path.join(repoRoot, "scripts", "verify-release.mjs")).href)) as {
      verifyReleaseArtifacts: (opts?: Record<string, unknown>) => Promise<{
        ok: boolean;
        releaseReady: boolean;
        checksumCount: number;
      }>;
      readTarGzEntries: (buf: Buffer, limits?: Record<string, unknown>) => Array<unknown>;
      readAndVerifyRestrictedSkillZip: (buf: Buffer, limits?: Record<string, unknown>) => Array<unknown>;
    };

    const finalDir = makeTempDir("lc-ver-final-");
    const built = await buildMod.buildReleaseArtifacts({ outDir: finalDir, cleanBuild: false });
    const licDir = path.join(finalDir, "licenses");
    const dummyProdRaw = fs.readFileSync(
      path.join(licDir, fs.readdirSync(licDir).find((f) => f.startsWith("production-dependencies-"))!),
      "utf8",
    );
    const dummyBase = JSON.parse(dummyProdRaw);
    fs.writeFileSync(
      path.join(licDir, "production-dependencies-windows.json"),
      JSON.stringify({ ...dummyBase, platform: "windows", mode: "monorepo-prod" }, null, 2) + "\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(licDir, "production-dependencies-linux.json"),
      JSON.stringify({ ...dummyBase, platform: "linux", mode: "monorepo-prod" }, null, 2) + "\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(licDir, "consumer-dependencies-windows.json"),
      JSON.stringify({ ...dummyBase, platform: "windows", mode: "clean-npm-consumer" }, null, 2) + "\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(licDir, "consumer-dependencies-linux.json"),
      JSON.stringify({ ...dummyBase, platform: "linux", mode: "clean-npm-consumer" }, null, 2) + "\n",
      "utf8",
    );
    const tgzSri = `sha512-${crypto.createHash("sha512").update(fs.readFileSync(built.cliTarball.path)).digest("base64")}`;
    const lockBody = JSON.stringify({
      name: "logo-crafter-clean-consumer",
      version: "1.0.0",
      lockfileVersion: 3,
      requires: true,
      packages: {
        "": { dependencies: { "@logo-crafter/cli": "file:logo-crafter-cli-0.1.0.tgz" } },
        "node_modules/@logo-crafter/cli": {
          version: "0.1.0",
          resolved: "file:logo-crafter-cli-0.1.0.tgz",
          integrity: tgzSri,
        },
      },
    });
    fs.writeFileSync(path.join(licDir, "consumer-package-lock-windows.json"), lockBody, "utf8");
    fs.writeFileSync(path.join(licDir, "consumer-package-lock-linux.json"), lockBody, "utf8");

    buildMod.finalizeReleaseManifest({
      releaseDir: finalDir,
      outcomes: {
        canonicalCliSha256: built.cliTarball.sha256,
        canonicalCliSriSha512: tgzSri,
        canonicalSkillSha256: built.skillArchive.sha256,
        windows: { passed: true, consumerLockfileTarballSri: tgzSri },
        linux: { passed: true, consumerLockfileTarballSri: tgzSri },
        crossOsNormalizedEquivalence: { ok: true, matchingEntries: 109 },
      },
    });

    // 1. Positive control: complete final release verifies cleanly
    const okFinal = await verifyMod.verifyReleaseArtifacts({ releaseDir: finalDir, mode: "final" });
    expect(okFinal.ok).toBe(true);
    expect(okFinal.releaseReady).toBe(true);
    expect(okFinal.checksumCount).toBe(9);

    const copyDir = (src: string, dst: string) => {
      fs.mkdirSync(dst, { recursive: true });
      for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name);
        const d = path.join(dst, e.name);
        if (e.isDirectory()) copyDir(s, d);
        else fs.copyFileSync(s, d);
      }
    };

    // 2. Empty SHA256SUMS.txt rejects
    const dEmpty = makeTempDir("lc-ver-empty-");
    copyDir(finalDir, dEmpty);
    fs.writeFileSync(path.join(dEmpty, "SHA256SUMS.txt"), "", "utf8");
    await expect(verifyMod.verifyReleaseArtifacts({ releaseDir: dEmpty, mode: "final" })).rejects.toThrow(/empty/i);

    // 3. Missing checksum entry (8/9) & duplicate entry reject
    const origSumsLines = fs.readFileSync(path.join(finalDir, "SHA256SUMS.txt"), "utf8").trim().split(/\r?\n/);
    const dMissing = makeTempDir("lc-ver-miss-");
    copyDir(finalDir, dMissing);
    fs.writeFileSync(path.join(dMissing, "SHA256SUMS.txt"), origSumsLines.slice(0, 8).join("\n") + "\n", "utf8");
    await expect(verifyMod.verifyReleaseArtifacts({ releaseDir: dMissing, mode: "final" })).rejects.toThrow(/mismatch/i);

    const dDup = makeTempDir("lc-ver-dup-");
    copyDir(finalDir, dDup);
    fs.writeFileSync(path.join(dDup, "SHA256SUMS.txt"), [...origSumsLines, origSumsLines[0]!].join("\n") + "\n", "utf8");
    await expect(verifyMod.verifyReleaseArtifacts({ releaseDir: dDup, mode: "final" })).rejects.toThrow(/duplicate/i);

    // 4. Unsafe traversal path in SHA256SUMS.txt rejects
    const dTrav = makeTempDir("lc-ver-trav-");
    copyDir(finalDir, dTrav);
    const badTravLines = origSumsLines.map((line) =>
      line.includes("licenses/consumer-dependencies-linux.json")
        ? line.replace("licenses/consumer-dependencies-linux.json", "../consumer-dependencies-linux.json")
        : line,
    );
    fs.writeFileSync(path.join(dTrav, "SHA256SUMS.txt"), badTravLines.join("\n") + "\n", "utf8");
    await expect(verifyMod.verifyReleaseArtifacts({ releaseDir: dTrav, mode: "final" })).rejects.toThrow(/unsafe|traversal/i);

    // 5. Invalid Skill ZIP (13 entries replacing LICENSE with unrelated.txt, manifest synced) rejects
    const dBadZip = makeTempDir("lc-ver-badzip-");
    copyDir(finalDir, dBadZip);
    const fakeZip = new JSZip();
    const validZip = await JSZip.loadAsync(fs.readFileSync(path.join(dBadZip, "logo-crafter-skill-0.1.0.zip")));
    const badEntriesMeta: Array<{ path: string; bytes: number; sha256: string }> = [];
    for (const [n, obj] of Object.entries(validZip.files)) {
      if (obj.dir) continue;
      const targetName = n === "LICENSE" ? "unrelated.txt" : n;
      const buf = targetName === "unrelated.txt" ? Buffer.from("unrelated\n") : await obj.async("nodebuffer");
      fakeZip.file(targetName, buf, { compression: "DEFLATE", date: new Date("2026-12-10T00:00:00.000Z"), createFolders: false });
      badEntriesMeta.push({ path: targetName, bytes: buf.length, sha256: crypto.createHash("sha256").update(buf).digest("hex") });
    }
    const fakeZipBuf = await fakeZip.generateAsync({ type: "nodebuffer", platform: "UNIX", compression: "DEFLATE" });
    const fakeZipPath = path.join(dBadZip, "logo-crafter-skill-0.1.0.zip");
    fs.writeFileSync(fakeZipPath, fakeZipBuf);
    const man = JSON.parse(fs.readFileSync(path.join(dBadZip, "release-manifest.json"), "utf8"));
    const fakeZipSha = crypto.createHash("sha256").update(fakeZipBuf).digest("hex");
    man.artifacts.skillArchive = {
      filename: "logo-crafter-skill-0.1.0.zip",
      bytes: fakeZipBuf.length,
      sha256: fakeZipSha,
      entryCount: 13,
      entries: badEntriesMeta,
    };
    man.verificationOutcomes.canonicalSkillSha256 = fakeZipSha;
    fs.writeFileSync(path.join(dBadZip, "release-manifest.json"), JSON.stringify(man, null, 2) + "\n", "utf8");
    const newSums = fs.readdirSync(path.join(dBadZip, "licenses")).sort().map((f) => `licenses/${f}`);
    const allTargets = ["logo-crafter-cli-0.1.0.tgz", "logo-crafter-skill-0.1.0.zip", "release-manifest.json", ...newSums];
    fs.writeFileSync(
      path.join(dBadZip, "SHA256SUMS.txt"),
      allTargets.map((r) => `${sha256File(path.join(dBadZip, ...r.split("/")))}  ${r}`).join("\n") + "\n",
      "utf8",
    );
    await expect(verifyMod.verifyReleaseArtifacts({ releaseDir: dBadZip, mode: "final" })).rejects.toThrow(/inventory mismatch/i);

    // 6. Raw ZIP trailing garbage & tar decompression / bad header / symlink negative controls
    const trailingZip = Buffer.concat([fs.readFileSync(built.skillArchive.path), Buffer.from("JUNK")]);
    expect(() => verifyMod.readAndVerifyRestrictedSkillZip(trailingZip)).toThrow(/EOCD|trailing/i);

    expect(() => verifyMod.readTarGzEntries(fs.readFileSync(built.cliTarball.path), { maxDecompressedBytes: 1024 })).toThrow();
    const tinyTar = Buffer.alloc(1536, 0);
    tinyTar.write("package/foo.txt", 0, "utf8");
    tinyTar[156] = "2".charCodeAt(0); // symlink typeflag, wrong checksum
    expect(() => verifyMod.readTarGzEntries(zlib.gzipSync(tinyTar))).toThrow(/checksum|unsupported|forbidden|format/i);

    // 7. B07/A08 negative controls: PAX 'g' / 'x' path-override ambiguity rejection & strict ZIP LFH-vs-CD checks
    const buildUstarHeader = (entryPath: string, size: number, typeChar: string) => {
      const h = Buffer.alloc(512, 0);
      h.write(entryPath, 0, "utf8");
      h.write("0000644\0", 100, "utf8");
      h.write("0000000\0", 108, "utf8");
      h.write("0000000\0", 116, "utf8");
      h.write(size.toString(8).padStart(11, "0") + "\0", 124, "utf8");
      h.write("00000000000\0", 136, "utf8");
      h.fill(0x20, 148, 156);
      h[156] = typeChar.charCodeAt(0);
      h.write("ustar\0", 257, "utf8");
      h.write("00", 263, "utf8");
      let sum = 0;
      for (let i = 0; i < 512; i++) sum += h[i]!;
      h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "utf8");
      return h;
    };
    const buildPaxGArchive = (typeChar: string) => {
      const paxPayload = Buffer.from("27 path=package/unexpected.txt\n", "utf8");
      const paxPad = Buffer.alloc(512, 0);
      paxPayload.copy(paxPad, 0);
      const paxHdr = buildUstarHeader("pax_global_header", paxPayload.length, typeChar);
      const body = Buffer.from("ok\n", "utf8");
      const bodyPad = Buffer.alloc(512, 0);
      body.copy(bodyPad, 0);
      const regHdr = buildUstarHeader("package/README.md", body.length, "0");
      return zlib.gzipSync(Buffer.concat([paxHdr, paxPad, regHdr, bodyPad, Buffer.alloc(1024, 0)]));
    };
    expect(() => verifyMod.readTarGzEntries(buildPaxGArchive("g"))).toThrow(/PAX|forbidden|unsupported/i);
    expect(() => verifyMod.readTarGzEntries(buildPaxGArchive("x"))).toThrow(/PAX|forbidden|unsupported/i);

    const origSkillBuf = fs.readFileSync(built.skillArchive.path);
    const badLfhFlags = Buffer.from(origSkillBuf);
    badLfhFlags.writeUInt16LE(0x0001, 6); // Mismatched encrypted flag in first LFH vs CD
    expect(() => verifyMod.readAndVerifyRestrictedSkillZip(badLfhFlags)).toThrow(/Local-vs-Central|mismatch/i);

    const badLfhCrc = Buffer.from(origSkillBuf);
    badLfhCrc.writeUInt32LE((badLfhCrc.readUInt32LE(14) ^ 0x1) >>> 0, 14);
    expect(() => verifyMod.readAndVerifyRestrictedSkillZip(badLfhCrc)).toThrow(/Local-vs-Central|mismatch/i);

    const badLfhSize = Buffer.from(origSkillBuf);
    badLfhSize.writeUInt32LE((badLfhSize.readUInt32LE(22) + 1) >>> 0, 22);
    expect(() => verifyMod.readAndVerifyRestrictedSkillZip(badLfhSize)).toThrow(/Local-vs-Central|mismatch/i);

    const nonUstar = Buffer.concat([buildUstarHeader("package/README.md", 3, "0"), Buffer.alloc(512, 0), Buffer.alloc(1024, 0)]);
    nonUstar.write("ok\n", 512, "utf8");
    nonUstar.write("ustar ", 257, "utf8");
    // Fix checksum after changing magic
    nonUstar.fill(0x20, 148, 156);
    let uSum = 0;
    for (let i = 0; i < 512; i++) uSum += nonUstar[i]!;
    nonUstar.write(uSum.toString(8).padStart(6, "0") + "\0 ", 148, "utf8");
    expect(() => verifyMod.readTarGzEntries(zlib.gzipSync(nonUstar))).toThrow(/format|profile|magic/i);

    // 8. B08/A09 negative controls: mutated consumer lockfile SRI (even with updated SHA256SUMS) & forged mutual SRI reject
    const dBadLock = makeTempDir("lc-ver-badlock-");
    copyDir(finalDir, dBadLock);
    const linuxLockPath = path.join(dBadLock, "licenses", "consumer-package-lock-linux.json");
    const mutatedLock = JSON.parse(fs.readFileSync(linuxLockPath, "utf8"));
    mutatedLock.packages["node_modules/@logo-crafter/cli"].integrity = "sha512-invalid";
    fs.writeFileSync(linuxLockPath, JSON.stringify(mutatedLock, null, 2) + "\n", "utf8");
    const recomputeSums = (dirPath: string) => {
      const targets = [
        "logo-crafter-cli-0.1.0.tgz",
        "logo-crafter-skill-0.1.0.zip",
        "release-manifest.json",
        ...fs.readdirSync(path.join(dirPath, "licenses")).sort().map((f) => `licenses/${f}`),
      ];
      fs.writeFileSync(
        path.join(dirPath, "SHA256SUMS.txt"),
        targets.map((r) => `${sha256File(path.join(dirPath, ...r.split("/")))}  ${r}`).join("\n") + "\n",
        "utf8",
      );
    };
    recomputeSums(dBadLock);
    await expect(verifyMod.verifyReleaseArtifacts({ releaseDir: dBadLock, mode: "final" })).rejects.toThrow(/integrity mismatch/i);

    const dMutualFakeSri = makeTempDir("lc-ver-fakesri-");
    copyDir(finalDir, dMutualFakeSri);
    const fakeValidShapeSri = `sha512-${Buffer.alloc(64, 0x41).toString("base64")}`;
    const manFake = JSON.parse(fs.readFileSync(path.join(dMutualFakeSri, "release-manifest.json"), "utf8"));
    manFake.artifacts.cliTarball.sriSha512 = fakeValidShapeSri;
    manFake.verificationOutcomes.canonicalCliSriSha512 = fakeValidShapeSri;
    manFake.verificationOutcomes.windows.consumerLockfileTarballSri = fakeValidShapeSri;
    manFake.verificationOutcomes.linux.consumerLockfileTarballSri = fakeValidShapeSri;
    fs.writeFileSync(path.join(dMutualFakeSri, "release-manifest.json"), JSON.stringify(manFake, null, 2) + "\n", "utf8");
    for (const lf of ["consumer-package-lock-windows.json", "consumer-package-lock-linux.json"]) {
      const lp = path.join(dMutualFakeSri, "licenses", lf);
      const lObj = JSON.parse(fs.readFileSync(lp, "utf8"));
      lObj.packages["node_modules/@logo-crafter/cli"].integrity = fakeValidShapeSri;
      fs.writeFileSync(lp, JSON.stringify(lObj, null, 2) + "\n", "utf8");
    }
    recomputeSums(dMutualFakeSri);
    await expect(verifyMod.verifyReleaseArtifacts({ releaseDir: dMutualFakeSri, mode: "final" })).rejects.toThrow(/sriSha512 mismatch/i);

    // 9. B10/A12 negative controls: normal stage-build rejects malformed/non-JSON production audit and mismatched consumer lockfile SRI
    const dStageBadAudit = makeTempDir("lc-ver-stagebadaudit-");
    const stageBuilt = await buildMod.buildReleaseArtifacts({ outDir: dStageBadAudit, cleanBuild: false });
    expect((await verifyMod.verifyReleaseArtifacts({ releaseDir: dStageBadAudit, mode: "stage-build" })).ok).toBe(true);
    const stageLicFile = fs.readdirSync(path.join(dStageBadAudit, "licenses")).find((f) => f.startsWith("production-dependencies-"))!;
    const stageLicPath = path.join(dStageBadAudit, "licenses", stageLicFile);
    fs.writeFileSync(stageLicPath, "ordinary non-JSON text replacing audit report\n", "utf8");
    const stageSumsTargets = [
      "logo-crafter-cli-0.1.0.tgz",
      "logo-crafter-skill-0.1.0.zip",
      "release-manifest.json",
      `licenses/${stageLicFile}`,
    ];
    fs.writeFileSync(
      path.join(dStageBadAudit, "SHA256SUMS.txt"),
      stageSumsTargets.map((r) => `${sha256File(path.join(dStageBadAudit, ...r.split("/")))}  ${r}`).join("\n") + "\n",
      "utf8",
    );
    await expect(verifyMod.verifyReleaseArtifacts({ releaseDir: dStageBadAudit, mode: "stage-build" })).rejects.toThrow(/JSON|Unexpected token/i);

    const dStageBadLock = makeTempDir("lc-ver-stagebadlock-");
    await buildMod.buildReleaseArtifacts({ outDir: dStageBadLock, cleanBuild: false });
    const stageBadLockRel = "licenses/consumer-package-lock-linux.json";
    fs.writeFileSync(
      path.join(dStageBadLock, ...stageBadLockRel.split("/")),
      JSON.stringify({
        name: "bad",
        version: "1.0.0",
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { "@logo-crafter/cli": "file:logo-crafter-cli-0.1.0.tgz" } },
          "node_modules/@logo-crafter/cli": {
            version: "0.1.0",
            resolved: "file:logo-crafter-cli-0.1.0.tgz",
            integrity: "sha512-invalid",
          },
        },
      }),
      "utf8",
    );
    const stageLockTargets = [
      "logo-crafter-cli-0.1.0.tgz",
      "logo-crafter-skill-0.1.0.zip",
      "release-manifest.json",
      ...fs.readdirSync(path.join(dStageBadLock, "licenses")).sort().map((f) => `licenses/${f}`),
    ];
    fs.writeFileSync(
      path.join(dStageBadLock, "SHA256SUMS.txt"),
      stageLockTargets.map((r) => `${sha256File(path.join(dStageBadLock, ...r.split("/")))}  ${r}`).join("\n") + "\n",
      "utf8",
    );
    await expect(verifyMod.verifyReleaseArtifacts({ releaseDir: dStageBadLock, mode: "stage-build" })).rejects.toThrow(/integrity mismatch/i);
    expect(fs.existsSync(stageBuilt.manifestPath)).toBe(true);
  }, 45_000);
});
