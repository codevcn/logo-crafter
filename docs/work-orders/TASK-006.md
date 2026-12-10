# Work Order: `TASK-006` — Phase 6–7: Integration, Release & Documentation

- **Project:** Logo Crafter (`@logo-crafter/cli` / `logocrafter` `v0.1.0`)
- **Milestone:** `TASK-006` (`Phase 6–7: Integration, Release & Documentation`, Final Roadmap Milestone)
- **Collaboration Level:** `L4` (`max_rounds: 5`)
- **Alignment Basis:** `ALIGN-TASK006-1` (`APPROVED_WITH_REFINEMENTS`, 2026-12-10)
- **Prior Approved Baseline (`TASK-005` Round 3):** `R3-TASK005` `APPROVED` (`manifest_sha256: 302ae6a502420092763f4ff8a969286e70e2e5e6a25e8905cfae9404a2ac05c6`)

---

## 1. Objective & Scope Boundary

Transform the approved `TASK-005` implementation (`@logo-crafter/cli` `v0.1.0` and `skills/logo-crafter/`) into two cleanly packaged, independently installable, license-compliant, well-documented, and Dual-OS verified distribution artifacts:

1. **CLI Package Tarball:** `.out/release/v0.1.0/logo-crafter-cli-0.1.0.tgz` (`@logo-crafter/cli`, `logocrafter` binary)
2. **Standalone Skill Archive:** `.out/release/v0.1.0/logo-crafter-skill-0.1.0.zip` (`10` approved core files inside `logo-crafter/` + distribution root `LICENSE`, `README.md`, `THIRD-PARTY-NOTICES.md`)

**Release State Target (`O22`):** **Release Ready / Not Published** (`published: false`). Public `npm publish`, `git push`, live Cloudflare inference (`0` calls / `0` Neurons), `doctor --check-auth`, external LLM verification prompts, new npm dependencies, native binary bundling, and Web UI / MCP Server remain strictly prohibited / deferred.

---

## 2. Preserved Immutable Baselines (`D02`)

- **Production CLI & PoC Contract:** `packages/cli/src/**` (13 commands, `docs/cli-contract.md`, JSON Envelope v1, quota policy, OS-user canonical state, image-processing/Brand Kit engines) and `poc/**` remain preserved (`0` feature creep; only minimal packaging-compatibility fixes explicitly authorized if clean installed-package verification uncovers an actual bug).
- **Approved Skill Core (`10` files):** Exact `skills/logo-crafter/` structure (`SKILL.md`, `5` `references/`, `3` `assets/`, zero-dep `scripts/check-tool.mjs`) preserved cleanly with `0` npm runtime dependencies and outside `pnpm-workspace.yaml`.
- **Regression Suite:** All `108` baseline tests (`26` PoC + `60` CLI unit/integration + `10` CLI E2E + `12` Skill) remain passing across Windows 11 and WSL2 Linux.
- **Exact Preserved Hashes (must match bit-for-bit):**
  - `pnpm-lock.yaml`: `57,018` B | `0e27055df5479c9f38a5a525e6067b090a8933fa852593006d1c5089a731ef8f`
  - `poc/.out/cloudflare/cloudflare-ledger.json`: `1,444` B | `2ba7204494874ab2383cf3e5d17b9b484881ac133571634a455f83d9b0729d82`
  - `packages/cli/.live-out/live-e2e-report.json`: `3,274` B | `2758295aa681a0c8f69a7195f02fe28461330de02511904819146a3462945f85`
  - `packages/cli/.live-out/live02-icon-1024.png`: `277,287` B | `0b16349a94430e5d182ff438007852287107b41f9f8713f63a25a2747c8f0580`
  - `packages/cli/.live-out/live05-edit-single.png`: `263,400` B | `a3e72a5d7f027ae31e7f619522c9d47002b67edeb1c8256d6fe30407da03d4e4`

---

## 3. Architectural & Packaging Decisions (`D01`–`D14`)

