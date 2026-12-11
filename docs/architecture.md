# Logo Crafter Architecture (`v0.2.2` CLI + Skill + Windows Thin Installer)

## 1. Design Philosophy

- **AI Agent-first:** Coding Agents (Antigravity, Claude Code, Codex) act as the creative director — reading the target repository, deriving a context-aware Design Brief, crafting FLUX prompts, inspecting generated PNGs via native vision (or human/algorithmic fallback), and integrating finalized assets into the workspace.
- **Free-first & Local-first:** Powered by Cloudflare Workers AI (`@cf/black-forest-labs/flux-2-klein-4b`, 10,000 free Neurons/day) with deterministic local image processing, vectorization, and Brand Kit generation on **Windows 11 (`x64`)** (`"os": ["win32"]`, Node.js `>= 22.12.0`; no Web UI, no DI framework, no database server, no Docker, no background daemon, no external Vision API).
- **Strict Separation of Concerns:**
  - **Skill (`skills/logo-crafter/`, `TASK-005`+):** *What & Why* — context discovery, design principles, prompt engineering, workflow orchestration, quality evaluation (and directing users to run `logocrafter setup` in their own terminal without pasting secrets into chat).
  - **CLI (`packages/cli/`, binary `logocrafter`, `v0.2.2`):** *How* — deterministic execution, Zod schema validation, interactive `stderr` credential setup (`setup`), Cloudflare REST adapter, hard single-ledger atomic centiNeuron quota guard, raster validation/PNG normalization, safe storage primitives, transactional multi-artifact Brand Kit generation, structured JSON output.

## 2. Four-Layer System Architecture

```text
Product Owner (User)
   │ natural-language goal & final approval
   ▼
Layer 1: AI Coding Agent (Antigravity / Claude Code / Codex)
   │ reads codebase + native vision inspection
   ▼
Layer 2: AI Skill (skills/logo-crafter/ — SKILL.md, references/, assets/, scripts/check-tool.mjs) [TASK-005]
   │ orchestrates workflow, design brief, FLUX prompts, budget approval, safe integration
   ▼ resolves & invokes public CLI via shell-free subprocesses (--json)
Layer 3: Local CLI Tool (@logo-crafter/cli -> `logocrafter`) [Modular Monolith, v0.2.2]
   ├── composition-root.ts   Plain constructor/factory wiring + offline test DI
   ├── cli/                  Commander commands (14/14 w/ setup), prompts/credential-prompt.ts & JSON/stderr formatters
   ├── core/                 Orchestration services (setup/init/doctor/quota + inference + local image & brand-kit services)
   ├── schemas/              Zod input/output & error contracts
   ├── config/               Canonical credential writer/loader (`credentials.txt`) & OS-user canonical state dir resolution
   ├── storage/              Safe single-file atomic writes + transactional directory-publisher
   ├── quota/                Pure integer centiNeuron policy, estimator, ledger store, lock manager, quota-service
   ├── providers/            ImageProvider interface + Cloudflare REST adapter
   ├── image/                Raster/SVG validation, inspect, remove-bg, resize, palette, isolated vectorization worker
   ├── brand-kit/            ICO encoder, dark variant, icon region, Fontkit Noto Sans typography, social PNGs, PDF guide, JSZip export, isolated brand-kit worker
   └── errors/               Typed exit codes, predefined safe diagnostics & redactSecrets()
   ▼ multipart/form-data over HTTPS
Layer 4: Cloudflare Workers AI (@cf/black-forest-labs/flux-2-klein-4b)
```

## 3. Monorepo Module Boundaries (`TASK-004`)

