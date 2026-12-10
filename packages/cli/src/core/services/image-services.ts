import type { CloudflareCredentials } from "../../config/credentials.js";
import { AppError } from "../../errors/codes.js";
import { inspectImageFile } from "../../image/inspect/inspect-raster.js";
import {
  prepareEditReferences,
  type AutoResizedReferenceMetadata,
} from "../../image/resize/resize-image.js";
import {
  readBoundedRegularFile,
  type LoadedReferenceImage,
} from "../../image/validation/raster.js";
import type { ImageProvider, ProviderImageResponse } from "../../providers/image-provider.js";
import type { QuotaSettlementOutcome } from "../../quota/ledger-schema.js";
import type { QuotaService } from "../../quota/quota-service.js";
import {
  MAX_PROMPT_BYTES,
  MODEL_ID,
  PROVIDER_ID,
} from "../../schemas/constants.js";
import {
  EditCommandInputSchema,
  GenerateCommandInputSchema,
  InspectCommandInputSchema,
  type InspectResult,
  type ProviderMetadata,
  type UsageSummary,
} from "../../schemas/contracts.js";
import { resolveAndPreflightOutputPaths, writeOutputFileSafe } from "../../storage/fs-safe.js";

export interface CompletedOutputArtifact {
  path: string;
  width: number;
  height: number;
  format: "png";
  byteSize: number;
  metadata: ProviderMetadata;
}

export function resolvePromptInput(prompt?: string, promptFile?: string): string {
  if (prompt !== undefined && promptFile !== undefined) {
    throw new AppError("INVALID_INPUT", "Pass either --prompt or --prompt-file, not both.");
  }
  if (promptFile !== undefined) {
    const buf = readBoundedRegularFile(
      promptFile,
      MAX_PROMPT_BYTES,
      "Prompt file must not be empty.",
    );
    const trimmed = buf.toString("utf8").trim();
    if (trimmed.length === 0) {
      throw new AppError("INVALID_INPUT", "Prompt file must not be empty or whitespace only.");
    }
    return trimmed;
  }
  if (prompt === undefined) {
    throw new AppError("INVALID_INPUT", "Either --prompt or --prompt-file must be provided.");
  }
  return prompt;
}

export async function runInspectService(rawInput: unknown): Promise<InspectResult> {
  const parsed = InspectCommandInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError("INVALID_INPUT", "Invalid inspect options.");
  }
  return inspectImageFile(parsed.data.input);
}

function mapDispatchErrorToOutcome(err: unknown): QuotaSettlementOutcome {
  if (err instanceof AppError) {
    if (err.code === "TIMEOUT") return "timeout";
    if (err.code === "MALFORMED_IMAGE" || err.code === "MALFORMED_RESPONSE") return "malformed";
    return "api_error";
  }
  return "api_error";
}

function serializeCompletedOutputs(completed: readonly CompletedOutputArtifact[]) {
  return completed.map((c) => ({
    path: c.path,
    width: c.width,
    height: c.height,
    format: c.format,
    byteSize: c.byteSize,
  }));
}

function tryReadUsageSafely(quotaService: QuotaService, taskId: string): UsageSummary | undefined {
  try {
    return quotaService.getUsageSummary(taskId);
  } catch {
    return undefined;
  }
}

async function settleRemainingConservatively(
  quotaService: QuotaService,
  ids: readonly string[],
  startIdx: number,
  taskId: string,
): Promise<{ usage?: UsageSummary; uncertain: boolean }> {
  let latestUsage = tryReadUsageSafely(quotaService, taskId);
  let uncertain = false;
  for (let j = startIdx; j < ids.length; j++) {
    try {
      latestUsage = await quotaService.settle(ids[j]!, "crashed_unresolved");
    } catch {
      uncertain = true;
    }
  }
  return { usage: latestUsage ?? tryReadUsageSafely(quotaService, taskId), uncertain };
}

