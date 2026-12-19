import {
  DEVICE_WIDTH_PX,
  LayoutMap,
  MAX_HTML_BYTES,
  MAX_PDF_BYTES,
  MAX_SOURCE_BYTES,
  PAGE_HEIGHT_PT,
  PAGE_WIDTH_PT,
  PRESS_REJECT_PREFIX,
  PX_PER_PT,
  TEXT_RIGHT_EDGE_PT,
  type ContentType,
  type Kind,
  type LayoutBlock,
  type LayoutField,
  type Profile,
} from "@inkloop/core";
import { PDFDocument } from "pdf-lib";
import { emit, plainText, type EmitOptions, type Emitted, type Statement } from "./emit.ts";
import { TypstCompileError, type CompiledDocument, type Region, type TypstEngine } from "./engine.ts";
import {
  htmlHazard,
  htmlToText,
  markdownHazard,
  parseHtml,
  parseMarkdown,
  parseText,
  preformatted,
  stripNonContent,
  type ParsedSource,
} from "./sources.ts";
import { BODY_BOTTOM_PT, BODY_TOP_PT, preamble, type DocMeta } from "./template.ts";
import { str } from "./typst.ts";

export interface TypesetInput {
  docId: string;
  title: string;
  kind: Kind;
  profile: Profile;
  revision: number;
  /** ISO date printed in the title block. */
  date: string;
  sourceLabel?: string;
  contentType: ContentType;
  /** UTF-8 text, or PDF bytes. */
  source: Uint8Array;
}

export interface TypesetOptions {
  /**
   * Receives each page PNG (1-based page number) as soon as it is encoded, so
   * only one page is in memory at a time. Without it, PNGs are collected into
   * `pagePngs`, which is fine for tests and short documents only.
   */
  onPage?: (page: number, png: Uint8Array) => Promise<void> | void;
}

export interface TypesetOutput {
  pdf: Uint8Array;
  /** Empty when `onPage` was given. */
  pagePngs: Uint8Array[];
  layout: LayoutMap;
  warnings: string[];
  /** Title found in the source, for callers that had none. */
  sourceTitle?: string;
}

/**
 * Markup left once scripts, styles and the like are stripped from a page. A
 * DOM costs about 60x its source in heap; about 1 MiB of article markup is the
 * most that fits next to the engine in 128 MB, so this keeps a margin.
 */
export const MAX_HTML_DOM_BYTES = 768 * 1024;

/** Above this, the engine's memory is released before the DOM is built. */
const LARGE_HTML_BYTES = 256 * 1024;

/** Text documents laying out to more pages than this are refused: nobody reads them on a tablet, and each page costs time. */
export const MAX_TEXT_PAGES = 400;

/** Placed PDFs beyond this are refused: a Manta notebook of 200 pages is already unwieldy. */
export const MAX_PDF_PAGES = 200;

/**
 * Compiles spent tracing formulas Typst rejects, per attempt. Each round sets
 * the formulas named by the errors in source and compiles again; past this,
 * every formula prints as source.
 */
export const MAX_MATH_ROUNDS = 6;

/**
 * Typst keeps whole laid-out documents alive while it iterates on
 * introspection (about 0.25 MiB per page of prose), so long documents are laid
 * out in chunks of roughly this much Typst code (~25 pages of prose) to stay
 * well inside a Worker's 128 MB. Statements are weighted: kinds that cost more
 * to lay out than prose (tables, code) count for more than their length.
 */
export const CHUNK_CODE_CHARS = 48_000;

const PDF_PATH = "/source.pdf";
const PIXEL_PER_PT = DEVICE_WIDTH_PX / PAGE_WIDTH_PT;

const reject = (why: string) => new Error(PRESS_REJECT_PREFIX + why);

