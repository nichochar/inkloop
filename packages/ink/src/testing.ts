import { ColorCode } from "./rle.ts";

/**
 * Synthetic Supernote `.mark` writer for tests, a TypeScript port of
 * the earlier prototype's `synthmark.py`. It emits only what a reader needs (file type,
 * signature, header, one MARK layer per page, RATTA_RLE bitmap, footer with
 * `PAGE<n>` keys, trailing footer address). Real device files carry many more
 * keys; this is a fixture generator, not a format reference.
 */

export { ColorCode };

/** A page of colour codes at device resolution, initialised to the transparent background. */
export class InkCanvas {
  readonly codes: Uint8Array;
  readonly width: number;
  readonly height: number;
  constructor(width = 1920, height = 2560) {
    this.width = width;
    this.height = height;
    this.codes = new Uint8Array(width * height).fill(ColorCode.background);
  }

  /** Paint a filled disc; the building block of every stroke. */
  dot(cx: number, cy: number, radius: number, code: number = ColorCode.black): this {
    const r = Math.max(0.5, radius);
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + r));
    const r2 = r * r;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        if (dx * dx + dy * dy <= r2) this.codes[y * this.width + x] = code;
      }
    }
    return this;
  }

  /** A straight stroke of the given pen width. */
  line(x0: number, y0: number, x1: number, y1: number, width = 4, code: number = ColorCode.black): this {
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      this.dot(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, width / 2, code);
    }
    return this;
  }

  /** A connected stroke through the points. */
  stroke(points: readonly (readonly [number, number])[], width = 4, code: number = ColorCode.black): this {
    for (let i = 1; i < points.length; i++) {
      const [ax, ay] = points[i - 1]!;
      const [bx, by] = points[i]!;
      this.line(ax, ay, bx, by, width, code);
    }
    if (points.length === 1) this.dot(points[0]![0], points[0]![1], width / 2, code);
    return this;
  }

  /** An ellipse outline (a circled word). */
  ellipse(cx: number, cy: number, rx: number, ry: number, width = 4, code: number = ColorCode.black): this {
    const n = Math.max(16, Math.ceil((2 * Math.PI * Math.max(rx, ry)) / 2));
    const pts: [number, number][] = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * 2 * Math.PI;
      pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
    return this.stroke(pts, width, code);
  }

  /** A solid rectangle (a filled box, or a highlighter band with a marker code). */
  fill(x: number, y: number, w: number, h: number, code: number = ColorCode.black): this {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.width, Math.round(x + w));
    const y1 = Math.min(this.height, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) this.codes.fill(code, yy * this.width + x0, yy * this.width + x1);
    return this;
  }

  /**
   * A line of fake handwriting: `words` loops of cursive-like zigzag, each
   * `wordWidth` px wide, separated by `gap` px. Good enough to exercise
   * clustering without being anyone's handwriting.
   */
  scribbleText(x: number, y: number, words: number, opts: { wordWidth?: number; gap?: number; height?: number; width?: number } = {}): this {
    const ww = opts.wordWidth ?? 90;
    const gap = opts.gap ?? 28;
    const h = opts.height ?? 34;
    for (let w = 0; w < words; w++) {
      const left = x + w * (ww + gap);
      const pts: [number, number][] = [];
      for (let i = 0; i <= 12; i++) {
        const px = left + (ww * i) / 12;
        const py = y + (i % 2 === 0 ? h : 0) + ((w * 7 + i * 3) % 5);
        pts.push([px, py]);
      }
      this.stroke(pts, opts.width ?? 4);
    }
    return this;
  }
}

/** RATTA_RLE-encode colour codes. `extended` also uses the two-byte form for runs of 129..16383. */
export function encodeRattaRle(codes: Uint8Array, extended = true): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < codes.length) {
    const code = codes[i]!;
    let j = i + 1;
    while (j < codes.length && codes[j] === code) j++;
    let length = j - i;
    while (length >= 0x4000) {
      out.push(code, 0xff);
      length -= 0x4000;
    }
    while (length > 0) {
      if (extended && length > 128) {
        // 1 + low + (high + 1) * 128 with high <= 126 (0x80|127 would be the 0xFF marker).
        const high = Math.min(126, Math.floor((length - 1) / 128) - 1);
        const low = Math.min(127, length - 1 - (high + 1) * 128);
        out.push(code, 0x80 | high, code, low);
        length -= 1 + low + (high + 1) * 128;
      } else {
        const chunk = Math.min(length, 128);
        out.push(code, chunk - 1);
        length -= chunk;
      }
    }
    i = j;
  }
  return Uint8Array.from(out);
}

export interface WriteMarkOptions {
  signature?: string;
  equipment?: string;
  fileType?: "mark" | "note";
  /** Use the two-byte RLE run form (the Python writer does not). Default true. */
  extendedRuns?: boolean;
}

/** Write a `.mark`. `pages` maps 1-based PDF page numbers to canvases. */
export function writeMark(pages: ReadonlyMap<number, InkCanvas> | Record<number, InkCanvas>, opts: WriteMarkOptions = {}): Uint8Array {
  const entries = (pages instanceof Map ? [...pages.entries()] : Object.entries(pages).map(([k, v]) => [Number(k), v] as const)).sort(
    (a, b) => a[0] - b[0],
  );
  const chunks: Uint8Array[] = [];
  let size = 0;
  const enc = new TextEncoder();
  const push = (b: Uint8Array): void => {
    chunks.push(b);
    size += b.length;
  };
  const block = (payload: Uint8Array): number => {
    const at = size;
    push(u32le(payload.length));
    push(payload);
    return at;
  };
  const meta = (m: Record<string, string | number>): Uint8Array =>
    enc.encode(
      Object.entries(m)
        .map(([k, v]) => `<${k}:${v}>`)
        .join(""),
    );

  push(enc.encode(opts.fileType ?? "mark"));
  push(enc.encode(opts.signature ?? "SN_FILE_VER_20260016"));
  const header = block(
    meta({ MODULE_LABEL: "SNFILE_FEATURE", FILE_TYPE: "MARK", APPLY_EQUIPMENT: opts.equipment ?? "N5", FILE_ID: "F-inkloop-test" }),
  );
  const footer: Record<string, number> = { FILE_FEATURE: header };
  for (const [pageNo, canvas] of entries) {
    const bitmap = block(encodeRattaRle(canvas.codes, opts.extendedRuns ?? true));
    const layer = block(meta({ LAYERTYPE: "MARK", LAYERPROTOCOL: "RATTA_RLE", LAYERNAME: "MAINLAYER", LAYERBITMAP: bitmap }));
    const page = block(
      meta({
        PAGESTYLE: "none",
        MAINLAYER: layer,
        LAYER1: 0,
        LAYER2: 0,
        LAYER3: 0,
        BGLAYER: 0,
        LAYERINFO: "none",
        LAYERSEQ: "MAINLAYER",
        ORIENTATION: "1000",
      }),
    );
    footer[`PAGE${String(pageNo).padStart(4, "0")}`] = page;
  }
  const footerAt = block(meta(footer));
  push(u32le(footerAt));
  const out = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

function u32le(n: number): Uint8Array {
  return Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
}
