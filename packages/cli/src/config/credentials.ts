import fs from "node:fs";
import path from "node:path";
import { AppError } from "../errors/codes.js";
import { assertExternalFileOutsideRepo, getProtectedWorkspaceRoots } from "./paths.js";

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

function isValidValue(v: string | undefined): v is string {
  if (!v) return false;
  const t = v.trim();
  return t.length >= 8 && !PLACEHOLDER_RE.test(t);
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
    let exists = false;
    try {
      exists = fs.existsSync(candidate);
    } catch {
      exists = false;
    }
    if (exists) {
      return readExternalCredentialFile(candidate, roots, "canonical-store");
    }
  }

  throw new AppError(
    "MISSING_CREDENTIALS",
    "No Cloudflare credentials configured in environment or external file.",
  );
}