/**
 * Typesets one item into a Manta PDF, page PNGs and the layout map.
 *
 * Text inputs never fail on content: if Typst rejects the document, it is
 * retried without images, then printed verbatim as preformatted text, each
 * step with a warning. PDF inputs that cannot be read are rejected with
 * `PRESS_REJECT_PREFIX`.
 */
export function typeset(engine: TypstEngine, input: TypesetInput, options: TypesetOptions = {}): Promise<TypesetOutput> {
  return engine.exclusive(async () => {
    const meta: DocMeta = {
      title: input.title.trim() || "Untitled",
      docId: input.docId,
      date: input.date,
      revision: input.revision,
      ...(input.sourceLabel ? { sourceLabel: input.sourceLabel } : {}),
    };
    const plan = input.contentType === "pdf" ? planPdf(engine, input, meta) : planText(engine, input, meta);
    const pagePngs: Uint8Array[] = [];
    const onPage = options.onPage ?? ((_page: number, png: Uint8Array) => void pagePngs.push(png));
    const rendered = await render(engine, plan, meta, input, onPage);
    return {
      pdf: rendered.pdf,
      pagePngs,
      layout: buildLayout(input.docId, rendered.pages, plan.blocks, plan.fields, rendered.regions),
      warnings: [...plan.warnings, ...mathFitWarnings(rendered.regions, plan.formulaLines ?? []), ...rendered.typstWarnings],
      ...(plan.sourceTitle ? { sourceTitle: plan.sourceTitle } : {}),
    };
  });
}

/** What to compile: one or more chunks of body code over the same preamble. */
interface Plan {
  chunks: Chunk[];
  files: ReadonlyMap<string, Uint8Array>;
  meta: Partial<DocMeta>;
  blocks: Emitted["blocks"];
  fields: Emitted["fields"];
  warnings: string[];
  sourceTitle?: string;
  /** Pages per chunk, known after a layout pass; filled for multi-chunk plans. */
  pages?: number[];
  /** A compiled single-chunk document, kept from validation so it is not laid out twice. */
  single?: CompiledDocument;
  /** Source line of each formula, by number. */
  formulaLines?: (number | undefined)[];
}

interface Chunk {
  code: string;
  footnotesBefore: number;
}

function mainSource(meta: DocMeta, chunk: Chunk): string {
  return `${preamble({ ...meta, footnotesBefore: chunk.footnotesBefore })}#{\n${chunk.code}\n}\n`;
}

export function chunkStatements(statements: Statement[]): Chunk[] {
  const chunks: { parts: string[]; size: number; footnotesBefore: number }[] = [];
  for (const s of statements) {
    const current = chunks.at(-1);
    // Prefer to start a chunk at a heading once a chunk is half full: the forced
    // page break then falls where a new section begins.
    // Never between an answer box and its question.
    const full =
      current && !s.keepWithPrevious && (current.size >= CHUNK_CODE_CHARS || (s.heading && current.size >= CHUNK_CODE_CHARS / 2));
    if (!current || full) chunks.push({ parts: [s.code], size: s.weight, footnotesBefore: s.footnotesBefore });
    else {
      current.parts.push(s.code);
      current.size += s.weight;
    }
  }
  return chunks.map((c) => ({ code: c.parts.join("\n"), footnotesBefore: c.footnotesBefore }));
}

