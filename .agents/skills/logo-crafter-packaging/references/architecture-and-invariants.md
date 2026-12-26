# Packaging Architecture & End-User Invariants

## 1. Method C Windows Deliverables (`win32` / `x64`)

Packaged releases target Windows 11 / `win32` (`"os": ["win32"]` in [packages/cli/package.json](../../../../packages/cli/package.json)):

1. **CLI Tarball (`logo-crafter-cli-<ver>.tgz`)** built by [scripts/build-release.mjs](../../../../scripts/build-release.mjs):
   - Allowlisted `"files"` in `packages/cli/package.json`: `["dist", "assets/fonts", "README.md", "LICENSE", "THIRD-PARTY-NOTICES.md"]`.
   - Zero lifecycle scripts (`preinstall`, `install`, `postinstall` are rejected by [scripts/verify-release.mjs](../../../../scripts/verify-release.mjs)).
   - Retains `"os": ["win32"]` (for versions `!= 0.1.0`), `#!/usr/bin/env node` shebang on `dist/index.js`, byte-identical `LICENSE` / `THIRD-PARTY-NOTICES.md` / `packages/cli/README.md`, and verified bundled `Noto Sans` font hashes.
2. **Restricted Skill Archive (`logo-crafter-skill-<ver>.zip`)** built by [scripts/build-release.mjs](../../../../scripts/build-release.mjs):
   - Must contain exact `13` entries (`EXPECTED_SKILL_ARCHIVE_PATHS`): root `LICENSE`, `README.md` (sourced from `scripts/release-assets/SKILL-DISTRIBUTION-README.md`), `THIRD-PARTY-NOTICES.md`, plus `10` core files under `logo-crafter/`: `SKILL.md`, `assets/{design-brief-template.md,tokens-usage.css,web-head-snippet.html}`, `references/{cli-workflows.md,context-discovery.md,design-principles.md,integration-guides.md,prompt-engineering.md}`, and `scripts/check-tool.mjs`.
   - POSIX mode metadata checked (`0o755` for `logo-crafter/scripts/check-tool.mjs`, `0o644` for others). Zero symlinks, zero runtime dependencies, zero imports or references to `packages/cli/src` or `poc/` inside `check-tool.mjs` or Skill markdown files.
3. **Inno Setup 6 Thin Installer (`logo-crafter-setup-<ver>-win-x64.exe`)** built by [scripts/build-installer.mjs](../../../../scripts/build-installer.mjs) from [scripts/installer/logo-crafter.iss](../../../../scripts/installer/logo-crafter.iss):
   - Does **not** bundle `node_modules` (such as `sharp` native binaries); extracts staged `.tgz` and `check-tool.mjs` (`Flags: dontcopy noencryption`) and installs runtime dependencies on the target machine using local `Node.js >= 22.12.0` + `npm.cmd`.
   - `ISCC.exe` resolution order in `resolveInnoSetupCompiler`: `--iscc` flag -> `ISCC_PATH` env -> `where.exe ISCC.exe` -> `%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe` -> `%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe` -> `%ProgramFiles%\Inno Setup 6\ISCC.exe`.

## 2. Inno Setup `.iss` Invariants (Do Not Regress)

- **Privilege & Scope (`[Setup]`):** `PrivilegesRequired=lowest`, `ArchitecturesAllowed=x64compatible`, `DefaultDirName={localappdata}\LogoCrafter`, `ChangesEnvironment=yes`. Never require UAC elevation for default `{localappdata}` installs.
- **Official Branded Iconography (`[Setup]`, `[Files]`, `[Icons]`):** `SetupIconFile` uses `assets\brand\favicons\favicon.ico`; `{app}\favicon.ico` is installed for `UninstallDisplayIcon` and `[Icons]` Start Menu `IconFilename`; `WizardImageFile` and `WizardSmallImageFile` use `assets\brand\installer\{wizard-panel.png,wizard-small.png}` (validated by `build-installer.mjs`).
- **Node & npm Pre-Flight (`InitializeSetup` -> `CheckNodeAndNpmPreflight`):** Enforce `Node.js >= 22.12.0` and reachable `npm.cmd` before proceeding into installation.
- **Non-Blocking Async `PrepareToInstall` UI:**
  - Never call synchronous blocking `Exec(...)` inside `PrepareToInstall` — `npm.cmd install` takes ~15–45s and causes Windows to mark Setup `"Not Responding"` with a blank white window and unresponsive Close/Minimize buttons.
  - Create `PrepareProgressPage := CreateOutputMarqueeProgressPage(...)` in `InitializeWizard`, run `npm.cmd install` and `check-tool.mjs` via `RunCmdAsyncWithMessagePump` (`ShellExecuteExW` with `SW_HIDE` writing to `{tmp}\logo-crafter-npm-install.log` and `{tmp}\logo-crafter-check-tool.log`, polling `WaitForSingleObject` while pumping Win32 messages via `PeekMessageW` / `TranslateMessage` / `DispatchMessageW`).
  - Wire `CancelButtonClick` to `KillProcessTreeByPid` (`taskkill.exe /PID <pid> /T /F`) when cancellation is confirmed during `InPrepareExec`.
