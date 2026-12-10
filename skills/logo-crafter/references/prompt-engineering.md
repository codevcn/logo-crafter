# FLUX.2 Prompt Engineering Reference (`flux-2-klein-4b`)

Use this guide before constructing any prompt for `logocrafter generate` or `logocrafter edit`.

- **Model:** `@cf/black-forest-labs/flux-2-klein-4b` (via Cloudflare Workers AI)
- **Max Prompt Payload:** `8,192` UTF-8 bytes (`--prompt` or UTF-8 `--prompt-file`)
- **Output Dimensions:** `256..1920` px (`width * height <= 3,686,400` pixels), default `1024x1024`
- **Generation Concepts:** `generate` supports `--count 1..3`. `edit` accepts `1..4` input references via `--input` and always produces **1 output** per run (`edit` does **not** support `--count`).

## 1. Anatomy of an Effective Logo Prompt

Compose concise, concrete English descriptions (~35–85 words) ordered from primary structure to background:

1. **Subject & Composition:** Name the concrete geometric silhouette or symbol and spatial arrangement (`"Centered flat geometric logo mark of a stylized origami fox head facing forward with symmetrical triangular facets"`).
2. **Style & Medium Anchor:** Anchor cleanly in flat graphic design rather than 3D photography (`"minimalist vector-style graphic emblem, crisp clean edges, solid uniform flat fills, bold balanced proportions"`).
3. **Explicit Color Binding (`Named Color + #HEX`):** Pair human color names with hex codes for hue steering (`"using deep navy blue (#0F2A56) for the outer shell and vibrant teal (#0D9488) for the inner ear accents"` — remember FLUX treats `#HEX` as soft color guidance rather than guaranteed exact pixel reproduction). Limit to `2–4` harmonious colors so local `palette` and `vectorize` stay sharp.
4. **Uniform Isolated Single-Color Backdrop:** Request an unbroken flat solid background contrasting clearly with every foreground color (`"isolated cleanly in the center with generous breathing margin on a uniform flat pure white (#FFFFFF) background"`).
5. **Positive Phrasing Only:** Describe what **should** appear cleanly (`"sharp flat color regions, full mark enclosed comfortably inside the square frame"`). Avoid negative instruction lists (`"no text, no mockup, no shadow, no gradient"`), which diffusion models often misread as attention triggers for those exact unwanted words.

## 2. Background Engineering for Downstream Local CLI Tools

Because `logocrafter remove-bg` and `logocrafter brand-kit` rely on **deterministic edge flood-fill** seeded from image borders/corners:
- Always specify a **flat, uniform, single-color backdrop** (`"uniform flat pure white (#FFFFFF) background"` or `"uniform flat matte slate (#0C0C0B) background"` when designing specifically for light/white ink logos). Note that actual edge removal quality depends on the generated raster's corner/edge uniformity and may require adjusting `--tolerance` / `--feather-rings`.
- Never ask for radial vignettes, textured paper backgrounds, diagonal gradients, pedestals, stationery mockups, T-shirts, or glowing aura halos behind the logo. Those pollute corner pixels and break clean flood-fill transparency extraction.
- Keep `12%–20%` blank padding around the artwork inside the prompt (`"centered with wide uniform empty margin around the entire mark"`) so nothing touches the canvas edge.
- If the mark has crisp light interiors (for example white eyes or white rings enclosed inside dark shapes), default `remove-bg` (`--clear-pockets` off) preserves interior whites automatically. Only enable `--clear-pockets` intentionally if enclosed negative holes should turn transparent.

## 3. Multi-Concept Exploration (`generate`) vs Refinement (`edit`)

### Initial Exploration (`generate`)
- Prefer a concise core visual direction at `1024x1024` with `--count 2` or `--count 3` (only within user-approved budget!).
- Use `--seed <uint32>` when the user wants reproducible starting seeds (`seed + i` advances per concept), or omit `--seed` for natural exploration.
- Write multi-sentence prompts to a UTF-8 file (`--prompt-file`) to avoid shell quoting surprises across Windows and Linux shells, and run `--dry-run --json` on that exact same prompt before live execution.

### Targeted Visual Editing (`edit`)
- Pass **strictly user-approved raster reference images (`png`, `jpeg`, `webp`)** via `--input` (either generated concepts the user chose/authorized or approved project rasters — never transmit unauthorized private images). Single-concept `generate` folders contain zero-padded `concept-01.png`, `concept-02.png`, etc.
- Because FLUX reference inputs are strictly capped at `<= 512x512` (`<= 262,144` px, `<= 8 MiB` per file / `<= 32 MiB` combined total), include **`--auto-resize-ref`** whenever supplying a `1024x1024` (or `<= 4096x4096`, `<= 16,000,000` px) raster PNG as reference — note the source byte limit remains strictly `<= 8 MiB` per file and `<= 32 MiB` combined even with `--auto-resize-ref`.
- Run `edit --dry-run --json` first to verify batch usage remains within approved cumulative Neuron budget (`edit` produces `1` PNG and never accepts `--count`).
- Describe **exact preserved parts** AND **exact requested delta** in positive terms:
  - Example: `"Refine this minimalist fox emblem while keeping the exact forward-facing geometric silhouette, symmetrical outer outline, and solid pure white (#FFFFFF) background; shift the ear accent from orange to crisp emerald teal (#10B981) and slightly widen the inner eye cutouts for clarity at small sizes."`
- Treat multi-reference blending (`2..4` `--input` paths) carefully (`R15`): FLUX may favor one reference disproportionately, so single-reference iterative edits are preferred for predictable refinements.

## 4. Typography & Exact Wordmark Rules

- If a logo includes a brand name verbatim, keep it short (1 word or 1–2 crisp initials) and expect possible spelling mistakes (`R05`).
- Whenever exact typography is non-negotiable, propose generating an **isolated symbol / monogram** with zero embedded text, then evaluate the mark visually and rely on `brand-kit --name "..." --tagline "..."` for deterministic `Noto Sans` social banners (`og-1200x630.png`, `banner-1500x500.png`) and PDF guide layout (`brand-guide.pdf`).

## 5. Prompt Security Guardrails (`R14`, `R59`)

Never copy raw files, API keys, `.env` entries, internal hostnames, private comments, customer PII, or proprietary source code from the target project into `--prompt` or `--prompt-file`. Only send sanitized conceptual design descriptions (brand purpose, aesthetic direction, hex palette, symbol idea).
