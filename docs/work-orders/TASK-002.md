# Work Order — `TASK-002`: CLI Foundation & AI Image Engine (`@logo-crafter/cli`)

- **Task ID:** `TASK-002` (Level `L4`)
- **Project:** Logo Crafter (`logo-crafter-monorepo`)
- **Package / Binary:** `@logo-crafter/cli` (`packages/cli/`) / executable `logocrafter`
- **Alignment Turn:** `ALIGN-TASK002-1` (`Architecture Decision: APPROVED_WITH_REFINEMENTS`, `Alignment Status: APPROVED`)
- **Prerequisite Baseline:** `TASK-001` & `TASK-001R` (`APPROVED`, Phase 0 historical ledger `poc/.out/cloudflare/cloudflare-ledger.json` preserved untouched)
- **Date:** `2026-12-08`

---

## 1. Architecture & Module Boundaries (Modular Monolith)

No DI framework, database server, Web UI, or background daemon is introduced. Production code resides cleanly inside `packages/cli/` and **never** imports runtime modules directly from `poc/` (reusing proven knowledge, algorithms, and regression cases within clean production modules; no separate shared workspace package is needed yet).

```text
packages/cli/
├── src/
│   ├── cli/                 # Commander wiring, argument parsing, JSON stdout/stderr, exit codes 0..5
│   │   ├── commands/
│   │   └── output/
│   ├── core/                # Use-case coordinators & execution policy enforcement
│   │   └── services/
│   ├── config/              # External credentials & canonical OS settings loader (exact path containment)
│   ├── schemas/             # Zod runtime validation & JSON envelope v1 contracts
│   ├── errors/              # Typed errors, numeric diagnostics, static messages & redactSecrets()
│   ├── quota/               # Pure integer centiNeuron policy, estimator, ledger schema/store, lockToken lock, quota-service
│   ├── providers/           # Provider-agnostic ImageProvider interface + Cloudflare REST adapter
│   │   ├── image-provider.ts
│   │   └── cloudflare/
│   ├── image/               # Raster validation (magic bytes, limits, non-animated) & basic metadata inspection
│   │   ├── validation/
│   │   └── inspect/
│   ├── storage/             # Safe atomic writes, race-safe no-overwrite, overwrite checks
│   ├── composition-root.ts  # Constructor/factory wiring & test dependency injection boundary
│   └── index.ts
├── tests/
│   ├── unit/
│   ├── integration/
│   ├── e2e/                 # Subprocess CLI tests with mocked HTTP transport
│   └── fixtures/
├── scripts/
│   └── live-e2e.ts          # Explicit opt-in live Cloudflare E2E verification script (not Agent-facing CLI)
├── package.json
└── tsconfig.json
```

### Mandatory Architectural Invariants
1. `cli/` handlers never call `fetch`, `sharp`, or filesystem/ledger internals directly.
2. `core/` depends on the `ImageProvider` interface — never imports Cloudflare HTTP/multipart details.
3. All inference dispatch routes through `quota/` (`QuotaService`); providers cannot bypass quota or auto-retry inference inside `TASK-002`.
4. Pure `quota/` policy logic has zero filesystem or HTTP dependencies.
5. Zero runtime imports from `poc/`.

---

## 2. Locked Design Decisions (`D01`–`D05`)

- **`D01` — `inspect` Scope (`TASK-002` vs `TASK-003`):**
  - `TASK-002` supports **raster metadata only** (`PNG`, `JPEG`, `WebP` up to `16 MiB` and `16 megapixels`): `format`, `width`, `height`, `channels`, `hasAlpha`, `byteSize`, `aspectRatio`. (`hasAlpha: true` reports channel presence, not pixel transparency.)
  - `transparentFraction`, `inkPolarity`, `palettePreview`, and **SVG inspection** are deferred cleanly to `TASK-003`.
- **`D02` — Reference Image Resizing (`logocrafter edit`):**
  - Reject reference images exceeding `512 × 512` (`262,144` pixels) with `INVALID_INPUT` (`Exit 2`). Do NOT add `--auto-resize-ref` in `TASK-002` (deferred to `TASK-003`). Accepts 1–4 verified reference images per edit request.
- **`D03` — Official Output Format Normalization:**
  - `generate` and `edit` decode and validate provider bytes via `sharp`, verify exact requested output dimensions (`256..1920`), and **normalize outputs to PNG** before safe file write. Never write JPEG bytes into a `.png` file.
