import { z } from "zod";
import { Rect } from "./geometry.ts";

/**
 * Output of deterministic ink analysis (`packages/ink`). Geometry only: nothing
 * in here comes from a model.
 */

export const FieldState = z.enum(["empty", "marked", "ambiguous"]);
export type FieldState = z.infer<typeof FieldState>;

/** Result of hit-testing one layout field against the ink. */
export const FieldHit = z.object({
  field_id: z.string(),
  state: FieldState,
  /** Fraction of the field's (inset) rect covered by ink, 0..1. */
  coverage: z.number(),
});
export type FieldHit = z.infer<typeof FieldHit>;

/** A group of nearby ink on one page. */
export const InkCluster = z.object({
  /** Unique within the review, e.g. "p2c3". This is the number drawn on overview images. */
  id: z.string(),
  page: z.number().int().positive(),
  /** Bounding box in device px. */
  bbox_px: Rect,
  /** Count of ink pixels. */
  ink_px: z.number().int().nonnegative(),
  /** "margin" when the cluster lies mostly in the note margin, "body" when mostly over printed text, "both" when it spans. */
  zone: z.enum(["margin", "body", "both"]),
  /** Ids of layout blocks whose y-range the cluster overlaps, nearest first. */
  block_ids: z.array(z.string()),
});
export type InkCluster = z.infer<typeof InkCluster>;

export const InkRegions = z.object({
  schema: z.literal("inkloop.regions.v1"),
  /** sha256 (hex) of the `.mark` bytes this was computed from. */
  mark_sha256: z.string(),
  /** "empty" when the sidecar has no ink at all. */
  status: z.enum(["ok", "empty"]),
  /** 1-based pages that carry ink. */
  pages_with_ink: z.array(z.number().int().positive()),
  /** True when any Done field is marked. */
  done: z.boolean(),
  fields: z.array(FieldHit),
  /** Ink that is not inside a field. */
  clusters: z.array(InkCluster),
  device: z
    .object({ signature: z.string().optional(), equipment: z.string().optional(), width: z.number(), height: z.number() })
    .optional(),
});
export type InkRegions = z.infer<typeof InkRegions>;
