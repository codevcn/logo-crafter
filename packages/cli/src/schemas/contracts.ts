import { z } from "zod";
import {
  DEFAULT_BRAND_KIT_TIMEOUT_MS,
  DEFAULT_DARK_BACKGROUND,
  DEFAULT_LIGHT_BACKGROUND,
  DEFAULT_MAX_ROUNDS_PER_TASK,
  DEFAULT_PALETTE_MAX_COLORS,
  DEFAULT_REMOVE_BG_FEATHER_RINGS,
  DEFAULT_REMOVE_BG_TOLERANCE,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_VECTORIZE_MAX_COLORS,
  DEFAULT_VECTORIZE_TIMEOUT_MS,
  MAX_BRAND_KIT_TIMEOUT_MS,
  MAX_BRAND_NAME_BYTES,
  MAX_BRAND_NAME_CODEPOINTS,
  MAX_CONCEPTS_PER_GENERATE,
  MAX_CONFIGURABLE_DAILY_LIMIT_CENTINEURONS,
  CENTINEURONS_PER_NEURON,
  MAX_FAVICON_PADDING,
  MAX_GUIDANCE,
  MAX_OUTPUT_DIMENSION,
  MAX_PALETTE_COLORS,
  MAX_PROMPT_BYTES,
  MAX_REFERENCE_IMAGES,
  MAX_REMOVE_BG_FEATHER_RINGS,
  MAX_REMOVE_BG_TOLERANCE,
  MAX_RESIZE_DIMENSION,
  MAX_RESIZE_OUTPUT_PIXELS,
  MAX_SEED,
  MAX_TAGLINE_BYTES,
  MAX_TAGLINE_CODEPOINTS,
  MAX_TIMEOUT_MS,
  MAX_VECTORIZE_MAX_COLORS,
  MAX_VECTORIZE_TIMEOUT_MS,
  MIN_OUTPUT_DIMENSION,
  MIN_REMOVE_BG_TOLERANCE,
  MIN_RESIZE_DIMENSION,
  MIN_TIMEOUT_MS,
  MIN_VECTORIZE_MAX_COLORS,
  MODEL_ID,
  PROVIDER_ID,
  SCHEMA_VERSION,
  TASK_ID_REGEX,
} from "./constants.js";

export const TaskIdSchema = z
  .string()
  .regex(TASK_ID_REGEX, "taskId must match ^[a-z0-9][a-z0-9_-]{1,47}$");

export const RoundSchema = z
  .number()
  .int()
  .min(1)
  .max(DEFAULT_MAX_ROUNDS_PER_TASK);

export const DimensionSchema = z
  .number()
  .int()
  .min(MIN_OUTPUT_DIMENSION)
  .max(MAX_OUTPUT_DIMENSION);

export const PromptSchema = z
  .string()
  .trim()
  .min(1, "Prompt must not be empty")
  .refine(
    (v) => Buffer.byteLength(v, "utf8") <= MAX_PROMPT_BYTES,
    `Prompt must not exceed ${MAX_PROMPT_BYTES} bytes`,
  );

export const SeedSchema = z.number().int().min(0).max(MAX_SEED);
export const GuidanceSchema = z.number().finite().gt(0).max(MAX_GUIDANCE);
export const TimeoutMsSchema = z.number().int().min(MIN_TIMEOUT_MS).max(MAX_TIMEOUT_MS);

export const DailyLimitNeuronsSchema = z
  .number()
  .int()
  .min(1)
  .max(MAX_CONFIGURABLE_DAILY_LIMIT_CENTINEURONS / CENTINEURONS_PER_NEURON);

export const InitCommandInputSchema = z.object({
  dailyLimitNeurons: z.number().int().min(1).max(5_000).default(5_000),
  dryRun: z.boolean().default(false),
});

export const SetupCommandInputSchema = z
  .object({
    stdin: z.boolean().default(false),
    skipVerify: z.boolean().default(false),
    dailyLimitNeurons: z.number().int().min(1).max(5_000).default(5_000),
    clear: z.boolean().default(false),
  })
  .superRefine((val, ctx) => {
    if (val.clear && val.stdin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Cannot combine --clear with --stdin.",
      });
    }
    if (val.clear && val.skipVerify) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Cannot combine --clear with --skip-verify.",
      });
    }
  });

