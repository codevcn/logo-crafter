# Logo Crafter (`v0.1.0`)

AI Agent-first, Free-first logo creation CLI (`@logo-crafter/cli` / `logocrafter`) and portable Agent Skill (`skills/logo-crafter/`) powered optionally by Cloudflare Workers AI (`@cf/black-forest-labs/flux-2-klein-4b`).

> **Release Status (`TASK-006`, `v0.1.0`):** **Release Ready / Not Published** (`TASK-006` `APPROVED` Round `4/5` [`R4-TASK006`, `14/14` `PASS`], `published: false`). Packaging, Dual-OS verification, license audit, and documentation run offline; do **not** run `npm publish` or `npm install -g @logo-crafter/cli` against the public npm registry until explicitly authorized and published; install from the local `.tgz` tarball.
> **Project License:** **MIT** ([LICENSE](LICENSE), `Copyright (c) 2026 Logo Crafter Contributors`) · Third-party & bundled font notices: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

---

## Deliverables & Architecture

1. **CLI Package (`packages/cli/`, artifact: `.out/release/v0.1.0/logo-crafter-cli-0.1.0.tgz`):**
   - Node.js `>= 22.12.0` + TypeScript Modular Monolith exposing binary `logocrafter` (`13/13` commands: `init`, `doctor`, `capabilities`, `quota`, `inspect`, `generate`, `edit`, `remove-bg`, `resize`, `palette`, `vectorize`, `favicon`, `brand-kit`).
   - Hard atomic `centiNeuron` local quota enforcement under OS-user canonical state (`os.userInfo().homedir`), `saxes` restricted static SVG profile, isolated vectorization/Brand Kit child workers, and bundled `Noto Sans` (`OFL-1.1`) PDF/SVG rendering.
2. **Standalone AI Agent Skill (`skills/logo-crafter/`, artifact: `.out/release/v0.1.0/logo-crafter-skill-0.1.0.zip`):**
   - `10`-file core Skill package (`SKILL.md`, `5` `references/`, `3` `assets/` templates, zero-dep `scripts/check-tool.mjs`) outside `pnpm-workspace.yaml` with zero npm dependencies plus distribution `README.md`, `LICENSE`, and `THIRD-PARTY-NOTICES.md` at archive root (`13` files total).
   - Works standalone cleanly without the source monorepo or `pnpm`.

---

## Quick Start (Installed Distribution Artifacts)

### 1. Install CLI From Local Tarball (`0` Public Registry Assumptions)

```bash
# Build local release artifacts first (from repo root):
pnpm install --frozen-lockfile
pnpm release:build
pnpm release:verify

# Install CLI into a clean custom prefix (or without --prefix for standard global install):
npm install -g --prefix ./local-cli-prefix ./.out/release/v0.1.0/logo-crafter-cli-0.1.0.tgz
```

Run local image processing, vectorization, favicons, and Brand Kits **completely offline (`0` Cloudflare account or `init` required)**:

```bash
logocrafter --version --json
logocrafter doctor --json
logocrafter brand-kit --input ./logo.png --output ./out-kit --name "My Brand" --tagline "Clean mark" --json
```

### 2. Install Standalone Skill Into Your Agent Host

Extract `.out/release/v0.1.0/logo-crafter-skill-0.1.0.zip` and copy `logo-crafter/` into your host Skill folder (`.agents/skills/logo-crafter/` for Antigravity/Codex CLI, `.claude/skills/logo-crafter/` for Claude Code, `.gemini/skills/logo-crafter/` for Gemini CLI), then run:

```bash
node ./logo-crafter/scripts/check-tool.mjs --mode local --json
```

*(See [docs/user-guide.md](docs/user-guide.md) and [packages/cli/README.md](packages/cli/README.md) for AI inference setup, Windows `.cmd` shim usage, and troubleshooting.)*

---

## Full Verification Suite (Clean Workspace, Windows 11 & WSL2 Ubuntu Linux)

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
pnpm release:verify
pnpm check:secrets
```

---

## Key Boundaries & Documentation

- **Local Tracking vs Provider Billing:** CLI quota tracking (`estimatedUsage`, `localTrackedUsage`, `providerReportedUsage: null`) enforces local safety caps in `centiNeurons` and is not live Cloudflare billing telemetry.
- **Trademark Non-Uniqueness:** Logo Crafter prepares visual concepts and production assets without performing trademark clearance checks.
- **Cross-Host Scope:** Structural (`H1`) and installation-layout (`H2`) compatibility are verified across Antigravity, Codex CLI, Claude Code, and Gemini CLI; offline host discovery (`H3`) without live LLM execution is recorded honestly as `UNVERIFIED` (`OFFLINE_DISCOVERY_UNAVAILABLE` for `Antigravity` / Windows `codex-cli`, and `HOST_NOT_INSTALLED` where host binaries are absent: `Claude Code`, `Gemini CLI`, native Linux `codex`); `H4`–`H5` remain `UNVERIFIED` / `EXTERNAL_INFERENCE_NOT_AUTHORIZED`.
- **Specifications & Reports:** [docs/user-guide.md](docs/user-guide.md) · [docs/release-checklist.md](docs/release-checklist.md) · [docs/license-audit.md](docs/license-audit.md) · [docs/architecture.md](docs/architecture.md) · [docs/cli-contract.md](docs/cli-contract.md) · [docs/security-policy.md](docs/security-policy.md) · [docs/risk-register.md](docs/risk-register.md) · [docs/roadmap.md](docs/roadmap.md) · [docs/reports/TASK-005-report.md](docs/reports/TASK-005-report.md) · [docs/reports/TASK-006-report.md](docs/reports/TASK-006-report.md)
