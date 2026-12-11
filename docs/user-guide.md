# Logo Crafter User Guide (`v0.3.0`)

Logo Crafter provides a Windows 11 (`x64`) Hybrid Release (Method C) built from two independent open-source (`MIT`) deliverables:
1. **`@logo-crafter/cli` (`logocrafter` v0.3.0)**: deterministic logo creation, image processing, SVG vectorization, favicon export, and printable Brand Kit generator (`Node.js >= 22.12.0`, `"os": ["win32"]`).
2. **`logo-crafter` Agent Skill (`logo-crafter-skill-0.3.0.zip`)**: portable Agent Skills instructions and shell-free pre-flight helper (`scripts/check-tool.mjs`) with zero npm dependencies and no pnpm monorepo dependency.

> **Important Boundaries:**
> - **Release Status (`v0.3.0`):** Published **`false`** on the public npm registry. Install via `logo-crafter-setup-0.3.0-win-x64.exe` or the local `.tgz` release tarball (`logo-crafter-cli-0.3.0.tgz`); do **not** run `npm install -g @logo-crafter/cli` against the public registry unless a release is explicitly authorized and published later.
> - **Local-First Execution:** `inspect`, `remove-bg`, `resize`, `palette`, `vectorize`, `favicon`, and `brand-kit` execute completely offline with zero Cloudflare account or `setup`/`init` setup.
> - **AI Accounting & Billing:** Cloudflare AI requests (`generate`, `edit`) track conservative local safety limits in `centiNeurons` (`estimatedUsage`, `localTrackedUsage`, `providerReportedUsage: null`). Local ledger counts enforcement ceilings only and do **not** replace Cloudflare dashboard billing telemetry.
> - **Trademark Disclaimer:** Logo Crafter helps design and package brand visuals; it does **not** perform legal trademark clearance or guarantee uniqueness.

---

## 1. Installing on Windows 11 (`x64`) — Hybrid Release (Method C)

Prerequisites: **Windows 11 (`x64`)** and **Node.js `>= 22.12.0`** (with `npm.cmd`).

### Option A (Recommended) — Windows Thin Installer (`logo-crafter-setup-0.3.0-win-x64.exe`)

1. Verify the installer's SHA-256 checksum against `.out/release/v0.3.0/SHA256SUMS.txt`:
   ```powershell
   Get-FileHash .\logo-crafter-setup-0.3.0-win-x64.exe -Algorithm SHA256
   ```
   > **Windows Defender SmartScreen Note:** `logo-crafter-setup-0.3.0-win-x64.exe` is currently **unsigned**, so Windows Defender SmartScreen may display *"Windows protected your PC"*. After verifying that the SHA-256 hash matches `SHA256SUMS.txt`, select **More info** -> **Run anyway**.
2. Launch `logo-crafter-setup-0.3.0-win-x64.exe` (runs with `PrivilegesRequired=lowest`, no administrator elevation needed):
   - Pre-flight (`InitializeSetup`) verifies `node -v >= 22.12.0` and `npm.cmd --version`, aborting clearly with `https://nodejs.org/` guidance if missing or outdated.
   - Displays a responsive marquee progress page (`Installing npm dependencies...` -> `Verifying CLI & Skill readiness...`) while staging `logo-crafter-cli-0.3.0.tgz` temporarily and running hidden `npm.cmd install -g --prefix "{app}\cli" "{tmp}\logo-crafter-cli-0.3.0.tgz" --omit=dev --no-audit --no-fund` into `%LOCALAPPDATA%\LogoCrafter\cli\` (requires network/npm cache access on install).
   - Prepends `%LOCALAPPDATA%\LogoCrafter\cli` to the front of User `PATH` (`HKCU\Environment\Path`, stripping duplicates and without setting `LOGOCRAFTER_CLI_BIN`), and warns if an older conflicting shim is detected elsewhere on `PATH` (e.g., System `PATH`).
   - Copies the pristine `10`-file Skill to `%LOCALAPPDATA%\LogoCrafter\skill\logo-crafter\` plus `LICENSE` and `THIRD-PARTY-NOTICES.md`.
   - Under `[Tasks]` (all 3 checked by default, opt-out checkboxes), installs the `10`-file Skill into your global AI Agent directories:
     - **Codex CLI:** `%USERPROFILE%\.agents\skills\logo-crafter`
     - **Antigravity:** `%USERPROFILE%\.gemini\config\skills\logo-crafter`
     - **Claude Code:** `%USERPROFILE%\.claude\skills\logo-crafter`
   - Optional post-install finish checkboxes (unchecked by default, both launched with `WorkingDir: "{app}"`):
     - **Verify installation:** `cmd /k "node "{app}\skill\logo-crafter\scripts\check-tool.mjs" --mode local --json"`
     - **Configure optional Cloudflare credentials:** `cmd /k ""{app}\cli\logocrafter.cmd" setup"`
3. Uninstalling removes `{app}\cli`, `{app}\skill`, `{app}` (`dirifempty` so `credentials.txt` and `ledger.json` remain preserved if stored there), removes only `{app}\cli` from User `PATH`, and deletes only the `logo-crafter` directories inside those 3 global skill folders while preserving parent folders (`uninsneveruninstall`).

### Option B — Manual CLI Tarball (`logo-crafter-cli-0.3.0.tgz`)

```powershell
# Clean isolated global prefix (avoids mutating global npm prefix):
npm install -g --prefix "$env:LOCALAPPDATA\logo-crafter-cli" .\logo-crafter-cli-0.3.0.tgz