export const GenerateCommandInputSchema = z
  .object({
    taskId: TaskIdSchema,
    round: RoundSchema.default(1),
    prompt: PromptSchema,
    width: DimensionSchema.default(1024),
    height: DimensionSchema.default(1024),
    count: z.number().int().min(1).max(MAX_CONCEPTS_PER_GENERATE).default(1),
    seed: SeedSchema.optional(),
    guidance: GuidanceSchema.optional(),
    timeoutMs: TimeoutMsSchema.default(DEFAULT_TIMEOUT_MS),
    output: z.string().trim().min(1),
    dryRun: z.boolean().default(false),
    overwrite: z.boolean().default(false),
  })
  .superRefine((val, ctx) => {
    if (val.seed !== undefined && val.seed + val.count - 1 > MAX_SEED) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Derived batch seed progression exceeds maximum uint32 value (${MAX_SEED}).`,
      });
    }
  });

export const EditCommandInputSchema = z.object({
  taskId: TaskIdSchema,
  round: RoundSchema.default(1),
  inputs: z.array(z.string().trim().min(1)).min(1).max(MAX_REFERENCE_IMAGES),
  prompt: PromptSchema,
  width: DimensionSchema.default(1024),
  height: DimensionSchema.default(1024),
  seed: SeedSchema.optional(),
  guidance: GuidanceSchema.optional(),
  timeoutMs: TimeoutMsSchema.default(DEFAULT_TIMEOUT_MS),
  autoResizeRef: z.boolean().default(false),
  output: z.string().trim().min(1),
  dryRun: z.boolean().default(false),
  overwrite: z.boolean().default(false),
});

export const RemoveBgCommandInputSchema = z.object({
  input: z.string().trim().min(1),
  output: z.string().trim().min(1),
  tolerance: z.number().int().min(MIN_REMOVE_BG_TOLERANCE).max(MAX_REMOVE_BG_TOLERANCE).default(DEFAULT_REMOVE_BG_TOLERANCE),
  featherRings: z.number().int().min(0).max(MAX_REMOVE_BG_FEATHER_RINGS).default(DEFAULT_REMOVE_BG_FEATHER_RINGS),
  clearPockets: z.boolean().default(false),
  taskId: TaskIdSchema.optional(),
  dryRun: z.boolean().default(false),
  overwrite: z.boolean().default(false),
});

export const ResizeModeSchema = z.enum(["contain", "cover", "fill", "square-pad"]);
export type ResizeMode = z.infer<typeof ResizeModeSchema>;

export const ResizeBackgroundSchema = z
  .string()
  .trim()
  .refine(
    (v) => v.toLowerCase() === "transparent" || /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(v),
    "Background must be 'transparent', '#RRGGBB', or '#RRGGBBAA'.",
  );

export const ResizeDimensionSchema = z
  .number()
  .int()
  .min(MIN_RESIZE_DIMENSION)
  .max(MAX_RESIZE_DIMENSION);

export const ResizeCommandInputSchema = z
  .object({
    input: z.string().trim().min(1),
    output: z.string().trim().min(1),
    mode: ResizeModeSchema.default("contain"),
    width: ResizeDimensionSchema,
    height: ResizeDimensionSchema,
    background: ResizeBackgroundSchema.default("transparent"),
    taskId: TaskIdSchema.optional(),
    dryRun: z.boolean().default(false),
    overwrite: z.boolean().default(false),
  })
  .superRefine((val, ctx) => {
    if (val.width * val.height > MAX_RESIZE_OUTPUT_PIXELS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Target resize pixel count (${val.width * val.height}) must not exceed ${MAX_RESIZE_OUTPUT_PIXELS}.`,
      });
    }
    if (val.mode === "square-pad" && val.width !== val.height) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "square-pad resize mode requires equal --width and --height.",
      });
    }
  });

export const PaletteFormatSchema = z.enum(["json", "css"]);
export type PaletteFormat = z.infer<typeof PaletteFormatSchema>;

export const PaletteCommandInputSchema = z
  .object({
    input: z.string().trim().min(1),
    maxColors: z.number().int().min(1).max(MAX_PALETTE_COLORS).default(DEFAULT_PALETTE_MAX_COLORS),
    format: PaletteFormatSchema.default("json"),
    output: z.string().trim().min(1).optional(),
    taskId: TaskIdSchema.optional(),
    dryRun: z.boolean().default(false),
    overwrite: z.boolean().default(false),
  })
  .superRefine((val, ctx) => {
    if (val.output) {
      const lower = val.output.toLowerCase();
      if (val.format === "json" && !lower.endsWith(".json")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Palette --format json requires a .json --output path.",
        });
      }
      if (val.format === "css" && !lower.endsWith(".css")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Palette --format css requires a .css --output path.",
        });
      }
    }
  });