- **`D01` Level & Budget:** `L4`, `max_rounds: 5` (stop immediately upon full `PASS`).
- **`D02` Immutable Baseline:** Zero new npm deps, byte-identical `pnpm-lock.yaml`, `0` Cloudflare live calls, `0` `--check-auth`.
- **`D03` Two Independent Deliverables:** `logo-crafter-cli-0.1.0.tgz` (via `npm pack`) and `logo-crafter-skill-0.1.0.zip` (copied cleanly into agent host Skill dir); Skill calls CLI solely via subprocesses without monorepo or pnpm runtime dependency.
- **`D04` CLI Tarball Layout (`packages/cli/package.json`):** Explicit `"files": ["dist", "assets/fonts", "README.md", "LICENSE", "THIRD-PARTY-NOTICES.md"]`; must exclude `src/`, `tests/`, scripts, `.live-out/`, `.out/`, `.env*`, credentials, quota ledgers, workspace links, `node_modules/`, and custom `install`/`postinstall` scripts. Verify actual `.tgz` contents (never trust `"files"` alone).
- **`D05` Standalone Skill Archive Layout (`13` files total):** `LICENSE`, `README.md`, `THIRD-PARTY-NOTICES.md` at archive root + exact `10` approved core files inside `logo-crafter/`. Zero symlinks, absolute/traversal paths, duplicate entries, test fixtures, or workspace coupling.
- **`D06` Release Automation (`scripts/` + `.out/release/v0.1.0/`):** Add `scripts/audit-licenses.mjs`, `scripts/build-release.mjs`, and `scripts/verify-release.mjs` (plus root scripts `release:licenses`, `release:build`, `release:verify`, `test:release` in `package.json`). Clean CLI build prior to packing; deterministic file lists & archive timestamps/ordering (same-toolchain repeated build yields identical SHA-256); generate `SHA256SUMS.txt` and `release-manifest.json` (`published: false`, zero self-hash circularity). Use existing locked `jszip` or built-in Node streams at tooling boundary (`0` new npm deps).
- **`D07` Build vs Consumer Reproducibility & Network Boundaries:** Preserve `pnpm-lock.yaml` and existing semver ranges (no `npm-shrinkwrap.json` or bundled deps). Record sanitized consumer `package-lock.json` & resolved dependency inventories across Windows and Linux (`npm ci` + `--offline` cache checks verified). Allow registry access solely for npm dependency setup / official license evidence if missing locally; installed CLI/Skill runtime verification executes strictly offline (`0` Cloudflare/LLM HTTP).
- **`D08` Full Third-Party & Native Binary Audit:** Materialize root `LICENSE` (`MIT`), `THIRD-PARTY-NOTICES.md`, `packages/cli/LICENSE`, `packages/cli/THIRD-PARTY-NOTICES.md`, and complete `docs/license-audit.md` + Dual-OS `licenses/production-dependencies-{windows,linux}.json` + `license-audit-report.json`. Copyright holder line in `LICENSE` must follow Product Owner confirmation (never invented). Inspect both monorepo prod trees and clean consumer `npm install` trees: package name, exact version, direct/transitive/optional, actual SPDX/LICENSE/NOTICE/copyright statements, upstream repo/source, platform applicability, obligations, and binary redistribution distinction (`OFL-1.1` bundled fonts vs npm-installed `sharp` / `@img/sharp-*` `Apache-2.0 AND LGPL-3.0-or-later` / `libvips` vs `@neplex/vectorizer` `MIT`). Technical compliance audit only (`0` formal legal certification claims).
- **`D09` Mandatory Clean-Install Matrix (Windows 11 & WSL2 Ubuntu Linux):** Test isolated `npm install -g --prefix <temp>` and local `npm install --prefix <temp>` completely outside the monorepo (`NODE_PATH` unset, no `dist/` fallback), verify Windows `.cmd` shim and POSIX symlink + shebang + `+x` bits, uninstall -> `CLI_NOT_FOUND` -> cache-backed reinstall recovery, and `check-tool.mjs` discovery via `PATH`, `--cli-path`, and `LOGOCRAFTER_CLI_BIN`.
- **`D10` Installed CLI & Skill E2E Functional Suite:** From installed package: `--version --json`, `--help`, `capabilities --json`, `doctor --json`, `inspect`, `remove-bg`, `resize`, `palette`, `vectorize` (`imagetracer` & `neplex`), `favicon`, `brand-kit --dry-run`, real `brand-kit` & `brand-kit --no-zip` (`22`/`21` artifacts, installed `NotoSans` font resolution, 2-page A4 Vietnamese PDF, ICO/PNG/SVG/ZIP/manifest hashes), `generate --dry-run` / `edit --dry-run` / `init` / `quota` via synthetic non-repo state (`0` HTTP requests), plus standalone extracted Skill invoking installed CLI.
- **`D11` Cross-Agent Host Compatibility (`H1`–`H5`):** Verify `H1` (structural spec) & `H2` (`.agents/skills/logo-crafter/`, `.agent/skills/logo-crafter/`, `.claude/skills/logo-crafter/`, `.gemini/skills/logo-crafter/`) for all 4 hosts; run safe offline `H3` discovery where host tools exist (`Antigravity` + `codex-cli 0.175.0` without mutating user-global Skill directories or sending external LLM prompts); report missing hosts (`Claude Code`, `Gemini CLI`) truthfully as `UNVERIFIED` / `HOST_NOT_INSTALLED` rather than blockers.
- **`D12` Automated Release Test Suite (`packages/cli/tests/release/`):** Cover `package-contents.test.ts`, `installed-cli.test.ts`, `installed-skill.test.ts`, `license-audit.test.ts`, `release-integrity.test.ts` implementing all 20 mandatory IDs (`RELEASE-BASELINE-01`, `PACK-CLI-01`, `PACK-SKILL-01`, `PACK-SEC-01`, `PACK-DET-01`, `INSTALL-GLOBAL-01`, `INSTALL-LOCAL-01`, `INSTALL-CLEAN-01`, `SHIM-WIN-01`, `SHIM-LINUX-01`, `RUNTIME-CLI-01`, `RUNTIME-FONTS-01`, `INTEROP-01..03`, `LICENSE-01..02`, `HOST-COMPAT-01`, `RELEASE-OFFLINE-01`, `RELEASE-DOCS-01`).
- **`D13` Documentation & Risk Register (`R70`–`R81`):** Author/update root `README.md`, `packages/cli/README.md`, `docs/user-guide.md`, `docs/release-checklist.md`, `docs/roadmap.md`, `docs/architecture.md`, `docs/license-audit.md`, `docs/security-policy.md`, `docs/risk-register.md` (`R70`–`R81`), `docs/reports/TASK-006-report.md` (preserving `docs/cli-contract.md` unchanged; distinguishing local `.tgz` install vs unpublished public npm status and Neuron estimates vs provider billing).
- **`D14` Release Manifest & Checksums:** `release-manifest.json` (`published: false`) + `SHA256SUMS.txt` computed strictly over final artifacts.

