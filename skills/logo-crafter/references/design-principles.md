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
  - **Simple (Recommended default for icons & favicons):** 1–3 clear geometric shapes, bold silhouette, 2–3 colors, ideal for `imagetracer`/`neplex` vectorization and 16px favicons.
  - **Moderate:** Balanced inner cuts or 2-layer accents while keeping distinct silhouettes at 48px+.
  - **Intricate:** Multi-element emblems meant for large hero placements; avoid unless the user specifically asks, as fine filigree turns muddy at small icon sizes and inflates SVG path counts.

## 4. Scalability, Silhouette & Contrast Checklist

1. **Silhouette Test:** Does the mark remain unmistakable if filled with a single solid color? Strong negative space between distinct parts survives resizing far better than thin internal gradients.
2. **Minimum Size Survivability (`16x16` to `1024x1024`):**
   - Thin hairlines (`<2%` of canvas width) fade out in `favicon-16x16.png` and `favicon.ico`.
   - When the user needs a full lockup (`icon + wordmark`) **and** favicons, verify clearly separating the icon region with white space (or generating an explicit icon-only mark) so `favicon --icon-only` or standalone square resizing succeeds cleanly.
3. **Color Harmony (`60-30-10` Rule):** Anchor most of the mark in one primary hue (`~60%`) plus neutral structural balance (`~30%`) and one crisp accent (`~10%`). Keeping AI outputs to `2–5` distinct solid colors improves both `palette` extraction and `vectorize --max-colors` fidelity.
4. **Light & Dark Surface Polarity:**
   - Avoid relying on subtle near-white OR near-black shadows alone.
   - `brand-kit` deterministically preserves chromatic brand colors when building `logo-dark.png` (it recolors dark neutral ink toward light neutral on `--dark-bg` rather than blind color inversion, and warns if >= 15% foreground pixels lack contrast on `--dark-bg`). Prefer saturated chromatic accents or well-balanced contrast so marks read well on both `#FFFFFF` and `#0C0C0B`.

## 5. AI Typography & CLI Composition Reality

- **AI Lettering Risk (`R05`):** `@cf/black-forest-labs/flux-2-klein-4b` can misspell words, duplicate letters, or warp font strokes. For brands requiring exact spelling:
  1. Recommend generating a pure **symbol / abstract mark / 1–2 letter monogram** first.
  2. If the user explicitly requests embedded text in AI generation, inspect every generated PNG carefully for exact spelling, letter spacing, and alignment before accepting.
- **What `logocrafter brand-kit` Does vs Does Not Do:**
  - `brand-kit` deterministically renders `--name` and `--tagline` using bundled **Noto Sans** (`OFL-1.1`, Regular & Bold, ASCII and Vietnamese NFC/NFD) onto **social assets (`social/og-1200x630.png`, `social/banner-1500x500.png`)** and **`brand-guide.pdf`**.
  - The CLI does **not** perform deterministic wordmark typesetting onto `logo.svg`, `logo-transparent.png`, `logo-light.png`, or `logo-dark.png` (`logos/` variants trace/recolor the input artwork itself), and `vectorize` rejects `<text>` elements in its restricted static SVG profile. Do not promise otherwise, and never build a separate typography engine inside Skill scripts.
