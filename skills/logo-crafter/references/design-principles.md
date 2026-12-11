# Logo Design Principles (Clean-Room Reference)

Use this reference when shaping a visual direction before writing prompts or selecting refinement steps. Keep recommendations adaptable to the user's product rather than forcing one generic style across every brand.

## 1. Local-First Decision Rule

Before generating anything new with AI:
1. Check whether the user already provided an acceptable logo as a **master raster (`png`, `jpeg`, `webp`)** or **restricted static SVG (`svg`)**.
2. Inspect metadata first (`inspect --json`, `0` Neurons; supports raster `<= 16 MiB` / `<= 16,000,000` px and static SVG `<= 4 MiB`). Note that downstream local processing/export commands (`remove-bg`, `resize`, `palette`, `vectorize`, `favicon`, `brand-kit`) accept **raster inputs ONLY (`png`, `jpeg`, `webp`)** — do not pass `.svg` files directly to those commands (request or export a raster PNG master first if local processing or Brand Kit packaging is needed).
3. Reserve AI inference (`generate`, `edit`) strictly for creating new raster logo concepts or visually editing an existing user-approved raster.

## 2. Logo Archetypes (Creative Taxonomy, Not Rigid Limits)

| Type | Best Suited For | Strength | Risk with AI Diffusion Models |
|---|---|---|---|
| **Symbol / Pictorial Mark** | Apps, developer tools, consumer brands wanting an iconic mark | Scales cleanly to 16px favicons & app icons | Adding unrequested text if prompt is vague |
| **Abstract Mark** | Tech platforms, SaaS, finance, modular tools | Geometric clarity, memorable silhouette, high dark/light adaptability | Over-complex overlapping shards if detail is unconstrained |
| **Lettermark / Monogram** | Multi-word brands, tools with strong 1–2 initials | Bold recognition inside square avatars & favicons | Thin serif flourishes breaking at 32px or unreadable overlapping ligatures |
| **Abstract Emblem / Badge** | Security tools, communities, clubs, heritage themes | Self-contained shape that sits stably on diverse backgrounds | Dense borders losing legibility below 48px |
| **Wordmark** | Established typographic brands focused on brand name alone | Direct brand name recognition | **High spelling risk in FLUX**; inspect visually letter-by-letter |
| **Combination Mark** | Landing heroes, lockups combining icon + name | Can pair left/top icon with horizontal/stacked text | Wordmark spelling defects; if `--icon-only` is used later, icon & text must stay cleanly separated |

## 3. Aesthetic Styles & Detail Levels

Build the form around one recognizable idea before choosing a finish:

1. **Choose a brand-specific idea.** Name one trait to communicate, then describe it as a visible relationship. For a precision mapping tool, a notch in a north-pointing arrow can double as a contour line. An arrow, mountain, grid, and compass would compete for the same job.
2. **Give the mark a hierarchy.** Set one dominant silhouette. Use proportion, rhythm, or negative space for a secondary detail that belongs to the same form. Ask what the detail contributes and simplify when it repeats the idea or competes with the outline.
3. **Use color to support the form.** For an open brief, start with one ink and a contrasting backdrop. If a second color has a role, specify which region it clarifies. A prescribed palette, heritage emblem, playful mascot, or gradient identity can call for more color and detail. Choose where the eye lands first and give it a clear lead.

Choose **one cohesive style** and **one appropriate detail level** based on where the logo will live:

- **Common Styles:**
  - *Geometric Minimalist:* Clean mathematical primitives, balanced grids, durable across UI sizes.
  - *Modern Flat Vector:* Crisp solid color fills, clear edges, works best with deterministic SVG tracing (`vectorize`).
  - *Monoline / Line-Art:* Consistent stroke weight; keep strokes bold enough so 16px/32px favicons do not vanish.
  - *Soft Rounded / Friendly:* Smooth corner radii, warm proportions suitable for consumer or education apps.
  - *Technical / Modular:* Structured cuts, isometric or grid-aligned facets fitting developer/cloud tooling.
  - *Emblem / Stamp:* Shield, crest, or circular enclosure with clear internal contrast.
  - *Organic / Natural:* Flowing silhouette arcs (leaf, wave, flame) kept to smooth contours.
  - *Editorial Monogram:* High-contrast letterforms; inspect closely before vectorizing.

- **Detail Levels:**
  - **Simple (recommended default for icons & favicons):** A few clear forms with deliberate gaps and a bold silhouette. Start in one ink so the shape carries the idea through vectorization and resizing.
  - **Moderate:** Balanced inner cuts or 2-layer accents while keeping distinct silhouettes at 48px+.
  - **Intricate:** Multi-element emblems meant for large hero placements; avoid unless the user specifically asks, as fine filigree turns muddy at small icon sizes and inflates SVG path counts.

## 4. Scalability, Silhouette & Contrast Checklist

Review the actual image, including a small preview, before choosing one to refine or export:

1. **Silhouette and brand fit:** In a one-ink view, check that the cutouts and outline still communicate the brand idea. Preserve negative space in the preview. Grayscale alone can hide a mark's reliance on color to separate adjacent shapes.
2. **Small-size legibility:** Inspect at the smallest intended use, including 24–32 px for an app icon and 16 px for a favicon. Compare concepts with equivalent visible mark size so excess canvas margin does not decide the result. Look for collapsed gaps, fused shapes, and disappearing strokes. For a combination mark, review the icon at favicon size and the complete lockup at the size where it will actually appear. Keep clear space between icon and text for `favicon --icon-only` or render a separate icon.
3. **Finish and contrast:** Check edges and lettering at full size. Look for stray shading, outlines, duplicated details, unplanned hues, and weak contrast on the intended surfaces. When planning background removal or tracing, verify that the actual backdrop is uniform and clearly separated from the ink.
4. **Decision:** Select a concept that carries the idea and survives its intended use. When the idea works but the finish needs attention, name one repair and preserve the strong form. If a clean concept still looks generic for the brand, choose a different visual metaphor. When the identity depends on fragile details or color alone, rethink the form and keep the failed concept in staging. Present open decisions as draft work.

For light and dark surfaces, check the same mark on both backgrounds when the identity needs both variants. `brand-kit` recolors dark neutral ink toward light neutral, preserves chromatic brand colors, and warns if at least 15% of foreground pixels lack contrast on the selected dark backdrop.

## 5. AI Typography & CLI Composition Reality

- **AI Lettering Risk (`R05`):** `@cf/black-forest-labs/flux-2-klein-4b` can misspell words, duplicate letters, or warp font strokes. For brands requiring exact spelling:
  1. Recommend generating a pure **symbol / abstract mark / 1–2 letter monogram** first.
  2. If the user explicitly requests embedded text in AI generation, inspect every generated PNG carefully for exact spelling, letter spacing, and alignment before accepting.
- **What `logocrafter brand-kit` Does vs Does Not Do:**
  - `brand-kit` deterministically renders `--name` and `--tagline` using bundled **Noto Sans** (`OFL-1.1`, Regular & Bold, ASCII and Vietnamese NFC/NFD) onto **social assets (`social/og-1200x630.png`, `social/banner-1500x500.png`)** and **`brand-guide.pdf`**.
  - The CLI does **not** perform deterministic wordmark typesetting onto `logo.svg`, `logo-transparent.png`, `logo-light.png`, or `logo-dark.png` (`logos/` variants trace/recolor the input artwork itself), and `vectorize` rejects `<text>` elements in its restricted static SVG profile. Do not promise otherwise, and never build a separate typography engine inside Skill scripts.
