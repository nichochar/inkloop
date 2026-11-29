import { decode, encode } from "fast-png";
import { PDFDocument, PDFName, PDFDict, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { analyzePage } from "../src/analyze.ts";
import { compositePage, cropRegion, decodePage, HIGHLIGHT_RGB, LABEL_RGB, PEN_RGB, renderOverview } from "../src/images.ts";
import { MarkFile } from "../src/mark.ts";
import { annotatedPdf } from "../src/pdf.ts";
import { decodeGray, PngError } from "../src/png.ts";
import { ColorCode, InkCanvas, writeMark } from "../src/testing.ts";
import { inkOf, layout, pagePng } from "./helpers.ts";

const PAGE = pagePng();
const rgbAt = (img: { width: number; data: ArrayLike<number> }, x: number, y: number, ch = 3) => {
  const o = (y * img.width + x) * ch;
  return [img.data[o], img.data[o + 1], img.data[o + 2]];
};

describe("compositePage", () => {
  const ink = inkOf(new InkCanvas().fill(1000, 1000, 50, 50).fill(1000, 1200, 50, 50, ColorCode.markerBlack).fill(170, 170, 40, 20));
  const img = compositePage(PAGE, ink);

  it("draws pen ink in the pen colour, even over printed text", () => {
    expect(rgbAt(img, 1020, 1020)).toEqual([...PEN_RGB]);
    expect(rgbAt(img, 180, 175)).toEqual([...PEN_RGB]); // over a black "word"
  });

  it("multiplies highlighter over the page so text under it stays dark", () => {
    const [r, g, b] = rgbAt(img, 1020, 1205) as number[]; // white gap between text rows
    expect(rgbAt(img, 1020, 1240)).toEqual([0, 0, 0]); // a printed word under the band
    expect(r).toBe(255);
    expect(g).toBeLessThan(255);
    expect(b).toBeLessThan(g!);
    expect(b).toBeGreaterThanOrEqual(HIGHLIGHT_RGB[2]);
  });

  it("leaves pixels without ink as the page grey", () => {
    expect(rgbAt(img, 1500, 100)).toEqual([255, 255, 255]);
    expect(rgbAt(img, 160, 170)).toEqual([0, 0, 0]);
  });
});

describe("cropRegion", () => {
  const ink = inkOf(new InkCanvas().fill(1000, 1000, 50, 50));
  it("cuts a full-resolution composited crop", () => {
    const png = decode(cropRegion(PAGE, ink, { x: 990, y: 990, w: 100, h: 80 }));
    expect([png.width, png.height, png.channels]).toEqual([100, 80, 3]);
    expect(rgbAt(png, 5, 5)).toEqual([255, 255, 255]);
    expect(rgbAt(png, 20, 20)).toEqual([...PEN_RGB]);
  });

  it("clamps to the page and refuses an empty crop", () => {
    const png = decode(cropRegion(decodePage(PAGE), ink, { x: 1900, y: 2500, w: 100, h: 100 }));
    expect([png.width, png.height]).toEqual([20, 60]);
    expect(() => cropRegion(PAGE, ink, { x: 3000, y: 10, w: 5, h: 5 })).toThrow(RangeError);
  });

  it("refuses a page image of another size", () => {
    const tiny = encode({ width: 10, height: 10, data: new Uint8Array(100), channels: 1, depth: 8 });
    expect(() => cropRegion(tiny, ink, { x: 0, y: 0, w: 5, h: 5 })).toThrow(/mismatch/);
  });
});

describe("renderOverview", () => {
  const canvas = new InkCanvas().ellipse(800, 900, 200, 60, 5).scribbleText(1500, 880, 2, { wordWidth: 70 });
  const ink = inkOf(canvas);
  const { clusters } = analyzePage(ink, layout());
  const png = decode(renderOverview(PAGE, ink, clusters));
  const f = 1200 / 1920;
  const isLabel = (p: (number | undefined)[]) => p[0] === LABEL_RGB[0] && p[1] === LABEL_RGB[1] && p[2] === LABEL_RGB[2];

  it("downscales to a longest side of 1600", () => {
    expect([png.width, png.height]).toEqual([1200, 1600]);
  });

  it("keeps the ink blue after resampling", () => {
    const [r, g, b] = rgbAt(png, Math.round(600 * f), Math.round(900 * f)) as number[];
    expect(b).toBeGreaterThan(150);
    expect(r).toBeLessThan(120);
    expect(g).toBeLessThan(160);
  });

  it("outlines each cluster and tags it with its number", () => {
    expect(clusters).toHaveLength(2);
    for (const c of clusters) {
      const x0 = Math.floor(c.bbox_px.x * f) - 5;
      const y0 = Math.floor(c.bbox_px.y * f) - 5;
      expect(isLabel(rgbAt(png, x0 + 1, y0 + 10))).toBe(true); // left outline
      let tagPixels = 0;
      for (let y = Math.max(0, y0 - 40); y < y0 + 40; y++) for (let x = Math.max(0, x0 - 40); x < x0 + 200; x++) if (isLabel(rgbAt(png, x, y))) tagPixels++;
      expect(tagPixels).toBeGreaterThan(300);
    }
    // Nothing red far from the clusters.
    let stray = 0;
    for (let y = 1300; y < 1600; y++) for (let x = 0; x < 1200; x++) if (isLabel(rgbAt(png, x, y))) stray++;
    expect(stray).toBe(0);
  });
});

describe("decodeGray", () => {
  it("reads grey, 1-bit grey, RGBA and indexed PNGs", () => {
    const grey = encode({ width: 3, height: 1, data: Uint8Array.of(0, 128, 255), channels: 1, depth: 8 });
    expect([...decodeGray(grey).data]).toEqual([0, 128, 255]);
    const bits = encode({ width: 10, height: 2, data: Uint8Array.of(0b10100000, 0b00000000, 0b01000000, 0b00000000), channels: 1, depth: 1 });
    expect([...decodeGray(bits).data.subarray(0, 3)]).toEqual([255, 0, 255]);
    expect(decodeGray(bits).data[11]).toBe(255);
    const rgba = encode({ width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 0, 0, 0), channels: 4, depth: 8 });
    expect([...decodeGray(rgba).data]).toEqual([76, 255]);
    const indexed = encode({ width: 2, height: 1, data: Uint8Array.of(0b00010000), channels: 1, depth: 4, palette: [[255, 255, 255], [0, 0, 0]] });
    expect([...decodeGray(indexed).data]).toEqual([0, 255]);
  });

  it("refuses non-PNG bytes and oversized headers before decoding", () => {
    expect(() => decodeGray(new Uint8Array(40))).toThrow(PngError);
    const header = encode({ width: 1, height: 1, data: Uint8Array.of(0), channels: 1, depth: 8 }).slice();
    new DataView(header.buffer).setUint32(16, 100_000);
    new DataView(header.buffer).setUint32(20, 100_000);
    expect(() => decodeGray(header)).toThrow(/refusing/);
  });
});

