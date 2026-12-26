---
name: logo-crafter-packaging
description: >-
  End-to-end packaging, Windows Thin Installer engineering, license/secret auditing,
  sandbox `.exe` verification, and release-prep workflow for Logo Crafter. Use when
  modifying packaging scripts or Inno Setup (`.iss`), building or verifying Windows
  Method C deliverables (`.tgz`, `.zip`, `.exe`), debugging end-user CLI onboarding
  or installer UI freezes, or preparing a new version before GitHub publication.
---

# Logo Crafter End-User Packaging Workflow

Distribute Logo Crafter as a **Windows x64 Method C Hybrid Thin Installer** (`Node.js >= 22.12.0` + `pnpm` + Git + Inno Setup 6 `ISCC.exe`) yielding three deliverables: `@logo-crafter/cli` tarball (`.tgz`), Restricted Agent Skill archive (`.zip`), and Inno Setup 6 installer (`.exe`).

Follow this sequence whenever modifying packaging behavior, building a local `final-candidate` under `.out/release/v<ver>/`, or preparing a new version for end users:

1. **Pre-Flight & Host Safety Check**
   - Confirm a Windows x64 host with `Node.js >= 22.12.0`, `pnpm`, and Inno Setup 6 (`ISCC_PATH`, `where.exe ISCC.exe`, `%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe`, `%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe`, or `%ProgramFiles%\Inno Setup 6\ISCC.exe`).
   - Protect any existing developer credentials/ledger under `<UserHome>\AppData\Local\LogoCrafter\` (`resolveCanonicalStateDir` uses `os.userInfo().homedir` directly and ignores `LOCALAPPDATA`/`USERPROFILE`). Never commit credentials or secret paths into the workspace.
2. **Packaging & End-User UX Changes (when editing code, installer, or docs)**
   - Consult [Architecture & Invariants](./references/architecture-and-invariants.md) before changing [packages/cli/package.json](../../../packages/cli/package.json), [scripts/build-release.mjs](../../../scripts/build-release.mjs), [scripts/build-installer.mjs](../../../scripts/build-installer.mjs), [scripts/verify-release.mjs](../../../scripts/verify-release.mjs), [scripts/installer/logo-crafter.iss](../../../scripts/installer/logo-crafter.iss), [skills/logo-crafter/scripts/check-tool.mjs](../../../skills/logo-crafter/scripts/check-tool.mjs), or CLI onboarding (`paths.ts`, `credentials.ts`, `setup`).
   - Keep `PrepareToInstall` non-blocking (`CreateOutputMarqueeProgressPage` + `ShellExecuteExW` + `WaitForSingleObject` + Win32 `PeekMessageW` loop + `CancelButtonClick` `taskkill.exe`) and fail-closed before `[Files]`/`[Registry]`.
   - Keep versions synchronized across the workspace (`publish-github-release.mjs` `versionFiles` plus any active release docs/tests mentioning the current version); preserve historical `v0.1.0` / `TASK-006` records unchanged.
3. **Verify, Build & Seal Artifacts**
   - Consult [Build, Verification & Sandbox Playbook](./references/build-verify-and-sandbox.md) for exact commands, isolated E2E test env vars, PowerShell 5.1 UTF-8 no-BOM rules, and `.exe` sandbox smoke testing.
   - Standard local `final-candidate` sequence in `.out/release/v<ver>/`:
     1. Run `pnpm typecheck:cli`, `pnpm poc:typecheck`, `pnpm build:cli`, and `pnpm test` (`test:cli:e2e` isolates `LOGO_CRAFTER_CREDENTIALS_FILE` when host credentials exist).
     2. Run `pnpm release:licenses` (`node scripts/audit-licenses.mjs --json`) and `pnpm release:build` (`node scripts/build-release.mjs --json`).
     3. Build installer and sync manifest: `node scripts/build-installer.mjs --json`, then `node scripts/build-release.mjs --sync-installer --json`.
     4. Run `pnpm test:release` against canonical `.tgz` and `.zip` (`LOGOCRAFTER_TEST_CANONICAL_CLI_TGZ`, `LOGOCRAFTER_TEST_CANONICAL_SKILL_ZIP`), plus clean consumer audit (`node scripts/audit-licenses.mjs --consumer-dir <dir> --out <licenses/consumer-dependencies-windows.json> --json`).
     5. Write UTF-8 **no-BOM** outcomes JSON, run `node scripts/build-release.mjs --finalize <outcomes.json> --json`, run `node scripts/verify-release.mjs --final --json` (`ok: true`, `releaseReady: true`), and finish with `pnpm check:secrets`.
4. **End-User Sandbox Verification (whenever `.iss`, CLI onboarding, or `.tgz` layout changes)**
   - Snapshot host `HKCU\Environment\Path`, `HKCU\Software\LogoCrafter`, Uninstall keys, and `%USERPROFILE%\.{agents,gemini,claude}\skills\logo-crafter` before installing `.exe` into a temp folder; verify offline fail-closed abort, async install logs, `logocrafter --version --json`, `node check-tool.mjs --mode local --json`, global skill copies, and clean uninstall restoring host state.
5. **Release Hand-Off**
   - Never run `git push`, `git tag`, `npm publish`, or `gh release create` without explicit user authorization.
   - For the final commit, tag, and GitHub Release upload, hand off to [logo-crafter-release](../logo-crafter-release/SKILL.md) (`node scripts/publish-github-release.mjs --plan ...` then `--yes`). Note that `publish-github-release.mjs` runs `--mode stage-build` verification inside `.out/github-release/<tag>/<commit>/` and uploads 4 public assets (`exe`, `tgz`, `zip`, `SHA256SUMS.txt`).