async function executeInferenceBatch(params: {
  kind: "generate" | "edit";
  taskId: string;
  round: number;
  prompt: string;
  width: number;
  height: number;
  count: number;
  seed?: number;
  guidance?: number;
  timeoutMs: number;
  output: string;
  dryRun: boolean;
  overwrite: boolean;
  inputPaths?: readonly string[];
  references: readonly LoadedReferenceImage[];
  autoResizedRefs?: readonly AutoResizedReferenceMetadata[];
  quotaService: QuotaService;
  loadCredentials: () => CloudflareCredentials;
  createProvider: (creds: CloudflareCredentials) => ImageProvider;
}): Promise<{
  data: {
    taskId: string;
    round: number;
    provider: typeof PROVIDER_ID;
    model: typeof MODEL_ID;
    dryRun: boolean;
    plannedOutputs?: string[];
    estimatedBatchNeurons?: number;
    outputs?: CompletedOutputArtifact[];
    autoResizedRefs?: readonly AutoResizedReferenceMetadata[];
  };
  usage: UsageSummary;
}> {
  const refDims = params.references.map((r) => ({ width: r.width, height: r.height }));
  const outputPaths = resolveAndPreflightOutputPaths(
    params.output,
    params.count,
    params.overwrite,
    params.inputPaths ?? [],
  );

  if (params.dryRun) {
    const preview = params.quotaService.previewBatchReadOnly({
      taskId: params.taskId,
      round: params.round,
      kind: params.kind,
      width: params.width,
      height: params.height,
      references: refDims,
      count: params.count,
    });
    return {
      data: {
        taskId: params.taskId,
        round: params.round,
        provider: PROVIDER_ID,
        model: MODEL_ID,
        dryRun: true,
        plannedOutputs: outputPaths,
        estimatedBatchNeurons: preview.estimatedBatchNeurons,
        ...(params.autoResizedRefs && params.autoResizedRefs.length > 0
          ? { autoResizedRefs: params.autoResizedRefs }
          : {}),
      },
      usage: preview.projectedUsageAfter,
    };
  }

  const creds = params.loadCredentials();
  const provider = params.createProvider(creds);

  const reserved = await params.quotaService.reserveBatch({
    taskId: params.taskId,
    round: params.round,
    kind: params.kind,
    width: params.width,
    height: params.height,
    references: refDims,
    count: params.count,
  });

  const completedOutputs: CompletedOutputArtifact[] = [];
  let latestUsage: UsageSummary | undefined = reserved.usageSnapshotBefore;

  for (let i = 0; i < params.count; i++) {
    const resId = reserved.reservationIds[i]!;
    const outPath = outputPaths[i]!;
    const conceptSeed = params.seed !== undefined ? params.seed + i : undefined;

    // Step A: Network dispatch with UTC validation right at HTTP boundary
    let providerResult: ProviderImageResponse;
    try {
      providerResult = await provider.dispatchInference({
        prompt: params.prompt,
        width: params.width,
        height: params.height,
        seed: conceptSeed,
        guidance: params.guidance,
        timeoutMs: params.timeoutMs,
        references: params.references,
        beforeNetworkSend: () => params.quotaService.assertDispatchableForCurrentUtcDay(resId),
      });
    } catch (err) {
      let uncertain = false;
      try {
        const rec = params.quotaService.store
          .readValidatedSync()
          .records.find((r) => r.reservationId === resId);
        if (rec?.status === "reserved") {
          latestUsage = await params.quotaService.settle(resId, mapDispatchErrorToOutcome(err));
        } else {
          latestUsage = tryReadUsageSafely(params.quotaService, params.taskId);
        }
      } catch {
        uncertain = true;
        latestUsage = undefined;
      }

      const trailing = await settleRemainingConservatively(
        params.quotaService,
        reserved.reservationIds,
        i + 1,
        params.taskId,
      );

      const appErr =
        err instanceof AppError
          ? err
          : new AppError("NETWORK_ERROR", "Inference execution failed unexpectedly.");
      throw new AppError(appErr.code, appErr.message, {
        retryable: appErr.retryable,
        details: {
          ...appErr.details,
          completedOutputs: serializeCompletedOutputs(completedOutputs),
          ...(uncertain || trailing.uncertain ? { accountingUncertain: true } : {}),
          ...(trailing.usage ?? latestUsage ? { usage: trailing.usage ?? latestUsage } : {}),
        },
      });
    }

    // Step B: Atomic file publication (separated cleanly from quota settlement!)
    try {
      writeOutputFileSafe(outPath, providerResult.pngBuffer, params.overwrite);
    } catch (err) {
      let uncertain = false;
      try {
        latestUsage = await params.quotaService.settle(resId, "post_write_error");
      } catch {
        uncertain = true;
        latestUsage = undefined;
      }
      const trailing = await settleRemainingConservatively(
        params.quotaService,
        reserved.reservationIds,
        i + 1,
        params.taskId,
      );
      const writeErr =
        err instanceof AppError ? err : new AppError("IO_ERROR", "Failed to save output PNG.");
      throw new AppError(writeErr.code, writeErr.message, {
        retryable: false,
        details: {
          completedOutputs: serializeCompletedOutputs(completedOutputs),
          ...(uncertain || trailing.uncertain ? { accountingUncertain: true } : {}),
          ...(trailing.usage ?? latestUsage ? { usage: trailing.usage ?? latestUsage } : {}),
        },
      });
    }

    // Publication succeeded on disk: record immediately before quota settlement.
    completedOutputs.push({
      path: outPath,
      width: providerResult.metadata.width,
      height: providerResult.metadata.height,
      format: "png",
      byteSize: providerResult.pngBuffer.length,
      metadata: providerResult.metadata,
    });

    // Step C: Quota settlement after confirmed file publication (never falls back to post_write_error)
    try {
      latestUsage = await params.quotaService.settle(resId, "success");
    } catch (err) {
      const trailing = await settleRemainingConservatively(
        params.quotaService,
        reserved.reservationIds,
        i + 1,
        params.taskId,
      );
      const safeErr =
        err instanceof AppError
          ? err
          : new AppError("BUDGET_LEDGER_CORRUPT", "Failed to persist quota settlement after file publication.");
      throw new AppError(safeErr.code, safeErr.message, {
        retryable: false,
        details: {
          completedOutputs: serializeCompletedOutputs(completedOutputs),
          accountingUncertain: true,
          ...(trailing.usage ? { usage: trailing.usage } : {}),
        },
      });
    }
  }

  return {
    data: {
      taskId: params.taskId,
      round: params.round,
      provider: PROVIDER_ID,
      model: MODEL_ID,
      dryRun: false,
      outputs: completedOutputs,
      ...(params.autoResizedRefs && params.autoResizedRefs.length > 0
        ? { autoResizedRefs: params.autoResizedRefs }
        : {}),
    },
    usage: latestUsage!,
  };
}

