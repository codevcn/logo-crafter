import { AppError } from "../../errors/codes.js";
import {
  MAX_SVG_COORD_ABS,
  MAX_SVG_INPUT_BYTES,
  MAX_SVG_LENGTH_VALUE,
  MAX_SVG_OUTPUT_BYTES,
  MAX_SVG_TOTAL_PATH_COMMANDS,
} from "../../schemas/constants.js";
import type { InspectSvgResult } from "../../schemas/contracts.js";
import { rgbToHexUpper } from "../palette/extract-palette.js";
import { parseSvgStreamBounded } from "./parse-svg.js";
import {
  IDENTITY_AFFINE,
  validateElementGeometryAndAttributes,
  type AffineMatrix,
} from "./validate-geometry.js";

const ALLOWED_SVG_TAGS = new Set([
  "svg",
  "g",
  "path",
  "rect",
  "circle",
  "ellipse",
  "polygon",
  "polyline",
  "line",
  "title",
  "desc",
]);

const SHAPE_TAGS = new Set(["path", "rect", "circle", "ellipse", "polygon", "polyline", "line"]);

const COMMON_PAINT_ATTRS = new Set([
  "id",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-opacity",
  "stroke-dasharray",
  "stroke-dashoffset",
  "opacity",
  "transform",
  "clip-rule",
  "display",
  "visibility",
]);

const TAG_EXTRA_ATTRS: Record<string, ReadonlySet<string>> = {
  svg: new Set(["width", "height", "viewBox", "preserveAspectRatio", "version", "baseProfile"]),
  g: new Set(),
  path: new Set(["d", "pathLength"]),
  rect: new Set(["x", "y", "width", "height", "rx", "ry"]),
  circle: new Set(["cx", "cy", "r"]),
  ellipse: new Set(["cx", "cy", "rx", "ry"]),
  polygon: new Set(["points"]),
  polyline: new Set(["points"]),
  line: new Set(["x1", "y1", "x2", "y2"]),
  title: new Set(["id", "lang"]),
  desc: new Set(["id", "lang"]),
};

const CSS_NAMED_HEX: Record<string, string> = {
  black: "#000000",
  white: "#FFFFFF",
  red: "#FF0000",
  green: "#008000",
  blue: "#0000FF",
  yellow: "#FFFF00",
  cyan: "#00FFFF",
  magenta: "#FF00FF",
  gray: "#808080",
  grey: "#808080",
  silver: "#C0C0C0",
  maroon: "#800000",
  olive: "#808000",
  lime: "#00FF00",
  aqua: "#00FFFF",
  teal: "#008080",
  navy: "#000080",
  fuchsia: "#FF00FF",
  purple: "#800080",
  orange: "#FFA500",
};

const UNSAFE_ATTR_NAMES = new Set([
  "style",
  "href",
  "src",
  "action",
  "formaction",
  "poster",
  "background",
  "filter",
  "clip-path",
  "mask",
]);

const UNSAFE_VALUE_PATTERN =
  /url\s*\(|javascript\s*:|vbscript\s*:|data\s*:|expression\s*\(|https?:\/\/|file:\/\//i;

function parseSvgLengthPx(raw: string, attrName: string): number {
  const m = raw.match(/^\s*(\d+(?:\.\d+)?)\s*(px)?\s*$/i);
  if (!m) {
    throw new AppError(
      "INVALID_INPUT",
      `Unsupported unit or non-numeric SVG ${attrName}; relative/percent units are not supported.`,
    );
  }
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num <= 0 || num > MAX_SVG_LENGTH_VALUE) {
    throw new AppError(
      "INVALID_INPUT",
      `SVG ${attrName} must be within (0..${MAX_SVG_LENGTH_VALUE}] pixels.`,
    );
  }
  return Number(num.toFixed(4));
}

function parseSvgViewBox(raw: string): [number, number, number, number] {
  const trimmed = raw.trim();
  if (/,\s*,|^\s*,|,\s*$/.test(trimmed)) {
    throw new AppError("INVALID_INPUT", "SVG viewBox contains malformed comma separators.");
  }
  const parts = trimmed.split(/[\s,]+/).filter((s) => s.length > 0);
  if (parts.length !== 4) {
    throw new AppError("INVALID_INPUT", "SVG viewBox must consist of 4 finite numbers.");
  }
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n))) {
    throw new AppError("INVALID_INPUT", "SVG viewBox values must be finite numbers.");
  }
  const [minX, minY, w, h] = nums as [number, number, number, number];
  if (Math.abs(minX) > MAX_SVG_COORD_ABS || Math.abs(minY) > MAX_SVG_COORD_ABS) {
    throw new AppError(
      "INVALID_INPUT",
      `SVG viewBox origin must stay within [-${MAX_SVG_COORD_ABS}..${MAX_SVG_COORD_ABS}].`,
    );
  }
  if (w <= 0 || h <= 0 || w > MAX_SVG_LENGTH_VALUE || h > MAX_SVG_LENGTH_VALUE) {
    throw new AppError(
      "INVALID_INPUT",
      `SVG viewBox width and height must be within (0..${MAX_SVG_LENGTH_VALUE}].`,
    );
  }
  return [minX, minY, w, h];
}