- **Fail-Closed Order & Rollback:** `PrepareToInstall` executes **before** `[Files]` and `[Registry]`. If cancelled or if `npm.cmd install -g --prefix "{app}\cli" ... --omit=dev --no-audit --no-fund` or `node "{tmp}\check-tool.mjs" --mode local --cli-path "{app}\cli\logocrafter.cmd" --json` fails, clean up temp extracted artifacts and `{app}\cli`, aborting cleanly without leaving `{app}\skill`, User `PATH`, or Uninstall entries behind.
- **User `PATH` Prepend & Shim Conflict Warning:** Call `PrependDirToProcessPath` before `check-tool.mjs`; on `CurStepChanged(ssPostInstall)` (when `CliInstalledAndVerified`), call `AddDirToUserPath` (`{app}\cli` prepended to `HKCU\Environment\Path` so older shims earlier on `PATH` cannot shadow the new CLI) and `WarnIfConflictingShimOnPath` (non-fatal warning). On upgrade (`ssInstall`), reset `HKCU\Software\LogoCrafter\Installer` so deselected skill tasks are not tracked for later uninstall.
- **Global Agent Skill Copies (`[Tasks]`, `[Dirs]`, `[InstallDelete]`):**
  - Default checked tasks: `skill_codex` (`%USERPROFILE%\.agents\skills\logo-crafter`), `skill_antigravity` (`%USERPROFILE%\.gemini\config\skills\logo-crafter`), `skill_claude` (`%USERPROFILE%\.claude\skills\logo-crafter`).
  - Keep `Flags: uninsneveruninstall` on all parent directories (`\.agents`, `\.agents\skills`, `\.gemini`, `\.gemini\config`, `\.gemini\config\skills`, `\.claude`, `\.claude\skills`) and `dirifempty` cleanup so `CurUninstallStepChanged(usUninstall)` removes `{app}\cli` from User `PATH` and deletes only tracked `logo-crafter` folders (`CleanupTrackedSkillDir`), leaving other installed skills untouched.
  - Preserve end-user `credentials.txt` and `ledger.json` under `%LOCALAPPDATA%\LogoCrafter` across upgrades and uninstalls.

## 3. CLI Onboarding & `check-tool.mjs` Contracts

- **3-Tier Credential Resolution:** `env` -> `external-file` (`LOGO_CRAFTER_CREDENTIALS_FILE`) -> OS-user `canonical-store` (`<UserHome>\AppData\Local\LogoCrafter\credentials.txt`). `logocrafter setup` stores credentials in `canonical-store`, verifies Cloudflare auth when configured, and initializes `ledger.json`.
- **Protected Workspace Root Guard (`getProtectedWorkspaceRoots` in [packages/cli/src/config/paths.ts](../../../../packages/cli/src/config/paths.ts)):** When `cwd` has no ancestor repo markers (`.git`, `pnpm-workspace.yaml`, `package.json`), system roots and OS home/state directories (`C:\`, `%USERPROFILE%`, `C:\Users`, `AppData`) return `[]` so running `logocrafter setup` from a home directory does **not** falsely reject with `FORBIDDEN_IN_REPO_CREDENTIALS`.
- **Skill Helper Contract ([skills/logo-crafter/scripts/check-tool.mjs](../../../../skills/logo-crafter/scripts/check-tool.mjs)):** Enforces `SCHEMA_VERSION = 1`, `Node.js >= 22.12.0`, and all `14` expected commands (`init`, `setup`, `doctor`, `capabilities`, `quota`, `inspect`, `generate`, `edit`, `remove-bg`, `resize`, `palette`, `vectorize`, `favicon`, `brand-kit`). Strips `NODE_OPTIONS` and fails closed (`CLI_NOT_FOUND`) when the CLI is absent.

## 4. Version Synchronization

- [scripts/publish-github-release.mjs](../../../../scripts/publish-github-release.mjs) checks parity across `package.json`, `packages/cli/package.json`, `packages/cli/src/schemas/constants.ts` (`CLI_VERSION`), `skills/logo-crafter/SKILL.md` (`version:`), and `scripts/installer/logo-crafter.iss` (`#define AppVersion`), and updates its `20`-file `versionFiles` array automatically on bump.
- `build-release.mjs`, `build-installer.mjs`, and `verify-release.mjs` read the target version dynamically from `packages/cli/package.json`. When bumping manually, also check release docs/tests outside `versionFiles` (such as `docs/license-audit.md`, `docs/risk-register.md`, `packages/cli/tests/release/installed-cli.test.ts`), while preserving historical `v0.1.0` / `TASK-006` records unchanged.
