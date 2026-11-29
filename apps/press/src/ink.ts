import {
  keys,
  LayoutMap,
  MAX_CROP_PIXELS_PER_CALL,
  MAX_CROPS_PER_CALL,
  PRESS_REJECT_PREFIX,
  type CropRequest,
  type InkInspection,
  type InkRegions,
  type Rect,
} from "@inkloop/core";
import {
  analyzePage,
  annotatedPdf,
  assembleRegions,
  cropRegion,
  decodePage,
  inspectInk as inspect,
  MarkError,
  MarkFile,
  PngError,
  renderOverview,
  type InkPage,
  type PageAnalysis,
} from "@inkloop/ink";

/**
 * The ink side of press: `.mark` sidecars against the typeset layout. Every
 * function reads by key and overwrites the same keys with the same bytes on a
 * retry. Pages are decoded one at a time; a Manta page is 4.9 MB of ink plus
 * 4.9 MB of page pixels, so holding them all would not fit 128 MB.
 */

/** Crops per call and their total area (shared with callers through core, which batch to fit). */
export const MAX_CROPS = MAX_CROPS_PER_CALL;
export const MAX_CROP_PIXELS = MAX_CROP_PIXELS_PER_CALL;

const CROP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.png$/;

const reject = (why: string) => new Error(PRESS_REJECT_PREFIX + why);

async function getBytes(bucket: R2Bucket, key: string, what: string): Promise<Uint8Array> {
  const object = await bucket.get(key);
  // Missing objects are retryable: the hub may not have finished writing them.
  if (!object) throw new Error(`${what} not found: ${key}`);
  return new Uint8Array(await object.arrayBuffer());
}

async function getLayout(bucket: R2Bucket, itemId: string): Promise<LayoutMap> {
  const bytes = await getBytes(bucket, keys.layout(itemId), "layout");
  return LayoutMap.parse(JSON.parse(new TextDecoder().decode(bytes)));
}

/** Parses the sidecar; any defect in it is permanent, so it becomes a press-reject. */
async function getMark(bucket: R2Bucket, itemId: string, sha256: string): Promise<MarkFile> {
  const bytes = await getBytes(bucket, keys.mark(itemId, sha256), "mark");
  const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (digest !== sha256.toLowerCase()) throw reject(`mark bytes hash to ${digest}, not ${sha256}`);
  return markCall(() => MarkFile.parse(bytes));
}

/** Runs ink work, turning a malformed or mismatched sidecar into a press-reject. */
function markCall<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof MarkError) throw reject(`mark ${e.message}`);
    throw e;
  }
}

async function markCallAsync<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof MarkError) throw reject(`mark ${e.message}`);
    throw e;
  }
}

/** Decodes a stored page image; a broken one is our own artefact, so the error stays retryable (re-typeset fixes it). */
async function getPage(bucket: R2Bucket, itemId: string, page: number) {
  const bytes = await getBytes(bucket, keys.pagePng(itemId, page), "page image");
  try {
    return decodePage(bytes);
  } catch (e) {
    if (e instanceof PngError || e instanceof MarkError) throw new Error(`page image ${page} of ${itemId} is unreadable: ${e.message}`);
    throw e;
  }
}

export async function inspectInk(bucket: R2Bucket, req: { itemId: string; markSha256: string }): Promise<InkInspection> {
  const [mark, layout] = await Promise.all([getMark(bucket, req.itemId, req.markSha256), getLayout(bucket, req.itemId)]);
  return markCall(() => inspect(mark, layout));
}

