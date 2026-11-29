import { DEVICE_HEIGHT_PX, DEVICE_WIDTH_PX, MAX_CROP_PIXELS_PER_CALL, MAX_CROPS_PER_CALL, type CropRequest } from "@inkloop/core";

/** Area press will count for a crop: its rectangle clamped to the page. */
function clampedArea(c: CropRequest): number {
  const x0 = Math.max(0, c.rect_px.x);
  const y0 = Math.max(0, c.rect_px.y);
  const x1 = Math.min(DEVICE_WIDTH_PX, c.rect_px.x + c.rect_px.w);
  const y1 = Math.min(DEVICE_HEIGHT_PX, c.rect_px.y + c.rect_px.h);
  return Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
}

/**
 * Split crop requests into calls press accepts: at most MAX_CROPS_PER_CALL
 * crops and MAX_CROP_PIXELS_PER_CALL pixels each, in the order given. A
 * single crop is at most one page, well under the pixel limit.
 */
export function cropBatches(crops: readonly CropRequest[]): CropRequest[][] {
  const batches: CropRequest[][] = [];
  let current: CropRequest[] = [];
  let pixels = 0;
  for (const c of crops) {
    const area = clampedArea(c);
    if (current.length && (current.length >= MAX_CROPS_PER_CALL || pixels + area > MAX_CROP_PIXELS_PER_CALL)) {
      batches.push(current);
      current = [];
      pixels = 0;
    }
    current.push(c);
    pixels += area;
  }
  if (current.length) batches.push(current);
  return batches;
}
