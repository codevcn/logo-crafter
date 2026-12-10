# Project Integration Reference

Integrate approved logos, favicons, tokens, and Brand Kits only after generating artifacts into an isolated directory, inspecting outputs, verifying manifest entries, and receiving user authorization for workspace modifications.

## 1. Isolation-First Integration Sequence

1. **Generate into an Isolated Directory First:** Export `favicon` or `brand-kit` into a dedicated staging directory (for example `./brand-kit-out` or a temporary kit folder), leaving `--overwrite` disabled (`false`) by default.
2. **Drive Paths Safely from `brand-kit.json` (or `favicon --json` output):**
   - Read `brand-kit.json` (`artifacts[]`: `{ role, path, mediaType, width, height, byteSize, sha256 }`) instead of guessing arbitrary filenames or scanning random directories.
   - Verify every manifest `artifacts[].path` resolves cleanly inside the selected isolated kit directory (reject `..` traversal or unexpected symlinks/junctions), verify target copy destinations remain inside the authorized project root, and confirm expected PNG/SVG/ICO/JSON/CSS files before proposing workspace edits.
3. **Plan Minimal Targeted Edits & Obtain Approval:**
   - Show the exact destination paths, files to copy, and minimal surgical `<head>` / CSS diffs.
   - Never replace an entire `index.html`, layout component, or stylesheet blindly just to wire favicons or CSS tokens.
   - Wait for explicit user approval before modifying existing project files, deleting old brand files, or passing `--overwrite`.
   - Never hardcode or alter `basePath`, `start_url`, canonical domain URLs, or deployment paths unless confirmed from project config or user direction.

## 2. Exact CLI Artifact & Token Inventories

- **`logocrafter favicon` (8 files in `--output <dir>`):**
  - `favicon.ico` (embedded `16x16`, `32x32`, `48x48` PNGs)
  - `favicon-16x16.png`, `favicon-32x32.png`, `favicon-48x48.png`
  - `apple-touch-icon.png` (`180x180`, opaque RGB canvas)
  - `android-chrome-192x192.png`, `android-chrome-512x512.png`
  - `site.webmanifest` (`purpose: "any"`)
- **`logocrafter brand-kit` (22 files default / 21 with `--no-zip`):**
  - `logos/`: `logo-transparent.png`, `logo-light.png`, `logo-dark.png`, `logo.svg`, `icon-1024.png`
  - `favicons/`: all 8 favicon/PWA artifacts above
  - `social/`: `avatar-400x400.png`, `og-1200x630.png`, `banner-1500x500.png`
  - `tokens/`: `brand-colors.json`, `brand-colors.css` (`--logo-color-01`..`--logo-color-12`, `--logo-background-light`, `--logo-background-dark`)
  - Root: `brand-guide.pdf` (2-page A4 guide), `brand-kit.json`, `README.md`, and optional `brand-kit.zip`

Template starters live in [`../assets/web-head-snippet.html`](../assets/web-head-snippet.html) and [`../assets/tokens-usage.css`](../assets/tokens-usage.css). Adapt paths to match the project's actual public root/basePath.

## 3. Framework Integration Recipes

### Static HTML
- Copy `favicons/*` (and `social/og-1200x630.png` if sharing preview cards) to the site's served root folder.
- Insert only missing `<link>` / `<meta>` tags from `../assets/web-head-snippet.html` inside `<head>`.
- Verify `site.webmanifest` `src` paths match your public URL base (by default relative `android-chrome-192x192.png` / `android-chrome-512x512.png` when hosted at root or next to `site.webmanifest`).

### React + Vite
- Copy `favicons/*` (and optionally `logos/logo.svg`, `social/og-1200x630.png`) into Vite's public directory (typically `public/`, unless `vite.config.*` sets `publicDir` or `base`).
- Patch `index.html` minimally; if Vite sets a custom `base`, prefix asset URLs consistently or keep relative paths verified for Vite.
- Import or merge `tokens/brand-colors.css` variables into `src/index.css` / theme CSS per `../assets/tokens-usage.css`.

### Next.js (App Router or Pages Router)
- **Check Router Type First:** Inspect `app/` vs `src/app/` vs `pages/` cleanly.
- **App Router (`app/`):** Place `favicon.ico`, `apple-touch-icon.png` (as `apple-icon.png`), or copy `favicons/*` into `public/` and declare `icons` / `manifest` / `openGraph.images` inside `export const metadata: Metadata` in root `layout.tsx` (matching any configured `basePath` / `metadataBase` already present).
- **Pages Router (`pages/_document.tsx` or `_app.tsx`):** Copy assets into `public/` and update `<Head>` tags cleanly.

### Astro
- Copy `favicons/*` and public logo/OG assets into `public/`.
- Patch `<head>` inside the shared base layout (`src/layouts/Layout.astro`), respecting any configured `base` in `astro.config.*`.

### Generic Project / Repository README
- Place `logos/logo-transparent.png`, `logos/logo-light.png`, `logos/logo-dark.png`, or `logos/logo.svg` in the project's agreed docs/assets directory (`docs/assets/` or `assets/`).
- In Markdown `README.md`, prefer crisp vector/transparent marks (and optionally HTML `<picture>` `<source media="(prefers-color-scheme: dark)" ...>` with `logo-dark.png` / `logo-light.png` where Markdown renderer supports it).
- Verify all relative/public paths resolve cleanly after approved integration edits, and run existing project checks if requested.
