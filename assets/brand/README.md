# Logo Crafter — Brand Kit

> AI Agent-first, Free-first Brand Kits

## Directory Layout

- `logos/` — Transparent master PNG (`logo-transparent.png`), light/dark surface variants (`logo-light.png`, `logo-dark.png`), static vector SVG (`logo.svg`), and 1024px app icon (`icon-1024.png`).
- `favicons/` — Multi-size `favicon.ico` (16/32/48), PNG favicons (16, 32, 48), opaque `apple-touch-icon.png` (180x180), PWA PNGs (192x192, 512x512), and `site.webmanifest` (`purpose: "any"`).
- `social/` — `avatar-400x400.png`, Open Graph card (`og-1200x630.png`), and social banner (`banner-1500x500.png`).
- `tokens/` — `brand-colors.json` and `brand-colors.css` (`--logo-color-01`..., `--logo-background-light`, `--logo-background-dark`).
- `brand-guide.pdf` — Two-page A4 printable Brand Identity Guide (Noto Sans Regular/Bold).
- `brand-kit.json` — Machine-readable Brand Kit manifest with roles, dimensions, byte sizes, and SHA-256 digests.

## Web Favicon Snippet

> Deployment note: copy the files inside `favicons/` into your web server's public root directory (e.g., `public/`), or adjust the `href` paths below to match your asset base path or deployment URL.

```html
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
```
