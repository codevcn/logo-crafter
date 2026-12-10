import { AppError } from "../../errors/codes.js";
import {
  MAX_SVG_COORD_ABS,
  MAX_SVG_LENGTH_VALUE,
  MAX_SVG_PATH_COMMANDS_PER_ELEMENT,
  MAX_SVG_POINTS_PER_ELEMENT,
  MAX_SVG_STROKE_MITERLIMIT,
  MAX_SVG_STROKE_WIDTH,
  MAX_SVG_TRANSFORM_FUNCTIONS,
  MAX_SVG_TRANSFORM_LINEAR_ABS,
  MAX_SVG_TRANSFORM_TRANSLATE_ABS,
} from "../../schemas/constants.js";
import type { ParsedSvgElement } from "./parse-svg.js";

const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const PATH_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const ID_RE = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;
const LANG_RE = /^[A-Za-z0-9-]{1,35}$/;

export type AffineMatrix = readonly [number, number, number, number, number, number];
export const IDENTITY_AFFINE: AffineMatrix = [1, 0, 0, 1, 0, 0];

const PATH_CMD_ARITY: Record<string, number> = {
  M: 2,
  m: 2,
  L: 2,
  l: 2,
  T: 2,
  t: 2,
  H: 1,
  h: 1,
  V: 1,
  v: 1,
  S: 4,
  s: 4,
  Q: 4,
  q: 4,
  C: 6,
  c: 6,
  A: 7,
  a: 7,
  Z: 0,
  z: 0,
};

function parseFiniteInRange(
  raw: string,
  min: number,
  max: number,
  label: string,
): number {
  const trimmed = raw.trim();
  if (!NUMBER_RE.test(trimmed)) {
    throw new AppError("INVALID_INPUT", `Invalid numeric value for SVG ${label}.`);
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new AppError(
      "INVALID_INPUT",
      `SVG ${label} value (${num}) is outside finite bounds [${min}..${max}].`,
    );
  }
  return num;
}

function parseOptionalPxLength(
  raw: string,
  min: number,
  max: number,
  label: string,
): number {
  const m = raw.trim().match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(px)?$/i);
  if (!m) {
    throw new AppError("INVALID_INPUT", `Unsupported or invalid length in SVG ${label}.`);
  }
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new AppError(
      "INVALID_INPUT",
      `SVG ${label} length (${num}) exceeds finite bounds [${min}..${max}].`,
    );
  }
  return num;
}

function skipWs(str: string, pos: number): number {
  let i = pos;
  while (i < str.length && /[\s\r\n\t]/.test(str[i]!)) i++;
  return i;
}

function skipWsAndSingleOptionalComma(
  str: string,
  pos: number,
): { next: number; sawComma: boolean } {
  let i = skipWs(str, pos);
  if (i < str.length && str[i] === ",") {
    i = skipWs(str, i + 1);
    if (i < str.length && str[i] === ",") {
      throw new AppError("INVALID_INPUT", "Malformed repeated comma separator in SVG geometry.");
    }
    return { next: i, sawComma: true };
  }
  return { next: i, sawComma: false };
}

function readNextPathNumber(
  d: string,
  pos: number,
): { value: number; next: number } | null {
  const slice = d.slice(pos);
  const m = slice.match(PATH_NUMBER_RE);
  if (!m || m[0] === "." || m[0] === "+." || m[0] === "-.") {
    return null;
  }
  const num = Number(m[0]);
  if (!Number.isFinite(num) || Math.abs(num) > MAX_SVG_COORD_ABS) {
    throw new AppError(
      "INVALID_INPUT",
      `SVG path coordinate exceeds finite bound [-${MAX_SVG_COORD_ABS}..${MAX_SVG_COORD_ABS}].`,
    );
  }
  return { value: num, next: pos + m[0].length };
}

