import { Readability } from "@mozilla/readability";
import { fromHtml } from "hast-util-from-html";
import { toMdast } from "hast-util-to-mdast";
import { parseHTML } from "linkedom";
import type { Code, Heading, Nodes, Paragraph, PhrasingContent, Root, RootContent } from "mdast";
import type { Math } from "mdast-util-math";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { plainText, type EmitOptions } from "./emit.ts";
import { remarkMathStrict } from "./math-syntax.ts";

export interface ParsedSource {
  root: Root;
  options: EmitOptions;
  /** Title found in the source (front matter, leading H1, `<title>`). */
  title?: string;
  /** Site name or author line found in HTML. */
  byline?: string;
}

const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkMathStrict).freeze();

const normalise = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Markdown via remark (mdast). YAML front matter is blanked out rather than
 * removed so mdast line numbers stay those of the submitted source. A leading
 * H1 that repeats the document title is printed as the title block instead of
 * a second heading; if it was the only H1, the other headings move up a level.
 */
export function parseMarkdown(source: string, givenTitle: string): ParsedSource {
  let text = source.replace(/^﻿/, "");
  let fmTitle: string | undefined;
  const fm = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (fm) {
    fmTitle = /^title:\s*(.+?)\s*$/m.exec(fm[1]!)?.[1]?.replace(/^['"]|['"]$/g, "");
    text = fm[0].replace(/[^\n]/g, "") + text.slice(fm[0].length);
  }
  const root = markdown.parse(text);
  promoteMath(root, text);
  const first = root.children.find((n) => n.type !== "html" && n.type !== "definition");
  const h1Title = first?.type === "heading" && first.depth === 1 ? plainText(first) : undefined;
  const title = fmTitle ?? h1Title;
  const options: EmitOptions = {};
  if (first?.type === "heading" && h1Title !== undefined && (givenTitle.trim() === "" || normalise(h1Title) === normalise(givenTitle))) {
    options.titleNode = first;
    options.shiftHeadings = !root.children.some((n) => n !== first && n.type === "heading" && n.depth === 1);
  }
  return { root, options, ...(title ? { title } : {}) };
}

/** A `latex` fence holding a whole document (or preamble) is code to show, not a formula. */
const LATEX_DOCUMENT = /\\(documentclass|usepackage|begin\s*\{document\}|section|chapter|newcommand|def)(?![a-zA-Z])/;

/**
 * Display maths written other ways becomes a `math` node, so it is typeset
 * and mapped like a `$$` block: a paragraph that is nothing but `$$...$$`, and
 * a fenced block whose language is `math`, `latex` or `tex`.
 */
function promoteMath(node: Nodes, source: string): void {
  if (!("children" in node)) return;
  const children = node.children as Nodes[];
  for (const [i, child] of children.entries()) {
    let math: Math | undefined;
    if (child.type === "paragraph" && child.children.length === 1 && child.children[0]!.type === "inlineMath") {
      const start = child.children[0]!.position?.start.offset;
      if (start !== undefined && source.startsWith("$$", start)) math = { type: "math", value: child.children[0]!.value };
    } else if (child.type === "code" && /^(math|latex|tex)$/i.test(child.lang ?? "")) {
      if (child.lang!.toLowerCase() === "math" || !LATEX_DOCUMENT.test(child.value)) math = { type: "math", value: child.value };
    }
    if (math) {
      if (child.position) math.position = child.position;
      children[i] = math;
    } else {
      promoteMath(child, source);
    }
  }
}

/**
 * Removes what never carries article text (scripts, styles, inline SVG,
 * comments...) before a DOM is built. Fetched pages are mostly this, and a DOM
 * of the raw page would not fit a Worker's memory. One linear scan: each
 * element is cut to its closing tag, or to the end when it is never closed.
 */
export function stripNonContent(html: string): string {
  const lower = html.toLowerCase();
  const open = /<(script|style|noscript|template|svg|iframe|object|canvas|math)\b|<!--/g;
  let out = "";
  let at = 0;
  for (let m = open.exec(lower); m; m = open.exec(lower)) {
    out += html.slice(at, m.index);
    const end = m[0] === "<!--" ? lower.indexOf("-->", m.index + 4) : lower.indexOf(`</${m[1]}`, m.index + m[0].length);
    if (end < 0) {
      at = html.length;
      break;
    }
    const close = m[0] === "<!--" ? end + 3 : lower.indexOf(">", end) + 1 || html.length;
    at = close;
    open.lastIndex = close;
  }
  return out + html.slice(at);
}

/**
 * HTML (articles, email bodies): Readability picks the main content; when it
 * finds little compared with the whole body (short emails, odd layouts), the
 * whole body is used. Line numbers would refer to re-serialised HTML, so no
 * source lines are recorded.
 */
export function parseHtml(source: string): ParsedSource {
  const { document } = parseHTML(source);
  const docTitle = document.querySelector("title")?.textContent?.trim() || undefined;
  // Read before Readability, which removes a heading that repeats the title.
  const h1s = Array.from(document.querySelectorAll("h1"), (h: { textContent: string | null }) => h.textContent?.replace(/\s+/g, " ").trim() ?? "");
  const bodyHtml = document.body?.innerHTML ?? source;
  const bodyText = document.body?.textContent?.replace(/\s+/g, " ").trim() ?? "";
  let html = bodyHtml;
  let title = docTitle;
  let byline: string | undefined;
  try {
    const article = new Readability(document as unknown as ConstructorParameters<typeof Readability>[0], { keepClasses: false }).parse();
    const articleText = article?.textContent?.replace(/\s+/g, " ").trim() ?? "";
    if (article?.content && (articleText.length >= 500 || articleText.length >= bodyText.length * 0.5)) {
      html = article.content;
      title = article.title?.trim() || title;
      byline = [article.siteName, article.byline].filter(Boolean).join(" · ") || undefined;
    }
  } catch {
    // Readability gives up on some documents; the whole body is the answer then.
  }
  let root = toMdast(fromHtml(html, { fragment: true })) as Root;
  // linkedom misplaces content of fragments without <html>/<body>; parse5 does not.
  if (root.children.length === 0) root = toMdast(fromHtml(source)) as Root;
  stripPositions(root);
  // Page titles often carry the site's name ("Story | Site"); the page's one
  // H1, when the title contains it, is the cleaner title.
  if (title && h1s.length === 1 && h1s[0] && h1s[0].length < title.length && normalise(title).includes(normalise(h1s[0]))) {
    title = h1s[0];
  }
  // A leading heading that repeats the title would print it twice.
  const first = root.children[0];
  const options: EmitOptions = { sourceLines: false };
  const heading = first?.type === "heading" ? plainText(first) : "";
  if (heading && title && normalise(heading) === normalise(title)) options.titleNode = first as Heading;
  return { root, options, ...(title ? { title } : {}), ...(byline ? { byline } : {}) };
}

function stripPositions(node: { position?: unknown; children?: unknown[] }): void {
  delete node.position;
  for (const child of (node.children ?? []) as { position?: unknown; children?: unknown[] }[]) stripPositions(child);
}

/**
 * Plain text: paragraphs split on blank lines, no markdown interpretation.
 * Hard-wrapped prose (every line but the last 50-80 characters, as in most
 * plain-text email) is reflowed; anything else keeps its line breaks.
 */
export function parseText(source: string): ParsedSource {
  return { root: { type: "root", children: chunks(source).map(textParagraph) }, options: {} };
}

/** Last resort when Typst rejects a document: the source, verbatim, as preformatted text. */
export function preformatted(source: string): ParsedSource {
  return {
    root: {
      type: "root",
      children: chunks(source).map(
        (c): Code => ({ type: "code", value: c.lines.join("\n"), position: position(c) }),
      ),
    },
    options: {},
  };
}

interface Chunk {
  start: number;
  lines: string[];
}

function chunks(source: string): Chunk[] {
  const out: Chunk[] = [];
  let current: Chunk | undefined;
  source
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .forEach((line, i) => {
      if (line.trim() === "") {
        current = undefined;
        return;
      }
      if (!current) {
        current = { start: i + 1, lines: [] };
        out.push(current);
      }
      current.lines.push(line);
    });
  return out;
}

function position(c: Chunk) {
  return {
    start: { line: c.start, column: 1 },
    end: { line: c.start + c.lines.length - 1, column: (c.lines.at(-1)?.length ?? 0) + 1 },
  };
}

function textParagraph(c: Chunk): RootContent {
  const lines = c.lines.map((l) => l.trimEnd());
  const hardWrapped = lines.length > 1 && lines.slice(0, -1).every((l) => l.length >= 50 && l.length <= 80);
  const children: PhrasingContent[] = hardWrapped
    ? [{ type: "text", value: lines.map((l) => l.trim()).join(" ") }]
    : lines.flatMap((l, i): PhrasingContent[] =>
        i === 0 ? [{ type: "text", value: l }] : [{ type: "break" }, { type: "text", value: l }],
      );
  const paragraph: Paragraph = { type: "paragraph", children, position: position(c) };
  return paragraph;
}


/**
 * Nesting the parsers handle comfortably (remark and the hast converters
 * overflow the stack between 1,000 and 2,000 levels); real documents stay far
 * below it.
 */
const MAX_NESTING = 128;
const MAX_HTML_DEPTH = 256;
/** Consecutive emphasis delimiters (`*`, `_`, `~`) inside a line of text. */
const MAX_DELIMITER_RUN = 200;
/**
 * micromark is quadratic in the lines of one paragraph (20,000 lines: 1.5 s)
 * and in link openers within one (20,000 `[a](`: 2 s). Fenced code, tables
 * and lists are line constructs and stay linear, so only paragraph lines count.
 */
const MAX_PARAGRAPH_LINES = 2000;
const MAX_PARAGRAPH_BRACKETS = 2000;
const MAX_HTML_ELEMENTS = 50_000;

/**
 * Why markdown would overwhelm remark (its parser and visitors recurse once per
 * nesting level), or undefined. One linear pass over the text, so it costs
 * nothing on ordinary input.
 */
export function markdownHazard(text: string): string | undefined {
  let lineStart = 0;
  let fence = "";
  let paragraphLines = 0;
  let brackets = 0;
  while (lineStart <= text.length) {
    let end = text.indexOf("\n", lineStart);
    if (end < 0) end = text.length;
    const line = text.slice(lineStart, Math.min(end, lineStart + 8));
    const fenceMark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]?.slice(0, 3);
    if (fence) {
      if (fenceMark === fence) fence = "";
      lineStart = end + 1;
      continue;
    }
    if (fenceMark) {
      fence = fenceMark;
      paragraphLines = brackets = 0;
      lineStart = end + 1;
      continue;
    }
    if (text.slice(lineStart, end).trim() === "") {
      paragraphLines = brackets = 0;
    } else {
      // A line that starts a list item, quote, table row or heading begins a new inline context.
      if (/^ {0,3}([|#>*+-]|\d{1,9}[.)])/.test(line)) paragraphLines = brackets = 0;
      if (++paragraphLines > MAX_PARAGRAPH_LINES) return `a paragraph of over ${MAX_PARAGRAPH_LINES} lines (line ${lineNumber(text, lineStart)})`;
      for (let j = lineStart; j < end; j++) if (text.charCodeAt(j) === 0x5b) brackets++;
      if (brackets > MAX_PARAGRAPH_BRACKETS) return `over ${MAX_PARAGRAPH_BRACKETS} brackets in one paragraph (line ${lineNumber(text, lineStart)})`;
    }
    let i = lineStart;
    let markers = 0;
    let indent = 0;
    while (i < end) {
      const c = text.charCodeAt(i);
      if (c === 0x20) indent++;
      else if (c === 0x09) indent += 4;
      else if (c === 0x3e) markers++; // >
      else if ((c === 0x2d || c === 0x2a || c === 0x2b) && (i + 1 === end || text.charCodeAt(i + 1) <= 0x20)) markers++; // - * +
      else break;
      i++;
    }
    if (markers > MAX_NESTING) return `block quotes or lists nested ${markers} deep (line ${lineNumber(text, lineStart)})`;
    if (indent > 2 * MAX_NESTING) return `lines indented ${indent} columns (line ${lineNumber(text, lineStart)})`;
    // Runs of emphasis delimiters, except a line made of nothing else (a thematic break).
    let run = 0;
    for (let j = i; j < end; j++) {
      const c = text.charCodeAt(j);
      if (c !== 0x2a && c !== 0x5f && c !== 0x7e) run = 0;
      else if (++run > MAX_DELIMITER_RUN) {
        if (onlyDelimiters(text, j, end)) break;
        return `a run of over ${MAX_DELIMITER_RUN} emphasis markers (line ${lineNumber(text, lineStart)})`;
      }
    }
    lineStart = end + 1;
  }
  return undefined;
}

/** Whether the line around `at` holds nothing but delimiters and spaces. */
function onlyDelimiters(text: string, at: number, end: number): boolean {
  const start = text.lastIndexOf("\n", at) + 1;
  return /^[\s*_~]*$/.test(text.slice(start, end));
}

function lineNumber(text: string, offset: number): number {
  let n = 1;
  for (let i = text.indexOf("\n"); i >= 0 && i < offset; i = text.indexOf("\n", i + 1)) n++;
  return n;
}

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
// Closed implicitly by their next sibling, so unclosed ones must not count as nesting.
const AUTO_CLOSED = new Set(["p", "li", "dt", "dd", "tr", "td", "th", "option", "thead", "tbody", "tfoot", "colgroup", "rt", "rp"]);

/** Why HTML would overwhelm the DOM and hast converters (both recurse per level), or undefined. Linear in the input. */
export function htmlHazard(html: string): string | undefined {
  const tag = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g;
  let depth = 0;
  let maxDepth = 0;
  let elements = 0;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    const name = m[2]!.toLowerCase();
    if (m[1]) {
      if (!VOID.has(name) && !AUTO_CLOSED.has(name)) depth = Math.max(0, depth - 1);
      continue;
    }
    if (++elements > MAX_HTML_ELEMENTS) return `over ${MAX_HTML_ELEMENTS} HTML elements`;
    if (m[3] || VOID.has(name) || AUTO_CLOSED.has(name)) continue;
    if (++depth > maxDepth) maxDepth = depth;
    if (maxDepth > MAX_HTML_DEPTH) return `HTML elements nested over ${MAX_HTML_DEPTH} deep`;
  }
  return undefined;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Text of HTML without a DOM: block-level tags become paragraph breaks. For input too hostile to parse. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/?(p|div|section|article|h[1-6]|li|ul|ol|tr|table|blockquote|pre|header|footer)\b[^>]*>/gi, "\n\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
      if (e[0] === "#") {
        const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
      }
      return ENTITIES[e.toLowerCase()] ?? all;
    })
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
}
