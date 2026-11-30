import type { InkCluster, LayoutBlock } from "@inkloop/core";
import { rectPxToPt } from "@inkloop/core";

/**
 * Prompts for the three model calls. They are written to be read by the model
 * as a colleague would: what the material is, what the task is for, and the
 * conventions of the page. Literal transcription is the one point stated
 * firmly, because substituting a likely word for the written one is the
 * dominant failure of vision models on handwriting.
 */

const PAGE_CONVENTIONS = `The material is a document that was typeset, sent to an e-ink tablet, and marked up by hand with a stylus. The printed text is black. Everything the reader wrote or drew is shown in colour. A wide column on the right of each page is left free for notes.`;

export const STRUCTURE_SYSTEM = `You help turn a reader's pen marks on a printed page into a precise list of review comments. The list goes to someone who will revise the document, so each comment must say exactly which printed words it is about.

${PAGE_CONVENTIONS} In the image, each separate group of ink (a "cluster") is outlined with a box and labelled with its id, such as p1c3.

Your task is to group the clusters into annotations, meaning the units the reader meant as one comment, and to say what each one is about. Typical annotations:
- A mark on the printed text (a circle, underline, highlight, strike-through, cross-out, or a bracket beside some lines) together with the handwritten note that explains it. The note usually sits in the margin and is tied to the mark by an arrow or a line, or simply sits level with it.
- A mark on its own, such as an underline or a bracket with no words.
- A note on its own that is not tied to a specific mark. It may be in the margin, between printed lines, or anywhere else on the page, including open space between or below the printed blocks and far from any text. Writing is always meant to be read, so a note on its own is an annotation even when it seems unrelated to the text.

An arrow or leader line belongs to the annotation it connects; it is not an annotation by itself. Punctuation or a symbol written next to words (an exclamation mark, a question mark, an underline under the reader's own words) belongs to the same note, even when it is a separate cluster. A cluster belongs to at most one annotation. Leave a cluster out only when it is not writing and not a mark: a stray dot or stroke, or ink you cannot make sense of. It will be reported to the reader as unclassified ink, so nothing is lost.

For each annotation, give:
- cluster_ids: every cluster that forms it.
- note_cluster_ids: the clusters among those that contain handwritten words, numbers or symbols meant to be read. Do not transcribe them; a later step reads the writing from a close-up.
- kind: the main mark. For a note without a mark on the text, use margin_note when it is in the right-hand margin and inline_note when it is anywhere else on the page (between printed lines or in open space). Use arrow when the arrow itself is the instruction (for example "move this here").
- intent: delete (struck or crossed out, nothing written to replace it), replace (struck, with replacement words written), insert (a caret or arrow adding words), question (a question mark or a written question), approve (a tick, "yes", "good"), emphasize (an underline, highlight or circle with no note), comment (anything else). When unsure, use comment.
- block_id: the id of the printed block the annotation is about, from the list in the message. For a note on its own, the block it is written beside or just below; null when it is not near any printed block or not about printed text.
- quote: the printed words the mark covers, copied character for character from that block's text in the message rather than read from the image, so the quote can be found by searching the document. Keep it to the marked words. Use an empty string when the mark covers the whole block or no particular words. For a block listed with no text (a placed PDF page), read the marked words from the image.
- confidence: high when the grouping and the target are clear, medium when you chose between plausible readings, low when you are guessing.

List the annotations in reading order.`;

function fmtPt(n: number): string {
  return String(Math.round(n));
}

