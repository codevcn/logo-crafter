import fs from "node:fs";
import { createRequire } from "node:module";
import sharp from "sharp";
import {
  clearCanonicalCredentials,
  parseCredentialsText,
  validateCredentialValue,
  writeCanonicalCredentials,
  type CloudflareCredentials,
  type LoadCredentialsOptions,
} from "../../config/credentials.js";
import { assertExternalDirOutsideRepo } from "../../config/paths.js";
import { AppError } from "../../errors/codes.js";
import type { ImageProvider } from "../../providers/image-provider.js";
import type { QuotaService } from "../../quota/quota-service.js";
import {
  CLI_VERSION,
  CENTINEURONS_PER_NEURON,
  DEFAULT_APPLE_TOUCH_PADDING,
  DEFAULT_AVATAR_PADDING,
  DEFAULT_BRAND_KIT_TIMEOUT_MS,
  DEFAULT_DAILY_LIMIT_CENTINEURONS,
  DEFAULT_DARK_BACKGROUND,
  DEFAULT_FAVICON_PADDING,
  DEFAULT_LIGHT_BACKGROUND,
  DEFAULT_MAX_REQUESTS_PER_ROUND,
  DEFAULT_MAX_REQUESTS_PER_TASK,
  DEFAULT_MAX_ROUNDS_PER_TASK,
  DEFAULT_PALETTE_MAX_COLORS,
  DEFAULT_REMOVE_BG_FEATHER_RINGS,
  DEFAULT_REMOVE_BG_TOLERANCE,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_VECTORIZE_MAX_COLORS,
  DEFAULT_VECTORIZE_TIMEOUT_MS,
  IMPLEMENTED_COMMANDS,
  INPUT_TILE_CENTINEURONS,
  INSPECT_MAX_BYTES,
  INSPECT_MAX_PIXELS,
  MAX_AUTH_RESPONSE_BYTES,
  MAX_AUTO_RESIZE_SOURCE_DIMENSION,
  MAX_AUTO_RESIZE_SOURCE_PIXELS,
  MAX_BASE64_CHARS,
  MAX_BRAND_INPUT_BYTES,
  MAX_BRAND_INPUT_DIMENSION,
  MAX_BRAND_INPUT_PIXELS,
  MAX_BRAND_KIT_TIMEOUT_MS,
  MAX_BRAND_NAME_BYTES,
  MAX_BRAND_NAME_CODEPOINTS,
  MAX_CONCEPTS_PER_GENERATE,
  MAX_CONFIGURABLE_DAILY_LIMIT_CENTINEURONS,
  MAX_DECODED_IMAGE_BYTES,
  MAX_DECODED_PIXELS,
  MAX_FAVICON_PADDING,
  MAX_FONT_FILE_BYTES,
  MAX_ICO_BYTES,
  MAX_INPUT_BYTES,
  MAX_KIT_ARTIFACTS,
  MAX_KIT_CONTENT_BYTES,
  MAX_KIT_TOTAL_OUTPUT_BYTES,
  MAX_LOCAL_INPUT_BYTES,
  MAX_LOCAL_INPUT_DIMENSION,
  MAX_LOCAL_INPUT_PIXELS,
  MAX_LOCAL_PNG_OUTPUT_BYTES,
  MAX_OUTPUT_DIMENSION,
  MAX_PALETTE_COLORS,
  MAX_PDF_BYTES,
  MAX_PDF_PAGES,
  MAX_PROMPT_BYTES,
  MAX_REFERENCE_DIMENSION,
  MAX_REFERENCE_IMAGES,
  MAX_REFERENCE_PIXELS,
  MAX_REMOVE_BG_FEATHER_RINGS,
  MAX_REMOVE_BG_TOLERANCE,
  MAX_RESIZE_DIMENSION,
  MAX_RESIZE_OUTPUT_PIXELS,
  MAX_RESPONSE_BYTES,
  MAX_SVG_ELEMENTS,
  MAX_SVG_INPUT_BYTES,
  MAX_SVG_NESTING_DEPTH,
  MAX_SVG_OUTPUT_BYTES,
  MAX_TAGLINE_BYTES,
  MAX_TAGLINE_CODEPOINTS,
  MAX_TIMEOUT_MS,
  MAX_TOTAL_REFERENCE_BYTES,
  MAX_VECTORIZE_DIMENSION,
  MAX_VECTORIZE_INPUT_BYTES,
  MAX_VECTORIZE_MAX_COLORS,
  MAX_VECTORIZE_PIXELS,
  MAX_VECTORIZE_TIMEOUT_MS,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_BYTES,
  MAX_ZIP_OUTPUT_BYTES,
  MAX_ZIP_UNCOMPRESSED_BYTES,
  MIN_OUTPUT_DIMENSION,
  MIN_REMOVE_BG_TOLERANCE,
  MIN_RESIZE_DIMENSION,
  MIN_VECTORIZE_MAX_COLORS,
  MODEL_ID,
  OUTPUT_TILE_CENTINEURONS,
  PALETTE_MAX_SAMPLE_PIXELS,
  PROVIDER_ID,
} from "../../schemas/constants.js";
import {
  DoctorCommandInputSchema,
  InitCommandInputSchema,
  QuotaCommandInputSchema,
  SetupCommandInputSchema,
} from "../../schemas/contracts.js";
import { checkBrandKitRuntimeReadiness } from "./brand-kit-services.js";

