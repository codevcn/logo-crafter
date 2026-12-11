import { Command, CommanderError } from "commander";
import type { LogoCrafterApplication } from "../../composition-root.js";
import { AppError, toSafeAppError, type ExitCode } from "../../errors/codes.js";
import { redactSecrets } from "../../errors/redact.js";
import { CLI_VERSION, IMPLEMENTED_COMMANDS } from "../../schemas/constants.js";
import { emitJsonLine, formatErrorEnvelope, formatSuccessEnvelope } from "../output/json-writer.js";

const KNOWN_COMMANDS = new Set<string>(IMPLEMENTED_COMMANDS);

function parseIntStrict(raw: string, fieldName: string): number {
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new AppError("INVALID_INPUT", `${fieldName} must be an integer.`);
  }
  return Number.parseInt(raw.trim(), 10);
}

function parseFiniteFloatStrict(raw: string, fieldName: string): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new AppError("INVALID_INPUT", `${fieldName} must be a finite number.`);
  }
  return num;
}

/**
 * Resolve sanitized command label strictly from known commands (`unknown-command` fallback)
 * so arbitrary positional strings (possibly containing sensitive data) are never echoed into JSON.
 */
function detectRequestedCommand(argv: readonly string[]): string {
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("-")) {
      return KNOWN_COMMANDS.has(arg) ? arg : "unknown-command";
    }
  }
  return "logocrafter";
}

function printHumanResult(
  app: LogoCrafterApplication,
  command: string,
  data: unknown,
  usage?: unknown,
  warnings?: readonly string[],
): void {
  app.stdout(
    JSON.stringify(
      {
        command,
        data,
        ...(usage ? { usage } : {}),
        ...(warnings && warnings.length > 0 ? { warnings } : {}),
      },
      null,
      2,
    ) + "\n",
  );
}

