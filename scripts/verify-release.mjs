#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

export const RELEASE_LIMITS = Object.freeze({
  maxManifestBytes: 512 * 1024,
  maxSumsBytes: 64 * 1024,
  maxJsonArtifactBytes: 2 * 1024 * 1024,
  maxCliTgzBytes: 4 * 1024 * 1024,
  maxCliTarDecompressedBytes: 16 * 1024 * 1024,
  maxCliEntryCount: 256,
  maxCliEntryBytes: 4 * 1024 * 1024,
  maxSkillZipBytes: 512 * 1024,
  maxSkillUncompressedBytes: 1 * 1024 * 1024,
  maxSkillEntryCount: 32,
  maxSkillEntryBytes: 256 * 1024,
  minInstallerExeBytes: 1024,
  maxInstallerExeBytes: 64 * 1024 * 1024,
  maxPaxHeaderBytes: 4096,
});

export function assertWindowsOnlyOsField(osField, label = "package.json") {
  if (!Array.isArray(osField) || osField.length !== 1 || osField[0] !== "win32") {
    throw new Error(`${label} must declare "os": ["win32"], got ${JSON.stringify(osField ?? null)}`);
  }
}

export function readTargetCliPackageMeta(repoRoot = DEFAULT_REPO_ROOT) {
  const pkgPath = path.join(path.resolve(repoRoot), "packages", "cli", "package.json");
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`Missing packages/cli/package.json at ${pkgPath}`);
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  if (pkg?.name !== "@logo-crafter/cli") {
    throw new Error(`Unexpected CLI package name: ${pkg?.name}`);
  }
  if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(pkg.version.trim())) {
    throw new Error(`Invalid CLI version in packages/cli/package.json: ${pkg?.version}`);
  }
  const version = pkg.version.trim();
  const osList = Array.isArray(pkg.os) ? pkg.os : null;
  if (version !== "0.1.0") {
    assertWindowsOnlyOsField(osList, "packages/cli/package.json");
  }
  return {
    name: pkg.name,
    version,
    license: pkg.license,
    os: osList,
    raw: pkg,
  };
}

export function getReleaseArtifactNames(cliVersion) {
  return {
    tgzName: `logo-crafter-cli-${cliVersion}.tgz`,
    zipName: `logo-crafter-skill-${cliVersion}.zip`,
    installerExeName: `logo-crafter-setup-${cliVersion}-win-x64.exe`,
  };
}

const REQUIRED_SKILL_CORE_PATHS = Object.freeze([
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

export const EXPECTED_SKILL_ARCHIVE_PATHS = Object.freeze(
  ["LICENSE", "README.md", "THIRD-PARTY-NOTICES.md", ...REQUIRED_SKILL_CORE_PATHS].sort((a, b) =>
    a.localeCompare(b),
  ),
);

export const RECOGNIZED_LICENSE_FILES = new Set([
  "consumer-dependencies-windows.json",
  "consumer-package-lock-windows.json",
  "production-dependencies-windows.json",
]);

export function getRequiredFinalChecksumPaths(cliVersion, { includeInstaller = false } = {}) {
  const { tgzName, zipName, installerExeName } = getReleaseArtifactNames(cliVersion);
  const paths = [
    tgzName,
    zipName,
    "release-manifest.json",
    "licenses/consumer-dependencies-windows.json",
    "licenses/consumer-package-lock-windows.json",
    "licenses/production-dependencies-windows.json",
  ];
  if (includeInstaller) {
    paths.push(installerExeName);
  }
  return paths.sort((a, b) => a.localeCompare(b));
}

export const EXPECTED_BASELINE_DIGESTS = Object.freeze({
  "pnpm-lock.yaml": {
    bytes: 57018,
    sha256: "0e27055df5479c9f38a5a525e6067b090a8933fa852593006d1c5089a731ef8f",
    optionalIfAbsent: false,
  },
  "poc/.out/cloudflare/cloudflare-ledger.json": {
    bytes: 1444,
    sha256: "2ba7204494874ab2383cf3e5d17b9b484881ac133571634a455f83d9b0729d82",
    optionalIfAbsent: true,
  },
  "packages/cli/.live-out/live-e2e-report.json": {
    bytes: 3274,
    sha256: "2758295aa681a0c8f69a7195f02fe28461330de02511904819146a3462945f85",
    optionalIfAbsent: true,
  },
  "packages/cli/.live-out/live02-icon-1024.png": {
    bytes: 277287,
    sha256: "0b16349a94430e5d182ff438007852287107b41f9f8713f63a25a2747c8f0580",
    optionalIfAbsent: true,
  },
  "packages/cli/.live-out/live05-edit-single.png": {
    bytes: 263400,
    sha256: "a3e72a5d7f027ae31e7f619522c9d47002b67edeb1c8256d6fe30407da03d4e4",
    optionalIfAbsent: true,
  },
});

const EXPECTED_FONT_DIGESTS = Object.freeze({
  "assets/fonts/NotoSans-Regular.ttf": {
    bytes: 621572,
    sha256: "478c558ea716033cd60c03438f628dfa75694dcf6b5f6d505a2f05fd2b4f3823",
  },
  "assets/fonts/NotoSans-Bold.ttf": {
    bytes: 631484,
    sha256: "1df075a380fc7cb898acf64c1f7b3b4dd780de3caa860178bf929de35817a913",
  },
  "assets/fonts/OFL.txt": {
    bytes: 4396,
    sha256: "cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a",
  },
});

const FORBIDDEN_PATH_SEGMENT_RE =
  /(?:^|\/)(?:src|tests|poc|scripts|\.live-out|\.out|node_modules|\.git|\.vscode)(?:\/|$)/i;
const FORBIDDEN_FILE_NAME_RE =
  /(?:\.env(?:\..+)?$|\.(?:key|pem|p12|pfx|jks|kdbx|node|exe|dll|so|dylib)$|^(?:.*[-_.])?credentials?(?:[-_.].*)?\.(?:txt|json|ya?ml|ini|conf|env|log)$|^(?:.*[-_.])?secrets?(?:[-_.].*)?\.(?:txt|json|ya?ml|ini|conf|env|log)$|^ledger\.json(?:\.init|\.lock)?$|^pnpm-lock\.yaml$|^pnpm-workspace\.yaml$|^package-lock\.json$|^tsconfig.*\.json$)/i;

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function assertSafeRelativeEntryPath(relPath, label) {
  if (typeof relPath !== "string" || relPath.length === 0 || relPath.length > 512) {
    throw new Error(`Invalid archive entry path in ${label}`);
  }
  if (/[\x00-\x1f\x7f]/.test(relPath) || relPath.includes("\\") || relPath.startsWith("/") || relPath.endsWith("/")) {
    throw new Error(`Unsafe character/delimiter in ${label} entry path: ${relPath}`);
  }
  const parts = relPath.split("/");
  if (parts.some((seg) => seg === "" || seg === "." || seg === "..")) {
    throw new Error(`Traversal or empty segment in ${label} entry path: ${relPath}`);
  }
}

function readRegularFileBounded(filePath, maxBytes, label, expectedRealRoot = null) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing ${label}: ${filePath}`);
  }
  const st = fs.lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Unsafe non-regular or symlink ${label}: ${filePath}`);
  }
  if (expectedRealRoot !== null) {
    const realFile = fs.realpathSync(filePath);
    if (!realFile.startsWith(expectedRealRoot + path.sep) && realFile !== expectedRealRoot) {
      throw new Error(`Path escapes release root for ${label}: ${filePath}`);
    }
  }
  if (st.size > maxBytes) {
    throw new Error(`${label} exceeds size cap (${st.size} > ${maxBytes} bytes): ${filePath}`);
  }
  return fs.readFileSync(filePath);
}

