import type {
  Blockquote,
  Code,
  Definition,
  FootnoteDefinition,
  Heading,
  Image,
  List,
  ListItem,
  Nodes,
  PhrasingContent,
  Root,
  RootContent,
  Table,
} from "mdast";
import type { InlineMath, Math } from "mdast-util-math";
import { diagram, MAX_DIAGRAMS } from "./diagram.ts";
import { imageInfo } from "./images.ts";
import { MAX_DOCUMENT_FORMULAS, MAX_DOCUMENT_MATH_CHARS, texToTypst } from "./math.ts";
import { BODY_SIZE_PT, TEXT_WIDTH_PT } from "./template.ts";
import { breakLongWords, seq, smartQuotes, str } from "./typst.ts";

/** A top-level block as emitted, before layout tells us where it landed. */
export interface EmittedBlock {
  id: string;
  type: string;
  src?: { start_line: number; end_line: number };
  text: string;
}

export interface EmittedField {
  id: string;
  kind: "checkbox" | "answer";
  label: string;
  block_id: string;
  prechecked?: boolean;
  /** Answer boxes: the info string says maths is expected (`answer math`). */
  math?: boolean;
}

/** One top-level Typst expression of the body, in order. */
export interface Statement {
  code: string;
  /** Layout cost estimate used to size compilation chunks: code length, more for tables. */
  weight: number;
  /** Starts a section: a good place to start a new compilation chunk. */
  heading: boolean;
  /** Footnotes emitted before this statement, so a chunk can continue the numbering. */
  footnotesBefore: number;
  /** Must be laid out with the statement before it (an answer box and its question): never start a chunk here. */
  keepWithPrevious?: boolean;
}

export interface Emitted {
  /** The body, starting with the title block. */
  statements: Statement[];
  blocks: EmittedBlock[];
  fields: EmittedField[];
  /** Virtual files referenced by the body (decoded inline images). */
  files: Map<string, Uint8Array>;
  warnings: string[];
  /** Region id of the printed title when it stands for a source heading. */
  titleBlockId?: string;
  /** Source line of each formula, by formula number (the N of its `mN` marker and `mathfit-N` region). */
  formulaLines: (number | undefined)[];
}

export interface EmitOptions {
  /** Keep individual steps and short sections of a lesson on one page. */
  explainer?: boolean;
  /** A leading H1 printed as the document title instead of as a heading. */
  titleNode?: Heading;
  /** Promote headings by one level (the title was the only H1). */
  shiftHeadings?: boolean;
  /** Emit no images at all (retry after an image broke compilation). */
  noImages?: boolean;
  /** Record source line ranges (false when lines would not match the submitted source). */
  sourceLines?: boolean;
  /** Formulas (by number) to print as LaTeX source, with the reason: Typst rejected them. */
  mathSource?: ReadonlyMap<number, string>;
  /** Print every formula as LaTeX source (retry after a compile error that could not be traced to one). */
  noMath?: boolean;
}

// Deeper nesting than this adds nothing on paper and risks exhausting the
// engine's stack on hostile input; deeper levels are flattened.
const MAX_BLOCK_DEPTH = 8;
const MAX_INLINE_DEPTH = 24;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/**
 * Rasterising a page resamples each image to its printed size through a float
 * buffer (~16 bytes per source pixel, ~30 MB at this cap), and the decoded
 * images stay alive with the document. The text column is 1312 device px wide,
 * so more pixels add little on paper; the per-document total keeps a gallery
 * in budget.
 */
export const MAX_IMAGE_PIXELS = 1_200_000;
export const MAX_DOCUMENT_IMAGE_PIXELS = 4_000_000;
/** Typst code per run when one long block (table, code, quote, paragraph) is emitted in pieces. */
const RUN_CODE = 6000;
/** Plain text per piece of a giant paragraph. */
const PARA_PIECE = 3000;
/** Beyond this a table cannot be read on the page; it is printed as text instead. */
const MAX_TABLE_COLUMNS = 24;
/** Layout cost relative to prose of the same code length: grids are costly per cell, raw text per line. */
const WEIGHT: Partial<Record<RootContent["type"], number>> = { table: 6, code: 3, math: 3 };
const MAX_ANSWER_LINES = 20;
const SHORT_URL = 60;
// Long lists are emitted in runs of this many items (same block id), so a
// compilation chunk never has to hold a 5000-item list at once.
const LIST_RUN = 50;
/** Formulas named one by one in warnings; the rest are counted. */
const MATH_WARNINGS = 8;
/** Label over a display formula printed as source. */
const MATH_SOURCE_LABEL = "LaTeX, not typeset";


