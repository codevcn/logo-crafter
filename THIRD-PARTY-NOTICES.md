# Third-Party Notices & Attribution (`Logo Crafter v0.1.0`)

This document distinguishes between:
1. **First-party code** (`@logo-crafter/cli` and `skills/logo-crafter/`),
2. **Assets directly redistributed inside the CLI tarball** (`Noto Sans` `OFL-1.1` font files + `OFL.txt`),
3. **Standalone AI Skill distribution** (`0` bundled third-party npm packages), and
4. **Externally installed npm dependencies & OS-specific native binary packages** resolved separately by `npm`/`pnpm` on the consumer host (**not** bundled directly inside `logo-crafter-cli-0.1.0.tgz` or `logo-crafter-skill-0.1.0.zip`).

> *Scope note:* This notice reflects a technical dependency and license-file audit across Windows (`win32-x64`) and Linux (`linux-x64`) production dependency trees as of `v0.1.0`, not formal legal advice.

---

## 1. First-Party Software (`MIT`)

- **Components:** `@logo-crafter/cli` (`logocrafter`) and `skills/logo-crafter/`
- **Copyright:** `Copyright (c) 2026 Logo Crafter Contributors`
- **License:** `MIT` (see `LICENSE`)
- **Clean-Room Upstream Reference (`Nutlope/logocreator`):** Architecture and prompt-engineering concepts were studied from `Nutlope/logocreator` (`commit e617c5d722c8fc8dd088c6aea8c763adfa90db1a`, which carried no `LICENSE` file). All Logo Crafter source code, prompts, templates, and documentation were authored independently from scratch with zero copied upstream source code, prompts, or font/media files (see `docs/upstream-analysis.md`).

---

## 2. Directly Bundled Font Assets (`SIL Open Font License 1.1`)

Included directly in `logo-crafter-cli-0.1.0.tgz` under `assets/fonts/` (and embedded into deterministic Brand Kit PDF guides / glyph SVG paths):

