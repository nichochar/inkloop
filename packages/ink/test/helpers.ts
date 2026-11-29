import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { LayoutBlock, LayoutField, LayoutMap } from "@inkloop/core";
import { encode } from "fast-png";
import { MarkFile } from "../src/mark.ts";
import type { InkPage } from "../src/inkpage.ts";
import { InkCanvas, writeMark } from "../src/testing.ts";

export const fixture = (path: string): Uint8Array => new Uint8Array(readFileSync(fileURLToPath(new URL(`fixtures/${path}`, import.meta.url))));

/** Manta px per pt. */
export const K = 1920 / 460.8;
/** pt -> device px. */
export const px = (pt: number): number => pt * K;

/** A hand-built layout: one page by default, text column ending at 350.8 pt like the real template. */
export function layout(opts: { pages?: number; blocks?: Partial<LayoutBlock>[]; fields?: LayoutField[] } = {}): LayoutMap {
  return {
    schema: "inkloop.layout.v1",
    doc_id: "test",
    pages: opts.pages ?? 1,
    page_size_pt: { w: 460.8, h: 614.4 },
    px_per_pt: K,
    text_right_edge_pt: 350.8,
    blocks: (opts.blocks ?? []).map((b, i) => ({ id: `b${i + 1}`, page: 1, y0: 0, y1: 0, type: "paragraph", text: "", ...b })),
    fields: opts.fields ?? [],
  };
}

/** Decode page `page` of a one-canvas synthetic mark. */
export function inkOf(canvas: InkCanvas, page = 1): InkPage {
  return MarkFile.parse(writeMark({ [page]: canvas })).decodePage(page);
}

/**
 * A grey page standing in for a typeset page: white with rows of black "words"
 * in the text column (36..350 pt) every 18 pt.
 */
export function pagePng(width = 1920, height = 2560): Uint8Array {
  const data = new Uint8Array(width * height).fill(255);
  const s = width / 460.8;
  for (let line = 0; line < 30; line++) {
    const y0 = Math.round((40 + line * 18) * s);
    for (let word = 0; word < 9; word++) {
      const x0 = Math.round((36 + word * 34) * s);
      for (let y = y0; y < y0 + Math.round(8 * s); y++) data.fill(0, y * width + x0, y * width + x0 + Math.round(28 * s));
    }
  }
  return encode({ width, height, data, channels: 1, depth: 8 });
}
