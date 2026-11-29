import type { Rect } from "@inkloop/core";

/**
 * Where a PDF page sits on the device screen. The viewer aspect-fits and centres
 * the page, so for inkloop's 3:4 pages on the 3:4 Manta this is a single scale
 * (4.1666 px/pt) with no offset; other aspects get letterboxed. Ported from the
 * prototype's placement.py.
 */
export interface Placement {
  /** Device px per PDF pt. */
  scale: number;
  offsetX: number;
  offsetY: number;
}

export function placement(pageWidthPt: number, pageHeightPt: number, screenWidthPx: number, screenHeightPx: number): Placement {
  if (!(pageWidthPt > 0 && pageHeightPt > 0)) throw new RangeError("page size must be positive");
  const scale = Math.min(screenWidthPx / pageWidthPt, screenHeightPx / pageHeightPt);
  const snap = (v: number): number => (Math.abs(v) < 1e-6 ? 0 : v);
  return {
    scale,
    offsetX: snap((screenWidthPx - pageWidthPt * scale) / 2),
    offsetY: snap((screenHeightPx - pageHeightPt * scale) / 2),
  };
}

export function rectToPx(p: Placement, r: Rect): Rect {
  return { x: r.x * p.scale + p.offsetX, y: r.y * p.scale + p.offsetY, w: r.w * p.scale, h: r.h * p.scale };
}
