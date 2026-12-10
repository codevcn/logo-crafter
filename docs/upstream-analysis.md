# Upstream Analysis: `Nutlope/logocreator`

## 1. Upstream Metadata

- **Repository URL:** `https://github.com/Nutlope/logocreator`
- **Inspected Branch:** `main`
- **Inspected Commit SHA:** `e617c5d722c8fc8dd088c6aea8c763adfa90db1a`
- **Clone Location (Research Only):** External scratch directory outside the `logo-crafter` repository.
- **Usage Policy:** *Upstream Reference + Independent Implementation*. No source files, prompt templates, or image/font assets from `Nutlope/logocreator` are copied verbatim into `logo-crafter`.

## 2. Upstream Architecture & Tech Stack Inventory

From `package.json`, `README.md`, `app/page.tsx`, and `app/api/*`:

- **Application Model:** Human-oriented Next.js 16.3.8 App Router + React 19 web application (`name: "logo-maker"`).
- **UI & Styling:** Tailwind CSS 3, Radix UI primitives, Lucide icons, Framer Motion.
- **Auth & Rate Limiting (Optional):** Clerk (`@clerk/nextjs`), Upstash Redis (`@upstash/redis`, `@upstash/ratelimit`), `@vercel/functions`.
- **AI Providers (`together-ai` v0.40.0 + REST):**
  - Text-free marks (`icon`, `abstract`): `black-forest-labs/FLUX.2-pro` (`guidance: 7`, `1024x1024`, `response_format: "base64"`).
  - Text-bearing marks (`icon-name`, `wordmark`, `monogram`, `emblem`): `google/flash-image-3.1` with retry on `429` and fallback to `black-forest-labs/FLUX.2-pro`.
  - Logo editing & AI merch mockups (`app/api/edit-logo/route.ts`): `black-forest-labs/FLUX.2-pro` with inline base64 data URL `image_url`.
  - Reference logo analysis (`app/api/read-reference/route.ts`): `meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP4` via Together `/v1/chat/completions`, returning `{ description, styleGuess, dominantColor, keywords }`.
- **Client-Side Persistence:** Browser `IndexedDB` (`app/lib/history-db.ts`) storing logo blobs and cached brand kits (`KIT_CAP = 8`).
- **Post-Processing & Export Libraries:** `imagetracerjs` (`^1.2.6`), `jszip` (`^3.10.1`), `jspdf` (`^4.2.1`), plus `sharp` (`^0.34.5`) and `pngjs` (`^7.0.0`) in `devDependencies` for offline showcase/knockout scripts.

## 3. Core Upstream Capabilities & Domain Logic (Independently Summarized)

### 3.1. Prompt Engineering Principles (`app/api/generate-logo/route.ts`)
1. **Named Color + Exact Hex Pairing:** Maps `#RRGGBB` to its nearest human color name via RGB Euclidean distance because diffusion/flow models adhere more reliably when a semantic color word accompanies the hex code.
2. **Concrete Part Binding:** Binds color instructions directly to physical elements of the mark (symbol, lettering, border) rather than abstract role labels.
3. **Positive Phrasing Only:** Avoids negative prohibitions (e.g., "no text"); instead, describes text-free marks affirmatively as standalone graphic symbols surrounded by open negative space.
4. **Medium Anchoring:** Explicitly separates flat 2D solid-fill vector aesthetics (Minimal, Geometric, Mascot, Hand-drawn, Luxury, Retro) from dimensional/shaded aesthetics (3D, Gradient).
5. **Uniform Backdrop Discipline:** Requests a perfectly uniform, flat single-color background free of vignettes, gradients, shadows, or textures specifically so downstream corner-seeded flood-fill background removal succeeds.
6. **Logo Type & Detail Taxonomy:** Categorizes marks into 6 structural types (`icon-name`, `icon`, `wordmark`, `monogram`, `emblem`, `abstract`), 8 visual styles (`Minimal`, `Geometric`, `Gradient`, `Mascot`, `Hand-drawn`, `Luxury`, `Retro`, `3D`), and 3 detail levels (`Minimal`, `Balanced`, `Detailed`).

### 3.2. Reference & Brand Discovery (`app/api/read-reference/route.ts`, `app/api/import-brand/route.ts`)
- **Reference Analysis:** Extracts composition, motif, style classification, dominant hex, and descriptive adjectives without transcribing brand names from reference imagery.
- **Website Brand Import:** Fetches a public URL safely (with SSRF guards blocking loopback, RFC1918, link-local, metadata, and IPv4-mapped IPv6 addresses across redirects), extracts site title, `<meta name="theme-color">`, and prioritized icon candidates (`apple-touch-icon` -> `icon` -> `/favicon.ico` -> `og:image`).