export function emit(root: Root, options: EmitOptions = {}): Emitted {
  return new Emitter(root, options).run();
}

/**
 * Makes the last statement stick to whatever comes next, so an answer box is
 * never separated from the question printed above it. Only the last piece of a
 * block emitted in pieces is kept, so a long block still breaks normally.
 * Headings are sticky already, and the title block always opens page 1.
 */
function keepLast(statements: Statement[]): void {
  const last = statements.at(-1);
  if (!last || statements.length === 1 || last.heading || last.code.startsWith("keep(")) return;
  last.code = `keep(${last.code})`;
}

// One statement keeps compilation chunk boundaries out of a figure or lesson
// step. Skip clearly oversized sections so long documents still chunk normally.
function groupOnPage(statements: Statement[], start: number): void {
  if (start < 1 || start >= statements.length - 1) return;
  const parts = statements.slice(start);
  const weight = parts.reduce((sum, s) => sum + s.weight, 0);
  if (weight > 40_000) return;
  const code = `one-page({\n${parts.map((s) => s.code).join("\n")}\n})`;
  const { heading, footnotesBefore, keepWithPrevious } = parts[0]!;
  statements.splice(start, parts.length, { heading, footnotesBefore, keepWithPrevious, weight, code });
}

function isFigure(node: RootContent): boolean {
  if (node.type !== "code") return false;
  const lang = node.lang?.toLowerCase() ?? "";
  return lang === "diagram" || (["", "ascii", "text", "plaintext"].includes(lang) && /[┌┐└┘│─]|[-=]+>|\+--/.test(node.value));
}

interface Part extends Statement {
  role?: "step" | "figure" | "paragraph";
}

// First keep a diagram with its caption, then include its introduction.
// Finally try the whole section. If a larger group is taller than the page
// Typst can still move each smaller group intact. Never take a question
// away from its answer field, or reuse a caption for a second diagram.
function paginate(parts: Part[]): Statement[] {
  const out: Part[] = [];
  let section = -1;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part.heading) {
      groupOnPage(out, section);
      section = part.role === "step" ? out.length : -1;
    }
    if (part.role !== "figure") {
      out.push(part);
      continue;
    }
    const start = out.length;
    const intro = out.at(-1)?.role === "paragraph";
    out.push(part);
    if (parts[i + 1]?.role === "paragraph" && !parts[i + 2]?.keepWithPrevious) {
      out.push(parts[++i]!);
      groupOnPage(out, start);
    }
    if (intro) groupOnPage(out, start - 1);
  }
  groupOnPage(out, section);
  return out;
}

class Emitter {
  readonly blocks: EmittedBlock[] = [];
  readonly fields: EmittedField[] = [];
  readonly files = new Map<string, Uint8Array>();
  readonly warnings = new Set<string>();
  readonly definitions = new Map<string, Definition>();
  readonly footnotes = new Map<string, FootnoteDefinition>();
  #nextBlock = 1;
  #nextCheckbox = 1;
  #nextAnswer = 1;
  #nextImage = 1;
  #diagrams = 0;
  #imagePixels = 0;
  #footnoteCount = 0;
  #mathChars = 0;
  readonly formulaLines: (number | undefined)[] = [];
  readonly mathFailures: string[] = [];
  #block = "";
  /** Longest unbroken run of characters; much shorter inside table cells, whose columns are narrow. */
  #wrapAt = 30;

  readonly root: Root;
  readonly options: EmitOptions;

  constructor(root: Root, options: EmitOptions) {
    this.root = root;
    this.options = options;
  }