```text
logo-crafter/
├── packages/
│   └── cli/                       # Deliverable 1: @logo-crafter/cli (`logocrafter` binary)
│       ├── assets/fonts/          # Bundled static NotoSans-Regular/Bold.ttf + OFL.txt (`OFL-1.1`)
│       ├── src/
│       │   ├── cli/
│       │   │   ├── commands/      # Thin Commander adapters for all 14 commands
│       │   │   ├── prompts/       # Interactive stderr & *-masked credential prompt helper (`setup`)
│       │   │   └── output/        # JSON envelope v1 writer & stderr diagnostics
│       │   ├── core/services/     # Inference services + system (`setup`/`init`/`doctor`) + local image & Brand Kit services
│       │   ├── config/            # Canonical credential writer/loader & canonical state dir resolution
│       │   ├── storage/           # fs-safe.ts + directory-publisher.ts (multi-artifact lock/tx/rollback)
│       │   ├── quota/             # policy.ts, estimator.ts, ledger-schema.ts, ledger-store.ts, lock-manager.ts, quota-service.ts
│       │   ├── providers/         # image-provider.ts + cloudflare/
│       │   ├── image/             # validation/, inspect/ (raster+SVG), background/, resize/, palette/, svg/ (saxes), vectorize/ (+ isolated worker)
│       │   ├── brand-kit/         # ico-writer, zip-writer, dark-variant, icon-region, typography, favicon, social, style-guide, artifact-manifest, brand-kit (+ isolated worker)
│       │   ├── schemas/           # Zod schemas & resource constants
│       │   ├── errors/            # Typed AppError, exit codes 0..5 & secret redaction
│       │   ├── composition-root.ts
│       │   └── index.ts
│       ├── scripts/live-e2e.ts    # Explicit opt-in live Cloudflare E2E verification script (not Agent CLI)
│       └── tests/                 # unit/, integration/, e2e/, skill/, fixtures/
├── skills/                        # Deliverable 2: Standalone Agent Skills package (outside pnpm workspace, 0 npm deps)
│   └── logo-crafter/
│       ├── SKILL.md               # Portable Agent Skills spec entrypoint (<=350 lines, <=20 KiB)
│       ├── references/            # On-demand guides (design, prompt, context, cli-workflows, integration)
│       ├── assets/                # Reusable brief, HTML head snippet & CSS token templates
│       └── scripts/check-tool.mjs # Shell-free, bounded CLI pre-flight helper (local/ai/all readiness)
├── poc/                           # Closed Phase 0 PoC & immutable historical artifacts
├── scripts/                       # Security, release & installer tooling (check-secrets, audit-licenses, build-release, verify-release, build-installer, installer/logo-crafter.iss)
├── .github/workflows/             # CI release workflow (release-windows.yml)
├── LICENSE / THIRD-PARTY-NOTICES.md # Root MIT copyright & dependency/font notices (`TASK-006`)
└── docs/                          # Architecture, contracts, work orders, user guide, release checklist, audits, reports
```

