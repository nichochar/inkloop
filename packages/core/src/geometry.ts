import { z } from "zod";

/**
 * Coordinate systems.
 *
 * - **pt**: PDF points, origin at the page's top-left, y grows downward.
 * - **px**: device pixels on the Manta screen (1920 x 2560), same origin and direction.
 *
 * Every inkloop page is exactly 3:4, so one scale maps between them and there is
 * no letterboxing: `pt = px * PT_PER_PX`.
 */
export const DEVICE_WIDTH_PX = 1920;
export const DEVICE_HEIGHT_PX = 2560;
export const PAGE_WIDTH_PT = 460.8;
export const PAGE_HEIGHT_PT = 614.4;
export const PT_PER_PX = PAGE_WIDTH_PT / DEVICE_WIDTH_PX; // 0.24
export const PX_PER_PT = DEVICE_WIDTH_PX / PAGE_WIDTH_PT; // 4.1666...

/** Page margins in pt. The wide right margin is the note column. */
export const MARGIN_PT = { left: 36, right: 110, top: 36, bottom: 68 } as const;
/** x (pt) where the printed text column ends and the note margin begins. */
export const TEXT_RIGHT_EDGE_PT = PAGE_WIDTH_PT - MARGIN_PT.right;

/** Axis-aligned rectangle: top-left corner plus size. Unit is given by the field name that holds it. */
export const Rect = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
});
export type Rect = z.infer<typeof Rect>;

export function rectPtToPx(r: Rect): Rect {
  return { x: r.x * PX_PER_PT, y: r.y * PX_PER_PT, w: r.w * PX_PER_PT, h: r.h * PX_PER_PT };
}

export function rectPxToPt(r: Rect): Rect {
  return { x: r.x * PT_PER_PX, y: r.y * PT_PER_PX, w: r.w * PT_PER_PX, h: r.h * PT_PER_PX };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function rectUnion(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

/** Grow a rect by `pad` on every side, clamped to `bounds` when given. */
export function rectPad(r: Rect, pad: number, bounds?: Rect): Rect {
  let x = r.x - pad;
  let y = r.y - pad;
  let x2 = r.x + r.w + pad;
  let y2 = r.y + r.h + pad;
  if (bounds) {
    x = Math.max(x, bounds.x);
    y = Math.max(y, bounds.y);
    x2 = Math.min(x2, bounds.x + bounds.w);
    y2 = Math.min(y2, bounds.y + bounds.h);
  }
  return { x, y, w: Math.max(0, x2 - x), h: Math.max(0, y2 - y) };
}
