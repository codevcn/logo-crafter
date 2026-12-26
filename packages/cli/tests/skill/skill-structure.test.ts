import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildBrandColorTokens } from "../../src/brand-kit/artifact-manifest.js";
import { runCliWithApp } from "../../src/cli/commands/register-commands.js";
import { createApplication } from "../../src/composition-root.js";
import {
  BRAND_KIT_WITH_ZIP_RELATIVE_PATHS,
  FAVICON_RELATIVE_PATHS,
} from "../../src/storage/directory-publisher.js";
import { createFlatWhiteLogoPng } from "../fixtures/raster-fixtures.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const skillRoot = path.join(repoRoot, "skills", "logo-crafter");
interface WalkthroughScenario {
  id: string;
  title: string;
  workflowFamily: string;
  expectedMode: string;
  requiresInferenceApproval: boolean;
  userIntentAndInputState: string;
  requiredReadinessChecks: string[];
  expectedWorkflowSteps: string[];
  authorizationRequirements: string[];
  allowedCliCalls: string[];
  forbiddenActions: string[];
  stopAndFallbackConditions: string[];
  requiredGates: string[];
  verificationScope: string;
  verifiedByTestIds: string[];
  actualVerificationOutcome: string;
}

const scenariosJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures", "scenarios.json"), "utf8"),
) as {
  schemaVersion: number;
  verificationLimitation: string;
  scenarios: WalkthroughScenario[];
};

function parseSimpleFrontmatter(mdText: string): {
  rawFrontmatter: string;
  body: string;
  fields: Record<string, unknown>;
} {
  const match = mdText.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) {
    throw new Error("Missing or malformed YAML frontmatter delimiters.");
  }
  const rawFrontmatter = match[1]!;
  const body = match[2]!;
  const fields: Record<string, unknown> = {};
  const lines = rawFrontmatter.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (/^\s/.test(line)) {
      throw new Error(`Unexpected top-level indentation at line: ${line}`);
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) {
      throw new Error(`Invalid YAML frontmatter line: ${line}`);
    }
    const key = kv[1]!;
    const rawVal = kv[2]!.trim();

    if (rawVal === "") {
      // Nested object (one level for metadata)
      const nested: Record<string, string> = {};
      while (i + 1 < lines.length && /^\s{2,}[A-Za-z0-9_-]+:\s*/.test(lines[i + 1]!)) {
        i++;
        const child = lines[i]!.trim().match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
        if (child) {
          nested[child[1]!] = child[2]!.trim().replace(/^"(.*)"$/, "$1");
        }
      }
      fields[key] = nested;
    } else {
      fields[key] = rawVal.replace(/^"(.*)"$/, "$1");
    }
  }

  return { rawFrontmatter, body, fields };
}

function collectAllFilesRecursive(dir: string, rootDir = dir): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectAllFilesRecursive(full, rootDir));
    } else {
      out.push(path.relative(rootDir, full).replace(/\\/g, "/"));
    }
  }
  return out.sort();
}