export const VectorizeEngineSchema = z.enum(["imagetracer", "neplex"]);
export type VectorizeEngine = z.infer<typeof VectorizeEngineSchema>;

export const VectorizeCommandInputSchema = z.object({
  input: z.string().trim().min(1),
  output: z.string().trim().min(1),
  engine: VectorizeEngineSchema.default("imagetracer"),
  maxColors: z
    .number()
    .int()
    .min(MIN_VECTORIZE_MAX_COLORS)
    .max(MAX_VECTORIZE_MAX_COLORS)
    .default(DEFAULT_VECTORIZE_MAX_COLORS),
  timeoutMs: z
    .number()
    .int()
    .min(MIN_TIMEOUT_MS)
    .max(MAX_VECTORIZE_TIMEOUT_MS)
    .default(DEFAULT_VECTORIZE_TIMEOUT_MS),
  taskId: TaskIdSchema.optional(),
  dryRun: z.boolean().default(false),
  overwrite: z.boolean().default(false),
});

const CONTROL_OR_BIDI_REGEX =
  /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

function createNormalizedBrandTextSchema(
  label: string,
  maxBytes: number,
  maxCodepoints: number,
) {
  return z
    .string()
    .transform((s) => s.normalize("NFC").trim())
    .superRefine((val, ctx) => {
      if (val.length === 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label} must not be empty.` });
        return;
      }
      if (CONTROL_OR_BIDI_REGEX.test(val)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} contains disallowed control or bidi formatting characters.`,
        });
      }
      if (Buffer.byteLength(val, "utf8") > maxBytes) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} exceeds maximum ${maxBytes} UTF-8 bytes.`,
        });
      }
      if ([...val].length > maxCodepoints) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} exceeds maximum ${maxCodepoints} Unicode codepoints.`,
        });
      }
    });
}

export const BrandNameSchema = createNormalizedBrandTextSchema(
  "Brand name",
  MAX_BRAND_NAME_BYTES,
  MAX_BRAND_NAME_CODEPOINTS,
);

export const TaglineSchema = createNormalizedBrandTextSchema(
  "Tagline",
  MAX_TAGLINE_BYTES,
  MAX_TAGLINE_CODEPOINTS,
);

export const OpaqueHexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, "Color must be an opaque 6-digit hex value (#RRGGBB).")
  .transform((v) => v.toUpperCase());

export const FaviconPaddingSchema = z
  .number()
  .finite()
  .min(0)
  .max(MAX_FAVICON_PADDING);

export const FaviconCommandInputSchema = z.object({
  input: z.string().trim().min(1),
  output: z.string().trim().min(1),
  background: ResizeBackgroundSchema.default("transparent"),
  padding: FaviconPaddingSchema.optional(),
  iconOnly: z.boolean().default(false),
  name: BrandNameSchema.optional(),
  taskId: TaskIdSchema.optional(),
  dryRun: z.boolean().default(false),
  overwrite: z.boolean().default(false),
});

export const BrandKitCommandInputSchema = z.object({
  input: z.string().trim().min(1),
  output: z.string().trim().min(1),
  name: BrandNameSchema.optional(),
  tagline: TaglineSchema.optional(),
  engine: VectorizeEngineSchema.default("imagetracer"),
  maxColors: z.number().int().min(1).max(MAX_PALETTE_COLORS).default(DEFAULT_PALETTE_MAX_COLORS),
  lightBg: OpaqueHexColorSchema.default(DEFAULT_LIGHT_BACKGROUND),
  darkBg: OpaqueHexColorSchema.default(DEFAULT_DARK_BACKGROUND),
  padding: FaviconPaddingSchema.optional(),
  iconOnly: z.boolean().default(false),
  zip: z.boolean().default(true),
  timeoutMs: z
    .number()
    .int()
    .min(MIN_TIMEOUT_MS)
    .max(MAX_BRAND_KIT_TIMEOUT_MS)
    .default(DEFAULT_BRAND_KIT_TIMEOUT_MS),
  taskId: TaskIdSchema.optional(),
  dryRun: z.boolean().default(false),
  overwrite: z.boolean().default(false),
});

