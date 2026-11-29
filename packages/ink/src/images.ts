import type { InkCluster, Rect } from "@inkloop/core";
import { drawText, fillRect, GLYPH_H, textWidth } from "./font.ts";
import { INK_LEVEL_MASK, INK_LEVEL_MAX, INK_MARKER, type InkPage } from "./inkpage.ts";
import { MarkError } from "./mark.ts";
import { decodeGray, encodeRgb, type GrayImage, type RgbImage } from "./png.ts";

/**
 * Page + ink composites for the vision models. Ink is drawn in a saturated
 * blue so it never reads as printed (black) text; highlighter is a translucent
 * amber multiplied over the page so the text under it stays legible.
 */
export const PEN_RGB = [0, 72, 235] as const;
export const HIGHLIGHT_RGB = [255, 176, 0] as const;
/** Strength of a black highlighter stroke's tint; lighter highlighter greys tint less. */
const HIGHLIGHT_STRENGTH = 0.65;
/** Cluster boxes and their number tags on overviews: a red that stays distinct from the blue ink and the black text. */
export const LABEL_RGB = [214, 0, 64] as const;
const WHITE = [255, 255, 255] as const;

export type PageInput = Uint8Array | GrayImage;

/** Decode a stored page PNG once when several images are cut from the same page. */
export function decodePage(png: Uint8Array): GrayImage {
  return decodeGray(png);
}

function asGray(page: PageInput): GrayImage {
  return page instanceof Uint8Array ? decodeGray(page) : page;
}

function checkSize(page: GrayImage, ink: InkPage): void {
  if (page.width !== ink.width || page.height !== ink.height) {
    throw new MarkError("mismatch", `page image is ${page.width}x${page.height} but the ink is ${ink.width}x${ink.height}`);
  }
}

/** Composite pixels [x0, x1) of row y into `out` (RGB) starting at `o`. */
function compositeRow(page: GrayImage, ink: InkPage, y: number, x0: number, x1: number, out: Uint8Array, o: number): void {
  const row = y * page.width;
  for (let x = x0; x < x1; x++, o += 3) {
    const g = page.data[row + x]!;
    const v = ink.data[row + x]!;
    if (v === 0) {
      out[o] = g;
      out[o + 1] = g;
      out[o + 2] = g;
    } else if (v & INK_MARKER) {
      const s = (HIGHLIGHT_STRENGTH * (v & INK_LEVEL_MASK)) / INK_LEVEL_MAX;
      out[o] = Math.round((g * (255 - s * (255 - HIGHLIGHT_RGB[0]))) / 255);
      out[o + 1] = Math.round((g * (255 - s * (255 - HIGHLIGHT_RGB[1]))) / 255);
      out[o + 2] = Math.round((g * (255 - s * (255 - HIGHLIGHT_RGB[2]))) / 255);
    } else {
      const a = (v & INK_LEVEL_MASK) / INK_LEVEL_MAX;
      out[o] = Math.round(g * (1 - a) + PEN_RGB[0] * a);
      out[o + 1] = Math.round(g * (1 - a) + PEN_RGB[1] * a);
      out[o + 2] = Math.round(g * (1 - a) + PEN_RGB[2] * a);
    }
  }
}

/** The whole page at device resolution with the ink drawn over it. 14.7 MB for a Manta page; prefer the crop/overview functions. */
export function compositePage(page: PageInput, ink: InkPage): RgbImage {
  const gray = asGray(page);
  checkSize(gray, ink);
  const out = new Uint8Array(gray.width * gray.height * 3);
  for (let y = 0; y < gray.height; y++) compositeRow(gray, ink, y, 0, gray.width, out, y * gray.width * 3);
  return { width: gray.width, height: gray.height, data: out };
}

