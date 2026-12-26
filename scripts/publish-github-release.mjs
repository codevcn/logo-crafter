#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { resolveInnoSetupCompiler } from "./build-installer.mjs";
import { getReleaseArtifactNames, verifyReleaseArtifactsSync } from "./verify-release.mjs";

const root = fs.realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const releaseStore = ".out/github-release";
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const bumps = ["patch", "minor", "major"];
const versionFiles = [
  "package.json",
  "packages/cli/package.json",
  "packages/cli/src/schemas/constants.ts",
  "packages/cli/tests/e2e/cli-subprocess-lock.e2e.test.ts",
  "packages/cli/tests/skill/check-tool.test.ts",
  "packages/cli/tests/skill/fixtures/fake-cli.mjs",
  "packages/cli/tests/skill/skill-structure.test.ts",
  "packages/cli/tests/unit/directory-publisher.test.ts",
  "scripts/build-release.mjs",
  "scripts/installer/logo-crafter.iss",
  "scripts/release-assets/SKILL-DISTRIBUTION-README.md",
  "skills/logo-crafter/SKILL.md",
  "skills/logo-crafter/references/cli-workflows.md",
  "README.md",
  "packages/cli/README.md",
  "docs/architecture.md",
  "docs/cli-contract.md",
  "docs/quota-policy.md",
  "docs/security-policy.md",
  "docs/user-guide.md",
];

const help = `Publish a stable Logo Crafter GitHub Release from the default branch.

Usage:
  node scripts/publish-github-release.mjs
  node scripts/publish-github-release.mjs --plan --message "fix(skill): refine logo prompts"
  node scripts/publish-github-release.mjs --yes --stage README.md --message "docs: update usage"
  node scripts/publish-github-release.mjs --resume v1.2.3

Options:
  --plan              Preview version, release files and destination without writing.
  --message <text>    Conventional Commit message. Omit to type it interactively.
  --bump <level>      auto (default), patch, minor or major.
  --stage <file>      Stage this changed file as part of the release. Repeat as needed.
  --resume <tag>      Continue the release recorded on the current commit.
  --yes               Run without interactive confirmation. Requires --message for a new release.
  --help              Show this help.

Interactive releases list changes to stage after you confirm the tag. With --yes,
specify unstaged files using --stage. Already-staged changes are included.
Builds require Windows x64, Node.js, pnpm, Git, authenticated gh with write access
and Inno Setup 6 (or ISCC_PATH).
`;

function run(command, args, { live = false, env = process.env } = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    env,
    encoding: "utf8",
    stdio: live ? "inherit" : ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw new Error(`${command}: ${result.error.message}`);
  if (result.status !== 0) {
    const details = result.stderr?.trim();
    throw new Error(`${path.basename(command)} ${args[0]} failed (${result.status ?? result.signal}).${details ? ` ${details}` : ""}`);
  }
  return result.stdout ?? "";
}

const git = (...args) => run("git", args, {
  env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
}).trimEnd();
const node = (args, live = true) => run(process.execPath, args, { live });

function step(label, operation) {
  console.log(`[release] ${label} ...`);
  const start = performance.now();
  try {
    const result = operation();
    console.log(`[release] ${label} done (${((performance.now() - start) / 1000).toFixed(1)}s).`);
    return result;
  } catch (error) {
    throw new Error(`${label} failed: ${error.message}`, { cause: error });
  }
}

function pnpm(args, extraEnv = {}) {
  // Windows pnpm is commonly a .cmd shim. These arguments are fixed below.
  const command = process.env.ComSpec || "cmd.exe";
  run(command, ["/d", "/c", "pnpm", ...args], {
    live: true,
    env: { ...process.env, ...extraEnv },
  });
}