export function normalizeSvgPaintToHex(rawValue: string, attrName: "fill" | "stroke"): string | null {
  const trimmed = rawValue.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "none" || lower === "transparent" || lower === "currentcolor") {
    return null;
  }
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    const r = trimmed[1]!;
    const g = trimmed[2]!;
    const b = trimmed[3]!;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^#[0-9a-f]{8}$/i.test(trimmed)) {
    return trimmed.slice(0, 7).toUpperCase();
  }
  const rgbMatch = trimmed.match(/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if (r <= 255 && g <= 255 && b <= 255) {
      return rgbToHexUpper(r, g, b);
    }
  }
  const namedHex = CSS_NAMED_HEX[lower];
  if (namedHex) {
    return namedHex;
  }
  if (/^[a-zA-Z]{3,24}$/.test(trimmed)) {
    return null;
  }
  throw new AppError("INVALID_INPUT", `Unsupported paint value in SVG ${attrName} attribute.`);
}

/**
 * Validate raw SVG buffer strictly against the `TASK-003` restricted static SVG profile (`D04`).
 * Rejects `DOCTYPE`/`ENTITY`, scripts, event handlers, `<style>`, `url()`, external refs,
 * `<image>` / Base64 raster embeds, animations, gradients/filters/masks, and unknown tags/attrs.
 */
export function validateAndInspectStaticSvg(
  buf: Buffer,
  maxBytes = MAX_SVG_INPUT_BYTES,
): InspectSvgResult {
  const tree = parseSvgStreamBounded(buf, maxBytes);
  const root = tree.elements[0]!;
  let pathCount = 0;
  let shapeCount = 0;
  let totalPathCommands = 0;
  const transformStack: AffineMatrix[] = [];
  const colorSet = new Set<string>();
  const colorsPreview: string[] = [];

  for (const el of tree.elements) {
    while (transformStack.length >= el.depth) {
      transformStack.pop();
    }
    const parentMatrix =
      transformStack.length > 0 ? transformStack[transformStack.length - 1]! : IDENTITY_AFFINE;

    if (!ALLOWED_SVG_TAGS.has(el.local)) {
      throw new AppError(
        "INVALID_INPUT",
        `SVG element <${el.local}> is not permitted in restricted static SVG profile.`,
      );
    }

    if (el.local === "path") pathCount++;
    if (SHAPE_TAGS.has(el.local)) shapeCount++;

    if ((el.local === "title" || el.local === "desc") && UNSAFE_VALUE_PATTERN.test(el.textContent)) {
      throw new AppError("INVALID_INPUT", "SVG text metadata contains prohibited URL or script pattern.");
    }

    const extraAllowed = TAG_EXTRA_ATTRS[el.local]!;
    for (const attr of Object.values(el.attributes)) {
      const isXmlns = attr.name === "xmlns" || attr.prefix === "xmlns";
      if (isXmlns) {
        continue;
      }

      const lowerLocal = attr.local.toLowerCase();
      const lowerFull = attr.name.toLowerCase();

      if (/^on[a-z]+$/i.test(lowerLocal) || UNSAFE_ATTR_NAMES.has(lowerLocal) || UNSAFE_ATTR_NAMES.has(lowerFull)) {
        throw new AppError(
          "INVALID_INPUT",
          `Prohibited SVG attribute '${attr.name}' rejected under static SVG profile.`,
        );
      }

      if (attr.local === "lang" && attr.prefix === "xml" && (el.local === "title" || el.local === "desc")) {
        // Safe xml:lang
      } else if (el.local === "title" || el.local === "desc") {
        if (!extraAllowed.has(attr.name) && !extraAllowed.has(attr.local)) {
          throw new AppError(
            "INVALID_INPUT",
            `Unsupported SVG attribute '${attr.name}' on <${el.local}>.`,
          );
        }
      } else {
        if (!COMMON_PAINT_ATTRS.has(attr.local) && !extraAllowed.has(attr.local)) {
          throw new AppError(
            "INVALID_INPUT",
            `Unsupported SVG attribute '${attr.name}' on <${el.local}>.`,
          );
        }
      }

      if (attr.uri && attr.uri !== "http://www.w3.org/XML/1998/namespace") {
        throw new AppError("INVALID_INPUT", "Namespaced foreign attributes are not allowed in SVG.");
      }

      if (UNSAFE_VALUE_PATTERN.test(attr.value)) {
        throw new AppError(
          "INVALID_INPUT",
          `SVG attribute '${attr.name}' contains prohibited external URL or active script value.`,
        );
      }

      if (attr.local === "fill" || attr.local === "stroke") {
        const normalizedHex = normalizeSvgPaintToHex(attr.value, attr.local);
        if (normalizedHex && !colorSet.has(normalizedHex)) {
          colorSet.add(normalizedHex);
          colorsPreview.push(normalizedHex);
        }
      }
    }

    const geom = validateElementGeometryAndAttributes(el, parentMatrix);
    transformStack.push(geom.composedMatrix);
    totalPathCommands += geom.pathCommands;
    if (totalPathCommands > MAX_SVG_TOTAL_PATH_COMMANDS) {
      throw new AppError(
        "INVALID_INPUT",
        `SVG document exceeds total bounded geometry complexity (${MAX_SVG_TOTAL_PATH_COMMANDS} segments).`,
      );
    }
  }

  const vbAttr = root.attributes.viewBox?.value;
  const widthAttr = root.attributes.width?.value;
  const heightAttr = root.attributes.height?.value;

  if ((widthAttr !== undefined && heightAttr === undefined) || (widthAttr === undefined && heightAttr !== undefined)) {
    throw new AppError("INVALID_INPUT", "SVG root must specify both width and height or omit both in favor of viewBox.");
  }

  const parsedVb = vbAttr !== undefined ? parseSvgViewBox(vbAttr) : null;
  let width: number;
  let height: number;
  let dimensionSource: "attributes" | "viewBox";
  let viewBox: [number, number, number, number];

  if (widthAttr !== undefined && heightAttr !== undefined) {
    width = parseSvgLengthPx(widthAttr, "width");
    height = parseSvgLengthPx(heightAttr, "height");
    dimensionSource = "attributes";
    viewBox = parsedVb ?? [0, 0, width, height];
  } else if (parsedVb) {
    viewBox = parsedVb;
    width = parsedVb[2];
    height = parsedVb[3];
    dimensionSource = "viewBox";
  } else {
    throw new AppError("INVALID_INPUT", "SVG root element must define a valid viewBox or positive width/height.");
  }

  const aspectRatio = Number((width / height).toFixed(4));

  return {
    format: "svg",
    width,
    height,
    viewBox,
    dimensionSource,
    byteSize: tree.byteSize,
    aspectRatio,
    pathCount,
    shapeCount,
    hasEmbeddedRaster: false,
    colorsPreview,
  };
}

