# `@logo-crafter/cli` (`logocrafter` v0.2.2)

AI Agent-first, Free-first local logo creation, SVG vectorization, favicon & Brand Kit CLI powered optionally by Cloudflare Workers AI (`@cf/black-forest-labs/flux-2-klein-4b`).

> **Distribution Status (`v0.2.2`):** `published: false` on public npm registry. Install via the Windows Thin Installer `logo-crafter-setup-0.2.2-win-x64.exe` or the verified local release tarball `logo-crafter-cli-0.2.2.tgz` built in `.out/release/v0.2.2/`. Registry scope ownership (`@logo-crafter/cli`) on public npm is not claimed or verified yet.

## Requirements

- **Node.js `>= 22.12.0`**
- **Windows 11 (`x64`)** (`"os": ["win32"]` in `package.json`).

## Installation

### Recommended: Windows Thin Installer (`logo-crafter-setup-0.2.2-win-x64.exe`)

Verify the `.exe` SHA-256 against `SHA256SUMS.txt` (`Get-FileHash .\logo-crafter-setup-0.2.2-win-x64.exe -Algorithm SHA256`), then run `logo-crafter-setup-0.2.2-win-x64.exe`. It verifies Node.js `>= 22.12.0` + `npm.cmd`, installs `logo-crafter-cli-0.2.2.tgz` into `%LOCALAPPDATA%\LogoCrafter\cli\` via non-blocking async `npm.cmd install -g --prefix`, prepends `{app}\cli` to User `PATH`, and installs the 10-file Skill. *(Unsigned `.exe` builds may show Windows Defender SmartScreen — verify the SHA-256 hash first, then choose **More info** -> **Run anyway**.)*

### Manual Installation (From Local Release Tarball)

```powershell
# Option A: Isolated or global CLI install from local tarball
npm install -g .\logo-crafter-cli-0.2.2.tgz

# Option B: Project-local CLI dependency from local tarball
npm install .\logo-crafter-cli-0.2.2.tgz
```

*(Optional custom prefix without mutating user-global npm settings: `npm install -g --prefix .\cli-prefix .\logo-crafter-cli-0.2.2.tgz`.)*

Verify installation completely offline (`0` network calls):

```powershell
logocrafter --version --json
logocrafter capabilities --json
logocrafter doctor --json
```

## Quick Start: Local-Only Workflows (`0` Cloudflare Account / `0` Neurons)

All local inspection, image processing, vectorization, favicon, and Brand Kit commands run strictly offline without Cloudflare credentials, `logocrafter setup`, or `logocrafter init`:

```powershell
logocrafter inspect --input .\logo.png --json
logocrafter remove-bg --input .\logo.png --output .\logo-clean.png --json
logocrafter resize --input .\logo-clean.png --width 512 --height 512 --mode square-pad --output .\icon-512.png --json
logocrafter palette --input .\logo-clean.png --format css --output .\brand-colors.css --json
logocrafter vectorize --input .\logo-clean.png --engine imagetracer --output .\logo.svg --json
logocrafter favicon --input .\logo-clean.png --output .\out-favicons --name "My App" --json
logocrafter brand-kit --input .\logo-clean.png --output .\out-kit --name "My Brand" --tagline "Built cleanly" --json
```

`brand-kit` uses bundled `Noto Sans` (`OFL-1.1`, `assets/fonts/`) and outputs `22` verified artifacts (`21` with `--no-zip`), including `brand-guide.pdf`, `brand-kit.json`, and `brand-kit.zip`.

## Optional Cloudflare Workers AI Setup (`generate` / `edit`)

1. Run `logocrafter setup` directly in your terminal (**never** paste Cloudflare API tokens or Account IDs into AI Agent chat or CLI flags):
   ```powershell
   logocrafter setup
   ```
   - Prompts interactively on `stderr` for your Cloudflare Account ID and `*`-masked API Token (requires `Workers AI: Read` and `Workers AI: Edit` permissions), runs a `0`-Neuron auth check (`--skip-verify` to skip), writes `<UserHome>\AppData\Local\LogoCrafter\credentials.txt` (`0o600`) outside any repository, and auto-initializes `ledger.json` if uninitialized (`--daily-limit 1..5000`, default `5000`).
   - Supports `--stdin` (JSON or `KEY=VALUE`), `--clear` (removes `credentials.txt` without touching `ledger.json`), and `--json`. Passing `--api-token` or `--account-id` on CLI argv is rejected fail-closed (`Exit 2`). *(Process env vars and `LOGO_CRAFTER_CREDENTIALS_FILE` are strictly for non-interactive CI/test overrides — see [docs/cli-contract.md](../../docs/cli-contract.md).)*
2. Always preview costs in `centiNeurons` (`--dry-run --json`) before live `generate` or `edit`:
   ```powershell
   logocrafter generate --task-id brand-01 --round 1 --prompt "Minimalist cobalt geometric fox icon on pure white (#FFFFFF)" --output .\out\round-1 --dry-run --json
   ```

> **Accounting Note:** CLI quota values (`estimatedUsage` / `localTrackedUsage`) enforce local safety ceilings (`centiNeurons`) and do **not** represent real-time provider billing telemetry from Cloudflare (`providerReportedUsage: null`).

## Important Boundaries & Troubleshooting

- **Trademark Disclaimer:** Logo Crafter prepares visual concepts and packaging deliverables; it does **not** perform trademark clearance or guarantee uniqueness.
- **No Auto-Publish / Overwrite Safety:** File-writing commands fail closed with `FILE_EXISTS` (Exit `2`) unless explicit `--overwrite` is supplied.
- **Windows Execution Policy Note:** In PowerShell environments blocking `.ps1` shims, invoke `logocrafter.cmd` (generated by npm) or `node <prefix>\node_modules\@logo-crafter\cli\dist\index.js`.
- **Optional Runtime Backends:** If `@neplex/vectorizer` native module is unavailable on a host, use `--engine imagetracer`. If `jszip` is unavailable, `favicon` and `brand-kit --no-zip` continue working cleanly.

## License

- First-party CLI code: **`MIT`** (see [LICENSE](LICENSE))
- Bundled fonts & externally resolved dependencies: see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and `assets/fonts/OFL.txt`.
