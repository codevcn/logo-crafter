# Logo Crafter (`v0.3.0`)

AI Agent-first, Free-first logo creation CLI (`@logo-crafter/cli` / `logocrafter`) and portable Agent Skill (`skills/logo-crafter/`) powered optionally by Cloudflare Workers AI (`@cf/black-forest-labs/flux-2-klein-4b`).

> **Release Status (`v0.3.0`, Windows 11 `x64`):** **Release Ready / Not Published** (`published: false`, targeting `Windows 11 x64` with `"os": ["win32"]` and Node.js `>= 22.12.0`, building on the verified `TASK-006` baseline). Packaging, license audit, Windows Thin Installer, and documentation run offline; do **not** run `npm publish` or `npm install -g @logo-crafter/cli` against the public npm registry until explicitly authorized and published. Install via `logo-crafter-setup-0.3.0-win-x64.exe` or the local `.tgz` tarball.
> **Project License:** **MIT** ([LICENSE](LICENSE), `Copyright (c) 2026 Logo Crafter Contributors`) · Third-party & bundled font notices: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

---

## Deliverables & Hybrid Release (Method C — Windows 11 `x64`)

1. **Windows Thin Installer (`scripts/installer/logo-crafter.iss`, artifact: `.out/release/v0.3.0/logo-crafter-setup-0.3.0-win-x64.exe`):**
   - Built with Inno Setup 6 (`PrivilegesRequired=lowest`, `ArchitecturesAllowed=x64compatible`, `DefaultDirName={localappdata}\LogoCrafter`, `ChangesEnvironment=yes`).
   - Pre-flight verifies `node -v >= 22.12.0` and `npm.cmd --version`, shows a responsive `TOutputMarqueeProgressWizardPage` (`Installing npm dependencies...` / `Verifying CLI & Skill readiness...`) while executing hidden `npm.cmd install -g --prefix "{app}\cli" "{tmp}\logo-crafter-cli-0.3.0.tgz" --omit=dev --no-audit --no-fund` and `check-tool.mjs` via `ShellExecuteExW` + `WaitForSingleObject` + Win32 message pump (`Cancel` safely kills the process tree), prepends `{app}\cli` to User `PATH` (`HKCU\Environment\Path`, stripping duplicates), warns if an older conflicting shim is found elsewhere on `PATH`, installs the pristine `10`-file Skill to `{app}\skill\logo-crafter\`, and optionally installs the Skill (checked by default) into Codex CLI (`%USERPROFILE%\.agents\skills\logo-crafter`), Antigravity (`%USERPROFILE%\.gemini\config\skills\logo-crafter`), and Claude Code (`%USERPROFILE%\.claude\skills\logo-crafter`).
   - Preserves the `installed-separately-by-npm` dependency boundary (no `LGPL-3.0-or-later` `sharp`/`libvips` binaries bundled inside `.exe`).
2. **CLI Package (`packages/cli/`, artifact: `.out/release/v0.3.0/logo-crafter-cli-0.3.0.tgz`):**
   - Node.js `>= 22.12.0` + TypeScript Modular Monolith (`"os": ["win32"]`) exposing binary `logocrafter` (`14/14` commands: `init`, `setup`, `doctor`, `capabilities`, `quota`, `inspect`, `generate`, `edit`, `remove-bg`, `resize`, `palette`, `vectorize`, `favicon`, `brand-kit`).
   - Single user-facing Cloudflare Workers AI onboarding command (`logocrafter setup`) writing `<UserHome>\AppData\Local\LogoCrafter\credentials.txt` (`0o600`), hard atomic `centiNeuron` local quota enforcement (`ledger.json`), `saxes` restricted static SVG profile, isolated vectorization/Brand Kit child workers, and bundled `Noto Sans` (`OFL-1.1`).
3. **Standalone AI Agent Skill (`skills/logo-crafter/`, artifact: `.out/release/v0.3.0/logo-crafter-skill-0.3.0.zip`):**
   - `10`-file core Skill package (`SKILL.md`, `5` `references/`, `3` `assets/` templates, zero-dep `scripts/check-tool.mjs`) outside `pnpm-workspace.yaml` with zero npm dependencies plus distribution `README.md`, `LICENSE`, and `THIRD-PARTY-NOTICES.md` at archive root (`13` files total).
   - Works standalone cleanly without the source monorepo or `pnpm`.

---

## Quick Start (Installed Distribution Artifacts)

### 1. Recommended: Install via Windows Thin Installer (`logo-crafter-setup-0.3.0-win-x64.exe`)

1. Verify the `.exe` SHA-256 digest against `.out/release/v0.3.0/SHA256SUMS.txt`:
   ```powershell
   Get-FileHash .\logo-crafter-setup-0.3.0-win-x64.exe -Algorithm SHA256
   ```
   > **Windows Defender SmartScreen Note:** Because `logo-crafter-setup-0.3.0-win-x64.exe` is currently **unsigned**, Windows SmartScreen may display *"Windows protected your PC"*. Confirm the SHA-256 hash matches `SHA256SUMS.txt` first, then select **More info** -> **Run anyway**.
2. Run `logo-crafter-setup-0.3.0-win-x64.exe` (requires Node.js `>= 22.12.0` and internet access for `npm` dependency resolution on first install).
3. Run local image processing, vectorization, favicons, and Brand Kits **completely offline (`0` Cloudflare account or `setup`/`init` required)**:
   ```powershell
   logocrafter --version --json
   logocrafter doctor --json
   logocrafter brand-kit --input .\logo.png --output .\out-kit --name "My Brand" --tagline "Clean mark" --json
   ```
4. For optional Cloudflare Workers AI inference (`generate`, `edit`), run `logocrafter setup` directly in your own terminal (never paste API tokens or Account IDs into AI Agent chat).

### 2. Alternative: Manual Tarball & Skill ZIP Install (`0` Public Registry Assumptions)

```powershell
# Build local release artifacts first (from repo root):
pnpm install --frozen-lockfile
pnpm release:licenses
pnpm release:build
node scripts/build-installer.mjs --json
node scripts/build-release.mjs --sync-installer --json
pnpm release:verify