function planText(engine: TypstEngine, input: TypesetInput, meta: DocMeta): Plan {
  const limit = input.contentType === "html" ? MAX_HTML_BYTES : MAX_SOURCE_BYTES;
  if (input.source.length > limit) {
    throw reject(`source is ${input.source.length} bytes; the limit is ${limit}`);
  }
  let text = new TextDecoder().decode(input.source);
  if (input.contentType === "html") {
    if (input.source.length > LARGE_HTML_BYTES) engine.release();
    text = stripNonContent(text);
    const markup = utf8Length(text);
    if (markup > MAX_HTML_DOM_BYTES) {
      throw reject(`page has ${kib(markup)} KiB of markup after removing scripts and styles; the limit is ${kib(MAX_HTML_DOM_BYTES)} KiB`);
    }
  }
  const { parsed, note } = parse(input, text);
  if (input.contentType === "html") {
    const extracted = utf8Length(plainText(parsed.root));
    if (extracted > MAX_SOURCE_BYTES) {
      throw reject(`extracted article is ${kib(extracted)} KiB of text; the limit is ${kib(MAX_SOURCE_BYTES)} KiB`);
    }
  }
  if (!input.title.trim() && parsed.title) meta.title = parsed.title;
  if (!meta.sourceLabel && parsed.byline) meta.sourceLabel = parsed.byline;

  const attempts: { parsed: ParsedSource; extra: EmitOptions; note?: string }[] = [{ parsed, extra: {}, ...(note ? { note } : {}) }];
  if (!note) {
    attempts.push({ parsed, extra: { noImages: true }, note: "typesetting failed with images; printed without them" });
    attempts.push({ parsed, extra: { noImages: true, noMath: true }, note: "typesetting failed with maths; printed every formula as LaTeX source" });
    attempts.push({ parsed: preformatted(text), extra: {}, note: "typesetting failed; printed the source as plain text" });
  }

  let lastError: unknown;
  let hadImages = false;
  let hadMath = false;
  for (const [i, attempt] of attempts.entries()) {
    // Retrying without images (or maths) only helps when the first attempt had some.
    if (attempt.extra.noImages && !attempt.extra.noMath && !hadImages) continue;
    if (attempt.extra.noMath && !hadMath) continue;
    // Formulas Typst rejected, by number, with its reason: they print as source on the next round.
    const mathSource = new Map<number, string>();
    for (let round = 0; ; round++) {
      let emitted: Emitted;
      try {
        emitted = emit(attempt.parsed.root, {
          ...attempt.parsed.options, ...attempt.extra, mathSource, explainer: input.kind === "explainer",
        });
      } catch (e) {
        // The emitter recurses over the tree; whatever breaks it, the next attempt is plainer.
        lastError = e;
        break;
      }
      if (i === 0 && round === 0) {
        hadImages = emitted.files.size > 0;
        hadMath = emitted.formulaLines.length > 0;
      }
      const warnings = [...emitted.warnings];
      if (attempt.note) warnings.unshift(lastError === undefined ? attempt.note : `${attempt.note} (${describe(lastError)})`);
      const plan: Plan = {
        chunks: chunkStatements(emitted.statements),
        files: emitted.files,
        meta: emitted.titleBlockId ? { titleBlockId: emitted.titleBlockId } : {},
        blocks: emitted.blocks,
        fields: emitted.fields,
        warnings,
        formulaLines: emitted.formulaLines,
        ...(parsed.title ? { sourceTitle: parsed.title } : {}),
      };
      try {
        layOut(engine, plan, meta);
        const missing = missingScripts(engine, [meta.title, meta.sourceLabel ?? "", ...plan.blocks.map((b) => b.text)].join("\n"));
        if (missing) plan.warnings.push(missing);
        return plan;
      } catch (e) {
        if (!(e instanceof TypstCompileError) && !String(e).includes("typst engine trapped")) throw e;
        const rejected = e instanceof TypstCompileError && round < MAX_MATH_ROUNDS ? rejectedFormulas(e) : new Map<number, string>();
        const fresh = [...rejected].filter(([n]) => !mathSource.has(n));
        if (fresh.length === 0) {
          lastError = e;
          break;
        }
        for (const [n, why] of fresh) mathSource.set(n, why);
      }
    }
  }
  throw lastError;
}

/** Typst's line breaks (`is_newline` in typst-syntax), which its diagnostics count lines by. */
const TYPST_LINES = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/;

/**
 * Formulas a compile error points at: each formula sits on a line of its own
 * starting with its marker comment, so an error's line names it.
 */
