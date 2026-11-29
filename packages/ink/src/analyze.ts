import {
  blocksOnPage,
  fieldsOnPage,
  PX_PER_PT,
  type FieldHit,
  type FieldState,
  type InkCluster,
  type InkInspection,
  type InkRegions,
  type LayoutField,
  type LayoutMap,
  type Rect,
} from "@inkloop/core";
import type { InkPage } from "./inkpage.ts";
import { MarkError, type MarkFile } from "./mark.ts";
import { placement, rectToPx, type Placement } from "./placement.ts";

/**
 * Deterministic ink segmentation: field hit-testing, then clustering of the
 * remaining ink. Geometry only; classification is left to the vision models.
 *
 * Every pixel distance below is stated in pt (or Manta px) and scaled to the
 * ink's resolution, so other X-series screens (1404x1872) work too.
 */

/**
 * Done boxes and checkboxes. Coverage is the ink of the strokes that reach the
 * box's inset core, counted out to a grown halo, divided by the core's area:
 * - the inset ignores a neighbouring stroke that only grazes the border;
 * - the halo keeps the overshoot of a sloppy tick on the tick's side;
 * - a stroke merely passing nearby never reaches the core, so counts zero.
 * Measured on synthetic 4 px strokes in a 10 pt checkbox: a tick 0.17, an
 * overshooting tick 0.27, an X 0.30, a filled box 1.0, a short dash 0.04.
 * Done is stricter than a checkbox because a false Done starts a review.
 *
 * The thresholds are for a box `BOX_REFERENCE_PT` on a side. A stroke's ink
 * grows with the box's side but the area with its square, so for other sizes
 * they scale by reference / side: the same tick in the typesetter's 22 pt Done
 * box covers 0.065 of it, and must still count.
 */
export const BOX_REFERENCE_PT = 10;

export const BOX_FIELD_RULES = {
  done: { insetPt: 1.5, haloPt: 3, ambiguous: 0.03, marked: 0.08 },
  checkbox: { insetPt: 1, haloPt: 4, ambiguous: 0.02, marked: 0.06 },
} as const;

/**
 * Answer boxes are large, so a fraction says little: one short word covers
 * under 1% of a two-line box. State comes from the ink pixel count inside the
 * inset box instead (Manta px; ~250 px is a two-letter word with the needle
 * pen, 40 px a tap of the pen). Coverage is still reported.
 */
export const ANSWER_RULES = { insetPt: 2, ambiguousPx: 40, markedPx: 250 } as const;

/** A stroke belongs to a field when at least this share of its ink lies in the field's halo (answer: its rect). */
const FIELD_OWNERSHIP = 0.5;

/**
 * Clustering. Ink is binned into GRID x GRID cells, cells are dilated by half
 * the gap on each side, and connected dilated regions are clusters. So two
 * strokes join when their nearest ink is within `gapXPt` horizontally and
 * `gapYPt` vertically.
 * - gapXPt 13.5 pt (56 px, ~6 mm) bridges word gaps in handwriting.
 * - gapYPt 5.8 pt (24 px, ~3 mm) joins lines of one note whose ascenders and
 *   descenders nearly touch, but splits notes written on successive table rows.
 *   It errs towards splitting: the structure pass can regroup clusters into one
 *   annotation, but cannot split one.
 * - Dilation never crosses the text column's right edge, and two cells on
 *   either side of it connect only when both hold real ink. A margin note and
 *   a body mark therefore stay apart however close they are, unless ink
 *   actually crosses the edge (an arrow, a long underline).
 * - Clusters under `minInkPx` (Manta px; ~a 6x6 dot) are specks and dropped.
 */
export const CLUSTER_RULES = {
  gridPx: 4,
  gapXPt: 13.5,
  gapYPt: 5.8,
  minInkPx: 30,
  /** Share of a cluster's ink right of the text edge for "margin"; at or below `bodyShare` it is "body". */
  marginShare: 0.85,
  bodyShare: 0.15,
  /** Clusters whose tops are within this of each other read as one row: body before margin, then left to right. */
  rowTolerancePt: 15,
  /** A cluster's y-range is grown by this before matching blocks, so a note in the gap between paragraphs still names its neighbours. */
  blockSlopPt: 6,
} as const;

