export const CLI_VERSION = "0.2.1" as const;
export const SCHEMA_VERSION = 1 as const;

export const PROVIDER_ID = "cloudflare" as const;
export const MODEL_ID = "@cf/black-forest-labs/flux-2-klein-4b" as const;

// Integer quota accounting: 1 Neuron = 100 centiNeurons (O09)
export const CENTINEURONS_PER_NEURON = 100 as const;
export const TILE_PIXELS = 512 as const;
export const INPUT_TILE_CENTINEURONS = 537 as const;
export const OUTPUT_TILE_CENTINEURONS = 2_605 as const;

export const DEFAULT_DAILY_LIMIT_CENTINEURONS = 500_000 as const; // 5,000.00 Neurons
export const MAX_CONFIGURABLE_DAILY_LIMIT_CENTINEURONS = 1_000_000 as const; // 10,000.00 Neurons
export const DEFAULT_MAX_REQUESTS_PER_ROUND = 3 as const;
export const DEFAULT_MAX_ROUNDS_PER_TASK = 3 as const;
export const DEFAULT_MAX_REQUESTS_PER_TASK = 9 as const;

// 1920x1920 => 4x4 = 16 output tiles (41,680) + 4 inputs (2,148) = 43,828 centiNeurons
export const MAX_NEURONS_PER_REQUEST_CENTINEURONS = 43_828 as const;
export const MAX_NEURONS_PER_ROUND_CENTINEURONS = 131_484 as const;
export const MAX_NEURONS_PER_TASK_CENTINEURONS = 394_452 as const;

// Protective per-run limits for explicit opt-in live E2E script
export const LIVE_E2E_MAX_REQUESTS_PER_RUN = 20 as const;
export const LIVE_E2E_MAX_CENTINEURONS_PER_RUN = 300_000 as const; // 3,000.00 Neurons

// Reference, generation & bounded network resource limits (D04)
export const MAX_REFERENCE_IMAGES = 4 as const;
export const MAX_REFERENCE_DIMENSION = 512 as const;
export const MAX_REFERENCE_PIXELS = 262_144 as const;
export const MAX_INPUT_BYTES = 8 * 1024 * 1024;
export const MAX_TOTAL_REFERENCE_BYTES = 32 * 1024 * 1024;

export const MIN_OUTPUT_DIMENSION = 256 as const;
export const MAX_OUTPUT_DIMENSION = 1920 as const;
export const MAX_DECODED_PIXELS = 3_686_400 as const;

export const MAX_CONCEPTS_PER_GENERATE = 3 as const;
export const MAX_SEED = 4_294_967_295 as const;
export const MAX_GUIDANCE = 30 as const;

export const MAX_RESPONSE_BYTES = 24 * 1024 * 1024;
export const MAX_BASE64_CHARS = 16_777_216 as const;
export const MAX_DECODED_IMAGE_BYTES = 12 * 1024 * 1024;
export const MAX_AUTH_RESPONSE_BYTES = 1 * 1024 * 1024;
export const MAX_PROMPT_BYTES = 8 * 1024;

export const INSPECT_MAX_BYTES = 16 * 1024 * 1024;
export const INSPECT_MAX_PIXELS = 16_000_000 as const;

// TASK-003 local image processing, resize, SVG & vectorization limits (D02, D03, D08)
export const MAX_LOCAL_INPUT_BYTES = 16 * 1024 * 1024;
export const MAX_LOCAL_INPUT_DIMENSION = 4096 as const;
export const MAX_LOCAL_INPUT_PIXELS = 16_000_000 as const;

export const MIN_RESIZE_DIMENSION = 16 as const;
export const MAX_RESIZE_DIMENSION = 4096 as const;
export const MAX_RESIZE_OUTPUT_PIXELS = 16_000_000 as const;
export const MAX_LOCAL_PNG_OUTPUT_BYTES = 80 * 1024 * 1024;

export const MAX_AUTO_RESIZE_SOURCE_DIMENSION = 4096 as const;
export const MAX_AUTO_RESIZE_SOURCE_PIXELS = 16_000_000 as const;

export const MAX_VECTORIZE_INPUT_BYTES = 8 * 1024 * 1024;
export const MAX_VECTORIZE_DIMENSION = 2048 as const;
export const MAX_VECTORIZE_PIXELS = 4_194_304 as const;
export const DEFAULT_VECTORIZE_TIMEOUT_MS = 60_000 as const;
export const MAX_VECTORIZE_TIMEOUT_MS = 60_000 as const;