### 3.3. Deterministic Image Processing (`app/lib/brand-kit.ts`, `scripts/knockout-showcase.mjs`)
1. **Alpha-Aware Edge Flood-Fill Cutout:**
   - Skips inputs that are already predominantly transparent (`> 50%`).
   - Samples reference background color from **opaque corners only** (avoiding black-RGB poisoning from transparent corners).
   - Computes adaptive tolerance from the 95th percentile (`p95`) of border pixel color distances to absorb JPEG ringing/block noise on flat backgrounds.
   - Runs iterative stack-based 4-neighbor flood fill from image borders using typed arrays (`Uint8Array` / `Int32Array`).
   - Clears enclosed background pockets (e.g., letter counters `"o"`, `"a"`, `"b"`) and isolated JPEG specks via connected-component analysis comparing component area and mean color distance against the backdrop, while protecting large pale artwork (`> 20%` of image area).
   - Applies a two-ring soft alpha feather along the cleared boundary to eliminate background halos.
   - Measures `transparentFraction` (`> 6%`) to detect whether edge removal succeeded or whether the backdrop was gradient/textured.
2. **Ink Polarity & Adaptive Dark-Mode Reversal:**
   - Computes alpha-weighted perceptual luminance (`luma`), chroma (`monoInk`), and `darkInkFraction` on the cutout.
   - Flips near-dark ink smoothly toward white (`reverseForDark`) while preserving colored graphic accents, ensuring legibility on dark surfaces (`#0c0c0b`) and brand gradients.
3. **Combination-Mark Icon Isolation (`extractIconRegion`):**
   - Computes per-row and per-column alpha ink projections to split stacked (icon-over-text) or horizontal (icon-next-to-text) lockups across the widest interior gap, selecting the more square-proportioned leading region for square app icons/favicons; falls back to monogram initials for wide wordmarks.
4. **Dual Palette Extraction:**
   - Hue-binned, saturation-squared-weighted averaging (`extractBrandPalette`) to recover true vivid brand hues without anti-alias graying, supplemented by frequency-quantized buckets deduplicated by channel distance (`kitPalette`).

### 3.4. Vectorization & Brand Kit Export (`app/lib/svg-export.ts`, `app/lib/brand-kit.ts`, `app/lib/style-guide.ts`)
- **SVG Tracing:** Flattens the backdrop (either to uniform corner color or, for transparent cutouts, onto a high-contrast chroma key selected via `pickKeyColor`), runs `imagetracerjs` with speckle omission (`pathomit`) and `viewBox`-only responsive output (no fixed width/height), and strips paths matching the chroma key color so counters remain transparent.
- **Brand Kit Packaging:** Generates transparent/on-light/on-dark PNG variants, SVG, square app icon (`1024x1024`) + favicon (`32x32`), social avatar/OG (`1200x630`)/banner (`1500x500`), color token files (`brand-colors.css`, `brand-colors.json`), printable A4 PDF style guide (`jspdf`), README, and ZIP archive (`jszip`), plus optional AI product mockups.

## 4. Upstream-to-Logo-Crafter Mapping

| Upstream Capability | Upstream Location | Logo Crafter Destination | Strategy |
|---|---|---|---|
| Prompt engineering rules & taxonomies | `app/api/generate-logo/route.ts`, `app/components/StylePicker.tsx`, `LogoTypeSelect.tsx`, `app/lib/presets.ts` | **AI Skill (`skills/logo-crafter/references/`)** | Distilled into independent design/prompt guides for the AI Agent |
| Reference image analysis | `app/api/read-reference/route.ts` | **AI Agent Vision + Skill Workflow** | Delegated to Coding Agent's native vision; no external Vision API required |
| Website brand import (meta/icon extraction) | `app/api/import-brand/route.ts` | **AI Agent / Optional future CLI helper** | Agent already reads project codebase (`README.md`, `package.json`, CSS) directly |
| Image generation & editing API routes | `app/api/generate-logo/`, `app/api/edit-logo/` | **CLI Image Provider (`packages/cli/src/providers/cloudflare/`)** | Replaced Together AI SDK with Cloudflare Workers AI (`flux-2-klein-4b`) adapter |
| Background removal, crop, polarity, resize | `app/lib/brand-kit.ts`, `scripts/knockout-showcase.mjs` | **CLI Image Processing (`packages/cli/src/image/`)** | Independent Node.js + `sharp` raw-buffer implementation |
| Palette extraction | `app/lib/brand-kit.ts` | **CLI Image Processing (`packages/cli/src/image/palette/`)** | Independent Node.js implementation |
| Raster-to-SVG vectorization | `app/lib/svg-export.ts` | **CLI Vectorization (`packages/cli/src/image/vectorize/`)** | Evaluated in Phase 0 (`imagetracerjs` vs alternatives) in Node.js |
| Brand Kit variants, favicon, ZIP, PDF | `app/lib/brand-kit.ts`, `app/lib/style-guide.ts`, `app/hooks/use-brand-kit.ts` | **CLI Brand Kit Engine (`packages/cli/src/brand-kit/`)** | Independent Node.js pipeline (`sharp` + `jszip` + `pdf-lib`/`jspdf`) |
| Next.js, React, Tailwind, Radix UI | `app/page.tsx`, `app/components/` | **Excluded** | Replaced by Agent + CLI + Skill architecture |
| Clerk auth & Upstash Redis rate limiting | `app/components/AuthProvider.tsx`, `app/api/credits/` | **Excluded** | Local single-user tool; replaced by local quota guard |
| Browser IndexedDB storage | `app/lib/history-db.ts` | **Replaced** | Local filesystem outputs & JSON metadata/ledger |
| Together AI pricing estimator | `app/lib/pricing.ts` | **Replaced** | Cloudflare Neurons estimator & hard quota guard |
