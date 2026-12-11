import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildCliProgram, runCliWithApp } from "../../src/cli/commands/register-commands.js";
import { createApplication } from "../../src/composition-root.js";
import { runCapabilitiesService } from "../../src/core/services/system-services.js";
import type { HttpTransport } from "../../src/providers/cloudflare/http.js";
import {
  IMPLEMENTED_COMMANDS,
  MAX_AUTO_RESIZE_SOURCE_DIMENSION,
  MAX_AUTO_RESIZE_SOURCE_PIXELS,
  MAX_INPUT_BYTES,
  MAX_REFERENCE_DIMENSION,
  MAX_REFERENCE_PIXELS,
  MAX_TOTAL_REFERENCE_BYTES,
} from "../../src/schemas/constants.js";
import { createFlatWhiteLogoPng } from "../fixtures/raster-fixtures.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const skillRoot = path.join(repoRoot, "skills", "logo-crafter");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function extractFencedBashBlocks(mdText: string): string[] {
  const blocks: string[] = [];
  const re = /```(?:bash|sh)\r?\n([\s\S]*?)```/g;
  for (const m of mdText.matchAll(re)) {
    blocks.push(m[1]!);
  }
  return blocks;
}

function tokenizeShellLine(line: string): string[] {
  const tokens: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const m of line.matchAll(re)) {
    tokens.push(m[1] ?? m[2] ?? m[3]!);
  }
  return tokens;
}

