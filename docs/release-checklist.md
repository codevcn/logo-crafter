# Release Readiness Checklist (`v0.1.0`, `TASK-006`)

> **Release State:** **APPROVED (`R4-TASK006`, `14/14 PASS`) — Release Ready / Not Published** (`published: false`). Do **not** run `npm publish` or `git push` without separate explicit Product Owner authorization.

---

## 1. Pre-Release Baseline & Legal Gates

- [ ] `TASK-005` baseline locked cleanly (`R3-TASK005` `APPROVED`, `10`-file `skills/logo-crafter/`, `13`-command public contract in `docs/cli-contract.md`).
- [ ] Immutable baseline SHA-256 checks pass (`pnpm-lock.yaml` `57,018` B + 4 historical Phase 0 / live artifacts).
- [ ] Root `LICENSE` (`MIT`, `Copyright (c) 2026 Logo Crafter Contributors`) matches `packages/cli/LICENSE` and Skill ZIP `LICENSE` byte-for-byte.
- [ ] Root `THIRD-PARTY-NOTICES.md` matches `packages/cli/THIRD-PARTY-NOTICES.md` and Skill ZIP `THIRD-PARTY-NOTICES.md` byte-for-byte, distinguishing:
  - First-party `MIT` code,
  - Directly bundled `Noto Sans` (`OFL-1.1` + `OFL.txt`, exact hashes),
  - Zero-dependency Skill archive (`0` npm runtime deps), and
  - Externally installed npm runtime deps including `@img/sharp-*` / `libvips` (`Apache-2.0 AND LGPL-3.0-or-later` / `LGPL-3.0-or-later`) and `@neplex/vectorizer-*` (`MIT`).
- [ ] Dual-OS dependency license audits (`production-dependencies-windows.json` and `production-dependencies-linux.json`, plus clean consumer audits) pass with `0` unresolved copyleft conflicts or missing notices (`pnpm release:licenses`).

---

## 2. Deterministic Build & Archive Verification (`0` Stale Artifacts)

- [ ] `packages/cli/package.json` `"files"` explicitly allowlists `["dist", "assets/fonts", "README.md", "LICENSE", "THIRD-PARTY-NOTICES.md"]`.
- [ ] Run clean build + deterministic pack: `pnpm release:build` (builds `logo-crafter-cli-0.1.0.tgz`, `logo-crafter-skill-0.1.0.zip`, `release-manifest.json`, and `SHA256SUMS.txt` into `.out/release/v0.1.0/`).
- [ ] Re-run `pnpm release:build` and confirm identical SHA-256 digests on `.tgz` and `.zip` on the same toolchain (`node scripts/verify-release.mjs --stage-build --json` verifies intermediate build staging).
- [ ] Run Dual-OS clean installs (`npm ci --offline`) against the **canonical `.tgz` & `.zip` bytes** on both Windows 11 and Linux, capture normalized cross-OS comparison, finalize `release-manifest.json` (`node scripts/build-release.mjs --finalize <outcomes.json>`), and run strict `pnpm release:verify` (`ok: true`, `releaseReady: true`, exact `9/9` `SHA256SUMS.txt` entries, direct `E4` `sha512` SRI & consumer-lockfile binding, single-interpretation ustar/raw-ZIP LFH-vs-CD parsing, `cliEntries === 109`, `skillEntries === 13`, `published: false`, zero forbidden files, symlinks, or install hooks).
- [ ] Run `pnpm check:secrets` (`0` findings across main repo, clean workspaces, release outputs, and extracted archives).

---

## 3. Dual-OS Clean Installation & Interoperability Verification (Windows 11 + WSL2 Linux)

- [ ] Isolated `npm install -g --prefix <temp>` succeeds on Windows 11 and WSL2 Linux without mutating user-global npm config.
- [ ] Isolated local `npm install --prefix <temp>` and cache-backed `npm ci --offline` reinstall + `npm uninstall` succeed cleanly on both OSes.
- [ ] Windows `logocrafter.cmd` shim & POSIX symlink/shebang execute offline cleanly (`--version --json`, `capabilities --json`, `doctor --json`, all `13` commands).
- [ ] Installed `brand-kit` resolves bundled `NotoSans` fonts from `node_modules/@logo-crafter/cli/assets/fonts/` and outputs valid 2-page A4 Vietnamese PDF (`22` default / `21` `--no-zip`), ZIP, ICO, SVG, and verified `brand-kit.json` hashes with `0` HTTP calls.
- [ ] Standalone extracted Skill (`logo-crafter/`) discovers installed CLI via `PATH` (both global prefix and `node_modules/.bin`), `--cli-path`, and `LOGOCRAFTER_CLI_BIN`, fails closed (`CLI_NOT_FOUND`) after uninstall, and drives local workflows cleanly.
- [ ] Full Dual-OS offline suite passes: `pnpm install --frozen-lockfile`, `pnpm poc:fixtures`, `pnpm poc:typecheck`, `pnpm typecheck:cli`, `pnpm build:cli`, `pnpm test`, `pnpm test:release`, `pnpm release:licenses`, `pnpm release:build`, `pnpm release:verify`, `pnpm check:secrets`.

---

## 4. Cross-Agent Matrix & Authorization Boundaries

- [ ] Structural (`H1`) and installation-layout (`H2`) verified for Antigravity, Codex CLI, Claude Code, and Gemini CLI.
- [ ] Available host checks (`Antigravity`, `Codex CLI`) executed offline without mutating user-global Skill directories or sending external LLM prompts; absent hosts (`Claude Code`, `Gemini CLI`) explicitly documented `UNVERIFIED` / `HOST_NOT_INSTALLED`.
- [ ] `0` Cloudflare live inference calls, `0` `doctor --check-auth` calls, `0` `git push`, and `0` `npm publish` executed during release verification.
- [ ] Public registry release (`npm publish`) remains blocked until explicit Product Owner authorization and public npm package scope verification.