function assertPointInBounds(x: number, y: number): void {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    Math.abs(x) > MAX_SVG_COORD_ABS ||
    Math.abs(y) > MAX_SVG_COORD_ABS
  ) {
    throw new AppError(
      "INVALID_INPUT",
      `Accumulated SVG path coordinate exceeds finite bound [-${MAX_SVG_COORD_ABS}..${MAX_SVG_COORD_ABS}].`,
    );
  }
}

function assertScalarBound(val: number, label: string): void {
  if (!Number.isFinite(val) || Math.abs(val) > MAX_SVG_COORD_ABS) {
    throw new AppError(
      "INVALID_INPUT",
      `SVG path ${label} exceeds finite bound [-${MAX_SVG_COORD_ABS}..${MAX_SVG_COORD_ABS}].`,
    );
  }
}

/**
 * Deterministic `O(n)` SVG path `d` grammar, accumulated coordinate, and drawability validator (`A05`, `A09`, `A10`, `R34`).
 * - Rejects misplaced/trailing/duplicate commas (`M 0 0,`, `M 0 0, L 10 10`, `,,`, `M, 0 0`).
 * - Tracks accumulated `(curX, curY)` and `(subX, subY)` across relative commands against `[-65536..65536]`.
 * - Distinguishes `M`/`m`/`Z`/`z` from drawable segments and rejects moveto-only paths (`M 10 10`, `M 10 10 Z`).
 */