export const MAX_SVG_INPUT_BYTES = 4 * 1024 * 1024;
export const MAX_SVG_OUTPUT_BYTES = 4 * 1024 * 1024;
export const MAX_SVG_ELEMENTS = 20_000 as const;
export const MAX_SVG_NESTING_DEPTH = 32 as const;
export const MAX_SVG_COORD_ABS = 65_536 as const;
export const MAX_SVG_LENGTH_VALUE = 16_384 as const;
export const MAX_SVG_STROKE_WIDTH = 1_024 as const;
export const MAX_SVG_STROKE_MITERLIMIT = 1_000 as const;
export const MAX_SVG_PATH_COMMANDS_PER_ELEMENT = 200_000 as const;
export const MAX_SVG_TOTAL_PATH_COMMANDS = 500_000 as const;
export const MAX_SVG_POINTS_PER_ELEMENT = 100_000 as const;
export const MAX_SVG_TRANSFORM_FUNCTIONS = 16 as const;
export const MAX_SVG_TRANSFORM_LINEAR_ABS = 1_000 as const;
export const MAX_SVG_TRANSFORM_TRANSLATE_ABS = 65_536 as const;

export const DEFAULT_REMOVE_BG_TOLERANCE = 30 as const;
export const MIN_REMOVE_BG_TOLERANCE = 1 as const;
export const MAX_REMOVE_BG_TOLERANCE = 120 as const;
export const DEFAULT_REMOVE_BG_FEATHER_RINGS = 2 as const;
export const MAX_REMOVE_BG_FEATHER_RINGS = 5 as const;

export const PALETTE_MAX_SAMPLE_PIXELS = 65_536 as const;
export const DEFAULT_PALETTE_MAX_COLORS = 5 as const;
export const MAX_PALETTE_COLORS = 12 as const;
export const DEFAULT_VECTORIZE_MAX_COLORS = 10 as const;
export const MIN_VECTORIZE_MAX_COLORS = 2 as const;
export const MAX_VECTORIZE_MAX_COLORS = 16 as const;

export const DEFAULT_TIMEOUT_MS = 120_000 as const;
export const MAX_TIMEOUT_MS = 600_000 as const;
export const MIN_TIMEOUT_MS = 100 as const;

// TASK-004 Brand Kit Engine limits, defaults & typography/publication constants (D04, D06, D12)
export const MAX_BRAND_INPUT_BYTES = 16 * 1024 * 1024;
export const MAX_BRAND_INPUT_DIMENSION = 4096 as const;
export const MAX_BRAND_INPUT_PIXELS = 16_000_000 as const;

export const MAX_BRAND_NAME_BYTES = 256 as const;
export const MAX_BRAND_NAME_CODEPOINTS = 80 as const;
export const MAX_TAGLINE_BYTES = 512 as const;
export const MAX_TAGLINE_CODEPOINTS = 160 as const;
export const MAX_FONT_FILE_BYTES = 4 * 1024 * 1024;

export const MAX_PDF_PAGES = 2 as const;
export const MAX_PDF_BYTES = 16 * 1024 * 1024;
export const MAX_ICO_BYTES = 1 * 1024 * 1024;

export const MAX_ZIP_ENTRIES = 32 as const;
export const MAX_ZIP_ENTRY_BYTES = 80 * 1024 * 1024;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;
export const MAX_ZIP_OUTPUT_BYTES = 128 * 1024 * 1024;

export const MAX_KIT_ARTIFACTS = 32 as const;
export const MAX_KIT_CONTENT_BYTES = 128 * 1024 * 1024;
export const MAX_KIT_TOTAL_OUTPUT_BYTES = 256 * 1024 * 1024;
export const DEFAULT_BRAND_KIT_TIMEOUT_MS = 180_000 as const;
export const MAX_BRAND_KIT_TIMEOUT_MS = 180_000 as const;

export const DEFAULT_FAVICON_PADDING = 0.08 as const;
export const DEFAULT_APPLE_TOUCH_PADDING = 0.12 as const;
export const DEFAULT_AVATAR_PADDING = 0.1 as const;
export const DEFAULT_ICON_1024_PADDING = 0.08 as const;
export const MAX_FAVICON_PADDING = 0.3 as const;

export const DEFAULT_LIGHT_BACKGROUND = "#FFFFFF" as const;
export const DEFAULT_DARK_BACKGROUND = "#0C0C0B" as const;
export const DARK_VARIANT_LIGHT_NEUTRAL = "#F5F5F5" as const;
export const DARK_VARIANT_LUMA_THRESHOLD = 0.18 as const;
export const DARK_VARIANT_NEUTRAL_SPREAD = 24 as const;
export const DARK_VARIANT_TARGET_CONTRAST = 3 as const;

export const BRAND_KIT_DETERMINISTIC_DATE_ISO = "2026-01-01T00:00:00.000Z" as const;
export const BUNDLED_FONT_FILES = {
  regular: "NotoSans-Regular.ttf",
  bold: "NotoSans-Bold.ttf",
  license: "OFL.txt",
} as const;

export const TASK_ID_REGEX = /^[a-z0-9][a-z0-9_-]{1,47}$/;

export const IMPLEMENTED_COMMANDS = [
  "init",
  "setup",
  "doctor",
  "capabilities",
  "quota",
  "inspect",
  "generate",
  "edit",
  "remove-bg",
  "resize",
  "palette",
  "vectorize",
  "favicon",
  "brand-kit",
] as const;

export type ImplementedCommand = (typeof IMPLEMENTED_COMMANDS)[number];