function checkMinNodeVersion(minMajor: number, minMinor: number): boolean {
  const parts = process.versions.node.split(".").map((n) => Number.parseInt(n, 10));
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

export interface SetupResult {
  configured: boolean;
  cleared: boolean;
  removed?: boolean;
  source: "canonical-store";
  verified: boolean;
  ledgerInitialized: boolean;
  ledgerAlreadyInitialized: boolean;
  dailyLimit?: number | null;
  stateDir: string;
}

export async function runSetupService(params: {
  stateDirectory: string;
  workspaceRoots: readonly string[];
  quotaService: QuotaService;
  createProvider: (creds: CloudflareCredentials) => ImageProvider;
  readStdinText: () => Promise<string>;
  promptCredentials: () => Promise<{ accountId: string; apiToken: string }>;
  isInteractiveTty: () => boolean;
  rawInput: unknown;
}): Promise<SetupResult> {
  const parsed = SetupCommandInputSchema.safeParse(params.rawInput);
  if (!parsed.success) {
    throw new AppError(
      "INVALID_INPUT",
      parsed.error.issues[0]?.message ??
        "Invalid setup options: dailyLimit must be an integer between 1 and 5000.",
    );
  }
  const d = parsed.data;

  // Fail closed on any repo-contained or symlink-traversing state directory before I/O or network.
  assertExternalDirOutsideRepo(params.stateDirectory, params.workspaceRoots, "credentials.txt");

  if (d.clear) {
    const clearRes = clearCanonicalCredentials({
      stateDirectory: params.stateDirectory,
      workspaceRoots: params.workspaceRoots,
    });
    const sentinelExists = fs.existsSync(params.quotaService.store.paths.initSentinelPath);
    const ledgerExists = fs.existsSync(params.quotaService.store.paths.ledgerPath);
    const ledgerInitialized = sentinelExists || ledgerExists;
    return {
      configured: false,
      cleared: true,
      removed: clearRes.removed,
      source: "canonical-store",
      verified: false,
      ledgerInitialized,
      ledgerAlreadyInitialized: ledgerInitialized,
      stateDir: params.stateDirectory,
    };
  }

  let accountId: string;
  let apiToken: string;

  if (d.stdin) {
    const rawText = await params.readStdinText();
    let parsedCreds: { accountId?: string; apiToken?: string };
    try {
      parsedCreds = parseCredentialsText(rawText);
    } catch {
      throw new AppError("INVALID_INPUT", "Invalid credentials input supplied via stdin.");
    }
    accountId = validateCredentialValue(parsedCreds.accountId, "Cloudflare Account ID");
    apiToken = validateCredentialValue(parsedCreds.apiToken, "Cloudflare API Token");
  } else {
    if (!params.isInteractiveTty()) {
      throw new AppError(
        "INVALID_INPUT",
        "Interactive TTY is required when neither --stdin nor --clear is specified. Pass --stdin to supply credentials non-interactively.",
      );
    }
    const prompted = await params.promptCredentials();
    accountId = validateCredentialValue(prompted.accountId, "Cloudflare Account ID");
    apiToken = validateCredentialValue(prompted.apiToken, "Cloudflare API Token");
  }

  let verified = false;
  if (!d.skipVerify) {
    const provider = params.createProvider({
      accountId,
      apiToken,
      source: "canonical-store",
    });
    const ping = await provider.verifyAuth();
    if (!ping.tokenVerifyOk || !ping.modelFound || ping.tokenStatus !== "active") {
      throw new AppError(
        "AUTH_FAILED",
        "Cloudflare credential verification failed: token is not active or lacks Workers AI model access.",
      );
    }
    verified = true;
  }

  writeCanonicalCredentials({
    accountId,
    apiToken,
    stateDirectory: params.stateDirectory,
    workspaceRoots: params.workspaceRoots,
  });

  const sentinelExists = fs.existsSync(params.quotaService.store.paths.initSentinelPath);
  const ledgerExists = fs.existsSync(params.quotaService.store.paths.ledgerPath);

  let ledgerAlreadyInitialized = sentinelExists || ledgerExists;
  let dailyLimit: number | null = null;

  if (!ledgerAlreadyInitialized) {
    try {
      const initRes = await params.quotaService.init({
        dailyLimitNeurons: d.dailyLimitNeurons,
        dryRun: false,
      });
      dailyLimit = initRes.dailyLimit;
      ledgerAlreadyInitialized = false;
    } catch (err) {
      if (err instanceof AppError && err.code === "ALREADY_INITIALIZED") {
        ledgerAlreadyInitialized = true;
      } else {
        throw err;
      }
    }
  }

  if (ledgerAlreadyInitialized) {
    try {
      dailyLimit = params.quotaService.inspectReadOnly().usage.dailyLimit;
    } catch {
      dailyLimit = null;
    }
  }

  return {
    configured: true,
    cleared: false,
    source: "canonical-store",
    verified,
    ledgerInitialized: true,
    ledgerAlreadyInitialized,
    dailyLimit,
    stateDir: params.stateDirectory,
  };
}

export async function runInitService(
  quotaService: QuotaService,
  rawInput: unknown,
): Promise<{
  stateDir: string;
  ledgerPath: string;
  initialized: boolean;
  dailyLimit: number;
  dryRun: boolean;
}> {
  const parsed = InitCommandInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(
      "INVALID_INPUT",
      "Invalid init options: dailyLimit must be an integer between 1 and 5000.",
    );
  }
  return quotaService.init(parsed.data);
}

