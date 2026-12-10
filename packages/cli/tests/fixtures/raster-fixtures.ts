import sharp from "sharp";

export async function createSolidRaster(
  width: number,
  height: number,
  format: "png" | "jpeg" | "webp",
  color: { r: number; g: number; b: number; alpha?: number } = { r: 30, g: 120, b: 220, alpha: 1 },
): Promise<Buffer> {
  const img = sharp({
    create: {
      width,
      height,
      channels: 4,
      background: {
        r: color.r,
        g: color.g,
        b: color.b,
        alpha: color.alpha ?? 1,
      },
    },
  });
  if (format === "png") return img.png().toBuffer();
  if (format === "jpeg") return img.removeAlpha().jpeg({ quality: 90 }).toBuffer();
  return img.webp({ quality: 90 }).toBuffer();
}

export async function createAnimatedWebp(width = 64, height = 64): Promise<Buffer> {
  // Two visually distinct frames so libwebp does not deduplicate frames into a static image.
  const totalHeight = height * 2;
  const frameBytes = width * height * 4;
  const raw = Buffer.alloc(width * totalHeight * 4);
  raw.fill(255, 0, frameBytes);
  for (let i = frameBytes; i < raw.length; i += 4) {
    raw[i] = 10;
    raw[i + 1] = 50;
    raw[i + 2] = 200;
    raw[i + 3] = 255;
  }
  return sharp(raw, {
    raw: { width, height: totalHeight, channels: 4, pageHeight: height },
  })
    .webp({ loop: 0, delay: [100, 100] })
    .toBuffer();
}

export async function renderStaticSvgToPng(
  svg: string,
  width: number,
  height: number,
): Promise<Buffer> {
  return sharp(Buffer.from(svg, "utf8")).resize(width, height).png().toBuffer();
}

export async function createFlatWhiteLogoPng(width = 512, height = 512): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <rect width="512" height="512" fill="#FFFFFF"/>
    <circle cx="200" cy="256" r="105" fill="#2563EB"/>
    <circle cx="200" cy="256" r="52" fill="#FFFFFF"/>
    <polygon points="330,150 430,350 280,350" fill="#14B8A6"/>
  </svg>`;
  return renderStaticSvgToPng(svg, width, height);
}

export async function createTransparentHoleLogoPng(width = 512, height = 512): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <path fill="#1848B8" fill-rule="evenodd" d="M256 96 A160 160 0 1 1 255.9 96 Z M256 176 A80 80 0 1 0 256.1 176 Z"/>
    <rect x="360" y="340" width="84" height="84" rx="12" fill="#FF00FF"/>
  </svg>`;
  return renderStaticSvgToPng(svg, width, height);
}

export async function createWhiteInteriorArtLogoPng(width = 256, height = 256): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
    <rect width="256" height="256" fill="#0F172A"/>
    <circle cx="128" cy="128" r="76" fill="#3B82F6"/>
    <circle cx="128" cy="128" r="34" fill="#FFFFFF"/>
  </svg>`;
  return renderStaticSvgToPng(svg, width, height);
}

export async function createThinStrokeLogoPng(width = 512, height = 512): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <circle cx="256" cy="256" r="190" fill="none" stroke="#1848B8" stroke-width="16"/>
    <polygon points="256,96 392,336 120,336" fill="none" stroke="#0F766E" stroke-width="14" stroke-linejoin="round"/>
    <line x1="168" y1="296" x2="344" y2="296" stroke="#111827" stroke-width="12" stroke-linecap="round"/>
  </svg>`;
  return renderStaticSvgToPng(svg, width, height);
}