function rejectedFormulas(e: TypstCompileError): Map<number, string> {
  const out = new Map<number, string>();
  if (!e.source) return out;
  const lines = e.source.split(TYPST_LINES);
  for (const d of e.diagnostics) {
    if (d.severity !== "error" || !d.line) continue;
    const m = /^\/\*m(\d+)\*\//.exec(lines[d.line - 1] ?? "");
    if (m) out.set(Number(m[1]), `typst: ${d.message.length > 120 ? `${d.message.slice(0, 120)}…` : d.message}`);
  }
  return out;
}

/**
 * First layout pass. It proves the plan compiles (so the caller can fall back)
 * and, for chunked documents, counts each chunk's pages so the second pass can
 * number them and print the total. A single chunk is kept as is.
 */
function layOut(engine: TypstEngine, plan: Plan, meta: DocMeta): void {
  const full = { ...meta, ...plan.meta };
  const tooLong = (pages: number) => reject(`document lays out to more than ${MAX_TEXT_PAGES} pages (${pages} so far)`);
  if (plan.chunks.length === 1) {
    plan.single = engine.compile(mainSource(full, plan.chunks[0]!), plan.files);
    if (plan.single.pages > maxPages(plan)) {
      const pages = plan.single.pages;
      plan.single.free();
      throw tooLong(pages);
    }
    return;
  }
  plan.pages = [];
  let next = 1;
  for (const chunk of plan.chunks) {
    // The total only appears in the footer, which never changes the body's layout.
    const doc = engine.compile(mainSource({ ...full, firstPage: next, totalPages: 0 }, chunk), plan.files);
    plan.pages.push(doc.pages);
    next += doc.pages;
    doc.free();
    if (next - 1 > maxPages(plan)) throw tooLong(next - 1);
  }
}

