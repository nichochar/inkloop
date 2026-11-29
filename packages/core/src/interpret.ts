import type { Kind, Profile } from "./item.ts";
import type { LayoutMap } from "./layout.ts";
import type { CropRequest } from "./press.ts";
import type { InkRegions } from "./regions.ts";
import type { Review } from "./review.ts";

/**
 * Contract of `@inkloop/interpret`'s `buildReview`. The package does no I/O of
 * its own: the hub passes callbacks for images and crops, and the API keys.
 */

export interface ModelsConfig {
  anthropicApiKey?: string;
  geminiApiKey?: string;
  /**
   * Model ids that each transcribe every crop, in order of preference. The
   * provider is chosen by prefix ("claude-" Anthropic, "gemini-" Google). Models
   * whose key is missing are skipped; with none left the review is built with
   * geometry only (mode "none").
   */
  transcribers: string[];
  /** Model that settles a disagreement between two transcribers. */
  tiebreak?: string;
  /** Model for the per-page structure pass (grouping clusters into annotations). */
  structure: string;
}

export const DEFAULT_MODELS: Omit<ModelsConfig, "anthropicApiKey" | "geminiApiKey"> = {
  transcribers: ["claude-haiku-5-5", "gemini-3.1-flash-lite"],
  tiebreak: "claude-sonnet-5-5",
  structure: "claude-sonnet-5-5",
};

export interface InterpretInput {
  item: {
    id: string;
    docId: string;
    title: string;
    kind: Kind;
    profile: Profile;
    revision: number;
    threadKey?: string;
    context?: unknown;
  };
  reviewId: string;
  doneVia: "done_box" | "plugin" | "api";
  layout: LayoutMap;
  regions: InkRegions;
  models: ModelsConfig;
  now: Date;
  /** PNG bytes of the overview image for a page (ink in colour, clusters numbered). */
  loadOverview(page: number): Promise<Uint8Array>;
  /** Ask press to cut and store these crops. Resolves when they are readable. */
  makeCrops(crops: CropRequest[]): Promise<void>;
  /** PNG bytes of a crop previously requested through `makeCrops`. */
  loadCrop(name: string): Promise<Uint8Array>;
}

export interface InterpretResult {
  review: Review;
  /** Same text as `review.summary_markdown`. */
  summaryMd: string;
  /** Highlights and notes in page order; produced for every profile, required for "read". */
  notesMd: string;
}

export type BuildReview = (input: InterpretInput) => Promise<InterpretResult>;