function compareVersions(left, right) {
  const a = left.split(".").map(BigInt);
  const b = right.split(".").map(BigInt);
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

function bumpVersion(version, bump) {
  const parts = version.split(".").map(BigInt);
  const index = 2 - bumps.indexOf(bump);
  parts[index]++;
  return parts.map((part, i) => i > index ? 0n : part).join(".");
}

function conventionalLevel(message) {
  const header = /^([a-z][a-z\d-]*)(?:\([^()\r\n]+\))?(!)?: \S.*$/i.exec(message.split(/\r?\n/, 1)[0]);
  if (!header) return -1;
  if (header[2] || /^BREAKING[ -]CHANGE: \S/m.test(message)) return 2;
  return header[1].toLowerCase() === "feat" ? 1 : 0;
}

export function chooseVersion(current, previous, messages, requested = "auto") {
  if (!stableVersion.test(current) || (previous && !stableVersion.test(previous))) {
    throw new Error("Expected stable SemVer in the workspace and release tags.");
  }
  const inferred = messages.reduce((level, message) => Math.max(level, conventionalLevel(message)), 0);
  const selected = requested === "auto" ? inferred : bumps.indexOf(requested);
  if (selected < inferred) {
    throw new Error(`Changes require at least a ${bumps[inferred]} bump from the previous tag.`);
  }
  if (!previous) return requested === "auto" ? current : bumpVersion(current, bumps[selected]);
  const proposed = bumpVersion(previous, bumps[selected]);
  return compareVersions(current, proposed) > 0 ? current : proposed;
}

function readSource(relative) {
  const file = path.join(root, relative);
  if (!fs.lstatSync(file).isFile() || path.relative(root, fs.realpathSync(file)) !== path.normalize(relative)) {
    throw new Error(`Expected a regular project file at ${relative}.`);
  }
  return fs.readFileSync(file, "utf8");
}

function workspaceVersion() {
  const current = JSON.parse(readSource("package.json")).version;
  const cli = JSON.parse(readSource("packages/cli/package.json")).version;
  const checks = [
    [readSource("packages/cli/src/schemas/constants.ts"), /^export const CLI_VERSION = "([^"]+)"/m],
    [readSource("skills/logo-crafter/SKILL.md"), /^  version: "([^"]+)"$/m],
    [readSource("scripts/installer/logo-crafter.iss"), /^\s*#define AppVersion "([^"]+)"/m],
  ];
  if (!stableVersion.test(current) || cli !== current || checks.some(([text, pattern]) => text.match(pattern)?.[1] !== current)) {
    throw new Error("Synchronize the root package, CLI package and runtime, Skill metadata and Inno Setup version first.");
  }
  return current;
}

function versionChanges(current, next) {
  if (current === next) return [];
  const token = new RegExp(`(?<![0-9.])${current.replaceAll(".", "\\.")}(?![0-9])`, "g");
  return versionFiles.flatMap((file) => {
    const text = readSource(file);
    let updated = text.replace(token, next);
    if (path.basename(file) === "package.json") {
      const pkg = JSON.parse(text);
      pkg.version = next;
      updated = JSON.stringify(pkg, null, 2) + "\n";
      if (text.includes("\r\n")) updated = updated.replaceAll("\n", "\r\n");
    }
    return text === updated ? [] : [{ file, updated }];
  });
}

function githubRepository(url) {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url);
  if (!match) throw new Error("origin must point to a github.com repository over HTTPS or SSH.");
  return match[1];
}

function remoteInfo() {
  const fetchUrl = git("remote", "get-url", "--all", "origin");
  const pushUrl = git("remote", "get-url", "--push", "--all", "origin");
  const repo = githubRepository(fetchUrl);
  if (githubRepository(pushUrl).toLowerCase() !== repo.toLowerCase()) {
    throw new Error("origin fetch and push must address the same GitHub repository.");
  }

  const info = JSON.parse(run("gh", ["api", "--hostname", "github.com", `repos/${repo}`, "--jq", "{full_name,default_branch,permissions}"]));
  if (info.full_name.toLowerCase() !== repo.toLowerCase() || info.permissions?.push !== true) {
    throw new Error("Authenticate gh with write access to origin, using its canonical GitHub repository name.");
  }
  const branch = info.default_branch;
  if (!branch || git("branch", "--show-current") !== branch) {
    throw new Error(`Check out the GitHub default branch (${branch ?? "unavailable"}).`);
  }
  return { repo, branch };
}

