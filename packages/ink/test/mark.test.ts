import { decode } from "fast-png";
import { describe, expect, it } from "vitest";
import { inkByteForGrey, INK_MARKER } from "../src/inkpage.ts";
import { MarkError, MarkFile } from "../src/mark.ts";
import { colorTable, decodeRattaRle } from "../src/rle.ts";
import { ColorCode, encodeRattaRle, InkCanvas, writeMark } from "../src/testing.ts";
import { fixture } from "./helpers.ts";

/**
 * Compare a decoded page with supernotelib 0.7.3's render of the same page
 * (grey PNG written by the one-off Python cross-check, 255 = no ink).
 */
function expectMatchesSupernotelib(file: MarkFile, page: number, expectedPng: Uint8Array): number {
  const ink = file.decodePage(page);
  const png = decode(expectedPng);
  expect([png.width, png.height]).toEqual([ink.width, ink.height]);
  let mismatches = 0;
  for (let i = 0; i < ink.data.length; i++) {
    if ((ink.data[i]! & 0x7f) !== inkByteForGrey(png.data[i]!, false)) mismatches++;
  }
  expect(mismatches).toBe(0);
  return ink.inkPixels;
}

/** The drawing behind fixtures/ts-written/*.mark; regenerating must give the committed bytes. */
function tsWrittenFixtures(): Record<string, Uint8Array> {
  const codes = [
    ColorCode.black,
    ColorCode.darkGrayX2,
    ColorCode.grayX2,
    ColorCode.markerBlack,
    ColorCode.markerDarkGrayX2,
    ColorCode.markerGrayX2,
    ColorCode.darkGray,
    ColorCode.gray,
    ColorCode.markerDarkGray,
    ColorCode.markerGray,
    0x40,
    0xf0,
  ];
  const x2 = new InkCanvas();
  codes.forEach((c, i) => x2.fill(100, 100 + i * 60, 1500, 40, c));
  x2.line(200, 50, 260, 900, 6, ColorCode.black).line(300, 80, 360, 800, 8, ColorCode.white);
  x2.ellipse(960, 1500, 400, 200, 5).scribbleText(200, 2000, 6);
  const x2b = new InkCanvas().ellipse(400, 400, 100, 50, 3);
  const x1 = new InkCanvas(1404, 1872);
  [0x61, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68].forEach((c, i) => x1.fill(50, 50 + i * 50, 1200, 30, c));
  x1.line(10, 10, 1390, 1860, 5);
  return {
    "ts-x2": writeMark({ 1: x2, 3: x2b }),
    "ts-x1": writeMark({ 2: x1 }, { signature: "SN_FILE_VER_20220011", equipment: "A5X" }),
  };
}

describe("RATTA_RLE", () => {
  it("round-trips both run forms", () => {
    const codes = new Uint8Array(70_000).fill(ColorCode.background);
    codes.fill(ColorCode.black, 10, 11);
    codes.fill(ColorCode.black, 100, 229); // 129: smallest two-byte run
    codes.fill(ColorCode.markerGrayX2, 300, 16_683); // 16383: largest two-byte run
    codes.fill(ColorCode.grayX2, 20_000, 52_769); // two 0xFF runs plus a remainder
    const table = colorTable(true);
    for (const extended of [true, false]) {
      const out = new Uint8Array(codes.length);
      decodeRattaRle(encodeRattaRle(codes, extended), table, out);
      for (let i = 0; i < codes.length; i++) expect(out[i]).toBe(Math.max(0, table[codes[i]!]!));
    }
  });

  it("shortens a run still held at the end to what fits", () => {
    // (black, 0x83) held at the end: ((3 + 1) << i) for the largest i that fits the 100 remaining pixels = 64.
    const out = new Uint8Array(136);
    decodeRattaRle(Uint8Array.of(ColorCode.background, 71, ColorCode.black, 0x83), colorTable(true), out);
    expect(out.subarray(72).every((v) => v === 127)).toBe(true);
    expect(out.subarray(0, 72).every((v) => v === 0)).toBe(true);
  });

  it("uses the X1 or X2 grey table by format version", () => {
    expect(colorTable(true)[ColorCode.darkGray]).toBe(inkByteForGrey(0x30, false));
    expect(colorTable(false)[ColorCode.darkGray]).toBe(inkByteForGrey(0x9d, false));
    expect(colorTable(true)[ColorCode.markerGrayX2]! & INK_MARKER).toBe(INK_MARKER);
    expect(colorTable(false)[ColorCode.markerGray]! & INK_MARKER).toBe(INK_MARKER);
    // Anti-aliasing greys on N5 files are the code itself.
    expect(colorTable(true)[191]).toBe(inkByteForGrey(191, false));
    expect(colorTable(true)[ColorCode.white]).toBe(0);
  });
});