---

## 4. Execution Stages (`0`–`7`)

- **Stage 0:** Lock `TASK-006.md`, `criteria-006.json`, `task-006.json`, update `docs/roadmap.md`, confirm copyright holder notice with Product Owner.
- **Stage 1:** Build `scripts/audit-licenses.mjs`, capture Windows & WSL2 Linux monorepo + consumer resolved dependency & license inventories, verify `NotoSans` `OFL-1.1` hashes/notices.
- **Stage 2:** Materialize `LICENSE`, `THIRD-PARTY-NOTICES.md` (root & `packages/cli/`), update `packages/cli/package.json` `"files"`, write `scripts/build-release.mjs` & `scripts/verify-release.mjs`, produce `.out/release/v0.1.0/`.
- **Stage 3–5:** Implement `packages/cli/tests/release/*` covering isolated clean installs (global/local, Win `.cmd` / Linux bin, reinstall/uninstall), 13-command installed CLI & Vietnamese Brand Kit PDF/ZIP, Skill-to-installed-CLI interop, license audit checks, and honest `H1`–`H5` host matrix.
- **Stage 6:** Write user/release docs (`README.md`, `packages/cli/README.md`, `docs/user-guide.md`, `docs/release-checklist.md`), sync `docs/architecture.md`, `docs/security-policy.md`, `docs/license-audit.md`, `docs/risk-register.md` (`R70`–`R81`), write `docs/reports/TASK-006-report.md`, run full Dual-OS verification sequence & verify immutable hashes.
- **Stage 7:** Package Round 1 evidence (`E1`–`E9` + `evidence-manifest-006.json` including actual `.tgz` and `.zip`), obtain `APPROVED` from ChatGPT Web (`R1-TASK006`..).

