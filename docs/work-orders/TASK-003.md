# Work Order — `TASK-003`: Image Processing & Vectorization (`@logo-crafter/cli`)

- **Task ID:** `TASK-003` (Level `L4`)
- **Project:** Logo Crafter (`logo-crafter-monorepo`)
- **Package / Binary:** `@logo-crafter/cli` (`packages/cli/`) / executable `logocrafter`
- **Alignment Turn:** `ALIGN-TASK003-1` (`Architecture Decision: APPROVED_WITH_REFINEMENTS`, `Alignment Status: APPROVED`)
- **Prerequisite Baseline:** `TASK-002` + `TASK-002R` (`APPROVED` `12/12 PASS`; Phase 0 historical ledger `poc/.out/cloudflare/cloudflare-ledger.json` & Stage 7 `packages/cli/.live-out/live-e2e-report.json` preserved untouched; `0` new Cloudflare API calls)
- **Date:** `2026-12-09`

---

## 1. Architecture & Module Boundaries (Local-First, Deterministic, Zero AI Cost)

Production code remains strictly inside `packages/cli/` and **never** imports runtime modules from `poc/`. Cloudflare provider (`providers/cloudflare/`), quota engine (`quota/`), and credential loader (`config/`) stay untouched in semantics.

```text
packages/cli/src/
├── cli/
│   ├── commands/                # Thin Commander adapters for 11 commands (zero sharp/tracer/fs logic)
│   └── output/
├── core/services/               # Use-case coordinators + lazy/independent local processing services
├── config/
├── schemas/                     # Extended constants, Zod input schemas & Inspect/Command envelopes
├── errors/
├── quota/                       # Unchanged from TASK-002R
├── providers/                   # Unchanged HTTP/auth; edit pipeline adds opt-in in-memory auto-resize-ref
├── image/
│   ├── validation/raster.ts     # Shared bounded decode/validation policy for local tools & auto-resize
│   ├── inspect/
│   │   ├── inspect-raster.ts    # Backward-compatible 7 fields + transparentFraction, inkPolarity, palettePreview
│   │   └── inspect-svg.ts       # Restricted static SVG inspection built on image/svg/
│   ├── background/remove-bg.ts  # Deterministic corner flood-fill, p95 border tolerance, opt-in pockets, feathering
│   ├── resize/resize-image.ts   # contain / cover / fill / square-pad + in-memory auto-resize-ref (<=512)
│   ├── palette/extract-palette.ts # Deterministic sampling/clustering, stable JSON & CSS tokens
│   ├── svg/
│   │   ├── parse-svg.ts         # Streaming XML parser via saxes@^6.0.0 (zero regex-only security parsing)
│   │   └── validate-svg.ts      # Restricted static SVG profile & safe normalization rules
│   └── vectorize/
│       ├── imagetracer-engine.ts # Default engine (chroma-key protection + transparent hole preservation)
│       ├── neplex-engine.ts     # Opt-in engine (@neplex/vectorizer, unified maxColors semantics)
│       ├── vectorize-worker.ts  # Isolated standalone child-process entrypoint (bounded stdout IPC, no file publish)
│       └── vectorize.ts         # Parent deadline manager (60s), termination cleanup, SVG validation & metrics
├── storage/fs-safe.ts           # Unchanged PNG inference batch preflight + generic single-output preflight helper
├── composition-root.ts          # Lazy/optional local-tool boundaries (zero creds/ledger needed for local commands)
└── index.ts
```

### Mandatory Architectural Invariants
1. **No PoC Runtime Imports:** Zero imports from `poc/` into `packages/cli/`.
2. **Local Independence (`D05`):** Five local commands (`inspect`, `remove-bg`, `resize`, `palette`, `vectorize`) work completely without `logocrafter init`, without Cloudflare credentials, and even when `ledger.json` is absent or corrupt (`0` quota reads/locks, `0` HTTP requests, no fabricated `usage` in response). Optional `--task-id` is validated against `TASK_ID_REGEX` strictly as trace metadata.
3. **Storage Safety (`D01`):** Preserve `resolveAndPreflightOutputPaths()` strict `.png` batch behavior unchanged; add a generic single-output preflight helper (`resolveSingleOutputPath` / shared lstat/ancestor/same-file guards) reusing `tryLstatSync()` and `writeOutputFileSafe()` for PNG, SVG, JSON, and CSS files. Never overwrite the `--input` file even when `--overwrite` is passed!
4. **Child-Process Isolation for Vectorization (`D03`):** Both `imagetracer` and `neplex` execute in an isolated standalone child process (`vectorize-worker.ts`) without credentials or file write authority. Parent enforces `MAX_VECTORIZE_TIMEOUT_MS = 60_000`, terminates child cleanly on timeout/overflow (`TIMEOUT` Exit `5`), validates SVG output through `image/svg/`, and performs atomic publication in the parent only after validation succeeds.
5. **Dual-Readiness Diagnostics (`D12`):** `doctor` keeps top-level `healthy` field intact, adds `readiness: { localProcessing, aiInference }`, and reports `checks.vectorizers: { imagetracer: { ok }, neplex: { ok } }`. Neither missing credentials nor missing optional `neplex` prevents unrelated local tools from running, and selecting an unavailable engine fails cleanly with `INTERNAL_ERROR` (never silently falling back).