export function validateSvgPathData(rawD: string): {
  commandCount: number;
  drawableSegments: number;
} {
  if (rawD.length > 2 * 1024 * 1024) {
    throw new AppError("INVALID_INPUT", "Single SVG path d attribute exceeds maximum length.");
  }
  const d = rawD.trim();
  if (d.length === 0) {
    throw new AppError("INVALID_INPUT", "SVG <path> d attribute must not be empty.");
  }

  let i = 0;
  let commandCount = 0;
  let drawableSegments = 0;
  let firstCommand = true;
  let curX = 0;
  let curY = 0;
  let subX = 0;
  let subY = 0;

  while (i < d.length) {
    i = skipWs(d, i);
    if (i >= d.length) break;

    const cmd = d[i]!;
    if (!(cmd in PATH_CMD_ARITY)) {
      throw new AppError("INVALID_INPUT", `Invalid command or separator '${cmd}' in SVG <path> d data.`);
    }
    if (firstCommand && cmd !== "M" && cmd !== "m") {
      throw new AppError("INVALID_INPUT", "SVG <path> d attribute must begin with 'M' or 'm'.");
    }
    firstCommand = false;
    i++;

    const arity = PATH_CMD_ARITY[cmd]!;
    if (arity === 0) {
      commandCount++;
      if (commandCount > MAX_SVG_PATH_COMMANDS_PER_ELEMENT) {
        throw new AppError("INVALID_INPUT", "SVG <path> exceeds maximum command complexity limit.");
      }
      curX = subX;
      curY = subY;
      const wsAfterZ = skipWs(d, i);
      if (wsAfterZ < d.length && d[wsAfterZ] === ",") {
        throw new AppError("INVALID_INPUT", "Unexpected comma after 'Z' command in SVG path.");
      }
      i = wsAfterZ;
      continue;
    }

    let segmentRepeats = 0;
    for (;;) {
      const startSep = skipWsAndSingleOptionalComma(d, i);
      if (segmentRepeats === 0 && startSep.sawComma) {
        throw new AppError("INVALID_INPUT", "Unexpected comma immediately after SVG path command.");
      }
      i = startSep.next;
      if (i >= d.length) {
        if (segmentRepeats === 0) {
          throw new AppError(
            "INVALID_INPUT",
            `Truncated parameters for SVG path command '${cmd}'.`,
          );
        }
        if (startSep.sawComma) {
          throw new AppError("INVALID_INPUT", "Unexpected trailing comma in SVG <path> d data.");
        }
        break;
      }

      const peek = d[i]!;
      if (/[a-zA-Z]/.test(peek) && peek !== "e" && peek !== "E") {
        if (segmentRepeats === 0) {
          throw new AppError(
            "INVALID_INPUT",
            `Missing parameters for SVG path command '${cmd}'.`,
          );
        }
        if (startSep.sawComma) {
          throw new AppError(
            "INVALID_INPUT",
            `Unexpected comma before SVG path command '${peek}'.`,
          );
        }
        break;
      }

      const args: number[] = [];
      if (cmd === "A" || cmd === "a") {
        for (let p = 0; p < 7; p++) {
          if (p > 0) {
            i = skipWsAndSingleOptionalComma(d, i).next;
          }
          if (i >= d.length) {
            throw new AppError("INVALID_INPUT", `Truncated arc arguments in SVG path '${cmd}'.`);
          }
          if (p === 3 || p === 4) {
            const flag = d[i]!;
            if (flag !== "0" && flag !== "1") {
              throw new AppError("INVALID_INPUT", "Invalid arc flag in SVG <path> d attribute.");
            }
            args.push(Number(flag));
            i++;
          } else {
            const num = readNextPathNumber(d, i);
            if (!num) {
              throw new AppError("INVALID_INPUT", "Invalid arc numeric parameter in SVG path.");
            }
            if ((p === 0 || p === 1) && num.value < 0) {
              throw new AppError("INVALID_INPUT", "SVG arc radii must be non-negative.");
            }
            args.push(num.value);
            i = num.next;
          }
        }
      } else {
        for (let p = 0; p < arity; p++) {
          if (p > 0) {
            i = skipWsAndSingleOptionalComma(d, i).next;
          }
          const num = readNextPathNumber(d, i);
          if (!num) {
            throw new AppError(
              "INVALID_INPUT",
              `Invalid numeric argument for SVG path command '${cmd}'.`,
            );
          }
          args.push(num.value);
          i = num.next;
        }
      }

      switch (cmd) {
        case "M":
          if (segmentRepeats === 0) {
            curX = args[0]!;
            curY = args[1]!;
            subX = curX;
            subY = curY;
            assertPointInBounds(curX, curY);
          } else {
            curX = args[0]!;
            curY = args[1]!;
            assertPointInBounds(curX, curY);
            drawableSegments++;
          }
          break;
        case "m":
          if (segmentRepeats === 0) {
            curX += args[0]!;
            curY += args[1]!;
            subX = curX;
            subY = curY;
            assertPointInBounds(curX, curY);
          } else {
            curX += args[0]!;
            curY += args[1]!;
            assertPointInBounds(curX, curY);
            drawableSegments++;
          }
          break;
        case "H":
          curX = args[0]!;
          assertPointInBounds(curX, curY);
          drawableSegments++;
          break;
        case "h":
          curX += args[0]!;
          assertPointInBounds(curX, curY);
          drawableSegments++;
          break;
        case "V":
          curY = args[0]!;
          assertPointInBounds(curX, curY);
          drawableSegments++;
          break;
        case "v":
          curY += args[0]!;
          assertPointInBounds(curX, curY);
          drawableSegments++;
          break;
        case "L":
        case "T":
          curX = args[0]!;
          curY = args[1]!;
          assertPointInBounds(curX, curY);
          drawableSegments++;
          break;
        case "l":
        case "t":
          curX += args[0]!;
          curY += args[1]!;
          assertPointInBounds(curX, curY);
          drawableSegments++;
          break;
        case "C":
          assertPointInBounds(args[0]!, args[1]!);
          assertPointInBounds(args[2]!, args[3]!);
          curX = args[4]!;
          curY = args[5]!;
          assertPointInBounds(curX, curY);
          drawableSegments++;
          break;
        case "c":
          assertPointInBounds(curX + args[0]!, curY + args[1]!);
          assertPointInBounds(curX + args[2]!, curY + args[3]!);
          curX += args[4]!;
          curY += args[5]!;
          assertPointInBounds(curX, curY);
          drawableSegments++;
          break;
        case "S":
        case "Q":
          assertPointInBounds(args[0]!, args[1]!);
          curX = args[2]!;
          curY = args[3]!;
          assertPointInBounds(curX, curY);
          drawableSegments++;
          break;
        case "s":
        case "q":
          assertPointInBounds(curX + args[0]!, curY + args[1]!);
          curX += args[2]!;
          curY += args[3]!;
          assertPointInBounds(curX, curY);
          drawableSegments++;
          break;
        case "A":
          assertScalarBound(args[0]!, "arc rx");
          assertScalarBound(args[1]!, "arc ry");
          assertScalarBound(args[2]!, "arc rotation");
          curX = args[5]!;
          curY = args[6]!;
          assertPointInBounds(curX, curY);
          drawableSegments++;
          break;
        case "a":
          assertScalarBound(args[0]!, "arc rx");
          assertScalarBound(args[1]!, "arc ry");
          assertScalarBound(args[2]!, "arc rotation");
          curX += args[5]!;
          curY += args[6]!;
          assertPointInBounds(curX, curY);
          drawableSegments++;
          break;
      }

      segmentRepeats++;
      commandCount++;
      if (commandCount > MAX_SVG_PATH_COMMANDS_PER_ELEMENT) {
        throw new AppError("INVALID_INPUT", "SVG <path> exceeds maximum command complexity limit.");
      }
    }
  }

  if (commandCount === 0 || drawableSegments === 0) {
    throw new AppError(
      "INVALID_INPUT",
      "SVG <path> d attribute must contain at least one drawable segment beyond moveto/closepath.",
    );
  }
  return { commandCount, drawableSegments };
}