describe("MarkFile", () => {
  it("round-trips the TypeScript writer", () => {
    const a = new InkCanvas().ellipse(500, 500, 120, 60, 5).fill(10, 2000, 1900, 300, ColorCode.markerBlack);
    const b = new InkCanvas().dot(10, 10, 3);
    for (const extendedRuns of [true, false]) {
      const file = MarkFile.parse(writeMark({ 2: a, 5: b }, { extendedRuns }));
      expect(file.status).toBe("ok");
      expect(file.pages.map((p) => p.page)).toEqual([2, 5]);
      const ink = file.decodePage(2);
      let diff = 0;
      for (let i = 0; i < a.codes.length; i++) if ((a.codes[i] !== ColorCode.background) !== (ink.data[i] !== 0)) diff++;
      expect(diff).toBe(0);
      expect(ink.data[2100 * 1920 + 500]).toBe(INK_MARKER | 127);
      expect(ink.bbox).toEqual({ x: 10, y: 438, w: 1900, h: 1862 });
    }
  });

  it("reads header fields and screen size", () => {
    const file = MarkFile.parse(writeMark({ 1: new InkCanvas().dot(5, 5, 2) }));
    expect(file.fileType).toBe("mark");
    expect(file.signature).toBe("SN_FILE_VER_20260016");
    expect(file.signatureKnown).toBe(true);
    expect(file.equipment).toBe("N5");
    expect([file.width, file.height]).toEqual([1920, 2560]);
    expect(file.header.get("FILE_TYPE")).toEqual(["MARK"]);
  });

  it("reads a newer signature that matches the pattern (supernotelib's loose policy)", () => {
    const file = MarkFile.parse(writeMark({ 1: new InkCanvas().dot(50, 50, 4) }, { signature: "SN_FILE_VER_20290099" }));
    expect(file.signatureKnown).toBe(false);
    expect(file.decodePage(1).inkPixels).toBeGreaterThan(0);
  });

  it.each(["synthmark-2pages", "synthmark-20230015"])("matches supernotelib on Python-written %s.mark", (name) => {
    const file = MarkFile.parse(fixture(`python/${name}.mark`));
    expect(file.pages.length).toBeGreaterThan(0);
    for (const p of file.pages) expect(expectMatchesSupernotelib(file, p.page, fixture(`python/${name}.p${p.page}.png`))).toBeGreaterThan(0);
  });

  it("writes byte-identical files that supernotelib decodes the same way", () => {
    for (const [name, bytes] of Object.entries(tsWrittenFixtures())) {
      expect(bytes).toEqual(fixture(`ts-written/${name}.mark`));
      const file = MarkFile.parse(bytes);
      for (const p of file.pages) expectMatchesSupernotelib(file, p.page, fixture(`ts-written/${name}.p${p.page}.png`));
    }
  });

  it("matches supernotelib on a real Manta .mark (SN_FILE_VER_20230015)", () => {
    const file = MarkFile.parse(fixture("upstream/digest-n5-20230015-test.mark"));
    expect([file.fileType, file.equipment, file.pages.map((p) => p.page)]).toEqual(["mark", "N5", [1]]);
    expect(expectMatchesSupernotelib(file, 1, fixture("upstream/digest-n5-20230015-test.p1.png"))).toBe(110_221);
  });

  it("matches supernotelib on a real Manta SN_FILE_VER_20260016 file (pen tools, greys, marker, white)", () => {
    const file = MarkFile.parse(fixture("upstream/stroke-n5-20260016-isolation-tools-colors-widths.note"));
    expect(file.signature).toBe("SN_FILE_VER_20260016");
    expect(file.pages).toHaveLength(5);
    for (const p of file.pages) {
      expectMatchesSupernotelib(file, p.page, fixture(`upstream/stroke-n5-20260016-isolation-tools-colors-widths.p${p.page}.png`));
    }
    // Page 5 is a black then a white marker stroke: the marker flag survives, white paints over.
    const p5 = file.decodePage(5);
    let marker = 0;
    for (const v of p5.data) if (v & INK_MARKER) marker++;
    expect(marker).toBeGreaterThan(30_000);
  });
});

describe("empty sidecars", () => {
  it("treats a zero-byte file as empty", () => {
    const file = MarkFile.parse(new Uint8Array(0));
    expect(file.status).toBe("empty");
    expect([...file.inkPages()]).toEqual([]);
  });

  it("treats a file without pages as empty", () => {
    expect(MarkFile.parse(writeMark({})).status).toBe("empty");
  });

  it("skips pages whose layers hold no ink", () => {
    const file = MarkFile.parse(writeMark({ 1: new InkCanvas(), 2: new InkCanvas().dot(9, 9, 3) }));
    expect(file.status).toBe("ok");
    expect([...file.inkPages()].map((p) => p.page)).toEqual([2]);
  });
});

describe("layers", () => {
  /** Rewrite one `<KEY:VALUE>` in place; the replacement must have the same length so addresses stay valid. */
  function patch(bytes: Uint8Array, from: string, to: string): Uint8Array {
    expect(to.length).toBe(from.length);
    const text = new TextDecoder("latin1").decode(bytes);
    const at = text.indexOf(from);
    expect(at).toBeGreaterThan(0);
    const out = bytes.slice();
    out.set(new TextEncoder().encode(to), at);
    return out;
  }

  it("refuses landscape pages with a typed error", () => {
    const bytes = patch(writeMark({ 1: new InkCanvas().dot(5, 5, 2) }), "<ORIENTATION:1000>", "<ORIENTATION:1090>");
    const file = MarkFile.parse(bytes);
    expect(() => file.decodePage(1)).toThrow(expect.objectContaining({ name: "MarkError", code: "unsupported" }));
  });

  it("skips a layer that is not of type MARK when there is no LAYERINFO", () => {
    const bytes = patch(writeMark({ 1: new InkCanvas().dot(50, 50, 5) }), "<LAYERTYPE:MARK>", "<LAYERTYPE:NOTE>");
    expect(MarkFile.parse(bytes).decodePage(1).inkPixels).toBe(0);
  });
});

describe("errors", () => {
  it("rejects non-Supernote input with a typed error", () => {
    const err = (b: Uint8Array) => {
      try {
        MarkFile.parse(b);
      } catch (e) {
        return e instanceof MarkError ? e.code : String(e);
      }
      return "parsed";
    };
    expect(err(new TextEncoder().encode("%PDF-1.7 this is not a mark file at all"))).toBe("not-supernote");
    expect(err(new TextEncoder().encode("markSN_FILE_VER_2026"))).toBe("truncated");
    expect(err(new TextEncoder().encode("noteSN_FILE_ASA_20190529........"))).toBe("not-supernote");
  });
});