function remoteRefs(branch) {
  const headRef = `refs/heads/${branch}`;
  const refs = new Map(git("ls-remote", "origin", headRef, "refs/tags/v*").split("\n").filter(Boolean).map((line) => {
    const [sha, ref] = line.trim().split("\t");
    return [ref, sha];
  }));
  const head = refs.get(headRef);
  if (!head) throw new Error(`origin is missing ${headRef}.`);
  const tags = new Map();
  for (const [ref, sha] of refs) {
    if (!ref.startsWith("refs/tags/v") || !stableVersion.test(ref.slice("refs/tags/v".length))) continue;
    tags.set(ref.slice("refs/tags/".length), refs.get(`${ref}^{}`) ?? sha);
  }
  return { head, tags };
}

function latestTag(tags, excluding) {
  return [...tags.keys()].filter((tag) => tag !== excluding)
    .sort((a, b) => compareVersions(b.slice(1), a.slice(1)))[0];
}

function verifyRemoteTag(branch, tag, commit) {
  const { tags } = remoteRefs(branch);
  if (tags.get(tag) !== commit || latestTag(tags) !== tag) {
    throw new Error(`${tag} is no longer the newest stable tag on origin at commit ${commit}.`);
  }
}

function listRelease(repo, tag) {
  const query = `.[] | select(.tag_name == "${tag}") | {id,tag_name,draft,prerelease,body,html_url}`;
  const hits = run("gh", ["api", "--hostname", "github.com", "--paginate", `repos/${repo}/releases?per_page=100`, "--jq", query]).trim();
  const matches = hits ? hits.split(/\r?\n/).map(JSON.parse) : [];
  if (matches.length > 1) throw new Error(`More than one GitHub release exists for ${tag}.`);
  return matches[0];
}

function requireAncestor(base, tip, description) {
  try { git("merge-base", "--is-ancestor", base, tip); }
  catch { throw new Error(`${description}. Fetch and reconcile the default branch before retrying.`); }
}

function workingChanges() {
  const status = git("status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all");
  const entries = status.split("\0").filter(Boolean).map((entry) => ({ code: entry.slice(0, 2), file: entry.slice(3) }));
  return {
    status,
    entries,
    dirty: entries.filter(({ code }) => code[1] !== " "),
    staged: entries.filter(({ code }) => code[0] !== " " && code !== "??"),
  };
}

function planStaging(changes, paths, autoStage) {
  for (const { code, file } of changes.entries) {
    if (code.includes("U") || code === "AA" || code === "DD") throw new Error(`Resolve the Git conflict in ${file} before releasing.`);
  }
  const changedFiles = new Set(changes.entries.map(({ file }) => file));
  const selected = new Set(paths.map((input) => {
    const file = path.relative(root, path.resolve(root, input)).split(path.sep).join("/");
    if (!changedFiles.has(file)) throw new Error(`--stage expects a changed, non-ignored file in this repository: ${JSON.stringify(input)}.`);
    return file;
  }));
  const toStage = changes.dirty.filter(({ file }) => paths.length ? selected.has(file) : autoStage);
  const stagedPaths = new Set(toStage.map(({ file }) => file));
  const remaining = changes.dirty.filter(({ file }) => !stagedPaths.has(file));
  // Status alone would miss another edit to a file already shown in the plan.
  const snapshot = toStage.map(({ file }) => {
    const stat = fs.lstatSync(path.join(root, file), { bigint: true, throwIfNoEntry: false });
    return stat ? `${stat.ino}/${stat.mode}/${stat.size}/${stat.mtimeNs}/${stat.ctimeNs}` : "deleted";
  });
  return { toStage, remaining, snapshot };
}

function showPaths(label, entries) {
  if (!entries.length) return;
  console.log(`${label}:`);
  for (const { code, file } of entries) console.log(`  ${code} ${JSON.stringify(file)}`);
}

