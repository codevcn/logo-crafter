# Work Order — `TASK-004`: Brand Kit Engine (`@logo-crafter/cli`)

- **Task ID:** `TASK-004` (Level `L4`)
- **Project:** Logo Crafter (`logo-crafter-monorepo`)
- **Package / Binary:** `@logo-crafter/cli` (`packages/cli/`) / executable `logocrafter`
- **Alignment Turn:** `ALIGN-TASK004-1` (`Architecture Decision: APPROVED_WITH_REFINEMENTS`, `Alignment Status: APPROVED`)
- **Prerequisite Baseline:** `TASK-003` (`APPROVED` `12/12 PASS` at Round `3/3`; `71/71` tests PASS; historical ledger `poc/.out/cloudflare/cloudflare-ledger.json`, `packages/cli/.live-out/live-e2e-report.json`, `live02-icon-1024.png`, and `live05-edit-single.png` preserved byte-identical; `0` new Cloudflare API calls)
- **Date:** `2026-12-09`

---

## 1. Architecture & Module Boundaries (Local-First, Deterministic, Transactional, Zero AI Cost)

Production code stays inside `packages/cli/` and **never** imports runtime modules from `poc/`. Cloudflare provider (`providers/cloudflare/`), quota engine (`quota/`), and credential loader (`config/`) remain unchanged. `TASK-004` completes all **`13/13`** roadmap CLI commands by adding **`logocrafter favicon`** and **`logocrafter brand-kit`**.

```text
packages/cli/
├── assets/
│   └── fonts/
│       ├── NotoSans-Regular.ttf       # Bundled static Latin + Vietnamese font (NotoSans-v2.015, OFL-1.1)
│       ├── NotoSans-Bold.ttf          # Bundled static Latin + Vietnamese font (NotoSans-v2.015, OFL-1.1)
│       └── OFL.txt                    # Upstream SIL Open Font License 1.1 text
├── src/
│   ├── cli/commands/                  # Thin Commander adapters for all 13 commands (0 fs/sharp/pdf/zip logic)
│   ├── core/services/brand-kit-services.ts # Offline orchestration for `favicon` and `brand-kit`
│   ├── storage/
│   │   ├── fs-safe.ts                 # Unchanged TASK-002R / TASK-003 preflight & single-file safe writes
│   │   └── directory-publisher.ts     # Dedicated-directory preflight, staging, lock, overwrite backup/rollback & recovery
│   ├── brand-kit/
│   │   ├── ico-writer.ts              # Pure TS multi-entry PNG-in-ICO encoder (16, 32, 48; 0 extra deps)
│   │   ├── zip-writer.ts              # Thin JSZip wrapper (MIT election, fixed timestamps, explicit 21-file inventory, traversal/limit guards)
│   │   ├── dark-variant.ts            # Contrast-aware luminance reversal preserving chromatic accents & alpha
│   │   ├── icon-region.ts             # Opt-in `--icon-only` connected-component extraction (fail closed if ambiguous)
│   │   ├── typography.ts              # Shared @pdf-lib/fontkit engine on bundled Noto Sans Regular/Bold (NFC, Vietnamese, glyph/fit checks)
│   │   ├── favicon.ts                 # 8-artifact favicon & PWA pipeline (ICO, 6 PNGs, site.webmanifest)
│   │   ├── social.ts                  # avatar-400x400, og-1200x630, banner-1500x500 via glyph-outline static SVG -> sharp
│   │   ├── style-guide.ts             # Two-page A4 PDF brand guide (`pdf-lib`, embedded Noto Sans & PNGs, 0 JS/actions)
│   │   ├── artifact-manifest.ts       # Deterministic `brand-kit.json`, `tokens/brand-colors.{json,css}` & `README.md`
│   │   └── brand-kit.ts               # 22-artifact (or 21 `--no-zip`) deterministic pipeline reusing isolated vectorize worker
│   └── schemas/                       # Zod contracts & D12 Brand Kit resource constants
└── tests/
```

---

## 2. Locked Design Decisions (`D01`–`D12`)

