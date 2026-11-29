import { zlibSync } from "fflate";
import { concatTransformationMatrix, drawObject, PDFDocument, popGraphicsState, pushGraphicsState } from "pdf-lib";
import { INK_LEVEL_MASK, INK_LEVEL_MAX, INK_MARKER, type InkPage } from "./inkpage.ts";
import { MarkError } from "./mark.ts";
import { placement } from "./placement.ts";

/**
 * Opacity of highlighter ink in the keepsake PDF: enough to see the band,
 * little enough to read the text under it.
 */
const HIGHLIGHT_ALPHA = 0.4;

/**
 * The original PDF with each inked page's ink overlaid as an image. Pen is
 * drawn in its own grey tone (black for the usual pen), highlighter
 * translucent. Text stays selectable; only the ink is raster.
 *
 * The ink goes in as a DeviceGray image with an SMask (alpha) cropped to the
 * ink's bounding box, deflated directly from the ink bytes. That is what an
 * embedded transparent PNG becomes inside a PDF anyway, without encoding a
 * full-page PNG for pdf-lib to decode and re-encode.
 */
export async function annotatedPdf(pdfBytes: Uint8Array, inkPages: Iterable<InkPage>): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  const pageCount = doc.getPageCount();
  for (const ink of inkPages) {
    if (!ink.bbox) continue;
    if (ink.page > pageCount) throw new MarkError("mismatch", `ink on page ${ink.page} but the PDF has ${pageCount} pages`);
    const page = doc.getPage(ink.page - 1);
    if (page.getRotation().angle % 360 !== 0) {
      throw new MarkError("unsupported", `page ${ink.page} is rotated; ink is only mapped onto unrotated pages`);
    }
    const { x: bx, y: by, w: bw, h: bh } = ink.bbox;
    const grey = new Uint8Array(bw * bh);
    const alpha = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) {
      const src = (by + y) * ink.width + bx;
      for (let x = 0; x < bw; x++) {
        const v = ink.data[src + x]!;
        if (v === 0) {
          grey[y * bw + x] = 255;
          continue;
        }
        grey[y * bw + x] = 255 - Math.round(((v & INK_LEVEL_MASK) * 255) / INK_LEVEL_MAX);
        alpha[y * bw + x] = v & INK_MARKER ? Math.round(255 * HIGHLIGHT_ALPHA) : 255;
      }
    }
    const image = (data: Uint8Array, extra: Record<string, unknown>) =>
      doc.context.register(
        doc.context.stream(zlibSync(data, { level: 6 }), {
          Type: "XObject",
          Subtype: "Image",
          Width: bw,
          Height: bh,
          ColorSpace: "DeviceGray",
          BitsPerComponent: 8,
          Filter: "FlateDecode",
          ...extra,
        }),
      );
    const smask = image(alpha, {});
    const xobject = image(grey, { SMask: smask });
    const name = page.node.newXObject("Ink", xobject);

    // The viewer shows the crop box aspect-fitted to the screen; ink px map back through the same placement.
    const box = page.getCropBox();
    const pl = placement(box.width, box.height, ink.width, ink.height);
    const wPt = bw / pl.scale;
    const hPt = bh / pl.scale;
    const left = box.x + (bx - pl.offsetX) / pl.scale;
    const bottom = box.y + box.height - (by - pl.offsetY) / pl.scale - hPt;
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(wPt, 0, 0, hPt, left, bottom), drawObject(name), popGraphicsState());
  }
  return doc.save();
}