export interface PageAnalysis {
  page: number;
  fields: FieldHit[];
  /** In reading order, ids `p<page>c<n>`. */
  clusters: InkCluster[];
}

/** Hit-test fields and cluster the remaining ink of one page. */
export function analyzePage(ink: InkPage, layout: LayoutMap): PageAnalysis {
  checkPage(ink, layout);
  const pl = placement(layout.page_size_pt.w, layout.page_size_pt.h, ink.width, ink.height);
  const grid = buildGrid(ink, CLUSTER_RULES.gridPx);
  const strokes = label(grid.gw, grid.gh, (i) => grid.cells[i]! > 0);
  const { hits, owned } = hitTestFields(ink, pl, grid, strokes, fieldsOnPage(layout, ink.page));
  const clusters = clusterPage(ink, layout, pl, grid, strokes, owned);
  return { page: ink.page, fields: hits, clusters };
}

/** Full analysis, decoding one page at a time. `markSha256` is the hex sha256 of the sidecar bytes. */
export function analyzeInk(mark: MarkFile, layout: LayoutMap, markSha256: string): InkRegions {
  const pages: PageAnalysis[] = [];
  for (const ink of mark.inkPages()) pages.push(analyzePage(ink, layout));
  return assembleRegions(mark, layout, markSha256, pages);
}

/** Combine per-page results (in page order) into the regions document. Fields on pages without ink are reported empty. */
export function assembleRegions(mark: MarkFile, layout: LayoutMap, markSha256: string, pages: readonly PageAnalysis[]): InkRegions {
  const hits = new Map<string, FieldHit>();
  for (const p of pages) for (const h of p.fields) hits.set(h.field_id, h);
  const fields = layout.fields.map((f) => hits.get(f.id) ?? { field_id: f.id, state: "empty" as const, coverage: 0 });
  const done = layout.fields.some((f) => f.kind === "done" && hits.get(f.id)?.state === "marked");
  const pagesWithInk = pages.map((p) => p.page);
  return {
    schema: "inkloop.regions.v1",
    mark_sha256: markSha256,
    status: pagesWithInk.length > 0 ? "ok" : "empty",
    pages_with_ink: pagesWithInk,
    done,
    fields,
    clusters: pages.flatMap((p) => p.clusters),
    device: {
      ...(mark.signature !== null && { signature: mark.signature }),
      ...(mark.equipment !== null && { equipment: mark.equipment }),
      width: mark.width,
      height: mark.height,
    },
  };
}

/** The cheap look: which pages carry ink and whether a Done box is marked. No clustering. */
export function inspectInk(mark: MarkFile, layout: LayoutMap): InkInspection {
  const pagesWithInk: number[] = [];
  let done = false;
  for (const ink of mark.inkPages()) {
    checkPage(ink, layout);
    pagesWithInk.push(ink.page);
    const doneFields = fieldsOnPage(layout, ink.page).filter((f) => f.kind === "done");
    if (done || doneFields.length === 0) continue;
    const pl = placement(layout.page_size_pt.w, layout.page_size_pt.h, ink.width, ink.height);
    const grid = buildGrid(ink, CLUSTER_RULES.gridPx);
    const strokes = label(grid.gw, grid.gh, (i) => grid.cells[i]! > 0);
    done = hitTestFields(ink, pl, grid, strokes, doneFields).hits.some((h) => h.state === "marked");
  }
  return { status: pagesWithInk.length > 0 ? "ok" : "empty", pagesWithInk, done };
}

function checkPage(ink: InkPage, layout: LayoutMap): void {
  if (ink.page > layout.pages) {
    throw new MarkError("mismatch", `ink on page ${ink.page} but the document has ${layout.pages} pages`);
  }
}

// ---------------------------------------------------------------- grid

interface Grid {
  size: number;
  gw: number;
  gh: number;
  /** Ink pixels per cell (at most size^2 = 16). */
  cells: Uint8Array;
}

