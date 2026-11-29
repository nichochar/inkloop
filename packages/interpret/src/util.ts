import type { Confidence, InkCluster, LayoutMap, Rect } from "@inkloop/core";
import { rectPad, rectPxToPt, rectUnion } from "@inkloop/core";

/** Runs async tasks with at most `n` in flight; keeps the order of results. */
export function limiter(n: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  const next = () => {
    if (active >= n) return;
    const run = queue.shift();
    if (run) {
      active++;
      run();
    }
  };
  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      queue.push(() => {
        task()
          .then(resolve, reject)
          .finally(() => {
            active--;
            next();
          });
      });
      next();
    });
}

export function unionPx(clusters: InkCluster[]): Rect {
  return clusters.map((c) => c.bbox_px).reduce((a, b) => rectUnion(a, b));
}

export function unionPt(clusters: InkCluster[]): Rect {
  const r = rectPxToPt(unionPx(clusters));
  return { x: round2(r.x), y: round2(r.y), w: round2(r.w), h: round2(r.h) };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function pageBoundsPx(layout: LayoutMap): Rect {
  return {
    x: 0,
    y: 0,
    w: Math.round(layout.page_size_pt.w * layout.px_per_pt),
    h: Math.round(layout.page_size_pt.h * layout.px_per_pt),
  };
}

/** Integer pixel rect, padded and clamped to the page. */
export function cropRect(r: Rect, padPx: number, bounds: Rect): Rect {
  const p = rectPad(r, padPx, bounds);
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  return { x, y, w: Math.ceil(p.x + p.w) - x, h: Math.ceil(p.y + p.h) - y };
}

const ORDER: Confidence[] = ["low", "medium", "high"];

export function lowerConfidence(c: Confidence): Confidence {
  return ORDER[Math.max(0, ORDER.indexOf(c) - 1)]!;
}

export function capConfidence(c: Confidence, cap: Confidence): Confidence {
  return ORDER[Math.min(ORDER.indexOf(c), ORDER.indexOf(cap))]!;
}