function parseCleanNulPaddedAscii(buf, fieldName) {
  const firstNul = buf.indexOf(0);
  if (firstNul >= 0) {
    for (let i = firstNul; i < buf.length; i++) {
      if (buf[i] !== 0) {
        throw new Error(`Non-zero byte after NUL terminator in tar ${fieldName}`);
      }
    }
    return buf.subarray(0, firstNul).toString("utf8");
  }
  return buf.toString("utf8");
}

function parseOctalField(header, start, end, fieldName, { required = false } = {}) {
  const slice = header.subarray(start, end);
  for (let i = 0; i < slice.length; i++) {
    const b = slice[i];
    if (b !== 0 && b !== 0x20 && (b < 0x30 || b > 0x37)) {
      throw new Error(`Invalid byte 0x${b.toString(16)} in octal tar ${fieldName}`);
    }
  }
  const raw = slice.toString("ascii").replace(/[\0 ]+$/, "").replace(/^[\0 ]+/, "");
  if (raw === "") {
    if (required) throw new Error(`Missing required octal tar ${fieldName}`);
    return 0;
  }
  if (!/^[0-7]+$/.test(raw)) {
    throw new Error(`Invalid octal tar ${fieldName}: ${JSON.stringify(raw)}`);
  }
  const val = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(val) || val < 0) {
    throw new Error(`Unsafe tar ${fieldName}: ${raw}`);
  }
  return val;
}

function verifyTarHeaderChecksum(header) {
  const expected = parseOctalField(header, 148, 156, "checksum", { required: true });
  let unsignedSum = 0;
  for (let i = 0; i < 512; i++) {
    unsignedSum += i >= 148 && i < 156 ? 0x20 : header[i];
  }
  if (unsignedSum !== expected) {
    throw new Error(`Invalid tar header checksum: ${unsignedSum} !== ${expected}`);
  }
}

/**
 * Single-interpretation bounded POSIX ustar gzipped tarball reader:
 * enforces strict gzip header flags, ustar magic/version, regular typeflag '0' only
 * (rejecting all PAX 'x'/'g', GNU extensions, symlinks, hardlinks, directories),
 * zero linkname, clean header/padding alignment, and >=2 zero EOF blocks.
 */
export function readTarGzEntries(tgzBuffer, limits = {}) {
  const maxCompressed = limits.maxCompressedBytes ?? RELEASE_LIMITS.maxCliTgzBytes;
  const maxDecompressed = limits.maxDecompressedBytes ?? RELEASE_LIMITS.maxCliTarDecompressedBytes;
  const maxEntries = limits.maxEntries ?? RELEASE_LIMITS.maxCliEntryCount;
  const maxEntryBytes = limits.maxEntryBytes ?? RELEASE_LIMITS.maxCliEntryBytes;

  if (!Buffer.isBuffer(tgzBuffer) || tgzBuffer.length < 18) {
    throw new Error("Empty or invalid CLI tarball buffer");
  }
  if (tgzBuffer.length > maxCompressed) {
    throw new Error(`CLI tarball exceeds compressed cap (${tgzBuffer.length} > ${maxCompressed})`);
  }
  if (tgzBuffer[0] !== 0x1f || tgzBuffer[1] !== 0x8b || tgzBuffer[2] !== 0x08 || tgzBuffer[3] !== 0) {
    throw new Error(`Unsupported or non-canonical gzip header in CLI tarball (flags=0x${tgzBuffer[3].toString(16)})`);
  }

  const tar = zlib.gunzipSync(tgzBuffer, { maxOutputLength: maxDecompressed });
  if (tar.length < 1024 || tar.length % 512 !== 0) {
    throw new Error(`Invalid uncompressed tar size alignment: ${tar.length}`);
  }

  const entries = [];
  const seenPaths = new Set();
  let offset = 0;
  let zeroBlockCount = 0;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;

    if (header.every((b) => b === 0)) {
      zeroBlockCount = 1;
      while (offset + 512 <= tar.length) {
        const tailBlock = tar.subarray(offset, offset + 512);
        if (!tailBlock.every((b) => b === 0)) {
          throw new Error("Unexpected trailing non-zero data after tar EOF zero block");
        }
        zeroBlockCount += 1;
        offset += 512;
      }
      break;
    }

    verifyTarHeaderChecksum(header);
    const magic = header.subarray(257, 263).toString("latin1");
    const version = header.subarray(263, 265).toString("latin1");
    if (magic !== "ustar\0" || version !== "00") {
      throw new Error(`Unsupported tar header format/profile (magic=${JSON.stringify(magic)}, version=${JSON.stringify(version)})`);
    }

    const typeFlagByte = header[156];
    const typeFlag = typeFlagByte === 0 ? "\\0" : String.fromCharCode(typeFlagByte);
    const nameRaw = parseCleanNulPaddedAscii(header.subarray(0, 100), "name");
    const prefixRaw = parseCleanNulPaddedAscii(header.subarray(345, 500), "prefix");
    if (typeFlagByte !== 0x30) {
      throw new Error(`Unsupported or forbidden tar entry typeflag '${typeFlag}' (PAX/GNU/non-regular forbidden) for ${nameRaw}`);
    }
    if (!header.subarray(157, 257).every((b) => b === 0)) {
      throw new Error(`Unexpected non-empty linkname in regular tar entry: ${nameRaw}`);
    }

    const mode = parseOctalField(header, 100, 108, "mode", { required: true });
    parseOctalField(header, 108, 116, "uid");
    parseOctalField(header, 116, 124, "gid");
    const size = parseOctalField(header, 124, 136, "size", { required: true });
    parseOctalField(header, 136, 148, "mtime");
    parseOctalField(header, 329, 337, "devmajor");
    parseOctalField(header, 337, 345, "devminor");

    if (size > maxEntryBytes) {
      throw new Error(`Tar entry exceeds max entry size (${size} > ${maxEntryBytes})`);
    }
    const paddedSize = Math.ceil(size / 512) * 512;
    if (offset + paddedSize > tar.length) {
      throw new Error("Truncated tar payload data past archive end");
    }

    const data = tar.subarray(offset, offset + size);
    const padding = tar.subarray(offset + size, offset + paddedSize);
    if (!padding.every((b) => b === 0)) {
      throw new Error("Non-zero padding inside tar data block");
    }
    offset += paddedSize;

    const combinedName = prefixRaw ? `${prefixRaw}/${nameRaw}` : nameRaw;
    assertSafeRelativeEntryPath(combinedName, "CLI tarball");

    if (seenPaths.has(combinedName)) {
      throw new Error(`Duplicate tar archive entry: ${combinedName}`);
    }
    seenPaths.add(combinedName);
    if (entries.length + 1 > maxEntries) {
      throw new Error(`CLI tarball exceeds max entries cap (${maxEntries})`);
    }

    entries.push({
      path: combinedName,
      typeFlag: "0",
      mode,
      size,
      data: Buffer.from(data),
    });
  }

  if (zeroBlockCount < 2) {
    throw new Error(`Missing standard two-block EOF terminator in CLI tarball (zeroBlocks=${zeroBlockCount})`);
  }

  return entries;
}

/**
 * Restricted zero-trust ZIP parser for Skill distribution ZIP:
 * verifies single-disk EOCD with zero trailing/comment gaps, contiguous local records,
 * full Local-vs-Central header field equality (version, flags, method, timestamps, CRC, sizes,
 * exact names, zero extra/comment lengths), raw duplicate/symlink rejection, bounded inflation, and exact CRC-32.
 */
