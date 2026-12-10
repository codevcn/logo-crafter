# Logo Crafter Agent Skill (`logo-crafter-skill-0.1.0`)

Standalone, zero-dependency Agent Skills package (`MIT`) for guiding AI coding agents through logo creation, vectorization, favicon creation, and deterministic Brand Kit integration using the external `@logo-crafter/cli` (`logocrafter`) binary.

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

1. **Node.js `>= 22.12.0`**
2. **`@logo-crafter/cli` (`logocrafter` v0.1.0)** installed separately (e.g., from `logo-crafter-cli-0.1.0.tgz` via `npm install -g ./logo-crafter-cli-0.1.0.tgz` or `npm install ./logo-crafter-cli-0.1.0.tgz`). Note: `@logo-crafter/cli` is not yet published to the public npm registry (`published: false`).

## Installation Into Agent Hosts

Unpack `logo-crafter-skill-0.1.0.zip` and copy **only** the `logo-crafter/` directory into your host's project-level or user-level Skill directory (no `npm install` inside `logo-crafter/` is required or expected):

- **Antigravity / Codex CLI (project):** `.agents/skills/logo-crafter/` (Antigravity also supports legacy `.agent/skills/logo-crafter/`)
- **Claude Code (project):** `.claude/skills/logo-crafter/`
- **Gemini CLI (project):** `.gemini/skills/logo-crafter/`

## Quick Offline Pre-Flight Check (`0` Cloudflare calls)

Run the standalone pre-flight helper after copying `logo-crafter/`:

```bash
# 1. Discover CLI from PATH (works cleanly with npm-installed CLI on Windows & Linux)
node ./logo-crafter/scripts/check-tool.mjs --mode local --json

# 2. Or specify an explicit CLI entrypoint / binary override
node ./logo-crafter/scripts/check-tool.mjs --mode local --cli-path /path/to/node_modules/@logo-crafter/cli/dist/index.js --json
```

When configured for AI inference (`--mode ai`), the helper verifies explicit Cloudflare credentials, initialized OS-user quota ledger, and quota readability completely offline without sending API calls or running `--check-auth`.

## Boundaries

- Local-only commands (`inspect`, `remove-bg`, `resize`, `palette`, `vectorize`, `favicon`, `brand-kit`) require no Cloudflare account or `init`.
- AI inference (`generate`, `edit`) requires explicit user authorization, external Cloudflare credentials, and `--dry-run` Neuron estimates (local safety tracking, not Cloudflare billing telemetry).
- Logo Crafter does not check trademark uniqueness.
