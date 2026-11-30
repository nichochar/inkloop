import type { Annotation, AnnotationKind, FieldAnswer, Intent, LayoutBlock, LayoutMap, Review, Target, Transcription } from "@inkloop/core";
import { AMBIGUOUS_CONTEXT } from "./quote.ts";
import { NO_ANSWER_SOURCE } from "./transcribe.ts";

/**
 * Three renderings of a review:
 * - `renderSummary`: plain markdown for an agent (prompt attachment, `summary.md`).
 *   Quoted text stays literal so code identifiers reach the agent exactly.
 * - `renderPrComment`: the same content shaped for a GitHub comment.
 * - `renderNotes`: the reader's highlights and notes, by page, without machinery.
 *
 * Handwriting and printed quotes are untrusted text. Everywhere they are
 * flattened to one line, so they can never start a heading, list, fence or
 * quote of their own. In the PR comment they also go in code spans, which
 * GitHub never turns into mentions, issue links, autolinks or HTML.
 */

export interface RenderOptions {
  /** Lets the renderer look up blocks (placed PDF pages, whole-block marks, lines beside unclassified ink). */
  layout?: LayoutMap;
  /** Things that went differently from the configured setup during this run (summary only). */
  notices?: string[];
}

const KIND: Record<AnnotationKind, string> = {
  circle: "circled",
  underline: "underlined",
  highlight: "highlighted",
  strike: "struck through",
  cross_out: "crossed out",
  bracket: "bracketed",
  arrow: "arrow",
  margin_note: "margin note",
  inline_note: "handwritten note",
  other: "mark",
};

const INTENT: Record<Intent, string> = {
  delete: "delete",
  replace: "replace",
  insert: "insert",
  comment: "comment",
  question: "question",
  approve: "approve",
  emphasize: "emphasize",
};

// ---------------------------------------------------------------- text safety

/** One line, single spaces. Margin notes wrap at the narrow column, so the writer's line breaks are layout, not meaning. */
function flat(s: string): string {
  return s.replace(/[\s\u2028\u2029]+/g, " ").trim();
}

/**
 * A GitHub code span that no content can close: the fence is one backtick
 * longer than any run inside, and padded when the content touches a backtick.
 */