---

## 2. Locked Design Decisions & Official Resource Limits (`D01`–`D12`)

### Resource Limits (`D02`, `D08`)
- **General Local Processing (`remove-bg`, `resize`, `palette`):**
  - `MAX_LOCAL_INPUT_BYTES = 16 MiB` (`16 * 1024 * 1024`)
  - `MAX_LOCAL_INPUT_DIMENSION = 4096 px`, `MAX_LOCAL_INPUT_PIXELS = 16_000_000` (both enforced simultaneously: e.g., `4096×4096 = 16,777,216 > 16M` is rejected)
  - `MIN_RESIZE_DIMENSION = 16 px`, `MAX_RESIZE_DIMENSION = 4096 px`, `MAX_RESIZE_OUTPUT_PIXELS = 16_000_000`
  - `MAX_LOCAL_PNG_OUTPUT_BYTES = 80 MiB`
- **Raster `inspect` (`D02`):** Preserves `TASK-002` ceiling `16 MiB` and `16,384 px` / `16,000,000` pixels.
- **Vectorization (`D02`, `D03`):**
  - `MAX_VECTORIZE_INPUT_BYTES = 8 MiB`, `MAX_VECTORIZE_DIMENSION = 2048 px`, `MAX_VECTORIZE_PIXELS = 4_194_304` (`2048×2048`)
  - `MAX_SVG_OUTPUT_BYTES = 4 MiB`, `MAX_VECTORIZE_TIMEOUT_MS = 60_000 ms` (optional `--timeout-ms` bounded within `100..60_000`)
- **SVG Inspection & Validation (`D02`, `D04`):**
  - `MAX_SVG_INPUT_BYTES = 4 MiB`, `MAX_SVG_ELEMENTS = 20_000`, `MAX_SVG_NESTING_DEPTH = 32`
- **`edit --auto-resize-ref` (`D08`):**
  - Preserves default fail-closed rejection (`INVALID_INPUT`, Exit `2`) when `--auto-resize-ref` is omitted and any reference exceeds `512×512` / `262,144 px`.
  - When `--auto-resize-ref` is passed: original file must pass `<= 8 MiB`, `<= 32 MiB` combined, `<= 4096 px`, `<= 16,000,000 px` BEFORE sequential in-memory `sharp` downscale (`fit: "inside"`, `withoutEnlargement: true` -> `<= 512×512`, `<= 262,144 px`, normalized PNG, `<= 8 MiB`, original input untouched). `--dry-run` runs the exact same in-memory preparation pipeline so `estimatedUsage` reflects post-resize dimensions (`0` reservations, `0` HTTP).

### Command Specifications (`D04`–`D12`)
1. **`logocrafter remove-bg` (`D06`):**
   - Options: `--input <path>`, `--output <file.png>`, `--tolerance <1..120>` (default `30`), `--feather-rings <0..5>` (default `2`), `--clear-pockets` (**default `false`** — opt-in only so interior white logo artwork is preserved unless explicitly requested), `--task-id <id>`, `--dry-run`, `--overwrite`, `--json`.
   - Truthful skip semantics: `ALREADY_TRANSPARENT`, `NO_SOLID_CORNER`, `LOW_CONTRAST`, `EMPTY_TRANSPARENT` -> `success: true`, `data.processingApplied: false`, `data.skipReason`, `warnings[]`, normalized PNG copied safely (never making existing alpha more opaque). Invalid inputs/limits/file collisions fail with non-zero error exit codes.
