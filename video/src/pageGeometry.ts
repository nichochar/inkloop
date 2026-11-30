/**
 * Geometry of the real page images (public/assets/page{1,2,3}.png), in page
 * px (each page is 1920 x 2560; 1 pt = 4.1667 px). Use these with
 * <TabletPage> children so every chapter draws the running example in the
 * same place.
 *
 * Measured from the PNGs (pixel crops) / derived from layout.json. Rects are {x, y, w, h}.
 * Text baselines on page 1: "three" 1338, "duplicate reviews" 1400, "(default 90 s)" 2065.
 */
import type { Rect } from "./components/motion";

export const PAGE = { w: 1920, h: 2560, pxPerPt: 4.1667 } as const;

export const pt = (v: number) => v * PAGE.pxPerPt;

/** Every page: footer Done box (layout field done-p1/2/3). */
export const DONE_BOX: Rect = { x: 1683, y: 2429, w: 92, h: 92 };

/** Text column right edge; the note margin is x 1462..1920. */
export const TEXT_RIGHT = 1462;
export const NOTE_MARGIN: Rect = { x: 1462, y: 0, w: 458, h: 2560 };
/** Left text edge (36 pt). */
export const TEXT_LEFT = 150;

/** Page 1 */
export const P1 = {
  title: { x: 150, y: 120, w: 1300, h: 220 } as Rect,
  /** "(default 90 s)" in Approach list item 2 (running example a1). */
  default90: { x: 640, y: 2020, w: 276, h: 62 } as Rect,
  /** "three duplicate reviews": spans two lines (running example a2). */
  threeDuplicate: [
    { x1: 1252, x2: 1384, y: 1354 },
    { x1: 148, x2: 552, y: 1418 },
  ],
  /** Block b4: Context paragraph, source line 7 (y 216.43..339.77 pt). */
  b4: { x: 150, y: pt(216.43), w: 1312, h: pt(339.77 - 216.43) } as Rect,
  /** Block b7: Approach list, source lines 13 to 17 (page 1 part). */
  b7: { x: 150, y: pt(421.13), w: 1312, h: pt(544.47 - 421.13) } as Rect,
  /** Where the running example's margin note sits ("too long? try 30s"). */
  marginNote: { x: 1496, y: 2050 },
  /** Arrow from the circle to the margin note. */
  noteArrow: { from: [936, 2096] as [number, number], to: [1478, 2120] as [number, number] },
};

/** Page 2 */
export const P2 = {
  /** Checkbox cb3 "Hash-based idempotency…" (running example tick). */
  cb3: { x: 150, y: 1556, w: 54, h: 54 } as Rect,
  /** Code block b8. */
  code: { x: 150, y: pt(113.81), w: 1312, h: pt(259.1 - 113.81) } as Rect,
  /** Checklist b10. */
  checklist: { x: 150, y: pt(297.01), w: 1312, h: pt(551.67 - 297.01) } as Rect,
};

/** Page 3 */
export const P3 = {
  /** Answer box ans1 "Which debounce window should we ship, and why?" */
  ans1: { x: 150, y: 292, w: 1312, h: 325 } as Rect,
  /** Where the handwritten answer goes inside ans1. */
  answerText: { x: 200, y: 318 },
  table: { x: 150, y: pt(383.86), w: 1312, h: pt(464.61 - 383.86) } as Rect,
};

/** The running example's texts (illustrations, see STORYBOARD.md). */
export const RUNNING = {
  a1Note: "too long? try 30s",
  answer: "60 s, covers two syncs",
} as const;
