# CLI Workflows & `check-tool.mjs` Contract Reference

All Skill runtime interactions with `@logo-crafter/cli` (`v0.4.0`, binary `logocrafter`, Windows 11 `x64` / `win32`) MUST go through subprocess commands with `--json` using the exact invocation resolved by [`../scripts/check-tool.mjs`](../scripts/check-tool.mjs). Never import `packages/cli/src/` or `packages/cli/dist/` modules inside Skill scripts.

## 1. Pre-Flight Helper Contract (`scripts/check-tool.mjs`)

- **CLI Usage:** `node scripts/check-tool.mjs [--mode local|ai|all] [--cli-path <path>] [--json] [--help]`
- **Defaults & Flags:** `--mode` defaults to `local`. Rejects unknown arguments, `--check-auth`, positional passthrough, and auto-installation. Runs strictly offline with `shell: false`, `0` retries, `0` HTTP requests, bounded outputs (`1 MiB` stdout, `256 KiB` stderr), `<= 256` strict absolute `PATH` entries (rejects `.` and relative/drive-relative `PATH` entries), strict UTF-8 decoding, and bounded subprocess timers (`25,000 ms` per command / `60,000 ms` overall budget calibrated for Windows/Linux native module cold loads; bounded process-group / system `taskkill.exe` cleanup allowance `<= 2,500 ms` POSIX / `<= 4,500 ms` Windows — up to `3,000 ms` `taskkill.exe` timeout + `1,500 ms` PID exit confirmation).
- **Resolution Precedence (Fail-Closed):**
  1. Explicit `--cli-path <path>` (fail closed if missing/invalid — never falls back silently)
  2. `LOGOCRAFTER_CLI_BIN` env var (fail closed if missing/invalid — never falls back silently)
  3. Verified co-located monorepo checkout (`../../../packages/cli/dist/index.js` resolved via `import.meta.url`, verified against root `package.json` `logo-crafter-monorepo`, `pnpm-workspace.yaml`, and `@logo-crafter/cli` `bin`)
  4. Bounded absolute `PATH` search (never resolves `.` or relative directories; on Windows, direct `.exe` or safe `@logo-crafter/cli` `package.json` entry adjacent to `.cmd` shim — never executes `.cmd`/`.bat` directly)
- **Readiness Semantics (`null` = Not Checked):**
  - `readiness.cliReady`: CLI reachable + Node `>=22.12.0` + valid v1 `capabilities` (canonical `major.minor.patch` version, exact 14 commands, `provider: "cloudflare"`)
  - `readiness.localReady`: `cliReady` + `doctor.readiness.localProcessing === true` + `doctor.checks.vectorizers.imagetracer.ok === true`
  - `readiness.neplexReady`: `localReady` + `doctor.checks.vectorizers.neplex.ok === true`
  - `readiness.brandKitReady`: `localReady` + `doctor.readiness.brandKit === true` + explicit `doctor.checks.brandKit` (`fonts.ok && pdf.ok && zip.ok`) — note: when `ZIP_RUNTIME_UNAVAILABLE` warning is emitted with `fonts.ok && pdf.ok`, `favicon` and `brand-kit --no-zip` remain usable while full `--zip` kits fail closed
  - `readiness.aiReady`: `cliReady` + `doctor.readiness.aiInference === true` + `credentialsConfigured === true` + `ledgerInitialized === true` + `ledgerHealthy === true` + valid `quota.data.usage` (`quotaReadable === true`) (never infer AI readiness from `doctor.healthy` alone if `ledgerInitialized === false`)
- **Helper Exit Codes (`0..5`, helper-specific):** `0` requested readiness met; `1` internal helper error; `2` invalid helper flags; `3` CLI unavailable/incompatible; `4` requested readiness not satisfied; `5` subprocess timeout, invalid JSON/envelope, or execution error.

## 2. Public CLI Reference (14 Commands)