  run(): Emitted {
    for (const node of this.root.children) {
      if (node.type === "definition") this.definitions.set(node.identifier, node);
      if (node.type === "footnoteDefinition") this.footnotes.set(node.identifier, node);
    }
    const title = this.options.titleNode;
    const titleBlockId = title ? this.#register(title) : undefined;
    const statements: Part[] = [{ code: "title-block()", weight: 0, heading: true, footnotesBefore: 0 }];
    let inStep = !!this.options.explainer;
    for (const node of this.root.children) {
      if (node === title) continue;
      if (node.type === "heading") inStep = !!this.options.explainer || (node.depth === 3 && this.options.sourceLines !== false);
      const footnotesBefore = this.#footnoteCount;
      const factor = WEIGHT[node.type] ?? 1;
      const codes = this.#topLevel(node);
      const isAnswer = node.type === "code" && node.lang?.toLowerCase() === "answer";
      if (isAnswer && codes.length) keepLast(statements);
      let role: Part["role"];
      if (inStep && node.type === "heading") role = "step";
      else if (codes.length === 1 && node.type === "paragraph") role = "paragraph";
      else if (codes.length === 1 && isFigure(node)) role = "figure";
      codes.forEach((code, i) => {
        if (codes.length === 1 && inStep && (node.type === "paragraph" || node.type === "blockquote")) {
          code = `one-page(${code})`;
        }
        statements.push({
          code,
          role,
          weight: code.length * factor,
          heading: node.type === "heading",
          footnotesBefore,
          ...(isAnswer && i === 0 ? { keepWithPrevious: true } : {}),
        });
      });
    }
    const failures = this.mathFailures;
    for (const f of failures.slice(0, MATH_WARNINGS)) this.warnings.add(f);
    if (failures.length > MATH_WARNINGS) {
      this.warnings.add(`${failures.length - MATH_WARNINGS} more formulas could not be typeset and print as LaTeX source`);
    }
    return {
      statements: paginate(statements),
      blocks: this.blocks,
      fields: this.fields,
      files: this.files,
      warnings: [...this.warnings],
      ...(titleBlockId ? { titleBlockId } : {}),
      formulaLines: this.formulaLines,
    };
  }

