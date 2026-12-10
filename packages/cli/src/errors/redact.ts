const SECRET_REGEX_REPLACEMENTS: Array<{ regex: RegExp; replacement: string }> = [
  {
    regex: /(["']?Authorization["']?\s*:\s*["']?Bearer\s+)[^\s"',}]+/gi,
    replacement: "$1[REDACTED]",
  },
  {
    regex: /\bBearer\s+[A-Za-z0-9_.-]{12,}/gi,
    replacement: "Bearer [REDACTED]",
  },
  {
    regex:
      /(\b(?:LOGO_CRAFTER_)?(?:CLOUDFLARE_)?(?:API_TOKEN|ACCOUNT_ID)\b\s*[:=]\s*["']?)[^\s"',}]+/gi,
    replacement: "$1[REDACTED]",
  },
  {
    regex:
      /(?:[A-Za-z]:[\\/]+[^\s"'`]*[\\/])?[Ss]ensitive[\\/]+[Cc]redentials(?:[\\/][^\s"'`]*)?/g,
    replacement: "[REDACTED_PATH]",
  },
];

/**
 * Redact known secret values (raw, trimmed, URL-encoded, Base64) and heuristic
 * token/credential patterns from text diagnostics.
 */
export function redactSecrets(input: string, secrets: readonly string[] = []): string {
  let out = input;
  const variants = new Set<string>();

  for (const raw of secrets) {
    const trimmed = raw.trim();
    if (trimmed.length < 4) continue;
    variants.add(raw);
    variants.add(trimmed);
    variants.add(encodeURIComponent(trimmed));
    variants.add(Buffer.from(trimmed, "utf8").toString("base64"));
  }

  // Replace longest variants first to prevent partial remnants.
  const ordered = [...variants].sort((a, b) => b.length - a.length);
  for (const secret of ordered) {
    if (secret.length > 0) {
      out = out.split(secret).join("[REDACTED]");
    }
  }

  for (const rule of SECRET_REGEX_REPLACEMENTS) {
    out = out.replace(rule.regex, rule.replacement);
  }

  return out;
}

/**
 * Strict numeric-only provider error code filter (`0..999999`).
 * Non-numeric strings or arbitrary provider messages are always dropped.
 */
export function summarizeNumericProviderCodes(rawErrors: unknown): number[] {
  if (!Array.isArray(rawErrors)) return [];
  const codes: number[] = [];
  for (const item of rawErrors) {
    if (!item || typeof item !== "object") continue;
    const rawCode = (item as Record<string, unknown>).code;
    if (typeof rawCode === "number" && Number.isInteger(rawCode) && rawCode >= 0 && rawCode <= 999999) {
      codes.push(rawCode);
    } else if (typeof rawCode === "string" && /^[0-9]{1,6}$/.test(rawCode)) {
      const parsed = Number.parseInt(rawCode, 10);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 999999) {
        codes.push(parsed);
      }
    }
    if (codes.length >= 10) break;
  }
  return codes;
}
