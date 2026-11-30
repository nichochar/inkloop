import type { InkCluster, LayoutBlock, Rect, Transcription } from "@inkloop/core";
import { PX_PER_PT, rectPxToPt } from "@inkloop/core";
import type { Grouped } from "./structure.ts";
import { unionPx } from "./util.ts";

/**
 * Ink the structure pass left out. It is never dropped: handwriting becomes a
 * note, anything else is reported as unclassified. Grouping here is geometry
 * only; a model is used only to read the writing, through the same
 * transcription path as every other note, and its reading decides whether the
 * ink was writing at all.
 *
 * - Clusters join when their bounding boxes are at most `joinXPt` apart
 *   across and `joinYPt` apart down (both conditions). Ink segmentation splits
 *   at 13.5 x 5.8 pt between the nearest ink; boxes are closer than their ink,
 *   so this rejoins a word and the "!" written after it, or two lines of one
 *   note, without reaching a separate note a line or two away.
 * - The same rule attaches a left-out cluster to the handwriting of a note
 *   the model did make.
 * - A group whose box is under `minSizePt` on its longer side is a speck (a
 *   dot, a tick's tail) and is not sent to a model.
 * - A free note targets the nearest printed block when the vertical gap to it
 *   is at most `nearBlockPt` (about two lines), otherwise only its page.
 */
export const LEFTOVER_RULES = {
  joinXPt: 18,
  joinYPt: 9,
  minSizePt: 8,
  nearBlockPt: 24,
} as const;

/** Gap between two intervals; 0 when they overlap. */
function gap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.max(a0, b0) - Math.min(a1, b1));
}

/** Boxes in device px, thresholds in pt. */
function joined(a: Rect, b: Rect): boolean {
  return (
    gap(a.x, a.x + a.w, b.x, b.x + b.w) <= LEFTOVER_RULES.joinXPt * PX_PER_PT &&
    gap(a.y, a.y + a.h, b.y, b.y + b.h) <= LEFTOVER_RULES.joinYPt * PX_PER_PT
  );
}

/**
 * Adds each left-out cluster that lies next to a note's handwriting to that
 * note (repeatedly, so a chain of small strokes follows the word). Groups
 * without handwriting are not extended: a mark's grouping stays the model's.
 */
export function attachToNotes(groups: Grouped[], leftover: InkCluster[]): { groups: Grouped[]; leftover: InkCluster[] } {
  const out = groups.map((g) => ({ ...g, clusters: [...g.clusters], noteClusters: [...g.noteClusters] }));
  let rest = [...leftover];
  for (let changed = true; changed; ) {
    changed = false;
    for (const c of rest) {
      const g = out.find((x) => x.page === c.page && x.noteClusters.some((n) => joined(n.bbox_px, c.bbox_px)));
      if (!g) continue;
      g.clusters.push(c);
      g.noteClusters.push(c);
      rest = rest.filter((x) => x !== c);
      changed = true;
      break;
    }
  }
  return { groups: out, leftover: rest };
}

/** Left-out clusters in connected groups (same page, joined by proximity), ordered by page, top, left. */
export function joinLeftover(leftover: InkCluster[]): InkCluster[][] {
  const groups: InkCluster[][] = [];
  const seen = new Set<InkCluster>();
  const ordered = [...leftover].sort((a, b) => a.page - b.page || a.bbox_px.y - b.bbox_px.y || a.bbox_px.x - b.bbox_px.x);
  for (const start of ordered) {
    if (seen.has(start)) continue;
    seen.add(start);
    const group = [start];
    for (let i = 0; i < group.length; i++) {
      for (const c of ordered) {
        if (seen.has(c) || c.page !== start.page || !joined(group[i]!.bbox_px, c.bbox_px)) continue;
        seen.add(c);
        group.push(c);
      }
    }
    groups.push(group.sort((a, b) => a.bbox_px.y - b.bbox_px.y || a.bbox_px.x - b.bbox_px.x));
  }
  return groups;
}

/** Big enough to be worth reading: not a dot or a short stroke. */
export function largeEnough(clusters: InkCluster[]): boolean {
  const r = rectPxToPt(unionPx(clusters));
  return Math.max(r.w, r.h) >= LEFTOVER_RULES.minSizePt;
}

/**
 * Whether a reading shows the ink was writing: some letter, digit or question
 * mark. Unreadable (null) or a lone stroke read as punctuation ("/", "|", "-")
 * is not; that ink stays unclassified with its crop.
 */
export function isWriting(t: Transcription): boolean {
  return t.text !== null && /[\p{L}\p{N}?]/u.test(t.text);
}

/** The printed block nearest the ink vertically, when it is close enough to be what the note is about. */
export function nearestBlock(clusters: InkCluster[], pageBlocks: LayoutBlock[]): LayoutBlock | undefined {
  const r = rectPxToPt(unionPx(clusters));
  let best: LayoutBlock | undefined;
  let bestGap = Infinity;
  for (const b of pageBlocks) {
    const d = gap(r.y, r.y + r.h, b.y0, b.y1);
    if (d < bestGap) {
      best = b;
      bestGap = d;
    }
  }
  return bestGap <= LEFTOVER_RULES.nearBlockPt ? best : undefined;
}

/**
 * A note on its own, placed by geometry: in the margin when most of its ink
 * is, otherwise in the text column. Intent is the safe default and confidence
 * medium, since what it refers to is inferred from position alone.
 */
export function freeNote(clusters: InkCluster[], pageBlocks: LayoutBlock[]): Grouped {
  const ink = (cs: InkCluster[]) => cs.reduce((n, c) => n + c.ink_px, 0);
  const margin = ink(clusters.filter((c) => c.zone === "margin")) * 2 > ink(clusters);
  const block = nearestBlock(clusters, pageBlocks);
  return {
    page: clusters[0]!.page,
    clusters,
    noteClusters: clusters,
    kind: margin ? "margin_note" : "inline_note",
    intent: "comment",
    confidence: "medium",
    source: "geometry",
    ...(block ? { block } : {}),
    quoteVerified: false,
  };
}