export function runQuotaService(quotaService: QuotaService, rawInput: unknown) {
  const parsed = QuotaCommandInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError("INVALID_INPUT", "Invalid quota options: check --task-id format.");
  }
  return quotaService.inspectReadOnly(parsed.data.taskId);
}

export function runCapabilitiesService() {
  return {
    version: CLI_VERSION,
    nodeRequired: ">=22.12.0",
    provider: PROVIDER_ID,
    model: MODEL_ID,
    implementedCommands: [...IMPLEMENTED_COMMANDS],
    localOnlyCommands: [
      "inspect",
      "remove-bg",
      "resize",
      "palette",
      "vectorize",
      "favicon",
      "brand-kit",
    ],
    deferredCommands: [],
    outputFormat: "png",
    inspectFormats: ["png", "jpeg", "webp", "svg"],
    vectorizeEngines: ["imagetracer", "neplex"],
    resizeModes: ["contain", "cover", "fill", "square-pad"],
    brandKitTypography: {
      family: "Noto Sans",
      weights: [400, 700],
      license: "OFL-1.1",
      unicodeSupport: ["ASCII", "Vietnamese (NFC & NFD)"],
    },
    accountingUnit: "centiNeurons",
    centiNeuronsPerNeuron: CENTINEURONS_PER_NEURON,
    pricing: {
      inputTileCentiNeurons: INPUT_TILE_CENTINEURONS,
      outputTileCentiNeurons: OUTPUT_TILE_CENTINEURONS,
    },
    limits: {
      minOutputDimension: MIN_OUTPUT_DIMENSION,
      maxOutputDimension: MAX_OUTPUT_DIMENSION,
      maxDecodedPixels: MAX_DECODED_PIXELS,
      maxConceptsPerGenerate: MAX_CONCEPTS_PER_GENERATE,
      maxReferenceImages: MAX_REFERENCE_IMAGES,
      maxReferenceDimension: MAX_REFERENCE_DIMENSION,
      maxReferencePixels: MAX_REFERENCE_PIXELS,
      maxInputBytes: MAX_INPUT_BYTES,
      maxTotalReferenceBytes: MAX_TOTAL_REFERENCE_BYTES,
      maxResponseBytes: MAX_RESPONSE_BYTES,
      maxBase64Chars: MAX_BASE64_CHARS,
      maxDecodedImageBytes: MAX_DECODED_IMAGE_BYTES,
      maxAuthResponseBytes: MAX_AUTH_RESPONSE_BYTES,
      maxPromptBytes: MAX_PROMPT_BYTES,
      inspectMaxBytes: INSPECT_MAX_BYTES,
      inspectMaxPixels: INSPECT_MAX_PIXELS,
      maxLocalInputBytes: MAX_LOCAL_INPUT_BYTES,
      maxLocalInputDimension: MAX_LOCAL_INPUT_DIMENSION,
      maxLocalInputPixels: MAX_LOCAL_INPUT_PIXELS,
      minResizeDimension: MIN_RESIZE_DIMENSION,
      maxResizeDimension: MAX_RESIZE_DIMENSION,
      maxResizeOutputPixels: MAX_RESIZE_OUTPUT_PIXELS,
      maxLocalPngOutputBytes: MAX_LOCAL_PNG_OUTPUT_BYTES,
      maxAutoResizeSourceDimension: MAX_AUTO_RESIZE_SOURCE_DIMENSION,
      maxAutoResizeSourcePixels: MAX_AUTO_RESIZE_SOURCE_PIXELS,
      maxVectorizeInputBytes: MAX_VECTORIZE_INPUT_BYTES,
      maxVectorizeDimension: MAX_VECTORIZE_DIMENSION,
      maxVectorizePixels: MAX_VECTORIZE_PIXELS,
      defaultVectorizeTimeoutMs: DEFAULT_VECTORIZE_TIMEOUT_MS,
      maxVectorizeTimeoutMs: MAX_VECTORIZE_TIMEOUT_MS,
      maxSvgInputBytes: MAX_SVG_INPUT_BYTES,
      maxSvgOutputBytes: MAX_SVG_OUTPUT_BYTES,
      maxSvgElements: MAX_SVG_ELEMENTS,
      maxSvgNestingDepth: MAX_SVG_NESTING_DEPTH,
      defaultRemoveBgTolerance: DEFAULT_REMOVE_BG_TOLERANCE,
      minRemoveBgTolerance: MIN_REMOVE_BG_TOLERANCE,
      maxRemoveBgTolerance: MAX_REMOVE_BG_TOLERANCE,
      defaultRemoveBgFeatherRings: DEFAULT_REMOVE_BG_FEATHER_RINGS,
      maxRemoveBgFeatherRings: MAX_REMOVE_BG_FEATHER_RINGS,
      paletteMaxSamplePixels: PALETTE_MAX_SAMPLE_PIXELS,
      defaultPaletteMaxColors: DEFAULT_PALETTE_MAX_COLORS,
      maxPaletteColors: MAX_PALETTE_COLORS,
      defaultVectorizeMaxColors: DEFAULT_VECTORIZE_MAX_COLORS,
      minVectorizeMaxColors: MIN_VECTORIZE_MAX_COLORS,
      maxVectorizeMaxColors: MAX_VECTORIZE_MAX_COLORS,
      defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
      maxTimeoutMs: MAX_TIMEOUT_MS,
      maxBrandInputBytes: MAX_BRAND_INPUT_BYTES,
      maxBrandInputDimension: MAX_BRAND_INPUT_DIMENSION,
      maxBrandInputPixels: MAX_BRAND_INPUT_PIXELS,
      maxBrandNameBytes: MAX_BRAND_NAME_BYTES,
      maxBrandNameCodepoints: MAX_BRAND_NAME_CODEPOINTS,
      maxTaglineBytes: MAX_TAGLINE_BYTES,
      maxTaglineCodepoints: MAX_TAGLINE_CODEPOINTS,
      maxFontFileBytes: MAX_FONT_FILE_BYTES,
      maxPdfPages: MAX_PDF_PAGES,
      maxPdfBytes: MAX_PDF_BYTES,
      maxIcoBytes: MAX_ICO_BYTES,
      maxZipEntries: MAX_ZIP_ENTRIES,
      maxZipEntryBytes: MAX_ZIP_ENTRY_BYTES,
      maxZipUncompressedBytes: MAX_ZIP_UNCOMPRESSED_BYTES,
      maxZipOutputBytes: MAX_ZIP_OUTPUT_BYTES,
      maxKitArtifacts: MAX_KIT_ARTIFACTS,
      maxKitContentBytes: MAX_KIT_CONTENT_BYTES,
      maxKitTotalOutputBytes: MAX_KIT_TOTAL_OUTPUT_BYTES,
      defaultBrandKitTimeoutMs: DEFAULT_BRAND_KIT_TIMEOUT_MS,
      maxBrandKitTimeoutMs: MAX_BRAND_KIT_TIMEOUT_MS,
      defaultFaviconPadding: DEFAULT_FAVICON_PADDING,
      defaultAppleTouchPadding: DEFAULT_APPLE_TOUCH_PADDING,
      defaultAvatarPadding: DEFAULT_AVATAR_PADDING,
      maxFaviconPadding: MAX_FAVICON_PADDING,
      defaultLightBackground: DEFAULT_LIGHT_BACKGROUND,
      defaultDarkBackground: DEFAULT_DARK_BACKGROUND,
      defaultDailyLimitNeurons: DEFAULT_DAILY_LIMIT_CENTINEURONS / CENTINEURONS_PER_NEURON,
      maxConfigurableDailyLimitNeurons:
        MAX_CONFIGURABLE_DAILY_LIMIT_CENTINEURONS / CENTINEURONS_PER_NEURON,
      maxRequestsPerRound: DEFAULT_MAX_REQUESTS_PER_ROUND,
      maxRoundsPerTask: DEFAULT_MAX_ROUNDS_PER_TASK,
      maxRequestsPerTask: DEFAULT_MAX_REQUESTS_PER_TASK,
    },
  };
}