2. **`logocrafter resize` (`D07`):**
   - Options: `--input <path>`, `--output <file.png>`, `--mode <contain|cover|fill|square-pad>` (default `contain`), `--width <px>`, `--height <px>` (`16..4096`, `width * height <= 16_000_000`; `square-pad` requires `width === height`), `--background <transparent|#RRGGBB|#RRGGBBAA>` (default `transparent`), `--task-id`, `--dry-run`, `--overwrite`, `--json`.
3. **`logocrafter palette` (`D09`):**
   - Deterministic sampling (`<= 65,536` sampled pixels) + clustering (`--max-colors <1..12>`, default `5`), stable sorting & tie-breaking (`srgb`, `name: "color-01"...`, uppercase 6-char `#RRGGBB`, `rgb`, `coverage` over all eligible sampled pixels before background exclusion, no automatic white/black removal if dominant artwork, empty transparent image -> `colors: []` + warning).
   - Options: `--input <path>`, `--max-colors <1..12>`, `--format <json|css>` (default `json`), `--output <file.json|file.css>` (optional; `--format json` requires `.json`, `--format css` requires `.css`; CSS vars `:root { --logo-color-01: #...; }`), `--task-id`, `--dry-run`, `--overwrite`, `--json`.
4. **`logocrafter vectorize` (`D11`):**
   - Options: `--input <path>`, `--output <file.svg>`, `--engine <imagetracer|neplex>` (default `imagetracer`, **no silent fallback**), `--max-colors <2..16>` (default `10`, enforced uniformly across both engines via deterministic pre-quantization/verification if needed), `--timeout-ms <100..60000>`, `--task-id`, `--dry-run`, `--overwrite`, `--json`.
   - Emits true non-empty `<svg viewBox="...">` vector `<path>` output verified against restricted static SVG profile (`0` `<image>`, `0` `data:image/`), returning `{ engine, pathCount, colorCount, byteSize, durationMs, viewBox }` + transparent-hole/partial-alpha warnings when applicable.
5. **`logocrafter inspect` (`D04`, `D10`):**
   - **Raster (`PNG|JPEG|WebP`):** Retains 7 fields (`format`, `width`, `height`, `channels`, `hasAlpha`, `byteSize`, `aspectRatio`) + adds `transparentFraction` (`alpha < 16` share, `0` when no alpha), `inkPolarity` (`dark-on-light | light-on-dark | monochrome | mixed | empty-transparent | unknown`, never forcing transparent bg dark ink to `dark-on-light`), and `palettePreview` (`<= 5` entries matching common palette schema).
   - **SVG (`D04`):** Uses `saxes@^6.0.0` streaming parser against restricted static SVG profile (`svg, g, path, rect, circle, ellipse, polygon, polyline, line, title, desc`; valid `xmlns` permitted; rejects `DOCTYPE`, `ENTITY`, `script`, `foreignObject`, `on*`, external refs/`href`/`xlink:href`, `<image>`, `<style>`, CSS `url()`, fonts, animations, `use`/filters/masks/gradients, unknown elements/attributes with `INVALID_INPUT` Exit `2`, rejecting `hasEmbeddedRaster` rather than stripping unsafe nodes). Returns `{ format: "svg", width, height, viewBox, dimensionSource, byteSize, aspectRatio, pathCount, shapeCount, hasEmbeddedRaster: false, colorsPreview }`.
6. **`logocrafter capabilities` & `logocrafter doctor` (`D12`):**
   - `capabilities` publishes 11 implemented commands, 2 deferred commands (`favicon`, `brand-kit`), `inspectFormats: ["png", "jpeg", "webp", "svg"]`, `vectorizeEngines: ["imagetracer", "neplex"]`, all local processing resource limits, and zero-inference-cost local command inventory.

---

## 3. Dependencies (`packages/cli/package.json` & `pnpm-lock.yaml`)

Approved additions (license-compatible with MIT, no `potrace`, no OpenCV/Canvas/SVGO/browser DOM emulator):
- `imagetracerjs@^1.2.6` (`Unlicense`)
- `@neplex/vectorizer@^0.1.0` (`MIT`)
- `saxes@^6.0.0` (`ISC`)

`pnpm-lock.yaml` will be updated cleanly for `packages/cli` and verified via `--frozen-lockfile` on both Windows 11 and WSL2 Ubuntu Linux. Existing PoC package versions will NOT be unnecessarily bumped.

---

## 4. Official Acceptance Criteria (`C1`–`C12`) & Mandatory Test Matrix