/**
 * Validate SVG `points` attribute (`<polygon>`, `<polyline>`): finite paired coordinates `(x, y)`
 * with at least 2 points (`>= 4` numbers), single-comma separators only, within `[-65536..65536]`.
 */
export function validateSvgPoints(rawPoints: string): number {
  const trimmed = rawPoints.trim();
  if (trimmed.length === 0 || /,\s*,|^\s*,|,\s*$/.test(trimmed)) {
    throw new AppError("INVALID_INPUT", "Invalid or empty SVG points attribute.");
  }
  const tokens = trimmed.split(/[\s,]+/).filter((t) => t.length > 0);
  if (tokens.length < 4 || tokens.length % 2 !== 0) {
    throw new AppError(
      "INVALID_INPUT",
      "SVG points attribute must contain pairs of finite coordinates (minimum 2 points).",
    );
  }
  const pointCount = tokens.length / 2;
  if (pointCount > MAX_SVG_POINTS_PER_ELEMENT) {
    throw new AppError("INVALID_INPUT", "SVG points attribute exceeds maximum point limit.");
  }
  for (const tok of tokens) {
    parseFiniteInRange(tok, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "points");
  }
  return pointCount;
}

export function assertBoundedAffineMatrix(matrix: AffineMatrix, context: string): AffineMatrix {
  for (let i = 0; i < 4; i++) {
    const v = matrix[i]!;
    if (!Number.isFinite(v) || Math.abs(v) > MAX_SVG_TRANSFORM_LINEAR_ABS) {
      throw new AppError(
        "INVALID_INPUT",
        `${context} linear coefficient (${v}) exceeds [-${MAX_SVG_TRANSFORM_LINEAR_ABS}..${MAX_SVG_TRANSFORM_LINEAR_ABS}].`,
      );
    }
  }
  for (let i = 4; i < 6; i++) {
    const v = matrix[i]!;
    if (!Number.isFinite(v) || Math.abs(v) > MAX_SVG_TRANSFORM_TRANSLATE_ABS) {
      throw new AppError(
        "INVALID_INPUT",
        `${context} translation (${v}) exceeds [-${MAX_SVG_TRANSFORM_TRANSLATE_ABS}..${MAX_SVG_TRANSFORM_TRANSLATE_ABS}].`,
      );
    }
  }
  return matrix;
}

