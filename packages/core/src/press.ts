import { DEVICE_HEIGHT_PX, DEVICE_WIDTH_PX, type Rect } from "./geometry.ts";
import type { ContentType, Kind, Profile } from "./item.ts";
import type { InkRegions } from "./regions.ts";

/**
 * RPC contract of the `inkloop-press` Worker (apps/press), called by the hub
 * over a service binding. Press is stateless and holds no credentials. It reads
 * and writes the shared R2 bucket by key, so large payloads never cross the RPC
 * boundary. Keys come from `keys` in ./keys.ts.
 *
 * Every method is idempotent: calling it again with the same input overwrites
 * the same objects with the same bytes.
 */
export interface PressService {
  /**
   * Typeset the item's stored source into `doc.pdf`, `pages/pNNN.png` and
   * `layout.json`. Reads `keys.source(itemId, ext)`.
   */
  typeset(req: TypesetRequest): Promise<TypesetResult>;

  /**
   * Cheap look at a `.mark`: is there ink, on which pages, is a Done box marked.
   * Reads `keys.mark(itemId, markSha256)` and `keys.layout(itemId)`. Writes nothing.
   */
  inspectInk(req: { itemId: string; markSha256: string }): Promise<InkInspection>;

  /**
   * Full deterministic analysis for a review. Writes `regions.json`, one
   * overview PNG per inked page, and `annotated.pdf`. Returns the regions.
   */
  analyzeInk(req: { itemId: string; reviewId: string; markSha256: string }): Promise<InkRegions>;

  /**
   * Cut full-resolution crops (page + ink composited) and store them as PNGs
   * under the review's `crops/` folder.
   */
  crop(req: { itemId: string; reviewId: string; markSha256: string; crops: CropRequest[] }): Promise<{ written: string[] }>;
}

export interface TypesetRequest {
  itemId: string;
  docId: string;
  title: string;
  kind: Kind;
  profile: Profile;
  revision: number;
  contentType: ContentType;
  /** ISO date printed in the header, e.g. "2026-11-29". */
  date: string;
  /** Shown under the title when present, e.g. "github:owner/repo#12" or the article's site. */
  sourceLabel?: string;
}

export interface TypesetResult {
  pages: number;
  pdfBytes: number;
  /** Non-fatal problems worth recording on the item (dropped remote image, unsupported block...). */
  warnings: string[];
  /** Title found in the source (HTML `<title>`, front matter, leading H1), for items submitted without one. */
  sourceTitle?: string;
}

export interface InkInspection {
  status: "ok" | "empty";
  pagesWithInk: number[];
  done: boolean;
}

export interface CropRequest {
  /** File name to write under `crops/`, e.g. "a1.png". */
  name: string;
  page: number;
  rect_px: Rect;
}

/**
 * Limits of one `crop` call. Press refuses more crops than this, or crops
 * whose rectangles (clamped to the page) cover more pixels in total; callers
 * with more to cut split their requests.
 */
export const MAX_CROPS_PER_CALL = 64;
export const MAX_CROP_PIXELS_PER_CALL = 4 * DEVICE_WIDTH_PX * DEVICE_HEIGHT_PX;

/** Thrown (as the `message` of an Error) by press for input it refuses, so the hub can mark the item failed without retrying. */
export const PRESS_REJECT_PREFIX = "press-reject: ";