- **`D04` — Resource Limits & Validation Order:**
  - Validation order: Input arguments -> File/Byte limits -> Magic bytes & metadata -> Dimensions/pixels & reject animated/multi-page rasters -> Full raster decode (`reference` inputs) -> Quota reservation -> HTTP dispatch -> Bounded stream read (strictly enforce read byte limit regardless of `Content-Length`) -> Response & Base64 validation -> Decoded output raster validation -> PNG normalization -> Safe file write.
  - Local protective constants:
    - `MAX_REFERENCE_IMAGES = 4`
    - `MAX_REFERENCE_DIMENSION = 512` (`MAX_REFERENCE_PIXELS = 262_144`)
    - `MAX_INPUT_BYTES = 8 MiB`, `MAX_TOTAL_REFERENCE_BYTES = 32 MiB`
    - `MIN_OUTPUT_DIMENSION = 256`, `MAX_OUTPUT_DIMENSION = 1920`, `MAX_DECODED_PIXELS = 3_686_400`
    - `MAX_RESPONSE_BYTES = 24 MiB`, `MAX_BASE64_CHARS = 16_777_216`, `MAX_DECODED_IMAGE_BYTES = 12 MiB`
    - `MAX_AUTH_RESPONSE_BYTES = 1 MiB`, `MAX_PROMPT_BYTES = 8 KiB`
    - `DEFAULT_TIMEOUT_MS = 120_000`, `MAX_TIMEOUT_MS = 600_000`
    - `inspect` limits: up to `16 MiB` and `16 megapixels` (`PNG`, `JPEG`, `WebP`).
- **`D05` — Metadata Allowlists:**
  - Never echo arbitrary `envelopeKeys`, `resultKeys`, HTTP headers, raw provider strings, or raw bodies into public JSON or diagnostics.
  - Provider metadata strictly constructs `ProviderMetadata`: `{ provider: "cloudflare", model: "@cf/black-forest-labs/flux-2-klein-4b", responseMode: "json-base64" | "binary", sourceFormat: "jpeg" | "png" | "webp", outputFormat: "png", width, height, byteSize, durationMs }`.
  - Auth discovery uses strict enums (`modelTask`, `tokenStatus`, `accountType`), mapping unknown values to `"unrecognized"`.

---

## 3. Production Quota Engine & Command Scope

- **Integer Accounting (`centiNeurons`, `1 Neuron = 100 centiNeurons`):**
  - Input tile (`512×512`): `537`; Output tile (`512×512`): `2,605`
  - Generate `1024×1024`: `10,420` (`104.20 Neurons`); Edit `1024×1024` + 1 ref: `10,957` (`109.57 Neurons`)
  - Default daily limit: `500,000` (`5,000.00 Neurons/day`), configurable ceiling via external admin store up to `1,000,000` (`10,000.00 Neurons/day`).
- **Four-Tier Atomic Transaction (`ledger.json` + `ledger.json.init` + `ledger.json.lock`):**
  - Tier 1 (Request): dimensions, ref count, max `438.28 Neurons` (`43,828 centiNeurons`)
  - Tier 2 (Round): default `3` requests / max `1,314.84 Neurons` (`131,484 centiNeurons`)
  - Tier 3 (Task): default `3` rounds / `9` requests / max `3,944.52 Neurons` (`394,452 centiNeurons`); `--count 3` consumes **3** reservations
  - Tier 4 (Daily UTC): `5,000 Neurons/day` default (UTC bucket rolls over at `00:00 UTC`; `taskId` caps do NOT reset across UTC midnight; reservations cannot dispatch under an expired UTC day)
  - Conservative retention across ALL dispatched calls (`401`/`403`/`429`/timeout/malformed/post-inference save failure/`crashed_unresolved`); no `rejected_no_charge`, no auto-retry, no ledger recreation if missing-after-init (`BUDGET_LEDGER_CORRUPT`), `lockToken` ownership (`BUDGET_LOCK_TIMEOUT`), and historical Phase 0 ledger strictly untouched.
- **Command Scope (`7/13` commands implemented; no fake placeholders for `TASK-003`/`TASK-004`):**
  - Implemented: `init`, `doctor` (never marks unhealthy due to missing `TASK-003` vectorizers), `capabilities` (truthful supported subset only), `quota`, `inspect`, `generate`, `edit`.
  - Deferred: `remove-bg`, `resize`, `palette`, `vectorize` (`TASK-003`); `favicon`, `brand-kit` (`TASK-004`).
