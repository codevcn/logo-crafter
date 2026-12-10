import { MAX_SVG_INPUT_BYTES } from "../../schemas/constants.js";
import type { InspectSvgResult } from "../../schemas/contracts.js";
import { readBoundedRegularFile } from "../validation/raster.js";
import { validateAndInspectStaticSvg } from "../svg/validate-svg.js";

/**
 * Inspect an SVG buffer strictly against the `TASK-003` restricted static SVG profile (`D04`).
 */
export function inspectSvgBuffer(buf: Buffer): InspectSvgResult {
  return validateAndInspectStaticSvg(buf, MAX_SVG_INPUT_BYTES);
}

/**
 * Inspect an SVG file from disk with bounded read (`<= 4 MiB`) and strict `saxes` XML validation.
 */
export function inspectSvgFile(filePath: string): InspectSvgResult {
  const buf = readBoundedRegularFile(filePath, MAX_SVG_INPUT_BYTES);
  return inspectSvgBuffer(buf);
}
