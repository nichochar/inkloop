import { MARGIN_PT, PAGE_HEIGHT_PT, PAGE_WIDTH_PT, TEXT_RIGHT_EDGE_PT } from "@inkloop/core";
import { breakLongWords, str } from "./typst.ts";

/**
 * Page furniture and styles, ported from the prototype's `plan.typ`.
 *
 * E-ink rules (Manta: 300 dpi, 16 greys that dither):
 * - pure black text on white, never mid-grey text or rules;
 * - fills only very light (luma >= 244) so they render as an even tint;
 * - the right margin (110 pt) is left empty for handwritten notes.
 *
 * The page is 460.8 pt wide and the Manta screen 6.4 in wide, so sizes here are
 * physical: 11.5 pt reads like 11.5 pt print.
 */

/** The footer Done box, in pt from the page's top-left. Placed in the note margin, below where notes go. */
export const DONE_BOX = { x: 404, y: 551, size: 22 } as const;

/** Body band (between running header and footer) used to clip block extents. */
export const BODY_TOP_PT = MARGIN_PT.top;
export const BODY_BOTTOM_PT = PAGE_HEIGHT_PT - MARGIN_PT.bottom;
export const TEXT_WIDTH_PT = TEXT_RIGHT_EDGE_PT - MARGIN_PT.left;
export const TEXT_HEIGHT_PT = BODY_BOTTOM_PT - BODY_TOP_PT;

export const BODY_SIZE_PT = 11.5;
export const CHECKBOX_PT = 13;
export const ANSWER_LINE_PT = 26;

export interface DocMeta {
  title: string;
  docId: string;
  date: string;
  revision: number;
  sourceLabel?: string;
  /** Region id given to the printed title, when it stands for a source heading. */
  titleBlockId?: string;
  /** First page with the running header. Placed PDFs have no title block, so they get it from page 1. */
  headerFrom?: number;
  /** For a document compiled in chunks: number of this chunk's first page, the document's page total, and footnotes so far. */
  firstPage?: number;
  totalPages?: number;
  footnotesBefore?: number;
}

const pt = (n: number) => `${n}pt`;