export function multiplyAffine(m1: AffineMatrix, m2: AffineMatrix): AffineMatrix {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

/**
 * Validate SVG `transform` attribute grammar and compose into a single bounded `AffineMatrix` (`A09`, `A10`).
 */
export function validateSvgTransform(rawTransform: string): AffineMatrix {
  const trimmed = rawTransform.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) {
    throw new AppError("INVALID_INPUT", "Invalid or oversized SVG transform attribute.");
  }

  const funcRe = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^()]*)\)/g;
  let cursor = 0;
  let fnCount = 0;
  let composed: AffineMatrix = IDENTITY_AFFINE;

  for (let match = funcRe.exec(trimmed); match !== null; match = funcRe.exec(trimmed)) {
    const gap = trimmed.slice(cursor, match.index);
    if (fnCount === 0) {
      if (!/^\s*$/.test(gap)) {
        throw new AppError("INVALID_INPUT", "Unexpected leading separator or token in SVG transform.");
      }
    } else if (!/^\s*(?:,\s*)?$/.test(gap)) {
      throw new AppError("INVALID_INPUT", "Malformed separator or repeated comma in SVG transform.");
    }
    cursor = match.index + match[0].length;
    fnCount++;
    if (fnCount > MAX_SVG_TRANSFORM_FUNCTIONS) {
      throw new AppError("INVALID_INPUT", "SVG transform exceeds maximum function chain limit.");
    }

    const fn = match[1]!;
    const rawArgs = match[2]!.trim();
    if (!rawArgs || /,\s*,|^\s*,|,\s*$/.test(rawArgs)) {
      throw new AppError("INVALID_INPUT", `Invalid arguments or separators in SVG ${fn}() transform.`);
    }
    const args = rawArgs.split(/[\s,]+/).filter((s) => s.length > 0);
    let local: AffineMatrix;

    if (fn === "translate") {
      if (args.length < 1 || args.length > 2) {
        throw new AppError("INVALID_INPUT", "SVG translate() expects 1 or 2 arguments.");
      }
      const tx = parseFiniteInRange(args[0]!, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "transform translate x");
      const ty = args.length === 2
        ? parseFiniteInRange(args[1]!, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "transform translate y")
        : 0;
      local = [1, 0, 0, 1, tx, ty];
    } else if (fn === "scale") {
      if (args.length < 1 || args.length > 2) {
        throw new AppError("INVALID_INPUT", "SVG scale() expects 1 or 2 arguments.");
      }
      const sx = parseFiniteInRange(args[0]!, -MAX_SVG_TRANSFORM_LINEAR_ABS, MAX_SVG_TRANSFORM_LINEAR_ABS, "transform scale x");
      const sy = args.length === 2
        ? parseFiniteInRange(args[1]!, -MAX_SVG_TRANSFORM_LINEAR_ABS, MAX_SVG_TRANSFORM_LINEAR_ABS, "transform scale y")
        : sx;
      local = [sx, 0, 0, sy, 0, 0];
    } else if (fn === "rotate") {
      if (args.length !== 1 && args.length !== 3) {
        throw new AppError("INVALID_INPUT", "SVG rotate() expects 1 or 3 arguments.");
      }
      const deg = parseFiniteInRange(args[0]!, -360_000, 360_000, "transform rotate angle");
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      if (args.length === 3) {
        const cx = parseFiniteInRange(args[1]!, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "transform rotate cx");
        const cy = parseFiniteInRange(args[2]!, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "transform rotate cy");
        local = [
          cos,
          sin,
          -sin,
          cos,
          cx - cos * cx + sin * cy,
          cy - sin * cx - cos * cy,
        ];
      } else {
        local = [cos, sin, -sin, cos, 0, 0];
      }
    } else if (fn === "skewX") {
      if (args.length !== 1) {
        throw new AppError("INVALID_INPUT", "SVG skewX() expects exactly 1 angle argument.");
      }
      const angle = parseFiniteInRange(args[0]!, -89.999, 89.999, "transform skewX");
      const t = Math.tan((angle * Math.PI) / 180);
      if (!Number.isFinite(t)) {
        throw new AppError("INVALID_INPUT", "Singular angle in SVG skewX().");
      }
      local = [1, 0, t, 1, 0, 0];
    } else if (fn === "skewY") {
      if (args.length !== 1) {
        throw new AppError("INVALID_INPUT", "SVG skewY() expects exactly 1 angle argument.");
      }
      const angle = parseFiniteInRange(args[0]!, -89.999, 89.999, "transform skewY");
      const t = Math.tan((angle * Math.PI) / 180);
      if (!Number.isFinite(t)) {
        throw new AppError("INVALID_INPUT", "Singular angle in SVG skewY().");
      }
      local = [1, t, 0, 1, 0, 0];
    } else {
      if (args.length !== 6) {
        throw new AppError("INVALID_INPUT", "SVG matrix() expects 6 numeric arguments.");
      }
      const a = parseFiniteInRange(args[0]!, -MAX_SVG_TRANSFORM_LINEAR_ABS, MAX_SVG_TRANSFORM_LINEAR_ABS, "transform matrix a");
      const b = parseFiniteInRange(args[1]!, -MAX_SVG_TRANSFORM_LINEAR_ABS, MAX_SVG_TRANSFORM_LINEAR_ABS, "transform matrix b");
      const c = parseFiniteInRange(args[2]!, -MAX_SVG_TRANSFORM_LINEAR_ABS, MAX_SVG_TRANSFORM_LINEAR_ABS, "transform matrix c");
      const dCoeff = parseFiniteInRange(args[3]!, -MAX_SVG_TRANSFORM_LINEAR_ABS, MAX_SVG_TRANSFORM_LINEAR_ABS, "transform matrix d");
      const e = parseFiniteInRange(args[4]!, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "transform matrix e");
      const f = parseFiniteInRange(args[5]!, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "transform matrix f");
      local = [a, b, c, dCoeff, e, f];
    }

    assertBoundedAffineMatrix(local, `SVG ${fn}() transform`);
    composed = assertBoundedAffineMatrix(multiplyAffine(composed, local), "Composed SVG transform chain");
  }

  if (fnCount === 0 || !/^\s*$/.test(trimmed.slice(cursor))) {
    throw new AppError("INVALID_INPUT", "Unsupported function, trailing comma, or invalid token in SVG transform.");
  }
  return composed;
}