function buildGrid(ink: InkPage, size: number): Grid {
  const gw = Math.ceil(ink.width / size);
  const gh = Math.ceil(ink.height / size);
  const cells = new Uint8Array(gw * gh);
  const { data, width } = ink;
  const y0 = ink.bbox ? ink.bbox.y : 0;
  const y1 = ink.bbox ? ink.bbox.y + ink.bbox.h : 0;
  for (let y = y0; y < y1; y++) {
    const row = y * width;
    const crow = Math.floor(y / size) * gw;
    for (let x = 0; x < width; x++) if (data[row + x] !== 0) cells[crow + Math.floor(x / size)]!++;
  }
  return { size, gw, gh, cells };
}

interface Labels {
  /** 0 = background, 1..count = component. */
  labels: Int32Array;
  count: number;
}

/**
 * 8-connected components of the cells where `on(i)` holds. `link(a, b)` can
 * veto an edge between two neighbouring on-cells. Labels are assigned in
 * row-major scan order, so they are deterministic.
 */
function label(gw: number, gh: number, on: (i: number) => boolean, link?: (a: number, b: number) => boolean): Labels {
  const labels = new Int32Array(gw * gh);
  const stack = new Int32Array(gw * gh);
  let count = 0;
  for (let start = 0; start < labels.length; start++) {
    if (labels[start] !== 0 || !on(start)) continue;
    count++;
    labels[start] = count;
    let top = 0;
    stack[top++] = start;
    while (top > 0) {
      const i = stack[--top]!;
      const x = i % gw;
      const y = (i - x) / gw;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= gh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= gw || (dx === 0 && dy === 0)) continue;
          const j = ny * gw + nx;
          if (labels[j] !== 0 || !on(j) || (link && !link(i, j))) continue;
          labels[j] = count;
          stack[top++] = j;
        }
      }
    }
  }
  return { labels, count };
}

// ---------------------------------------------------------------- fields

interface PxBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function pxBox(r: Rect, pad: number, ink: InkPage): PxBox {
  return {
    x0: Math.max(0, Math.round(r.x - pad)),
    y0: Math.max(0, Math.round(r.y - pad)),
    x1: Math.min(ink.width, Math.round(r.x + r.w + pad)),
    y1: Math.min(ink.height, Math.round(r.y + r.h + pad)),
  };
}

function area(b: PxBox): number {
  return Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
}

/** Calls `fn(strokeLabel)` for every ink pixel inside `b`. */
function forInk(ink: InkPage, grid: Grid, strokes: Labels, b: PxBox, fn: (stroke: number) => void): void {
  const { data, width } = ink;
  for (let y = b.y0; y < b.y1; y++) {
    const crow = Math.floor(y / grid.size) * grid.gw;
    for (let x = b.x0; x < b.x1; x++) {
      if (data[y * width + x] !== 0) fn(strokes.labels[crow + Math.floor(x / grid.size)]!);
    }
  }
}

function hitTestFields(
  ink: InkPage,
  pl: Placement,
  grid: Grid,
  strokes: Labels,
  fields: readonly LayoutField[],
): { hits: FieldHit[]; owned: Set<number> } {
  // Pixel-count thresholds are stated for the Manta; scale them by area for other screens.
  const k2 = (pl.scale / PX_PER_PT) ** 2;
  const strokeInk = new Int32Array(strokes.count + 1);
  for (let i = 0; i < grid.cells.length; i++) strokeInk[strokes.labels[i]!]! += grid.cells[i]!;
  const owned = new Set<number>();
  const hits: FieldHit[] = [];

  for (const f of fields) {
    const rect = rectToPx(pl, f.rect_pt);
    if (f.kind === "answer") {
      const core = pxBox(rect, -ANSWER_RULES.insetPt * pl.scale, ink);
      let inCore = 0;
      forInk(ink, grid, strokes, core, () => inCore++);
      const state: FieldState =
        inCore >= ANSWER_RULES.markedPx * k2 ? "marked" : inCore >= ANSWER_RULES.ambiguousPx * k2 ? "ambiguous" : "empty";
      hits.push({ field_id: f.id, state, coverage: area(core) > 0 ? round4(inCore / area(core)) : 0 });
      const inRect = new Map<number, number>();
      forInk(ink, grid, strokes, pxBox(rect, 0, ink), (s) => inRect.set(s, (inRect.get(s) ?? 0) + 1));
      for (const [s, n] of inRect) if (n >= FIELD_OWNERSHIP * strokeInk[s]!) owned.add(s);
      continue;
    }
    const rules = BOX_FIELD_RULES[f.kind];
    let core = pxBox(rect, -rules.insetPt * pl.scale, ink);
    if (area(core) === 0) core = pxBox(rect, 0, ink);
    const touching = new Set<number>();
    forInk(ink, grid, strokes, core, (s) => touching.add(s));
    const inHalo = new Map<number, number>();
    forInk(ink, grid, strokes, pxBox(rect, rules.haloPt * pl.scale, ink), (s) => {
      if (touching.has(s)) inHalo.set(s, (inHalo.get(s) ?? 0) + 1);
    });
    let total = 0;
    for (const n of inHalo.values()) total += n;
    const coverage = area(core) > 0 ? Math.min(1, total / area(core)) : 0;
    const k = BOX_REFERENCE_PT / Math.max(1, Math.min(f.rect_pt.w, f.rect_pt.h));
    const state: FieldState = coverage >= rules.marked * k ? "marked" : coverage >= rules.ambiguous * k ? "ambiguous" : "empty";
    hits.push({ field_id: f.id, state, coverage: round4(coverage) });
    if (state !== "empty") {
      for (const [s, n] of inHalo) if (n >= FIELD_OWNERSHIP * strokeInk[s]!) owned.add(s);
    }
  }
  return { hits, owned };
}

