import {
  CENTINEURONS_PER_NEURON,
  INPUT_TILE_CENTINEURONS,
  MAX_REFERENCE_DIMENSION,
  MAX_REFERENCE_IMAGES,
  OUTPUT_TILE_CENTINEURONS,
  TILE_PIXELS,
} from "../schemas/constants.js";
import { AppError } from "../errors/codes.js";

export interface ReferenceTileInput {
  width: number;
  height: number;
}

/**
 * Deterministic centiNeuron floor calculation (`1 Neuron = 100 centiNeurons`).
 * Every 512x512 output tile costs 2,605 centiNeurons; each <=512x512 input image costs 537.
 */
export function computeInferenceCentiNeurons(
  width: number,
  height: number,
  references: readonly ReferenceTileInput[] = [],
): number {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new AppError("INVALID_INPUT", "Image dimensions must be positive integers.");
  }
  if (references.length > MAX_REFERENCE_IMAGES) {
    throw new AppError(
      "INVALID_INPUT",
      `At most ${MAX_REFERENCE_IMAGES} reference images are permitted.`,
    );
  }
  for (const ref of references) {
    if (
      !Number.isInteger(ref.width) ||
      !Number.isInteger(ref.height) ||
      ref.width <= 0 ||
      ref.height <= 0 ||
      ref.width > MAX_REFERENCE_DIMENSION ||
      ref.height > MAX_REFERENCE_DIMENSION
    ) {
      throw new AppError(
        "INVALID_INPUT",
        `Reference image dimensions must not exceed ${MAX_REFERENCE_DIMENSION}x${MAX_REFERENCE_DIMENSION}.`,
      );
    }
  }

  const outTilesX = Math.ceil(width / TILE_PIXELS);
  const outTilesY = Math.ceil(height / TILE_PIXELS);
  const outputCentiNeurons = outTilesX * outTilesY * OUTPUT_TILE_CENTINEURONS;
  const inputCentiNeurons = references.length * INPUT_TILE_CENTINEURONS;

  return outputCentiNeurons + inputCentiNeurons;
}

/**
 * Convert integer centiNeurons to public display Neurons with exact 2-decimal precision.
 */
export function centiNeuronsToNeurons(centiNeurons: number): number {
  return Math.round(centiNeurons) / CENTINEURONS_PER_NEURON;
}