  #register(node: RootContent, type: string = node.type): string {
    const id = `b${this.#nextBlock++}`;
    const pos = node.position;
    this.blocks.push({
      id,
      type,
      ...(this.options.sourceLines !== false && pos
        ? { src: { start_line: pos.start.line, end_line: pos.end.line } }
        : {}),
      text: plainText(node),
    });
    return id;
  }

  #topLevel(node: RootContent): string[] {
    switch (node.type) {
      case "definition":
      case "footnoteDefinition":
      case "yaml":
        return [];
      case "html":
        this.#dropHtml(node.value, node.position?.start.line);
        return [];
    }
    const drawing = node.type === "code" && node.lang?.toLowerCase() === "diagram" ? this.#diagram(node) : undefined;
    const id = this.#register(node, drawing ? "diagram" : node.type);
    this.#block = id;
    const pieces = drawing ? [drawing] : this.#pieces(node);
    return pieces.map((code) => `blk(${str(id)}, ${code})`);
  }

  #diagram(node: Code): string | undefined {
    if (++this.#diagrams > MAX_DIAGRAMS) {
      this.warnings.add(`over ${MAX_DIAGRAMS} diagrams in the document; printed the rest as source`);
      return;
    }
    try {
      return diagram(node.meta ?? "", node.value);
    } catch (error) {
      const where = node.position ? ` on line ${node.position.start.line}` : "";
      const why = error instanceof Error ? error.message : "invalid drawing";
      this.warnings.add(`could not draw diagram${where} (${why}); printed its source`);
    }
  }

  /**
   * A top-level block as one or more Typst expressions. Long blocks come in
   * pieces that join without a visible seam (the same block id marks each), so
   * the compiler never has to lay out a 10,000-row table or a 150 KB code block
   * in one go and the chunker can cut between pieces.
   */
  #pieces(node: RootContent): string[] {
    switch (node.type) {
      case "list": {
        if (node.children.length <= LIST_RUN) break;
        const runs: string[] = [];
        for (let i = 0; i < node.children.length; i += LIST_RUN) {
          const part: List = { ...node, children: node.children.slice(i, i + LIST_RUN), start: (node.start ?? 1) + i };
          runs.push(this.#block_(part, 0));
        }
        return runs;
      }
      case "table":
        return this.#tableRuns(node);
      case "code":
        return node.lang?.toLowerCase() === "answer" ? [this.#code(node)] : this.#codeRuns(node.value, node.lang ?? undefined);
      case "blockquote":
        return this.#quoteRuns(node);
      case "paragraph": {
        const only = node.children.length === 1 ? node.children[0] : undefined;
        if (only && (only.type === "image" || only.type === "imageReference")) break;
        return this.#paragraphPieces(node.children).map((p) => p.code);
      }
    }
    return [this.#block_(node, 0)];
  }

  /** A paragraph, split at sentence ends into pieces spaced like lines when it is very long. */
  #paragraphPieces(children: PhrasingContent[]): { code: string; last: boolean }[] {
    const groups = splitParagraph(children);
    if (groups.length === 1) return [{ code: `par(${this.#inline(children, 0)})`, last: true }];
    return groups.map((g, i) => ({
      code: `parpiece(${i === 0}, ${i === groups.length - 1}, ${this.#inline(g, 0)})`,
      last: i === groups.length - 1,
    }));
  }

  #codeRuns(value: string, lang: string | undefined): string[] {
    const label = lang ? str(lang.slice(0, 40)) : "none";
    const text = breakLongWords(value.replace(/\t/g, "    "));
    const runs = groupBySize(splitLines(text, RUN_CODE), RUN_CODE, (l) => l.length + 1).map((lines) => lines.join("\n"));
    if (runs.length === 1) return [`one-page(codeblock(${label}, ${str(runs[0]!)}))`];
    return runs.map((r, i) => `codeblock(${label}, ${str(r)}, first: ${i === 0}, last: ${i === runs.length - 1})`);
  }

  #quoteRuns(node: Blockquote): string[] {
    // Items in order; a piece of a paragraph that continues in the next item is followed by line spacing, not paragraph spacing.
    const items: { code: string; continues: boolean }[] = [];
    for (const child of node.children) {
      if (child.type === "paragraph") {
        for (const p of this.#paragraphPieces(child.children)) items.push({ code: p.code, continues: !p.last });
      } else {
        items.push({ code: this.#block_(child, 1), continues: false });
      }
    }
    const runs = groupBySize(items, RUN_CODE, (i) => i.code.length);
    const body = (run: typeof items) => seq(run.flatMap((it, i) => (i ? ["parbreak()", it.code] : [it.code])));
    if (runs.length === 1) return [`quote(block: true, ${body(runs[0]!)})`];
    return runs.map((run, i) => `quotepart(${i === 0}, ${i === runs.length - 1}, ${run.at(-1)!.continues}, ${body(run)})`);
  }

  #dropHtml(value: string, line: number | undefined): void {
    const v = value.trim();
    if (v.startsWith("<!--") || /^<\/?br\s*\/?>$/i.test(v) || v === "") return;
    this.warnings.add(`dropped raw HTML${line ? ` (line ${line})` : ""}`);
  }

  #block_(node: Nodes, depth: number): string {
    switch (node.type) {
      case "heading":
        return this.#heading(node);
      case "paragraph": {
        const only = node.children.length === 1 ? node.children[0] : undefined;
        if (only && (only.type === "image" || only.type === "imageReference")) {
          return this.#image(only, true);
        }
        return `par(${this.#inline(node.children, 0)})`;
      }
      case "list":
        return depth >= MAX_BLOCK_DEPTH ? this.#flatten(node.children) : this.#list(node, depth);
      case "blockquote":
        return depth >= MAX_BLOCK_DEPTH
          ? this.#flatten(node.children)
          : `quote(block: true, ${this.#blocks((node as Blockquote).children, depth + 1)})`;
      case "code":
        return this.#code(node);
      case "thematicBreak":
        return "hrule()";
      case "table":
        return seq(this.#tableRuns(node));
      case "html":
        this.#dropHtml(node.value, node.position?.start.line);
        return "[]";
      case "definition":
      case "footnoteDefinition":
        return "[]";
      case "math":
        return this.#formula((node as Math).value, true, node.position?.start.line);
      default:
        // Anything else block-like (math without a parser, unknown extensions) prints as text.
        return `par(${str(breakLongWords(plainText(node)))})`;
    }
  }

  #blocks(children: Nodes[], depth: number): string {
    const parts: string[] = [];
    for (const child of children) {
      if (parts.length) parts.push("parbreak()");
      parts.push(this.#block_(child, depth));
    }
    return seq(parts);
  }

  #flatten(children: Nodes[]): string {
    return seq(children.map((c) => `par(${str(breakLongWords(plainText(c)))})`));
  }

  #heading(node: Heading): string {
    const level = Math.min(6, Math.max(1, node.depth - (this.options.shiftHeadings ? 1 : 0)));
    return `heading(level: ${level}, ${this.#inline(node.children, 0)})`;
  }

  #list(node: List, depth: number): string {
    const isTasks = node.children.some((item) => typeof item.checked === "boolean");
    if (isTasks) return seq(node.children.map((item) => this.#task(item, depth)));
    const items = node.children.map((item) => this.#itemBody(item, depth, Boolean(node.spread)));
    const tight = node.spread ? "false" : "true";
    if (node.ordered) {
      return `enum(tight: ${tight}, start: ${Math.max(0, Math.min(1e6, node.start ?? 1))}, ${items.join(", ")})`;
    }
    return `list(tight: ${tight}, ${items.join(", ")})`;
  }

  #itemBody(item: ListItem, depth: number, loose: boolean): string {
    const parts: string[] = [];
    for (const child of item.children) {
      if (parts.length) parts.push(loose || child.type !== "list" ? "parbreak()" : "[]");
      // A tight item's paragraphs are plain lines, not separated paragraphs.
      parts.push(child.type === "paragraph" && !loose ? this.#inline(child.children, 0) : this.#block_(child, depth + 1));
    }
    return seq(parts);
  }

  #task(item: ListItem, depth: number): string {
    const [first, ...rest] = item.children;
    const head = first?.type === "paragraph" ? this.#inline(first.children, 0) : "[]";
    const restNodes = first?.type === "paragraph" ? rest : item.children;
    const restCode = restNodes.length ? this.#blocks(restNodes, depth + 1) : "none";
    if (typeof item.checked !== "boolean") return `task(none, false, ${head}, ${restCode})`;
    const id = `cb${this.#nextCheckbox++}`;
    this.fields.push({
      id,
      kind: "checkbox",
      label: first?.type === "paragraph" ? plainText(first) : "",
      block_id: this.#block,
      prechecked: item.checked,
    });
    return `task(${str(id)}, ${item.checked}, ${head}, ${restCode})`;
  }

  #code(node: Code): string {
    if (node.lang?.toLowerCase() === "answer") {
      const m = /(?:^|\s)lines\s*=\s*(\d+)/.exec(node.meta ?? "");
      const lines = Math.max(1, Math.min(MAX_ANSWER_LINES, m ? Number(m[1]) : 6));
      const label = node.value.trim();
      const id = `ans${this.#nextAnswer++}`;
      const math = /(?:^|\s)math(?:\s|$)/i.test(node.meta ?? "");
      this.fields.push({ id, kind: "answer", label, block_id: this.#block, ...(math ? { math } : {}) });
      return `answer(${str(id)}, ${label ? str(breakLongWords(label)) : "none"}, ${lines})`;
    }
    return seq(this.#codeRuns(node.value, node.lang ?? undefined));
  }

  #tableRuns(node: Table): string[] {
    let columns = 1;
    for (const row of node.children) if (row.children.length > columns) columns = row.children.length;
    if (columns > MAX_TABLE_COLUMNS) {
      this.warnings.add(`printed a table with ${columns} columns as text; tables wider than ${MAX_TABLE_COLUMNS} columns do not fit the page`);
      return this.#codeRuns(node.children.map((r) => r.children.map(plainText).join(" | ")).join("\n"), undefined);
    }
    const align = Array.from({ length: columns }, (_, i) => {
      const a = node.align?.[i];
      return a === "center" ? "center" : a === "right" ? "right" : "left";
    });
    // Wide tables get smaller type; auto columns then shrink to the text column and wrap.
    const size = columns <= 3 ? 0.9 : columns <= 5 ? 0.82 : 0.72;
    // A cell is at most its share of the column minus padding; a mono glyph is 0.6 em wide.
    const cellWidth = TEXT_WIDTH_PT / columns - 10;
    this.#wrapAt = Math.max(3, Math.min(30, Math.floor(cellWidth / (BODY_SIZE_PT * size * 0.6))));
    const cells = (row: Table["children"][number], header: boolean) => {
      const out: string[] = [];
      for (let i = 0; i < columns; i++) {
        const cell = row.children[i];
        const body = cell ? this.#inline(cell.children, 0) : "[]";
        out.push(header ? `strong(${body})` : body);
      }
      return out.join(", ");
    };
    const [head, ...rows] = node.children;
    const header = head ? `table.header(${cells(head, true)})` : undefined;
    const bodyRows = rows.map((r) => cells(r, false));
    this.#wrapAt = 30;

    // Grid layout is costly per cell, so table runs are a third the size of other runs.
    const runs = groupBySize(bodyRows, RUN_CODE / 3, (r) => r.length);
    const table = (rowsCode: string[], columnsCode: string) =>
      `text(size: body-size * ${size}, table(columns: ${columnsCode}, align: (${align.join(", ")},), ${[header, ...rowsCode].filter(Boolean).join(", ")}))`;
    if (runs.length <= 1) return [table(runs[0] ?? [], String(columns))];
    // Pieces must share column widths to line up, so auto sizing is replaced by
    // fixed shares from the longest cell text in each column.
    const widths = Array.from({ length: columns }, () => 3);
    for (const row of node.children) {
      row.children.forEach((cell, i) => {
        if (i < columns) widths[i] = Math.max(widths[i]!, Math.min(30, plainText(cell).length));
      });
    }
    const columnsCode = `(${widths.map((w) => `${w}fr`).join(", ")})`;
    return runs.map((run, i) => `tablepart(${i === 0}, ${i === runs.length - 1}, ${table(run, columnsCode)})`);
  }

  #inline(nodes: PhrasingContent[], depth: number): string {
    if (depth >= MAX_INLINE_DEPTH) return str(this.#wrap(nodes.map(plainText).join("")));
    let before = " ";
    const parts: string[] = [];
    // Non-space characters since the last break opportunity, across sibling
    // nodes: a run of tiny styled nodes is as unbreakable as one long word.
    let run = 0;
    for (const n of mergeText(nodes)) {
      const text = plainText(n);
      const lead = /^\S*/u.exec(text)![0].length;
      if (run >= 8 && run + lead > this.#wrapAt) {
        parts.push(str("\u200b"));
        run = 0;
      }
      const p = this.#phrase(n, depth, before);
      if (p !== "") parts.push(p);
      run = /\s/u.test(text) ? /\S*$/u.exec(text)![0].length : run + text.length;
      before = text.slice(-1) || before;
    }
    return seq(parts);
  }

  #wrap(s: string): string {
    return this.#wrapAt === 30 ? breakLongWords(s) : breakLongWords(s, this.#wrapAt + 1, this.#wrapAt);
  }

  #phrase(node: PhrasingContent, depth: number, before: string): string {
    switch (node.type) {
      case "text":
        return str(this.#wrap(smartQuotes(node.value.replace(/\s*\n\s*/g, " "), before)));
      case "emphasis":
        return `emph(${this.#inline(node.children, depth + 1)})`;
      case "strong":
        return `strong(${this.#inline(node.children, depth + 1)})`;
      case "delete":
        return `strike(${this.#inline(node.children, depth + 1)})`;
      case "inlineCode":
        return `raw(${str(this.#wrap(node.value))})`;
      case "break":
        return "linebreak()";
      case "link":
        return this.#link(node.url, node.children, depth);
      case "linkReference": {
        const def = this.definitions.get(node.identifier);
        return def ? this.#link(def.url, node.children, depth) : this.#inline(node.children, depth + 1);
      }
      case "image":
      case "imageReference":
        return this.#image(node, false);
      case "footnoteReference": {
        const def = this.footnotes.get(node.identifier);
        if (!def) return str(`[^${node.label ?? node.identifier}]`);
        this.#footnoteCount++;
        const body = def.children.map((c) =>
          c.type === "paragraph" ? this.#inline(c.children, depth + 1) : str(breakLongWords(plainText(c))),
        );
        return `footnote(${seq(body.flatMap((b, i) => (i ? [" ", b] : [b])))})`;
      }
      case "inlineMath":
        return this.#formula((node as InlineMath).value, false, node.position?.start.line);
      case "html":
        if (/^<br\s*\/?>$/i.test(node.value.trim())) return "linebreak()";
        this.#dropHtml(node.value, node.position?.start.line);
        return "";
      default:
        return str(breakLongWords(plainText(node)));
    }
  }

  /**
   * One formula. Its Typst maths goes on a line of its own behind a comment
   * marker (mN), so a compile error's line number names the formula and the
   * document can be retried with just that one printed as source. A formula
   * that does not convert, is over the limits, or was rejected before, prints
   * as its LaTeX source in code type, with a warning.
   */
  #formula(tex: string, display: boolean, line: number | undefined): string {
    const n = this.formulaLines.length;
    this.formulaLines.push(line);
    let reason = this.options.mathSource?.get(n);
    let typst: string | undefined;
    if (reason === undefined && !this.options.noMath) {
      this.#mathChars += tex.length;
      if (n >= MAX_DOCUMENT_FORMULAS) reason = `over ${MAX_DOCUMENT_FORMULAS} formulas in the document`;
      else if (this.#mathChars > MAX_DOCUMENT_MATH_CHARS) reason = `over ${MAX_DOCUMENT_MATH_CHARS / 1000}k characters of maths in the document`;
      else {
        const converted = texToTypst(tex);
        if (converted.ok) typst = converted.typst;
        else reason = converted.reason;
      }
    }
    if (typst !== undefined) return `\n/*m${n}*/${display ? `mathblock(${n}, $${typst}$)` : `$${typst}$`}\n`;
    if (reason !== undefined) this.mathFailures.push(`could not typeset the formula${line ? ` on line ${line}` : ""} (${reason}); printed its LaTeX source`);
    if (display) return seq(this.#codeRuns(tex.trim(), MATH_SOURCE_LABEL));
    return `raw(${str(this.#wrap(`$${tex.trim()}$`))})`;
  }

  #link(url: string, children: PhrasingContent[], depth: number): string {
    const body = this.#inline(children, depth + 1);
    const text = children.map(plainText).join("").trim();
    if (!/^(https?|mailto):/i.test(url)) return body;
    const shown = url.replace(/^mailto:/i, "");
    const differs = text !== "" && text !== url && text !== shown;
    const linked = `link(${str(url)}, ${text === "" ? str(breakLongWords(shown)) : body})`;
    if (!(differs && url.length <= SHORT_URL)) return linked;
    this.#footnoteCount++;
    return seq([linked, `footnote(raw(${str(breakLongWords(url))}))`]);
  }

  #image(node: Image | Extract<PhrasingContent, { type: "imageReference" }>, standalone: boolean): string {
    const alt = node.alt?.trim() || "image";
    const missing = (why?: string) => {
      if (why) this.warnings.add(why);
      return standalone ? `missing-image(${str(alt)})` : emphText(`[${alt}]`);
    };
    if (this.options.noImages) return missing();
    const url = node.type === "image" ? node.url : (this.definitions.get(node.identifier)?.url ?? "");
    if (!url.trim().toLowerCase().startsWith("data:")) return missing("remote images are not fetched; printed their alt text instead");
    const bytes = decodeDataUri(url);
    if (!bytes) return missing("skipped an inline image that could not be decoded");
    if (bytes.length > MAX_IMAGE_BYTES) return missing("skipped an inline image larger than 5 MB");
    const info = imageInfo(bytes);
    if (!info) return missing("skipped an inline image that is not PNG, JPEG, GIF or WebP (SVG is not embedded)");
    const pixels = info.width * info.height;
    if (pixels > MAX_IMAGE_PIXELS) {
      return missing(`skipped an inline image of ${info.width}x${info.height} px; the limit is ${MAX_IMAGE_PIXELS / 1e6} megapixels`);
    }
    if (this.#imagePixels + pixels > MAX_DOCUMENT_IMAGE_PIXELS) {
      return missing(`skipped inline images beyond ${MAX_DOCUMENT_IMAGE_PIXELS / 1e6} megapixels per document`);
    }
    this.#imagePixels += pixels;
    const path = `/img/${this.#nextImage++}.${info.ext}`;
    this.files.set(path, bytes);
    return standalone
      ? `block(width: 100%, align(center, image(${str(path)}, alt: ${str(alt)}, fit: "contain")))`
      : `box(image(${str(path)}, alt: ${str(alt)}, height: 1.1em))`;
  }

}

