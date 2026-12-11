# License & Compliance Audit (`v0.2.0` Windows 11 `x64` & `TASK-001`–`TASK-006`)

## 1. Upstream Repository (`Nutlope/logocreator`)

- **Repository:** `https://github.com/Nutlope/logocreator`
- **Commit Audited:** `e617c5d722c8fc8dd088c6aea8c763adfa90db1a`
- **Observed License Files:** **None** (no `LICENSE`, `LICENSE.md`, `COPYING`, or `NOTICE` file exists in the repository at this commit).
- **Observed `package.json` Metadata:** `"private": true`, no `"license"` field.
- **README Claim:** Describes the app as "An open source AI logo generator", while missing an actual legally binding open-source license file (the subject of community inquiry in GitHub Issue #16).
- **Legal Risk Conclusion:** Under default copyright law, code published without an explicit OSS license carries "all rights reserved" ambiguity even if described informally as open source.
- **Mandatory Reuse Boundary for Logo Crafter:**
  - **Allowed:** Studying architecture, prompt-engineering principles, image-processing algorithms, and functional requirements, and authoring an independent implementation with explicit attribution in `docs/upstream-analysis.md`.
  - **Prohibited:** Copying upstream source code, verbatim prompt templates, custom font files (`app/fonts/`), showcase PNGs, or merch photography (`public/merch/`) into `logo-crafter`.
- **Own Code Licensing (`A07`):** Because `logo-crafter` is implemented independently from scratch, its original source code is licensed under **MIT** (**explicitly approved/confirmed by Product Owner on 2026-12-08**; full `LICENSE` file to be materialized during release packaging).

## 2. AI Model & Platform Terms (`@cf/black-forest-labs/flux-2-klein-4b`)

- **Model Weights License:** **Apache-2.0** (Black Forest Labs FLUX.2 [klein] 4B — permits commercial and non-commercial use without royalty).
- **Execution Platform Terms:** Accessed via **Cloudflare Workers AI** REST API under Cloudflare's Developer / Platform Terms of Service and Workers Free plan limits (`10,000 Neurons/day`).
- **Scope Boundary:** Logo Crafter keeps the user's account on Workers Free unless the user explicitly upgrades externally; the CLI never provisions billing or upgrades plans.

## 3. Dependency License Audit (Verified from npm / `pnpm-lock.yaml`)

| Package | Role | License | Compliance Assessment (`MIT` Project) | Phase |
|---|---|---|---|---|
| `sharp` (`^0.35.6`) | Raster decode/encode, resize, raw RGBA buffers | `Apache-2.0` | Permissive; compatible with MIT distribution | Active `TASK-002`+ |
| `imagetracerjs` (`^1.2.6`) | Pure-JS multi-color raster-to-SVG tracer (`--engine imagetracer`) | `Unlicense` | Public-domain equivalent; compatible with MIT distribution | Active `TASK-003` |
| `@neplex/vectorizer` (`^0.1.0`) | Rust `vtracer` Node native/WASM binding (`--engine neplex`) | `MIT` | Permissive; compatible with MIT distribution | Active `TASK-003` |
| `saxes` (`^6.0.0`) | Streaming XML parser for restricted static SVG validation & inspection | `ISC` | Permissive; compatible with MIT distribution | Active `TASK-003` |
| `potrace` (`2.1.8`) | **Excluded candidate** (monochrome tracer) | **`GPL-2.0`** | **Excluded to avoid copyleft obligations** when distributing combined works (`MIT` + dependencies) | Excluded |
| `zod` (`^4.6.7`) | Runtime schema validation | `MIT` | Permissive (`TASK-002` active dependency) | Active `TASK-002` |
| `commander` (`^15.1.0`) | CLI command parser (`engines.node >= 22.12.0`) | `MIT` | Permissive (`TASK-002` active dependency) | Active `TASK-002` |
| `jszip` (`^3.10.2`) | Brand kit ZIP archive packaging (`logo-crafter` elects MIT) | `(MIT OR GPL-3.0-or-later)` | Permissive under explicit MIT election | Active `TASK-004` |
| `pdf-lib` (`^1.17.1`) | Printable A4 PDF brand guide generation | `MIT` | Permissive; compatible with MIT distribution | Active `TASK-004` |
| `@pdf-lib/fontkit` (`^1.1.1`) | Font shaping, glyph metrics, SVG outline paths & PDF font embedding | `MIT` | Permissive; compatible with MIT distribution | Active `TASK-004` |
| `NotoSans-Regular.ttf`, `NotoSans-Bold.ttf` (`notofonts/latin-greek-cyrillic` tag `NotoSans-v2.015`, `hinted/ttf`) | Bundled static Latin + Vietnamese font assets (`packages/cli/assets/fonts/`) | `OFL-1.1` (SIL Open Font License v1.1) | Permissive for bundling/embedding alongside `OFL.txt`; cannot be sold standalone; CLI source remains `MIT` | Active `TASK-004` |
| `vitest`, `tsx`, `@types/node` | Test runner & TypeScript tooling (`devDependencies`) | `MIT` | Permissive (`devDependencies`) | Phase 0+ |
| `typescript` (`^5.8.3`) | TypeScript compiler (`devDependency`) | `Apache-2.0` | Permissive (`devDependency`) | Phase 0+ |

### Verified `TASK-004` Font Asset Provenance (`NotoSans-v2.015`)
- **Upstream Release:** `notofonts/latin-greek-cyrillic` tag `NotoSans-v2.015` (`https://github.com/notofonts/latin-greek-cyrillic/releases/download/NotoSans-v2.015/NotoSans-v2.015.zip`, archive SHA-256 `0c34df072a3fa7efbb7cbf34950e1f971a4447cffe365d3a359e2d4089b958f5`)
- `packages/cli/assets/fonts/NotoSans-Regular.ttf`: `621,572 B` (`NotoSans/hinted/ttf/NotoSans-Regular.ttf`, SHA-256 `478c558ea716033cd60c03438f628dfa75694dcf6b5f6d505a2f05fd2b4f3823`)
- `packages/cli/assets/fonts/NotoSans-Bold.ttf`: `631,484 B` (`NotoSans/hinted/ttf/NotoSans-Bold.ttf`, SHA-256 `1df075a380fc7cb898acf64c1f7b3b4dd780de3caa860178bf929de35817a913`)
- `packages/cli/assets/fonts/OFL.txt`: `4,396 B` (`https://raw.githubusercontent.com/notofonts/latin-greek-cyrillic/NotoSans-v2.015/OFL.txt`, SHA-256 `cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a`)

> **Key Audit Action (`A07`):** `potrace@2.1.8` (`GPL-2.0`) was excluded during Phase 0 dependency vetting specifically to avoid triggering copyleft source-disclosure obligations across a distributed combined work; `@neplex/vectorizer` (`MIT`) and `imagetracerjs` (`Unlicense`) are used instead. `jszip@^3.10.2` is used explicitly under its `MIT` license election, and `NotoSans-*.ttf` assets are shipped together with `OFL.txt` inside `packages/cli/assets/fonts/` (`package.json` `"files": ["dist", "assets"]`). Full transitive dependency, native binary, and `THIRD-PARTY-NOTICES` inventory remains scheduled prior to release in `TASK-006`.

## 4. Clean-Room AI Skill Audit (`TASK-005` — `D02`, `D03`)

- **Distributable Location:** `skills/logo-crafter/` (`10` core files: `SKILL.md`, 5 `references/`, 3 `assets/`, `scripts/check-tool.mjs`), kept outside `pnpm-workspace.yaml` with no standalone `package.json` or `node_modules/`.
- **Clean-Room Authorship:** All Skill instructions, design references, prompt-engineering guidance, integration templates, and helper code are newly authored from `logo-crafter`'s internal approved documentation and CLI contracts, with zero verbatim copying of code, prompts, fonts, or showcase artwork from `Nutlope/logocreator`.
- **Skill License & Zero-Dependency Footprint:** `SKILL.md` declares `license: MIT` matching the project license approved by the Product Owner; `scripts/check-tool.mjs` uses only Node.js `>= 22.12.0` built-in APIs (`0` third-party dependencies, `pnpm-lock.yaml` untouched byte-for-byte).

---

## 5. `v0.2.0` Windows 11 (`x64`) Verified Production & Thin Installer Audit (`win32-x64`)

Technical dependency and notice verification for `v0.2.0` (`"os": ["win32"]`, `Node.js >= 22.12.0`) executed on **Windows 11 (`win32-x64`)** via [`scripts/audit-licenses.mjs`](../scripts/audit-licenses.mjs) (`0` unresolved license conflicts, `0` strong copyleft `GPL-2.0`/`GPL-3.0-only` inclusions; technical audit only, not formal legal certification). *(Because `v0.2.0` targets Windows-only release distribution, Linux license gates `*-linux.json`, `vo.linux`, and `crossOsNormalizedEquivalence` are dropped from final release verification; historical Dual-OS `v0.1.0` `TASK-006` records remain archived in `docs/reports/TASK-006-report.md`.)*

- **First-Party Legal Files Materialized (`Copyright (c) 2026 Logo Crafter Contributors`):**
  - Root `LICENSE` (`MIT`) and root `THIRD-PARTY-NOTICES.md`
  - Package `packages/cli/LICENSE` (`MIT`) and `packages/cli/THIRD-PARTY-NOTICES.md` (included directly in `.tgz` alongside `README.md`)
  - Skill archive `logo-crafter-skill-0.2.0.zip` root `LICENSE`, `README.md`, and `THIRD-PARTY-NOTICES.md` (keeping `logo-crafter/` core at exact `10` files)
  - Windows Thin Installer `logo-crafter-setup-0.2.0-win-x64.exe` installs `LICENSE` and `THIRD-PARTY-NOTICES.md` to `{app}\` alongside `{app}\skill\logo-crafter\`
- **Bundled Font Redistribution (`OFL-1.1`, Directly Shipped in CLI `.tgz`):**
  - `assets/fonts/NotoSans-Regular.ttf`, `NotoSans-Bold.ttf`, and full `OFL.txt` (`Copyright 2022 The Noto Project Authors`, zero declared Reserved Font Names) verified bit-for-bit across workspace builds and isolated npm consumer installs.
- **Resolved Windows 11 `x64` Production Dependency Tree (`32` packages total, `0` `devDependencies`):**
  - **Direct (`9`):** `sharp` (`Apache-2.0`), `commander@15.1.0` (`MIT`), `zod@4.6.7` (`MIT`), `imagetracerjs@1.2.6` (`Unlicense`), `@neplex/vectorizer@0.1.0` (`MIT`), `saxes@6.0.0` (`ISC`), `jszip@3.10.2` (`MIT` elected under `MIT OR GPL-3.0-or-later`), `pdf-lib@1.17.1` (`MIT`), `@pdf-lib/fontkit@1.1.1` (`MIT`).
  - **Transitive Pure-JS (`21` packages, `MIT`/`Apache-2.0`/`ISC`/`0BSD`/`MIT AND Zlib`):** `@img/colour@1.1.0`, `@pdf-lib/standard-fonts@1.0.0`, `@pdf-lib/upng@1.0.1`, `commander@14.0.3` (transitive under `@neplex/vectorizer`), `detect-libc@2.1.2`, `semver@7.8.6`, `picocolors@1.1.1`, `pako@1.0.11`, `tslib@1.14.1`, `xmlchars@2.2.0`, `inherits@2.0.4`, `isarray@1.0.0` (license notice in `README.md`), `core-util-is@1.0.3`, `immediate@3.0.6`, `lie@3.3.0`, `process-nextick-args@2.0.1`, `readable-stream@2.3.8`, `safe-buffer@5.1.2`, `setimmediate@1.0.5`, `string_decoder@1.1.1`, `util-deprecate@1.0.2`. *(Transparently recorded: `saxes@6.0.0` and `@pdf-lib/fontkit@1.1.1` omit a standalone `LICENSE` file in upstream npm tarballs while declaring SPDX `ISC`/`MIT` in `package.json` and linking upstream repositories.)*
  - **Windows Native Optional Binaries (`2` packages, `installed-separately-by-npm`, NOT bundled in `.tgz`, `.zip`, or `.exe`):**
    * `@img/sharp-win32-x64@0.35.6` (`Apache-2.0 AND LGPL-3.0-or-later` — bundles prebuilt `libvips` native codecs listed in package `README.md` + `versions.json`)
    * `@neplex/vectorizer-win32-x64-msvc@0.1.0` (`MIT`, inherits parent `@neplex/vectorizer` `LICENSE`)
    * **Method C Thin Installer (`logo-crafter-setup-0.2.0-win-x64.exe`) Boundary:** The Inno Setup `.exe` embeds **only** `logo-crafter-cli-0.2.0.tgz`, the `10`-file `skills/logo-crafter/` folder, `LICENSE`, and `THIRD-PARTY-NOTICES.md`. During installation, it delegates package resolution to `npm.cmd install -g --prefix "{app}\cli" "{tmp}\logo-crafter-cli-0.2.0.tgz" --omit=dev --no-audit --no-fund`, preserving the `installed-separately-by-npm` boundary without bundling `LGPL-3.0-or-later` `sharp`/`libvips` binaries directly inside the `.exe`. If any future standalone installer bundles native binaries directly instead of resolving via `npm`, corresponding-source/LGPL relinking and notice requirements must be audited independently.
- **Consumer Lockfile Audits (`licenses/`):** Clean `npm install` Windows consumer trees (`production-dependencies-windows.json`, `consumer-dependencies-windows.json`) and sanitized `consumer-package-lock-windows.json` verify identical `32`-package runtime license compliance (`unresolvedCount: 0`) without `devDependencies` (`@types/node`, `typescript`, `vitest`, `tsx`) leaking into runtime dependencies.