// ---------------------------------------------------------------- clusters

function clusterPage(ink: InkPage, layout: LayoutMap, pl: Placement, grid: Grid, strokes: Labels, owned: Set<number>): InkCluster[] {
  const { gw, gh, size } = grid;
  const k = pl.scale / PX_PER_PT;
  const free = new Uint8Array(gw * gh);
  for (let i = 0; i < free.length; i++) {
    if (grid.cells[i]! > 0 && !owned.has(strokes.labels[i]!)) free[i] = 1;
  }

  const edgePx = layout.text_right_edge_pt * pl.scale + pl.offsetX;
  const edgeCol = Math.min(gw, Math.max(0, Math.round(edgePx / size)));
  const rx = Math.max(1, Math.round((CLUSTER_RULES.gapXPt * pl.scale) / (2 * size)));
  const ry = Math.max(1, Math.round((CLUSTER_RULES.gapYPt * pl.scale) / (2 * size)));
  const grown = dilate(free, gw, gh, rx, ry, edgeCol);
  const regions = label(
    gw,
    gh,
    (i) => grown[i] === 1,
    (a, b) => {
      const xa = a % gw;
      const xb = b % gw;
      const crosses = Math.min(xa, xb) === edgeCol - 1 && Math.max(xa, xb) === edgeCol;
      return !crosses || (free[a] === 1 && free[b] === 1);
    },
  );

  const n = regions.count + 1;
  const count = new Int32Array(n);
  const right = new Int32Array(n);
  const minX = new Int32Array(n).fill(ink.width);
  const minY = new Int32Array(n).fill(ink.height);
  const maxX = new Int32Array(n).fill(-1);
  const maxY = new Int32Array(n).fill(-1);
  const { data, width } = ink;
  const yStart = ink.bbox?.y ?? 0;
  const yEnd = ink.bbox ? ink.bbox.y + ink.bbox.h : 0;
  for (let y = yStart; y < yEnd; y++) {
    const crow = Math.floor(y / size) * gw;
    for (let x = 0; x < width; x++) {
      if (data[y * width + x] === 0) continue;
      const c = crow + Math.floor(x / size);
      if (free[c] !== 1) continue;
      const r = regions.labels[c]!;
      count[r]!++;
      if (x >= edgePx) right[r]!++;
      if (x < minX[r]!) minX[r] = x;
      if (x > maxX[r]!) maxX[r] = x;
      if (y < minY[r]!) minY[r] = y;
      if (y > maxY[r]!) maxY[r] = y;
    }
  }

  const blocks = blocksOnPage(layout, ink.page);
  const slop = CLUSTER_RULES.blockSlopPt * pl.scale;
  const found: Omit<InkCluster, "id">[] = [];
  for (let r = 1; r < n; r++) {
    if (count[r]! < CLUSTER_RULES.minInkPx * k * k) continue;
    const share = right[r]! / count[r]!;
    const zone = share >= CLUSTER_RULES.marginShare ? "margin" : share <= CLUSTER_RULES.bodyShare ? "body" : "both";
    const bbox = { x: minX[r]!, y: minY[r]!, w: maxX[r]! - minX[r]! + 1, h: maxY[r]! - minY[r]! + 1 };
    const top = bbox.y - slop;
    const bottom = bbox.y + bbox.h + slop;
    const mid = bbox.y + bbox.h / 2;
    // A block under the ink's vertical middle first (a circled word belongs to
    // its paragraph, not to the short heading its top edge grazes), then
    // nearest centre (a note in the gap between two blocks).
    const under = (e: { y0: number; y1: number }) => (e.y0 <= mid && mid <= e.y1 ? 1 : 0);
    const blockIds = blocks
      .map((b, order) => ({ b, order, y0: b.y0 * pl.scale + pl.offsetY, y1: b.y1 * pl.scale + pl.offsetY }))
      .filter((e) => e.y0 < bottom && e.y1 > top)
      .sort(
        (a, b) =>
          under(b) - under(a) ||
          Math.abs((a.y0 + a.y1) / 2 - mid) - Math.abs((b.y0 + b.y1) / 2 - mid) ||
          a.order - b.order,
      )
      .map((e) => e.b.id);
    found.push({ page: ink.page, bbox_px: bbox, ink_px: count[r]!, zone, block_ids: [...new Set(blockIds)] });
  }
  return readingOrder(found, CLUSTER_RULES.rowTolerancePt * pl.scale).map((c, i) => ({ id: `p${ink.page}c${i + 1}`, ...c }));
}

