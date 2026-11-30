import { z } from "zod";
import { Rect } from "./geometry.ts";

/**
 * The layout map is written by the typesetter next to every PDF. It is what lets
 * ink (pixels) be tied back to printed content (source lines, form fields)
 * without re-reading the PDF.
 */

/** One printed top-level block (paragraph, heading, list, table, code block...) on one page. */
export const LayoutBlock = z.object({
  /** Stable within the document, e.g. "b12". A block split across pages appears once per page with the same id. */
  id: z.string(),
  /** 1-based page number. */
  page: z.number().int().positive(),
  /** Vertical extent on that page, in pt from the top. */
  y0: z.number(),
  y1: z.number(),
  /** mdast node type: "paragraph", "heading", "list", "table", "code", "blockquote"... "page" for a placed PDF page. */
  type: z.string(),
  /** 1-based inclusive line range in the submitted source. Absent for placed PDFs. */
  src: z.object({ start_line: z.number().int().positive(), end_line: z.number().int().positive() }).optional(),
  /** Plain text of the whole block (not just this page's part). Empty for placed PDFs. */
  text: z.string(),
});
export type LayoutBlock = z.infer<typeof LayoutBlock>;

export const FieldKind = z.enum([
  /** Footer box on every page; ink in any of them finishes the item. */
  "done",
  /** A task-list item (`- [ ]`). */
  "checkbox",
  /** A ruled box for a handwritten answer (fenced `answer` block). */
  "answer",
]);
export type FieldKind = z.infer<typeof FieldKind>;

export const LayoutField = z.object({
  /** Stable within the document, e.g. "done-p3", "cb7", "ans2". */
  id: z.string(),
  kind: FieldKind,
  page: z.number().int().positive(),
  /** The box to hit-test, in pt. */
  rect_pt: Rect,
  /** Printed text that belongs to the field (the task text, the question). */
  label: z.string(),
  /** Block this field sits in, when it sits in one. */
  block_id: z.string().optional(),
  /** For checkboxes: whether the source had it pre-checked (`- [x]`). */
  prechecked: z.boolean().optional(),
  /** For answer boxes: the author said maths is expected (`answer math` in the info string). */
  math: z.boolean().optional(),
});
export type LayoutField = z.infer<typeof LayoutField>;

export const LayoutMap = z.object({
  schema: z.literal("inkloop.layout.v1"),
  doc_id: z.string(),
  pages: z.number().int().positive(),
  page_size_pt: z.object({ w: z.number(), h: z.number() }),
  /** Device pixels per pt used for the page PNGs (4.1666 on the Manta). */
  px_per_pt: z.number(),
  /** x in pt where the text column ends and the note margin starts. */
  text_right_edge_pt: z.number(),
  blocks: z.array(LayoutBlock),
  fields: z.array(LayoutField),
});
export type LayoutMap = z.infer<typeof LayoutMap>;

export function blocksOnPage(layout: LayoutMap, page: number): LayoutBlock[] {
  return layout.blocks.filter((b) => b.page === page);
}

export function fieldsOnPage(layout: LayoutMap, page: number): LayoutField[] {
  return layout.fields.filter((f) => f.page === page);
}
