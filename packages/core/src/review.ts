import { z } from "zod";
import { Rect } from "./geometry.ts";
import { FieldKind } from "./layout.ts";
import { FieldState } from "./regions.ts";

/**
 * `inkloop.review.v2`: what goes back to an agent (review profile) or into
 * Nicholas's notes (read profile).
 *
 * Rule: every value that did not come from geometry says where it came from and
 * how sure it is. Nothing guessed is presented as fact.
 */

export const Confidence = z.enum(["high", "medium", "low"]);
export type Confidence = z.infer<typeof Confidence>;

/** "geometry" (deterministic), "model:<id>" (one model), "models:agree" / "models:tiebreak" (several). */
export const Provenance = z.string();

export const Transcription = z.object({
  /** null when the handwriting could not be read. Never a guess. */
  text: z.string().nullable(),
  /**
   * The same reading with its mathematics as LaTeX between `$` delimiters
   * (`$\sin^2\theta + \cos^2\theta = 1$`, or words with `$x^2$` inside), present
   * only when the writing is or contains a formula. `text` stays the plain
   * reading. `confidence` covers both: the models must agree on the LaTeX too.
   */
  latex: z.string().optional(),
  confidence: Confidence,
  source: Provenance,
  /** Other readings that were proposed (by another model, or as alternatives). */
  alternatives: z.array(z.string()).default([]),
});
export type Transcription = z.infer<typeof Transcription>;

export const AnnotationKind = z.enum([
  "circle",
  "underline",
  "highlight",
  "strike",
  "cross_out",
  "bracket",
  "arrow",
  "margin_note",
  "inline_note",
  "other",
]);
export type AnnotationKind = z.infer<typeof AnnotationKind>;

/** What the reviewer seems to want. "comment" is the safe default. */
export const Intent = z.enum(["delete", "replace", "insert", "comment", "question", "approve", "emphasize"]);
export type Intent = z.infer<typeof Intent>;

export const Target = z.object({
  page: z.number().int().positive(),
  /** Layout block the mark is on, when known. */
  block_id: z.string().optional(),
  /** Lines in the submitted source, 1-based inclusive. Absent for placed PDFs. */
  source_lines: z.object({ start_line: z.number().int(), end_line: z.number().int() }).optional(),
  /** The printed words that were marked. */
  quote: z.string().optional(),
  /** True when `quote` was found verbatim in the block's text (or, for placed PDFs, could not be checked: then false). */
  quote_verified: z.boolean().default(false),
  /** Printed text around the quote, to disambiguate it. */
  context: z.string().optional(),
  /** Where the ink is, in pt. */
  region_pt: Rect,
});
export type Target = z.infer<typeof Target>;

export const Annotation = z.object({
  /** "a1", "a2"... in reading order. */
  id: z.string(),
  kind: AnnotationKind,
  intent: Intent,
  /** Confidence in kind + intent + target together. */
  confidence: Confidence,
  source: Provenance,
  target: Target,
  /** The handwritten note attached to this mark, if any. */
  note: Transcription.optional(),
  /** Ink cluster ids (see regions.json) that make up this annotation. */
  cluster_ids: z.array(z.string()),
  /** File name under the review's `crops/` folder showing the mark, the note and the printed text. */
  crop: z.string(),
});
export type Annotation = z.infer<typeof Annotation>;

export const FieldAnswer = z.object({
  field_id: z.string(),
  kind: FieldKind,
  label: z.string(),
  page: z.number().int().positive(),
  /** Checkboxes and Done boxes: the reviewer's ink in the box. */
  state: FieldState.optional(),
  /**
   * Checkboxes: the source already had it checked (`- [x]`), so it was printed
   * with a tick. `state` still describes only the reviewer's ink.
   */
  prechecked: z.boolean().optional(),
  /** Answer boxes. */
  answer: Transcription.optional(),
  /** Crop of the field, present for answers and for ambiguous checkboxes. */
  crop: z.string().optional(),
});
export type FieldAnswer = z.infer<typeof FieldAnswer>;

export const Unclassified = z.object({
  cluster_id: z.string(),
  page: z.number().int().positive(),
  region_pt: Rect,
  crop: z.string(),
});
export type Unclassified = z.infer<typeof Unclassified>;

export const Review = z.object({
  schema: z.literal("inkloop.review.v2"),
  review_id: z.string(),
  item_id: z.string(),
  created_at: z.string(),
  doc: z.object({
    doc_id: z.string(),
    title: z.string(),
    kind: z.string(),
    profile: z.enum(["review", "read"]),
    revision: z.number().int().positive(),
    thread_key: z.string().optional(),
    pages: z.number().int().positive(),
  }),
  /** Opaque value the submitter attached to the item, returned untouched. */
  context: z.unknown().optional(),
  /** How Done was signalled. */
  done_via: z.enum(["done_box", "plugin", "api"]),
  mark_sha256: z.string(),
  fields: z.array(FieldAnswer),
  annotations: z.array(Annotation),
  /** Ink no model could place. Always returned, never dropped. */
  unclassified: z.array(Unclassified),
  /** Paste-ready markdown summary of the whole review. */
  summary_markdown: z.string(),
  /** Models used and how ("two-model", "single-model", "none"). */
  generator: z.object({
    mode: z.enum(["two-model", "single-model", "none"]),
    models: z.array(z.string()),
    version: z.string(),
  }),
  /** File names available under the review folder. */
  artifacts: z.object({
    annotated_pdf: z.string(),
    summary: z.string(),
    notes: z.string().optional(),
    crops: z.array(z.string()),
  }),
});
export type Review = z.infer<typeof Review>;