export function buildCliProgram(
  app: LogoCrafterApplication,
  onCommandComplete: (payload: {
    command: string;
    json: boolean;
    data: unknown;
    usage?: unknown;
    warnings?: string[];
  }) => void,
): Command {
  const program = new Command();
  program
    .name("logocrafter")
    .description("AI Agent-first, Free-first logo creation CLI powered by Cloudflare Workers AI")
    .version(CLI_VERSION)
    .showHelpAfterError(false)
    .exitOverride();

  program.configureOutput({
    writeOut: (str) => {
      app.stdout(str);
    },
    writeErr: () => {
      // Errors are emitted consistently inside runCliWithApp's catch block.
    },
  });

  program
    .command("init")
    .description("One-time bootstrap of the canonical local Logo Crafter quota store")
    .option("--daily-limit <neurons>", "Initial daily Neuron cap (1..5000)", "5000")
    .option("--dry-run", "Validate and preview initialization without writing files", false)
    .option("--json", "Emit machine-readable JSON envelope v1", false)
    .action(async (opts) => {
      const data = await app.init({
        dailyLimitNeurons: parseIntStrict(opts.dailyLimit, "--daily-limit"),
        dryRun: Boolean(opts.dryRun),
      });
      onCommandComplete({ command: "init", json: Boolean(opts.json), data });
    });

  program
    .command("setup")
    .description(
      "Configure Cloudflare Workers AI credentials in the canonical store and auto-initialize quota if needed",
    )
    .option("--stdin", "Read Cloudflare credentials JSON or KEY=VALUE text from stdin", false)
    .option(
      "--skip-verify",
      "Save credentials without running a 0-Neuron Cloudflare verifyAuth check",
      false,
    )
    .option(
      "--daily-limit <neurons>",
      "Initial daily Neuron cap if quota is not initialized yet (1..5000)",
      "5000",
    )
    .option(
      "--clear",
      "Remove canonical-store credentials.txt safely without modifying quota ledger",
      false,
    )
    .option("--json", "Emit machine-readable JSON envelope v1", false)
    .action(async (opts) => {
      const data = await app.setup({
        stdin: Boolean(opts.stdin),
        skipVerify: Boolean(opts.skipVerify),
        dailyLimitNeurons: parseIntStrict(opts.dailyLimit, "--daily-limit"),
        clear: Boolean(opts.clear),
      });
      onCommandComplete({ command: "setup", json: Boolean(opts.json), data });
    });

  program
    .command("doctor")
    .description("Verify Node, sharp, external credentials containment, ledger health, and optional auth")
    .option("--check-auth", "Run read-only Cloudflare API auth and model checks (0 Neurons)", false)
    .option("--json", "Emit machine-readable JSON envelope v1", false)
    .action(async (opts) => {
      const data = await app.doctor({ checkAuth: Boolean(opts.checkAuth) });
      onCommandComplete({ command: "doctor", json: Boolean(opts.json), data });
    });

  program
    .command("capabilities")
    .description("Report implemented commands, limits, and active capabilities")
    .option("--json", "Emit machine-readable JSON envelope v1", false)
    .action((opts) => {
      const data = app.capabilities();
      onCommandComplete({ command: "capabilities", json: Boolean(opts.json), data });
    });

  program
    .command("quota")
    .description("Read-only report of UTC daily and optional per-task quota usage")
    .option("--task-id <id>", "Task identifier to include task-level totals")
    .option("--json", "Emit machine-readable JSON envelope v1", false)
    .action((opts) => {
      const result = app.quota({ taskId: opts.taskId });
      onCommandComplete({
        command: "quota",
        json: Boolean(opts.json),
        data: result,
        usage: result.usage,
      });
    });

  program
    .command("inspect")
    .description("Inspect raster (PNG, JPEG, WebP) or restricted static SVG image metadata")
    .requiredOption("--input <path>", "Path to raster or SVG image file")
    .option("--task-id <id>", "Optional task identifier for trace metadata")
    .option("--json", "Emit machine-readable JSON envelope v1", false)
    .action(async (opts) => {
      const data = await app.inspect({ input: opts.input, taskId: opts.taskId });
      onCommandComplete({ command: "inspect", json: Boolean(opts.json), data });
    });

  program
    .command("generate")
    .description("Generate 1-3 raster PNG logo concepts using FLUX.2 Klein 4B")
    .requiredOption("--task-id <id>", "Stable task identifier")
    .option("--round <n>", "Task round number (1..3)", "1")
    .option("--prompt <text>", "Prompt text")
    .option("--prompt-file <path>", "UTF-8 file containing prompt text")
    .option("--width <px>", "Output width (256..1920)", "1024")
    .option("--height <px>", "Output height (256..1920)", "1024")
    .option("--count <n>", "Number of concepts (1..3)", "1")
    .option("--seed <n>", "Optional deterministic uint32 seed")
    .option("--guidance <n>", "Optional guidance factor (0..30]")
    .option("--timeout-ms <ms>", "Request timeout in milliseconds (100..600000)", "120000")
    .requiredOption("--output <path>", "Output PNG file (count=1) or directory (count>1)")
    .option("--dry-run", "Validate and estimate quota without disk/HTTP side effects", false)
    .option("--overwrite", "Allow replacing existing output files", false)
    .option("--json", "Emit machine-readable JSON envelope v1", false)
    .action(async (opts) => {
      const prompt = app.resolvePrompt(opts.prompt, opts.promptFile);
      const res = await app.generate({
        taskId: opts.taskId,
        round: parseIntStrict(opts.round, "--round"),
        prompt,
        width: parseIntStrict(opts.width, "--width"),
        height: parseIntStrict(opts.height, "--height"),
        count: parseIntStrict(opts.count, "--count"),
        seed: opts.seed !== undefined ? parseIntStrict(opts.seed, "--seed") : undefined,
        guidance:
          opts.guidance !== undefined ? parseFiniteFloatStrict(opts.guidance, "--guidance") : undefined,
        timeoutMs: parseIntStrict(opts.timeoutMs, "--timeout-ms"),
        output: opts.output,
        dryRun: Boolean(opts.dryRun),
        overwrite: Boolean(opts.overwrite),
      });
      onCommandComplete({
        command: "generate",
        json: Boolean(opts.json),
        data: res.data,
        usage: res.usage,
      });
    });

  program
    .command("edit")
    .description("Edit image using 1-4 validated <=512x512 raster references")
    .requiredOption("--task-id <id>", "Stable task identifier")
    .option("--round <n>", "Task round number (1..3)", "1")
    .requiredOption("--input <paths...>", "1 to 4 reference raster image paths")
    .option("--prompt <text>", "Edit prompt text")
    .option("--prompt-file <path>", "UTF-8 file containing edit prompt text")
    .option("--width <px>", "Output width (256..1920)", "1024")
    .option("--height <px>", "Output height (256..1920)", "1024")
    .option("--seed <n>", "Optional deterministic uint32 seed")
    .option("--guidance <n>", "Optional guidance factor (0..30]")
    .option("--timeout-ms <ms>", "Request timeout in milliseconds (100..600000)", "120000")
    .option("--auto-resize-ref", "Opt-in in-memory reference downscale to <=512x512 before dispatch", false)
    .requiredOption("--output <path>", "Output PNG file path")
    .option("--dry-run", "Validate and estimate quota without disk/HTTP side effects", false)
    .option("--overwrite", "Allow replacing existing output file", false)
    .option("--json", "Emit machine-readable JSON envelope v1", false)
    .action(async (opts) => {
      const prompt = app.resolvePrompt(opts.prompt, opts.promptFile);
      const res = await app.edit({
        taskId: opts.taskId,
        round: parseIntStrict(opts.round, "--round"),
        inputs: Array.isArray(opts.input) ? opts.input : [opts.input],
        prompt,
        width: parseIntStrict(opts.width, "--width"),
        height: parseIntStrict(opts.height, "--height"),
        seed: opts.seed !== undefined ? parseIntStrict(opts.seed, "--seed") : undefined,
        guidance:
          opts.guidance !== undefined ? parseFiniteFloatStrict(opts.guidance, "--guidance") : undefined,
        timeoutMs: parseIntStrict(opts.timeoutMs, "--timeout-ms"),
        autoResizeRef: Boolean(opts.autoResizeRef),
        output: opts.output,
        dryRun: Boolean(opts.dryRun),
        overwrite: Boolean(opts.overwrite),
      });
      onCommandComplete({
        command: "edit",
        json: Boolean(opts.json),
        data: res.data,
        usage: res.usage,
      });
    });

  program
    .command("remove-bg")
    .description("Deterministic local edge flood-fill background removal to PNG")
    .requiredOption("--input <path>", "Path to input raster image")
    .requiredOption("--output <path>", "Output PNG path")
    .option("--tolerance <n>", "Color tolerance (1..120)", "30")
    .option("--feather-rings <n>", "Boundary anti-aliasing feather rings (0..5)", "2")
    .option("--clear-pockets", "Opt-in enclosed background pocket clearing (default false)", false)
    .option("--task-id <id>", "Optional task identifier for trace metadata")
    .option("--dry-run", "Validate and preview output without writing files", false)
    .option("--overwrite", "Allow replacing existing output file", false)
    .option("--json", "Emit machine-readable JSON envelope v1", false)
    .action(async (opts) => {
      const res = await app.removeBg({
        input: opts.input,
        output: opts.output,
        tolerance: parseIntStrict(opts.tolerance, "--tolerance"),
        featherRings: parseIntStrict(opts.featherRings, "--feather-rings"),
        clearPockets: Boolean(opts.clearPockets),
        taskId: opts.taskId,
        dryRun: Boolean(opts.dryRun),
        overwrite: Boolean(opts.overwrite),
      });
      onCommandComplete({
        command: "remove-bg",
        json: Boolean(opts.json),
        data: res.data,
        warnings: res.warnings,
      });
    });

  program
    .command("resize")
    .description("Deterministic local raster resize (contain, cover, fill, square-pad) to PNG")
    .requiredOption("--input <path>", "Path to input raster image")
    .requiredOption("--output <path>", "Output PNG path")
    .option("--mode <mode>", "Resize mode: contain | cover | fill | square-pad", "contain")
    .requiredOption("--width <px>", "Target width (16..4096)")
    .requiredOption("--height <px>", "Target height (16..4096)")
    .option("--background <color>", "Background ('transparent', '#RRGGBB', or '#RRGGBBAA')", "transparent")
    .option("--task-id <id>", "Optional task identifier for trace metadata")
    .option("--dry-run", "Validate and preview resize plan without writing files", false)
    .option("--overwrite", "Allow replacing existing output file", false)
    .option("--json", "Emit machine-readable JSON envelope v1", false)
    .action(async (opts) => {
      const res = await app.resize({
        input: opts.input,
        output: opts.output,
        mode: opts.mode,
        width: parseIntStrict(opts.width, "--width"),
        height: parseIntStrict(opts.height, "--height"),
        background: opts.background,
        taskId: opts.taskId,
        dryRun: Boolean(opts.dryRun),
        overwrite: Boolean(opts.overwrite),
      });
      onCommandComplete({
        command: "resize",
        json: Boolean(opts.json),
        data: res.data,
        warnings: res.warnings,
      });
    });

  program
    .command("palette")
    .description("Deterministic local brand palette extraction (JSON or CSS tokens)")
    .requiredOption("--input <path>", "Path to input raster image")
    .option("--max-colors <n>", "Maximum palette colors (1..12)", "5")
    .option("--format <fmt>", "Export token format: json | css", "json")
    .option("--output <path>", "Optional output file path (.json or .css)")
    .option("--task-id <id>", "Optional task identifier for trace metadata")
    .option("--dry-run", "Validate and preview palette extraction without writing files", false)
    .option("--overwrite", "Allow replacing existing output file", false)
    .option("--json", "Emit machine-readable JSON envelope v1", false)
    .action(async (opts) => {
      const res = await app.palette({
        input: opts.input,
        maxColors: parseIntStrict(opts.maxColors, "--max-colors"),
        format: opts.format,
        output: opts.output,
        taskId: opts.taskId,
        dryRun: Boolean(opts.dryRun),
        overwrite: Boolean(opts.overwrite),
      });
      onCommandComplete({
        command: "palette",
        json: Boolean(opts.json),
        data: res.data,
        warnings: res.warnings,
      });
    });

  program
    .command("vectorize")
    .description("Child-process isolated local raster-to-SVG vectorization")
    .requiredOption("--input <path>", "Path to input raster image (<=8 MiB, <=2048px)")
    .requiredOption("--output <path>", "Output SVG path (.svg)")
    .option("--engine <engine>", "Vectorization engine: imagetracer | neplex", "imagetracer")
    .option("--max-colors <n>", "Maximum vector paint colors (2..16)", "10")
    .option("--timeout-ms <ms>", "Worker timeout in milliseconds (100..60000)", "60000")
    .option("--task-id <id>", "Optional task identifier for trace metadata")
    .option("--dry-run", "Validate and preview vectorization without child execution or disk writes", false)
    .option("--overwrite", "Allow replacing existing output file", false)
    .option("--json", "Emit machine-readable JSON envelope v1", false)
    .action(async (opts) => {
      const res = await app.vectorize({
        input: opts.input,
        output: opts.output,
        engine: opts.engine,
        maxColors: parseIntStrict(opts.maxColors, "--max-colors"),
        timeoutMs: parseIntStrict(opts.timeoutMs, "--timeout-ms"),
        taskId: opts.taskId,
        dryRun: Boolean(opts.dryRun),
        overwrite: Boolean(opts.overwrite),
      });
      onCommandComplete({
        command: "vectorize",
        json: Boolean(opts.json),
        data: res.data,
        warnings: res.warnings,
      });
    });

  program
    .command("favicon")
    .description("Generate deterministic multi-size favicon.ico, PWA PNGs, and site.webmanifest")
    .requiredOption("--input <path>", "Path to input raster image (<=16 MiB, <=4096px)")
    .requiredOption("--output <dir>", "Dedicated output directory path")
    .option("--background <color>", "Background ('transparent', '#RRGGBB', or '#RRGGBBAA')", "transparent")
    .option("--padding <ratio>", "Canvas padding ratio per side (0..0.3)")
    .option("--icon-only", "Opt-in icon extraction for lockup logos (default false)", false)
    .option("--name <appName>", "Optional application name for site.webmanifest")
    .option("--task-id <id>", "Optional task identifier for trace metadata")
    .option("--dry-run", "Validate inputs and preflight destination without writing files", false)
    .option("--overwrite", "Replace existing recognized favicon output directory", false)
    .option("--json", "Emit machine-readable JSON envelope v1", false)
    .action(async (opts) => {
      const res = await app.favicon({
        input: opts.input,
        output: opts.output,
        background: opts.background,
        padding:
          opts.padding !== undefined ? parseFiniteFloatStrict(opts.padding, "--padding") : undefined,
        iconOnly: Boolean(opts.iconOnly),
        name: opts.name,
        taskId: opts.taskId,
        dryRun: Boolean(opts.dryRun),
        overwrite: Boolean(opts.overwrite),
      });
      onCommandComplete({
        command: "favicon",
        json: Boolean(opts.json),
        data: res.data,
        warnings: res.warnings,
      });
    });

  program
    .command("brand-kit")
    .description("Generate deterministic Brand Kit (variants, SVG, favicons, social, tokens, A4 PDF, ZIP)")
    .requiredOption("--input <path>", "Path to input raster image (<=16 MiB, <=4096px)")
    .requiredOption("--output <dir>", "Dedicated output directory path")
    .option("--name <brandName>", "Optional brand name (ASCII / Vietnamese NFC & NFD)")
    .option("--tagline <text>", "Optional brand tagline (ASCII / Vietnamese NFC & NFD)")
    .option("--engine <engine>", "Vectorization engine: imagetracer | neplex", "imagetracer")
    .option("--max-colors <n>", "Palette max colors (1..12; vectorize uses max(2, n))", "5")
    .option("--light-bg <hex>", "Opaque hex color for light variant & social backdrop", "#FFFFFF")
    .option("--dark-bg <hex>", "Opaque hex color for dark variant", "#0C0C0B")
    .option("--padding <ratio>", "Optional padding override ratio per side (0..0.3)")
    .option("--icon-only", "Opt-in icon extraction for square icon/favicon/avatar", false)
    .option("--zip", "Include distributable brand-kit.zip archive (default true)")
    .option("--no-zip", "Omit brand-kit.zip archive (outputs 21 files)")
    .option("--timeout-ms <ms>", "Worker timeout in milliseconds (100..180000)", "180000")
    .option("--task-id <id>", "Optional task identifier for trace metadata")
    .option("--dry-run", "Validate inputs, fonts, and preflight destination without writing files", false)
    .option("--overwrite", "Replace existing recognized brand-kit output directory", false)
    .option("--json", "Emit machine-readable JSON envelope v1", false)
    .action(async (opts) => {
      const res = await app.brandKit({
        input: opts.input,
        output: opts.output,
        name: opts.name,
        tagline: opts.tagline,
        engine: opts.engine,
        maxColors: parseIntStrict(opts.maxColors, "--max-colors"),
        lightBg: opts.lightBg,
        darkBg: opts.darkBg,
        padding:
          opts.padding !== undefined ? parseFiniteFloatStrict(opts.padding, "--padding") : undefined,
        iconOnly: Boolean(opts.iconOnly),
        zip: opts.zip !== undefined ? Boolean(opts.zip) : true,
        timeoutMs: parseIntStrict(opts.timeoutMs, "--timeout-ms"),
        taskId: opts.taskId,
        dryRun: Boolean(opts.dryRun),
        overwrite: Boolean(opts.overwrite),
      });
      onCommandComplete({
        command: "brand-kit",
        json: Boolean(opts.json),
        data: res.data,
        warnings: res.warnings,
      });
    });

  return program;
}