function validatePreserveAspectRatio(raw: string): void {
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 3) {
    throw new AppError("INVALID_INPUT", "Invalid SVG preserveAspectRatio attribute.");
  }
  let idx = 0;
  if (tokens[0] === "defer") {
    idx = 1;
    if (tokens.length < 2) {
      throw new AppError("INVALID_INPUT", "Invalid SVG preserveAspectRatio after defer.");
    }
  }
  const align = tokens[idx]!;
  if (
    align !== "none" &&
    !/^x(Min|Mid|Max)Y(Min|Mid|Max)$/.test(align)
  ) {
    throw new AppError("INVALID_INPUT", "Invalid align keyword in SVG preserveAspectRatio.");
  }
  idx++;
  if (idx < tokens.length) {
    const meetOrSlice = tokens[idx]!;
    if (align === "none" || (meetOrSlice !== "meet" && meetOrSlice !== "slice") || idx + 1 < tokens.length) {
      throw new AppError("INVALID_INPUT", "Invalid meet/slice keyword in SVG preserveAspectRatio.");
    }
  }
}

function validateCommonAttributeValue(name: string, value: string): void {
  switch (name) {
    case "id":
      if (!ID_RE.test(value.trim())) {
        throw new AppError("INVALID_INPUT", "Invalid SVG element id attribute.");
      }
      break;
    case "lang":
      if (!LANG_RE.test(value.trim())) {
        throw new AppError("INVALID_INPUT", "Invalid SVG lang attribute.");
      }
      break;
    case "opacity":
    case "fill-opacity":
    case "stroke-opacity":
      parseFiniteInRange(value, 0, 1, name);
      break;
    case "fill-rule":
    case "clip-rule":
      if (value.trim() !== "nonzero" && value.trim() !== "evenodd") {
        throw new AppError("INVALID_INPUT", `Invalid SVG ${name} value.`);
      }
      break;
    case "stroke-width":
      parseOptionalPxLength(value, 0, MAX_SVG_STROKE_WIDTH, "stroke-width");
      break;
    case "stroke-linecap":
      if (!["butt", "round", "square"].includes(value.trim())) {
        throw new AppError("INVALID_INPUT", "Invalid SVG stroke-linecap value.");
      }
      break;
    case "stroke-linejoin":
      if (!["miter", "round", "bevel"].includes(value.trim())) {
        throw new AppError("INVALID_INPUT", "Invalid SVG stroke-linejoin value.");
      }
      break;
    case "stroke-miterlimit":
      parseFiniteInRange(value, 1, MAX_SVG_STROKE_MITERLIMIT, "stroke-miterlimit");
      break;
    case "stroke-dasharray": {
      const trimmed = value.trim();
      if (trimmed !== "none") {
        if (/,\s*,|^\s*,|,\s*$/.test(trimmed)) {
          throw new AppError("INVALID_INPUT", "Malformed SVG stroke-dasharray list.");
        }
        const parts = trimmed.split(/[\s,]+/).filter(Boolean);
        if (parts.length === 0 || parts.length > 64) {
          throw new AppError("INVALID_INPUT", "SVG stroke-dasharray must have 1..64 lengths.");
        }
        for (const p of parts) {
          parseOptionalPxLength(p, 0, MAX_SVG_LENGTH_VALUE, "stroke-dasharray");
        }
      }
      break;
    }
    case "stroke-dashoffset":
      parseOptionalPxLength(value, -MAX_SVG_LENGTH_VALUE, MAX_SVG_LENGTH_VALUE, "stroke-dashoffset");
      break;
    case "display":
      if (!["inline", "block", "none"].includes(value.trim())) {
        throw new AppError("INVALID_INPUT", "Invalid SVG display value.");
      }
      break;
    case "visibility":
      if (!["visible", "hidden", "collapse"].includes(value.trim())) {
        throw new AppError("INVALID_INPUT", "Invalid SVG visibility value.");
      }
      break;
    case "pathLength":
      parseFiniteInRange(value, 0.0001, 1_000_000, "pathLength");
      break;
    case "preserveAspectRatio":
      validatePreserveAspectRatio(value);
      break;
    case "version":
      if (!["1.0", "1.1", "2.0"].includes(value.trim())) {
        throw new AppError("INVALID_INPUT", "Unsupported SVG version attribute.");
      }
      break;
    case "baseProfile":
      if (!["none", "tiny", "basic", "full"].includes(value.trim())) {
        throw new AppError("INVALID_INPUT", "Unsupported SVG baseProfile attribute.");
      }
      break;
    default:
      break;
  }
}