### Mandatory Invariants
1. `cli/` never calls `fetch`, `sharp`, `pdf-lib`, `jszip`, or filesystem/ledger internals directly.
2. `core/` depends on the `ImageProvider` interface — never imports Cloudflare-specific HTTP details.
3. All inference dispatch routes through `quota/` (`QuotaService`); providers never auto-retry inference or bypass reservations (`TASK-002`).
4. Pure `quota/` policy logic has zero filesystem or HTTP dependencies.
5. Production `packages/cli` **never imports runtime modules from `poc/`**.
6. `storage/` owns all staging + `fsyncSync` + race-safe `linkSync`/`renameSync` atomic publication primitives (`fs-safe.ts`) AND dedicated-directory lock/journal/staging/backup/rollback transactions (`directory-publisher.ts`); `config/` protects all enclosing monorepo/Git/package roots via `getProtectedWorkspaceRoots()` and enforces exact path-segment external containment (`..cache`/`..secrets` treated as inside-repo and rejected).
7. **Local Command Independence & Child-Process Isolation (`TASK-003` + `TASK-004`):** Seven local commands (`inspect`, `remove-bg`, `resize`, `palette`, `vectorize`, `favicon`, `brand-kit`) never touch `ledger.json`, `ledger.json.lock`, `credentials`, or HTTP. Vectorization (`<= 60s`) and Brand Kit generation (`<= 180s`) run inside bounded standalone child processes (`vectorize-worker.ts` and `brand-kit-worker.ts`) without credentials or final-destination mutation authority; SVG validation continues using `saxes` within the restricted static SVG profile (social typography renders glyph outlines as `<path>` elements validated by `validateAndInspectStaticSvg`).
8. **OS-User-Immutable Canonical State Directory & Test DI Separation (`A03`, `A11`):** Production `composition-root.ts` resolves `resolveCanonicalStateDir()` strictly from native OS user identity (`os.userInfo().homedir` -> `<UserHome>\AppData\Local\LogoCrafter\` on Windows 11 `x64`, storing `credentials.txt`, `ledger.json`, and `ledger.json.init`) — ignoring `LOCALAPPDATA`, `APPDATA`, `USERPROFILE`, `HOME`, `XDG_STATE_HOME`, `LOGOCRAFTER_STATE_HOME`, and `LOGOCRAFTER_STATE_DIR` — and exposes zero `--config-dir` flags or env overrides. Offline unit/integration tests inject `{ stateDirectory, transport, clock }` programmatically via `createApplication(...)`, offline subprocess tests invoke the unshipped `tests/helpers/isolated-cli-runner.ts` harness, and `tests/helpers/offline-network-guard.mjs` blocks outbound HTTP/HTTPS/fetch across test workers and spawned child/grandchild workers. Live E2E (`pnpm test:cli:live`) shares the authoritative production ledger.
9. **Historical Phase 0 Isolation:** `poc/.out/cloudflare/cloudflare-ledger.json` remains preserved untouched outside the canonical production store and is never imported or reset by `packages/cli`.
10. **Skill-CLI Orchestration Separation (`TASK-005`, `O20`, `D02`, `D08`–`D12`):** `skills/logo-crafter/` lives outside `pnpm-workspace.yaml` with zero npm dependencies (`pnpm-lock.yaml` unchanged) and zero runtime imports from `packages/cli` or `poc/`. `scripts/check-tool.mjs` discovers and invokes the public CLI solely via shell-free subprocesses (`--json`), checks explicit `ledger.initialized` alongside `doctor` and read-only `quota`, and leaves inference authorization, context discovery safety, native vision inspection (with truthful no-vision fallback), and project edit confirmation governed explicitly inside `SKILL.md` and `references/`.
11. **Hybrid Release Packaging & Distribution Separation (`v0.2.2` Method C, `TASK-006`):** Release automation (`scripts/audit-licenses.mjs`, `scripts/build-release.mjs`, `scripts/build-installer.mjs`, `scripts/verify-release.mjs`) emits into `.out/release/v0.2.2/`: `logo-crafter-cli-0.2.2.tgz` (`"os": ["win32"]`, allowlisted `package.json`, `README.md`, `LICENSE`, `THIRD-PARTY-NOTICES.md`, `dist/**/*`, `assets/fonts/*` `NotoSans` + `OFL.txt`), `logo-crafter-skill-0.2.2.zip` (`13` regular files: `3` root legal/guide files + `10`-file core `logo-crafter/`), `logo-crafter-setup-0.2.2-win-x64.exe` (Thin Inno Setup installer showing a non-blocking `TOutputMarqueeProgressWizardPage` while running hidden `npm.cmd install -g --prefix "{app}\cli"` and `check-tool.mjs` via `ShellExecuteExW` + `WaitForSingleObject` + Win32 message pump, prepending `{app}\cli` to User `PATH`, placing the `10`-file Skill in `{app}\skill\logo-crafter\` + default global host directories), `release-manifest.json` (`published: false`, `artifacts.windowsInstaller`), `SHA256SUMS.txt` (`6` core entries, `7` with `.exe`), and Windows-only `licenses/` inventories (`32` Windows production dependencies). Verification runs offline in isolated npm prefixes with native Windows `.cmd` shims while keeping `published: false` and excluding bundled `node_modules/`, `src/`, `tests/`, or credentials.