export function codeSpan(s: string): string {
  const text = flat(s);
  if (!text) return "(empty)";
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/**
 * Printed labels and titles in GitHub markdown, kept readable: formatting
 * characters are escaped, and a zero-width space breaks every pattern GitHub
 * would turn into a notification or link (@user, #12, GH-12, URLs, commit SHAs).
 */
function defang(s: string): string {
  return flat(s)
    .replace(/[\\`*_[\]<>|~&]/g, (c) => `\\${c}`)
    .replace(/@/g, "@\u200B")
    .replace(/#(?=\d)/g, "#\u200B")
    .replace(/\b(GH)-(?=\d)/gi, "$1-\u200B")
    .replace(/:\/\//g, ":/\u200B/")
    .replace(/\bwww\./gi, (m) => `${m.slice(0, 3)}\u200B.`)
    .replace(/\b[0-9a-f]{7,}\b/gi, (m) => `${m.slice(0, 4)}\u200B${m.slice(4)}`);
}

/** Markdown for the reader's notes: inline formatting escaped, and nothing at the start that would open a block. */
function notesText(s: string): string {
  return flat(s)
    .replace(/[\\`*_[\]<>~|]/g, (c) => `\\${c}`)
    .replace(/^(#{1,6}|[-+=])(?=\s|$|[-=])/, "\\$1")
    .replace(/^(\d{1,9})([.)])/, "$1\\$2");
}

// ---------------------------------------------------------------- shared pieces

function lineRange(t: Pick<Target, "source_lines">): string | undefined {
  const s = t.source_lines;
  if (!s) return undefined;
  return s.start_line === s.end_line ? `L${s.start_line}` : `L${s.start_line}-L${s.end_line}`;
}

function where(a: Annotation): string {
  const lines = lineRange(a.target);
  return lines ? `p${a.target.page}, ${lines}` : `p${a.target.page}`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function confidenceNote(c: Transcription["confidence"]): string {
  return c === "high" ? "" : ` (${c} confidence)`;
}

/** What to say about a note whose text is null. */
function missingNote(t: Transcription): string {
  if (t.source === "none") return "not transcribed (no handwriting model configured)";
  if (t.source === NO_ANSWER_SOURCE) return "not transcribed (the models gave no answer)";
  return "unreadable";
}

function blockOf(a: Annotation, layout: LayoutMap | undefined): LayoutBlock | undefined {
  if (!layout || !a.target.block_id) return undefined;
  return layout.blocks.find((b) => b.id === a.target.block_id && b.page === a.target.page);
}

type QuoteStatus = "verified" | "not-found" | "image" | "unchecked";

/** Why a quote is or is not confirmed. A placed PDF page has no text to check against; any other block was checked. */
function quoteStatus(a: Annotation, layout: LayoutMap | undefined): QuoteStatus {
  if (a.target.quote_verified) return "verified";
  const block = blockOf(a, layout);
  if (block) return block.type === "page" || !block.text.trim() ? "image" : "not-found";
  return "unchecked";
}

const CAVEAT: Record<QuoteStatus, string> = {
  verified: "",
  "not-found": "not found in the printed text; check the crop",
  image: "read from the page image, not checked against text",
  unchecked: "not confirmed against the printed text; check the crop",
};

function ambiguousCount(a: Annotation): number | undefined {
  const m = a.target.context ? AMBIGUOUS_CONTEXT.exec(a.target.context) : null;
  return m ? Number(m[1]) : undefined;
}

/** Said once wherever a reading carries LaTeX: a formula that looks right can still be a misreading. */
const MATH_CAVEAT = "LaTeX is a model's reading of handwritten maths, held to the same confidence as the words; check it against the crop before relying on it.";

function hasLatex(review: Review): boolean {
  return transcriptions(review).some((t) => t.latex !== undefined && t.text !== null);
}

/** Every transcription in the review: notes on annotations and written answers. */
function transcriptions(review: Review): Transcription[] {
  return [...review.annotations.flatMap((a) => (a.note ? [a.note] : [])), ...review.fields.flatMap((f) => (f.answer ? [f.answer] : []))];
}

/** What actually happened to the handwriting, which can differ from the configured mode when a model gave no answer. */
function readingSentence(review: Review): string {
  const g = review.generator;
  const ts = transcriptions(review);
  const total = ts.length;
  const both = ts.filter((t) => t.source === "models:agree" || t.source === "models:tiebreak" || t.source === "models:disagree").length;
  const single = ts.filter((t) => t.source.startsWith("model:")).length;
  const failed = ts.filter((t) => t.source === NO_ANSWER_SOURCE).length;
  if (total === 0) return g.mode === "two-model" ? "Set up for two models per note; there was no handwriting to read." : "There was no handwriting to read.";
  const parts: string[] = [];
  if (g.mode === "two-model") {
    parts.push(`Two models read ${both} of ${total} handwritten ${total === 1 ? "note" : "notes"}`);
    if (single) parts.push(`${single} ${single === 1 ? "was" : "were"} read by one model only because the other gave no answer`);
  } else {
    parts.push(`One model read ${single} of ${total} handwritten ${total === 1 ? "note" : "notes"} (single-model setup)`);
  }
  if (failed) parts.push(`${failed} got no answer from any model`);
  return `${parts.join("; ")}.`;
}

function modelsLine(review: Review): string {
  const g = review.generator;
  if (g.mode === "none") {
    return "No handwriting model was configured: marks were grouped by position only and notes are not transcribed. The crops show the ink.";
  }
  return `Models: ${g.models.join(", ")}. ${readingSentence(review)}`;
}

function countsLine(review: Review): string {
  const fields = review.fields.filter((f) => f.kind !== "done").length;
  const parts = [plural(review.annotations.length, "annotation")];
  if (fields) parts.push(plural(fields, "form field"));
  if (review.unclassified.length) parts.push(plural(review.unclassified.length, "unclassified mark"));
  return parts.join(", ");
}

function nearLines(layout: LayoutMap | undefined, page: number, y: number, h: number): string | undefined {
  if (!layout) return undefined;
  const hits = layout.blocks.filter((b) => b.page === page && b.src && b.y0 < y + h && y < b.y1);
  if (!hits.length) return undefined;
  const start = Math.min(...hits.map((b) => b.src!.start_line));
  const end = Math.max(...hits.map((b) => b.src!.end_line));
  return lineRange({ source_lines: { start_line: start, end_line: end } });
}

/** How one renderer shows untrusted text and crop references. */
interface Style {
  label(s: string): string;
  quoted(s: string): string;
  crop(name: string): string;
}

function fieldLine(f: FieldAnswer, st: Style): string {
  const label = st.label(f.label) || f.field_id;
  if (f.kind === "checkbox") {
    if (f.state === "ambiguous") {
      return `[?] ${label} (p${f.page}): unclear mark, see ${st.crop(f.crop ?? "")}${f.prechecked ? "; it was printed checked" : ""}`;
    }
    if (f.prechecked) return `[x] ${label} (p${f.page}, printed checked${f.state === "marked" ? ", ticked again" : ""})`;
    if (f.state === "marked") return `[x] ${label} (p${f.page})`;
    return `[ ] ${label} (p${f.page})`;
  }
  if (f.kind === "answer") {
    const head = `${label} (p${f.page})`;
    if (!f.answer) return `${head}: no answer written`;
    const a = f.answer;
    if (a.text === null) return `${head}: ${missingNote(a)}, see ${st.crop(f.crop ?? "")}`;
    const latex = a.latex ? `, as LaTeX ${st.quoted(a.latex)}` : "";
    return `${head}: ${st.quoted(a.text)}${latex}${confidenceNote(a.confidence)}, ${st.crop(f.crop ?? "")}`;
  }
  return `Done box (p${f.page}): ${f.state}`;
}

/** Handwriting that is not a mark on the text. */
const NOTE_KINDS: ReadonlySet<AnnotationKind> = new Set(["margin_note", "inline_note"]);

/** How sure the structure is, worded for a mark or for a note that marks nothing. */
function structureConfidence(a: Annotation): string {
  if (a.confidence === "high") return "";
  return NOTE_KINDS.has(a.kind) ? ` (${a.confidence} confidence about what it refers to)` : ` (${a.confidence} confidence about the mark and its target)`;
}

/**
 * Where a note that marks nothing sits, when its line numbers alone would
 * mislead: written above or below the block it is tied to, or away from all
 * printed text. Nothing for a note level with its block or one that quotes words.
 */
function notePlacement(a: Annotation, layout: LayoutMap | undefined): string | undefined {
  if (!NOTE_KINDS.has(a.kind) || a.target.quote) return undefined;
  if (!a.target.block_id) return "written on its own, away from the printed text";
  const block = blockOf(a, layout);
  if (!block) return undefined;
  const r = a.target.region_pt;
  const what = lineRange(a.target) ?? "the printed block";
  if (r.y + r.h <= block.y0) return `written above ${what}`;
  if (r.y >= block.y1) return `written below ${what}`;
  return undefined;
}

// ---------------------------------------------------------------- summary.md

const summaryStyle: Style = { label: flat, quoted: (s) => `"${flat(s)}"`, crop: (n) => `crop ${n}` };

export function renderSummary(review: Review, opts: RenderOptions = {}): string {
  const d = review.doc;
  const q = summaryStyle.quoted;
  const out: string[] = [];
  out.push(`# Handwritten review: ${flat(d.title)}`, "");
  out.push(`Doc ${d.doc_id}, revision ${d.revision}, ${plural(d.pages, "page")}. ${countsLine(review)}.`);
  out.push(modelsLine(review));
  for (const n of opts.notices ?? []) out.push(`Run note: ${flat(n)}.`);
  if (review.generator.mode !== "none") {
    out.push("Note texts are model readings of handwriting; the crop images are the ground truth. Confidence is shown only where it is not high.");
    if (hasLatex(review)) out.push(MATH_CAVEAT);
  }
  out.push("");

  out.push("## Annotations", "");
  if (review.annotations.length === 0) out.push("No marks on the text.", "");
  review.annotations.forEach((a, i) => {
    out.push(`${i + 1}. **${a.id}** (${where(a)}): ${KIND[a.kind]}, intent: ${INTENT[a.intent]}${structureConfidence(a)}`);
    const placement = notePlacement(a, opts.layout);
    if (placement) out.push(`   Where: ${placement}`);
    if (a.target.quote) {
      const caveat = CAVEAT[quoteStatus(a, opts.layout)];
      out.push(`   Marked: ${q(a.target.quote)}${caveat ? ` (${caveat})` : ""}`);
    }
    const n = ambiguousCount(a);
    if (n !== undefined) out.push(`   Where: these words appear ${n} times in the block; the crop shows which one was marked`);
    else if (a.target.context) out.push(`   In: ${q(a.target.context)}`);
    if (a.note) {
      const t = a.note;
      if (t.text === null) out.push(`   Note: ${missingNote(t)}, see crop`);
      else {
        const alts = t.alternatives.length ? `; also read as ${t.alternatives.map(q).join(", ")}` : "";
        out.push(`   Note: ${q(t.text)}${confidenceNote(t.confidence)}${alts}`);
        if (t.latex) out.push(`   As LaTeX: ${q(t.latex)}${confidenceNote(t.confidence)}`);
      }
    }
    out.push(`   Crop: ${a.crop}`, "");
  });

  const fields = review.fields.filter((f) => f.kind !== "done");
  if (fields.length) {
    out.push("## Form answers", "");
    for (const f of fields) out.push(`- ${fieldLine(f, summaryStyle)}`);
    out.push("");
  }

  if (review.unclassified.length) {
    out.push("## Unclassified ink", "", "Ink that could not be tied to a mark or a note:");
    for (const u of review.unclassified) {
      const near = nearLines(opts.layout, u.page, u.region_pt.y, u.region_pt.h);
      out.push(`- p${u.page}${near ? `, beside ${near}` : ""}: ${u.crop}`);
    }
    out.push("");
  }
  return out.join("\n").trimEnd() + "\n";
}

// ---------------------------------------------------------------- PR comment

export function renderPrComment(review: Review, opts: { cropUrl?: (name: string) => string } & RenderOptions = {}): string {
  const link = (name: string) => (opts.cropUrl ? `[crop](${opts.cropUrl(name)})` : `crop ${codeSpan(name)}`);
  const style: Style = { label: defang, quoted: codeSpan, crop: link };
  const d = review.doc;
  const out: string[] = [];
  out.push(`<!-- inkloop:review ${review.review_id.replace(/[^\w-]/g, "")} -->`);
  out.push(`### Handwritten review: ${defang(d.title)}`, "");
  out.push(`Revision ${d.revision} · ${countsLine(review)}`, "");

  review.annotations.forEach((a) => {
    const lines = lineRange(a.target);
    const head = [`**${a.id}**`, lines ?? `page ${a.target.page}`, `${KIND[a.kind]} → ${INTENT[a.intent]}`];
    const placement = notePlacement(a, opts.layout);
    if (placement) head.push(`_${placement}_`);
    if (a.confidence !== "high") head.push(`_${a.confidence} confidence_`);
    out.push(head.join(" · "));
    if (a.target.quote) {
      out.push(`> ${codeSpan(a.target.quote)}`);
      const caveat = CAVEAT[quoteStatus(a, opts.layout)];
      const n = ambiguousCount(a);
      const subs = [caveat, n !== undefined ? `these words appear ${n} times in the block; the crop shows which one` : ""].filter(Boolean);
      if (subs.length) out.push(">", `> <sub>${subs.join(". ")}</sub>`);
    }
    out.push("");
    const tail: string[] = [];
    if (a.note) {
      const t = a.note;
      if (t.text === null) tail.push(`**Note:** _${missingNote(t)}_`);
      else {
        let s = `**Note:** ${codeSpan(t.text)}`;
        if (t.latex) s += ` · **As LaTeX:** ${codeSpan(t.latex)}`;
        if (t.confidence !== "high") s += ` _(${t.confidence} confidence)_`;
        if (t.alternatives.length) s += ` _(also read as: ${t.alternatives.map(codeSpan).join(", ")})_`;
        tail.push(s);
      }
    }
    tail.push(link(a.crop));
    out.push(tail.join(" · "), "");
  });

  const fields = review.fields.filter((f) => f.kind !== "done");
  if (fields.length) {
    out.push("#### Form answers", "");
    for (const f of fields) out.push(`- ${fieldLine(f, style)}`);
    out.push("");
  }

  if (review.unclassified.length) {
    out.push("#### Unclassified ink", "");
    for (const u of review.unclassified) {
      const near = nearLines(opts.layout, u.page, u.region_pt.y, u.region_pt.h);
      out.push(`- page ${u.page}${near ? `, beside ${near}` : ""} · ${link(u.crop)}`);
    }
    out.push("");
  }

  const models =
    review.generator.mode === "none" ? "No handwriting model configured." : `${review.generator.models.join(", ")}. ${readingSentence(review)}`;
  out.push(
    `<sub>Doc ${defang(d.doc_id)} · ${models} Notes are model readings of handwriting; the crops are the ground truth. Confidence is shown where it is not high.${hasLatex(review) ? ` ${MATH_CAVEAT}` : ""}</sub>`,
  );
  return out.join("\n") + "\n";
}

// ---------------------------------------------------------------- notes.md

const MARKS_TEXT: ReadonlySet<AnnotationKind> = new Set(["circle", "underline", "highlight", "bracket"]);

/** The printed text an annotation stands for in the reader's notes. */
function markedText(a: Annotation, layout: LayoutMap | undefined): { text: string; caveat: string } | undefined {
  if (a.target.quote) {
    const status = quoteStatus(a, layout);
    const caveat = status === "verified" ? "" : status === "image" ? " _(wording read from the page image)_" : " _(approximate)_";
    return { text: a.target.quote, caveat };
  }
  // A bracket or circle around a whole paragraph has no quote: the paragraph is what was marked.
  const block = MARKS_TEXT.has(a.kind) ? blockOf(a, layout) : undefined;
  if (block?.text.trim()) return { text: block.text, caveat: "" };
  return undefined;
}

export function renderNotes(review: Review, opts: RenderOptions = {}): string {
  const out: string[] = [`# ${notesText(review.doc.title)}`, ""];
  const date = new Date(review.created_at);
  const when = Number.isNaN(date.getTime())
    ? ""
    : ` from ${date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}`;
  out.push(`Highlights and notes${when}.`, "");
  if (hasLatex(review)) out.push(`_${MATH_CAVEAT}_`, "");

  const pages = [...new Set([...review.annotations.map((a) => a.target.page), ...review.unclassified.map((u) => u.page)])].sort(
    (a, b) => a - b,
  );
  if (pages.length === 0) out.push("No highlights or notes.", "");

  for (const page of pages) {
    out.push(`## Page ${page}`, "");
    let silent = review.unclassified.filter((u) => u.page === page).length;
    for (const a of review.annotations.filter((x) => x.target.page === page)) {
      const marked = markedText(a, opts.layout);
      const note = a.note;
      if (!marked && !note) {
        silent++;
        continue;
      }
      if (marked) out.push(`> ${notesText(marked.text)}${marked.caveat}`, "");
      if (note) {
        if (note.text === null) out.push("_(handwritten note, not legible; see the annotated PDF)_", "");
        else {
          out.push(`${notesText(note.text)}${note.confidence === "low" ? " _(uncertain reading)_" : ""}`, "");
          if (note.latex) out.push(`LaTeX: ${codeSpan(note.latex)}${confidenceNote(note.confidence)}`, "");
        }
      }
    }
    if (silent) {
      out.push(`_${silent === 1 ? "One more mark" : `${silent} more marks`} on this page without text; see the annotated PDF._`, "");
    }
  }

  const answers = review.fields.filter((f) => f.kind !== "done");
  if (answers.length) {
    out.push("## Answers", "");
    for (const f of answers) {
      const label = notesText(f.label) || f.field_id;
      if (f.kind === "checkbox") {
        const box = f.state === "ambiguous" ? "[?]" : f.state === "marked" || f.prechecked ? "[x]" : "[ ]";
        out.push(`- ${box} ${label}`);
      } else {
        const a = f.answer;
        const text = !a
          ? "_(no answer)_"
          : a.text === null
            ? "_(not legible; see the annotated PDF)_"
            : `${notesText(a.text)}${a.latex ? ` (LaTeX: ${codeSpan(a.latex)})` : ""}${a.confidence === "low" ? " _(uncertain reading)_" : a.latex ? confidenceNote(a.confidence) : ""}`;
        out.push(`- **${label}** ${text}`);
      }
    }
    out.push("");
  }
  return out.join("\n").trimEnd() + "\n";
}