export function readAndVerifyRestrictedSkillZip(zipBuf, limits = {}) {
  const maxArchiveBytes = limits.maxArchiveBytes ?? RELEASE_LIMITS.maxSkillZipBytes;
  const maxEntryBytes = limits.maxEntryBytes ?? RELEASE_LIMITS.maxSkillEntryBytes;
  const maxTotalBytes = limits.maxTotalUncompressedBytes ?? RELEASE_LIMITS.maxSkillUncompressedBytes;
  const maxEntries = limits.maxEntries ?? RELEASE_LIMITS.maxSkillEntryCount;

  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) {
    throw new Error("Invalid or truncated Skill ZIP buffer");
  }
  if (zipBuf.length > maxArchiveBytes) {
    throw new Error(`Skill ZIP exceeds max size cap (${zipBuf.length} > ${maxArchiveBytes})`);
  }

  // Require EOCD right at buffer end with zero comment length (no polyglot/trailing garbage)
  const eocdOffset = zipBuf.length - 22;
  if (zipBuf.readUInt32LE(eocdOffset) !== 0x06054b50) {
    throw new Error("Skill ZIP missing canonical EOCD at tail (comment or trailing bytes forbidden)");
  }
  const diskNum = zipBuf.readUInt16LE(eocdOffset + 4);
  const cdDisk = zipBuf.readUInt16LE(eocdOffset + 6);
  const diskEntries = zipBuf.readUInt16LE(eocdOffset + 8);
  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  const commentLen = zipBuf.readUInt16LE(eocdOffset + 20);

  if (diskNum !== 0 || cdDisk !== 0 || diskEntries !== totalEntries || commentLen !== 0) {
    throw new Error("Unsupported multi-disk or commented EOCD in Skill ZIP");
  }
  if (totalEntries === 0 || totalEntries > maxEntries) {
    throw new Error(`Skill ZIP entry count out of bounds: ${totalEntries}`);
  }
  if (cdOffset + cdSize !== eocdOffset || cdOffset > eocdOffset) {
    throw new Error("Skill ZIP central directory offset/size mismatch");
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let cdCursor = cdOffset;
  let expectedLocalCursor = 0;
  let totalUncompressed = 0;
  const rawSeen = new Set();
  const entries = [];

  for (let i = 0; i < totalEntries; i++) {
    if (cdCursor + 46 > eocdOffset || zipBuf.readUInt32LE(cdCursor) !== 0x02014b50) {
      throw new Error(`Malformed central directory header at index ${i}`);
    }
    const creatorVersion = zipBuf.readUInt16LE(cdCursor + 4);
    const extractVersion = zipBuf.readUInt16LE(cdCursor + 6);
    const gpbf = zipBuf.readUInt16LE(cdCursor + 8);
    const method = zipBuf.readUInt16LE(cdCursor + 10);
    const modTime = zipBuf.readUInt16LE(cdCursor + 12);
    const modDate = zipBuf.readUInt16LE(cdCursor + 14);
    const crc = zipBuf.readUInt32LE(cdCursor + 16);
    const compSize = zipBuf.readUInt32LE(cdCursor + 20);
    const uncompSize = zipBuf.readUInt32LE(cdCursor + 24);
    const nameLen = zipBuf.readUInt16LE(cdCursor + 28);
    const extraLen = zipBuf.readUInt16LE(cdCursor + 30);
    const commentItemLen = zipBuf.readUInt16LE(cdCursor + 32);
    const diskStart = zipBuf.readUInt16LE(cdCursor + 34);
    const extAttrs = zipBuf.readUInt32LE(cdCursor + 38);
    const localOffset = zipBuf.readUInt32LE(cdCursor + 42);

    if (cdCursor + 46 + nameLen + extraLen + commentItemLen > eocdOffset) {
      throw new Error("Truncated central directory record in Skill ZIP");
    }
    const name = decoder.decode(zipBuf.subarray(cdCursor + 46, cdCursor + 46 + nameLen));
    cdCursor += 46 + nameLen + extraLen + commentItemLen;

    if (diskStart !== 0) {
      throw new Error(`Multi-disk ZIP member forbidden: ${name}`);
    }
    if (extraLen !== 0 || commentItemLen !== 0) {
      throw new Error(`Unsupported ZIP central directory extra field or comment for ${name}`);
    }
    if (extractVersion !== 10 && extractVersion !== 20) {
      throw new Error(`Unsupported ZIP extract version ${extractVersion} for ${name}`);
    }
    // Reject encrypted (bit 0) or data-descriptor (bit 3) or patched/strong-encryption flags
    if ((gpbf & ~(0x0800 | 0x0006)) !== 0) {
      throw new Error(`Forbidden ZIP flags (0x${gpbf.toString(16)}) for ${name}`);
    }
    if (method !== 0 && method !== 8) {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }
    if (method === 0 && compSize !== uncompSize) {
      throw new Error(`Stored ZIP member compressed/uncompressed size mismatch for ${name}`);
    }
    if (name.endsWith("/")) {
      throw new Error(`Directory entries forbidden in restricted Skill ZIP profile: ${name}`);
    }
    assertSafeRelativeEntryPath(name, "Skill ZIP");
    if (rawSeen.has(name)) {
      throw new Error(`Duplicate raw ZIP member rejected: ${name}`);
    }
    rawSeen.add(name);

    const creatorHost = creatorVersion >> 8;
    const unixMode = (extAttrs >>> 16) & 0o170000;
    if ((creatorHost === 3 && unixMode !== 0 && unixMode !== 0o100000) || unixMode === 0o120000) {
      throw new Error(`Non-regular or symlink ZIP member forbidden: ${name}`);
    }
    if (uncompSize > maxEntryBytes) {
      throw new Error(`Skill ZIP member exceeds entry size cap (${uncompSize} > ${maxEntryBytes}): ${name}`);
    }
    totalUncompressed += uncompSize;
    if (totalUncompressed > maxTotalBytes) {
      throw new Error(`Skill ZIP aggregate uncompressed bytes exceed cap (${totalUncompressed} > ${maxTotalBytes})`);
    }

    // Verify contiguous Local File Header strictly matches Central Directory metadata
    if (localOffset !== expectedLocalCursor) {
      throw new Error(`Non-contiguous local header offset for ${name}: ${localOffset} !== ${expectedLocalCursor}`);
    }
    if (localOffset + 30 > cdOffset || zipBuf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`Invalid local file header for ${name}`);
    }
    const lVersion = zipBuf.readUInt16LE(localOffset + 4);
    const lGpbf = zipBuf.readUInt16LE(localOffset + 6);
    const lMethod = zipBuf.readUInt16LE(localOffset + 8);
    const lModTime = zipBuf.readUInt16LE(localOffset + 10);
    const lModDate = zipBuf.readUInt16LE(localOffset + 12);
    const lCrc = zipBuf.readUInt32LE(localOffset + 14);
    const lCompSize = zipBuf.readUInt32LE(localOffset + 18);
    const lUncompSize = zipBuf.readUInt32LE(localOffset + 22);
    const lNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const lExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    if (lExtraLen !== 0) {
      throw new Error(`Unsupported ZIP local extra field for ${name}`);
    }
    if (localOffset + 30 + lNameLen + lExtraLen + compSize > cdOffset) {
      throw new Error(`Local entry payload escapes data section for ${name}`);
    }
    const localName = decoder.decode(zipBuf.subarray(localOffset + 30, localOffset + 30 + lNameLen));
    if (
      lNameLen !== nameLen ||
      localName !== name ||
      lVersion !== extractVersion ||
      lGpbf !== gpbf ||
      lMethod !== method ||
      lModTime !== modTime ||
      lModDate !== modDate ||
      lCrc !== crc ||
      lCompSize !== compSize ||
      lUncompSize !== uncompSize
    ) {
      throw new Error(`Local-vs-Central header mismatch for ${name}`);
    }
    const compStart = localOffset + 30 + lNameLen + lExtraLen;
    const compData = zipBuf.subarray(compStart, compStart + compSize);
    expectedLocalCursor = compStart + compSize;

    const inflated =
      method === 0
        ? Buffer.from(compData)
        : zlib.inflateRawSync(compData, { maxOutputLength: Math.max(uncompSize, 1) });
    if (inflated.length !== uncompSize) {
      throw new Error(`Uncompressed size mismatch for ${name}: ${inflated.length} !== ${uncompSize}`);
    }
    const actualCrc = zlib.crc32(inflated) >>> 0;
    if (actualCrc !== (crc >>> 0)) {
      throw new Error(`CRC-32 mismatch for ${name}: 0x${actualCrc.toString(16)} !== 0x${crc.toString(16)}`);
    }

    entries.push({
      path: name,
      size: inflated.length,
      sha256: sha256Buffer(inflated),
      unixPermissions: (extAttrs >>> 16) & 0o777,
      data: inflated,
    });
  }

  if (cdCursor !== eocdOffset || expectedLocalCursor !== cdOffset) {
    throw new Error("Skill ZIP contains unreferenced gaps inside central or local sections");
  }

  return entries;
}