export async function runGenerateService(params: {
  rawInput: unknown;
  quotaService: QuotaService;
  loadCredentials: () => CloudflareCredentials;
  createProvider: (creds: CloudflareCredentials) => ImageProvider;
}) {
  const parsed = GenerateCommandInputSchema.safeParse(params.rawInput);
  if (!parsed.success) {
    throw new AppError(
      "INVALID_INPUT",
      parsed.error.issues[0]?.message ?? "Invalid generate options.",
    );
  }
  const d = parsed.data;
  return executeInferenceBatch({
    kind: "generate",
    taskId: d.taskId,
    round: d.round,
    prompt: d.prompt,
    width: d.width,
    height: d.height,
    count: d.count,
    seed: d.seed,
    guidance: d.guidance,
    timeoutMs: d.timeoutMs,
    output: d.output,
    dryRun: d.dryRun,
    overwrite: d.overwrite,
    references: [],
    quotaService: params.quotaService,
    loadCredentials: params.loadCredentials,
    createProvider: params.createProvider,
  });
}

export async function runEditService(params: {
  rawInput: unknown;
  quotaService: QuotaService;
  loadCredentials: () => CloudflareCredentials;
  createProvider: (creds: CloudflareCredentials) => ImageProvider;
}) {
  const parsed = EditCommandInputSchema.safeParse(params.rawInput);
  if (!parsed.success) {
    throw new AppError(
      "INVALID_INPUT",
      parsed.error.issues[0]?.message ?? "Invalid edit options.",
    );
  }
  const d = parsed.data;
  resolveAndPreflightOutputPaths(d.output, 1, d.overwrite, d.inputs);
  const { references, autoResizedRefs } = await prepareEditReferences(d.inputs, d.autoResizeRef);

  return executeInferenceBatch({
    kind: "edit",
    taskId: d.taskId,
    round: d.round,
    prompt: d.prompt,
    width: d.width,
    height: d.height,
    count: 1,
    seed: d.seed,
    guidance: d.guidance,
    timeoutMs: d.timeoutMs,
    output: d.output,
    dryRun: d.dryRun,
    overwrite: d.overwrite,
    inputPaths: d.inputs,
    references,
    autoResizedRefs,
    quotaService: params.quotaService,
    loadCredentials: params.loadCredentials,
    createProvider: params.createProvider,
  });
}
