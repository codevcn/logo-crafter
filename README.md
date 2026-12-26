<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/brand/logos/logo-dark.png">
    <img src="./assets/brand/logos/logo-light.png" alt="Logo Crafter official logo" width="160">
  </picture>
</p>

<h1 align="center">Logo Crafter</h1>

<p align="center">
  <strong>AI Agent-first, Free-first logo creation CLI and portable Agent Skill for Windows 11 (x64)</strong><br>
  Deterministic vectorization, favicons, and full Brand Kits offline — with optional Cloudflare Workers AI concept generation.
</p>

<p align="center">
  <a href="https://github.com/codevcn/logo-crafter/actions/workflows/release-windows.yml">
    <img src="https://github.com/codevcn/logo-crafter/actions/workflows/release-windows.yml/badge.svg" alt="Windows Release Build">
  </a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT">
  </a>
  <a href="./package.json">
    <img src="https://img.shields.io/badge/Node.js-%3E%3D22.12.0-339933.svg" alt="Node.js >= 22.12.0">
  </a>
  <a href="https://github.com/codevcn/logo-crafter/releases">
    <img src="https://img.shields.io/badge/Release-v0.4.0-0D9488.svg" alt="Version v0.4.0">
  </a>
</p>

<p align="center">
  <img src="./assets/brand/social/banner-1500x500.png" alt="Logo Crafter Brand Kit banner generated with logocrafter brand-kit" width="760">
</p>

---

Logo Crafter pairs coding agents (**Antigravity**, **Codex CLI**, **Claude Code**) with a deterministic Node.js CLI (`@logo-crafter/cli` / `logocrafter`) and a standalone zero-dependency Agent Skill (`skills/logo-crafter/`). Local image cleanup, SVG vectorization, favicons, and printable PDF Brand Kits run **100% offline** with zero cloud credentials; optional AI concept generation and editing invoke Cloudflare Workers AI (`@cf/black-forest-labs/flux-2-klein-4b`) under strict user authorization and integer `centiNeuron` quota guards.

> **Distribution Status (`v0.4.0`):** Targets **Windows 11 (`x64`)** (`"os": ["win32"]`, Node.js `>= 22.12.0`). Public npm registry publication (`npm publish`) is **not** active (`published: false`); install from the **GitHub Releases** Windows Thin Installer (`logo-crafter-setup-0.4.0-win-x64.exe`) or the local `.tgz` / `.zip` release bundle.

---

## Table of Contents