export function summarizeNormalizedTarContents(tgzBuffer) {
  const entries = readTarGzEntries(tgzBuffer);
  const files = {};
  for (const entry of entries.sort((a, b) => a.path.localeCompare(b.path))) {
    const rel = entry.path.slice("package/".length);
    const isText = /\.(?:js|d\.ts|json|md|txt)$/i.test(rel) || rel === "LICENSE";
    const lfData = isText ? Buffer.from(entry.data.toString("utf8").replace(/\r\n/g, "\n"), "utf8") : entry.data;
    files[rel] = {
      bytes: entry.size,
      sha256: sha256Buffer(entry.data),
      lfNormalizedSha256: sha256Buffer(lfData),
    };
  }
  return {
    entryCount: entries.length,
    rawEntriesSha256: sha256Buffer(Buffer.from(JSON.stringify(files))),
    files,
  };
}

function sha512SriBuffer(buf) {
  return `sha512-${crypto.createHash("sha512").update(buf).digest("base64")}`;
}

function parseUtf8JsonBounded(filePath, maxBytes, label, releaseReal) {
  const buf = readRegularFileBounded(filePath, maxBytes, label, releaseReal);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  return JSON.parse(text);
}

export function verifyWindowsInstallerFile(exePath, expectedName, releaseReal = null) {
  const exeBuf = readRegularFileBounded(
    exePath,
    RELEASE_LIMITS.maxInstallerExeBytes,
    `Windows installer (${expectedName})`,
    releaseReal,
  );
  if (exeBuf.length < RELEASE_LIMITS.minInstallerExeBytes || exeBuf[0] !== 0x4d || exeBuf[1] !== 0x5a) {
    throw new Error(`Invalid PE/MZ header or truncated Windows installer executable: ${expectedName}`);
  }
  return {
    filename: expectedName,
    bytes: exeBuf.length,
    sha256: sha256Buffer(exeBuf),
  };
}

export function verifyConsumerLockfileRecord(
  lockObj,
  actualCliSriSha512,
  label,
  cliVersion = readTargetCliPackageMeta(DEFAULT_REPO_ROOT).version,
) {
  const { tgzName } = getReleaseArtifactNames(cliVersion);
  if (!lockObj || (lockObj.lockfileVersion !== 2 && lockObj.lockfileVersion !== 3)) {
    throw new Error(`Unsupported or missing lockfileVersion in ${label}`);
  }
  const rootDep = lockObj.packages?.[""]?.dependencies?.["@logo-crafter/cli"];
  if (rootDep !== `file:${tgzName}`) {
    throw new Error(`Consumer lockfile root dependency mismatch in ${label}: ${rootDep}`);
  }
  const pkgRec = lockObj.packages?.["node_modules/@logo-crafter/cli"];
  if (!pkgRec || typeof pkgRec !== "object") {
    throw new Error(`Missing packages["node_modules/@logo-crafter/cli"] entry in ${label}`);
  }
  if (pkgRec.version !== cliVersion) {
    throw new Error(`Consumer lockfile CLI version mismatch in ${label}: ${pkgRec.version}`);
  }
  if (pkgRec.resolved !== `file:${tgzName}`) {
    throw new Error(`Consumer lockfile resolved tarball mismatch in ${label}: ${pkgRec.resolved}`);
  }
  if (
    typeof pkgRec.integrity !== "string" ||
    !/^sha512-[A-Za-z0-9+/]{86}==$/.test(pkgRec.integrity) ||
    (actualCliSriSha512 !== null && pkgRec.integrity !== actualCliSriSha512)
  ) {
    throw new Error(`Consumer lockfile integrity mismatch against canonical E4 SRI in ${label}: ${pkgRec.integrity}`);
  }
  if (lockObj.dependencies?.["@logo-crafter/cli"]) {
    const depRec = lockObj.dependencies["@logo-crafter/cli"];
    if (depRec.version !== cliVersion || (actualCliSriSha512 !== null && depRec.integrity !== actualCliSriSha512)) {
      throw new Error(`Consumer lockfile v2 dependencies entry mismatch in ${label}`);
    }
  }
}