/** Scripts named in the warning when no bundled font covers them; anything else is "other characters". */
const SCRIPTS: [string, RegExp][] = [
  ["Chinese/Japanese", /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ["Korean", /\p{Script=Hangul}/u],
  ["Arabic", /\p{Script=Arabic}/u],
  ["Hebrew", /\p{Script=Hebrew}/u],
  ["Devanagari", /\p{Script=Devanagari}/u],
  ["Thai", /\p{Script=Thai}/u],
];

/**
 * One warning naming the scripts the bundled fonts cannot draw (they print as
 * empty boxes), or undefined when everything is covered.
 */
function missingScripts(engine: TypstEngine, text: string): string | undefined {
  const chars = [...engine.uncovered(text)];
  if (chars.length === 0) return undefined;
  const names = new Set<string>();
  for (const c of chars) names.add(SCRIPTS.find(([, re]) => re.test(c))?.[0] ?? "other characters");
  return `no font for ${[...names].join(", ")} (${chars.length} distinct characters print as empty boxes)`;
}

const utf8Length = (s: string) => new TextEncoder().encode(s).length;
const kib = (n: number) => Math.ceil(n / 1024);

/** Placed PDFs are capped by their page count before layout; text documents by what they lay out to. */
function maxPages(plan: Plan): number {
  return plan.meta.headerFrom === 1 ? MAX_PDF_PAGES : MAX_TEXT_PAGES;
}

/**
 * Parses the source, or, when it is too deeply nested to parse safely or a
 * parser throws (stack overflow included), falls back to plain text with a note
 * saying why. Pre-scans are linear, so hostile input costs no parser time.
 */
function parse(input: TypesetInput, text: string): { parsed: ParsedSource; note?: string } {
  const plain = () => (input.contentType === "html" ? parseText(htmlToText(text)) : preformatted(text));
  const hazard = input.contentType === "markdown" ? markdownHazard(text) : input.contentType === "html" ? htmlHazard(text) : undefined;
  if (hazard) return { parsed: plain(), note: `input too deeply nested to typeset (${hazard}); printed as plain text` };
  try {
    const parsed =
      input.contentType === "markdown" ? parseMarkdown(text, input.title) : input.contentType === "html" ? parseHtml(text) : parseText(text);
    return { parsed };
  } catch (e) {
    return { parsed: plain(), note: `could not parse the ${input.contentType} (${describe(e)}); printed as plain text` };
  }
}

function describe(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  return message.length > 300 ? `${message.slice(0, 300)}…` : message;
}

function planPdf(engine: TypstEngine, input: TypesetInput, meta: DocMeta): Plan {
  if (input.source.length > MAX_PDF_BYTES) {
    throw reject(`PDF is ${input.source.length} bytes; the limit is ${MAX_PDF_BYTES}`);
  }
  let pages: number;
  try {
    pages = engine.pdfInfo(input.source).pages;
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw reject(why.startsWith("encrypted") ? "PDF is encrypted" : "PDF could not be read");
  }
  if (pages < 1) throw reject("PDF has no pages");
  if (pages > MAX_PDF_PAGES) throw reject(`PDF has ${pages} pages; the limit is ${MAX_PDF_PAGES}`);

  // Placed pages are cheap to lay out (one image each), so a PDF is always one chunk.
  const body = Array.from({ length: pages }, (_, i) => `placed-page(${str(`p${i + 1}`)}, ${str(PDF_PATH)}, ${i + 1})`);
  const plan: Plan = {
    chunks: [{ code: body.join("\npagebreak()\n"), footnotesBefore: 0 }],
    files: new Map([[PDF_PATH, input.source]]),
    meta: { headerFrom: 1 },
    blocks: Array.from({ length: pages }, (_, i) => ({ id: `p${i + 1}`, type: "page", text: "" })),
    fields: [],
    warnings: [],
  };
  try {
    layOut(engine, plan, meta);
  } catch (e) {
    throw reject(`PDF could not be placed: ${describe(e)}`);
  }
  return plan;
}

interface Rendered {
  pdf: Uint8Array;
  pages: number;
  regions: Region[];
  typstWarnings: string[];
}

async function render(
  engine: TypstEngine,
  plan: Plan,
  meta: DocMeta,
  input: TypesetInput,
  onPage: (page: number, png: Uint8Array) => Promise<void> | void,
): Promise<Rendered> {
  const full = { ...meta, ...plan.meta };
  const ident = `inkloop:${input.docId}:${input.revision}`;
  const total = plan.pages?.reduce((a, b) => a + b, 0);
  const pdfs: Uint8Array[] = [];
  const regions: Region[] = [];
  const typstWarnings = new Set<string>();
  let offset = 0;
  for (const [i, chunk] of plan.chunks.entries()) {
    const doc = plan.single ?? engine.compile(mainSource({ ...full, firstPage: offset + 1, totalPages: total! }, chunk), plan.files);
    try {
      for (const w of doc.warnings) typstWarnings.add(`typst: ${w.message}`);
      pdfs.push(doc.pdf(ident));
      for (const r of doc.regions(BODY_TOP_PT, BODY_BOTTOM_PT)) regions.push({ ...r, page: r.page + offset });
      for (let p = 0; p < doc.pages; p++) await onPage(offset + p + 1, doc.png(p, PIXEL_PER_PT));
      if (plan.pages && plan.pages[i] !== doc.pages) {
        throw new Error(`chunk ${i + 1} laid out to ${doc.pages} pages, expected ${plan.pages[i]}`);
      }
      offset += doc.pages;
    } finally {
      doc.free();
    }
  }
  const pdf = pdfs.length === 1 ? pdfs[0]! : await mergePdfs(pdfs, full, input);
  return { pdf, pages: offset, regions, typstWarnings: [...typstWarnings] };
}

/** Joins chunk PDFs. Dates are fixed to the item's date so the output stays reproducible. */
async function mergePdfs(parts: Uint8Array[], meta: DocMeta, input: TypesetInput): Promise<Uint8Array> {
  const merged = await PDFDocument.create({ updateMetadata: false });
  for (const bytes of parts) {
    const part = await PDFDocument.load(bytes, { updateMetadata: false });
    for (const page of await merged.copyPages(part, part.getPageIndices())) merged.addPage(page);
  }
  const date = new Date(`${input.date}T00:00:00Z`);
  merged.setTitle(meta.title);
  merged.setSubject(`inkloop doc ${input.docId}`);
  merged.setKeywords(["inkloop", `doc_id=${input.docId}`, `rev=${input.revision}`]);
  merged.setCreator("inkloop");
  merged.setProducer("Typst + pdf-lib");
  if (!Number.isNaN(date.getTime())) {
    merged.setCreationDate(date);
    merged.setModificationDate(date);
  }
  return merged.save({ useObjectStreams: true });
}

/** One warning per display formula that had to be shrunk or broken to fit the column (marked `mathfit-N`). */
function mathFitWarnings(regions: Region[], formulaLines: (number | undefined)[]): string[] {
  const seen = new Set<number>();
  for (const r of regions) {
    const m = /^mathfit-(\d+)$/.exec(r.id);
    if (m) seen.add(Number(m[1]));
  }
  return [...seen].sort((a, b) => a - b).map((n) => {
    const line = formulaLines[n];
    return `the formula${line ? ` on line ${line}` : ""} is wider than the text column; printed smaller or broken across lines to fit`;
  });
}

const round = (n: number) => Math.round(n * 100) / 100;

function buildLayout(
  docId: string,
  pages: number,
  blocks: Emitted["blocks"],
  fields: Emitted["fields"],
  regions: Region[],
): LayoutMap {
  const byId = new Map<string, Region[]>();
  for (const r of regions) {
    const list = byId.get(r.id);
    if (list) list.push(r);
    else byId.set(r.id, [r]);
  }
  const rect = (r: Region) => ({ x: round(r.x0), y: round(r.y0), w: round(r.x1 - r.x0), h: round(r.y1 - r.y0) });

  const layoutBlocks: LayoutBlock[] = [];
  for (const b of blocks) {
    // A long list emitted in runs reports one region per run; merge them per page.
    const perPage = new Map<number, Region>();
    for (const r of byId.get(b.id) ?? []) {
      const seen = perPage.get(r.page);
      perPage.set(r.page, seen ? { ...seen, y0: Math.min(seen.y0, r.y0), y1: Math.max(seen.y1, r.y1) } : r);
    }
    for (const r of [...perPage.values()].sort((a, c) => a.page - c.page)) {
      layoutBlocks.push({
        id: b.id,
        page: r.page,
        y0: round(r.y0),
        y1: round(r.y1),
        type: b.type,
        ...(b.src ? { src: b.src } : {}),
        text: b.text,
      });
    }
  }

  const layoutFields: LayoutField[] = [];
  for (let page = 1; page <= pages; page++) {
    const r = byId.get(`done-p${page}`)?.[0];
    if (r) layoutFields.push({ id: `done-p${page}`, kind: "done", page, rect_pt: rect(r), label: "Done" });
  }
  for (const f of fields) {
    const r = byId.get(f.id)?.[0];
    if (!r) continue;
    layoutFields.push({
      id: f.id,
      kind: f.kind,
      page: r.page,
      rect_pt: rect(r),
      label: f.label,
      block_id: f.block_id,
      ...(f.prechecked !== undefined ? { prechecked: f.prechecked } : {}),
      ...(f.math ? { math: true } : {}),
    });
  }

  return LayoutMap.parse({
    schema: "inkloop.layout.v1",
    doc_id: docId,
    pages,
    page_size_pt: { w: PAGE_WIDTH_PT, h: PAGE_HEIGHT_PT },
    px_per_pt: PX_PER_PT,
    text_right_edge_pt: TEXT_RIGHT_EDGE_PT,
    blocks: layoutBlocks,
    fields: layoutFields,
  });
}
