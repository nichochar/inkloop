import type { Rect } from "@inkloop/core";

/**
 * One inked page at device resolution.
 *
 * `data` holds one byte per device pixel, row-major:
 * - `0`: no ink (transparent, or white ink that paints over what is below it)
 * - bit 7 (`INK_MARKER`) set: highlighter/marker ink, clear: pen ink
 * - bits 0..6: darkness 1..127 (127 is black, small values are light grey)
 *
 * That keeps the e-ink grey tone and the pen/marker distinction in 4.9 MB for a
 * Manta page instead of a 20 MB RGBA buffer.
 */
export interface InkPage {
  /** 1-based PDF page number. */
  page: number;
  width: number;
  height: number;
  data: Uint8Array;
  /** Count of non-zero bytes in `data`. */
  inkPixels: number;
  /** Tight bounding box of the ink in device px, or null when there is none. */
  bbox: Rect | null;
}

export const INK_MARKER = 0x80;
export const INK_LEVEL_MASK = 0x7f;
export const INK_LEVEL_MAX = 127;

/** Ink byte for a grey level as the device renders it (0 black .. 255 transparent), or 0 for white/none. */
export function inkByteForGrey(grey: number, marker: boolean): number {
  // 0xFE is the device's white (paint-over) ink; 0xFF is the transparent background.
  if (grey >= 0xfe) return 0;
  const level = Math.max(1, Math.round(((255 - grey) * INK_LEVEL_MAX) / 255));
  return marker ? INK_MARKER | level : level;
}

/** Darkness of an ink byte as 0..1. */
export function inkAlpha(v: number): number {
  return (v & INK_LEVEL_MASK) / INK_LEVEL_MAX;
}

export function isMarker(v: number): boolean {
  return (v & INK_MARKER) !== 0;
}

/** Recount ink pixels and the tight bounding box after `data` was filled. */
export function measureInk(width: number, height: number, data: Uint8Array): { inkPixels: number; bbox: Rect | null } {
  let count = 0;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let rowFirst = -1;
    let rowLast = -1;
    for (let x = 0; x < width; x++) {
      if (data[row + x] !== 0) {
        count++;
        if (rowFirst < 0) rowFirst = x;
        rowLast = x;
      }
    }
    if (rowFirst >= 0) {
      if (y < y0) y0 = y;
      y1 = y;
      if (rowFirst < x0) x0 = rowFirst;
      if (rowLast > x1) x1 = rowLast;
    }
  }
  return { inkPixels: count, bbox: count === 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } };
}