# Or standard global install from local tarball:
npm install -g .\logo-crafter-cli-0.3.0.tgz

# Or project-local consumer dependency:
mkdir my-brand-workspace; cd my-brand-workspace
npm init -y
npm install .\path\to\logo-crafter-cli-0.3.0.tgz
npx logocrafter --version --json
```

Verify the installed CLI completely offline:

```powershell
logocrafter --version --json
logocrafter capabilities --json
logocrafter doctor --json
```

---

## 2. Installing the Standalone Agent Skill (`logo-crafter-skill-0.3.0.zip`)

*(Skip this if you already selected the global skill tasks in `logo-crafter-setup-0.3.0-win-x64.exe`.)*

1. Extract `logo-crafter-skill-0.3.0.zip` (never requires `pnpm` or repo checkout).
2. Copy **only** the `logo-crafter/` folder (`10` core files) into your Agent host Skill directory:
   - **Codex CLI (global / project):** `%USERPROFILE%\.agents\skills\logo-crafter\` or `.agents\skills\logo-crafter\`
   - **Antigravity (global / project):** `%USERPROFILE%\.gemini\config\skills\logo-crafter\` or `.agents\skills\logo-crafter\` *(legacy `.agent\skills\logo-crafter\` also supported)*
   - **Claude Code (global / project):** `%USERPROFILE%\.claude\skills\logo-crafter\` or `.claude\skills\logo-crafter\`
   - **Gemini CLI (project):** `.gemini\skills\logo-crafter\`
3. Test CLI discovery offline from the copied Skill directory (`0` HTTP calls):

```powershell
node .\path\to\logo-crafter\scripts\check-tool.mjs --mode local --json
```

If `logocrafter` is installed inside a non-`PATH` prefix, pass `--cli-path <prefix>\node_modules\@logo-crafter\cli\dist\index.js` or set `LOGOCRAFTER_CLI_BIN`. On Windows, `check-tool.mjs` safely resolves `node_modules\.bin\logocrafter.cmd` and `<prefix>\logocrafter.cmd` to `@logo-crafter\cli\dist\index.js` without spawning a shell (`shell: false`).

---

## 3. Local-Only Logo & Brand Kit Workflow (`0` Cloudflare / `0` Neurons)

Start from any user-approved PNG, JPEG, or WebP artwork (`<= 16 MiB`, `<= 4096x4096`, `<= 16,000,000` px):

```powershell
# 1. Inspect metadata
logocrafter inspect --input .\master-logo.png --json

# 2. Clean background removal
logocrafter remove-bg --input .\master-logo.png --output .\clean-mark.png --json

# 3. Extract 5-color palette (CSS + JSON)
logocrafter palette --input .\clean-mark.png --format css --output .\tokens.css --json

# 4. Convert to static SVG (imagetracer or neplex)
logocrafter vectorize --input .\clean-mark.png --engine imagetracer --output .\logo.svg --json

# 5. Export full favicon pack (8 files)
logocrafter favicon --input .\clean-mark.png --output .\out-favicons --name "My Brand" --json

# 6. Export deterministic Brand Kit (22 files with ZIP, or 21 with --no-zip)
logocrafter brand-kit --input .\clean-mark.png --output .\out-kit --name "My Brand" --tagline "Clean design" --json
```

---

## 4. Optional AI Inference Setup (`generate` & `edit`)

AI image generation uses `@cf/black-forest-labs/flux-2-klein-4b` on Cloudflare Workers AI and requires **explicit user authorization**:

1. **Run `logocrafter setup` directly in your terminal** (**never** paste Cloudflare API tokens or Account IDs into AI Agent chat or pass secrets on CLI argv):
   ```powershell
   logocrafter setup
   ```
   - Prompts interactively on `stderr` for your Cloudflare **Account ID** and `*`-masked **API Token** (requiring only `Workers AI: Read` and `Workers AI: Edit` permissions).
   - Verifies auth cleanly (`0` Neurons; pass `--skip-verify` to skip), stores `<UserHome>\AppData\Local\LogoCrafter\credentials.txt` atomically (`0o600`) outside any workspace root, and auto-initializes `<UserHome>\AppData\Local\LogoCrafter\ledger.json` if uninitialized (`--daily-limit <1..5000>`, default `5000`).
   - Supports `--stdin` (JSON or `KEY=VALUE`), `--clear` (removes `credentials.txt` without touching `ledger.json`), and `--json`.
   *(Automated CI/test pipelines may use environment variables or `LOGO_CRAFTER_CREDENTIALS_FILE` per [docs/cli-contract.md](cli-contract.md); end users should use `logocrafter setup`.)*
2. Verify Skill AI readiness (`0` Cloudflare inference calls), preview `--dry-run` cost estimates, obtain explicit approval, and run live `generate` or single-reference `edit --auto-resize-ref` (`<= 8 MiB` per file):
   ```powershell
   node .\path\to\logo-crafter\scripts\check-tool.mjs --mode ai --json
   ```