export async function analyzeInk(
  bucket: R2Bucket,
  req: { itemId: string; reviewId: string; markSha256: string },
): Promise<InkRegions> {
  const { itemId, reviewId, markSha256 } = req;
  const [mark, layout] = await Promise.all([getMark(bucket, itemId, markSha256), getLayout(bucket, itemId)]);
  const answerFields = new Set(layout.fields.filter((f) => f.kind === "answer").map((f) => f.id));

  const analyses: PageAnalysis[] = [];
  for (const page of mark.pages) {
    const ink = markCall(() => mark.decodePage(page.page));
    if (ink.inkPixels === 0) continue;
    const analysis = markCall(() => analyzePage(ink, layout));
    analyses.push(analysis);
    // An overview is for the structure pass: only pages with something for a model to look at.
    const answered = analysis.fields.some((f) => answerFields.has(f.field_id) && f.state !== "empty");
    if (analysis.clusters.length > 0 || answered) {
      const pageImage = await getPage(bucket, itemId, ink.page);
      const png = markCall(() => renderOverview(pageImage, ink, analysis.clusters));
      await bucket.put(keys.overview(itemId, reviewId, ink.page), png, { httpMetadata: { contentType: "image/png" } });
    }
  }
  const regions = markCall(() => assembleRegions(mark, layout, markSha256, analyses));

  const pdf = await getBytes(bucket, keys.pdf(itemId), "pdf");
  const annotated = await markCallAsync(() => annotatedPdf(pdf, mark.inkPages()));
  await bucket.put(keys.annotatedPdf(itemId, reviewId), annotated, { httpMetadata: { contentType: "application/pdf" } });
  // Written last: its presence means the overviews and the annotated PDF exist.
  await bucket.put(keys.regions(itemId, reviewId), JSON.stringify(regions), { httpMetadata: { contentType: "application/json" } });
  return regions;
}

export async function crop(
  bucket: R2Bucket,
  req: { itemId: string; reviewId: string; markSha256: string; crops: CropRequest[] },
): Promise<{ written: string[] }> {
  const { itemId, reviewId, crops } = req;
  if (crops.length > MAX_CROPS) throw reject(`${crops.length} crops requested; the limit is ${MAX_CROPS}`);
  const [mark, layout] = await Promise.all([getMark(bucket, itemId, req.markSha256), getLayout(bucket, itemId)]);

  const clamped = crops.map((c) => {
    if (!CROP_NAME.test(c.name)) throw reject(`crop name ${JSON.stringify(c.name)} must be a plain file name ending in .png`);
    if (!Number.isInteger(c.page) || c.page < 1 || c.page > layout.pages) throw reject(`crop ${c.name}: page ${c.page} is not in the document`);
    const rect = clampRect(c.rect_px, mark.width, mark.height);
    if (!rect) throw reject(`crop ${c.name}: rectangle lies outside the page`);
    return { ...c, rect_px: rect };
  });
  if (new Set(clamped.map((c) => c.name)).size !== clamped.length) throw reject("crop names must be unique");
  const pixels = clamped.reduce((n, c) => n + c.rect_px.w * c.rect_px.h, 0);
  if (pixels > MAX_CROP_PIXELS) throw reject(`crops cover ${pixels} px; the limit is ${MAX_CROP_PIXELS}`);

  const written: string[] = [];
  const pages = [...new Set(clamped.map((c) => c.page))].sort((a, b) => a - b);
  for (const page of pages) {
    const ink = markCall(() => (mark.pages.some((p) => p.page === page) ? mark.decodePage(page) : blankInk(page, mark.width, mark.height)));
    const pageImage = await getPage(bucket, itemId, page);
    for (const c of clamped.filter((c) => c.page === page)) {
      const png = markCall(() => cropRegion(pageImage, ink, c.rect_px));
      const key = keys.crop(itemId, reviewId, c.name);
      await bucket.put(key, png, { httpMetadata: { contentType: "image/png" } });
      written.push(key);
    }
  }
  return { written };
}

/** Integer pixel rect clamped to the screen, or null when nothing is left. */
function clampRect(r: Rect, width: number, height: number): Rect | null {
  if (![r.x, r.y, r.w, r.h].every(Number.isFinite)) return null;
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(width, Math.ceil(r.x + r.w));
  const y1 = Math.min(height, Math.ceil(r.y + r.h));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** A crop may be asked of a page the pen never touched (a field, the context around a note). */
function blankInk(page: number, width: number, height: number): InkPage {
  return { page, width, height, data: new Uint8Array(width * height), inkPixels: 0, bbox: null };
}