/** A full-resolution composited crop as PNG. `rect_px` is clamped to the page; an empty result throws RangeError. */
export function cropRegion(page: PageInput, ink: InkPage, rect_px: Rect): Uint8Array {
  const gray = asGray(page);
  checkSize(gray, ink);
  const x0 = Math.max(0, Math.floor(rect_px.x));
  const y0 = Math.max(0, Math.floor(rect_px.y));
  const x1 = Math.min(gray.width, Math.ceil(rect_px.x + rect_px.w));
  const y1 = Math.min(gray.height, Math.ceil(rect_px.y + rect_px.h));
  if (x1 <= x0 || y1 <= y0) throw new RangeError(`crop ${JSON.stringify(rect_px)} lies outside the ${gray.width}x${gray.height} page`);
  const w = x1 - x0;
  const out = new Uint8Array(w * (y1 - y0) * 3);
  for (let y = y0; y < y1; y++) compositeRow(gray, ink, y, x0, x1, out, (y - y0) * w * 3);
  return encodeRgb({ width: w, height: y1 - y0, data: out });
}

export interface OverviewOptions {
  /** Longest side of the output in px. Default 1600. */
  maxSide?: number;
}

/**
 * The composited page, downscaled with area averaging (each output pixel is the
 * exact mean of the source pixels it covers, which keeps thin text strokes
 * readable), with every cluster outlined and tagged with its number (the `n`
 * of `p<page>c<n>`). Rows are composited and reduced one at a time, so no
 * full-resolution RGB buffer is ever held.
 */
export function renderOverview(page: PageInput, ink: InkPage, clusters: readonly InkCluster[], opts: OverviewOptions = {}): Uint8Array {
  const gray = asGray(page);
  checkSize(gray, ink);
  const maxSide = opts.maxSide ?? 1600;
  const f = Math.min(1, maxSide / Math.max(gray.width, gray.height));
  const ow = Math.max(1, Math.round(gray.width * f));
  const oh = Math.max(1, Math.round(gray.height * f));
  const out = downscaleComposite(gray, ink, ow, oh);
  drawClusters(out, ow, oh, clusters.filter((c) => c.page === ink.page), ow / gray.width, oh / gray.height);
  return encodeRgb({ width: ow, height: oh, data: out });
}

function downscaleComposite(gray: GrayImage, ink: InkPage, ow: number, oh: number): Uint8Array {
  const { width: w, height: h } = gray;
  const sx = w / ow;
  const sy = h / oh;
  // Horizontal taps: each output column averages the source columns it overlaps, weighted by overlap.
  const tapStart = new Int32Array(ow);
  const tapCount = new Int32Array(ow);
  const weights: number[] = [];
  for (let ox = 0; ox < ow; ox++) {
    const a = ox * sx;
    const b = Math.min(w, (ox + 1) * sx);
    tapStart[ox] = weights.length;
    for (let x = Math.floor(a); x < Math.ceil(b); x++) weights.push((Math.min(b, x + 1) - Math.max(a, x)) / sx, x);
    tapCount[ox] = (weights.length - tapStart[ox]!) / 2;
  }
  const taps = Float64Array.from(weights);
  const src = new Uint8Array(w * 3);
  const hrow = new Float32Array(ow * 3);
  let cur = new Float32Array(ow * 3);
  let next = new Float32Array(ow * 3);
  let curRow = 0;
  const out = new Uint8Array(ow * oh * 3);
  const flush = (): void => {
    const o = curRow * ow * 3;
    for (let i = 0; i < ow * 3; i++) out[o + i] = Math.min(255, Math.max(0, Math.round(cur[i]!)));
    [cur, next] = [next, cur];
    next.fill(0);
    curRow++;
  };
  for (let y = 0; y < h; y++) {
    compositeRow(gray, ink, y, 0, w, src, 0);
    for (let ox = 0; ox < ow; ox++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let t = 0, p = tapStart[ox]!; t < tapCount[ox]!; t++, p += 2) {
        const wt = taps[p]!;
        const so = taps[p + 1]! * 3;
        r += src[so]! * wt;
        g += src[so + 1]! * wt;
        b += src[so + 2]! * wt;
      }
      hrow[ox * 3] = r;
      hrow[ox * 3 + 1] = g;
      hrow[ox * 3 + 2] = b;
    }
    // Source row [y, y+1) spreads over the (at most two) output rows it overlaps.
    for (let oy = curRow; oy < Math.min(oh, curRow + 2); oy++) {
      const wt = (Math.min(y + 1, (oy + 1) * sy) - Math.max(y, oy * sy)) / sy;
      if (wt <= 0) continue;
      const acc = oy === curRow ? cur : next;
      for (let i = 0; i < ow * 3; i++) acc[i]! += hrow[i]! * wt;
    }
    while (curRow < oh && y + 1 >= (curRow + 1) * sy - 1e-9) flush();
  }
  while (curRow < oh) flush();
  return out;
}