const EXPECTED_DIRECT_RUNTIME_DEPS = Object.freeze([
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

export function verifyDependencyInventoryRecord(
  depObj,
  expectedPlatform,
  expectedAuditMode,
  label,
  cliVersion = readTargetCliPackageMeta(DEFAULT_REPO_ROOT).version,
) {
  if (
    !depObj ||
    typeof depObj !== "object" ||
    Array.isArray(depObj) ||
    depObj.schemaVersion !== 1 ||
    depObj.auditScope !== "technical-dependency-and-notice-audit" ||
    depObj.platform !== expectedPlatform ||
    expectedPlatform !== "windows" ||
    depObj.mode !== expectedAuditMode ||
    depObj.rootPackage?.name !== "@logo-crafter/cli" ||
    depObj.rootPackage?.version !== cliVersion ||
    depObj.rootPackage?.license !== "MIT" ||
    depObj.unresolvedCount !== 0 ||
    !depObj.licenseSummary ||
    typeof depObj.licenseSummary !== "object" ||
    Array.isArray(depObj.licenseSummary) ||
    !Array.isArray(depObj.bundledAssets) ||
    depObj.bundledAssets.length !== Object.keys(EXPECTED_FONT_DIGESTS).length ||
    !Array.isArray(depObj.packages) ||
    depObj.packages.length < EXPECTED_DIRECT_RUNTIME_DEPS.length ||
    depObj.packageCount !== depObj.packages.length
  ) {
    throw new Error(`Invalid dependency inventory metadata, schema, or unresolved findings in ${label}`);
  }
  if (cliVersion !== "0.1.0") {
    assertWindowsOnlyOsField(depObj.rootPackage?.os, `${label} rootPackage`);
  }

  const seenAssets = new Set();
  for (const asset of depObj.bundledAssets) {
    if (!asset || typeof asset !== "object" || typeof asset.file !== "string" || seenAssets.has(asset.file)) {
      throw new Error(`Invalid or duplicate bundled asset entry in ${label}`);
    }
    const expFont = EXPECTED_FONT_DIGESTS[asset.file];
    if (
      !expFont ||
      asset.exists !== true ||
      asset.matchesBaseline !== true ||
      asset.license !== "OFL-1.1" ||
      asset.bytes !== expFont.bytes ||
      asset.sha256 !== expFont.sha256
    ) {
      throw new Error(`Invalid bundled font provenance entry (${asset.file}) in ${label}`);
    }
    seenAssets.add(asset.file);
  }
  if (seenAssets.size !== Object.keys(EXPECTED_FONT_DIGESTS).length) {
    throw new Error(`Incomplete bundled font provenance inventory in ${label}`);
  }

  const seenPkgIds = new Set();
  const foundDirect = new Set();
  const talliedSpdx = new Map();
  for (let idx = 0; idx < depObj.packages.length; idx++) {
    const pkg = depObj.packages[idx];
    if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) {
      throw new Error(`Non-object package entry at index ${idx} in ${label}`);
    }
    if (typeof pkg.name !== "string" || pkg.name.trim().length === 0) {
      throw new Error(`Missing package name at index ${idx} in ${label}`);
    }
    if (typeof pkg.version !== "string" || pkg.version.trim().length === 0) {
      throw new Error(`Missing package version for ${pkg.name} in ${label}`);
    }
    const pkgId = `${pkg.name}@${pkg.version}`;
    if (seenPkgIds.has(pkgId)) {
      throw new Error(`Duplicate package inventory entry ${pkgId} in ${label}`);
    }
    seenPkgIds.add(pkgId);
    if (pkg.relation !== "direct" && pkg.relation !== "transitive") {
      throw new Error(`Invalid package relation (${pkg.relation}) for ${pkgId} in ${label}`);
    }
    if (typeof pkg.optional !== "boolean") {
      throw new Error(`Invalid boolean optional classification for ${pkgId} in ${label}`);
    }
    if (typeof pkg.spdx !== "string" || pkg.spdx.trim().length === 0) {
      throw new Error(`Missing SPDX license classification for ${pkgId} in ${label}`);
    }
    if (typeof pkg.redistributionStatus !== "string" || pkg.redistributionStatus.trim().length === 0) {
      throw new Error(`Missing redistributionStatus for ${pkgId} in ${label}`);
    }
    if (typeof pkg.licenseEvidenceType !== "string" || pkg.licenseEvidenceType.trim().length === 0) {
      throw new Error(`Missing licenseEvidenceType for ${pkgId} in ${label}`);
    }
    if (!Array.isArray(pkg.unresolvedFindings) || pkg.unresolvedFindings.length !== 0) {
      throw new Error(`Invalid or non-empty unresolvedFindings for ${pkgId} in ${label}`);
    }
    if (pkg.relation === "direct") {
      foundDirect.add(pkg.name);
    }
    talliedSpdx.set(pkg.spdx, (talliedSpdx.get(pkg.spdx) ?? 0) + 1);
  }

  for (const directDep of EXPECTED_DIRECT_RUNTIME_DEPS) {
    if (!foundDirect.has(directDep)) {
      throw new Error(`Missing required direct dependency '${directDep}' inside ${label}`);
    }
  }

  const summaryKeys = Object.keys(depObj.licenseSummary).sort((a, b) => a.localeCompare(b));
  const talliedKeys = [...talliedSpdx.keys()].sort((a, b) => a.localeCompare(b));
  if (JSON.stringify(summaryKeys) !== JSON.stringify(talliedKeys)) {
    throw new Error(`licenseSummary SPDX keys do not match package entries in ${label}`);
  }
  for (const key of talliedKeys) {
    if (depObj.licenseSummary[key] !== talliedSpdx.get(key)) {
      throw new Error(`licenseSummary count mismatch for '${key}' in ${label}`);
    }
  }
}

function collectReleaseDiskRelPaths(resolvedReleaseDir, cliVersion) {
  const { tgzName, zipName, installerExeName } = getReleaseArtifactNames(cliVersion);
  const relFiles = [];
  for (const topEntry of fs.readdirSync(resolvedReleaseDir, { withFileTypes: true })) {
    const topPath = path.join(resolvedReleaseDir, topEntry.name);
    const st = fs.lstatSync(topPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Symlink entry forbidden inside release directory: ${topEntry.name}`);
    }
    if (topEntry.name === "licenses") {
      if (!st.isDirectory()) {
        throw new Error(`Expected directory for licenses inside release root: ${topPath}`);
      }
      for (const licEntry of fs.readdirSync(topPath, { withFileTypes: true })) {
        const licPath = path.join(topPath, licEntry.name);
        const lSt = fs.lstatSync(licPath);
        if (lSt.isSymbolicLink() || !lSt.isFile()) {
          throw new Error(`Symlink or non-file forbidden inside release licenses/: ${licEntry.name}`);
        }
        if (!RECOGNIZED_LICENSE_FILES.has(licEntry.name)) {
          throw new Error(`Unrecognized file inside release licenses/: ${licEntry.name}`);
        }
        relFiles.push(`licenses/${licEntry.name}`);
      }
      continue;
    }
    const allowedTopFile =
      topEntry.name === tgzName ||
      topEntry.name === zipName ||
      topEntry.name === installerExeName ||
      topEntry.name === "release-manifest.json" ||
      topEntry.name === "SHA256SUMS.txt";
    if (!allowedTopFile || !st.isFile()) {
      throw new Error(`Unrecognized or non-file entry inside release root: ${topEntry.name}`);
    }
    if (topEntry.name !== "SHA256SUMS.txt") {
      relFiles.push(topEntry.name);
    }
  }
  return relFiles.sort((a, b) => a.localeCompare(b));
}

function verifyChecksumsStrict(
  sumsBuf,
  resolvedReleaseDir,
  mode,
  {
    cliVersion,
    requireExactDiskCoverage = true,
    allowPendingLicensesInDir = false,
    allowPendingInstaller = false,
  } = {},
) {
  const { tgzName, zipName, installerExeName } = getReleaseArtifactNames(cliVersion);
  const releaseReal = fs.realpathSync(resolvedReleaseDir);
  const rawText = new TextDecoder("utf-8", { fatal: true }).decode(sumsBuf);
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    throw new Error("SHA256SUMS.txt is empty; complete checksum inventory is required");
  }

  const sumMap = new Map();
  for (const line of lines) {
    const m = /^([a-f0-9]{64})  (.+)$/.exec(line);
    if (!m) {
      throw new Error(`Malformed SHA256SUMS line: ${line}`);
    }
    const [, expectedHash, relPath] = m;
    assertSafeRelativeEntryPath(relPath, "SHA256SUMS.txt");
    if (sumMap.has(relPath)) {
      throw new Error(`Duplicate SHA256SUMS entry: ${relPath}`);
    }
    const maxBytes =
      relPath === installerExeName
        ? RELEASE_LIMITS.maxInstallerExeBytes
        : Math.max(RELEASE_LIMITS.maxCliTgzBytes, RELEASE_LIMITS.maxJsonArtifactBytes);
    const diskPath = path.join(resolvedReleaseDir, ...relPath.split("/"));
    const diskBuf = readRegularFileBounded(
      diskPath,
      maxBytes,
      `checksum target (${relPath})`,
      releaseReal,
    );
    const actualHash = sha256Buffer(diskBuf);
    if (actualHash !== expectedHash) {
      throw new Error(`Checksum mismatch for ${relPath}: ${actualHash} !== ${expectedHash}`);
    }
    sumMap.set(relPath, actualHash);
  }

  const actualKeys = [...sumMap.keys()].sort((a, b) => a.localeCompare(b));
  if (mode === "final") {
    const expectedFinalPaths = getRequiredFinalChecksumPaths(cliVersion, {
      includeInstaller: sumMap.has(installerExeName),
    });
    if (JSON.stringify(actualKeys) !== JSON.stringify(expectedFinalPaths)) {
      throw new Error(
        `SHA256SUMS.txt inventory mismatch in final mode: got [${actualKeys.join(", ")}], expected [${expectedFinalPaths.join(", ")}]`,
      );
    }
  } else {
    // Stage-build mode requires core release outputs + Windows production dependency report and zero unrecognized files
    for (const reqKey of [tgzName, zipName, "release-manifest.json"]) {
      if (!sumMap.has(reqKey)) {
        throw new Error(`Missing required stage-build checksum entry: ${reqKey}`);
      }
    }
    if (!sumMap.has("licenses/production-dependencies-windows.json")) {
      throw new Error("Stage-build SHA256SUMS.txt missing Windows production dependency audit");
    }
    for (const k of actualKeys) {
      const topOrLic =
        k === tgzName ||
        k === zipName ||
        k === installerExeName ||
        k === "release-manifest.json" ||
        (k.startsWith("licenses/") && RECOGNIZED_LICENSE_FILES.has(k.slice("licenses/".length)));
      if (!topOrLic) {
        throw new Error(`Unrecognized SHA256SUMS entry in stage-build mode: ${k}`);
      }
    }
  }

  if (requireExactDiskCoverage) {
    const diskRelPaths = collectReleaseDiskRelPaths(resolvedReleaseDir, cliVersion);
    for (const diskRel of diskRelPaths) {
      if (!sumMap.has(diskRel)) {
        if (allowPendingLicensesInDir && diskRel.startsWith("licenses/")) {
          continue;
        }
        if (allowPendingInstaller && diskRel === installerExeName) {
          continue;
        }
        throw new Error(`Release file on disk missing from SHA256SUMS.txt: ${diskRel}`);
      }
    }
  }
  return sumMap;
}

export function verifyReleaseArtifactsSync({
  repoRoot = DEFAULT_REPO_ROOT,
  releaseDir,
  mode = "final",
  requireExactDiskCoverage = true,
  allowPendingLicensesInDir = false,
  allowPendingInstaller = false,
} = {}) {
  if (mode !== "final" && mode !== "stage-build") {
    throw new Error(`Invalid verify mode: ${mode}`);
  }
  const resolvedRoot = path.resolve(repoRoot);
  const cliMeta = readTargetCliPackageMeta(resolvedRoot);
  const cliVersion = cliMeta.version;
  const { tgzName, zipName, installerExeName } = getReleaseArtifactNames(cliVersion);
  const resolvedReleaseDir = path.resolve(
    releaseDir ?? path.join(resolvedRoot, ".out", "release", `v${cliVersion}`),
  );

  if (!fs.existsSync(resolvedReleaseDir)) {
    throw new Error(`Missing release directory: ${resolvedReleaseDir}`);
  }
  const releaseDirStat = fs.lstatSync(resolvedReleaseDir);
  if (releaseDirStat.isSymbolicLink() || !releaseDirStat.isDirectory()) {
    throw new Error(`Refusing symlink/non-directory release root: ${resolvedReleaseDir}`);
  }
  const releaseReal = fs.realpathSync(resolvedReleaseDir);

  const manifestPath = path.join(resolvedReleaseDir, "release-manifest.json");
  const sumsPath = path.join(resolvedReleaseDir, "SHA256SUMS.txt");
  const tgzPath = path.join(resolvedReleaseDir, tgzName);
  const zipPath = path.join(resolvedReleaseDir, zipName);
  const exePath = path.join(resolvedReleaseDir, installerExeName);

  const manifestBuf = readRegularFileBounded(manifestPath, RELEASE_LIMITS.maxManifestBytes, "release-manifest.json", releaseReal);
  const sumsBuf = readRegularFileBounded(sumsPath, RELEASE_LIMITS.maxSumsBytes, "SHA256SUMS.txt", releaseReal);
  const tgzBuf = readRegularFileBounded(tgzPath, RELEASE_LIMITS.maxCliTgzBytes, "CLI tarball", releaseReal);
  const zipBuf = readRegularFileBounded(zipPath, RELEASE_LIMITS.maxSkillZipBytes, "Skill archive", releaseReal);

  const manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBuf));
  if (
    manifest.schemaVersion !== 1 ||
    manifest.releaseVersion !== cliVersion ||
    manifest.taskId !== "TASK-006" ||
    manifest.published !== false ||
    Object.prototype.hasOwnProperty.call(manifest, "manifestSha256")
  ) {
    throw new Error("Invalid release-manifest.json metadata or publication flag");
  }

  // 1. Strict checksum inventory verification (including disk-vs-manifest symmetry)
  const sumMap = verifyChecksumsStrict(sumsBuf, resolvedReleaseDir, mode, {
    cliVersion,
    requireExactDiskCoverage,
    allowPendingLicensesInDir,
    allowPendingInstaller,
  });
  const tgzHash = sha256Buffer(tgzBuf);
  const actualCliSriSha512 = sha512SriBuffer(tgzBuf);
  const zipHash = sha256Buffer(zipBuf);

  if (
    manifest.artifacts?.cliTarball?.filename !== tgzName ||
    manifest.artifacts.cliTarball.bytes !== tgzBuf.length ||
    manifest.artifacts.cliTarball.sha256 !== tgzHash ||
    manifest.artifacts.cliTarball.sriSha512 !== actualCliSriSha512
  ) {
    throw new Error("CLI tarball size/sha256/sriSha512 mismatch with release-manifest.json");
  }
  if (
    manifest.artifacts?.skillArchive?.filename !== zipName ||
    manifest.artifacts.skillArchive.bytes !== zipBuf.length ||
    manifest.artifacts.skillArchive.sha256 !== zipHash ||
    manifest.artifacts.skillArchive.entryCount !== 13
  ) {
    throw new Error("Skill archive size/hash/count mismatch with release-manifest.json");
  }

  // Verify Method C Windows Thin Installer .exe symmetry & PE signature when present
  const hasExeOnDisk = fs.existsSync(exePath);
  const hasExeInManifest = manifest.artifacts?.windowsInstaller !== undefined && manifest.artifacts?.windowsInstaller !== null;
  const hasExeInSums = sumMap.has(installerExeName);
  let verifiedInstallerMeta = null;
  if (hasExeOnDisk || hasExeInManifest || hasExeInSums) {
    if (allowPendingInstaller && hasExeOnDisk && !hasExeInManifest && !hasExeInSums) {
      verifiedInstallerMeta = verifyWindowsInstallerFile(exePath, installerExeName, releaseReal);
    } else {
      if (!hasExeOnDisk || !hasExeInManifest || !hasExeInSums) {
        throw new Error(
          `Windows installer symmetry mismatch across disk, release-manifest.json, and SHA256SUMS.txt for ${installerExeName}`,
        );
      }
      verifiedInstallerMeta = verifyWindowsInstallerFile(exePath, installerExeName, releaseReal);
      const mInst = manifest.artifacts.windowsInstaller;
      if (
        mInst.filename !== installerExeName ||
        mInst.bytes !== verifiedInstallerMeta.bytes ||
        mInst.sha256 !== verifiedInstallerMeta.sha256
      ) {
        throw new Error("Windows installer size/sha256 mismatch with release-manifest.json");
      }
      if (sumMap.get(installerExeName) !== verifiedInstallerMeta.sha256) {
        throw new Error("Windows installer SHA256SUMS.txt mismatch");
      }
    }
  }

  // Verify baselines recorded inside manifest match immutable contract
  for (const [bRel, expected] of Object.entries(EXPECTED_BASELINE_DIGESTS)) {
    const rec = manifest.immutableBaselines?.[bRel];
    const diskBaselinePath = path.join(resolvedRoot, ...bRel.split("/"));
    let diskExists = false;
    if (fs.existsSync(diskBaselinePath)) {
      const bSt = fs.lstatSync(diskBaselinePath);
      if (bSt.isSymbolicLink() || !bSt.isFile()) {
        throw new Error(`Unsafe symlink or non-regular baseline file on disk: ${bRel}`);
      }
      const diskBuf = fs.readFileSync(diskBaselinePath);
      if (diskBuf.length !== expected.bytes || sha256Buffer(diskBuf) !== expected.sha256) {
        throw new Error(`Immutable baseline mismatch on disk for ${bRel}`);
      }
      diskExists = true;
    }

    if (expected.optionalIfAbsent && !diskExists) {
      const validAbsent =
        rec && rec.present === false && rec.matches === null && rec.bytes === null && rec.sha256 === null;
      const validPresent =
        rec && rec.bytes === expected.bytes && rec.sha256 === expected.sha256 && rec.matches === true;
      if (!validAbsent && !validPresent) {
        throw new Error(`Immutable baseline mismatch recorded inside release-manifest.json for ${bRel}`);
      }
    } else {
      if (
        !rec ||
        rec.present === false ||
        rec.bytes !== expected.bytes ||
        rec.sha256 !== expected.sha256 ||
        rec.matches !== true
      ) {
        throw new Error(`Immutable baseline mismatch recorded inside release-manifest.json for ${bRel}`);
      }
    }
  }

  const licSpecChecks = [
    ["consumer-package-lock-windows.json", "lockfile", "windows", null],
    ["production-dependencies-windows.json", "inventory", "windows", "monorepo-prod"],
    ["consumer-dependencies-windows.json", "inventory", "windows", "clean-npm-consumer"],
  ];

  const parsedLicenses = new Map();
  for (const [licFile, kind, plat, auditMode] of licSpecChecks) {
    const fullLicPath = path.join(resolvedReleaseDir, "licenses", licFile);
    if (!fs.existsSync(fullLicPath)) {
      if (mode === "final") {
        throw new Error(`Missing required final release license/lockfile artifact: licenses/${licFile}`);
      }
      continue;
    }
    const parsed = parseUtf8JsonBounded(fullLicPath, RELEASE_LIMITS.maxJsonArtifactBytes, `licenses/${licFile}`, releaseReal);
    if (kind === "lockfile") {
      verifyConsumerLockfileRecord(parsed, actualCliSriSha512, `licenses/${licFile}`, cliVersion);
    } else {
      verifyDependencyInventoryRecord(parsed, plat, auditMode, `licenses/${licFile}`, cliVersion);
    }
    parsedLicenses.set(`licenses/${licFile}`, parsed);
  }

  if (mode === "final") {
    if (manifest.stage !== "final-candidate") {
      throw new Error(`Final verification requires manifest.stage === "final-candidate", got ${manifest.stage}`);
    }
    const vo = manifest.verificationOutcomes;
    if (
      !vo ||
      vo.canonicalCliSha256 !== tgzHash ||
      vo.canonicalCliSriSha512 !== actualCliSriSha512 ||
      vo.canonicalSkillSha256 !== zipHash ||
      vo.windows?.passed !== true ||
      vo.windows?.consumerLockfileTarballSri !== actualCliSriSha512
    ) {
      throw new Error("Final release-manifest verificationOutcomes incomplete or mismatched against canonical archives");
    }
    if (vo.windowsInstallerSha256 !== undefined) {
      if (!verifiedInstallerMeta || vo.windowsInstallerSha256 !== verifiedInstallerMeta.sha256) {
        throw new Error("Final release-manifest verificationOutcomes.windowsInstallerSha256 mismatch");
      }
    }
  } else {
    if (manifest.stage !== "build-stage") {
      throw new Error(`Stage-build verification requires manifest.stage === "build-stage", got ${manifest.stage}`);
    }
    const activeRel = manifest.dependencyAudit?.activePlatformInventory?.path;
    if (activeRel !== "licenses/production-dependencies-windows.json") {
      throw new Error(`Stage-build activePlatformInventory must target Windows inventory, got ${activeRel}`);
    }
    const activeRecord = parsedLicenses.get(activeRel);
    if (!activeRecord) {
      throw new Error(`Stage-build activePlatformInventory missing or unverified on disk: ${activeRel}`);
    }
    const declaredActive = manifest.dependencyAudit.activePlatformInventory;
    const sumSame =
      declaredActive.licenseSummary &&
      typeof declaredActive.licenseSummary === "object" &&
      JSON.stringify(Object.entries(declaredActive.licenseSummary).sort((a, b) => a[0].localeCompare(b[0]))) ===
        JSON.stringify(Object.entries(activeRecord.licenseSummary).sort((a, b) => a[0].localeCompare(b[0])));
    if (declaredActive.packageCount !== activeRecord.packageCount || declaredActive.unresolvedCount !== 0 || !sumSame) {
      throw new Error("Stage-build activePlatformInventory summary mismatches verified production audit on disk");
    }
  }

  // 2. Verify CLI tarball contents strictly against manifest & workspace legal/font assets
  const tarEntries = readTarGzEntries(tgzBuf);
  if (tarEntries.length !== manifest.artifacts.cliTarball.entryCount) {
    throw new Error(`CLI tarball entry count mismatch: ${tarEntries.length} !== ${manifest.artifacts.cliTarball.entryCount}`);
  }
  const tarByRel = new Map();
  for (const entry of tarEntries) {
    if (!entry.path.startsWith("package/")) {
      throw new Error(`CLI tarball entry missing package/ root prefix: ${entry.path}`);
    }
    const rel = entry.path.slice("package/".length);
    assertSafeRelativeEntryPath(rel, "CLI tarball package relative");
    if (FORBIDDEN_PATH_SEGMENT_RE.test(rel) || FORBIDDEN_FILE_NAME_RE.test(path.basename(rel))) {
      throw new Error(`Forbidden path inside CLI tarball: ${rel}`);
    }
    const allowed =
      rel === "package.json" ||
      rel === "README.md" ||
      rel === "LICENSE" ||
      rel === "THIRD-PARTY-NOTICES.md" ||
      rel.startsWith("dist/") ||
      rel.startsWith("assets/fonts/");
    if (!allowed) {
      throw new Error(`Unexpected non-allowlisted file in CLI tarball: ${rel}`);
    }
    tarByRel.set(rel, entry);
  }
  const actualTarRels = [...tarByRel.keys()].sort((a, b) => a.localeCompare(b));
  if (JSON.stringify(actualTarRels) !== JSON.stringify(manifest.artifacts.cliTarball.entries)) {
    throw new Error("Actual CLI tarball entries differ from release-manifest.json");
  }
  const fileDigests = manifest.artifacts.cliTarball.fileDigests;
  if (!Array.isArray(fileDigests) || fileDigests.length !== actualTarRels.length) {
    throw new Error("Missing, non-array, or incomplete CLI tarball fileDigests inventory in release-manifest.json");
  }
  const expectedDigests = new Map();
  for (const item of fileDigests) {
    if (!item || typeof item.path !== "string" || expectedDigests.has(item.path)) {
      throw new Error(`Duplicate or invalid fileDigests entry in release-manifest.json: ${item?.path}`);
    }
    expectedDigests.set(item.path, item);
  }
  for (const rel of actualTarRels) {
    const d = expectedDigests.get(rel);
    const e = tarByRel.get(rel);
    if (!d || d.bytes !== e.size || d.sha256 !== sha256Buffer(e.data)) {
      throw new Error(`CLI tarball file digest mismatch with manifest for ${rel}`);
    }
  }

  const packedPkg = JSON.parse(tarByRel.get("package.json").data.toString("utf8"));
  if (
    packedPkg.name !== "@logo-crafter/cli" ||
    packedPkg.version !== cliVersion ||
    packedPkg.bin?.logocrafter !== "./dist/index.js" ||
    packedPkg.scripts?.install ||
    packedPkg.scripts?.postinstall ||
    packedPkg.scripts?.preinstall
  ) {
    throw new Error("Invalid CLI tarball package.json metadata or forbidden lifecycle script");
  }
  if (cliVersion !== "0.1.0") {
    assertWindowsOnlyOsField(packedPkg.os, "CLI tarball package.json");
  }
  const packedIndexJs = tarByRel.get("dist/index.js")?.data.toString("utf8");
  if (!packedIndexJs || !packedIndexJs.startsWith("#!/usr/bin/env node")) {
    throw new Error("CLI tarball dist/index.js missing #!/usr/bin/env node shebang");
  }
  // Exact font hashes + root/CLI legal parity inside CLI tarball
  for (const [fontRel, exp] of Object.entries(EXPECTED_FONT_DIGESTS)) {
    const fEntry = tarByRel.get(fontRel);
    if (!fEntry || fEntry.size !== exp.bytes || sha256Buffer(fEntry.data) !== exp.sha256) {
      throw new Error(`Bundled CLI font hash mismatch: ${fontRel}`);
    }
  }
  for (const [tarRel, repoParts] of [
    ["LICENSE", ["LICENSE"]],
    ["THIRD-PARTY-NOTICES.md", ["THIRD-PARTY-NOTICES.md"]],
    ["README.md", ["packages", "cli", "README.md"]],
  ]) {
    const diskBytes = fs.readFileSync(path.join(resolvedRoot, ...repoParts));
    if (!diskBytes.equals(tarByRel.get(tarRel).data)) {
      throw new Error(`CLI tarball ${tarRel} differs from approved workspace file`);
    }
  }

  // 3. Verify restricted Skill ZIP (no JSZip normalization trust, exact 13 files + digests + permissions + byte parity)
  const skillEntries = readAndVerifyRestrictedSkillZip(zipBuf);
  const skillNames = skillEntries.map((e) => e.path).sort((a, b) => a.localeCompare(b));
  if (JSON.stringify(skillNames) !== JSON.stringify([...EXPECTED_SKILL_ARCHIVE_PATHS])) {
    throw new Error(
      `Skill ZIP inventory mismatch: got [${skillNames.join(", ")}], expected [${EXPECTED_SKILL_ARCHIVE_PATHS.join(", ")}]`,
    );
  }

  const skillManifestEntries = manifest.artifacts.skillArchive.entries;
  if (!Array.isArray(skillManifestEntries) || skillManifestEntries.length !== EXPECTED_SKILL_ARCHIVE_PATHS.length) {
    throw new Error("Missing or incomplete skillArchive.entries inventory in release-manifest.json");
  }
  const manifestSkillByPath = new Map();
  for (const item of skillManifestEntries) {
    if (!item || typeof item.path !== "string" || manifestSkillByPath.has(item.path)) {
      throw new Error(`Duplicate or invalid skillArchive.entries record: ${item?.path}`);
    }
    manifestSkillByPath.set(item.path, item);
  }
  for (const member of skillEntries) {
    const mEntry = manifestSkillByPath.get(member.path);
    if (!mEntry || mEntry.bytes !== member.size || mEntry.sha256 !== member.sha256) {
      throw new Error(`Skill ZIP member digest/size mismatch with manifest for ${member.path}`);
    }
    const expectedPerm = member.path === "logo-crafter/scripts/check-tool.mjs" ? 0o755 : 0o644;
    if (member.unixPermissions !== 0 && member.unixPermissions !== expectedPerm) {
      throw new Error(`Unexpected UNIX permission (0o${member.unixPermissions.toString(8)}) for ${member.path}`);
    }
    let expectedDiskPath;
    if (member.path.startsWith("logo-crafter/")) {
      const coreRel = member.path.slice("logo-crafter/".length);
      if (coreRel === "scripts/check-tool.mjs") {
        const text = member.data.toString("utf8");
        if (text.includes("packages/cli/src") || text.includes("poc/")) {
          throw new Error(`Forbidden workspace source reference in Skill helper ${member.path}`);
        }
      } else if (coreRel.endsWith(".md")) {
        const text = member.data.toString("utf8");
        if (/(?:import|require)\s*\(?["'][^"']*(?:packages\/cli\/src|poc\/)/i.test(text)) {
          throw new Error(`Forbidden workspace runtime import inside Skill doc ${member.path}`);
        }
      }
      expectedDiskPath = path.join(resolvedRoot, "skills", "logo-crafter", ...coreRel.split("/"));
    } else if (member.path === "LICENSE") {
      expectedDiskPath = path.join(resolvedRoot, "LICENSE");
    } else if (member.path === "THIRD-PARTY-NOTICES.md") {
      expectedDiskPath = path.join(resolvedRoot, "THIRD-PARTY-NOTICES.md");
    } else if (member.path === "README.md") {
      expectedDiskPath = path.join(resolvedRoot, "scripts", "release-assets", "SKILL-DISTRIBUTION-README.md");
    }
    const diskBytes = fs.readFileSync(expectedDiskPath);
    if (!diskBytes.equals(member.data)) {
      throw new Error(`Skill ZIP member ${member.path} is not byte-identical to workspace file`);
    }
  }

  return {
    ok: true,
    mode,
    releaseReady: mode === "final",
    version: cliVersion,
    cliEntries: actualTarRels.length,
    cliSha256: tgzHash,
    cliSriSha512: actualCliSriSha512,
    skillEntries: skillEntries.length,
    skillSha256: zipHash,
    windowsInstaller: verifiedInstallerMeta,
    checksumCount: sumMap.size,
  };
}

export async function verifyReleaseArtifacts(options = {}) {
  return verifyReleaseArtifactsSync(options);
}

async function main() {
  const cliVersion = readTargetCliPackageMeta(DEFAULT_REPO_ROOT).version;
  let releaseDir = path.join(DEFAULT_REPO_ROOT, ".out", "release", `v${cliVersion}`);
  let json = false;
  let mode = "final";
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--release-dir") releaseDir = path.resolve(argv[++i]);
    else if (argv[i] === "--stage-build") mode = "stage-build";
    else if (argv[i] === "--final") mode = "final";
    else if (argv[i] === "--json") json = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  const summary = await verifyReleaseArtifacts({ releaseDir, mode });
  if (json) {
    process.stdout.write(JSON.stringify(summary) + "\n");
  } else {
    console.log("Release verification passed:", JSON.stringify(summary));
  }
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err?.message ?? String(err));
    process.exitCode = 1;
  });
}