- **`C1`** Baseline & Package Integrity | **`C2`** Architecture & Command Scope (`11` cmds, `0` PoC imports) | **`C3`** Local Execution Independence (`0` init/creds/ledger/HTTP)
- **`C4`** Background Removal | **`C5`** Resize Engine | **`C6`** Auto-resize References (`edit --auto-resize-ref`)
- **`C7`** Palette Extraction | **`C8`** Dual-engine Vectorization (`imagetracer` + `neplex`, isolated child `<=60s`, fidelity metrics) | **`C9`** Raster & SVG Inspection (`saxes`)
- **`C10`** Resource & File Safety (byte/pixel/SVG/depth limits, unsafe SVG rejection, dry-run, same input/output guard, atomic writes) | **`C11`** Regression (`50` baseline PASS + new tests + Windows 11 & WSL2 Linux clean-workspace) | **`C12`** Docs, Secret Scans, Evidence Manifest, Preserved Hashes & `0` New Live Cloudflare Calls.

**Representative Vectorization Fidelity Acceptance Targets (controlled flat-logo fixtures + preserved FLUX outputs in benchmark/test suite):**
- Silhouette IoU `>= 0.95` | Foreground mean absolute RGB error `<= 20/255` | Embedded raster `0` | Valid non-empty SVG `<= 4 MiB` | Transparent holes preserved | Execution `<= 60s` with clean child termination.

**Mandatory Test Matrix:** `LOCAL`, `BG`, `RESIZE`, `AUTO-REF`, `PAL`, `VEC`, `VEC-PROC`, `SVG`, `LIMIT`, `FILE`, `CLI`, `REGRESSION` (all `50` `TASK-002R` baseline tests + `offline-network-guard` + `A18/B15` subprocess timeout checks).

**Technical Risks Tracked (`R31`–`R42` alongside preserved `R01`–`R30`):** Foreground erosion (`R31`), synchronous `imagetracerjs` CPU stall/OOM (`R32`), active SVG content/external refs (`R33`), geometry explosion within byte cap (`R34`), chroma-key collision (`R35`), palette non-determinism (`R36`), auto-resize quota miscalculation (`R37`), local-command cred/ledger coupling (`R38`), native `@neplex/vectorizer` platform compatibility (`R39`), generic preflight regressing PNG safety (`R40`), heuristic `inkPolarity` false confidence (`R41`), child-process timeout/orphan/half-written output (`R42`).

---

## 5. Execution Sequence (Stages 0–8 — `0` Live Cloudflare Inference Calls)

- **Stage 0:** Product Owner approval of this Work Order, update `docs/` contracts (`roadmap.md` O20 housekeeping, `architecture.md`, `cli-contract.md`, `license-audit.md`, `security-policy.md`, `risk-register.md`), install approved deps (`imagetracerjs`, `@neplex/vectorizer`, `saxes`) & update `pnpm-lock.yaml`.
- **Stage 1:** Shared Local Processing Foundation (`image/validation/`, generic single-output preflight in `storage/fs-safe.ts`, lazy/independent local composition root).
- **Stage 2:** Background Removal & Resize (`image/background/`, `image/resize/`, `edit --auto-resize-ref` integration & quota estimate verification).
- **Stage 3:** Palette & Raster Inspection (`image/palette/`, expanded `inspect-raster.ts` with `transparentFraction`, `inkPolarity`, `palettePreview`).
- **Stage 4:** SVG Foundation (`image/svg/parse-svg.ts` via `saxes`, `image/svg/validate-svg.ts`, `inspect-svg.ts`).
- **Stage 5:** Dual-engine Vectorization (`imagetracer-engine.ts`, `neplex-engine.ts`, `vectorize-worker.ts`, `vectorize.ts` timeout/IPC cleanup, benchmark & fidelity suite).
- **Stage 6:** CLI Integration (all 11 commands registered cleanly, updated `capabilities` & `doctor` readiness/vectorizer probes, strict JSON envelopes & exit codes).
- **Stage 7:** Full Offline Regression & Clean-Workspace Verification (`Windows 11` + `WSL2 Ubuntu Linux`, `pnpm --frozen-lockfile`, `build`, `typecheck`, full `pnpm test`, `check:secrets`).
- **Stage 8:** Report (`docs/reports/TASK-003-report.md`), sanitized archive & secret scan, `evidence-manifest-003.json`, and formal **`R1-TASK003`** submission to ChatGPT Web (`0` new live Cloudflare calls; `doctor --check-auth` excluded from Stage 7/8).