/**
 * Validate required geometry attributes, finite coordinate bounds, composed transforms (`parentMatrix`),
 * and numeric paint/stroke properties for each parsed element in the restricted static SVG profile (`A05`, `A09`, `A10`).
 */
export function validateElementGeometryAndAttributes(
  el: ParsedSvgElement,
  parentMatrix: AffineMatrix = IDENTITY_AFFINE,
): { pathCommands: number; drawableSegments: number; composedMatrix: AffineMatrix } {
  for (const attr of Object.values(el.attributes)) {
    if (attr.name === "xmlns" || attr.prefix === "xmlns") continue;
    validateCommonAttributeValue(attr.local, attr.value);
  }

  let composedMatrix = parentMatrix;
  const transformAttr = el.attributes.transform?.value;
  if (transformAttr !== undefined) {
    const localMatrix = validateSvgTransform(transformAttr);
    composedMatrix = assertBoundedAffineMatrix(
      multiplyAffine(parentMatrix, localMatrix),
      "Nested ancestor SVG transform composition",
    );
  }

  let pathCommands = 0;
  let drawableSegments = 0;
  const getAttr = (name: string): string | undefined => el.attributes[name]?.value;

  switch (el.local) {
    case "path": {
      const d = getAttr("d");
      if (d === undefined) {
        throw new AppError("INVALID_INPUT", "SVG <path> element requires a valid d attribute.");
      }
      const pathStats = validateSvgPathData(d);
      pathCommands = pathStats.commandCount;
      drawableSegments = pathStats.drawableSegments;
      break;
    }
    case "rect": {
      const w = getAttr("width");
      const h = getAttr("height");
      if (w === undefined || h === undefined) {
        throw new AppError("INVALID_INPUT", "SVG <rect> requires width and height attributes.");
      }
      parseOptionalPxLength(w, 0, MAX_SVG_LENGTH_VALUE, "rect width");
      parseOptionalPxLength(h, 0, MAX_SVG_LENGTH_VALUE, "rect height");
      const x = getAttr("x");
      const y = getAttr("y");
      const rx = getAttr("rx");
      const ry = getAttr("ry");
      if (x !== undefined) parseFiniteInRange(x, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "rect x");
      if (y !== undefined) parseFiniteInRange(y, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "rect y");
      if (rx !== undefined) parseOptionalPxLength(rx, 0, MAX_SVG_LENGTH_VALUE, "rect rx");
      if (ry !== undefined) parseOptionalPxLength(ry, 0, MAX_SVG_LENGTH_VALUE, "rect ry");
      drawableSegments = 1;
      break;
    }
    case "circle": {
      const r = getAttr("r");
      if (r === undefined) {
        throw new AppError("INVALID_INPUT", "SVG <circle> requires an r radius attribute.");
      }
      parseOptionalPxLength(r, 0, MAX_SVG_LENGTH_VALUE, "circle r");
      const cx = getAttr("cx");
      const cy = getAttr("cy");
      if (cx !== undefined) parseFiniteInRange(cx, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "circle cx");
      if (cy !== undefined) parseFiniteInRange(cy, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "circle cy");
      drawableSegments = 1;
      break;
    }
    case "ellipse": {
      const rx = getAttr("rx");
      const ry = getAttr("ry");
      if (rx === undefined || ry === undefined) {
        throw new AppError("INVALID_INPUT", "SVG <ellipse> requires rx and ry attributes.");
      }
      parseOptionalPxLength(rx, 0, MAX_SVG_LENGTH_VALUE, "ellipse rx");
      parseOptionalPxLength(ry, 0, MAX_SVG_LENGTH_VALUE, "ellipse ry");
      const cx = getAttr("cx");
      const cy = getAttr("cy");
      if (cx !== undefined) parseFiniteInRange(cx, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "ellipse cx");
      if (cy !== undefined) parseFiniteInRange(cy, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "ellipse cy");
      drawableSegments = 1;
      break;
    }
    case "polygon":
    case "polyline": {
      const points = getAttr("points");
      if (points === undefined) {
        throw new AppError("INVALID_INPUT", `SVG <${el.local}> requires a valid points attribute.`);
      }
      pathCommands = validateSvgPoints(points);
      drawableSegments = 1;
      break;
    }
    case "line": {
      const x1 = getAttr("x1");
      const y1 = getAttr("y1");
      const x2 = getAttr("x2");
      const y2 = getAttr("y2");
      if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) {
        throw new AppError("INVALID_INPUT", "SVG <line> requires x1, y1, x2, and y2 attributes.");
      }
      parseFiniteInRange(x1, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "line x1");
      parseFiniteInRange(y1, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "line y1");
      parseFiniteInRange(x2, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "line x2");
      parseFiniteInRange(y2, -MAX_SVG_COORD_ABS, MAX_SVG_COORD_ABS, "line y2");
      drawableSegments = 1;
      break;
    }
    default:
      break;
  }

  return { pathCommands, drawableSegments, composedMatrix };
}