/** Joins adjacent text nodes (remark splits text at failed delimiter runs) so long runs are seen whole. */
function mergeText(nodes: PhrasingContent[]): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  for (const n of nodes) {
    const prev = out.at(-1);
    if (n.type === "text" && prev?.type === "text") out[out.length - 1] = { type: "text", value: prev.value + n.value };
    else out.push(n);
  }
  return out;
}

function emphText(s: string): string {
  return `emph(${str(breakLongWords(s))})`;
}

function decodeDataUri(url: string): Uint8Array | undefined {
  const m = /^data:(image\/[\w.+-]+)?((?:;[\w-]+=[^;,]*)*)(;base64)?,(.*)$/is.exec(url.trim());
  if (!m) return undefined;
  try {
    const payload = m[4]!;
    const bytes = m[3]
      ? Uint8Array.from(atob(payload.replace(/\s+/g, "")), (c) => c.charCodeAt(0))
      : new TextEncoder().encode(decodeURIComponent(payload));
    return bytes.length ? bytes : undefined;
  } catch {
    return undefined;
  }
}

/** Splits items into consecutive groups of at most `budget` (a single oversized item gets a group of its own). */
function groupBySize<T>(items: T[], budget: number, size: (item: T) => number): T[][] {
  const groups: T[][] = [];
  let current: T[] = [];
  let used = 0;
  for (const item of items) {
    const n = size(item);
    if (current.length > 0 && used + n > budget) {
      groups.push(current);
      current = [];
      used = 0;
    }
    current.push(item);
    used += n;
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

/** Lines, with any line longer than `max` cut into segments (it wraps on paper anyway). */
function splitLines(text: string, max: number): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (line.length <= max) out.push(line);
    else for (let i = 0; i < line.length; i += max) out.push(line.slice(i, i + max));
  }
  return out;
}

