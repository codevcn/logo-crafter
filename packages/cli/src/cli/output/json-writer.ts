import type { AppError } from "../../errors/codes.js";
import { redactSecrets } from "../../errors/redact.js";
import { SCHEMA_VERSION } from "../../schemas/constants.js";
import type { ErrorEnvelope, SuccessEnvelope, UsageSummary } from "../../schemas/contracts.js";

export function formatSuccessEnvelope<T>(
  command: string,
  data: T,
  usage?: UsageSummary,
  warnings: string[] = [],
): SuccessEnvelope<T> {
  return {
    schemaVersion: SCHEMA_VERSION,
    success: true,
    command,
    data,
    ...(usage ? { usage } : {}),
    warnings,
  };
}

export function formatErrorEnvelope(
  command: string,
  error: AppError,
  warnings: string[] = [],
): ErrorEnvelope {
  return {
    schemaVersion: SCHEMA_VERSION,
    success: false,
    command,
    error: {
      code: error.code,
      message: redactSecrets(error.message),
      retryable: error.retryable,
      ...(error.details ? { details: error.details as Record<string, unknown> } : {}),
    },
    warnings,
  };
}

export function emitJsonLine(writeFn: (text: string) => void, payload: unknown): void {
  writeFn(JSON.stringify(payload, null, 2) + "\n");
}