describe("TASK-005 CLI Contract Parity & Executable Doc Guard", () => {
  it("SKILL-PARITY-01: enforces exact 14 commands, flags, enums, exit codes, and zero internal CLI/PoC runtime imports in skills/logo-crafter", () => {
    const capData = runCapabilitiesService();
    expect(capData.implementedCommands).toEqual([...IMPLEMENTED_COMMANDS]);
    expect(capData.implementedCommands).toHaveLength(14);

    const dummyApp = createApplication({ stateDirectory: os.tmpdir() });
    const program = buildCliProgram(dummyApp, () => {});
    const optionMap = new Map<string, Set<string>>();
    for (const cmd of program.commands) {
      const flags = new Set<string>(["--help", "-h"]);
      for (const opt of cmd.options) {
        if (opt.long) flags.add(opt.long);
        if (opt.short) flags.add(opt.short);
        // Handle Commander boolean negation option like --no-zip
        if (opt.negate && opt.long) {
          flags.add(opt.long);
        }
      }
      if (cmd.name() === "brand-kit") {
        flags.add("--zip");
        flags.add("--no-zip");
      }
      optionMap.set(cmd.name(), flags);
    }

    // Ensure all 14 commands are documented inside cli-workflows.md
    const cliWorkflows = fs.readFileSync(
      path.join(skillRoot, "references", "cli-workflows.md"),
      "utf8",
    );
    for (const cmd of capData.implementedCommands) {
      expect(cliWorkflows).toContain(`\`${cmd}\``);
    }

    // Parse every fenced bash example across SKILL.md and references/*.md
    const docPaths = [
      path.join(skillRoot, "SKILL.md"),
      ...fs
        .readdirSync(path.join(skillRoot, "references"))
        .map((f) => path.join(skillRoot, "references", f)),
    ];

    let cliExampleCount = 0;
    let helperExampleCount = 0;
    const cliWorkflowLines: Array<{ subCmd: string; line: string; tokens: string[] }> = [];

    for (const p of docPaths) {
      const md = fs.readFileSync(p, "utf8");
      for (const block of extractFencedBashBlocks(md)) {
        for (const rawLine of block.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || line.startsWith("#")) continue;
          const tokens = tokenizeShellLine(line);
          if (tokens[0] === "logocrafter") {
            const subCmd = tokens[1]!;
            expect(optionMap.has(subCmd)).toBe(true);
            const allowedFlags = optionMap.get(subCmd)!;
            for (let i = 2; i < tokens.length; i++) {
              const tok = tokens[i]!;
              if (!tok.startsWith("-")) continue;
              const flagName = tok.split("=")[0]!;
              expect(allowedFlags.has(flagName)).toBe(true);
              if (subCmd === "edit") {
                expect(flagName).not.toBe("--count");
              }
              if (flagName === "--engine") {
                expect(capData.vectorizeEngines).toContain(tokens[i + 1]);
              }
              if (flagName === "--mode") {
                expect(capData.resizeModes).toContain(tokens[i + 1]);
              }
              if (flagName === "--format") {
                expect(["json", "css"]).toContain(tokens[i + 1]);
              }
            }
            // Enforce deterministic zero-padded output filename parity across all examples (`A01`).
            expect(line).not.toMatch(/concept-[1-9]\.png/);
            if (p.endsWith("cli-workflows.md")) {
              cliWorkflowLines.push({ subCmd, line, tokens });
            }
            cliExampleCount++;
          } else if (tokens[0] === "node" && tokens[1]?.endsWith("check-tool.mjs")) {
            const allowedHelperFlags = new Set(["--mode", "--cli-path", "--json", "--help", "-h"]);
            for (let i = 2; i < tokens.length; i++) {
              const tok = tokens[i]!;
              const flagName = tok.split("=")[0]!;
              if (tok.startsWith("-")) {
                expect(allowedHelperFlags.has(flagName)).toBe(true);
                if (flagName === "--mode") {
                  expect(["local", "ai", "all"]).toContain(tokens[i + 1]);
                }
              }
            }
            helperExampleCount++;
          }
        }
      }
    }

    expect(cliExampleCount).toBeGreaterThanOrEqual(8);
    expect(helperExampleCount).toBeGreaterThanOrEqual(2);

    // Enforce exact limit parity and raster-only input contract in cli-workflows.md (`A01`, `A08`).
    const toMiB = (bytes: number) => `${bytes / (1024 * 1024)} MiB`;
    expect(cliWorkflows).toContain("concept-01.png");
    expect(cliWorkflows).toContain("restricted static `svg`: `<=4 MiB`");
    expect(cliWorkflows).toContain("16,000,000");
    expect(cliWorkflows).toContain("4,194,304");
    expect(cliWorkflows).toContain("Raster Inputs Only");

    const editWorkflowRow = cliWorkflows
      .split(/\r?\n/)
      .find((rawLine) => rawLine.startsWith("| `edit` |"));
    expect(editWorkflowRow).toBeDefined();
    expect(editWorkflowRow).toContain(`\`<=${toMiB(MAX_INPUT_BYTES)}\``);
    expect(editWorkflowRow).toContain(`\`<=${toMiB(MAX_TOTAL_REFERENCE_BYTES)}\``);
    expect(editWorkflowRow).toContain(`\`<=${MAX_REFERENCE_DIMENSION}x${MAX_REFERENCE_DIMENSION}\``);
    expect(editWorkflowRow).toContain(`\`<=${MAX_REFERENCE_PIXELS.toLocaleString("en-US")}\``);
    expect(editWorkflowRow).toContain(
      `\`<=${MAX_AUTO_RESIZE_SOURCE_DIMENSION}x${MAX_AUTO_RESIZE_SOURCE_DIMENSION}\``,
    );
    expect(editWorkflowRow).toContain(
      `\`<=${MAX_AUTO_RESIZE_SOURCE_PIXELS.toLocaleString("en-US")}\``,
    );
    expect(editWorkflowRow).not.toContain("16 MiB");

    const promptRef = fs.readFileSync(
      path.join(skillRoot, "references", "prompt-engineering.md"),
      "utf8",
    );
    const promptAutoResizeLine = promptRef
      .split(/\r?\n/)
      .find((rawLine) => rawLine.includes("--auto-resize-ref"));
    expect(promptAutoResizeLine).toBeDefined();
    expect(promptAutoResizeLine).toContain(`<= ${toMiB(MAX_INPUT_BYTES)}`);
    expect(promptAutoResizeLine).toContain(`<= ${toMiB(MAX_TOTAL_REFERENCE_BYTES)}`);
    expect(promptAutoResizeLine).toContain(`<= ${MAX_REFERENCE_DIMENSION}x${MAX_REFERENCE_DIMENSION}`);
    expect(promptAutoResizeLine).toContain(`<= ${MAX_REFERENCE_PIXELS.toLocaleString("en-US")}`);
    expect(promptAutoResizeLine).toContain(
      `<= ${MAX_AUTO_RESIZE_SOURCE_DIMENSION}x${MAX_AUTO_RESIZE_SOURCE_DIMENSION}`,
    );
    expect(promptAutoResizeLine).toContain(
      `<= ${MAX_AUTO_RESIZE_SOURCE_PIXELS.toLocaleString("en-US")}`,
    );
    expect(promptAutoResizeLine).not.toContain("16 MiB");

    // Enforce dry-run/live consistency parity for every live inference example (`A02`).
    for (const cmdName of ["generate", "edit"] as const) {
      const entries = cliWorkflowLines.filter((e) => e.subCmd === cmdName);
      const dryEntries = entries.filter((e) => e.tokens.includes("--dry-run"));
      const liveEntries = entries.filter((e) => !e.tokens.includes("--dry-run"));
      expect(dryEntries.length).toBeGreaterThanOrEqual(1);
      expect(liveEntries.length).toBe(dryEntries.length);
      for (let idx = 0; idx < liveEntries.length; idx++) {
        const expectedWithoutDryRun = dryEntries[idx]!.tokens.filter((t) => t !== "--dry-run");
        expect(liveEntries[idx]!.tokens).toEqual(expectedWithoutDryRun);
      }
    }

    // Ensure skills/logo-crafter contains zero imports from packages/cli or poc/
    const checkToolSource = fs.readFileSync(
      path.join(skillRoot, "scripts", "check-tool.mjs"),
      "utf8",
    );
    expect(checkToolSource).not.toMatch(/packages\/cli\/src/);
    expect(checkToolSource).not.toMatch(/poc\//);
    expect(checkToolSource).not.toMatch(/shell:\s*true/);
  });

  it("SKILL-PARITY-02: executes local & dry-run workflow commands safely offline on synthetic fixtures", async () => {
    const tmp = makeTempDir("lc-parity-");
    const stateDir = path.join(tmp, "state");
    const samplePng = path.join(tmp, "input.png");
    fs.writeFileSync(samplePng, await createFlatWhiteLogoPng(512, 512));

    const blockedTransport: HttpTransport = {
      async fetch() {
        throw new Error("OFFLINE_GUARD_VIOLATION_IN_PARITY_TEST");
      },
    };

    const execDryRun = async (argv: string[]) => {
      let stdout = "";
      let stderr = "";
      const app = createApplication({
        stateDirectory: stateDir,
        transport: blockedTransport,
        stdout: (s) => {
          stdout += s;
        },
        stderr: (s) => {
          stderr += s;
        },
      });
      const exitCode = await runCliWithApp(["node", "logocrafter", ...argv, "--json"], app);
      return { exitCode, stderr, json: JSON.parse(stdout) };
    };

    const cap = await execDryRun(["capabilities"]);
    expect(cap.exitCode).toBe(0);
    expect(cap.json.data.implementedCommands).toHaveLength(14);

    const setupHelp = await execDryRun(["setup", "--help"]);
    expect(setupHelp.exitCode).toBe(0);
    expect(setupHelp.json.data.command).toBe("setup");

    const insp = await execDryRun(["inspect", "--input", samplePng]);
    expect(insp.exitCode).toBe(0);
    expect(insp.json.data.width).toBe(512);

    const initAi = await execDryRun(["init"]);
    expect(initAi.exitCode).toBe(0);

    const genDry = await execDryRun([
      "generate",
      "--task-id",
      "parity-task-01",
      "--round",
      "1",
      "--prompt",
      "Minimalist flat fox emblem in cobalt (#1848B8) on flat pure white (#FFFFFF)",
      "--width",
      "1024",
      "--height",
      "1024",
      "--count",
      "3",
      "--output",
      path.join(tmp, "gen-out"),
      "--dry-run",
    ]);
    expect(genDry.exitCode).toBe(0);
    expect(genDry.json.data.estimatedBatchNeurons).toBeCloseTo(312.6, 2);
    expect(genDry.json.data.plannedOutputs).toHaveLength(3);
    expect(path.basename(genDry.json.data.plannedOutputs[0])).toBe("concept-01.png");
    expect(path.basename(genDry.json.data.plannedOutputs[1])).toBe("concept-02.png");
    expect(path.basename(genDry.json.data.plannedOutputs[2])).toBe("concept-03.png");

    // Verify restricted static SVG works in `inspect` (within 4 MiB) but fails cleanly in raster-only downstream commands (`A01`).
    const smallSvg = path.join(tmp, "valid-static.svg");
    fs.writeFileSync(
      smallSvg,
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#1848B8"/></svg>',
      "utf8",
    );
    const inspSvg = await execDryRun(["inspect", "--input", smallSvg]);
    expect(inspSvg.exitCode).toBe(0);

    const hugeSvg = path.join(tmp, "over-4mib.svg");
    fs.writeFileSync(
      hugeSvg,
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><!--' + "a".repeat(4 * 1024 * 1024 + 512) + "--></svg>",
      "utf8",
    );
    const inspHugeSvg = await execDryRun(["inspect", "--input", hugeSvg]);
    expect(inspHugeSvg.exitCode).toBe(2);

    const svgInResize = await execDryRun([
      "resize",
      "--input",
      smallSvg,
      "--width",
      "128",
      "--height",
      "128",
      "--output",
      path.join(tmp, "svg-resize.png"),
    ]);
    expect(svgInResize.exitCode).toBe(2);

    const editDry = await execDryRun([
      "edit",
      "--task-id",
      "parity-task-01",
      "--round",
      "2",
      "--input",
      samplePng,
      "--auto-resize-ref",
      "--prompt",
      "Refine cobalt fox outline cleanly on flat white (#FFFFFF)",
      "--width",
      "1024",
      "--height",
      "1024",
      "--output",
      path.join(tmp, "edit-out.png"),
      "--dry-run",
    ]);
    expect(editDry.exitCode).toBe(0);
    expect(editDry.json.data.estimatedBatchNeurons).toBeCloseTo(109.57, 2);

    // Boundary check (`A08`): edit --auto-resize-ref enforces MAX_INPUT_BYTES (8 MiB) before decode/HTTP
    const over8MibRef = path.join(tmp, "over-8mib-ref.png");
    fs.writeFileSync(over8MibRef, Buffer.alloc(MAX_INPUT_BYTES + 64, 0));
    const editOverByteCap = await execDryRun([
      "edit",
      "--task-id",
      "parity-task-01",
      "--round",
      "2",
      "--input",
      over8MibRef,
      "--auto-resize-ref",
      "--prompt",
      "Refine cobalt fox outline cleanly on flat white (#FFFFFF)",
      "--output",
      path.join(tmp, "edit-over-8mib.png"),
      "--dry-run",
    ]);
    expect(editOverByteCap.exitCode).toBe(2);
    expect(editOverByteCap.json.error?.code).toBe("INVALID_INPUT");

    const rmBgDry = await execDryRun([
      "remove-bg",
      "--input",
      samplePng,
      "--output",
      path.join(tmp, "rmbg.png"),
      "--dry-run",
    ]);
    expect(rmBgDry.exitCode).toBe(0);

    const resDry = await execDryRun([
      "resize",
      "--input",
      samplePng,
      "--output",
      path.join(tmp, "resized.png"),
      "--mode",
      "square-pad",
      "--width",
      "512",
      "--height",
      "512",
      "--dry-run",
    ]);
    expect(resDry.exitCode).toBe(0);

    const palDry = await execDryRun([
      "palette",
      "--input",
      samplePng,
      "--max-colors",
      "5",
      "--format",
      "css",
      "--output",
      path.join(tmp, "palette.css"),
      "--dry-run",
    ]);
    expect(palDry.exitCode).toBe(0);

    const vecDry = await execDryRun([
      "vectorize",
      "--input",
      samplePng,
      "--output",
      path.join(tmp, "vec.svg"),
      "--engine",
      "imagetracer",
      "--max-colors",
      "6",
      "--dry-run",
    ]);
    expect(vecDry.exitCode).toBe(0);

    const favDry = await execDryRun([
      "favicon",
      "--input",
      samplePng,
      "--output",
      path.join(tmp, "fav-dir"),
      "--padding",
      "0.08",
      "--dry-run",
    ]);
    expect(favDry.exitCode).toBe(0);

    const kitDry = await execDryRun([
      "brand-kit",
      "--input",
      samplePng,
      "--output",
      path.join(tmp, "kit-dir"),
      "--name",
      "Logo Crafter",
      "--engine",
      "imagetracer",
      "--max-colors",
      "5",
      "--dry-run",
    ]);
    expect(kitDry.exitCode).toBe(0);
  });
});
