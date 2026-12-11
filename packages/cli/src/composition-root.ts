import {
  isInteractiveCredentialTty,
  promptCredentialsTty,
  readBoundedStdinCredentialsText,
  type TtyReadableStream,
} from "./cli/prompts/credential-prompt.js";
import {
  loadCloudflareCredentials,
  type CloudflareCredentials,
  type LoadCredentialsOptions,
} from "./config/credentials.js";
import { getProtectedWorkspaceRoots, resolveCanonicalStateDir } from "./config/paths.js";
import {
  resolvePromptInput,
  runEditService,
  runGenerateService,
  runInspectService,
} from "./core/services/image-services.js";
import {
  runBrandKitService,
  runFaviconService,
} from "./core/services/brand-kit-services.js";
import {
  runPaletteService,
  runRemoveBgService,
  runResizeService,
  runVectorizeService,
} from "./core/services/image-processing-services.js";
import {
  runCapabilitiesService,
  runDoctorService,
  runInitService,
  runQuotaService,
  runSetupService,
} from "./core/services/system-services.js";
import { CloudflareFluxProvider } from "./providers/cloudflare/cloudflare-provider.js";
import { NATIVE_FETCH_TRANSPORT, type HttpTransport } from "./providers/cloudflare/http.js";
import type { ImageProvider } from "./providers/image-provider.js";
import { QuotaService, SYSTEM_CLOCK, type Clock } from "./quota/quota-service.js";

export interface ApplicationDependencies {
  /**
   * For offline tests ONLY via direct JS constructor/factory DI.
   * Production entrypoints leave this undefined so canonical OS state dir is resolved.
   */
  stateDirectory?: string;
  transport?: HttpTransport;
  clock?: Clock;
  env?: NodeJS.ProcessEnv;
  workspaceRoots?: readonly string[];
  credentialsLoader?: (opts?: LoadCredentialsOptions) => CloudflareCredentials;
  providerFactory?: (creds: CloudflareCredentials, transport: HttpTransport) => ImageProvider;
  isPidAlive?: (pid: number) => boolean;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  stdin?: TtyReadableStream;
  readStdinText?: () => Promise<string>;
  promptCredentials?: () => Promise<{ accountId: string; apiToken: string }>;
  isInteractiveTty?: () => boolean;
  workerImportUrls?: readonly string[];
}

export interface LogoCrafterApplication {
  readonly stateDirectory: string;
  readonly quotaService: QuotaService;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  init(rawInput: unknown): ReturnType<typeof runInitService>;
  setup(rawInput: unknown): ReturnType<typeof runSetupService>;
  doctor(rawInput: unknown): ReturnType<typeof runDoctorService>;
  capabilities(): ReturnType<typeof runCapabilitiesService>;
  quota(rawInput: unknown): ReturnType<typeof runQuotaService>;
  inspect(rawInput: unknown): ReturnType<typeof runInspectService>;
  generate(rawInput: unknown): ReturnType<typeof runGenerateService>;
  edit(rawInput: unknown): ReturnType<typeof runEditService>;
  removeBg(rawInput: unknown): ReturnType<typeof runRemoveBgService>;
  resize(rawInput: unknown): ReturnType<typeof runResizeService>;
  palette(rawInput: unknown): ReturnType<typeof runPaletteService>;
  vectorize(rawInput: unknown): ReturnType<typeof runVectorizeService>;
  favicon(rawInput: unknown): ReturnType<typeof runFaviconService>;
  brandKit(rawInput: unknown): ReturnType<typeof runBrandKitService>;
  resolvePrompt(prompt?: string, promptFile?: string): string;
}

/**
 * Plain factory composition root (`O10`, no external DI framework).
 * Production callers omit options and strictly resolve the canonical OS directory.
 */
export function createApplication(deps: ApplicationDependencies = {}): LogoCrafterApplication {
  const env = deps.env ?? process.env;
  const stateDirectory = deps.stateDirectory ?? resolveCanonicalStateDir();
  const transport = deps.transport ?? NATIVE_FETCH_TRANSPORT;
  const clock = deps.clock ?? SYSTEM_CLOCK;
  const workspaceRoots = deps.workspaceRoots ?? getProtectedWorkspaceRoots(process.cwd());

  const quotaService = new QuotaService(stateDirectory, {
    clock,
    isPidAlive: deps.isPidAlive,
  });

  const loadCredentials = (opts?: LoadCredentialsOptions) =>
    deps.credentialsLoader
      ? deps.credentialsLoader({
          env,
          workspaceRoots,
          stateDirectory,
          ...opts,
        })
      : loadCloudflareCredentials({
          env,
          workspaceRoots,
          stateDirectory,
          ...opts,
        });

  const createProvider = (creds: CloudflareCredentials): ImageProvider =>
    deps.providerFactory
      ? deps.providerFactory(creds, transport)
      : new CloudflareFluxProvider({ credentials: creds, transport });

  const stdout = deps.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = deps.stderr ?? ((text: string) => process.stderr.write(text));
  const stdinStream = deps.stdin ?? (process.stdin as TtyReadableStream);
  const readStdinText =
    deps.readStdinText ?? (() => readBoundedStdinCredentialsText(stdinStream));
  const promptCredentials =
    deps.promptCredentials ?? (() => promptCredentialsTty({ stdin: stdinStream, stderr }));
  const isInteractiveTty =
    deps.isInteractiveTty ??
    (() =>
      deps.stdin
        ? Boolean(deps.stdin.isTTY === true)
        : isInteractiveCredentialTty(process.stdin, process.stderr, process.stdout));

  return {
    stateDirectory,
    quotaService,
    stdout,
    stderr,
    init: (rawInput) => runInitService(quotaService, rawInput),
    setup: (rawInput) =>
      runSetupService({
        stateDirectory,
        workspaceRoots,
        quotaService,
        createProvider,
        readStdinText,
        promptCredentials,
        isInteractiveTty,
        rawInput,
      }),
    doctor: (rawInput) =>
      runDoctorService({
        quotaService,
        loadCredentials,
        createProvider,
        rawInput,
      }),
    capabilities: () => runCapabilitiesService(),
    quota: (rawInput) => runQuotaService(quotaService, rawInput),
    inspect: (rawInput) => runInspectService(rawInput),
    generate: (rawInput) =>
      runGenerateService({
        rawInput,
        quotaService,
        loadCredentials,
        createProvider,
      }),
    edit: (rawInput) =>
      runEditService({
        rawInput,
        quotaService,
        loadCredentials,
        createProvider,
      }),
    removeBg: (rawInput) => runRemoveBgService(rawInput),
    resize: (rawInput) => runResizeService(rawInput),
    palette: (rawInput) => runPaletteService(rawInput),
    vectorize: (rawInput) =>
      runVectorizeService(rawInput, { workerImportUrls: deps.workerImportUrls }),
    favicon: (rawInput) => runFaviconService(rawInput),
    brandKit: (rawInput) =>
      runBrandKitService(rawInput, { workerImportUrls: deps.workerImportUrls }),
    resolvePrompt: (prompt, promptFile) => resolvePromptInput(prompt, promptFile),
  };
}