function takePlan(options, message, autoStage) {
  const target = remoteInfo();
  const { head: remoteHead, tags } = remoteRefs(target.branch);
  const head = git("rev-parse", "HEAD");
  const current = workspaceVersion();
  const previousTag = latestTag(tags, options.resume);
  const previousSha = tags.get(previousTag);
  if (previousSha) requireAncestor(previousSha, head, `HEAD does not contain the previous release tag ${previousTag}`);
  if (!options.resume || tags.get(options.resume) !== head) {
    requireAncestor(remoteHead, head, "The local default branch is behind or diverges from origin");
  }

  const changes = workingChanges();
  const staging = planStaging(changes, options.stage ?? [], autoStage && !options.resume);
  const stagedContents = git("diff", "--cached", "--raw", "--no-abbrev");
  const pending = git("log", "-1", "--format=%B").match(/^Release-Version: (v[0-9.]+)$/m)?.[1];

  if (options.resume) {
    if (changes.entries.length) throw new Error("Resume from a clean working tree at the original release commit.");
    if (pending !== options.resume || `v${current}` !== options.resume) {
      throw new Error(`HEAD does not record the release ${options.resume}. Check the original release commit.`);
    }
  } else if (pending) {
    const completed = tags.has(pending) ? listRelease(target.repo, pending) : null;
    if (!completed || completed.draft) {
      throw new Error(`HEAD already records a pending release. Use --resume ${pending}.`);
    }
  }

  const history = previousSha ? git("log", "--format=%B%x00", `${previousSha}..${head}`).split("\0").map((entry) => entry.trim()) : [];
  const version = options.resume?.slice(1) ?? chooseVersion(current, previousTag?.slice(1), [...history, message], options.bump);
  const tag = `v${version}`;
  if (previousTag && compareVersions(version, previousTag.slice(1)) <= 0) {
    throw new Error(`${tag} must be newer than ${previousTag}.`);
  }

  const existing = listRelease(target.repo, tag);
  const localTag = git("tag", "--list", tag);
  if (options.resume) {
    if ((tags.has(tag) && tags.get(tag) !== head) || (localTag && git("rev-parse", `${tag}^{commit}`) !== head)) {
      throw new Error(`${tag} points to a different commit.`);
    }
    if (existing && (!tags.has(tag) || !existing.body?.includes(releaseMarker(head)) || existing.prerelease)) {
      throw new Error(`GitHub already has a release for ${tag} from a different operation.`);
    }
  } else if (existing || localTag || tags.has(tag)) {
    throw new Error(`${tag} already exists. Release versions are immutable.`);
  }

  return {
    ...target, head, remoteHead, version, tag, previousTag, existing, ...staging,
    staged: changes.staged, stagedContents, status: changes.status,
    files: options.resume ? [] : versionChanges(current, version),
  };
}

function safeDirectory(segments) {
  let dir = root;
  for (const segment of segments) {
    dir = path.join(dir, segment);
    try { fs.mkdirSync(dir); } catch (error) { if (error.code !== "EEXIST") throw error; }
    if (!fs.lstatSync(dir).isDirectory() || path.relative(root, fs.realpathSync(dir)) !== path.relative(root, dir)) {
      throw new Error(`Unsafe release output directory: ${dir}`);
    }
  }
  return dir;
}

function publicAssetNames(version) {
  const { tgzName, zipName, installerExeName } = getReleaseArtifactNames(version);
  return [installerExeName, tgzName, zipName];
}

function hash(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function writeAtomic(file, contents) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(temporary, contents, { flag: "wx" });
  try { fs.renameSync(temporary, file); }
  finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}

