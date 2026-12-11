import fs from "node:fs";
import path from "node:path";
import { AppError } from "../errors/codes.js";
import { atomicWriteFileSync, ensureDirSafe } from "../storage/fs-safe.js";
import {
  assertExternalDirOutsideRepo,
  assertExternalFileOutsideRepo,
  getProtectedWorkspaceRoots,
} from "./paths.js";

export type CredentialSource = "env" | "external-file" | "canonical-store";

export interface CloudflareCredentials {
  accountId: string;
  apiToken: string;
  source: CredentialSource;
}

export interface LoadCredentialsOptions {
  env?: NodeJS.ProcessEnv;
  workspaceRoots?: readonly string[];
  stateDirectory?: string;
}

const PLACEHOLDER_RE = /^(?:\[REDACTED\]|<[A-Z0-9_-]+>|placeholder|example|your[_-])/i;
const MAX_CREDENTIAL_VALUE_LENGTH = 512;

export function isValidCredentialValue(v: string | undefined): v is string {
  if (!v) return false;
  const t = v.trim();
  return (
    t.length >= 8 &&
    t.length <= MAX_CREDENTIAL_VALUE_LENGTH &&
    !PLACEHOLDER_RE.test(t) &&
    !/[\s\u0000-\u001F\u007F]/.test(t)
  );
}

export function validateCredentialValue(value: string | undefined, label: string): string {
  if (!value || value.trim().length === 0) {
    throw new AppError("INVALID_INPUT", `${label} must not be empty.`);
  }
  const trimmed = value.trim();
  if (trimmed.length < 8 || trimmed.length > MAX_CREDENTIAL_VALUE_LENGTH) {
    throw new AppError(
      "INVALID_INPUT",
      `${label} must be between 8 and ${MAX_CREDENTIAL_VALUE_LENGTH} characters.`,
    );
  }
  if (PLACEHOLDER_RE.test(trimmed)) {
    throw new AppError("INVALID_INPUT", `${label} must not be a placeholder value.`);
  }
  if (/[\s\u0000-\u001F\u007F]/.test(trimmed)) {
    throw new AppError(
      "INVALID_INPUT",
      `${label} must not contain whitespace or control characters.`,
    );
  }
  return trimmed;
}

function isValidValue(v: string | undefined): v is string {
  return isValidCredentialValue(v);
}

function unquoteValue(raw: string): string {
  const t = raw.trim();
  if (
    t.length >= 2 &&
    ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
}

/**
 * Parse key-value or JSON external credentials text cleanly without echoing raw text.
 */
export function parseCredentialsText(rawText: string): {
  accountId?: string;
  apiToken?: string;
} {
  const trimmed = rawText.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const getStr = (keys: string[]): string | undefined => {
        for (const k of keys) {
          const val = parsed[k];
          if (typeof val === "string" && val.trim().length > 0) return val.trim();
        }
        return undefined;
      };
      return {
        accountId: getStr([
          "LOGO_CRAFTER_CLOUDFLARE_ACCOUNT_ID",
          "CLOUDFLARE_ACCOUNT_ID",
          "accountId",
          "account_id",
        ]),
        apiToken: getStr([
          "LOGO_CRAFTER_CLOUDFLARE_API_TOKEN",
          "CLOUDFLARE_API_TOKEN",
          "apiToken",
          "api_token",
        ]),
      };
    } catch {
      throw new AppError("MISSING_CREDENTIALS", "External credentials file contains malformed JSON.");
    }
  }

  let accountId: string | undefined;
  let apiToken: string | undefined;

  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith("#")) continue;
    const eq = clean.indexOf("=");
    if (eq <= 0) continue;
    const key = clean
      .slice(0, eq)
      .replace(/^export\s+/i, "")
      .trim()
      .toUpperCase();
    const val = unquoteValue(clean.slice(eq + 1));

    if (
      key === "LOGO_CRAFTER_CLOUDFLARE_ACCOUNT_ID" ||
      key === "CLOUDFLARE_ACCOUNT_ID" ||
      key === "ACCOUNT_ID"
    ) {
      accountId = val;
    } else if (
      key === "LOGO_CRAFTER_CLOUDFLARE_API_TOKEN" ||
      key === "CLOUDFLARE_API_TOKEN" ||
      key === "API_TOKEN"
    ) {
      apiToken = val;
    }
  }

  return { accountId, apiToken };
}

function readExternalCredentialFile(
  filePath: string,
  forbiddenRoots: readonly string[],
  source: CredentialSource,
): CloudflareCredentials {
  const verifiedRealPath = assertExternalFileOutsideRepo(filePath, forbiddenRoots);
  let rawText: string;
  try {
    rawText = fs.readFileSync(verifiedRealPath, "utf8");
  } catch {
    throw new AppError(
      "MISSING_CREDENTIALS",
      "Unable to read external credentials file safely.",
    );
  }
  const parsed = parseCredentialsText(rawText);
  if (!isValidValue(parsed.accountId) || !isValidValue(parsed.apiToken)) {
    throw new AppError(
      "MISSING_CREDENTIALS",
      "External credentials file is missing valid Cloudflare credentials.",
    );
  }
  return {
    accountId: parsed.accountId,
    apiToken: parsed.apiToken,
    source,
  };
}