export async function runDoctorService(params: {
  quotaService: QuotaService;
  loadCredentials: (opts?: LoadCredentialsOptions) => CloudflareCredentials;
  createProvider: (creds: CloudflareCredentials) => ImageProvider;
  rawInput: unknown;
}) {
  const parsed = DoctorCommandInputSchema.safeParse(params.rawInput);
  if (!parsed.success) {
    throw new AppError("INVALID_INPUT", "Invalid doctor options.");
  }

  const nodeOk = checkMinNodeVersion(22, 12);
  const sharpVersion = sharp.versions?.sharp ?? "unknown";
  const sharpOk = typeof sharpVersion === "string" && sharpVersion.length > 0;

  let imagetracerOk = false;
  try {
    const req = createRequire(import.meta.url);
    const loadedTracer = req("imagetracerjs") as { imagedataToSVG?: unknown };
    imagetracerOk = typeof loadedTracer?.imagedataToSVG === "function";
  } catch {
    imagetracerOk = false;
  }

  let neplexOk = false;
  try {
    const loadedNeplex = await import("@neplex/vectorizer");
    neplexOk = typeof loadedNeplex?.vectorize === "function";
  } catch {
    neplexOk = false;
  }

  let credsOk = false;
  let credsSource: string | null = null;
  let credsErrorCode: string | null = null;
  let loadedCreds: CloudflareCredentials | null = null;

  try {
    loadedCreds = params.loadCredentials();
    credsOk = true;
    credsSource = loadedCreds.source;
  } catch (err) {
    if (parsed.data.checkAuth) {
      throw err;
    }
    credsErrorCode = err instanceof AppError ? err.code : "MISSING_CREDENTIALS";
  }

  const sentinelExists = fs.existsSync(params.quotaService.store.paths.initSentinelPath);
  const ledgerExists = fs.existsSync(params.quotaService.store.paths.ledgerPath);
  let ledgerHealthy = false;
  let ledgerInitialized = sentinelExists || ledgerExists;
  let ledgerErrorCode: string | null = null;

  if (!sentinelExists && !ledgerExists) {
    ledgerHealthy = true;
    ledgerInitialized = false;
  } else {
    try {
      params.quotaService.inspectReadOnly();
      ledgerHealthy = true;
    } catch (err) {
      ledgerHealthy = false;
      ledgerErrorCode = err instanceof AppError ? err.code : "BUDGET_LEDGER_CORRUPT";
    }
  }

  let authResult:
    | {
        ok: boolean;
        tokenStatus: string;
        modelFound: boolean;
        modelTask: string;
        accountInfoOk: boolean;
        accountType: string;
        providerReportedUsage: null;
      }
    | undefined;

  if (parsed.data.checkAuth && loadedCreds) {
    const provider = params.createProvider(loadedCreds);
    const ping = await provider.verifyAuth();
    authResult = {
      ok: ping.tokenVerifyOk && ping.modelFound && ping.tokenStatus === "active",
      tokenStatus: ping.tokenStatus,
      modelFound: ping.modelFound,
      modelTask: ping.modelTask,
      accountInfoOk: ping.accountInfoOk,
      accountType: ping.accountType,
      providerReportedUsage: null,
    };
  }

  const aiInferenceReady =
    nodeOk &&
    sharpOk &&
    ledgerHealthy &&
    credsOk &&
    (authResult ? authResult.ok : true);
  const localProcessingReady = nodeOk && sharpOk && imagetracerOk;
  const brandKitChecks = await checkBrandKitRuntimeReadiness();
  const brandKitReady =
    localProcessingReady &&
    brandKitChecks.fonts.ok &&
    brandKitChecks.pdf.ok &&
    brandKitChecks.zip.ok;
  const healthy = aiInferenceReady;

  return {
    healthy,
    readiness: {
      localProcessing: localProcessingReady,
      brandKit: brandKitReady,
      aiInference: aiInferenceReady,
    },
    checks: {
      node: { ok: nodeOk, current: process.versions.node, required: ">=22.12.0" },
      sharp: { ok: sharpOk, version: sharpVersion },
      vectorizers: {
        imagetracer: { ok: imagetracerOk },
        neplex: { ok: neplexOk },
      },
      brandKit: brandKitChecks,
      credentials: {
        ok: credsOk,
        source: credsSource,
        errorCode: credsErrorCode,
      },
      ledger: {
        ok: ledgerHealthy,
        initialized: ledgerInitialized,
        errorCode: ledgerErrorCode,
      },
      ...(authResult ? { auth: authResult } : {}),
    },
  };
}
