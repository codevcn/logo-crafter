# CLI Contract Specification: `logocrafter` (`v0.2.1` Windows 11 `x64`)

## 1. Global Agent-First Rules & Authorization Boundaries (`A13`)

- **Three-Role Authorization Separation:**
  1. **User Credential & Quota Bootstrap (`logocrafter setup` / `logocrafter init`):**
     - **`logocrafter setup` (Single User-Facing Onboarding Command):** Interactively prompts on `stderr` for Cloudflare Account ID and `*`-masked API Token (validating non-placeholder length `>= 8`), optionally verifies credentials via `verifyAuth()` (`0` Neurons, bypassed only with `--skip-verify`), writes `<UserHome>\AppData\Local\LogoCrafter\credentials.txt` atomically (`0o600`) strictly outside protected workspace roots (`FORBIDDEN_IN_REPO_CREDENTIALS`, Exit `3`), and auto-initializes `ledger.json` + `.init` via `quotaService.init` only if neither exists yet (preserving any existing ledger untouched). Strictly rejects `--api-token`, `--account-id`, or unknown CLI flags fail-closed (Exit `2` `INVALID_INPUT`) so secrets never appear in process argv or Agent chat, and fails closed if invoked on non-TTY without `--stdin` or `--clear` (Exit `2` `INVALID_INPUT`). `--clear` safely removes only canonical `credentials.txt` without touching `ledger.json`. Environment variables (`CLOUDFLARE_*` / `LOGO_CRAFTER_CLOUDFLARE_*`) and `LOGO_CRAFTER_CREDENTIALS_FILE` remain supported inside `loadCloudflareCredentials()` strictly for non-interactive CI and automated test overrides rather than user-facing setup workflows.
     - **`logocrafter init` (One-Time Ledger Bootstrap Only):** Permitted **only** when the local store (`resolveCanonicalStateDir()` -> `ledger.json` and `ledger.json.init`) does NOT yet exist. If state or initialization sentinel already exists, `init` MUST reject with `ALREADY_INITIALIZED` (Exit Code `2`), **even if `--overwrite` or any flag is passed** (`--overwrite` is unsupported on `init`).
  2. **Ordinary Agent Execution (`generate`, `edit`, `quota`, local tools):** Never exposes `--config-dir` CLI overrides or `LOGOCRAFTER_STATE_DIR` / `LOGOCRAFTER_STATE_HOME` / `LOCALAPPDATA` / `XDG_STATE_HOME` / `HOME` / `USERPROFILE` production overrides (`resolveCanonicalStateDir()` derives canonical state strictly from native OS user identity `os.userInfo().homedir`, preventing shadow directories/budgets across ordinary invocations), never accepts `--reset` or limit-raising flags (invocation caps may only tighten monotonically below persisted defaults), and treats NO CLI flag (including any self-declared `--force` / `--user-authorized`) as a security boundary. Live E2E tests share the authoritative production ledger; offline subprocess tests use an unshipped test-only harness entrypoint (`tests/helpers/isolated-cli-runner.ts`) injecting `createApplication({ stateDirectory, ... })`.
  3. **Human Administrative Configuration (Outside Agent CLI):** Modifying locked quota thresholds above the initial `<= 5,000 Neurons/day` default (up to Cloudflare's `10,000` free cap) or recovering/clearing a dead-owner lock requires direct human administrative action on the OS machine outside the Agent-facing CLI toolset.
- **Single Authoritative Transactional Ledger (`A13(6)`, `A03`):**
  - Instead of splitting state across separate task and daily files, **all four budget tiers** (**per-request**, **per-round**, **per-task**, and **daily UTC**) reside inside **one authoritative OS-user-bound ledger file**: `os.userInfo().homedir` canonical store (`AppData/Local/LogoCrafter/ledger.json` on Windows, `.local/state/logo-crafter/ledger.json` on Linux, `Library/Application Support/LogoCrafter/ledger.json` on macOS), guarded by `ledger.json.lock` and tracked by creation sentinel `ledger.json.init`.
  - Within **one exclusive lock acquisition** and **one atomic `.tmp` → `fsync` → `rename` write**, `reserveBatch()` atomically validates all 4 tiers against the active `taskId`, `round`, and `utcDate` (plus pre-reservation derived seed range `seed + count - 1 <= MAX_SEED`) before network dispatch — eliminating cross-file partial commit risk. Right before `transport.fetch()`, `assertDispatchableForCurrentUtcDay()` re-validates that the reservation has not crossed a UTC day rollover (settling expired reservations as `crashed_unresolved` with `BUDGET_EXHAUSTED` and `0` HTTP requests sent).
- **Stable Task / Session Identity:**
  - AI inference & billing workflows (`generate`, `edit`, `quota`) bind to `--task-id <id>` (`^[a-z0-9][a-z0-9_-]{1,47}$`) tracked inside the authoritative ledger.
  - Local offline processing commands (`inspect`, `remove-bg`, `resize`, `palette`, `vectorize`, `favicon`, `brand-kit`) accept optional `--task-id <id>` strictly as **non-ledger trace metadata** (`D05`); they NEVER read, write, lock, or require `ledger.json`.
- **Fail-Closed Failure Matrix (`A13(7)`):**
  - **Missing ledger after initialization (`ledger.json` absent while `.init` exists):** Abort immediately with `BUDGET_LEDGER_CORRUPT` (Exit Code `4`), `0` HTTP requests sent, NEVER auto-recreate a zero-usage budget.
  - **Corrupted / semantically under-reported / duplicate-ID ledger:** Abort immediately with `BUDGET_LEDGER_CORRUPT` (Exit Code `4`).
  - **Contended / locked ledger past timeout:** Abort immediately with `BUDGET_LOCK_TIMEOUT` (Exit Code `4`); timed-out waiter verifies ownership `lockToken` was not acquired and **never** deletes another owner's lock.
  - **Interrupted mid-flight transaction:** Next reader preserves/reconciles active or dead-PID `"reserved"` record conservatively (`crashed_unresolved`), retaining 100% of `reservedNeurons`.
- **Stream & Output Hygiene (`A10`):**
  - `--json`: `stdout` MUST emit strictly one valid JSON object (`schemaVersion: 1`) across normal runs, `--help --json`, `--version --json`, subcommand `--help --json`, and error paths. Diagnostics go to `stderr` passed through `redactSecrets()` (in `--json` error mode, `stderr` stays empty and structured `ErrorEnvelope` is emitted once to `stdout`). Unrecognized subcommands fall back strictly to `"command": "unknown-command"` in JSON mode rather than echoing arbitrary positional strings into `command`.
  - Never echo raw API tokens, Account IDs, raw Cloudflare response bodies, arbitrary non-numeric provider error strings, sensitive filesystem paths, or large Base64 payloads.
- **Uniform `--dry-run`, `--overwrite`, and Output Destination Contract (`D03`, `TASK-002`):**
  - Artifact-producing and network commands (`generate`, `edit` in `TASK-002`, and `TASK-003`+ commands when added) MUST support both `--dry-run` and `--overwrite`.
  - **Normalized PNG Output Format (`D03`):** `generate` and `edit` validate every decoded provider image (`sharp`) and normalize saved files exclusively to **PNG** (`.png`) — JPEG bytes are never saved under a `.png` extension.
  - **Single vs Multi-Image Output Destinations:**
    - When `--count 1` (single image, or `edit`), `--output` designates a single target `.png` file path.
    - When `--count > 1` (2–3 concepts), `--output` designates a target **directory**; files are written deterministically (`concept-01.png`, `concept-02.png`, `concept-03.png` — or non-colliding zero-padded sequence verified before dispatch).
  - **Pre-Dispatch Check, Race-Safe No-Overwrite & Separated Publish/Settlement Contract (`A07`, `A08`, `A09`, `A14`):**
    - Every planned output destination AND all existing ancestor path segments are inspected directly via `fs.lstatSync()` (without `fs.existsSync()` pre-checks) BEFORE quota reservation / HTTP dispatch — treating only `ENOENT` as absent and immediately rejecting regular-file ancestors, valid or dangling symbolic links (on both target `.png` paths and ancestors, regardless of `--overwrite`), existing directory PNG targets (even with `--overwrite`), mixed directory/file targets, and `seed + count - 1 > MAX_SEED` with `INVALID_INPUT` (`0` reservations, `0` HTTP calls). Existing regular files fail deterministically with `FILE_EXISTS` (Exit Code `2`) unless `--overwrite` is explicitly passed.
    - **Atomic Staging & Race-Safe No-Overwrite (`A08`, `O05`):** Content is written and `fsyncSync`-flushed to an adjacent temp file first (preventing half-written PNG artifacts on write/fsync failures); non-overwrite publication uses `fs.linkSync` (throwing `FILE_EXISTS` on concurrent `EEXIST` without disturbing an existing destination, and failing closed with `IO_ERROR` without fallback if an underlying filesystem does not support hard links per `O05`), and `--overwrite` replaces atomically via `fs.renameSync`.
    - **OS-User Canonical Store Scope (`O04`):** Because canonical identity binds to each OS user context (`os.userInfo().homedir`), separate OS environments (e.g., Windows vs WSL2 Ubuntu Linux user accounts) maintain independent local ledgers rather than sharing quota cross-OS.
    - **Separated Publish vs Settlement & Partial Batch Contract (`A08`):** Once an output PNG is published on disk, it is immediately recorded in `completedOutputs`. If subsequent quota settlement fails (`BUDGET_LEDGER_CORRUPT`), the Error Envelope emits `completedOutputs`, sets `error.details.accountingUncertain: true`, NEVER double-settles the already-published file as `post_write_error`, and omits `usage` (never fabricating fake zero usage) if the ledger cannot be read. All other pre-write inference/post-write errors retain 100% of dispatched/remaining batch quota conservatively (`settled_api_error`, `settled_timeout`, `settled_malformed`, `settled_post_write_error`, `crashed_unresolved`).
  - With `--dry-run`, commands validate inputs (including batch seed bounds), estimate `estimatedUsage`, run full destination preflight & read-only quota checks (advisory check, not a reservation guarantee), emit planned output paths + `"dryRun": true`, and perform `0` file writes and `0` HTTP calls.
- **Windows-Only Release Target (`v0.2.1`):** `@logo-crafter/cli` targets **Windows 11 (`x64`)** with `"os": ["win32"]` in `packages/cli/package.json` and `Node.js >= 22.12.0`. Quote/resolve paths containing spaces, non-ASCII characters, or UNC/drive prefixes via `node:path`.

- **Local-Only Execution Independence (`TASK-003` + `TASK-004`):**
  - `inspect`, `remove-bg`, `resize`, `palette`, `vectorize`, `favicon`, and `brand-kit` consume `0` Neurons, require **no `init`**, **no Cloudflare credentials**, and **no quota ledger/lock access** (succeeding cleanly even if `ledger.json` is absent or corrupt). Optional `--task-id` is validated against `TASK_ID_REGEX` purely as trace metadata; responses emit no fabricated quota `usage` object.
  - Brand Kit directory publication (`directory-publisher.ts`): `--output <dir>` names a dedicated destination directory whose parent already exists as a regular non-symlink directory, rejecting source paths inside/overlapping `<dir>`, rejecting symlinks/files, rejecting `--overwrite` unless `<dir>` is empty or a verified complete prior `favicon` kit (full chunk/CRC/IDAT + bounded `sharp` decode of all 6 PNGs and 3 embedded `16/32/48` ICO PNG payloads, exact relative icon refs & `purpose: "any"` in `site.webmanifest`) or `brand-kit` (strict `brand-kit.json` schema + unique records + matching disk byte sizes & SHA-256 across all 20 tracked artifacts, decoded `favicons/*` PNG/ICO/webmanifest checks, and single-authoritative restricted PKZIP Central Directory/local-header verification enforcing 0-length EOCD comments, contiguous LFH spans covering `[0, cdOffset)`, `cdOffset + cdSize === eocdOffset`, expected byte-size match, native `zlib.inflateRawSync({ maxOutputLength })` bounded DEFLATE inflation, and CRC32/SHA-256 correspondence without secondary `JSZip.loadAsync` re-parsing when `brand-kit.zip` exists, retaining the lazy `jszip` readiness gate for existing-ZIP overwrite while keeping `--no-zip` on absent/no-zip targets unblocked), checking `lstat` aggregate staging budgets (`128 MiB` content incl. `--no-zip`, `256 MiB` total) before streaming descriptor hashing, verifying worker manifest/ZIP digests before commit, and using atomic `.tx.json.tmp` journal replacement + rollback/preservation across `backing_up`, `replacing`, `committed`, and post-commit backup cleanup failure (`IO_ERROR` preserving the committed journal and pending backup without false prior-kit restoration claims).
  - Bundled typography & dependency isolation (`typography.ts`, `style-guide.ts`, `zip-writer.ts`): `--name` (`<= 80` codepoints / `<= 256` bytes) and `--tagline` (`<= 160` codepoints / `<= 512` bytes) normalize to NFC, validate full ASCII + Vietnamese coverage against bundled `Noto Sans` (`OFL-1.1`), reject control/bidi/unsupported characters or layout overflow (`INVALID_INPUT`), and never consult system fonts or download fonts at runtime. `pdf-lib`, `@pdf-lib/fontkit`, and `jszip` are lazy-loaded at Brand Kit service/capability boundaries so missing/unloadable dependencies report `readiness.brandKit: false` in `doctor` cleanly without breaking unrelated commands (`favicon`, `inspect`, `resize`, `palette`, `vectorize`, `capabilities`), and `--no-zip` succeeds even when `jszip` is unavailable.
  - Brand Kit PDF guide (`style-guide.ts`): renders a fixed 2-page A4 `brand-guide.pdf` fitting card labels safely within panel margins and displaying **all** extracted palette entries (`1..12` via `--max-colors`) with `HEX`, `rgb(r, g, b)`, coverage `%`, and CSS variable names on Page 2 without silent omission.
  - Same-input-path protection (`TASK-003` `A01`): `remove-bg`, `resize`, `palette`, `vectorize`, AND `edit` (with or without `--auto-resize-ref`, in both execution and `--dry-run` modes) reuse `assertNotSameFileAsInputs()` before reference downscaling, quota reservation, or HTTP dispatch to reject `--output` destinations resolving to any `--input` file (`INVALID_INPUT`, Exit `2`) even when `--overwrite` is supplied.
  - Pixel cap precision (`O14`): local raster bounds enforce `<= 16,000,000 pixels` (`16 million pixels`; e.g., `4096x4096 = 16,777,216` exceeds the pixel cap and is rejected even though each edge is `<= 4096`).
  - Raster `transparentFraction` (`inspect`): computed over `alpha < 16` rounded to 4 decimal places; when at least 1 pixel has `alpha >= 16`, `transparentFraction` is capped at `<= 0.9999` (`1` denotes strictly `0` visible pixels, `empty-transparent`, `A04`, `O07`). Palette extraction and polarity backdrop/foreground analysis obey a shared `<= 65,536` combined grid + border RGBA read budget (`A08`).
  - Restricted static SVG geometry & fail-closed worker IPC (`A03`, `A05`, `A09`, `A10`): SVG inspection validates strict single-comma separators, drawable `path d` segments (`drawableSegments > 0`, rejecting moveto/closepath-only `<path>`), accumulated relative coordinates & `viewBox` origins in `[-65,536..65,536]`, `points` pairs, bounded composed affine `transform` chains and nested `<g>` ancestor matrices (`|a,b,c,d| <= 1,000`, `|e,f| <= 65,536`), required shape attributes, stroke/opacity bounds, and segment complexity limits (`<= 200,000` cmds/element, `<= 500,000` total); vectorization workers require `exit code === 0`, `signal === null`, validated IPC schema, non-empty validated drawable geometry, and static error-message allowlisting.

## 2. Commands (`14/14` Implemented in `v0.2.1`)

> **Complete CLI Milestone Rule:** All 14 roadmap commands are implemented (`deferredCommands: []`); `logocrafter capabilities` reports the complete active feature set accurately (`0` stubs).

| Command | Milestone | Purpose | Key Flags | Network / Inference |
|---|---|---|---|---|
| `logocrafter setup` | `v0.2.0`–`v0.2.1` | Canonical user-facing Cloudflare credential + quota bootstrap: prompts on `stderr` for Account ID and `*`-masked API Token (or reads `--stdin` JSON/`KEY=VALUE`), validates non-placeholder length `>= 8`, enforces outside-workspace containment (`FORBIDDEN_IN_REPO_CREDENTIALS`), writes `<stateDir>/credentials.txt` (`0o600`), verifies auth (`0` Neurons unless `--skip-verify`), auto-inits `ledger.json` only if absent (`--clear` removes only `credentials.txt`). Rejects `--api-token`/`--account-id` and non-TTY without `--stdin`/`--clear` (`INVALID_INPUT`). Returns `{ configured, cleared, [removed], source: "canonical-store", verified, ledgerInitialized, ledgerAlreadyInitialized, dailyLimit, stateDir }` without echoing raw secrets. | `--stdin`, `--skip-verify`, `--daily-limit` (`1..5000`, def `5000`), `--clear`, `--json` | Optional read-only (`0` Neurons unless `--skip-verify` or `--clear`) |
| `logocrafter init` | `TASK-002` | **One-time** bootstrap of OS-user canonical store (fails `ALREADY_INITIALIZED` if present; no `--overwrite`, no `--config-dir`) | `--daily-limit` (`<= 5000`), `--dry-run`, `--json` | No |
| `logocrafter doctor` | `TASK-002`–`TASK-004` | Verify Node `>= 22.12.0`, `sharp`, vectorizers (`imagetracer`, `neplex`), Brand Kit checks (`fonts`, `pdf`, `zip`), credentials containment, ledger health, `readiness: { localProcessing, brandKit, aiInference }`, optional `--check-auth` ping | `--check-auth`, `--json` | Optional read-only (`0` Neurons) |
| `logocrafter capabilities` | `TASK-002`–`v0.2.1` | Output truthful JSON manifest of all 14 commands, formats, engines, typography, local/inference/brand-kit limits & accounting | `--json` | No |
| `logocrafter generate` | `TASK-002` | Generate 1–3 logo concepts (`flux-2-klein-4b`, output `256..1920`, normalized PNG) | `--task-id`, `--round`, `--prompt` / `--prompt-file`, `--width`, `--height`, `--count`, `--seed`, `--guidance`, `--output`, `--dry-run`, `--overwrite`, `--json` | Yes (atomic 4-tier guarded) |
| `logocrafter edit` | `TASK-002` / `TASK-003` | Edit using 1–4 validated raster references (`<= 512×512` default; opt-in `--auto-resize-ref` downscales verified `<= 4096 px / <= 16 MP / <= 8 MiB` refs in-memory `fit: "inside"` `<= 512×512`) | `--task-id`, `--round`, `--input <path...>` (1..4), `--prompt` / `--prompt-file`, `--width`, `--height`, `--seed`, `--guidance`, `--timeout-ms`, `--auto-resize-ref`, `--output`, `--dry-run`, `--overwrite`, `--json` | Yes (atomic 4-tier guarded) |
| `logocrafter inspect` | `TASK-002` / `TASK-003` | Inspect **raster** (`PNG|JPEG|WebP` `<= 16 MiB / 16 MP`: 7 base fields + `transparentFraction`, `inkPolarity`, `palettePreview`) and **SVG** (`<= 4 MiB` via `saxes` restricted static profile) | `--input`, `--task-id`, `--json` | No |
| `logocrafter quota` | `TASK-002` | **Read-only** report of `utcDate`, `taskId` usage, `estimatedUsage`, `localTrackedUsage`, `providerReportedUsage`, and remaining caps (no `--reset`) | `--task-id`, `--json` | No |
| `logocrafter remove-bg` | `TASK-003` | Deterministic edge flood-fill background removal, opt-in `--clear-pockets` (default `false`), `--feather-rings` (`0..5`, default `2`), truthful skips | `--input`, `--output`, `--tolerance` (`1..120`, def `30`), `--feather-rings`, `--clear-pockets`, `--task-id`, `--dry-run`, `--overwrite`, `--json` | No |
| `logocrafter resize` | `TASK-003` | Deterministic `sharp` resize (`contain`, `cover`, `fill`, `square-pad`) to exact dimensions (`16..4096`, `<= 16 MP`) | `--input`, `--output`, `--mode`, `--width`, `--height`, `--background`, `--task-id`, `--dry-run`, `--overwrite`, `--json` | No |
| `logocrafter palette` | `TASK-003` | Deterministic sRGB color clustering (`<= 65,536` sampled pixels, `1..12` colors) with optional JSON/CSS file output | `--input`, `--max-colors` (`1..12`, def `5`), `--format` (`json\|css`), `--output`, `--task-id`, `--dry-run`, `--overwrite`, `--json` | No |
| `logocrafter vectorize` | `TASK-003` | Child-process isolated raster-to-SVG (`imagetracer` default or `neplex`, uniform `--max-colors 2..16`, `<= 60s`), restricted SVG validation & metrics | `--input`, `--output`, `--engine` (`imagetracer\|neplex`), `--max-colors` (`2..16`, def `10`), `--timeout-ms` (`100..60000`), `--task-id`, `--dry-run`, `--overwrite`, `--json` | No |
| `logocrafter favicon` | `TASK-004` | Generate 8 deterministic favicon/PWA assets (`favicon.ico` 16/32/48, 6 PNGs including opaque `apple-touch-icon.png` 180×180, `site.webmanifest` `purpose: "any"`) | `--input`, `--output <dir>`, `--background`, `--padding` (`0..0.3`), `--icon-only`, `--name`, `--task-id`, `--dry-run`, `--overwrite`, `--json` | No |
| `logocrafter brand-kit` | `TASK-004` | Build 22-file deterministic Brand Kit (`logos/`, `favicons/`, `social/`, `tokens/`, two-page A4 `brand-guide.pdf`, `brand-kit.json`, `README.md`, `brand-kit.zip` or 21 files with `--no-zip`) in bounded child process (`<= 180s`) | `--input`, `--output <dir>`, `--name`, `--tagline`, `--engine`, `--max-colors` (`1..12`), `--light-bg`, `--dark-bg`, `--padding`, `--icon-only`, `--zip`/`--no-zip`, `--timeout-ms`, `--task-id`, `--dry-run`, `--overwrite`, `--json` | No |

## 3. Standard JSON Envelopes (`--json`)

### Success Envelope
```json
{
  "schemaVersion": 1,
  "success": true,
  "command": "generate",
  "data": {
    "taskId": "task-brand-acme-01",
    "round": 1,
    "provider": "cloudflare",
    "model": "@cf/black-forest-labs/flux-2-klein-4b",
    "outputs": [
      { "path": "D:/path/to/logo-01.png", "width": 1024, "height": 1024, "format": "png", "bytes": 123456 }
    ],
    "dryRun": false
  },
  "usage": {
    "utcDate": "2026-12-08",
    "requests": 1,
    "estimatedUsage": 104.2,
    "localTrackedUsage": 104.2,
    "providerReportedUsage": null,
    "dailyLimit": 5000
  },
  "warnings": []
}
```

### Error Envelope
```json
{
  "schemaVersion": 1,
  "success": false,
  "command": "generate",
  "error": {
    "code": "BUDGET_LEDGER_CORRUPT",
    "message": "Authoritative quota ledger failed semantic or existence validation. Execution halted fail-closed with 0 HTTP requests sent.",
    "retryable": false
  },
  "warnings": []
}
```

## 4. Stable Error Codes & Process Exit Codes

| Exit Code | Error Codes | Meaning |
|---|---|---|
| `0` | — | Success |
| `1` | `INTERNAL_ERROR`, `IO_ERROR` | Unexpected internal or filesystem failure |
| `2` | `INVALID_INPUT`, `FILE_EXISTS`, `FILE_NOT_FOUND`, `ALREADY_INITIALIZED` | Validation failure (including disallowed `--api-token`/`--account-id` flags or non-TTY `setup` without `--stdin`/`--clear`), dimension/MIME mismatch, missing input, existing file without `--overwrite`, or repeated `init` |
| `3` | `MISSING_CREDENTIALS`, `AUTH_FAILED`, `FORBIDDEN_IN_REPO_CREDENTIALS` | Missing/unreadable external credentials, invalid token (`401`/`403`), or path/junction resolving inside workspace |
| `4` | `BUDGET_EXHAUSTED`, `RATE_LIMITED`, `BUDGET_LEDGER_CORRUPT`, `BUDGET_LOCK_TIMEOUT` | Hard quota/cap reached, upstream HTTP `429`, missing-after-init/corrupted ledger, or ownership-safe lock timeout |
| `5` | `TIMEOUT`, `NETWORK_ERROR`, `API_ERROR`, `MALFORMED_RESPONSE`, `MALFORMED_IMAGE` | Upstream Cloudflare network, timeout, body stream error, truncated image, or requested-vs-decoded dimension mismatch |