describe("annotatedPdf", () => {
  async function threePages(): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    for (let i = 0; i < 3; i++) doc.addPage([460.8, 614.4]).drawText(`page ${i + 1}`, { x: 40, y: 560, size: 18 });
    return doc.save();
  }

  function inkImages(doc: PDFDocument, index: number): PDFRawStream[] {
    const resources = doc.getPage(index).node.Resources();
    const xobjects = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    if (!xobjects) return [];
    return xobjects
      .keys()
      .filter((k) => k.asString().startsWith("/Ink"))
      .map((k) => xobjects.lookup(k) as PDFRawStream);
  }

  it("keeps the page count and adds an image on inked pages only", async () => {
    const mark = MarkFile.parse(writeMark({ 2: new InkCanvas().ellipse(800, 900, 200, 60, 5).fill(100, 2000, 400, 40, ColorCode.markerGrayX2) }));
    const out = await PDFDocument.load(await annotatedPdf(await threePages(), mark.inkPages()));
    expect(out.getPageCount()).toBe(3);
    expect(inkImages(out, 0)).toHaveLength(0);
    expect(inkImages(out, 2)).toHaveLength(0);
    const [img] = inkImages(out, 1);
    const ink = mark.decodePage(2);
    expect(img!.dict.get(PDFName.of("Width"))?.toString()).toBe(String(ink.bbox!.w));
    expect(img!.dict.get(PDFName.of("Height"))?.toString()).toBe(String(ink.bbox!.h));
    expect(img!.dict.get(PDFName.of("SMask"))).toBeDefined();
    expect(out.getPage(1).getSize()).toEqual({ width: 460.8, height: 614.4 });
  });

  it("returns an equivalent PDF when there is no ink", async () => {
    const out = await PDFDocument.load(await annotatedPdf(await threePages(), MarkFile.parse(new Uint8Array(0)).inkPages()));
    expect(out.getPageCount()).toBe(3);
    expect([0, 1, 2].every((i) => inkImages(out, i).length === 0)).toBe(true);
  });

  it("refuses ink for a page the PDF does not have", async () => {
    const mark = MarkFile.parse(writeMark({ 5: new InkCanvas().dot(50, 50, 5) }));
    await expect(annotatedPdf(await threePages(), mark.inkPages())).rejects.toThrow(/mismatch/);
  });
});
