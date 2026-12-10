# Logo Crafter User Guide (`v0.1.0`)

Logo Crafter provides two independent open-source (`MIT`) deliverables:
1. **`@logo-crafter/cli` (`logocrafter`)**: deterministic logo creation, image processing, SVG vectorization, favicon export, and printable Brand Kit generator (`Node.js >= 22.12.0`).
2. **`logo-crafter` Agent Skill (`logo-crafter-skill-0.1.0.zip`)**: portable Agent Skills instructions and shell-free pre-flight helper (`scripts/check-tool.mjs`) with zero npm dependencies and no pnpm monorepo dependency.

> **Important Boundaries:**
> - **Release Status (`v0.1.0`):** Published **`false`** on the public npm registry. Install from the local `.tgz` release tarball; do **not** run `npm install -g @logo-crafter/cli` against the public registry unless a release is explicitly authorized and published later.
> - **Local-First Execution:** `inspect`, `remove-bg`, `resize`, `palette`, `vectorize`, `favicon`, and `brand-kit` execute completely offline with zero Cloudflare account or `init` setup.
> - **AI Accounting & Billing:** Cloudflare AI requests (`generate`, `edit`) track conservative local safety limits in `centiNeurons` (`estimatedUsage`, `localTrackedUsage`, `providerReportedUsage: null`). Local ledger counts enforcement ceilings only and do **not** replace Cloudflare dashboard billing telemetry.
> - **Trademark Disclaimer:** Logo Crafter helps design and package brand visuals; it does **not** perform legal trademark clearance or guarantee uniqueness.

---

## 1. Installing `@logo-crafter/cli` From Local Release Tarball

Prerequisites: **Node.js `>= 22.12.0`** on **Windows 11 (`x64`)** or **Linux (`x64`, including WSL2 Ubuntu)**.

### Option A — Global Installation (Custom Prefix or Global npm Prefix)

```bash
# Clean isolated global prefix (avoids mutating global user settings):
npm install -g --prefix "$HOME/.local/logo-crafter-cli" ./logo-crafter-cli-0.1.0.tgz

# Or standard global install from local tarball:
npm install -g ./logo-crafter-cli-0.1.0.tgz
```

### Option B — Project-Local Consumer Installation

```bash
mkdir my-brand-workspace && cd my-brand-workspace
npm init -y
npm install ./path/to/logo-crafter-cli-0.1.0.tgz
npx logocrafter --version --json
```

Verify the installed CLI completely offline:

```bash
logocrafter --version --json
logocrafter capabilities --json
logocrafter doctor --json
```

---

## 2. Installing the Standalone Agent Skill (`logo-crafter-skill-0.1.0.zip`)

1. Extract `logo-crafter-skill-0.1.0.zip` (never requires `pnpm` or repo checkout).
2. Copy **only** the `logo-crafter/` folder (`10` core files) into your Agent host Skill directory:
   - **Antigravity / Codex CLI (project-local):** `.agents/skills/logo-crafter/` *(Antigravity also supports legacy `.agent/skills/logo-crafter/`)*
   - **Claude Code (project-local):** `.claude/skills/logo-crafter/`
   - **Gemini CLI (project-local):** `.gemini/skills/logo-crafter/`
3. Test CLI discovery offline from the copied Skill directory (`0` HTTP calls):

```bash
node ./path/to/logo-crafter/scripts/check-tool.mjs --mode local --json
```

If `logocrafter` is installed inside a non-`PATH` prefix, pass `--cli-path <prefix>/node_modules/@logo-crafter/cli/dist/index.js` or set `LOGOCRAFTER_CLI_BIN`. On Windows, `check-tool.mjs` safely resolves `node_modules/.bin/logocrafter.cmd` and `<prefix>/logocrafter.cmd` to `@logo-crafter/cli/dist/index.js` without spawning a shell (`shell: false`).

---

## 3. Local-Only Logo & Brand Kit Workflow (`0` Cloudflare / `0` Neurons)

Start from any user-approved PNG, JPEG, or WebP artwork (`<= 16 MiB`, `<= 4096x4096`, `<= 16,000,000` px):

```bash
# 1. Inspect metadata
logocrafter inspect --input ./master-logo.png --json

# 2. Clean background removal
logocrafter remove-bg --input ./master-logo.png --output ./clean-mark.png --json

# 3. Extract 5-color palette (CSS + JSON)
logocrafter palette --input ./clean-mark.png --format css --output ./tokens.css --json

# 4. Convert to static SVG (imagetracer or neplex)
logocrafter vectorize --input ./clean-mark.png --engine imagetracer --output ./logo.svg --json

# 5. Export full favicon pack (8 files)
logocrafter favicon --input ./clean-mark.png --output ./out-favicons --name "My Brand" --json

# 6. Export deterministic Brand Kit (22 files with ZIP, or 21 with --no-zip)
logocrafter brand-kit --input ./clean-mark.png --output ./out-kit --name "My Brand" --tagline "Clean design" --json
```

---

## 4. Optional AI Inference Setup (`generate` & `edit`)

AI image generation uses `@cf/black-forest-labs/flux-2-klein-4b` on Cloudflare Workers AI and requires **explicit user authorization**:

1. Set external credentials (`CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` with `Workers AI: Read` and `Workers AI: Edit` permissions, or `LOGO_CRAFTER_CREDENTIALS_FILE=/external/path/creds.txt` strictly outside any workspace root). Never put tokens in `.env` inside a project repository.
2. Verify connectivity (`0` Neurons) and initialize the canonical OS-user ledger (`os.userInfo().homedir`):
   ```bash
   logocrafter doctor --check-auth --json
   logocrafter init --daily-limit 5000 --json
   ```
3. Run Skill readiness check (`--mode ai --json`), preview `--dry-run` cost estimates, obtain explicit approval, and run live `generate` or single-reference `edit --auto-resize-ref` (`<= 8 MiB` per file).