/** Glyph scale on overviews: 7 font rows x 3 = 21 px tall digits on a ~1600 px page. */
const LABEL_SCALE = 3;
const LABEL_PAD = 4;
const BOX_PAD = 5;
const BOX_STROKE = 3;

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function overlap(a: Box, b: Box): number {
  return Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
}

/**
 * Outline each cluster and place its number tag just outside a corner of the
 * box, at whichever of eight spots covers the least: dark pixels (printed
 * text, ink, earlier tags and box outlines) plus twice its overlap with any
 * cluster box. The first spot wins a tie, so placement is deterministic.
 */
function drawClusters(rgb: Uint8Array, w: number, h: number, clusters: readonly InkCluster[], fx: number, fy: number): void {
  const boxes: Box[] = clusters.map((c) => ({
    x0: Math.max(0, Math.floor(c.bbox_px.x * fx) - BOX_PAD),
    y0: Math.max(0, Math.floor(c.bbox_px.y * fy) - BOX_PAD),
    x1: Math.min(w, Math.ceil((c.bbox_px.x + c.bbox_px.w) * fx) + BOX_PAD),
    y1: Math.min(h, Math.ceil((c.bbox_px.y + c.bbox_px.h) * fy) + BOX_PAD),
  }));
  for (const b of boxes) {
    fillRect(rgb, w, h, b.x0, b.y0, b.x1 - b.x0, BOX_STROKE, LABEL_RGB);
    fillRect(rgb, w, h, b.x0, b.y1 - BOX_STROKE, b.x1 - b.x0, BOX_STROKE, LABEL_RGB);
    fillRect(rgb, w, h, b.x0, b.y0, BOX_STROKE, b.y1 - b.y0, LABEL_RGB);
    fillRect(rgb, w, h, b.x1 - BOX_STROKE, b.y0, BOX_STROKE, b.y1 - b.y0, LABEL_RGB);
  }
  clusters.forEach((c, i) => {
    const text = c.id.slice(c.id.lastIndexOf("c") + 1);
    const lw = textWidth(text, LABEL_SCALE) + 2 * LABEL_PAD;
    const lh = GLYPH_H * LABEL_SCALE + 2 * LABEL_PAD;
    const b = boxes[i]!;
    const candidates: [number, number][] = [
      [b.x0, b.y0 - lh],
      [b.x1 - lw, b.y0 - lh],
      [b.x0 - lw, b.y0],
      [b.x1, b.y0],
      [b.x0, b.y1],
      [b.x1 - lw, b.y1],
      [b.x0 - lw, b.y1 - lh],
      [b.x1, b.y1 - lh],
    ];
    let best: Box | null = null;
    let bestScore = Infinity;
    for (const [cx, cy] of candidates) {
      const x0 = Math.min(Math.max(0, cx), w - lw);
      const y0 = Math.min(Math.max(0, cy), h - lh);
      const tag = { x0, y0, x1: x0 + lw, y1: y0 + lh };
      let score = darkPixels(rgb, w, tag);
      for (const other of boxes) score += 2 * overlap(tag, other);
      if (score < bestScore) {
        bestScore = score;
        best = tag;
      }
    }
    const tag = best!;
    fillRect(rgb, w, h, tag.x0, tag.y0, lw, lh, LABEL_RGB);
    drawText(rgb, w, h, text, tag.x0 + LABEL_PAD, tag.y0 + LABEL_PAD, LABEL_SCALE, WHITE);
  });
}

/** Pixels under `b` darker than mid-grey: text, ink, outlines and tags already drawn. */
function darkPixels(rgb: Uint8Array, w: number, b: Box): number {
  let n = 0;
  for (let y = b.y0; y < b.y1; y++) {
    for (let x = b.x0; x < b.x1; x++) {
      const o = (y * w + x) * 3;
      if (rgb[o]! * 299 + rgb[o + 1]! * 587 + rgb[o + 2]! * 114 < 160_000) n++;
    }
  }
  return n;
}