- [Distribution Deliverables (`v0.4.0`)](#distribution-deliverables-v030)
- [Quick Start (End Users on Windows 11)](#quick-start-end-users-on-windows-11)
- [CLI Commands Overview (`14` Commands)](#cli-commands-overview-14-commands)
- [Official Brand Kit (`assets/brand/`)](#official-brand-kit-assetsbrand)
- [Architecture & Workspace Layout](#architecture--workspace-layout)
- [Development, Verification & Packaging](#development-verification--packaging)
- [Important Boundaries & Legal Notices](#important-boundaries--legal-notices)
- [Documentation Index](#documentation-index)

---

## Distribution Deliverables (`v0.4.0`)

Logo Crafter builds three decoupled Windows distribution deliverables:

| Deliverable | Artifact Filename | Role & Contents |
| :--- | :--- | :--- |
| **Windows Thin Installer** | `logo-crafter-setup-0.4.0-win-x64.exe` | Inno Setup 6 (`PrivilegesRequired=lowest`, branded `.exe`/Start Menu/Uninstall icon). Checks `Node >= 22.12.0` + `npm.cmd`, runs non-blocking async `npm.cmd install -g --prefix "{app}\cli"` and `check-tool.mjs`, prepends `{app}\cli` to User `PATH`, installs `10`-file Skill into `{app}\skill\logo-crafter\` and global AI Agent folders (`%USERPROFILE%\.agents\skills\logo-crafter`, `%USERPROFILE%\.gemini\config\skills\logo-crafter`, `%USERPROFILE%\.claude\skills\logo-crafter`). |
| **CLI Package** | `logo-crafter-cli-0.4.0.tgz` | `@logo-crafter/cli` (`"os": ["win32"]`, zero npm lifecycle scripts). Ships compiled `dist/`, bundled static `Noto Sans` (`OFL-1.1`) fonts, `README.md`, `LICENSE`, and `THIRD-PARTY-NOTICES.md`. Exposes `logocrafter`. |
| **Standalone Agent Skill** | `logo-crafter-skill-0.4.0.zip` | Zero-dependency portable package containing `13` regular files (`LICENSE`, `README.md`, `THIRD-PARTY-NOTICES.md`, plus the `10`-file `logo-crafter/` Skill with shell-free `scripts/check-tool.mjs`). Works without the monorepo or `pnpm`. |

Native binary dependencies (`sharp`/`libvips`, `@neplex/vectorizer`) remain outside the `.exe`, `.tgz`, and `.zip` archives and are resolved by `npm` on the target machine during installation.

---

## Quick Start (End Users on Windows 11)

**Prerequisites:** Windows 11 (`x64`) and **Node.js `>= 22.12.0`** (with `npm.cmd` on `PATH`). Internet access is required during first-time installer npm dependency resolution.

### 1. Install via Windows Thin Installer (Recommended)

1. Download `logo-crafter-setup-0.4.0-win-x64.exe` and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/codevcn/logo-crafter/releases) (or `.out/release/v0.4.0/` after a local build), and verify the SHA-256 checksum in PowerShell:
   ```powershell
   Get-FileHash .\logo-crafter-setup-0.4.0-win-x64.exe -Algorithm SHA256
   ```
   > **SmartScreen Notice:** Because the `.exe` installer is currently **unsigned**, Windows Defender SmartScreen may display *"Windows protected your PC"*. Confirm the SHA-256 digest matches `SHA256SUMS.txt` first, then select **More info** -> **Run anyway**.
2. Run `logo-crafter-setup-0.4.0-win-x64.exe` and open a new terminal to verify offline installation (`0` network calls):
   ```powershell
   logocrafter --version --json
   logocrafter doctor --json
   ```

### 2. Local Offline Processing & Brand Kits (`0` Cloud Account Needed)

Commands `inspect`, `remove-bg`, `resize`, `palette`, `vectorize`, `favicon`, and `brand-kit` execute completely offline (`0` Neurons, no `setup` or `init` required):

```powershell
# Remove uniform background cleanly, trace SVG, and export full 22-file Brand Kit
logocrafter remove-bg --input .\concept.png --output .\logo-transparent.png --json
logocrafter vectorize --input .\logo-transparent.png --engine neplex --output .\logo.svg --json
logocrafter brand-kit --input .\logo-transparent.png --output .\out-kit --name "My Brand" --tagline "Built cleanly" --json
```

### 3. Optional: Configure Cloudflare Workers AI (`generate` / `edit`)

Run `logocrafter setup` directly in your own terminal (never paste API tokens or Account IDs into AI agent chat or CLI argv):

```powershell
logocrafter setup
```

- Prompts interactively on `stderr` for your Cloudflare Account ID and `*`-masked API Token (`Workers AI: Read` + `Workers AI: Edit`), runs an optional `0`-Neuron `verifyAuth` ping (`--skip-verify` to skip), stores credentials (`0o600`) at `<UserHome>\AppData\Local\LogoCrafter\credentials.txt`, and auto-initializes `ledger.json` (`--daily-limit 1..5000`, default `5000`).
- Also supports `--stdin`, `--clear` (removes `credentials.txt` while preserving `ledger.json`), and `--json`. Always preview costs first with `--dry-run --json` before live inference:

```powershell
logocrafter generate --task-id my-brand-01 --round 1 --prompt "Minimalist flat teal compass icon on pure white (#FFFFFF)" --output .\round-1 --dry-run --json
```

### 4. Manual Tarball & Skill ZIP Alternative

```powershell
# Install CLI into a custom isolated prefix or global npm prefix:
npm install -g --prefix "$env:LOCALAPPDATA\logo-crafter-cli" .\logo-crafter-cli-0.4.0.tgz

# After extracting logo-crafter-skill-0.4.0.zip into your agent skills directory:
node .\logo-crafter\scripts\check-tool.mjs --mode local --json
```

*(See [docs/user-guide.md](docs/user-guide.md) and [packages/cli/README.md](packages/cli/README.md) for detailed install and troubleshooting steps.)*

---

## CLI Commands Overview (`14` Commands)

All commands support `--json` (JSON Envelope `schemaVersion: 1`) and fail closed unless explicit `--overwrite` is provided.

| Group | Commands | Purpose |
| :--- | :--- | :--- |
| **System & Setup** | `setup`, `init`, `doctor`, `capabilities`, `quota` | Configure canonical Cloudflare credentials & quota (`setup`/`init`), inspect environment/dependencies (`doctor`, optional `--check-auth`), discover schema/limits (`capabilities`), and read daily/per-task Neuron totals (`quota`). |
| **AI Inference** | `generate`, `edit` | Generate `1–3` raster concepts or perform `1`-output single/multi-reference visual edits via Cloudflare Workers AI (`256..1920` px, `--dry-run`, `--auto-resize-ref`). |
| **Local Processing** | `inspect`, `remove-bg`, `resize`, `palette`, `vectorize` | Inspect raster/static-SVG metadata, flood-fill backdrop removal, sharp scaling (`contain`/`cover`/`fill`/`square-pad`), JSON/CSS color token extraction, and static SVG tracing (`imagetracer` or `@neplex/vectorizer`). |
| **Export Kits** | `favicon`, `brand-kit` | Output `8` web/PWA favicon files (`favicon.ico`, PNG `16..512`, `apple-touch-icon.png`, `site.webmanifest`) or a `22`-file Brand Kit (`21` with `--no-zip`) including light/dark logos, SVG, CSS/JSON tokens, Open Graph/banner PNGs, 2-page A4 `brand-guide.pdf`, and `brand-kit.json`. |

Full argument contracts, size limits, and exit codes (`0..5`) are documented in [docs/cli-contract.md](docs/cli-contract.md).

---

## Official Brand Kit (`assets/brand/`)

The project's own brand identity in [assets/brand/](assets/brand/) was crafted dogfooding the `logo-crafter` workflow itself:

- **Vector & Logos:** [`assets/brand/logos/logo.svg`](assets/brand/logos/logo.svg), [`logo-transparent.png`](assets/brand/logos/logo-transparent.png), [`logo-light.png`](assets/brand/logos/logo-light.png), [`logo-dark.png`](assets/brand/logos/logo-dark.png), [`icon-1024.png`](assets/brand/logos/icon-1024.png)
- **Favicons & Installer Icons:** [`assets/brand/favicons/favicon.ico`](assets/brand/favicons/favicon.ico) (`16`/`32`/`48` embedded in the Windows installer `.exe`, Installed Apps entry, and Start Menu shortcuts) + [`assets/brand/installer/`](assets/brand/installer/) (`wizard-panel.png`, `wizard-small.png`)
- **Tokens, Social & Guide:** [`assets/brand/tokens/brand-colors.css`](assets/brand/tokens/brand-colors.css), [`assets/brand/social/og-1200x630.png`](assets/brand/social/og-1200x630.png), [`assets/brand/social/banner-1500x500.png`](assets/brand/social/banner-1500x500.png), [`assets/brand/brand-guide.pdf`](assets/brand/brand-guide.pdf)

---

## Architecture & Workspace Layout

```text
logo-crafter/
├── assets/brand/                  # Official dogfooded Brand Kit & Inno Setup installer icons
├── packages/cli/                  # @logo-crafter/cli Modular Monolith (`14` commands + bundled Noto Sans)
├── skills/logo-crafter/           # Standalone 10-file Agent Skill + shell-free `check-tool.mjs`
├── scripts/                       # Release, license audit, secret scan, Inno Setup builder & GitHub publisher
│   └── installer/logo-crafter.iss # Inno Setup 6 Windows Thin Installer definition
├── .agents/skills/                # Project-level maintainer skills (`logo-crafter-packaging`, `logo-crafter-release`)
├── .github/workflows/             # CI Windows release build (`release-windows.yml`)
├── poc/                           # Closed Phase 0 PoC workspace (never imported by production CLI)
└── docs/                          # Architecture, contracts, quota/security/license policies, reports
```

- **Strict Layer Boundaries:** CLI adapters (`cli/`), pure integer quota policy (`quota/`), atomic & transactional storage (`storage/`), isolated child workers (`vectorize-worker.ts`, `brand-kit-worker.ts`), and native OS-user canonical state resolution (`<UserHome>\AppData\Local\LogoCrafter\`). See [docs/architecture.md](docs/architecture.md).

---

## Development, Verification & Packaging

Run workspace development and Windows release verification from the repository root (`pnpm@10.29.3`, Node.js `>= 22.12.0`, and Inno Setup 6 `ISCC.exe` for `.exe` compilation):

```powershell
# 1. Install locked workspace dependencies, typecheck, build CLI, and run offline tests
pnpm install --frozen-lockfile
pnpm poc:typecheck
pnpm typecheck:cli
pnpm build:cli
pnpm test

# 2. Build Windows production license audit, CLI .tgz, Skill .zip, and Inno Setup .exe
pnpm release:licenses
pnpm release:build
node scripts/build-installer.mjs --json
node scripts/build-release.mjs --sync-installer --json
node scripts/verify-release.mjs --stage-build --json

# 3. Run isolated clean-consumer release verification and workspace secret scan
pnpm test:release
pnpm check:secrets
```

*(Automated tag/draft/publish releases and CI builds are defined in [scripts/publish-github-release.mjs](scripts/publish-github-release.mjs) and [.github/workflows/release-windows.yml](.github/workflows/release-windows.yml). Release publishing commands require explicit maintainer authorization.)*

---

## Important Boundaries & Legal Notices

- **Quota Tracking vs. Billing:** `estimatedUsage` and `localTrackedUsage` enforce local safety caps in `centiNeurons` (`providerReportedUsage: null`) and do **not** reflect live Cloudflare billing telemetry.
- **No Trademark Clearance:** Visual concepts and Brand Kits do **not** perform trademark clearance or guarantee legal uniqueness.
- **Text & SVG Boundaries:** Deterministic `Noto Sans` text rendering applies only to `social/` assets and `brand-guide.pdf` inside `brand-kit`; `logo.svg` uses Logo Crafter's restricted static SVG profile (`<text>`, `<script>`, `<style>`, and `url()` disallowed).
- **Cross-Agent Compatibility Note:** Structural (`H1`) and installation-layout (`H2`) checks cover Antigravity, Codex CLI, Claude Code, and Gemini CLI; see [docs/reports/TASK-005-report.md](docs/reports/TASK-005-report.md) for offline discovery boundaries.
- **Licensing & Attribution:**
  - First-party code (`packages/cli/`, `skills/logo-crafter/`, `scripts/`) and project brand assets (`assets/brand/`) are licensed under the **MIT License** — see [LICENSE](LICENSE) (`Copyright (c) 2026 Logo Crafter Contributors`).
  - Bundled `Noto Sans` fonts (`packages/cli/assets/fonts/`) are licensed under **`SIL Open Font License 1.1`** (`OFL-1.1`, `Copyright 2022 The Noto Project Authors`; see `OFL.txt`).
  - Externally resolved npm dependencies (`sharp` / `libvips` `Apache-2.0 AND LGPL-3.0-or-later`, `@neplex/vectorizer` `MIT`, `imagetracerjs` `Unlicense`, `pdf-lib` `MIT`, `jszip` `(MIT OR GPL-3.0-or-later)` with `MIT` elected, etc.) are documented in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

---

## Documentation Index

- **Guides & Contracts:** [User Guide](docs/user-guide.md) · [CLI Contract](docs/cli-contract.md) · [Architecture](docs/architecture.md) · [Cloudflare API Contract](docs/cloudflare-api-contract.md) · [Brand Kit Assets](assets/brand/README.md)
- **Governance & Audits:** [License Audit](docs/license-audit.md) · [Quota Policy](docs/quota-policy.md) · [Security Policy](docs/security-policy.md) · [Risk Register](docs/risk-register.md) · [Release Checklist](docs/release-checklist.md) · [Upstream Analysis](docs/upstream-analysis.md)
- **Task History:** [Roadmap](docs/roadmap.md) · [TASK-001](docs/reports/TASK-001-report.md) · [TASK-002](docs/reports/TASK-002-report.md) · [TASK-003](docs/reports/TASK-003-report.md) · [TASK-004](docs/reports/TASK-004-report.md) · [TASK-005](docs/reports/TASK-005-report.md) · [TASK-006](docs/reports/TASK-006-report.md)