export async function createNoisyJpegLogo(width = 512, height = 512): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <rect width="512" height="512" fill="#FAF9F6"/>
    <polygon points="256,70 410,160 410,330 256,420 102,330 102,160" fill="#1E293B"/>
    <polygon points="256,125 358,185 358,305 256,365 154,305 154,185" fill="#FAF9F6"/>
    <circle cx="256" cy="245" r="56" fill="#F97316"/>
  </svg>`;
  return sharp(Buffer.from(svg, "utf8"))
    .resize(width, height)
    .jpeg({ quality: 82 })
    .toBuffer();
}

export async function measureVectorFidelity(
  sourcePng: Buffer,
  svg: string,
  width: number,
  height: number,
): Promise<{ silhouetteIoU: number; meanAbsRgbErrorNormalized: number }> {
  const srcRaw = await sharp(sourcePng).resize(width, height).ensureAlpha().raw().toBuffer();
  const vecRaw = await sharp(Buffer.from(svg, "utf8"))
    .resize(width, height)
    .ensureAlpha()
    .raw()
    .toBuffer();

  const totalPixels = width * height;
  let intersection = 0;
  let union = 0;
  let rgbDiffSum = 0;

  for (let p = 0; p < totalPixels; p++) {
    const i = p * 4;
    const sFg = (srcRaw[i + 3] ?? 0) >= 128;
    const vFg = (vecRaw[i + 3] ?? 0) >= 128;
    if (sFg || vFg) union++;
    if (sFg && vFg) {
      intersection++;
      rgbDiffSum +=
        Math.abs(srcRaw[i]! - vecRaw[i]!) +
        Math.abs(srcRaw[i + 1]! - vecRaw[i + 1]!) +
        Math.abs(srcRaw[i + 2]! - vecRaw[i + 2]!);
    }
  }

  const silhouetteIoU = union === 0 ? 0 : Number((intersection / union).toFixed(4));
  const meanChannelErr = intersection === 0 ? 255 : rgbDiffSum / (3 * intersection);
  return {
    silhouetteIoU,
    meanAbsRgbErrorNormalized: Number((meanChannelErr / 255).toFixed(4)),
  };
}

export async function createDarkMonochromeLogoPng(width = 256, height = 256): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
    <rect width="256" height="256" fill="#FFFFFF"/>
    <circle cx="128" cy="128" r="82" fill="#111111"/>
  </svg>`;
  return renderStaticSvgToPng(svg, width, height);
}

export async function createLightMonochromeLogoPng(width = 256, height = 256): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
    <circle cx="128" cy="128" r="76" fill="#F5F5F5"/>
  </svg>`;
  return renderStaticSvgToPng(svg, width, height);
}

export async function createDarkWithAccentLogoPng(width = 256, height = 256): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
    <rect width="256" height="256" fill="#FFFFFF"/>
    <circle cx="116" cy="128" r="78" fill="#121212"/>
    <rect x="192" y="108" width="40" height="40" rx="6" fill="#FF5500"/>
  </svg>`;
  return renderStaticSvgToPng(svg, width, height);
}

export async function createMulticolorLowContrastLogoPng(width = 256, height = 256): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
    <rect width="256" height="256" fill="#FFFFFF"/>
    <rect x="44" y="56" width="84" height="144" fill="#0E1E40"/>
    <rect x="128" y="56" width="84" height="144" fill="#3B0A1E"/>
  </svg>`;
  return renderStaticSvgToPng(svg, width, height);
}

export async function createHorizontalLockupPng(width = 512, height = 256): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 256">
    <rect width="512" height="256" fill="#FFFFFF"/>
    <circle cx="96" cy="128" r="64" fill="#1848B8"/>
    <rect x="240" y="96" width="42" height="72" fill="#111827"/>
    <rect x="304" y="96" width="42" height="72" fill="#111827"/>
    <rect x="368" y="96" width="42" height="72" fill="#111827"/>
    <rect x="432" y="96" width="42" height="72" fill="#111827"/>
  </svg>`;
  return renderStaticSvgToPng(svg, width, height);
}

export async function createStackedLockupPng(width = 256, height = 512): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 512">
    <rect width="256" height="512" fill="#FFFFFF"/>
    <circle cx="128" cy="136" r="88" fill="#1848B8"/>
    <rect x="36" y="320" width="40" height="56" fill="#111827"/>
    <rect x="92" y="320" width="40" height="56" fill="#111827"/>
    <rect x="148" y="320" width="40" height="56" fill="#111827"/>
  </svg>`;
  return renderStaticSvgToPng(svg, width, height);
}

export async function createWordmarkOnlyPng(width = 512, height = 192): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 192">
    <rect width="512" height="192" fill="#FFFFFF"/>
    <rect x="40" y="56" width="70" height="80" fill="#111827"/>
    <rect x="145" y="56" width="70" height="80" fill="#111827"/>
    <rect x="250" y="56" width="70" height="80" fill="#111827"/>
    <rect x="355" y="56" width="70" height="80" fill="#111827"/>
  </svg>`;
  return renderStaticSvgToPng(svg, width, height);
}
