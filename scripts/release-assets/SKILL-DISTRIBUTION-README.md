# Logo Crafter Agent Skill (`logo-crafter-skill-0.4.0`)

Standalone, zero-dependency Agent Skills package (`MIT`) for guiding AI coding agents through logo creation, vectorization, favicon creation, and deterministic Brand Kit integration using the external `@logo-crafter/cli` (`logocrafter`) binary on **Windows 11 (`x64`)**.

## Archive Structure (`13` files)

- `README.md` — this installation and usage guide
- `LICENSE` — MIT License (`Copyright (c) 2026 Logo Crafter Contributors`)
- `THIRD-PARTY-NOTICES.md` — attribution and CLI/dependency boundary notices
- `logo-crafter/` — the exact `10`-file core Skill folder to install into your agent host:
  - `SKILL.md`
  - `references/` (`design-principles.md`, `prompt-engineering.md`, `context-discovery.md`, `cli-workflows.md`, `integration-guides.md`)
  - `assets/` (`design-brief-template.md`, `web-head-snippet.html`, `tokens-usage.css`)
  - `scripts/check-tool.mjs` (Node.js `>= 22.12.0` built-ins only; zero npm dependencies; zero pnpm monorepo dependency)

## Prerequisites

1. **Windows 11 (`x64`)** and **Node.js `>= 22.12.0`**
2. **`@logo-crafter/cli` (`logocrafter` v0.4.0, `"os": ["win32"]`)** installed separately — either via the Windows Thin Installer `logo-crafter-setup-0.4.0-win-x64.exe` or from `logo-crafter-cli-0.4.0.tgz` (`npm install -g .\logo-crafter-cli-0.4.0.tgz` or `npm install .\logo-crafter-cli-0.4.0.tgz`). Note: `@logo-crafter/cli` is not yet published to the public npm registry (`published: false`).

## Installation Into Agent Hosts

- **Automated (Windows Thin Installer `logo-crafter-setup-0.4.0-win-x64.exe`):** Installs the `10`-file `logo-crafter/` folder to `%LOCALAPPDATA%\LogoCrafter\skill\logo-crafter\` and enables default global Skill installs into:
  - **Codex CLI (global):** `%USERPROFILE%\.agents\skills\logo-crafter\`
  - **Antigravity (global):** `%USERPROFILE%\.gemini\config\skills\logo-crafter\`
  - **Claude Code (global):** `%USERPROFILE%\.claude\skills\logo-crafter\`
- **Manual (`logo-crafter-skill-0.4.0.zip`):** Unpack `logo-crafter-skill-0.4.0.zip` and copy **only** the `logo-crafter/` directory into your host's user-level or project-level Skill directory (no `npm install` inside `logo-crafter/` is required or expected):
  - **Codex CLI / Antigravity (project):** `.agents/skills/logo-crafter/` *(Antigravity also supports legacy `.agent/skills/logo-crafter/`)*
  - **Claude Code (project):** `.claude/skills/logo-crafter/`
  - **Gemini CLI (project):** `.gemini/skills/logo-crafter/`

## Quick Offline Pre-Flight Check (`0` Cloudflare calls)

Run the standalone pre-flight helper after installing `logo-crafter/`:

```powershell
# 1. Discover CLI from PATH (works cleanly with Thin Installer or npm-installed CLI on Windows)
node .\logo-crafter\scripts\check-tool.mjs --mode local --json

# 2. Or specify an explicit CLI entrypoint / binary override
node .\logo-crafter\scripts\check-tool.mjs --mode local --cli-path C:\path\to\node_modules\@logo-crafter\cli\dist\index.js --json
```

When configured for AI inference (`--mode ai`), the helper verifies explicit Cloudflare credentials, initialized OS-user quota ledger (`<UserHome>\AppData\Local\LogoCrafter\`), and quota readability completely offline without sending API calls or running `--check-auth`.

- **Configuring Cloudflare Workers AI:** Never ask the user to paste API tokens or Account IDs into AI Agent chat. Direct the user to run `logocrafter setup` directly in their own terminal, then re-run `node .\logo-crafter\scripts\check-tool.mjs --mode ai --json`.

## Boundaries

- Local-only commands (`inspect`, `remove-bg`, `resize`, `palette`, `vectorize`, `favicon`, `brand-kit`) require no Cloudflare account, `setup`, or `init`.
- AI inference (`generate`, `edit`) requires explicit user authorization, external Cloudflare credentials (`logocrafter setup`), and `--dry-run` Neuron estimates (local safety tracking, not Cloudflare billing telemetry).
- Logo Crafter does not check trademark uniqueness.
