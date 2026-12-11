# Brand & Logo Design Brief (Approval Template)

> Use this template before invoking any Cloudflare inference command (`generate` or `edit`), or before modifying existing project files (`--overwrite` / workspace edits).

## 1. Brand & Context Summary
- **Brand / Project Name:** `<name>` (Brand Kit `name`: `<= 80` Unicode codepoints / `<= 256` UTF-8 bytes)
- **Tagline (optional):** `<tagline>` (`<= 160` Unicode codepoints / `<= 512` UTF-8 bytes)
- **Task ID (`^[a-z0-9][a-z0-9_-]{1,47}$`):** `<stable-task-id>`
- **Primary Use Cases:** `<e.g. Web app favicon, README hero mark, full Brand Kit>`

## 2. Visual Direction
- **Logo Type:** `<Symbol | Abstract mark | Lettermark | Wordmark | Emblem | Combination>`
- **Style & Complexity:** `<e.g. Minimalist geometric, flat vector look, Simple detail>`
- **Brand Idea & Visual Form:** `<one specific brand trait, expressed through a silhouette and a meaningful detail or opening>`
- **Color Palette (`Named Color + #HEX`):**
  - Primary ink: `<e.g. Deep Spruce (#183D35)>`
  - Optional additional color: `<name, hex, and the design or brand purpose it serves>`
  - Target Light / Dark Surfaces: `#FFFFFF` / `#0C0C0B`
- **Generation Backdrop Strategy:** `<e.g. Flat uniform pure white (#FFFFFF) for clean edge flood-fill remove-bg>`
- **Visual Check Before Export:** `<what the viewer should recognize in one ink at the smallest intended size>`
- **Draft Prompt Preview (if AI inference needed):**
  `<Concise positive-phrased prompt — zero secrets, PII, or raw repository code>`

## 3. Execution & Quota Approval Plan (From `--dry-run`)
- **Action Scope:** `<e.g. Round 1 concept generation + optional Round 2 single-reference edit OR Local-only export>`
- **Command Mode:** `<generate | edit | local-only>`
- **Resolution & Concept Count:** `<e.g. generate 1024x1024 count=3 -> zero-padded concept-01..03.png; edit produces 1 PNG per run>`
- **Approved Reference Images (for `edit`, if any):** `<list exact user-approved PNG/JPEG/WebP paths or "None">`
- **Exact Planned Output Targets:** `<e.g. ./brand-staging/round-1/ (dir) and ./brand-staging/round-2/refined.png>`
- **Estimated Usage per Request (from CLI `--dry-run`):** `<value> Neurons`
- **Maximum Batch Usage (this command):** `<value> Neurons`
- **Maximum Cumulative Scope (if refinements pre-authorized):** `<max N requests <= 9/task; maximum cumulative estimated <= TOTAL Neurons>`
- **Notice:** *Local estimate · Not billing or provider-reported usage.*

## 4. Workspace Safety & Overwrite Confirmation
- **Target Project Integration Files (if any):** `<list exact files or "None — isolated staging directory only">`
- **Existing Files Requiring `--overwrite`:** `<list exact files or "None">`
- **Authorization Required Before Proceeding:**
  - [ ] Approved AI inference scope & maximum estimated Neuron budget (if AI commands used)
  - [ ] Approved isolated export vs targeted project file edits / `--overwrite`