- **Output Destination & Partial-Batch Contract:**
  - Single image: `--output <file.png>`; multiple images (`--count > 1`): `--output <dir>` with deterministic filenames.
  - Pre-flight check all destinations before inference; atomic race-safe `wx` / no-overwrite creation unless `--overwrite`.
  - Post-inference file write failure retains quota reservation; partial batch failure returns structured error reporting completed outputs and consumed usage cleanly (update `docs/cli-contract.md` before coding).

---

## 4. Test Isolation, Dependencies & Acceptance Criteria (`C1`–`C12`)

- **Execution Separation (`R19`, `R25`, `R28`):**
  - **Do NOT expose `LOGOCRAFTER_STATE_DIR` env override or `--config-dir` in production CLI.** Offline tests inject temporary directories, mock transports, and fake clocks directly via `createApplication({ stateDirectory, transport, clock })` (plus subprocess test runner entrypoints strictly inside test harnesses, not packaged as Agent CLI commands).
  - **Live E2E (`pnpm test:cli:live`, explicit opt-in only):** Shares the authoritative production ledger (NO second independent live-test quota ledger); guarded per test run at `<= 20` requests / `<= 3,000` estimated Neurons within daily limit (`5,000` default, up to `10,000` admin cap); covers `LIVE-01` (`doctor --check-auth`), `LIVE-02` (`1024×1024` generate), `LIVE-03` (non-`1024×1024` generate), `LIVE-04` (multi-concept generate), `LIVE-05` (single-ref edit), `LIVE-06` (multi-ref edit), `LIVE-07` (`inspect` outputs), `LIVE-08` (ledger reconciliation). Never deliberately exhaust Cloudflare quota or send malformed live requests.
- **Dependencies:** Add `commander` and `zod` (MIT; standardized `engines.node` to `>=22.12.0` consistently across CLI package, `doctor`, and docs per `O07`). `pnpm-lock.yaml` (`52,439` bytes) updated for `TASK-002`.
- **Round 2 Targeted Repair Baseline (`A01`–`A12`):** Synchronized monorepo ancestor workspace containment (`getProtectedWorkspaceRoots`), camelCase/snake_case secret scanner aliases (`accountId`/`apiToken`/`account_id`/`api_token`), OS-user-immutable canonical state dir (`os.userInfo().homedir`), UTC dispatch boundary validation, unified full-lifecycle HTTP deadline (`executeBoundedHttpRequest`), descriptor-bounded file reads (`readBoundedRegularFile`), ancestor & directory destination preflight, atomic staging/link publish + separated quota settlement (`accountingUncertain`), pre-reservation derived seed validation (`seed + count - 1 <= MAX_SEED`), `--json` help/version & `"unknown-command"` sanitization, and suite/subprocess offline network guard + Windows 11 & Linux Node `v22.23.5` verification.
- **Execution Sequence (Stages 1–8):**
  - **Stage 0 (Doc Freeze Sync):** Update `docs/cli-contract.md`, `docs/architecture.md`, `docs/quota-policy.md`, `docs/cloudflare-api-contract.md`, `docs/security-policy.md`, `docs/license-audit.md`, `docs/risk-register.md`, `docs/roadmap.md` to match `TASK-002` Work Order (`D01`–`D05`, partial-batch error contract, `R19`–`R30`, `O15` doc cleanup).
  - **Stage 1:** Package foundation (`packages/cli`, TypeScript ESM, `commander`, `zod`, `schemas/`, `errors/`).
  - **Stage 2:** Config & Storage (`config/`, `storage/`, exact path containment, safe fs primitives).
  - **Stage 3:** Production Quota Engine (`quota/`, integer centiNeurons, single ledger, `lockToken`, offline tests).
  - **Stage 4:** Cloudflare Provider (`providers/`, bounded reader, image validation, allowlists, offline fault tests).
  - **Stage 5:** Core Services & 7 CLI Commands (`init`, `doctor`, `capabilities`, `quota`, `inspect`, `generate`, `edit`).
  - **Stage 6:** Full Offline Verification (`pnpm build:cli`, `pnpm typecheck:cli`, `pnpm test:cli`, `pnpm test:cli:e2e`, `pnpm check:secrets`, Windows clean-workspace check).
  - **Stage 7 (Strictly AFTER Stage 3 & Stage 6 safety tests pass):** Live E2E (`pnpm test:cli:live` covering `LIVE-01`..`LIVE-08` cleanly with external credentials).
  - **Stage 8:** Evidence packaging & formal `R1-TASK002` submission (`C1`–`C12`).
