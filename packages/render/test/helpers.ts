import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { PX_PER_PT, TEXT_RIGHT_EDGE_PT } from "@inkloop/core";
import { DONE_BOX, TypstEngine, typeset, type TypesetInput, type TypesetOutput } from "../src/index.ts";

const root = new URL("..", import.meta.url);

export const engine = new TypstEngine(new WebAssembly.Module(readFileSync(new URL("wasm/inkloop_typst.wasm", root))));

export const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`test/fixtures/${name}`, root)));
export const fixtureText = (name: string): string => readFileSync(new URL(`test/fixtures/${name}`, root), "utf8");

export function run(source: string | Uint8Array, contentType: TypesetInput["contentType"], title = ""): Promise<TypesetOutput> {
  return typeset(engine, {
    docId: "ae0a8a",
    title,
    kind: "document",
    profile: "review",
    revision: 1,
    date: "2026-11-29",
    contentType,
    source: typeof source === "string" ? new TextEncoder().encode(source) : source,
  });
}

export interface Gray {
  width: number;
  height: number;
  at(x: number, y: number): number;
}

/** Decodes the engine's PNGs: 8-bit grayscale, not interlaced. */
export function decodeGray(png: Uint8Array): Gray {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  const idat: Uint8Array[] = [];
  while (offset < png.length) {
    const len = view.getUint32(offset);
    const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8));
    const data = png.subarray(offset + 8, offset + 8 + len);
    if (type === "IHDR") {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      if (data[8] !== 8 || data[9] !== 0) throw new Error("expected 8-bit grayscale");
    }
    if (type === "IDAT") idat.push(data);
    offset += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (width + 1)]!;
    for (let x = 0; x < width; x++) {
      const v = raw[y * (width + 1) + 1 + x]!;
      const a = x > 0 ? pixels[y * width + x - 1]! : 0;
      const b = y > 0 ? pixels[(y - 1) * width + x]! : 0;
      const c = x > 0 && y > 0 ? pixels[(y - 1) * width + x - 1]! : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[y * width + x] = (v + pred) & 0xff;
    }
  }
  return { width, height, at: (x, y) => pixels[Math.round(y) * width + Math.round(x)]! };
}

/** A minimal valid PDF with `pages` blank pages and an optional raw trailer addition. */
export function makePdf(pages: number, extraTrailer = ""): Uint8Array {
  const objects: string[] = [];
  const kids = Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(" ");
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`);
  for (let i = 0; i < pages; i++) objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>");
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${extraTrailer}>>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/**
 * Dark pixels in the note margin above the footer: anything printed there
 * overflowed the text column.
 */
export function inkInMargin(png: Uint8Array): number {
  const img = decodeGray(png);
  const k = PX_PER_PT;
  let dark = 0;
  for (let y = 0; y < Math.floor((DONE_BOX.y - 6) * k); y++) {
    for (let x = Math.ceil((TEXT_RIGHT_EDGE_PT + 2) * k); x < img.width; x++) {
      if (img.at(x, y) < 128) dark++;
    }
  }
  return dark;
}
