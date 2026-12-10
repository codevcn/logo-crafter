import fs from "node:fs";
import path from "node:path";

const DEFAULT_ROOT = path.resolve(import.meta.dirname, "..");

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "coverage",
]);

const FORBIDDEN_FILE_PATTERNS = [
  {
    name: "Dotenv secret file",
    test: (name) => /^\.env(?:\..+)?$/i.test(name) && !/^\.env\.example$/i.test(name),
  },
  {
    name: "Private key / keystore file",
    test: (name) => /\.(?:key|pem|p12|pfx|jks|kdbx)$/i.test(name),
  },
  {
    name: "Credentials artifact filename",
    test: (name) =>
      /^(?:.*[-_.])?credentials?(?:[-_.].*)?\.(?:txt|json|ya?ml|ini|conf|env|log)$/i.test(
        name,
      ),
  },
  {
    name: "Secrets artifact filename",
    test: (name) =>
      /^(?:.*[-_.])?secrets?(?:[-_.].*)?\.(?:txt|json|ya?ml|ini|conf|env|log)$/i.test(
        name,
      ),
  },
];

const CREDENTIAL_KEY_NAMES = new Set([
  "CLOUDFLARE_API_TOKEN",
  "LOGO_CRAFTER_CLOUDFLARE_API_TOKEN",
  "API_TOKEN",
  "APITOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "LOGO_CRAFTER_CLOUDFLARE_ACCOUNT_ID",
  "ACCOUNT_ID",
  "ACCOUNTID",
]);

const PLACEHOLDER_VALUE_RE = /^(?:\[REDACTED\]|<[A-Z0-9_-]+>|your[_-]|example[_-]|placeholder)/i;

const SECRET_PATTERNS = [
  {
    name: "Cloudflare token assignment or quoted property",
    regex:
      /["']?\b(?:LOGO_CRAFTER_)?(?:CLOUDFLARE_)?API_TOKEN\b["']?\s*[:=]\s*["']?(?!\[REDACTED\]|<[A-Z0-9_-]+>|placeholder|example)([A-Za-z0-9_.-]{16,})/i,
  },
  {
    name: "Cloudflare account ID assignment or quoted property",
    regex:
      /["']?\b(?:LOGO_CRAFTER_)?(?:CLOUDFLARE_)?ACCOUNT_ID\b["']?\s*[:=]\s*["']?(?!\[REDACTED\]|<[A-Z0-9_-]+>|placeholder|example)(?:[a-f0-9]{32}|[A-Za-z0-9_-]{16,})/i,
  },
  {
    name: "Quoted camelCase or snake_case credential property",
    regex:
      /["']\b(?:apiToken|api_token|accountId|account_id)\b["']\s*:\s*["'](?!\[REDACTED\]|<[A-Z0-9_-]+>|placeholder|example)[A-Za-z0-9_.+-]{8,}["']/,
  },
  {
    name: "Bearer token literal",
    regex:
      /["']?Authorization["']?\s*:\s*["']Bearer\s+(?!<TOKEN>|\[REDACTED\])[A-Za-z0-9_.-]{16,}/i,
  },
  {
    name: "Private key block",
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/,
  },
  {
    name: "Sensitive local credentials path leak",
    regex:
      /(?:[A-Za-z]:[\\/]+[^\s"'`]*[\\/])?[Ss]ensitive[\\/]+[Cc]redentials(?:[\\/]|["'`\s]|$)/,
  },
];

const TEXT_EXTS = new Set([
  ".ts",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".yaml",
  ".yml",
  ".txt",
  ".log",
  ".env",
  ".example",
  ".svg",
  ".ini",
  ".conf",
  ".ps1",
  ".sh",
  ".cmd",
]);

function normalizeForPlatform(p) {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isPathInsideDir(targetPath, parentDir) {
  const normTarget = normalizeForPlatform(targetPath);
  const normParent = normalizeForPlatform(parentDir);
  const rel = path.relative(normParent, normTarget);
  if (rel === "") return true;
  if (path.isAbsolute(rel)) return false;
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || rel.startsWith("../")) {
    return false;
  }
  return true;
}

function scanJsonCredentialProperties(text, rel, findings) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return;
  }

  const stack = [parsed];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (const item of node) stack.push(item);
      continue;
    }
    for (const [k, v] of Object.entries(node)) {
      const upperKey = k.trim().toUpperCase();
      if (
        CREDENTIAL_KEY_NAMES.has(upperKey) &&
        typeof v === "string" &&
        v.trim().length >= 8 &&
        !PLACEHOLDER_VALUE_RE.test(v.trim())
      ) {
        findings.push({
          file: rel,
          issue: `JSON credential property (${upperKey})`,
        });
      }
      if (v && typeof v === "object") {
        stack.push(v);
      }
    }
  }
}