- **Font Package:** `Noto Sans` hinted TTF (`notofonts/latin-greek-cyrillic` tag `NotoSans-v2.015`, https://github.com/notofonts/latin-greek-cyrillic/releases/tag/NotoSans-v2.015)
- **Copyright Notice (from bundled `OFL.txt`):** `Copyright 2022 The Noto Project Authors (https://github.com/notofonts/latin-greek-cyrillic)`
- **Reserved Font Names:** None declared after the copyright statement in bundled `NotoSans-v2.015/OFL.txt`.
- **Files Shipped Directly Alongside Full `OFL.txt`:**
  - `assets/fonts/NotoSans-Regular.ttf` (`621,572` B | SHA-256 `478c558ea716033cd60c03438f628dfa75694dcf6b5f6d505a2f05fd2b4f3823`)
  - `assets/fonts/NotoSans-Bold.ttf` (`631,484` B | SHA-256 `1df075a380fc7cb898acf64c1f7b3b4dd780de3caa860178bf929de35817a913`)
  - `assets/fonts/OFL.txt` (`4,396` B | SHA-256 `cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a`)
- **OFL-1.1 Redistribution Terms:** May be freely bundled and redistributed with `@logo-crafter/cli` provided `OFL.txt` and copyright statements remain intact and fonts are not sold by themselves.

---

## 3. Standalone AI Skill Archive (`skills/logo-crafter/`)

- **`logo-crafter-skill-0.1.0.zip`** ships only `MIT`-licensed first-party Markdown workflows, integration templates, documentation (`README.md`, `LICENSE`, `THIRD-PARTY-NOTICES.md`), and the zero-dependency Node.js helper `logo-crafter/scripts/check-tool.mjs` (`node >= 22.12.0` built-ins only).
- **Bundled third-party npm packages:** `0`. It interacts with `logocrafter` solely as an external subprocess.

---

## 4. Externally Installed Runtime Dependencies (`@logo-crafter/cli`)

When installing `logo-crafter-cli-0.1.0.tgz` with `npm`/`pnpm`, the package manager installs the following runtime dependencies separately according to target OS/CPU.

### 4.1 Native Optional Packages & LGPL-3.0-or-Later Components

Prebuilt native packages are **NOT** bundled into `logo-crafter-cli-0.1.0.tgz` or `logo-crafter-skill-0.1.0.zip`; they are fetched/installed separately by npm:

| Package | Version | SPDX License Expression | Platform | Copyright / Provenance & Redistribution Boundary |
|---|---|---|---|---|
| `@img/sharp-win32-x64` | `0.35.6` | `Apache-2.0 AND LGPL-3.0-or-later` | Windows x64 (`optional`) | Copyright `2013` Lovell Fuller & contributors (`https://github.com/lovell/sharp`). Prebuilt sharp wrapper (`Apache-2.0`) plus dynamically bundled native `libvips` C libraries (including `vips`, `glib`, `pango`, `fribidi`, `librsvg`, `libheif`, `libexif`, `proxy-libintl` under `LGPL-3.0-or-later`, plus permissive `Apache-2.0`/`MIT`/`BSD`/`zlib`/`FTL` libraries per package `README.md` / `versions.json`). |
| `@img/sharp-linux-x64` | `0.35.6` | `Apache-2.0` | Linux x64 glibc (`optional`) | Copyright `2013` Lovell Fuller & contributors (`https://github.com/lovell/sharp`, `LICENSE` included). Pairs with `@img/sharp-libvips-linux-x64`. |
| `@img/sharp-libvips-linux-x64` | `1.3.5` | `LGPL-3.0-or-later` | Linux x64 glibc (`optional`) | Prebuilt `libvips` (`8.18.8`) + native libraries (`https://github.com/lovell/sharp-libvips`); third-party license table and `LGPLv3` notice hosted in upstream `README.md` and `versions.json`. |
| `@neplex/vectorizer-win32-x64-msvc` | `0.1.0` | `MIT` | Windows x64 (`optional`) | Copyright `Neplex Technologies` (`Twilight <hello@twlite.dev>`, `https://github.com/neplextech/vectorizer`). Platform binary sibling of `@neplex/vectorizer` (`LICENSE` shipped in parent package `@neplex/vectorizer`). |
| `@neplex/vectorizer-linux-x64-gnu` | `0.1.0` | `MIT` | Linux x64 gnu (`optional`) | Copyright `Neplex Technologies` (`Twilight <hello@twlite.dev>`, `https://github.com/neplextech/vectorizer`). Platform binary sibling of `@neplex/vectorizer` (`LICENSE` shipped in parent package `@neplex/vectorizer`). |

> **Important Redistribution Boundary:** Because Logo Crafter distributes `@logo-crafter/cli` without bundling native `.node`/`.dll`/`.so` binary dependencies inside its tarball, end-user installations resolve `sharp`/`libvips` and `@neplex/vectorizer` directly from npm. Should any future release directly bundle native `LGPL-3.0-or-later` binaries into standalone archives or installers, separate LGPL compliance verification (corresponding source availability, dynamic relinking/library replacement obligations, and full bundled copyright notices) would be required before release.

### 4.2 Direct & Transitive Pure-JS Runtime Dependencies (Verified Windows & Linux Trees)

*(Excludes `potrace` `GPL-2.0`, intentionally omitted during Phase 0 vetting. `jszip` is used strictly under its `MIT` option from `MIT OR GPL-3.0-or-later`.)*

| Package | Version(s) | Relation | SPDX License | Upstream & Notice / Copyright Holder |
|---|---|---|---|---|
| `sharp` | `0.35.6` | Direct | `Apache-2.0` | `https://github.com/lovell/sharp` — Copyright Lovell Fuller (`LICENSE`) |
| `commander` | `15.1.0`, `14.0.3` | Direct / Transitive (`@neplex/vectorizer`) | `MIT` | `https://github.com/tj/commander.js` — Copyright `(c)` 2011 TJ Holowaychuk (`LICENSE`) |
| `zod` | `4.6.7` | Direct | `MIT` | `https://github.com/colinhacks/zod` — Copyright `(c)` 2025 Colin McDonnell (`LICENSE`) |
| `imagetracerjs` | `1.2.6` | Direct | `Unlicense` | `https://github.com/jankovicsandras/imagetracerjs` — András Jankovics (`LICENSE`, public-domain dedication) |
| `@neplex/vectorizer` | `0.1.0` | Direct | `MIT` | `https://github.com/neplextech/vectorizer` — Copyright Neplex Technologies (`LICENSE`) |
| `saxes` | `6.0.0` | Direct | `ISC` | `https://github.com/lddubeau/saxes` — Louis-Dominique Dubeau (SPDX `ISC` in `package.json`; upstream npm tarball omits standalone `LICENSE` file) |
| `jszip` | `3.10.2` | Direct | `(MIT OR GPL-3.0-or-later)` -> **`MIT` elected** | `https://github.com/Stuk/jszip` — Copyright `(c)` 2009–2016 Stuart Knightley, David Duponchel, Franz Buchinger, António Afonso (`LICENSE.markdown`) |
| `pdf-lib` | `1.17.1` | Direct | `MIT` | `https://github.com/Hopding/pdf-lib` — Copyright `(c)` 2019 Andrew Dillon (`LICENSE.md`) |
| `@pdf-lib/fontkit` | `1.1.1` | Direct | `MIT` | `https://github.com/Hopding/fontkit` (fork of `foliojs/fontkit`) — Andrew Dillon (`MIT` in `package.json`; upstream npm tarball omits standalone `LICENSE` file) |
| `@img/colour` | `1.1.0` | Transitive | `MIT` | `https://github.com/lovell/colour` — Copyright `(c)` 2012 Heather Arthur (`LICENSE.md`) |
| `@pdf-lib/standard-fonts` | `1.0.0` | Transitive | `MIT` | `https://github.com/Hopding/standard-fonts` — Copyright `(c)` 2018 Andrew Dillon (`LICENSE.md`) |
| `@pdf-lib/upng` | `1.0.1` | Transitive | `MIT` | `https://github.com/Hopding/upng` — Copyright `(c)` 2017 Photopea (`LICENSE`) |
| `detect-libc` | `2.1.2` | Transitive | `Apache-2.0` | `https://github.com/lovell/detect-libc` — Lovell Fuller (`LICENSE`) |
| `semver` | `7.8.6` | Transitive | `ISC` | `https://github.com/npm/node-semver` — Copyright `(c)` Isaac Z. Schlueter & Contributors (`LICENSE`) |
| `picocolors` | `1.1.1` | Transitive | `ISC` | `https://github.com/alexeyraspopov/picocolors` — Copyright `(c)` 2021–2024 Oleksii Raspopov et al. (`LICENSE`) |
| `pako` | `1.0.11` | Transitive | `(MIT AND Zlib)` | `https://github.com/nodeca/pako` — Copyright `(C)` 2014–2017 Vitaly Puzrin & Andrei Tuputcyn (`LICENSE`) |
| `tslib` | `1.14.1` | Transitive | `0BSD` | `https://github.com/Microsoft/tslib` — Copyright `(c)` Microsoft Corporation (`LICENSE.txt`) |
| `xmlchars` | `2.2.0` | Transitive | `MIT` | `https://github.com/lddubeau/xmlchars` — Copyright Louis-Dominique Dubeau & contributors (`LICENSE`) |
| `inherits` | `2.0.4` | Transitive | `ISC` | `https://github.com/isaacs/inherits` — Copyright `(c)` Isaac Z. Schlueter (`LICENSE`) |
| `isarray` | `1.0.0` | Transitive | `MIT` | `https://github.com/juliangruber/isarray` — Copyright `(c)` 2013 Julian Gruber (`README.md` License section) |
| `core-util-is` | `1.0.3` | Transitive | `MIT` | `https://github.com/isaacs/core-util-is` — Copyright Node.js contributors (`LICENSE`) |
| `immediate` | `3.0.6` | Transitive | `MIT` | `https://github.com/calvinmetcalf/immediate` — Copyright `(c)` 2012 Barnesandnoble.com, llc et al. (`LICENSE.txt`) |
| `lie` | `3.3.0` | Transitive | `MIT` | `https://github.com/calvinmetcalf/lie` — Copyright `(c)` 2014–2018 Calvin Metcalf, Jordan Harband (`license.md`) |
| `process-nextick-args` | `2.0.1` | Transitive | `MIT` | `https://github.com/calvinmetcalf/process-nextick-args` — Copyright `(c)` 2015 Calvin Metcalf (`license.md`) |
| `readable-stream` | `2.3.8` | Transitive | `MIT` | `https://github.com/nodejs/readable-stream` — Copyright Node.js contributors (`LICENSE`) |
| `safe-buffer` | `5.1.2` | Transitive | `MIT` | `https://github.com/feross/safe-buffer` — Copyright `(c)` Feross Aboukhadijeh (`LICENSE`) |
| `setimmediate` | `1.0.5` | Transitive | `MIT` | `https://github.com/YuzuJS/setImmediate` — Copyright `(c)` 2012 Barnesandnoble.com, llc et al. (`LICENSE.txt`) |
| `string_decoder` | `1.1.1` | Transitive | `MIT` | `https://github.com/nodejs/string_decoder` — Copyright Node.js contributors (`LICENSE`) |
| `util-deprecate` | `1.0.2` | Transitive | `MIT` | `https://github.com/TooTallNate/util-deprecate` — Copyright `(c)` 2014 Nathan Rajlich (`LICENSE`) |

---

## 5. External AI Model & Platform Terms (User-Authorized Inference Only)

- **Model:** `@cf/black-forest-labs/flux-2-klein-4b` (Black Forest Labs FLUX.2 [klein] 4B — weights licensed under `Apache-2.0`), accessed strictly at user request via user's own Cloudflare Workers AI API token and account ID. Logo Crafter neither bundles model weights nor provisions Cloudflare accounts or billing.