1. **Dependencies & Font Provenance (`D01`, `D02`):**
   - `jszip@^3.10.2` (MIT election), `pdf-lib@^1.17.1` (MIT), `@pdf-lib/fontkit@^1.1.1` (MIT); updated in `packages/cli/package.json` (`"files": ["dist", "assets"]`) and `pnpm-lock.yaml`. Zero `opentype.js`, Canvas, Puppeteer, Playwright, or Python production deps.
   - Bundled static `Noto Sans` (`notofonts/latin-greek-cyrillic` release tag `NotoSans-v2.015`):
     - `NotoSans-Regular.ttf` (`621,572 B`, SHA-256 `478c558ea716033cd60c03438f628dfa75694dcf6b5f6d505a2f05fd2b4f3823`)
     - `NotoSans-Bold.ttf` (`631,484 B`, SHA-256 `1df075a380fc7cb898acf64c1f7b3b4dd780de3caa860178bf929de35817a913`)
     - `OFL.txt` (`4,396 B`, SHA-256 `cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a`)
   - Cross-platform typography uses `@pdf-lib/fontkit` on bundled bytes ONLY (zero system font lookup, zero runtime font downloads). Unicode normalized NFC; ASCII + Vietnamese supported; control/bidi chars, unsupported glyphs, or text unable to fit box within min font size fail closed with `INVALID_INPUT` (Exit `2`). Restricted SVG profile (`<text>` still rejected) unchanged; social text overlays convert glyph outlines to `<path>` elements checked by `validateAndInspectStaticSvg()`.

2. **Favicon Engine & Defaults (`D03`, `D04`, `D05`):**
   - `logocrafter favicon` produces **8 artifacts**: `favicon.ico` (little-endian ICONDIR type 1, 3 entries: `16x16`, `32x32`, `48x48` PNG payloads, non-overlapping validated offsets, `<= 1 MiB`), `favicon-16x16.png`, `favicon-32x32.png`, `favicon-48x48.png`, `apple-touch-icon.png` (`180x180`), `android-chrome-192x192.png`, `android-chrome-512x512.png`, `site.webmanifest` (`purpose: "any"` only, relative icons `./android-chrome-*.png`, `display: "standalone"`, no fabricated `start_url`/`scope`).
   - Edge paddings: browser favicons / ICO / PWA / `icon-1024`: default `8%` (`--padding <0..0.3>`); `apple-touch-icon.png`: `12%` (scaled from base padding when custom `--padding` is supplied) & ALWAYS opaque background (flattens transparent onto `#FFFFFF`, alpha color onto `#FFFFFF`, opaque color kept directly; zero synthetic rounded corners). Social avatar `400x400`: `10%` padding.
   - `--icon-only` opt-in (default `false`): conservative connected-component bounding-box extraction (`icon-region.ts`); fails closed with `INVALID_INPUT` if ambiguous or inseparable (no silent crop of letter/partial mark).

3. **Dark Variant & Brand Kit Inventory (`D06`, `D07`, `D08`, `D09`):**
   - `logo-dark.png` uses contrast-aware neutral luminance recoloring (NOT `sharp.negate()`): replaces dark neutral pixels (`L <= 0.18`, RGB spread `<= 24/255`) with `#F5F5F5` targeting `CR >= 3:1` against `--dark-bg` (`#0C0C0B`) when `inkPolarity` is `dark-on-light` or dark monochrome; preserves alpha & chromatic accents; emits honest `darkVariant` metadata + warnings for multicolor/unknown low contrast.
   - `logocrafter brand-kit` outputs exact **`22` files** (or **`21`** with `--no-zip`) in `<output>/`:
     - `logos/`: `logo-transparent.png`, `logo-light.png`, `logo-dark.png`, `logo.svg` (via isolated `vectorize` worker `<= 2048 px` in-memory downscale if needed, `<= 60s`), `icon-1024.png`
     - `favicons/`: same `8` artifacts
     - `social/`: `avatar-400x400.png`, `og-1200x630.png`, `banner-1500x500.png`
     - `tokens/`: `brand-colors.json`, `brand-colors.css` (`--logo-color-01`..., `--logo-background-light`, `--logo-background-dark`)
     - Root: `brand-guide.pdf` (exact 2-page A4 portrait `pdf-lib` + embedded Noto Sans + PNG previews/swatches, deterministic metadata dates, 0 JS/forms/remote actions), `brand-kit.json` (POSIX relative paths, unique roles/paths, no absolute source paths/secrets/timestamps, omits self/zip hash to avoid circularity), `README.md`, and `brand-kit.zip` (explicit 21-file inventory, fixed metadata/sorting, STORED binaries + DEFLATED text, `0` self-inclusion).