/**
 * Groups of a paragraph's inline nodes of about `PARA_PIECE` characters each,
 * cut after a sentence where possible. Short paragraphs come back whole.
 */
function splitParagraph(children: PhrasingContent[]): PhrasingContent[][] {
  let total = 0;
  for (const c of children) total += plainText(c).length;
  if (total <= 2 * PARA_PIECE) return [children];
  // Long text nodes are first cut into sentences so there are places to split.
  const nodes: PhrasingContent[] = [];
  for (const c of mergeText(children)) {
    if (c.type !== "text" || c.value.length <= PARA_PIECE) {
      nodes.push(c);
      continue;
    }
    for (const part of c.value.split(/(?<=[.!?…]["'”’)\]]?\s)/u)) {
      for (let i = 0; i < part.length; i += 2 * PARA_PIECE) nodes.push({ type: "text", value: part.slice(i, i + 2 * PARA_PIECE) });
    }
  }
  const groups: PhrasingContent[][] = [];
  let current: PhrasingContent[] = [];
  let used = 0;
  for (const n of nodes) {
    current.push(n);
    const text = plainText(n);
    used += text.length;
    const sentenceEnd = n.type === "text" && /[.!?…]["'”’)\]]?\s*$/u.test(n.value);
    if ((used >= PARA_PIECE && sentenceEnd) || used >= 2 * PARA_PIECE) {
      groups.push(current);
      current = [];
      used = 0;
    }
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

/** Plain text of a node, with blocks and list items on separate lines. */
export function plainText(node: Nodes): string {
  switch (node.type) {
    case "text":
    case "inlineCode":
    case "code":
      return node.type === "text" ? node.value.replace(/\s*\n\s*/g, " ") : node.value;
    case "break":
      return "\n";
    case "image":
    case "imageReference":
      return node.alt ?? "";
    case "math":
      return `$$${node.value}$$`;
    case "inlineMath":
      return `$${node.value}$`;
    case "html":
    case "definition":
    case "footnoteDefinition":
    case "footnoteReference":
    case "yaml":
      return "";
    case "thematicBreak":
      return "";
  }
  if (!("children" in node)) return "";
  const children = node.children as Nodes[];
  const blockish = ["root", "blockquote", "list", "listItem", "table", "footnoteDefinition"].includes(node.type);
  if (node.type === "tableRow") return children.map(plainText).join(" | ");
  return children
    .map(plainText)
    .filter((t) => !blockish || t !== "")
    .join(blockish ? "\n" : "")
    .trim();
}