/**
 * Execute the CLI cleanly with structured JSON envelope / exit codes `0..5`.
 * Callable directly by offline integration tests without spawning a subprocess.
 */
export async function runCliWithApp(
  argv: readonly string[],
  app: LogoCrafterApplication,
): Promise<ExitCode> {
  const wantJson = argv.includes("--json");
  const wantHelp = argv.includes("--help") || argv.includes("-h");
  const wantVersion = argv.includes("--version") || argv.includes("-V");
  const cmdHint = detectRequestedCommand(argv);
  let captured: { command: string; json: boolean; data: unknown; usage?: unknown; warnings?: string[] } | null = null;

  const program = buildCliProgram(app, (payload) => {
    captured = payload;
  });

  if (wantJson && wantVersion) {
    emitJsonLine(
      app.stdout,
      formatSuccessEnvelope("logocrafter", {
        version: CLI_VERSION,
        implementedCommands: [...IMPLEMENTED_COMMANDS],
      }),
    );
    return 0;
  }

  if (wantJson && wantHelp) {
    if (cmdHint === "unknown-command") {
      const cliErr = new AppError("INVALID_INPUT", "Unknown command requested.");
      emitJsonLine(app.stdout, formatErrorEnvelope(cmdHint, cliErr));
      return cliErr.exitCode;
    }
    const targetCmd =
      cmdHint === "logocrafter"
        ? program
        : program.commands.find((c) => c.name() === cmdHint) ?? program;
    emitJsonLine(
      app.stdout,
      formatSuccessEnvelope(cmdHint, {
        command: cmdHint,
        helpText: targetCmd.helpInformation(),
        implementedCommands: [...IMPLEMENTED_COMMANDS],
      }),
    );
    return 0;
  }

  try {
    await program.parseAsync([...argv]);
    if (captured) {
      const res = captured as {
        command: string;
        json: boolean;
        data: unknown;
        usage?: unknown;
        warnings?: string[];
      };
      if (res.json || wantJson) {
        emitJsonLine(
          app.stdout,
          formatSuccessEnvelope(
            res.command,
            res.data,
            res.usage as Parameters<typeof formatSuccessEnvelope>[2],
            res.warnings ?? [],
          ),
        );
      } else {
        printHumanResult(app, res.command, res.data, res.usage, res.warnings);
      }
    }
    return 0;
  } catch (err) {
    if (err instanceof CommanderError) {
      if (err.code === "commander.helpDisplayed" || err.code === "commander.version") {
        return 0;
      }
      const cliErr = new AppError("INVALID_INPUT", "Invalid CLI command or arguments.");
      if (wantJson) {
        emitJsonLine(app.stdout, formatErrorEnvelope(cmdHint, cliErr));
      } else {
        app.stderr(`${cliErr.code}: ${cliErr.message}\n`);
      }
      return cliErr.exitCode;
    }

    const safeErr = toSafeAppError(err);
    if (wantJson) {
      emitJsonLine(app.stdout, formatErrorEnvelope(cmdHint, safeErr));
    } else {
      app.stderr(`${safeErr.code}: ${redactSecrets(safeErr.message)}\n`);
    }
    return safeErr.exitCode;
  }
}