function prepareAssets(version, directory) {
  const receiptPath = path.join(directory, "verified.json");
  const resume = fs.existsSync(receiptPath);
  const receipt = resume ? JSON.parse(fs.readFileSync(receiptPath, "utf8")) : null;
  if (resume && !/^bundle-[a-zA-Z0-9]+$/.test(receipt.bundle)) throw new Error("Invalid saved release bundle path.");
  const bundle = resume ? path.join(directory, receipt.bundle) : fs.mkdtempSync(path.join(directory, "bundle-"));
  const names = publicAssetNames(version);
  if (resume) {
    console.log(`[release] Reusing the saved bundle for v${version}.`);
  } else {
    step("Install locked dependencies", () => pnpm(["install", "--frozen-lockfile"]));
    step("Build the CLI tarball and Skill ZIP", () => node(["scripts/build-release.mjs", "--out-dir", bundle, "--json"]));
    step("Build the Windows installer", () => node(["scripts/build-installer.mjs", "--out-dir", bundle, "--json"]));
    step("Sync the release manifest", () => node(["scripts/build-release.mjs", "--sync-installer", "--out-dir", bundle, "--json"]));
    const canonical = {
      LOGOCRAFTER_TEST_CANONICAL_CLI_TGZ: path.join(bundle, names[1]),
      LOGOCRAFTER_TEST_CANONICAL_SKILL_ZIP: path.join(bundle, names[2]),
    };
    for (const task of ["typecheck:cli", "test:cli", "test:cli:e2e", "test:skill"]) {
      step(`Run ${task}`, () => pnpm([task], canonical));
    }
    // Clean npm consumer trees can take longer to remove on Windows.
    step("Run test:release", () => pnpm(["test:release", "--hookTimeout", "60000"], canonical));
  }
  const verified = step("Verify the local release bundle", () => {
    const result = verifyReleaseArtifactsSync({ repoRoot: root, releaseDir: bundle, mode: "stage-build" });
    if (result.version !== version || !result.windowsInstaller) throw new Error("The verified bundle must include the matching Windows installer.");
    return result;
  });

  const digests = [verified.windowsInstaller.sha256, verified.cliSha256, verified.skillSha256];
  const sums = names.map((name, i) => `${digests[i]}  ${name}`).join("\n") + "\n";
  const sumsPath = path.join(directory, "SHA256SUMS.txt");
  if (resume) {
    if (receipt.sums !== sums || fs.readFileSync(sumsPath, "utf8") !== sums) throw new Error("Saved release assets have changed.");
  } else {
    writeAtomic(sumsPath, sums);
    writeAtomic(receiptPath, JSON.stringify({ bundle: path.basename(bundle), sums }) + "\n");
  }
  const assets = names.map((name, i) => [name, { file: path.join(bundle, name), digest: `sha256:${digests[i]}` }]);
  assets.push(["SHA256SUMS.txt", { file: sumsPath, digest: `sha256:${createHash("sha256").update(sums).digest("hex")}` }]);
  return new Map(assets);
}

const releaseMarker = (commit) => `<!-- logocrafter-release-commit: ${commit} -->`;

export function missingReleaseAssets(remoteAssets, expected) {
  const seen = new Set();
  for (const asset of remoteAssets) {
    const target = expected.get(asset.name);
    if (!target || seen.has(asset.name)) throw new Error(`Unexpected release asset: ${asset.name}.`);
    if (asset.state !== "uploaded" || asset.digest !== target.digest) {
      throw new Error(`Release asset ${asset.name} has a different digest or did not finish uploading.`);
    }
    seen.add(asset.name);
  }
  return [...expected].filter(([name]) => !seen.has(name)).map(([, entry]) => entry.file);
}

function publish(plan, commit, expected) {
  const { repo, tag, previousTag } = plan;
  const ghRelease = (action, args) => run("gh", ["release", action, tag, "--repo", `github.com/${repo}`, ...args]);
  let release = step(`Check GitHub release ${tag}`, () => listRelease(repo, tag));
  if (!release) {
    const notes = `${releaseMarker(commit)}\n\nWindows x64 distribution. Verify the installer, CLI tarball and Skill ZIP with the attached SHA256SUMS.txt.`;
    release = step(`Create temporary GitHub draft for ${tag}`, () => {
      ghRelease("create", ["--verify-tag", "--draft", "--title", `Logo Crafter ${tag}`, "--generate-notes", "--notes", notes,
        ...(previousTag ? ["--notes-start-tag", previousTag] : [])]);
      return listRelease(repo, tag);
    });
  }
  if (!release?.body?.includes(releaseMarker(commit)) || release.prerelease || (plan.existing && release.id !== plan.existing.id)) {
    throw new Error(`GitHub release ${tag} is not owned by this release operation.`);
  }

  const missing = () => {
    const pages = JSON.parse(run("gh", ["api", "--hostname", "github.com", "--paginate", "--slurp", `repos/${repo}/releases/${release.id}/assets?per_page=100`]));
    return missingReleaseAssets(pages.flat(), expected);
  };
  const upload = step("Check existing GitHub assets", missing);
  console.log(`[release] ${expected.size - upload.length}/${expected.size} assets already verified on GitHub.`);
  if (release.draft && upload.length) {
    step("Confirm local upload checksums", () => {
      for (const [name, { file, digest }] of expected) {
        if (`sha256:${hash(file)}` !== digest) throw new Error(`The verified local asset ${name} has changed.`);
      }
    });
    upload.forEach((file, i) => {
      step(`Upload ${i + 1}/${upload.length} ${path.basename(file)}`, () => ghRelease("upload", [file]));
    });
  }
  step(`Verify SHA-256 for all ${expected.size} GitHub assets`, () => {
    if (missing().length) throw new Error("GitHub is missing verified release assets.");
  });
  step(`Recheck ${tag} before publication`, () => verifyRemoteTag(plan.branch, tag, commit));

  if (release.draft) step(`Publish ${tag} on GitHub`, () => ghRelease("edit", ["--verify-tag", "--draft=false"]));
  const published = step(`Confirm ${tag} is published`, () => {
    const result = listRelease(repo, tag);
    if (!result || result.id !== release.id || result.draft !== false || result.prerelease !== false) {
      throw new Error(`Could not confirm publication of ${tag}.`);
    }
    return result;
  });
  console.log(`Published ${published.html_url} (${commit}).`);
}