### Global Rules
- Always pass `--json` on every invocation to parse single-line/formatted JSON Envelope v1 (`schemaVersion: 1`, `success`, `command`, `data`, optional `usage`, `warnings`, or `error: { code, message, retryable, details }`).
- Production CLI stores canonical credentials (`credentials.txt`) and quota ledger (`ledger.json`) under OS user identity (`os.userInfo().homedir` -> `<UserHome>\AppData\Local\LogoCrafter\` on Windows 11 `x64`) rather than arbitrary env overrides.
- User-facing Cloudflare onboarding uses a single canonical-store CLI flow: the user runs `logocrafter setup` directly in their own terminal (agents must **never** ask the user to paste API tokens/Account IDs into chat).
- Artifacts never overwrite existing targets unless explicit `--overwrite` is supplied (and `--input` cannot overlap `--output`).

### System & Readiness Commands

| Command | Mode | Key Flags & Rules |
|---|---|---|
| `setup` | Local write (+ opt auth ping) | `--stdin` (read JSON or `KEY=VALUE` via stdin), `--skip-verify` (skip `0`-Neuron `verifyAuth()` check before saving), `--daily-limit <neurons>` (`1..5000`, default `5000`), `--clear` (remove canonical-store `credentials.txt` without touching `ledger.json`), `--json`. Interactive TTY prompts on `stderr` for Account ID and `*`-masked API Token; **rejects** `--api-token`, `--account-id`, or unknown flags fail-closed (Exit `2` `INVALID_INPUT`) and fails closed on non-TTY without `--stdin`/`--clear` (Exit `2` `INVALID_INPUT`) or in-repo state dir (Exit `3` `FORBIDDEN_IN_REPO_CREDENTIALS`). Writes `<stateDir>/credentials.txt` atomically (`0o600`) and auto-initializes `ledger.json` only if uninitialized (preserving any existing ledger untouched). Never echoes raw Account ID or API Token to stdout/stderr/JSON. `data` on save: `{ configured: true, cleared: false, source: "canonical-store", verified, ledgerInitialized: true, ledgerAlreadyInitialized, dailyLimit, stateDir }`; on `--clear`: `{ configured: false, cleared: true, removed, source: "canonical-store", verified: false, ledgerInitialized, ledgerAlreadyInitialized, stateDir }`. |
| `init` | Local write | `--daily-limit <neurons>` (`1..5000`, default `5000`), `--dry-run`, `--json` (`--overwrite` unsupported; requires user authorization; fails `ALREADY_INITIALIZED` if ledger/sentinel exists) |
| `doctor` | Offline (opt `--check-auth`) | `--check-auth` (user-initiated auth verify, `0` Neurons), `--json` |
| `capabilities` | Offline | `--json` (returns version, Node min, limits, enums, 14 `implementedCommands`) |
| `quota` | Offline | `--task-id <id>` (optional per-task totals), `--json` (requires initialized ledger) |

### Inspection & AI Inference Commands

| Command | Key Flags & Constraints |
|---|---|
| `inspect` | `--input <path>` (`png`, `jpeg`, `webp`: `<=16 MiB`, `<=16,000,000` pixels; restricted static `svg`: `<=4 MiB` only — no `<script>`, `<style>`, `url()`, `<text>`), `--task-id <id>`, `--json` (`0` Neurons). Note: downstream editing/processing/export commands accept **raster inputs ONLY**. |
| `generate` | `--task-id <id>` (`^[a-z0-9][a-z0-9_-]{1,47}$`), `--output <dir\|file.png>`, `--round <n>` (`1..3`, default `1`), `--prompt <text>` or `--prompt-file <path>` (`<=8192` B), `--width <px>` / `--height <px>` (`256..1920`, `<=3,686,400` px, default `1024`), `--count <n>` (`1..3`, default `1`), `--seed <n>`, `--guidance <n>` (`(0..30]`), `--timeout-ms <ms>` (`100..600000`, default `120000`), `--dry-run`, `--overwrite`, `--json`. Multi-concept directory runs write zero-padded **`concept-01.png`**, `concept-02.png`, `concept-03.png` (prefer reading `data.plannedOutputs` / `data.outputs[].path`). |
| `edit` | `--task-id <id>`, `--round <n>` (`1..3`), `--input <paths...>` (`1..4` **user-approved raster** refs `png`/`jpeg`/`webp`, **`<=8 MiB` per file / `<=32 MiB` total for both ordinary `edit` and `--auto-resize-ref`**; ordinary refs `<=512x512` & `<=262,144` px, or add `--auto-resize-ref` for source refs `<=4096x4096` & `<=16,000,000` px downscaled in-memory to `<=512x512` & `<=262,144` px), `--prompt` / `--prompt-file`, `--width`/`--height`, `--seed`, `--guidance`, `--timeout-ms`, `--output <file.png\|dir>`, `--dry-run`, `--overwrite`, `--json`. **Always produces 1 output; `--count` is NOT supported.** |

### Local Processing & Brand Kit Commands (`0` Neurons, Raster Inputs Only, No `init` Required)

| Command | Key Flags & Constraints |
|---|---|
| `remove-bg` | `--input <raster>` (`png`/`jpeg`/`webp`, `<=16 MiB`, `<=4096` px, `<=16,000,000` px), `--output <file.png>`, `--tolerance <n>` (`1..120`, default `30`), `--feather-rings <n>` (`0..5`, default `2`), `--clear-pockets` (default `false`), `--task-id <id>`, `--dry-run`, `--overwrite`, `--json` |
| `resize` | `--input <raster>` (`png`/`jpeg`/`webp`, `<=16 MiB`, `<=4096` px, `<=16,000,000` px), `--output <file.png>`, `--mode <contain\|cover\|fill\|square-pad>` (default `contain`; `square-pad` requires equal `--width`/`--height`), `--width <px>` / `--height <px>` (`16..4096`, **`width * height <= 16,000,000` pixels**), `--background <transparent\|#RRGGBB\|#RRGGBBAA>` (default `transparent`), `--task-id <id>`, `--dry-run`, `--overwrite`, `--json` |
| `palette` | `--input <raster>` (`png`/`jpeg`/`webp`, `<=16 MiB`, `<=4096` px, `<=16,000,000` px), `--max-colors <n>` (`1..12`, default `5`), `--format <json\|css>` (default `json`), `--output <path>` (must match `.json` / `.css`), `--task-id <id>`, `--dry-run`, `--overwrite`, `--json` |
| `vectorize` | `--input <raster>` (`png`/`jpeg`/`webp`, `<=8 MiB`, `<=2048` px, `<=4,194,304` px), `--output <file.svg>`, `--engine <imagetracer\|neplex>` (default `imagetracer`), `--max-colors <n>` (`2..16`, default `10`), `--timeout-ms <ms>` (`100..60000`, default `60000`), `--task-id <id>`, `--dry-run`, `--overwrite`, `--json` (outputs restricted static SVG `<=4 MiB`; `<text>`/`<style>`/`url()`/`<image>` rejected) |
| `favicon` | `--input <raster>` (`png`/`jpeg`/`webp`, `<=16 MiB`, `<=4096` px, `<=16,000,000` px), `--output <dir>` (dedicated directory; `8` files), `--background <color>`, `--padding <ratio>` (`0..0.3`, default `0.08`, Apple Touch `0.12`), `--icon-only`, `--name <appName>`, `--task-id <id>`, `--dry-run`, `--overwrite`, `--json` |
| `brand-kit` | `--input <raster>` (`png`/`jpeg`/`webp`, `<=16 MiB`, `<=4096` px, `<=16,000,000` px), `--output <dir>` (dedicated directory; `22` files / `21` `--no-zip`), `--name <brandName>`, `--tagline <text>`, `--engine <imagetracer\|neplex>` (default `imagetracer`), `--max-colors <n>` (`1..12`, default `5`; vectorize clamps `max(2, n)`), `--light-bg <#RRGGBB>` (default `#FFFFFF`), `--dark-bg <#RRGGBB>` (default `#0C0C0B`), `--padding <ratio>` (`0..0.3`), `--icon-only`, `--zip` / `--no-zip` (default `--zip`), `--timeout-ms <ms>` (`100..180000`, default `180000`), `--task-id <id>`, `--dry-run`, `--overwrite`, `--json` |

## 3. Quota Accounting & CLI Exit Codes

- **Pricing Unit:** `centiNeurons` (`100` centiNeurons = `1` Neuron); `2,605` per `512x512` output tile + `537` per `<=512x512` reference input image (`1024x1024` `generate` ≈ `104.20` Neurons; `edit` with 1 ref ≈ `109.57` Neurons).
- **Task Limits:** Max `3` requests/round (`--round 1..3`), max `3` rounds/task, max `9` requests/task. Default daily cap `5,000` Neurons (admin cap `<= 10,000`).
- **CLI Exit Codes:**
  - `0`: Success
  - `1`: Internal / I/O / runtime dependency failure (`INTERNAL_ERROR`, `IO_ERROR`)
  - `2`: Invalid usage / invalid flags (`--api-token`, `--account-id`, non-TTY `setup` without `--stdin`/`--clear`, placeholder credential values) / invalid SVG/raster bounds / file exists without `--overwrite` (`INVALID_INPUT`, `FILE_EXISTS`, `FILE_NOT_FOUND`, `ALREADY_INITIALIZED`)
  - `3`: Credentials or auth failure (`MISSING_CREDENTIALS`, `AUTH_FAILED`, `FORBIDDEN_IN_REPO_CREDENTIALS`)
  - `4`: Quota / rate-limit / lock / corrupt ledger (`BUDGET_EXHAUSTED`, `RATE_LIMITED`, `BUDGET_LEDGER_CORRUPT`, `BUDGET_LOCK_TIMEOUT`)
  - `5`: Timeout, network, malformed API response, or malformed decoded image (`TIMEOUT`, `NETWORK_ERROR`, `API_ERROR`, `MALFORMED_RESPONSE`, `MALFORMED_IMAGE`) — check `details.completedOutputs` and `details.accountingUncertain`; **never** auto-retry!

## 4. Executable Workflow Examples

```bash
# 1. Pre-flight check (local default, then AI readiness when inference is needed)
node skills/logo-crafter/scripts/check-tool.mjs --mode local --json
node skills/logo-crafter/scripts/check-tool.mjs --mode ai --json

# 1b. If AI readiness is false because credentials/ledger are not configured yet, ask the user
# to run `logocrafter setup` directly in their own terminal (never paste tokens into chat), then re-run --mode ai:
#   logocrafter setup
# Or non-interactive stdin / JSON / clear examples:
logocrafter setup --daily-limit 5000 --json
logocrafter setup --clear --json

# 2. Save sanitized prompt to ./brief-prompt.txt, preview exact plan & cost with --dry-run (reads data.plannedOutputs -> ./out/round-1/concept-01.png..concept-03.png)
logocrafter generate --task-id brand-fox-01 --round 1 --prompt-file ./brief-prompt.txt --width 1024 --height 1024 --count 3 --output ./out/round-1 --dry-run --json

# 3. After user approves exact prompt, output dir, and cumulative Neuron budget, run live generation with IDENTICAL flags (only removing --dry-run) and inspect data.outputs[0].path
logocrafter generate --task-id brand-fox-01 --round 1 --prompt-file ./brief-prompt.txt --width 1024 --height 1024 --count 3 --output ./out/round-1 --json
logocrafter inspect --input ./out/round-1/concept-01.png --task-id brand-fox-01 --json

# 4. Refinement: preview edit with --dry-run using user-approved reference image, confirm cumulative budget & reference consent, then execute IDENTICAL command without --dry-run (edit outputs 1 PNG; no --count)
logocrafter edit --task-id brand-fox-01 --round 2 --input ./out/round-1/concept-01.png --auto-resize-ref --prompt "Keep the cobalt fox silhouette on flat pure white (#FFFFFF); refine ear lines to sharp emerald teal (#0D9488)" --width 1024 --height 1024 --output ./out/round-2/refined.png --dry-run --json
logocrafter edit --task-id brand-fox-01 --round 2 --input ./out/round-1/concept-01.png --auto-resize-ref --prompt "Keep the cobalt fox silhouette on flat pure white (#FFFFFF); refine ear lines to sharp emerald teal (#0D9488)" --width 1024 --height 1024 --output ./out/round-2/refined.png --json
logocrafter inspect --input ./out/round-2/refined.png --task-id brand-fox-01 --json

# 5. Deterministic local processing & Brand Kit export (0 Neurons, raster inputs only)
logocrafter remove-bg --input ./out/round-2/refined.png --output ./out/logo-transparent.png --tolerance 30 --feather-rings 2 --json
logocrafter resize --input ./out/logo-transparent.png --output ./out/avatar-512.png --mode square-pad --width 512 --height 512 --background transparent --json
logocrafter palette --input ./out/logo-transparent.png --max-colors 5 --format css --output ./out/brand-colors.css --json
logocrafter vectorize --input ./out/logo-transparent.png --output ./out/logo.svg --engine imagetracer --max-colors 6 --json
logocrafter favicon --input ./out/logo-transparent.png --output ./out/favicons --name "My App" --padding 0.08 --json
logocrafter brand-kit --input ./out/logo-transparent.png --output ./out/brand-kit --name "My App" --tagline "Built with Clarity" --engine imagetracer --max-colors 5 --json
```