4. **Transactional Directory Publication (`D10`, `D11`) & Resource Limits (`D12`):**
   - Dedicated output directory policy: rejects symlink/junction/file targets & ancestors, rejects source inside output tree, rejects `--overwrite` when directory contains unrelated files or partial/unrecognized previous kit, acquires destination-scoped lock, stages & validates full artifact set before publishing cleanly (and supports journal-backed backup + restore + fail-closed interrupted recovery for recognized kit replacement). Dry-run runs full input/font/preflight validation and returns planned inventory with `0` writes, `0` locks, `0` HTTP calls.
   - Resource bounds (`constants.ts`): `MAX_BRAND_INPUT_BYTES = 16 MiB`, `MAX_BRAND_INPUT_DIMENSION = 4096 px`, `MAX_BRAND_INPUT_PIXELS = 16_000_000`, `MAX_BRAND_NAME_BYTES = 256` (`<= 80` codepoints), `MAX_TAGLINE_BYTES = 512` (`<= 160` codepoints), `MAX_FONT_FILE_BYTES = 4 MiB`, `MAX_PDF_PAGES = 2`, `MAX_PDF_BYTES = 16 MiB`, `MAX_ICO_BYTES = 1 MiB`, `MAX_ZIP_ENTRIES = 32`, `MAX_ZIP_ENTRY_BYTES = 80 MiB`, `MAX_ZIP_UNCOMPRESSED_BYTES = 128 MiB`, `MAX_ZIP_OUTPUT_BYTES = 128 MiB`, `MAX_KIT_ARTIFACTS = 32`, `MAX_KIT_CONTENT_BYTES = 128 MiB`, `MAX_KIT_TOTAL_OUTPUT_BYTES = 256 MiB`, `MAX_VECTORIZE_TIMEOUT_MS = 60_000`, `MAX_BRAND_KIT_TIMEOUT_MS = 180_000`.
   - `capabilities` publishes all `13` commands (`deferredCommands: []`); `doctor` reports font/PDF/ZIP readiness under local capability checks without blocking unrelated local commands.

---

## 3. Acceptance Criteria (`C1`–`C12`) & Mandatory Verification (`Windows 11` + `WSL2 Ubuntu Linux`)

- **`C1`** Baseline & Package Integrity | **`C2`** Architecture & Command Scope (`13/13`, `0` PoC imports, no `TASK-005+`) | **`C3`** Local Execution Independence (`0` init/creds/ledger/HTTP)
- **`C4`** Favicon Engine (`8` artifacts, ICO structure, padding/alpha, `site.webmanifest`) | **`C5`** Logo Variants & Icon Extraction | **`C6`** Social & Typography Engine (Noto Sans NFC/NFD Vietnamese + fallback/overflow rejection, zero system fonts)
- **`C7`** PDF Brand Guide (`2`-page A4, embedded fonts/images, bounded, zero active content) | **`C8`** Brand Kit Manifest & Tokens (`22`/`21` inventory, hashes, relative paths) | **`C9`** Deterministic ZIP Export (`21` files, CRC, safe paths, fixed metadata)
- **`C10`** Resource & Publication Safety (preflight, dry-run, source protection, limits, staged commit, overwrite rollback/recovery, lock contention) | **`C11`** Regression (`71` baseline + `LOCAL`, `ICO`, `FAVICON`, `MANIFEST`, `DARK`, `ICON-REGION`, `TYPO`, `SOCIAL`, `PDF`, `KIT`, `ZIP`, `LIMIT`, `FILE`, `TRANSACTION`, `DRY-RUN`, `CLI`, `REGRESSION` on Windows 11 & WSL2 Ubuntu Linux) | **`C12`** Docs, Risk Register (`R43`–`R57`), License Audit, Secret Scans, Evidence Manifest & `0` Live Cloudflare Calls.