---

## 5. Fixed Acceptance Criteria (`C1`–`C14`)

- **`C1` Baseline Integrity:** Production CLI/PoC, Skill core contract, lockfile, historical artifacts, and `108` existing tests preserved.
- **`C2` CLI Distribution:** Actual npm tarball contains compiled runtime, metadata, bundled fonts (`NotoSans` + `OFL.txt`), `README.md`, `LICENSE`, and `THIRD-PARTY-NOTICES.md` with zero excluded workspace/test/secret artifacts.
- **`C3` Standalone Skill Distribution:** Clean portable `logo-crafter-skill-0.1.0.zip` archive with exact `10`-file core in `logo-crafter/`, `3` root docs/legal files, zero forbidden paths/symlinks/workspace dependencies.
- **`C4` Reproducible Release Build:** Deterministic same-toolchain builds yielding identical artifact hashes, stable inventories, `SHA256SUMS.txt`, and valid `release-manifest.json` (`published: false`).
- **`C5` Clean Installation:** Actual isolated global/local npm installations, cache-backed reinstall, and uninstall verified on Windows 11 and WSL2 Ubuntu Linux.
- **`C6` Executable & Shim Compatibility:** Native Windows `.cmd` shim, POSIX executable symlink/shebang/permissions, and `check-tool.mjs` safe discovery verified cleanly.
- **`C7` Installed CLI Functionality:** Offline verification of all 13 public CLI commands from the installed `.tgz` package outside the monorepo.
- **`C8` Installed Asset Integrity:** Installed bundled fonts, two-page A4 Vietnamese PDF, SVG, PNG, ICO, Brand Kit (`22`/`21` files), ZIP, and manifest hashes verified against contracts.
- **`C9` CLI–Skill Interoperability:** Standalone extracted Skill discovers and orchestrates installed CLI across `PATH` (including uninstalled `CLI_NOT_FOUND`), `--cli-path`, and `LOGOCRAFTER_CLI_BIN` with zero monorepo links.
- **`C10` License & Native Binary Audit:** Complete resolved Dual-OS production/consumer dependency inventories, `LGPL-3.0-or-later` / `Apache-2.0` / `OFL-1.1` / `MIT` notices, font provenance, and redistribution obligations audited accurately.
- **`C11` Host Compatibility Evidence:** `H1`/`H2` verified for all 4 hosts, safe offline `H3` discovery for available hosts (`Antigravity`, `Codex CLI`), and truthful `UNVERIFIED` / `HOST_NOT_INSTALLED` documentation for absent hosts.
- **`C12` Release Security & Offline Safety:** Clean tarballs/zips, bounded verification, zero secret leakage (`check:secrets`), zero live Cloudflare/LLM calls, no user-global mutations or public release actions.
- **`C13` Automated Regression & Dual-OS Verification:** All `108` baseline tests + all `test:release` suites + release scripts PASS cleanly on both Windows 11 and WSL2 Ubuntu Linux.
- **`C14` Documentation & Final Release Readiness:** Accurate root/package `README.md`, `docs/user-guide.md`, `docs/release-checklist.md`, `docs/roadmap.md`, `docs/architecture.md`, `docs/security-policy.md`, `docs/license-audit.md`, `docs/risk-register.md` (`R70`–`R81`), `docs/reports/TASK-006-report.md`, and complete canonical evidence integrity.