export function preamble(meta: DocMeta): string {
  const headerTitle = meta.title.length > 70 ? `${meta.title.slice(0, 68).trimEnd()}…` : meta.title;
  return `#let ink = black
#let faint = luma(246)
#let rule-ink = luma(40)
#let body-size = ${pt(BODY_SIZE_PT)}
#let meta-size = 7.5pt
// Preamble names are hyphenated or not maths names: maths mode looks names up
// in this scope first, so a plain \`serif\` would shadow the maths function.
#let serif-font = ("Literata",)
#let mono-font = ("JetBrains Mono NL",)
#let M = (
  title: ${str(meta.title)},
  shown-title: ${str(breakLongWords(meta.title, 20, 12))},
  header-title: ${str(breakLongWords(headerTitle, 20, 12))},
  id: ${str(meta.docId)},
  date: ${str(meta.date)},
  rev: ${Math.max(1, Math.trunc(meta.revision))},
  source: ${meta.sourceLabel ? str(breakLongWords(meta.sourceLabel)) : "none"},
  title-block: ${meta.titleBlockId ? str(meta.titleBlockId) : "none"},
  header-from: ${meta.headerFrom ?? 2},
  first-page: ${meta.firstPage ?? 1},
  total: ${meta.totalPages ?? "none"},
)

#set document(title: M.title, description: "inkloop doc " + M.id, keywords: ("inkloop", "doc_id=" + M.id, "rev=" + str(M.rev)))
#set page(
  width: ${pt(PAGE_WIDTH_PT)},
  height: ${pt(PAGE_HEIGHT_PT)},
  margin: (left: ${pt(MARGIN_PT.left)}, right: ${pt(MARGIN_PT.right)}, top: ${pt(MARGIN_PT.top)}, bottom: ${pt(MARGIN_PT.bottom)}),
  header-ascent: 35%,
  header: context {
    if here().page() + M.first-page - 1 >= M.header-from {
      set text(size: meta-size, fill: ink)
      grid(columns: (1fr, auto), column-gutter: 8pt, text(weight: "semibold", M.header-title), [doc #M.id])
      v(-4pt)
      line(length: 100%, stroke: 0.4pt + rule-ink)
    }
  },
  footer: none,
  // The footer lives in the foreground so the Done box has exact, page-absolute coordinates.
  foreground: context {
    // Physical page numbers, offset when this is one chunk of a longer document.
    let n = here().page() + M.first-page - 1
    let total = if M.total != none { M.total } else { counter(page).final().first() }
    set text(font: serif-font, size: meta-size, fill: ink, hyphenate: false)
    set par(justify: false)
    place(top + left, dx: ${pt(MARGIN_PT.left)}, dy: ${pt(DONE_BOX.y + DONE_BOX.size / 2 - 4)},
      box(width: ${pt(TEXT_WIDTH_PT)}, [doc #M.id #h(1fr) Page #n of #total]))
    place(top + left, dx: ${pt(DONE_BOX.x - 40)}, dy: ${pt(DONE_BOX.y + DONE_BOX.size / 2 - 4.5)},
      box(width: 35pt, align(right, text(size: 8.5pt, weight: "semibold", "Done"))))
    place(top + left, dx: ${pt(DONE_BOX.x)}, dy: ${pt(DONE_BOX.y)}, {
      metadata((s: "done-p" + str(n)))
      box(width: ${pt(DONE_BOX.size)}, height: ${pt(DONE_BOX.size)}, stroke: 1.2pt + ink)
      metadata((e: "done-p" + str(n)))
    })
  },
)

#set text(font: serif-font, size: body-size, fill: ink, lang: "en", hyphenate: true)
#set par(justify: false, leading: 0.62em, spacing: 0.95em)

// Maths: New Computer Modern Math (Book weight, for e-ink), a touch larger
// than the text so its small x-height matches Literata's.
#show math.equation: set text(font: "New Computer Modern Math", size: 1.08em)

// A display formula is laid out at its natural width when it fits the column.
// A wider one is shrunk to fit, down to 75%. Wider still, it is set as
// display-style inline maths, which breaks after relations and operators, and
// shrunk only as far as its widest unbreakable part needs; clipped as a last
// resort so nothing reaches the note margin. A formula that did not fit is
// marked (mathfit-N) so the host can warn.
#let mathfit(n, body) = metadata((s: "mathfit-" + str(n))) + body + metadata((e: "mathfit-" + str(n)))
#let mathblock(n, eq) = block(width: 100%, above: 0.95em, below: 0.95em, layout(region => {
  let shown = math.equation(block: true, eq.body)
  let natural = measure(shown).width
  if natural <= region.width { return shown }
  let k = region.width / natural
  if k >= 0.75 { return mathfit(n, align(center, scale(k * 100%, reflow: true, shown))) }
  let parts = if eq.body.has("children") { eq.body.children } else { (eq.body,) }
  let widest = calc.max(1pt, ..parts.map(p => measure(math.equation(block: false, math.display(p))).width))
  let j = calc.min(1, region.width / widest)
  let broken = block(width: region.width / j, align(center, par(justify: false, math.equation(block: false, math.display(eq.body)))))
  mathfit(n, block(width: 100%, clip: true, scale(j * 100%, reflow: true, origin: top + left, broken)))
}))

#set heading(numbering: none, bookmarked: true)
#show heading: set text(font: serif-font, weight: "bold", fill: ink)
#show heading: it => {
  let (size, above, below, style) = if it.level == 1 { (1.3, 1.3em, 0.6em, "normal") }
    else if it.level == 2 { (1.12, 1.1em, 0.5em, "normal") }
    else if it.level == 3 { (1, 1em, 0.45em, "normal") }
    else { (1, 0.9em, 0.4em, "italic") }
  block(above: above, below: below, sticky: true, text(size: body-size * size, style: style, it.body))
}

// No syntax colours: they dither to grey. Ligatures off so "->" stays two characters.
#set raw(theme: none)
#show raw: set text(font: mono-font, fill: ink, ligatures: false, features: (calt: 0))
#show raw.where(block: false): it => highlight(
  fill: faint, extent: 0.4pt, top-edge: "ascender", bottom-edge: "descender",
  text(size: 0.86em / 0.8, it))

#set list(indent: 0.4em, body-indent: 0.5em, marker: ([•], [–], [·]))
#set enum(indent: 0.4em, body-indent: 0.5em)
#show quote.where(block: true): it => block(above: 0.95em, below: 0.95em,
  inset: (left: 9pt, y: 2pt), stroke: (left: 1.2pt + ink), text(style: "italic", it.body))
#set table(stroke: 0.5pt + rule-ink, inset: 5pt)
#show link: underline
#set footnote.entry(separator: line(length: 30%, stroke: 0.5pt + rule-ink))
#show footnote.entry: set text(size: body-size * 0.8)

#let blk(id, body) = metadata((s: id, clip: true)) + body + metadata((e: id))

// Keeps a block on the page of the block after it, the way headings are kept
// (sticky): used for the question before an answer box. It wraps a whole
// blk(...) so the block's markers move with it. Breakable, so a block longer
// than the space left still splits rather than overflowing; Typst drops the
// stickiness when the pair cannot fit on one page anyway. Spacing is auto
// (paragraph spacing), the same a bare paragraph gets.
#let keep(body) = block(sticky: true, breakable: true, body)

// Measure at the full column width, independent of space left on this page.
// Keep the original flow (and its smaller, independently kept parts) if the
// group would overflow even on an empty page.
#let one-page(body) = context {
  if measure(body, width: ${pt(TEXT_WIDTH_PT)}).height <= ${pt(TEXT_HEIGHT_PT)} {
    block(width: 100%, breakable: false, body)
  } else { body }
}

// Coordinates in a diagram are relative to a fixed, unbreakable canvas.
// Measure with the actual print font, including any fallback glyphs.
#let diagram-text(x, y, w, size, s, bold: false, inverse: false, anchor: center) = context {
  let label = text(size: size, weight: if bold { "bold" } else { "regular" }, fill: if inverse { white } else { ink }, s)
  let natural = measure(label)
  let k = calc.min(1, w / calc.max(1pt, natural.width))
  let offset = if anchor == left { 0pt } else if anchor == right { natural.width } else { natural.width / 2 }
  place(top + left, dx: x - k * offset, dy: y - k * natural.height / 2,
    scale(k * 100%, origin: top + left, label))
}

// A long block comes in pieces (first/last) that join without a seam: no
// spacing between them, rounded corners and padding only at the ends, and the
// gap between pieces equal to the leading inside one.
#let code-size = body-size * 0.74
#let codeblock(lang, body, first: true, last: true) = block(width: 100%, breakable: true,
  above: if first { auto } else { 0pt }, below: if last { auto } else { 0pt }, {
  if lang != none and first {
    block(below: 2pt, width: 100%, align(right, text(font: mono-font, size: 6.5pt, lang)))
  }
  block(width: 100%, fill: faint, stroke: (left: 1.6pt + ink),
    inset: (x: 7pt, top: if first { 6pt } else { 0pt }, bottom: if last { 6pt } else { code-size * 0.62 }),
    radius: (top: if first { 2pt } else { 0pt }, bottom: if last { 2pt } else { 0pt }),
    text(size: code-size, raw(body, block: true)))
})

#let parpiece(first, last, body) = block(above: if first { 0.95em } else { 0.62em }, below: if last { 0.95em } else { 0.62em }, par(body))

#let quotepart(first, last, continues, body) = block(
  above: if first { 0.95em } else { 0pt }, below: if last { 0.95em } else { 0pt },
  inset: (left: 9pt, top: if first { 2pt } else { 0pt }, bottom: if last { 2pt } else if continues { 0.62em } else { 0.95em }),
  stroke: (left: 1.2pt + ink), text(style: "italic", body))

#let tablepart(first, last, body) = block(above: if first { auto } else { 0pt }, below: if last { auto } else { 0pt }, body)

#let hrule() = block(above: 1em, below: 1em, line(length: 100%, stroke: 0.6pt + rule-ink))

#let cbox(id, checked) = {
  metadata((s: id))
  box(width: ${pt(CHECKBOX_PT)}, height: ${pt(CHECKBOX_PT)}, baseline: 2.4pt, stroke: 1pt + ink, inset: 0pt,
    if checked {
      place(line(start: (2.6pt, 6.8pt), end: (5.4pt, 9.8pt), stroke: 1.5pt + ink))
      place(line(start: (5.4pt, 9.8pt), end: (10.6pt, 3pt), stroke: 1.5pt + ink))
    })
  metadata((e: id))
}

// One row of a task list. The box replaces the bullet; neighbouring boxes are
// at least 7 pt apart so a tick lands in exactly one of them.
#let task(id, checked, body, rest) = block(above: 0.75em, below: 0.75em, {
  par(hanging-indent: ${pt(CHECKBOX_PT + 6)}, {
    if id == none { box(width: ${pt(CHECKBOX_PT)}, align(center, [•])) } else { cbox(id, checked) }
    h(6pt)
    body
  })
  if rest != none { pad(left: ${pt(CHECKBOX_PT + 6)}, rest) }
})

#let answer(id, label, lines) = block(above: 0.9em, below: 1.1em, breakable: false, {
  if label != none { block(below: 0.45em, text(weight: "semibold", label)) }
  metadata((s: id))
  block(width: 100%, height: lines * ${pt(ANSWER_LINE_PT)}, stroke: 1pt + ink, radius: 0pt, {
    for i in range(1, lines) {
      place(top + left, dy: i * ${pt(ANSWER_LINE_PT)}, line(length: 100%, stroke: (thickness: 0.4pt, paint: ink, dash: "dotted")))
    }
  })
  metadata((e: id))
})

#let missing-image(alt) = block(width: 100%, inset: 6pt, stroke: (thickness: 0.6pt, paint: ink, dash: "dashed"),
  text(style: "italic", size: body-size * 0.9, "Image not included: " + alt))

#let placed-page(id, path, n) = context {
  let im = image(path, page: n)
  let s = measure(im)
  let k = calc.min(${pt(TEXT_WIDTH_PT)} / s.width, ${pt(TEXT_HEIGHT_PT)} / s.height)
  metadata((s: id, clip: true))
  image(path, page: n, width: s.width * k)
  metadata((e: id))
}

#let title-block() = {
  if M.title-block != none { metadata((s: M.title-block, clip: true)) }
  block(below: 1.1em, {
    text(size: body-size * 1.7, weight: "bold", font: serif-font, M.shown-title)
    if M.source != none {
      v(-0.35em)
      text(size: meta-size + 1.5pt, style: "italic", M.source)
    }
    v(-0.5em)
    text(size: meta-size + 1pt, {
      [doc #M.id]
      if M.rev != 1 [ · rev #M.rev]
      [ · #M.date · inkloop]
    })
    v(-0.5em)
    line(length: 100%, stroke: 0.8pt + rule-ink)
  })
  if M.title-block != none { metadata((e: M.title-block)) }
}

#counter(footnote).update(${meta.footnotesBefore ?? 0})
`;
}