/**
 * Normalize tracer-emitted root `<svg ...>` markup into our restricted static SVG profile (`D04`)
 * WITHOUT touching `<path>` geometry or transforms, then strictly validate with `saxes`.
 */
export function normalizeVectorizerSvgToRestrictedProfile(
  rawSvg: string,
  width: number,
  height: number,
): { svg: string; inspection: InspectSvgResult } {
  let svg = rawSvg
    .replace(/^<\?xml[^>]*\?>\s*/i, "")
    .replace(/<!--[\s\S]*?-->\s*/g, "")
    .trim();

  svg = svg.replace(/<svg\b[^>]*>/i, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">`);

  const buf = Buffer.from(svg, "utf8");
  if (buf.length > MAX_SVG_OUTPUT_BYTES) {
    throw new AppError(
      "INVALID_INPUT",
      `Vectorized SVG output (${buf.length} bytes) exceeds maximum limit (${MAX_SVG_OUTPUT_BYTES} bytes).`,
    );
  }
  const inspection = validateAndInspectStaticSvg(buf, MAX_SVG_OUTPUT_BYTES);
  return { svg, inspection };
}

/**
 * Deterministically map emitted `fill` / `stroke` paint attributes to the nearest color in the
 * pre-quantized `<= maxColors` palette without altering shape geometry (`d`, `transform`).
 */
export function snapSvgPaintColorsToPalette(
  svg: string,
  palette: ReadonlyArray<readonly [number, number, number]>,
): string {
  if (palette.length === 0) return svg;
  const paletteHexes = palette.map(([r, g, b]) => rgbToHexUpper(r, g, b));

  return svg.replace(/\b(fill|stroke)\s*=\s*"([^"]+)"/gi, (full, attr: string, rawVal: string) => {
    const trimmed = rawVal.trim();
    const lower = trimmed.toLowerCase();
    if (lower === "none" || lower === "transparent" || lower === "currentcolor") {
      return full;
    }
    let hex: string | null = null;
    try {
      hex = normalizeSvgPaintToHex(trimmed, attr.toLowerCase() as "fill" | "stroke");
    } catch {
      return full;
    }
    if (!hex) return full;

    const r = Number.parseInt(hex.slice(1, 3), 16);
    const g = Number.parseInt(hex.slice(3, 5), 16);
    const b = Number.parseInt(hex.slice(5, 7), 16);

    let bestHex = paletteHexes[0]!;
    let bestDist = Infinity;
    for (let i = 0; i < palette.length; i++) {
      const c = palette[i]!;
      const dr = r - c[0];
      const dg = g - c[1];
      const db = b - c[2];
      const dist = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (dist < bestDist) {
        bestDist = dist;
        bestHex = paletteHexes[i]!;
      }
    }
    return `${attr.toLowerCase()}="${bestHex}"`;
  });
}