export function structureUserText(args: {
  page: number;
  pages: number;
  blocks: LayoutBlock[];
  clusters: InkCluster[];
}): string {
  const blockLines = args.blocks.length
    ? args.blocks.map((b) => {
        const lines = b.src ? `, source lines ${b.src.start_line}-${b.src.end_line}` : "";
        const text = b.text.trim() ? JSON.stringify(b.text) : "(no text available: read it from the image)";
        return `[${b.id}] ${b.type}${lines}, y ${fmtPt(b.y0)}-${fmtPt(b.y1)}\n${text}`;
      })
    : ["(none)"];
  const clusterLines = args.clusters.map((c) => {
    const r = rectPxToPt(c.bbox_px);
    const near = c.block_ids.length ? `overlaps ${c.block_ids.join(", ")}` : "overlaps no block";
    return `${c.id}  ${c.zone}  x ${fmtPt(r.x)} y ${fmtPt(r.y)} w ${fmtPt(r.w)} h ${fmtPt(r.h)}  ${near}`;
  });
  return [
    `Page ${args.page} of ${args.pages}. Positions are in points from the top-left corner of the page.`,
    "",
    "Printed blocks on this page:",
    ...blockLines,
    "",
    "Ink clusters (id, zone, box, printed blocks at the same height):",
    ...clusterLines,
  ].join("\n");
}

/**
 * How to read handwritten maths. A wrong formula that looks right is worse
 * than none, so the rules ask for the formula as written and for null over a
 * plausible guess, as for words.
 */
const MATH_RULES = `Mathematics: when the writing is a formula or contains one (fractions, powers, roots, Greek letters, sums, integrals, matrices, equations), also return latex: the whole reading again, with each formula in LaTeX between $ signs and any words as plain text, for example "$\\sin^2\\theta + \\cos^2\\theta = 1$" or "so $x = \\frac{1}{2}$ here". Put each line of a derivation on its own line. In text, give the plain reading as usual, writing the maths with ordinary characters (x^2, sqrt(2), θ, ≤). Write the formula the writer wrote, not the correct one: keep their mistakes, and do not simplify, finish a step, balance an equation or add a missing bracket or exponent. Write \\text{[?]} for a symbol you cannot read. If the formula as a whole cannot be read, return null for latex rather than a formula that merely looks right. When there is no mathematics, return null for latex.`;

export const TRANSCRIBE_SYSTEM = `You read handwriting. ${PAGE_CONVENTIONS} The image is a close-up of one handwritten note from such a page. Transcribe the coloured handwriting; ignore the printed text.

Write exactly what is written. Keep the writer's spelling, abbreviations, capitals, punctuation and symbols (write arrows as →), and keep code identifiers, file names and numbers exactly as written, for example snake_case, camelCase, getUser(), v2.1. Do not correct spelling, expand abbreviations, finish partial words, or swap an unusual word for a more likely one: a faithful reading of an odd word is worth more than a plausible guess. Start a new line where the writer did. Leave out words the writer crossed out.

If a single word cannot be read, write [?] in its place. If none of the writing can be read, return null for text. When a word could reasonably be read two ways, give the full text with the other reading as an alternative (at most two alternatives); otherwise leave alternatives empty.

${MATH_RULES}`;

export const TRANSCRIBE_USER = "Transcribe the handwriting in this image.";

/** For an answer box whose author said maths is expected (`answer math`). */
export const TRANSCRIBE_USER_MATH =
  "Transcribe the handwriting in this image. It answers a question that asks for mathematics, so it probably contains formulas; still write only what is there.";

export const TIEBREAK_SYSTEM = `You settle disagreements between two readings of the same handwriting. ${PAGE_CONVENTIONS} The image is a close-up of one handwritten note; the printed text is not part of the note.

Look at the writing itself and give the correct reading. It may be one of the readings you are shown, a reading of your own when both are wrong, or null when the writing cannot be read. Follow the writing literally: keep the writer's spelling, abbreviations, symbols and code identifiers as written, and do not correct or complete words. Write [?] for a single word you cannot read.

${MATH_RULES}`;

export function tiebreakUserText(readings: { text: string | null; latex?: string | null }[]): string {
  const lines = readings.map((r, i) => {
    const text = r.text === null ? "(unreadable)" : JSON.stringify(r.text);
    return `Reading ${String.fromCharCode(65 + i)}: ${text}${r.text !== null && r.latex ? `, as LaTeX: ${JSON.stringify(r.latex)}` : ""}`;
  });
  return ["The readings disagree:", ...lines, "", "What does the handwriting say?"].join("\n");
}
