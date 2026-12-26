---
name: logo-crafter-release
description: Prepare and publish a stable GitHub Release for this Logo Crafter project using its release script. Use for planning, publishing, or resuming a GitHub Release for the Windows installer, CLI tarball, and Agent Skill ZIP.
---

# Logo Crafter GitHub Release

Use [the project release script](../../../scripts/publish-github-release.mjs) from the repository root. It targets the GitHub repository at `origin` and its default branch. The Windows build uses Node.js 22.12+, pnpm, Git, authenticated GitHub CLI with write access, and Inno Setup 6 (`ISCC_PATH` can locate the compiler).

1. Review `git status`, the relevant diffs, and the changes since the latest release tag. Review the index too, since files already staged are included. Pass each intended unstaged or new file with a separate `--stage <file>` option. Resolve unselected changes in the release checkout before publishing so the build uses the exact tagged commit.
2. Draft a Conventional Commit with `type(scope): subject`. Use `feat` for a compatible feature and `fix` for a compatible bug fix. Mark an incompatible change with `!` or a `BREAKING CHANGE:` footer. The script computes the stable SemVer bump from the new message and commits since the last remote tag. An explicit `--bump patch|minor|major` can select a larger bump. The current Windows installer uses a numeric `MAJOR.MINOR.PATCH` version.
3. Preview with `node scripts/publish-github-release.mjs --plan --stage README.md --message "docs: update usage"`, using the files and message for the current release. Check the target, version, staged and planned paths, and version updates. An explicit request to publish authorizes the following command for the requested scope.
4. Run the reviewed command with `--yes` in place of `--plan`. The script stages the listed changes, commits, builds and verifies the Windows assets, then pushes the branch and annotated tag atomically. Follow the console through upload to the temporary GitHub draft, SHA-256 verification and automatic publication. A successful run confirms the published release URL.
5. Report the published URL, version, commit and verification result. If the script reports an interrupted release commit, correct the cause and use `node scripts/publish-github-release.mjs --resume vX.Y.Z --yes` at that clean commit. The script reuses verified local assets and uploads missing attachments. Investigate any conflicting tag, draft or asset before retrying. If a terminated process left `.out/github-release/publish.lock`, verify that the recorded PID has exited before removing the stale lock.

For a human-run release, run `node scripts/publish-github-release.mjs` from a terminal. Review the changed file list, enter the commit message when prompted and type the exact tag to confirm staging and publication. Automatic staging uses the full working-tree content of each listed file, including any unstaged changes to a partly staged file. `--plan` is read-only and `--resume` uses the recorded commit.