/**
 * Load Cloudflare credentials strictly from process env or an external file outside workspace roots.
 */
export function loadCloudflareCredentials(
  options: LoadCredentialsOptions = {},
): CloudflareCredentials {
  const env = options.env ?? process.env;
  const roots =
    options.workspaceRoots && options.workspaceRoots.length > 0
      ? options.workspaceRoots
      : getProtectedWorkspaceRoots(process.cwd());

  const envAccountId =
    env.LOGO_CRAFTER_CLOUDFLARE_ACCOUNT_ID?.trim() || env.CLOUDFLARE_ACCOUNT_ID?.trim() || undefined;
  const envApiToken =
    env.LOGO_CRAFTER_CLOUDFLARE_API_TOKEN?.trim() || env.CLOUDFLARE_API_TOKEN?.trim() || undefined;

  if (envAccountId !== undefined || envApiToken !== undefined) {
    if (!isValidValue(envAccountId) || !isValidValue(envApiToken)) {
      throw new AppError(
        "MISSING_CREDENTIALS",
        "Environment Cloudflare credentials are incomplete or contain placeholders.",
      );
    }
    return {
      accountId: envAccountId.trim(),
      apiToken: envApiToken.trim(),
      source: "env",
    };
  }

  const explicitFile = env.LOGO_CRAFTER_CREDENTIALS_FILE?.trim();
  if (explicitFile) {
    return readExternalCredentialFile(explicitFile, roots, "external-file");
  }

  if (options.stateDirectory) {
    const candidate = path.join(options.stateDirectory, "credentials.txt");
    let hasEntry = false;
    try {
      fs.lstatSync(candidate);
      hasEntry = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
        throw new AppError(
          "MISSING_CREDENTIALS",
          "Unable to inspect canonical credentials store safely.",
        );
      }
    }
    if (hasEntry) {
      return readExternalCredentialFile(candidate, roots, "canonical-store");
    }
  }

  throw new AppError(
    "MISSING_CREDENTIALS",
    "No Cloudflare credentials configured in environment or external file.",
  );
}

export interface WriteCanonicalCredentialsOptions {
  accountId: string;
  apiToken: string;
  stateDirectory: string;
  workspaceRoots?: readonly string[];
}

/**
 * Validate containment & credential format, then atomically write `<stateDirectory>/credentials.txt`
 * with mode `0o600` without touching `ledger.json` or any sibling state files.
 */
export function writeCanonicalCredentials(options: WriteCanonicalCredentialsOptions): {
  credentialsPath: string;
} {
  const cleanAccountId = validateCredentialValue(options.accountId, "Cloudflare Account ID");
  const cleanApiToken = validateCredentialValue(options.apiToken, "Cloudflare API Token");
  const roots =
    options.workspaceRoots && options.workspaceRoots.length > 0
      ? options.workspaceRoots
      : getProtectedWorkspaceRoots(process.cwd());

  const { resolvedDir, resolvedFile } = assertExternalDirOutsideRepo(
    options.stateDirectory,
    roots,
    "credentials.txt",
  );
  ensureDirSafe(resolvedDir);
  assertExternalDirOutsideRepo(options.stateDirectory, roots, "credentials.txt");

  const payload =
    "# Logo Crafter canonical Cloudflare Workers AI credentials\n" +
    `CLOUDFLARE_ACCOUNT_ID=${cleanAccountId}\n` +
    `CLOUDFLARE_API_TOKEN=${cleanApiToken}\n`;

  atomicWriteFileSync(resolvedFile, payload, 0o600);
  return { credentialsPath: resolvedFile };
}

export interface ClearCanonicalCredentialsOptions {
  stateDirectory: string;
  workspaceRoots?: readonly string[];
}

/**
 * Safely remove `<stateDirectory>/credentials.txt` outside workspace roots without touching `ledger.json`.
 */
export function clearCanonicalCredentials(options: ClearCanonicalCredentialsOptions): {
  removed: boolean;
} {
  const roots =
    options.workspaceRoots && options.workspaceRoots.length > 0
      ? options.workspaceRoots
      : getProtectedWorkspaceRoots(process.cwd());

  const { resolvedFile } = assertExternalDirOutsideRepo(
    options.stateDirectory,
    roots,
    "credentials.txt",
  );

  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(resolvedFile);
  } catch (err) {
    if ((err as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      return { removed: false };
    }
    throw new AppError("IO_ERROR", "Unable to inspect canonical credentials store safely.");
  }

  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw new AppError(
      "FORBIDDEN_IN_REPO_CREDENTIALS",
      "Credentials file target must be a regular file.",
    );
  }

  try {
    fs.rmSync(resolvedFile, { force: false });
  } catch {
    throw new AppError("IO_ERROR", "Failed to remove canonical credentials file safely.");
  }

  return { removed: true };
}
