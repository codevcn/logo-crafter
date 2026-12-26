# Build, Verification & Sandbox Testing Playbook

## 1. Automated Release Script vs. Local `final-candidate` Build

| Mode | Output Location | Verification Gate | When to Use |
| :--- | :--- | :--- | :--- |
| `node scripts/publish-github-release.mjs` | `.out/github-release/<tag>/<commit>/bundle-*` | `verifyReleaseArtifactsSync(..., { mode: "stage-build" })` | Publishing a clean tagged commit to GitHub Releases via [logo-crafter-release](../../logo-crafter-release/SKILL.md). Note: does **not** run `poc:typecheck`, `test:poc`, `audit-licenses --consumer-dir`, or `--finalize`. |
| Local `final-candidate` Packaging | `.out/release/v<ver>/` | `verify-release.mjs --final --json` (`releaseReady: true`) | Testing packaging changes before committing, producing full `release-manifest.json` (`stage: "final-candidate"`, `published: false`), `3` Windows license JSONs, and `7`-entry `SHA256SUMS.txt`. |
| GitHub Actions CI | `.out/release/` artifact | `verify-release.mjs --stage-build --json` + `pnpm test:release` | Tag pushes (`v*`) or `workflow_dispatch` in [.github/workflows/release-windows.yml](../../../../.github/workflows/release-windows.yml). |

## 2. Local `final-candidate` Build Sequence (`.out/release/v<ver>/`)

Run from repository root on Windows 11 (`x64`) with `Node.js >= 22.12.0` and Inno Setup 6 installed:

```powershell
# 1. Core typecheck, build & test suites
pnpm typecheck:cli; if ($LASTEXITCODE -ne 0) { throw "typecheck:cli failed" }
pnpm poc:typecheck; if ($LASTEXITCODE -ne 0) { throw "poc:typecheck failed" }
pnpm build:cli; if ($LASTEXITCODE -ne 0) { throw "build:cli failed" }
pnpm test; if ($LASTEXITCODE -ne 0) { throw "pnpm test failed" }

# 2. Monorepo Windows production license audit + deterministic CLI .tgz & Skill .zip
pnpm release:licenses; if ($LASTEXITCODE -ne 0) { throw "release:licenses failed" }
pnpm release:build; if ($LASTEXITCODE -ne 0) { throw "release:build failed" }

# 3. Compile Inno Setup .exe installer & sync manifest + SHA256SUMS.txt
node scripts/build-installer.mjs --json; if ($LASTEXITCODE -ne 0) { throw "build-installer failed" }
node scripts/build-release.mjs --sync-installer --json; if ($LASTEXITCODE -ne 0) { throw "sync-installer failed" }
node scripts/verify-release.mjs --stage-build --json; if ($LASTEXITCODE -ne 0) { throw "stage-build verify failed" }

# 4. Run full release test suite bound to canonical artifacts
$ver = (Get-Content packages/cli/package.json -Raw | ConvertFrom-Json).version
$relDir = Join-Path (Get-Location) ".out\release\v$ver"
$env:LOGOCRAFTER_TEST_CANONICAL_CLI_TGZ = Join-Path $relDir "logo-crafter-cli-$ver.tgz"
$env:LOGOCRAFTER_TEST_CANONICAL_SKILL_ZIP = Join-Path $relDir "logo-crafter-skill-$ver.zip"
pnpm test:release; if ($LASTEXITCODE -ne 0) { throw "test:release failed" }
```

To seal `stage: "final-candidate"` (`--finalize`):
1. Install `logo-crafter-cli-<ver>.tgz` into an isolated temp consumer directory (`npm install --omit=dev`), copy its generated `package-lock.json` to `<relDir>\licenses\consumer-package-lock-windows.json`, and capture the clean consumer license audit:
   ```powershell
   node scripts/audit-licenses.mjs --consumer-dir "<temp-consumer>" --out (Join-Path $relDir "licenses\consumer-dependencies-windows.json") --json
   ```
2. Build an outcomes JSON file matching `verify-release.mjs` digests (`canonicalCliSha256`, `canonicalCliSriSha512`, `canonicalSkillSha256`, `windowsInstallerSha256`, and check flags) and write it **without UTF-8 BOM**.
3. Run:
   ```powershell
   node scripts/build-release.mjs --finalize "<outcomes.json>" --json
   node scripts/verify-release.mjs --final --json
   pnpm check:secrets
   ```