const ZONE_RANK = { body: 0, both: 1, margin: 2 } as const;

/** Top to bottom in rows; within a row body before margin, then left to right. */
function readingOrder<T extends Pick<InkCluster, "bbox_px" | "zone">>(items: T[], rowTolerance: number): T[] {
  const byTop = [...items].sort((a, b) => a.bbox_px.y - b.bbox_px.y || a.bbox_px.x - b.bbox_px.x);
  const out: T[] = [];
  let i = 0;
  while (i < byTop.length) {
    const rowTop = byTop[i]!.bbox_px.y;
    let j = i;
    while (j < byTop.length && byTop[j]!.bbox_px.y - rowTop <= rowTolerance) j++;
    const row = byTop
      .slice(i, j)
      .sort((a, b) => ZONE_RANK[a.zone] - ZONE_RANK[b.zone] || a.bbox_px.x - b.bbox_px.x || a.bbox_px.y - b.bbox_px.y);
    out.push(...row);
    i = j;
  }
  return out;
}

/**
 * Rectangle dilation by (rx, ry) cells, done separably with running counts. The
 * horizontal pass treats `edgeCol` as a wall so dilation never carries ink from
 * one side of the text edge to the other.
 */
function dilate(src: Uint8Array, gw: number, gh: number, rx: number, ry: number, edgeCol: number): Uint8Array {
  const h = new Uint8Array(gw * gh);
  const segments: [number, number][] = [
    [0, edgeCol],
    [edgeCol, gw],
  ];
  for (let y = 0; y < gh; y++) {
    const row = y * gw;
    for (const [s, e] of segments) {
      if (e <= s) continue;
      let run = 0;
      for (let x = s; x < Math.min(e, s + rx); x++) run += src[row + x]!;
      for (let x = s; x < e; x++) {
        if (x + rx < e) run += src[row + x + rx]!;
        if (x - rx - 1 >= s) run -= src[row + x - rx - 1]!;
        if (run > 0) h[row + x] = 1;
      }
    }
  }
  const out = new Uint8Array(gw * gh);
  for (let x = 0; x < gw; x++) {
    let run = 0;
    for (let y = 0; y < Math.min(gh, ry); y++) run += h[y * gw + x]!;
    for (let y = 0; y < gh; y++) {
      if (y + ry < gh) run += h[(y + ry) * gw + x]!;
      if (y - ry - 1 >= 0) run -= h[(y - ry - 1) * gw + x]!;
      if (run > 0) out[y * gw + x] = 1;
    }
  }
  return out;
}

function round4(v: number): number {
  return Math.round(v * 10_000) / 10_000;
}