# Or install CLI manually into a clean custom prefix (or standard global install):
npm install -g --prefix .\local-cli-prefix .\.out\release\v0.3.0\logo-crafter-cli-0.3.0.tgz
```

Extract `.out/release/v0.3.0/logo-crafter-skill-0.3.0.zip` and copy `logo-crafter/` into your host Skill folder (Codex CLI `%USERPROFILE%\.agents\skills\logo-crafter\`, Antigravity `%USERPROFILE%\.gemini\config\skills\logo-crafter\`, Claude Code `%USERPROFILE%\.claude\skills\logo-crafter\`, or project-local `.agents/skills/logo-crafter/`), then run:

```powershell
node .\logo-crafter\scripts\check-tool.mjs --mode local --json
```

*(See [docs/user-guide.md](docs/user-guide.md) and [packages/cli/README.md](packages/cli/README.md) for AI inference setup via `logocrafter setup`, Windows `.cmd` shim usage, and troubleshooting.)*

---

## Full Verification Suite (Windows 11 `x64`)

```powershell
pnpm install --frozen-lockfile
pnpm poc:fixtures
pnpm poc:typecheck
pnpm typecheck:cli
pnpm build:cli
pnpm test
pnpm test:release
pnpm release:licenses
pnpm release:build
node scripts/build-installer.mjs --json
node scripts/build-release.mjs --sync-installer --json
pnpm release:verify
pnpm check:secrets
```

---

## Key Boundaries & Documentation

- **Local Tracking vs Provider Billing:** CLI quota tracking (`estimatedUsage`, `localTrackedUsage`, `providerReportedUsage: null`) enforces local safety caps in `centiNeurons` and is not live Cloudflare billing telemetry.
- **Trademark Non-Uniqueness:** Logo Crafter prepares visual concepts and production assets without performing trademark clearance checks.
- **Cross-Host Scope:** Structural (`H1`) and installation-layout (`H2`) compatibility are verified across Antigravity, Codex CLI, Claude Code, and Gemini CLI; offline host discovery (`H3`) without live LLM execution is recorded honestly as `UNVERIFIED` (`OFFLINE_DISCOVERY_UNAVAILABLE` for `Antigravity` / Windows `codex-cli`, and `HOST_NOT_INSTALLED` where host binaries are absent: `Claude Code`, `Gemini CLI`); `H4`–`H5` remain `UNVERIFIED` / `EXTERNAL_INFERENCE_NOT_AUTHORIZED`.
- **Specifications & Reports:** [docs/user-guide.md](docs/user-guide.md) · [docs/release-checklist.md](docs/release-checklist.md) · [docs/license-audit.md](docs/license-audit.md) · [docs/architecture.md](docs/architecture.md) · [docs/cli-contract.md](docs/cli-contract.md) · [docs/security-policy.md](docs/security-policy.md) · [docs/risk-register.md](docs/risk-register.md) · [docs/roadmap.md](docs/roadmap.md) · [docs/reports/TASK-005-report.md](docs/reports/TASK-005-report.md) · [docs/reports/TASK-006-report.md](docs/reports/TASK-006-report.md)
