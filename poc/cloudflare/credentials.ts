import fs from "node:fs";
import path from "node:path";

export interface CloudflareCredentials {
  accountId: string;
  apiToken: string;
  source: "env" | "file";
}

export class CloudflareCredentialError extends Error {
  readonly code: "MISSING_CREDENTIALS" | "FORBIDDEN_IN_REPO_CREDENTIALS";
  constructor(
    code: "MISSING_CREDENTIALS" | "FORBIDDEN_IN_REPO_CREDENTIALS",
    message: string,
  ) {
    super(message);
    this.name = "CloudflareCredentialError";
    this.code = code;
  }
}

const DEFAULT_REPO_ROOT = path.resolve(import.meta.dirname, "../..");

function normalizeForPlatform(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function isPathInsideDir(targetPath: string, parentDir: string): boolean {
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

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function parseCredentialsContent(content: string): {
  accountId?: string;
  apiToken?: string;
} {
  let accountId: string | undefined;
  let apiToken: string | undefined;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([A-Za-z0-9_]+)\s*[:=]\s*(.+)$/);
    if (!match) continue;
    const key = match[1]!.trim().toUpperCase();
    const val = stripWrappingQuotes(match[2]!);
    if (!val) continue;

    if (
      key === "CLOUDFLARE_ACCOUNT_ID" ||
      key === "LOGO_CRAFTER_CLOUDFLARE_ACCOUNT_ID" ||
      key === "ACCOUNT_ID"
    ) {
      accountId = val;
    } else if (
      key === "CLOUDFLARE_API_TOKEN" ||
      key === "LOGO_CRAFTER_CLOUDFLARE_API_TOKEN" ||
      key === "API_TOKEN"
    ) {
      apiToken = val;
    }
  }

  return { accountId, apiToken };
}

export function loadCloudflareCredentials(
  options: {
    credentialsFile?: string;
    env?: NodeJS.ProcessEnv;
    repoRoot?: string;
  } = {},
): CloudflareCredentials {
  const env = options.env ?? process.env;

  const envAccountId =
    env.CLOUDFLARE_ACCOUNT_ID || env.LOGO_CRAFTER_CLOUDFLARE_ACCOUNT_ID
      ? stripWrappingQuotes(
          env.CLOUDFLARE_ACCOUNT_ID ??
            env.LOGO_CRAFTER_CLOUDFLARE_ACCOUNT_ID ??
            "",
        )
      : "";
  const envApiToken =
    env.CLOUDFLARE_API_TOKEN || env.LOGO_CRAFTER_CLOUDFLARE_API_TOKEN
      ? stripWrappingQuotes(
          env.CLOUDFLARE_API_TOKEN ??
            env.LOGO_CRAFTER_CLOUDFLARE_API_TOKEN ??
            "",
        )
      : "";

  if (envAccountId && envApiToken) {
    return {
      accountId: envAccountId,
      apiToken: envApiToken,
      source: "env",
    };
  }

  const filePath =
    options.credentialsFile ?? env.LOGO_CRAFTER_CREDENTIALS_FILE ?? "";
  if (!filePath) {
    throw new CloudflareCredentialError(
      "MISSING_CREDENTIALS",
      "MISSING_CREDENTIALS: Set CLOUDFLARE_ACCOUNT_ID & CLOUDFLARE_API_TOKEN or LOGO_CRAFTER_CREDENTIALS_FILE.",
    );
  }

  let repoRoot: string;
  let resolved: string;
  try {
    repoRoot = path.resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);
    resolved = path.resolve(filePath);
  } catch {
    throw new CloudflareCredentialError(
      "MISSING_CREDENTIALS",
      "MISSING_CREDENTIALS: Invalid external credentials path configuration.",
    );
  }

  if (isPathInsideDir(resolved, repoRoot)) {
    throw new CloudflareCredentialError(
      "FORBIDDEN_IN_REPO_CREDENTIALS",
      "FORBIDDEN_IN_REPO_CREDENTIALS: Credentials file path must reside strictly outside the repository workspace.",
    );
  }

  let lstat: fs.Stats;
  let realTarget: string;
  let realRepoRoot = repoRoot;
  try {
    lstat = fs.lstatSync(resolved);
    realTarget = fs.realpathSync(resolved);
    if (fs.existsSync(repoRoot)) {
      realRepoRoot = fs.realpathSync(repoRoot);
    }
  } catch {
    throw new CloudflareCredentialError(
      "MISSING_CREDENTIALS",
      "MISSING_CREDENTIALS: Configured external credentials source is unavailable or unreadable.",
    );
  }

  if (
    isPathInsideDir(realTarget, repoRoot) ||
    isPathInsideDir(realTarget, realRepoRoot)
  ) {
    throw new CloudflareCredentialError(
      "FORBIDDEN_IN_REPO_CREDENTIALS",
      "FORBIDDEN_IN_REPO_CREDENTIALS: Credentials file or symlink/junction target resolves inside the repository workspace.",
    );
  }

  let isRegularFile = false;
  try {
    isRegularFile = lstat.isFile() || fs.statSync(realTarget).isFile();
  } catch {
    throw new CloudflareCredentialError(
      "MISSING_CREDENTIALS",
      "MISSING_CREDENTIALS: Configured external credentials file metadata could not be verified safely.",
    );
  }

  if (!isRegularFile) {
    throw new CloudflareCredentialError(
      "MISSING_CREDENTIALS",
      "MISSING_CREDENTIALS: Configured external credentials path is not a regular file.",
    );
  }

  let raw: string;
  try {
    raw = fs.readFileSync(realTarget, "utf8");
  } catch {
    throw new CloudflareCredentialError(
      "MISSING_CREDENTIALS",
      "MISSING_CREDENTIALS: Failed to read configured external credentials file.",
    );
  }

  const parsed = parseCredentialsContent(raw);
  const accountId = envAccountId || parsed.accountId || "";
  const apiToken = envApiToken || parsed.apiToken || "";

  if (!accountId || !apiToken) {
    throw new CloudflareCredentialError(
      "MISSING_CREDENTIALS",
      "MISSING_CREDENTIALS: External credentials source does not contain both Account ID and API Token.",
    );
  }

  return {
    accountId,
    apiToken,
    source: "file",
  };
}

export function redactSecrets(
  input: string,
  secrets: readonly (string | undefined)[],
): string {
  const variants = new Set<string>();
  for (const s of secrets) {
    if (!s) continue;
    const trimmed = s.trim();
    for (const candidate of [
      s,
      trimmed,
      encodeURIComponent(s),
      Buffer.from(s, "utf8").toString("base64"),
    ]) {
      if (candidate.length >= 6) {
        variants.add(candidate);
      }
    }
  }

  const ordered = Array.from(variants).sort((a, b) => b.length - a.length);
  let out = input;
  for (const v of ordered) {
    out = out.split(v).join("[REDACTED]");
  }
  return out;
}