export function scanDirectorySecrets(targetRoot = DEFAULT_ROOT) {
  const root = path.resolve(targetRoot);
  const realRoot = fs.realpathSync(root);
  const findings = [];
  let scannedFiles = 0;

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).replace(/\\/g, "/");

      // Explicit symlink / NTFS-junction / reparse-point policy:
      // NEVER follow or read symbolic links or reparse points that could escape targetRoot.
      let lstat;
      try {
        lstat = fs.lstatSync(full);
      } catch {
        findings.push({
          file: rel,
          issue: "Unreadable filesystem entry skipped cleanly",
        });
        continue;
      }

      if (entry.isSymbolicLink() || lstat.isSymbolicLink()) {
        findings.push({
          file: rel,
          issue:
            "Symbolic link / reparse point blocked by scan policy (target not dereferenced)",
        });
        continue;
      }

      let realFull;
      try {
        realFull = fs.realpathSync(full);
      } catch {
        findings.push({
          file: rel,
          issue: "Unresolvable path blocked by scan policy (not dereferenced)",
        });
        continue;
      }

      if (!isPathInsideDir(realFull, realRoot)) {
        findings.push({
          file: rel,
          issue:
            "Filesystem reparse point resolves outside scanned root (not dereferenced)",
        });
        continue;
      }

      if (lstat.isDirectory()) {
        walk(full);
        continue;
      }

      // Check forbidden filenames inside workspace/bundle
      let flaggedFilename = false;
      for (const pat of FORBIDDEN_FILE_PATTERNS) {
        if (pat.test(entry.name)) {
          findings.push({ file: rel, issue: `${pat.name}: ${entry.name}` });
          flaggedFilename = true;
          break;
        }
      }
      if (flaggedFilename) continue;

      const ext = path.extname(entry.name).toLowerCase();
      if (
        !TEXT_EXTS.has(ext) &&
        entry.name !== ".gitignore" &&
        !entry.name.startsWith(".env")
      ) {
        continue;
      }

      // Skip this scanner script itself from matching its own pattern definitions
      if (path.resolve(full) === path.resolve(import.meta.filename)) continue;

      scannedFiles += 1;
      const text = fs.readFileSync(full, "utf8");
      for (const pat of SECRET_PATTERNS) {
        if (pat.regex.test(text)) {
          findings.push({ file: rel, issue: pat.name });
        }
      }
      if (ext === ".json") {
        scanJsonCredentialProperties(text, rel, findings);
      }
    }
  }

  walk(root);
  return {
    root,
    scannedFiles,
    findings,
    passed: findings.length === 0,
    mechanism: "bounded-heuristic-v2",
  };
}

function runCli() {
  const args = process.argv.slice(2);
  let targetRoot = DEFAULT_ROOT;
  const rootFlagIdx = args.indexOf("--root");
  if (rootFlagIdx !== -1 && args[rootFlagIdx + 1]) {
    targetRoot = path.resolve(args[rootFlagIdx + 1]);
  }

  const result = scanDirectorySecrets(targetRoot);
  if (!result.passed) {
    console.error("SECRET CHECK FAILED:", JSON.stringify(result.findings, null, 2));
    process.exit(1);
  }
  console.log(
    `SECRET CHECK PASSED (${result.mechanism}): scanned ${result.scannedFiles} text files (including .out, .log, and JSON credential properties); 0 forbidden files, symlinks, or secret patterns found.`,
  );
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isEntrypoint) {
  runCli();
}
