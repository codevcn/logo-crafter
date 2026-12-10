import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

export const DEFAULT_FIXTURES_DIR = path.resolve(import.meta.dirname);

export const EXPECTED_FIXTURE_FILES = [
  "sample-flat-logo.png",
  "sample-noisy-logo.jpg",
  "sample-transparent.png",
  "sample-badge-384.png",
  "sample-low-contrast.png",
] as const;

async function svgToPng(
  svg: string,
  outPath: string,
  width: number,
  height: number,
): Promise<void> {
  await sharp(Buffer.from(svg, "utf8"))
    .resize(width, height)
    .png()
    .toFile(outPath);
}

export async function generateFixtures(outDir = DEFAULT_FIXTURES_DIR): Promise<void> {
  fs.mkdirSync(outDir, { recursive: true });

  // 1. Flat white background with blue geometric ring ("O" with white counter inside) + teal triangle
  const flatLogoSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <rect width="512" height="512" fill="#FFFFFF"/>
    <circle cx="200" cy="256" r="105" fill="#2563EB"/>
    <circle cx="200" cy="256" r="52" fill="#FFFFFF"/>
    <polygon points="330,150 430,350 280,350" fill="#14B8A6"/>
  </svg>`;
  await svgToPng(flatLogoSvg, path.join(outDir, "sample-flat-logo.png"), 512, 512);

  // 2. JPEG-compressed logo on warm off-white backdrop with enclosed counter pockets
  const noisyLogoSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <rect width="512" height="512" fill="#FAF9F6"/>
    <polygon points="256,70 410,160 410,330 256,420 102,330 102,160" fill="#1E293B"/>
    <polygon points="256,125 358,185 358,305 256,365 154,305 154,185" fill="#FAF9F6"/>
    <circle cx="256" cy="245" r="56" fill="#F97316"/>
  </svg>`;
  await sharp(Buffer.from(noisyLogoSvg, "utf8"))
    .resize(512, 512)
    .jpeg({ quality: 82 })
    .toFile(path.join(outDir, "sample-noisy-logo.jpg"));

  // 3. Pre-transparent RGBA logo (dark ink on transparent surround)
  const transparentSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <rect x="96" y="96" width="320" height="320" rx="64" fill="#111827"/>
    <path d="M190 310 L256 170 L322 310 Z" fill="#38BDF8"/>
  </svg>`;
  await svgToPng(transparentSvg, path.join(outDir, "sample-transparent.png"), 512, 512);

  // 4. Secondary 384x384 reference mark for CF-05 multi-reference test
  const badgeSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 384 384">
    <rect width="384" height="384" fill="#FFFFFF"/>
    <rect x="72" y="72" width="240" height="240" rx="48" fill="#0F766E"/>
    <circle cx="192" cy="192" r="64" fill="#F59E0B"/>
  </svg>`;
  await svgToPng(badgeSvg, path.join(outDir, "sample-badge-384.png"), 384, 384);

  // 5. Low-contrast pale silver mark on white (edge case)
  const lowContrastSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <rect width="512" height="512" fill="#FFFFFF"/>
    <circle cx="256" cy="256" r="140" fill="#E5E7EB"/>
    <circle cx="256" cy="256" r="64" fill="#94A3B8"/>
  </svg>`;
  await svgToPng(lowContrastSvg, path.join(outDir, "sample-low-contrast.png"), 512, 512);
}

export async function ensureFixturesGenerated(
  outDir = DEFAULT_FIXTURES_DIR,
): Promise<boolean> {
  const missing = EXPECTED_FIXTURE_FILES.some(
    (name) => !fs.existsSync(path.join(outDir, name)),
  );
  if (!missing) return false;
  await generateFixtures(outDir);
  return true;
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isEntrypoint) {
  generateFixtures(DEFAULT_FIXTURES_DIR)
    .then(() => {
      console.log("Generated PoC fixtures in", DEFAULT_FIXTURES_DIR);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