Expected `verify-release.mjs --final --json` result: `ok: true`, `releaseReady: true`, `checksumCount: 7` (`.tgz`, `.zip`, `.exe`, `release-manifest.json`, and `3` `licenses/*-windows.json` files).

## 3. Windows & Developer-Machine Gotchas (Observed Pitfalls)

1. **PowerShell 5.1 UTF-8 BOM breaks JSON parsers (`--finalize` / `package.json`):**
   - `Set-Content -Encoding UTF8` and `Out-File -Encoding utf8` in Windows PowerShell 5.1 emit a UTF-8 BOM (`EF BB BF`), causing `build-release.mjs --finalize` JSON parsing to fail.
   - Always write JSON via `[System.IO.File]::WriteAllText($path, $json, [System.Text.UTF8Encoding]::new($false))`.
2. **`scripts/audit-licenses.mjs` flag is `--out`, NOT `--out-file`:**
   - `--out-file` fails with `Unknown argument`. `--platform` accepts only `windows`.
3. **Host `canonical-store` Credentials Leaking into Isolated E2E Tests:**
   - Once a developer runs `logocrafter setup` on the machine, `<UserHome>\AppData\Local\LogoCrafter\credentials.txt` exists and `resolveCanonicalStateDir()` reads `os.userInfo().homedir` directly (ignoring `LOCALAPPDATA`/`USERPROFILE`).
   - Isolated tests expecting unconfigured credentials (such as `TASK-004-DEPS-E2E-01` in `packages/cli/tests/e2e/cli-subprocess-lock.e2e.test.ts`) must point `LOGO_CRAFTER_CREDENTIALS_FILE` to a non-existent temp file and clear Cloudflare env vars.
4. **PowerShell 5.1 Chaining & `reg.exe` Under `Stop` Preference:**
   - Windows PowerShell 5.1 does not support `&&` / `||`; separate commands with `;` and check `$LASTEXITCODE`. Guard `reg.exe delete` with key-existence checks under `$ErrorActionPreference = "Stop"` so already-uninstalled keys do not raise a fatal `NativeCommandError`.

## 4. Isolated `.exe` Sandbox Smoke Test Protocol

Whenever editing `scripts/installer/logo-crafter.iss`, `scripts/build-installer.mjs`, or CLI bin/PATH onboarding, run an isolated `.exe` smoke check without mutating the developer workstation:

1. **Snapshot host state first:**
   - Record/back up `HKCU\Environment\Path`, `HKCU\Software\LogoCrafter\Installer`, matching `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\*` entries, and existing `%USERPROFILE%\.{agents,gemini,claude}\skills\logo-crafter` directories.
   - Never delete or overwrite `<UserHome>\AppData\Local\LogoCrafter\{credentials.txt,ledger.json}`.
2. **Verify offline fail-closed before online install:**
   - Invoke the `.exe` into `%TEMP%\lc-offline` with `npm_config_offline=true` (`/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /DIR="..." /LOG="..."`); verify non-zero abort and confirm `{app}\cli`, `{app}\skill`, Skill copies, and Uninstall registry entries were **not** created.
3. **Verify clean install, runtime readiness, and clean uninstall:**
   - Install into `%TEMP%\lc-sandbox` (`/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /DIR="..." /LOG="..."`, using `/TASKS="skill_codex,skill_antigravity,skill_claude"` only when restoring backed-up host copies afterward, or `/TASKS=""` when preserving existing host skills).
   - Verify temp installer log mentions `npm-install` / `check-tool`, run `<sandbox>\cli\logocrafter.cmd --version --json`, run `node "<sandbox>\skill\logo-crafter\scripts\check-tool.mjs" --mode local --cli-path "<sandbox>\cli\logocrafter.cmd" --json`, and verify User `PATH` prepend.
   - Run `<sandbox>\unins000.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART` and verify `{app}\cli`, `{app}\skill`, Uninstall keys, and sandbox `PATH` entry are removed cleanly while parent `.agents\skills`, `.gemini\config\skills`, and `.claude\skills` directories remain intact.
   - Restore host `HKCU\Environment\Path` and host skill backups from step 1, then delete temporary sandbox directories.