async function main() {
  const { values: options } = parseArgs({ options: {
    plan: { type: "boolean" }, yes: { type: "boolean" }, help: { type: "boolean" },
    message: { type: "string" }, bump: { type: "string", default: "auto" }, resume: { type: "string" },
    stage: { type: "string", multiple: true },
  } });
  if (options.help) { console.log(help); return; }
  if (!["auto", ...bumps].includes(options.bump)) throw new Error("Use --bump auto, patch, minor or major.");
  if (options.resume && (!options.resume.startsWith("v") || !stableVersion.test(options.resume.slice(1)) || options.message || options.bump !== "auto" || options.stage)) {
    throw new Error("Use --resume vMAJOR.MINOR.PATCH without --message, --bump or --stage.");
  }
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  const autoStage = Boolean(interactive && !options.yes);
  const input = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  let message = options.message?.trim() ?? "";
  let plan;
  try {
    if (!options.resume) {
      if (!message && input && !options.yes) message = (await input.question("Conventional Commit message: ")).trim();
      if (conventionalLevel(message) < 0 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(message) || /^Release-Version:/mi.test(message)) {
        throw new Error('Supply a Conventional Commit such as --message "fix(skill): refine logo prompts".');
      }
    }
    plan = step("Check Git and GitHub release state", () => takePlan(options, message, autoStage));
    console.log(`${options.resume ? "Resume" : "Release"} ${plan.tag} on github.com/${plan.repo} (${plan.branch}).`);
    console.log(`Previous tag: ${plan.previousTag ?? "none"}. Current HEAD: ${plan.head}.`);
    if (message) console.log(`Commit message:\n${message}`);
    showPaths("Already staged and included in the commit", plan.staged);
    showPaths("Files to stage from the working tree after confirmation", plan.toStage);
    if (plan.files.length) console.log(`Version updates:\n${plan.files.map(({ file }) => file).join("\n")}`);
    showPaths("Unselected changes that block the release", plan.remaining);
    if (options.plan) return;
    if (plan.remaining.length) {
      throw new Error("Include the intended files with --stage and move other changes out of the release checkout.");
    }
    if (!options.yes) {
      if (!input) throw new Error("An authorized non-interactive release requires --yes.");
      const action = options.resume ? "resume publishing" : "stage the listed changes, commit, build and publish";
      if ((await input.question(`Type ${plan.tag} to ${action}: `)).trim() !== plan.tag) {
        console.log("Release cancelled.");
        return;
      }
    }
  } finally { input?.close(); }

  step("Check Windows build prerequisites", () => {
    if (process.platform !== "win32" || process.arch !== "x64") throw new Error("Building this release requires Windows x64.");
    const [major, minor] = process.versions.node.split(".").map(Number);
    if (major < 22 || (major === 22 && minor < 12)) throw new Error("Building this release requires Node.js 22.12 or later.");
    resolveInnoSetupCompiler();
  });
  const state = safeDirectory(releaseStore.split("/"));
  const lock = path.join(state, "publish.lock");
  const handle = fs.openSync(lock, "wx");
  let commit;
  try {
    fs.writeFileSync(handle, `pid=${process.pid}\n`);
    const confirmed = step("Recheck the approved release plan", () => {
      const current = takePlan(options, message, autoStage);
      if (current.repo !== plan.repo || current.branch !== plan.branch || current.head !== plan.head ||
        current.remoteHead !== plan.remoteHead || current.tag !== plan.tag || current.status !== plan.status ||
        current.stagedContents !== plan.stagedContents || current.remaining.length ||
        JSON.stringify(current.snapshot) !== JSON.stringify(plan.snapshot)) {
        throw new Error("The release plan changed. Run it again to review the new tree.");
      }
      return current;
    });

    step("Scan the release workspace for secrets", () => node(["scripts/check-secrets.mjs"]));
    if (!options.resume) {
      step("Sync versions and stage the listed release files", () => {
        for (const { file, updated } of confirmed.files) writeAtomic(path.join(root, file), updated);
        workspaceVersion();
        const files = [...new Set([...confirmed.toStage, ...confirmed.files].map(({ file }) => file))];
        if (files.length) git("--literal-pathspecs", "add", "-A", "--", ...files);
        const allowed = new Set([...files, ...confirmed.staged.map(({ file }) => file)]);
        const changes = workingChanges();
        if (changes.dirty.length || changes.staged.some(({ file }) => !allowed.has(file))) {
          throw new Error("Git changes after staging do not match the approved release files.");
        }
        git("diff", "--cached", "--check");
      });
      const messagePath = path.join(state, `commit-${randomUUID()}.txt`);
      fs.writeFileSync(messagePath, `${message}\n\nRelease-Version: ${plan.tag}\n`, { flag: "wx" });
      try { step("Commit release changes", () => run("git", ["commit", "--allow-empty", "-F", messagePath], { live: true })); }
      finally { fs.unlinkSync(messagePath); }
    }
    commit = git("rev-parse", "HEAD");
    const assertReleaseTree = () => {
      if (git("rev-parse", "HEAD") !== commit || git("branch", "--show-current") !== plan.branch ||
        workingChanges().status || workspaceVersion() !== plan.version ||
        !git("log", "-1", "--format=%B").split(/\r?\n/).includes(`Release-Version: ${plan.tag}`)) {
        throw new Error("The current branch, commit or release inputs changed.");
      }
    };
    assertReleaseTree();
    const directory = safeDirectory([...releaseStore.split("/"), plan.tag, commit]);
    const assets = prepareAssets(plan.version, directory);
    assertReleaseTree();
    const refs = step("Check origin after the local build", () => {
      if (remoteInfo().repo !== plan.repo) throw new Error("origin changed during the build.");
      const current = remoteRefs(plan.branch);
      const newer = latestTag(current.tags, plan.tag);
      if (newer && compareVersions(newer.slice(1), plan.version) >= 0) throw new Error(`origin gained a newer release tag ${newer}.`);
      return current;
    });
    if (!refs.tags.has(plan.tag)) {
      requireAncestor(refs.head, commit, "origin advanced during the build");
      if (!git("tag", "--list", plan.tag)) {
        step(`Create annotated tag ${plan.tag}`, () => run("git", ["tag", "-a", plan.tag, commit, "-m", `Logo Crafter ${plan.tag}`], { live: true }));
      }
      const ref = `refs/tags/${plan.tag}`;
      if (git("cat-file", "-t", ref) !== "tag" || git("rev-parse", `${ref}^{commit}`) !== commit) {
        throw new Error("The local release tag must be annotated and point to the verified commit.");
      }
      step(`Push ${plan.branch} and ${plan.tag} to origin`, () => {
        run("git", ["push", "--atomic", "--no-follow-tags", "origin", `${commit}:refs/heads/${plan.branch}`, `${ref}:${ref}`], { live: true });
      });
    }
    step(`Verify remote tag ${plan.tag}`, () => verifyRemoteTag(plan.branch, plan.tag, commit));
    publish(plan, commit, assets);
  } catch (error) {
    if (commit) console.error(`Release commit ${commit}. After resolving the error, run node scripts/publish-github-release.mjs --resume ${plan.tag}.`);
    throw error;
  } finally {
    fs.closeSync(handle);
    fs.unlinkSync(lock);
  }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