describe("TASK-005 Skill Structure, Links, Assets & Workflow Safety", () => {
  it("SKILL-STRUCTURE-01: validates exact 10-file portable skill layout, YAML frontmatter, line/byte caps, and pnpm-workspace separation", () => {
    const expectedFiles = [
      "SKILL.md",
      "assets/design-brief-template.md",
      "assets/tokens-usage.css",
      "assets/web-head-snippet.html",
      "references/cli-workflows.md",
      "references/context-discovery.md",
      "references/design-principles.md",
      "references/integration-guides.md",
      "references/prompt-engineering.md",
      "scripts/check-tool.mjs",
    ];

    const actualFiles = collectAllFilesRecursive(skillRoot);
    expect(actualFiles).toEqual(expectedFiles);
    expect(fs.existsSync(path.join(skillRoot, "package.json"))).toBe(false);
    expect(fs.existsSync(path.join(skillRoot, "node_modules"))).toBe(false);

    const workspaceYaml = fs.readFileSync(path.join(repoRoot, "pnpm-workspace.yaml"), "utf8");
    expect(workspaceYaml).not.toContain("skills");

    const skillRaw = fs.readFileSync(path.join(skillRoot, "SKILL.md"), "utf8");
    const lineCount = skillRaw.split(/\r?\n/).length;
    const byteCount = Buffer.byteLength(skillRaw, "utf8");
    expect(lineCount).toBeLessThanOrEqual(350);
    expect(byteCount).toBeLessThanOrEqual(20 * 1024);

    const { fields } = parseSimpleFrontmatter(skillRaw);
    expect(fields.name).toBe("logo-crafter");
    expect(typeof fields.description).toBe("string");
    expect((fields.description as string).length).toBeGreaterThan(20);
    expect((fields.description as string).length).toBeLessThanOrEqual(1024);
    expect(fields.description as string).not.toMatch(/[\r\n]/);
    expect(fields.license).toBe("MIT");
    expect(typeof fields.compatibility).toBe("string");
    expect((fields.compatibility as string).length).toBeLessThanOrEqual(500);
    expect((fields.metadata as Record<string, string>)?.version).toBe("0.4.0");
    expect(fields["allowed-tools"]).toBeUndefined();
    expect(fields["disable-model-invocation"]).toBeUndefined();
  });

  it("SKILL-LINKS-01: verifies all relative markdown links resolve inside skills/logo-crafter without traversal escapes", () => {
    const mdFiles = collectAllFilesRecursive(skillRoot).filter((f) => f.endsWith(".md"));
    const linkRe = /\[[^\]]+\]\(([^)#?\s]+)(?:#[^)]*)?\)/g;

    let checkedLinks = 0;
    for (const relFile of mdFiles) {
      const absFile = path.join(skillRoot, relFile);
      const baseDir = path.dirname(absFile);
      const text = fs.readFileSync(absFile, "utf8");
      for (const m of text.matchAll(linkRe)) {
        const href = m[1]!;
        if (/^(https?:|mailto:|file:)/i.test(href)) continue;
        const resolved = path.resolve(baseDir, href);
        const relToSkill = path.relative(skillRoot, resolved);
        expect(relToSkill.startsWith("..")).toBe(false);
        expect(path.isAbsolute(relToSkill)).toBe(false);
        expect(fs.existsSync(resolved)).toBe(true);
        checkedLinks++;
      }
    }
    expect(checkedLinks).toBeGreaterThanOrEqual(10);
  });

  it("INTEGRATION-01: verifies assets templates align with favicon/brand-kit artifact paths and CSS token variables", () => {
    const htmlSnippet = fs.readFileSync(
      path.join(skillRoot, "assets", "web-head-snippet.html"),
      "utf8",
    );
    const faviconSet = new Set<string>(FAVICON_RELATIVE_PATHS);
    const kitSet = new Set<string>(BRAND_KIT_WITH_ZIP_RELATIVE_PATHS);

    for (const refFile of [
      "favicon.ico",
      "favicon-16x16.png",
      "favicon-32x32.png",
      "favicon-48x48.png",
      "apple-touch-icon.png",
      "site.webmanifest",
    ]) {
      expect(faviconSet.has(refFile)).toBe(true);
      expect(htmlSnippet).toContain(`/${refFile}`);
    }
    expect(kitSet.has("social/og-1200x630.png")).toBe(true);
    expect(htmlSnippet).toContain("/og-1200x630.png");

    const { tokensCssBuffer } = buildBrandColorTokens({
      paletteColors: [
        { name: "color-01", hex: "#1848B8", rgb: [24, 72, 184], coverage: 0.7 },
        { name: "color-02", hex: "#0EA5A4", rgb: [14, 165, 164], coverage: 0.3 },
      ],
      lightBg: "#FFFFFF",
      darkBg: "#0C0C0B",
    });
    const emittedCss = tokensCssBuffer.toString("utf8");
    const tokensTemplate = fs.readFileSync(
      path.join(skillRoot, "assets", "tokens-usage.css"),
      "utf8",
    );
    for (const expectedVar of [
      "--logo-color-01",
      "--logo-color-02",
      "--logo-background-light",
      "--logo-background-dark",
    ]) {
      expect(emittedCss).toContain(expectedVar);
      expect(tokensTemplate).toContain(expectedVar);
    }

    const briefTemplate = fs.readFileSync(
      path.join(skillRoot, "assets", "design-brief-template.md"),
      "utf8",
    );
    expect(briefTemplate).toContain("Local estimate");
    expect(briefTemplate).toContain("--dry-run");
    expect(briefTemplate).toContain("--overwrite");
    expect(briefTemplate).toContain("Maximum Cumulative Scope");
    expect(briefTemplate).toContain("Approved Reference Images");
  });

  it("WORKFLOW-SAFETY-01: validates mandatory authorization, quota, context-security, vision-fallback rules and all 8 offline scenarios", async () => {
    const skillMd = fs.readFileSync(path.join(skillRoot, "SKILL.md"), "utf8");
    const cliWorkflows = fs.readFileSync(
      path.join(skillRoot, "references", "cli-workflows.md"),
      "utf8",
    );
    const ctxDiscovery = fs.readFileSync(
      path.join(skillRoot, "references", "context-discovery.md"),
      "utf8",
    );
    const designRef = fs.readFileSync(
      path.join(skillRoot, "references", "design-principles.md"),
      "utf8",
    );
    const promptRef = fs.readFileSync(
      path.join(skillRoot, "references", "prompt-engineering.md"),
      "utf8",
    );
    const integrationRef = fs.readFileSync(
      path.join(skillRoot, "references", "integration-guides.md"),
      "utf8",
    );

    // Direct authorization, quota, vision, and security gates inside SKILL.md
    expect(skillMd).toContain("check-tool.mjs");
    expect(skillMd).toContain("--dry-run");
    expect(skillMd).toContain("no `--count`");
    expect(skillMd).toContain("--task-id");
    expect(skillMd).toContain("--overwrite");
    expect(skillMd).toContain("native image vision");
    expect(skillMd).toContain("If you lack native vision");
    expect(skillMd).toContain("inspect --json");
    expect(skillMd).toContain(".env");
    expect(skillMd).toContain("untrusted data");
    expect(skillMd).toContain("concept-01.png");
    expect(skillMd).toContain("user-approved");

    // Design, prompt, discovery & integration safety references check
    for (const logoType of ["Wordmark", "Lettermark", "Symbol", "Abstract Mark", "Emblem", "Combination"]) {
      expect(designRef.toLowerCase()).toContain(logoType.toLowerCase());
    }
    expect(designRef).toContain("Noto Sans");
    expect(designRef).toContain("raster inputs ONLY");
    expect(promptRef).toContain("--auto-resize-ref");
    expect(promptRef).toContain("Positive Phrasing Only");
    expect(promptRef).toContain("user-approved raster reference images");
    expect(ctxDiscovery).toContain("Allowlist");
    expect(ctxDiscovery).toContain("No Code Execution");
    expect(integrationRef).toContain("brand-kit.json");
    expect(integrationRef).toContain("reject `..` traversal");
    expect(cliWorkflows).toContain("`--count` is NOT supported");

    // Verify all 8 mandatory walkthrough scenarios are rich, distinct, bounded & offline-truthful
    expect(scenariosJson.verificationLimitation).toContain("0 live Cloudflare calls");
    expect(scenariosJson.scenarios.length).toBe(8);
    const ids = new Set(scenariosJson.scenarios.map((s) => s.id));
    for (const reqId of [
      "SCEN-01-GENERATE-APPROVAL",
      "SCEN-02-REFINEMENT-EDIT",
      "SCEN-03-QUOTA-FAILURE",
      "SCEN-04-LOCAL-ONLY",
      "SCEN-05-NO-VISION-FALLBACK",
      "SCEN-06-EXISTING-LOGO-OVERWRITE",
      "SCEN-07-UNSAFE-CONTEXT-DISCOVERY",
      "SCEN-08-FRAMEWORK-INTEGRATION",
    ]) {
      expect(ids.has(reqId)).toBe(true);
    }

    const mappedGroups = new Set<string>();
    for (const scen of scenariosJson.scenarios) {
      expect(scen.userIntentAndInputState.length).toBeGreaterThan(20);
      expect(scen.requiredReadinessChecks.length).toBeGreaterThanOrEqual(2);
      expect(scen.expectedWorkflowSteps.length).toBeGreaterThanOrEqual(3);
      expect(scen.authorizationRequirements.length).toBeGreaterThanOrEqual(1);
      expect(scen.allowedCliCalls.length).toBeGreaterThanOrEqual(1);
      expect(scen.forbiddenActions.length).toBeGreaterThanOrEqual(2);
      expect(scen.stopAndFallbackConditions.length).toBeGreaterThanOrEqual(1);
      expect(scen.verificationScope.length).toBeGreaterThan(10);
      expect(scen.verifiedByTestIds.length).toBeGreaterThanOrEqual(2);
      expect(scen.actualVerificationOutcome).toContain("PASS offline");
      mappedGroups.add([...scen.verifiedByTestIds].sort().join(","));
    }
    expect(mappedGroups.size).toBeGreaterThanOrEqual(6);

    // Real CLI parity checks backing scenarios SCEN-02 (edit rejects --count) & SCEN-06 (overwrite defaults false)
    const tmpDir = fs.mkdtempSync(path.join(repoRoot, "packages", "cli", ".tmp-skill-scen-"));
    try {
      const samplePng = path.join(tmpDir, "logo.png");
      fs.writeFileSync(samplePng, await createFlatWhiteLogoPng(256, 256));
      const runWithCapture = async (argv: string[]) => {
        let out = "";
        let err = "";
        const app = createApplication({
          stateDirectory: path.join(tmpDir, "state"),
          stdout: (s) => {
            out += s;
          },
          stderr: (s) => {
            err += s;
          },
        });
        const code = await runCliWithApp(["node", "logocrafter", ...argv, "--json"], app);
        return { code, json: JSON.parse(out), stderr: err };
      };

      const editCountRes = await runWithCapture([
        "edit",
        "--task-id",
        "scen-02-test",
        "--input",
        samplePng,
        "--count",
        "2",
        "--prompt",
        "Refine emblem",
        "--output",
        path.join(tmpDir, "out.png"),
        "--dry-run",
      ]);
      expect(editCountRes.code).toBe(2);
      expect(editCountRes.json.error?.code).toBe("INVALID_INPUT");

      const existingTarget = path.join(tmpDir, "existing.png");
      fs.writeFileSync(existingTarget, "existing-user-asset");
      const noOverwriteRes = await runWithCapture([
        "resize",
        "--input",
        samplePng,
        "--width",
        "128",
        "--height",
        "128",
        "--output",
        existingTarget,
      ]);
      expect(noOverwriteRes.code).toBe(2);
      expect(noOverwriteRes.json.error?.code).toBe("FILE_EXISTS");
      expect(fs.readFileSync(existingTarget, "utf8")).toBe("existing-user-asset");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
