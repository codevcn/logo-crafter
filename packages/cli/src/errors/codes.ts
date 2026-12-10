export const ERROR_EXIT_CODE = {
  INTERNAL_ERROR: 1,
  IO_ERROR: 1,
  INVALID_INPUT: 2,
  FILE_EXISTS: 2,
  FILE_NOT_FOUND: 2,
  ALREADY_INITIALIZED: 2,
  MISSING_CREDENTIALS: 3,
  AUTH_FAILED: 3,
  FORBIDDEN_IN_REPO_CREDENTIALS: 3,
  BUDGET_EXHAUSTED: 4,
  RATE_LIMITED: 4,
  BUDGET_LEDGER_CORRUPT: 4,
  BUDGET_LOCK_TIMEOUT: 4,
  TIMEOUT: 5,
  NETWORK_ERROR: 5,
  API_ERROR: 5,
  MALFORMED_RESPONSE: 5,
  MALFORMED_IMAGE: 5,
} as const;

export type ErrorCode = keyof typeof ERROR_EXIT_CODE;
export type ExitCode = 0 | 1 | 2 | 3 | 4 | 5;

export interface SafeErrorDetails {
  completedOutputs?: Array<{
    path: string;
    width: number;
    height: number;
    format: "png";
    byteSize: number;
  }>;
  usage?: {
    utcDate: string;
    requests: number;
    estimatedUsage: number;
    localTrackedUsage: number;
    providerReportedUsage: null;
    dailyLimit: number;
  };
  accountingUncertain?: boolean;
  providerCodes?: number[];
  reason?: string;
}

/**
 * Typed application error carrying a stable CLI error code, process exit code,
 * retryability flag, and optional sanitized partial-result metadata.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly exitCode: ExitCode;
  readonly retryable: boolean;
  readonly details?: SafeErrorDetails;

  constructor(
    code: ErrorCode,
    message: string,
    options?: { retryable?: boolean; details?: SafeErrorDetails; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AppError";
    this.code = code;
    this.exitCode = ERROR_EXIT_CODE[code];
    this.retryable = options?.retryable ?? false;
    this.details = options?.details;
  }
}

/**
 * Convert an unknown thrown value into a safe AppError without leaking arbitrary
 * internal paths, system messages, or raw provider strings.
 */
export function toSafeAppError(err: unknown): AppError {
  if (err instanceof AppError) {
    return err;
  }
  return new AppError("INTERNAL_ERROR", "An unexpected internal CLI error occurred.", {
    retryable: false,
  });
}
