# FLUX.2 Prompt Engineering Reference (`flux-2-klein-4b`)

Use this guide before constructing any prompt for `logocrafter generate` or `logocrafter edit`.

- **Model:** `@cf/black-forest-labs/flux-2-klein-4b` (via Cloudflare Workers AI)
- **Max Prompt Payload:** `8,192` UTF-8 bytes (`--prompt` or UTF-8 `--prompt-file`)
- **Output Dimensions:** `256..1920` px (`width * height <= 3,686,400` pixels), default `1024x1024`
- **Generation Concepts:** `generate` supports `--count 1..3`. `edit` accepts `1..4` input references via `--input` and always produces **1 output** per run (`edit` does **not** support `--count`).

## 1. Anatomy of an Effective Logo Prompt

Lead with the brand idea and how the form communicates it. Translate the idea into a short, concrete English description ordered from the silhouette to the backdrop:

1. **Subject & Composition:** Specify one dominant form and one feature that makes it relevant to the brand. For a mapping tool, describe `"a compact north-pointing arrowhead with one wide, stepped opening cut into its base like a survey contour line"`.
2. **Style & Medium Anchor:** Describe how the agreed style should appear. A flat mark can use clean edges, deliberate gaps, and solid fills. A hand-drawn mark can use a controlled line rhythm. Name the traits the model can render in place of generic adjectives.
3. **Explicit Color Binding (`Named Color + #HEX`):** For an open brief, bind one ink to the entire silhouette with a phrase like `"one solid dark spruce ink (#183D35) across the mark"`. Assign an optional accent to a specific feature when it clarifies the design or the user requests it. Honor intentional multicolor palettes and expressive styles. Treat hex values as color guidance and verify the pixels if color fidelity matters.
4. **Uniform Isolated Single-Color Backdrop:** Request an unbroken flat solid background contrasting clearly with every foreground color (`"isolated cleanly in the center with generous breathing margin on a uniform flat pure white (#FFFFFF) background"`).
5. **Positive Phrasing Only:** Describe what **should** appear cleanly (`"sharp flat color regions, full mark enclosed comfortably inside the square frame"`). Avoid negative instruction lists (`"no text, no mockup, no shadow, no gradient"`), which diffusion models often misread as attention triggers for those exact unwanted words.

Example for a precision mapping tool:

> Flat geometric symbol for a precision cartography tool. A single compact arrowhead points north. One wide stepped white opening cuts into its base like a survey contour line. Bold, balanced silhouette in solid dark spruce ink (#183D35), centered with generous margin on uniform pure white.

Before previewing cost, read the prompt as a picture. Check that each named element contributes to the same idea. A compass ring, mountain range, and standalone star each introduce a new shape for the eye to resolve.

## 2. Background Engineering for Downstream Local CLI Tools

Because `logocrafter remove-bg` and `logocrafter brand-kit` rely on **deterministic edge flood-fill** seeded from image borders/corners:
- Always specify a **flat, uniform, single-color backdrop** (`"uniform flat pure white (#FFFFFF) background"` or `"uniform flat matte slate (#0C0C0B) background"` when designing specifically for light/white ink logos). Note that actual edge removal quality depends on the generated raster's corner/edge uniformity and may require adjusting `--tolerance` / `--feather-rings`.
- Never ask for radial vignettes, textured paper backgrounds, diagonal gradients, pedestals, stationery mockups, T-shirts, or glowing aura halos behind the logo. Those pollute corner pixels and break clean flood-fill transparency extraction.
- Keep `12%–20%` blank padding around the artwork inside the prompt (`"centered with wide uniform empty margin around the entire mark"`) so nothing touches the canvas edge.
- If the mark has crisp light interiors (for example white eyes or white rings enclosed inside dark shapes), default `remove-bg` (`--clear-pockets` off) preserves interior whites automatically. Only enable `--clear-pockets` intentionally if enclosed negative holes should turn transparent.

## 3. Multi-Concept Exploration (`generate`) vs Refinement (`edit`)

### Initial Exploration (`generate`)
- For variations of one direction, use the same concise prompt at `1024x1024` with `--count 2` or `--count 3` within the approved budget. To explore different ideas, write a separate prompt for each silhouette or visual metaphor, preview each command, and account for the combined cost under the same task ID and round cap.
- Use `--seed <uint32>` when the user wants reproducible starting seeds (`seed + i` advances per concept), or omit `--seed` for natural exploration.
- Write multi-sentence prompts to a UTF-8 file (`--prompt-file`) to avoid shell quoting surprises across Windows and Linux shells, and run `--dry-run --json` on that exact same prompt before live execution.

### Targeted Visual Editing (`edit`)
- Pass **strictly user-approved raster reference images (`png`, `jpeg`, `webp`)** via `--input` (either generated concepts the user chose/authorized or approved project rasters — never transmit unauthorized private images). Single-concept `generate` folders contain zero-padded `concept-01.png`, `concept-02.png`, etc.
- Because FLUX reference inputs are strictly capped at `<= 512x512` (`<= 262,144` px, `<= 8 MiB` per file / `<= 32 MiB` combined total), include **`--auto-resize-ref`** whenever supplying a `1024x1024` (or `<= 4096x4096`, `<= 16,000,000` px) raster PNG as reference — note the source byte limit remains strictly `<= 8 MiB` per file and `<= 32 MiB` combined even with `--auto-resize-ref`.
- Run `edit --dry-run --json` first to verify batch usage remains within approved cumulative Neuron budget (`edit` produces `1` PNG and never accepts `--count`).
- Describe **exact preserved parts** AND **exact requested delta** in positive terms:
  - Example: `"Keep the north-pointing arrow's exact outer silhouette, solid spruce ink, and uniform white backdrop. Widen the interior contour opening to read as a single crisp step at small sizes."`
- Choose one change based on the visible issue. For a busy mark, specify which form should stay and what open space should surround it. If the primary silhouette misses the concept, choose a new prompt rather than repeatedly editing the same image.
- Treat multi-reference blending (`2..4` `--input` paths) carefully (`R15`): FLUX may favor one reference disproportionately, so single-reference iterative edits are preferred for predictable refinements.

## 4. Typography & Exact Wordmark Rules

- For a symbol-only prompt, describe the brand's purpose and the artwork without quoting the brand name. Supply only the requested initials for a lettermark, and reserve the full name for a wordmark or lockup that calls for that lettering.
- If a logo includes a brand name verbatim, keep it short (1 word or 1–2 crisp initials) and expect possible spelling mistakes (`R05`).
- Whenever exact typography is non-negotiable, propose generating an **isolated symbol / monogram** with zero embedded text, then evaluate the mark visually and rely on `brand-kit --name "..." --tagline "..."` for deterministic `Noto Sans` social banners (`og-1200x630.png`, `banner-1500x500.png`) and PDF guide layout (`brand-guide.pdf`).

## 5. Prompt Security Guardrails (`R14`, `R59`)

Never copy raw files, API keys, `.env` entries, internal hostnames, private comments, customer PII, or proprietary source code from the target project into `--prompt` or `--prompt-file`. Only send sanitized conceptual design descriptions (brand purpose, aesthetic direction, hex palette, symbol idea).