export const InspectCommandInputSchema = z.object({
  input: z.string().trim().min(1),
  taskId: TaskIdSchema.optional(),
});

export const QuotaCommandInputSchema = z.object({
  taskId: TaskIdSchema.optional(),
});

export const DoctorCommandInputSchema = z.object({
  checkAuth: z.boolean().default(false),
});

export const AllowlistedModelTaskSchema = z.enum(["Text-to-Image", "Image-to-Image", "unrecognized"]);
export const AllowlistedTokenStatusSchema = z.enum(["active", "disabled", "expired", "unrecognized"]);
export const AllowlistedAccountTypeSchema = z.enum(["standard", "enterprise", "unrecognized"]);

// Strict D05 allowlisted provider metadata
export const ProviderMetadataSchema = z.object({
  provider: z.literal(PROVIDER_ID),
  model: z.literal(MODEL_ID),
  responseMode: z.enum(["json-base64", "binary"]),
  sourceFormat: z.enum(["jpeg", "png", "webp"]),
  outputFormat: z.literal("png"),
  width: DimensionSchema,
  height: DimensionSchema,
  byteSize: z.number().int().positive(),
  durationMs: z.number().nonnegative(),
});
export type ProviderMetadata = z.infer<typeof ProviderMetadataSchema>;

export const PaletteColorEntrySchema = z.object({
  name: z.string().regex(/^color-\d{2}$/),
  hex: z.string().regex(/^#[0-9A-F]{6}$/),
  rgb: z.tuple([z.number().int().min(0).max(255), z.number().int().min(0).max(255), z.number().int().min(0).max(255)]),
  coverage: z.number().min(0).max(1),
});
export type PaletteColorEntry = z.infer<typeof PaletteColorEntrySchema>;

export const PaletteDocumentSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  colorSpace: z.literal("srgb"),
  colors: z.array(PaletteColorEntrySchema),
});
export type PaletteDocument = z.infer<typeof PaletteDocumentSchema>;

export const InkPolaritySchema = z.enum([
  "dark-on-light",
  "light-on-dark",
  "monochrome",
  "mixed",
  "empty-transparent",
  "unknown",
]);
export type InkPolarity = z.infer<typeof InkPolaritySchema>;

// Expanded raster & SVG inspect payloads (D04, D10)
export const InspectRasterResultSchema = z.object({
  format: z.enum(["png", "jpeg", "webp"]),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  channels: z.number().int().positive(),
  hasAlpha: z.boolean(),
  byteSize: z.number().int().nonnegative(),
  aspectRatio: z.number().positive(),
  transparentFraction: z.number().min(0).max(1),
  inkPolarity: InkPolaritySchema,
  palettePreview: z.array(PaletteColorEntrySchema).max(5),
});
export type InspectRasterResult = z.infer<typeof InspectRasterResultSchema>;

export const InspectSvgResultSchema = z.object({
  format: z.literal("svg"),
  width: z.number().positive(),
  height: z.number().positive(),
  viewBox: z.tuple([z.number(), z.number(), z.number().positive(), z.number().positive()]),
  dimensionSource: z.enum(["attributes", "viewBox"]),
  byteSize: z.number().int().nonnegative(),
  aspectRatio: z.number().positive(),
  pathCount: z.number().int().nonnegative(),
  shapeCount: z.number().int().nonnegative(),
  hasEmbeddedRaster: z.literal(false),
  colorsPreview: z.array(z.string().regex(/^#[0-9A-F]{6}$/)),
});
export type InspectSvgResult = z.infer<typeof InspectSvgResultSchema>;

export const InspectResultSchema = z.union([InspectRasterResultSchema, InspectSvgResultSchema]);
export type InspectResult = z.infer<typeof InspectResultSchema>;

export interface UsageSummary {
  utcDate: string;
  requests: number;
  estimatedUsage: number;
  localTrackedUsage: number;
  providerReportedUsage: null;
  dailyLimit: number;
}

export interface SuccessEnvelope<T = unknown> {
  schemaVersion: typeof SCHEMA_VERSION;
  success: true;
  command: string;
  data: T;
  usage?: UsageSummary;
  warnings: string[];
}

export interface ErrorEnvelope {
  schemaVersion: typeof SCHEMA_VERSION;
  success: false;
  command: string;
  error: {
    code: string;
    message: string;
    retryable: boolean;
    details?: Record<string, unknown>;
  };
  warnings: string[];
}
