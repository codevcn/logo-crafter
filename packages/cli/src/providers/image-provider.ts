import type { ProviderMetadata } from "../schemas/contracts.js";
import type { LoadedReferenceImage } from "../image/validation/raster.js";

export type AllowlistedModelTask = "Text-to-Image" | "Image-to-Image" | "unrecognized";
export type AllowlistedTokenStatus = "active" | "disabled" | "expired" | "unrecognized";
export type AllowlistedAccountType = "standard" | "enterprise" | "unrecognized";

export interface ProviderAuthResult {
  tokenVerifyOk: boolean;
  tokenStatus: AllowlistedTokenStatus;
  modelFound: boolean;
  modelTask: AllowlistedModelTask;
  accountInfoOk: boolean;
  accountType: AllowlistedAccountType;
  providerReportedUsage: null;
}

export interface ProviderDispatchRequest {
  prompt: string;
  width: number;
  height: number;
  seed?: number;
  guidance?: number;
  timeoutMs: number;
  references: readonly LoadedReferenceImage[];
  beforeNetworkSend?: () => Promise<void>;
}

export interface ProviderImageResponse {
  pngBuffer: Buffer;
  metadata: ProviderMetadata;
}

/**
 * Provider-agnostic image generation interface used by `core/services/`.
 */
export interface ImageProvider {
  readonly id: string;
  readonly model: string;
  verifyAuth(timeoutMs?: number): Promise<ProviderAuthResult>;
  dispatchInference(request: ProviderDispatchRequest): Promise<ProviderImageResponse>;
}
