import crypto from "node:crypto";
import { formatPaletteCss } from "../image/palette/extract-palette.js";
import { CLI_VERSION } from "../schemas/constants.js";
import type { InkPolarity, PaletteColorEntry, VectorizeEngine } from "../schemas/contracts.js";
import type { DarkVariantMetadata } from "./dark-variant.js";

export interface BrandKitArtifactRecord {
  role: string;
  path: string;
  mediaType: string;
  width?: number;
  height?: number;
  byteSize: number;
  sha256: string;
}

export interface StagedArtifactInput {
  role: string;
  relativePath: string;
  mediaType: string;
  width?: number;
  height?: number;
  content: Buffer;
}

export interface BrandKitManifestBuildParams {
  brandName?: string;
  tagline?: string;
  sourceFormat: string;
  sourceWidth: number;
  sourceHeight: number;
  sourceSha256: string;
  transparentInkPolarity: InkPolarity;
  lightBg: string;
  darkBg: string;
  darkVariant: DarkVariantMetadata;
  engine: VectorizeEngine;
  paletteMaxColors: number;
  vectorizeMaxColors: number;
  tracedWidth: number;
  tracedHeight: number;
  iconOnly: boolean;
  iconRegionMode: string;
  paletteColors: readonly PaletteColorEntry[];
  warnings: readonly string[];
  hasZipArchive: boolean;
}

export function buildBrandColorTokens(params: {
  paletteColors: readonly PaletteColorEntry[];
  lightBg: string;
  darkBg: string;
}): {
  tokensJsonBuffer: Buffer;
  tokensCssBuffer: Buffer;
} {
  const jsonDoc = {
    schemaVersion: 1,
    colorSpace: "srgb",
    colors: params.paletteColors,
    surfaces: {
      lightBackground: params.lightBg,
      darkBackground: params.darkBg,
    },
  };
  const tokensJsonBuffer = Buffer.from(JSON.stringify(jsonDoc, null, 2) + "\n", "utf8");

  const baseCss = formatPaletteCss(params.paletteColors);
  const surfaceRules = [
    `  --logo-background-light: ${params.lightBg};`,
    `  --logo-background-dark: ${params.darkBg};`,
    `}`,
  ].join("\n");

  // Inject surface tokens cleanly inside the `:root { ... }` block emitted by formatPaletteCss()
  const cssWithSurfaces = baseCss.replace(/\}\s*$/, `${surfaceRules}\n`);
  const tokensCssBuffer = Buffer.from(cssWithSurfaces, "utf8");

  return { tokensJsonBuffer, tokensCssBuffer };
}

export function buildBrandKitReadme(params: BrandKitManifestBuildParams): Buffer {
  const title = params.brandName ? `${params.brandName} — Brand Kit` : "Brand Kit";
  const lines = [
    `# ${title}`,
    "",
    params.tagline ? `> ${params.tagline}` : "Generated deterministically by Logo Crafter (`logocrafter brand-kit`).",
    "",
    "## Directory Layout",
    "",
    "- `logos/` — Transparent master PNG (`logo-transparent.png`), light/dark surface variants (`logo-light.png`, `logo-dark.png`), static vector SVG (`logo.svg`), and 1024px app icon (`icon-1024.png`).",
    "- `favicons/` — Multi-size `favicon.ico` (16/32/48), PNG favicons (16, 32, 48), opaque `apple-touch-icon.png` (180x180), PWA PNGs (192x192, 512x512), and `site.webmanifest` (`purpose: \"any\"`).",
    "- `social/` — `avatar-400x400.png`, Open Graph card (`og-1200x630.png`), and social banner (`banner-1500x500.png`).",
    "- `tokens/` — `brand-colors.json` and `brand-colors.css` (`--logo-color-01`..., `--logo-background-light`, `--logo-background-dark`).",
    "- `brand-guide.pdf` — Two-page A4 printable Brand Identity Guide (Noto Sans Regular/Bold).",
    "- `brand-kit.json` — Machine-readable Brand Kit manifest with roles, dimensions, byte sizes, and SHA-256 digests.",
    ...(params.hasZipArchive
      ? ["- `brand-kit.zip` — Distributable ZIP archive containing the 21 Brand Kit files (excluding the archive itself)."]
      : []),
    "",
    "## Web Favicon Snippet",
    "",
    "> Deployment note: copy the files inside `favicons/` into your web server's public root directory (e.g., `public/`), or adjust the `href` paths below to match your asset base path or deployment URL.",
    "",
    "```html",
    '<link rel="icon" href="/favicon.ico" sizes="any">',
    '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
    '<link rel="manifest" href="/site.webmanifest">',
    "```",
    "",
  ];
  return Buffer.from(lines.join("\n"), "utf8");
}

/**
 * Build deterministic `brand-kit.json` manifest (`D09`).
 * Intentionally excludes `brand-kit.json` itself and `brand-kit.zip` to prevent circular hashes;
 * those two digests are emitted by the CLI success envelope after serialization.
 */
export function buildBrandKitManifestBuffer(
  params: BrandKitManifestBuildParams,
  artifactsForManifest: readonly StagedArtifactInput[],
): Buffer {
  const seenRoles = new Set<string>();
  const seenPaths = new Set<string>();

  const records: BrandKitArtifactRecord[] = [...artifactsForManifest]
    .sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0))
    .map((item) => {
      if (seenRoles.has(item.role)) {
        throw new Error(`Duplicate manifest role: ${item.role}`);
      }
      if (seenPaths.has(item.relativePath)) {
        throw new Error(`Duplicate manifest path: ${item.relativePath}`);
      }
      seenRoles.add(item.role);
      seenPaths.add(item.relativePath);
      return {
        role: item.role,
        path: item.relativePath,
        mediaType: item.mediaType,
        ...(item.width !== undefined && item.height !== undefined
          ? { width: item.width, height: item.height }
          : {}),
        byteSize: item.content.byteLength,
        sha256: crypto.createHash("sha256").update(item.content).digest("hex"),
      };
    });

  const manifestDoc = {
    schemaVersion: 1,
    generator: {
      name: "logo-crafter",
      version: CLI_VERSION,
    },
    brand: {
      ...(params.brandName !== undefined ? { name: params.brandName } : {}),
      ...(params.tagline !== undefined ? { tagline: params.tagline } : {}),
    },
    source: {
      format: params.sourceFormat,
      width: params.sourceWidth,
      height: params.sourceHeight,
      sha256: params.sourceSha256,
      inkPolarity: params.transparentInkPolarity,
    },
    appearance: {
      lightBackground: params.lightBg,
      darkBackground: params.darkBg,
      darkVariant: params.darkVariant,
    },
    iconExtraction: {
      enabled: params.iconOnly,
      mode: params.iconRegionMode,
    },
    vectorization: {
      engine: params.engine,
      maxColors: params.vectorizeMaxColors,
      sourceDimensions: { width: params.sourceWidth, height: params.sourceHeight },
      tracedDimensions: { width: params.tracedWidth, height: params.tracedHeight },
    },
    typography: {
      family: "Noto Sans",
      weights: [400, 700],
      license: "OFL-1.1",
    },
    artifacts: records,
    warnings: [...params.warnings],
  };

  return Buffer.from(JSON.stringify(manifestDoc, null, 2) + "\n", "utf8");
}
