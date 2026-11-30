import { readFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { PRESS_REJECT_PREFIX } from "@inkloop/core";
import { describe, expect, it } from "vitest";
import { emit, MAX_DOCUMENT_IMAGE_PIXELS, MAX_IMAGE_PIXELS } from "../src/emit.ts";
import { imageInfo } from "../src/images.ts";
import { MAX_DOCUMENT_FORMULAS, MAX_DOCUMENT_MATH_CHARS, MAX_FORMULA_CELLS } from "../src/math.ts";
import { TypstEngine, typeset, type TypesetOutput } from "../src/index.ts";
import { parseMarkdown } from "../src/sources.ts";
import { MAX_TEXT_PAGES } from "../src/typeset.ts";

const MiB = 1024 * 1024;
const wasm = new WebAssembly.Module(readFileSync(new URL("../wasm/inkloop_typst.wasm", import.meta.url)));

/** Typesets on a fresh engine so its peak memory belongs to this document alone. */
async function measured(source: string, contentType: "markdown" | "html" = "markdown") {
  const engine = new TypstEngine(wasm);
  const started = performance.now();
  let out: TypesetOutput | undefined;
  let error: Error | undefined;
  try {
    out = await typeset(
      engine,
      { docId: "ae0a8a", title: "", kind: "document", profile: "read", revision: 1, date: "2026-11-29", contentType, source: new TextEncoder().encode(source) },
      { onPage: () => {} },
    );
  } catch (e) {
    error = e as Error;
  }
  return { out, error, peak: engine.peakBytes, ms: performance.now() - started };
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

/** A valid PNG (RGB, or grayscale when `gray`); a blank one compresses a 12000x12000 canvas to about 190 KB. */
function png(w: number, h: number, noisy = false, gray = false): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = gray ? 0 : 2;
  const stride = w * (gray ? 1 : 3) + 1;
  const raw = Buffer.alloc(stride * h);
  if (noisy) for (let i = 0; i < raw.length; i++) raw[i] = i % stride === 0 ? 0 : (i * 7) & 0xff;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const dataUri = (bytes: Buffer, mime = "image/png") => `data:${mime};base64,${bytes.toString("base64")}`;

describe("inline image sizes", () => {
  it("reads pixel sizes from PNG, GIF, JPEG and WebP headers and refuses anything else", () => {
    expect(imageInfo(png(4000, 3000))).toEqual({ ext: "png", width: 4000, height: 3000 });
    const gif = Buffer.from("GIF89a\x10\x27\x20\x4e\x00\x00\x00", "latin1");
    expect(imageInfo(gif)).toEqual({ ext: "gif", width: 10000, height: 20000 });
    // SOI, an APP0 segment to skip, then SOF2 (progressive) with height 3000 and width 4000.
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc2, 0x00, 0x11, 0x08, 0x0b, 0xb8, 0x0f, 0xa0, 0x03]);
    expect(imageInfo(jpeg)).toEqual({ ext: "jpg", width: 4000, height: 3000 });
    const riff = (chunkName: string, payload: number[]) =>
      Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP" + chunkName, "latin1"), Buffer.alloc(4), Buffer.from(payload), Buffer.alloc(8)]);
    expect(imageInfo(riff("VP8X", [0, 0, 0, 0, 0x9f, 0x0f, 0x00, 0xb7, 0x0b, 0x00]))).toEqual({ ext: "webp", width: 4000, height: 3000 });
    // VP8L: signature 0x2f, then 14-bit width-1 and height-1.
    const bits = (4000 - 1) | ((3000 - 1) << 14);
    expect(imageInfo(riff("VP8L", [0x2f, bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, (bits >>> 24) & 0xff]))).toEqual({
      ext: "webp",
      width: 4000,
      height: 3000,
    });
    expect(imageInfo(riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 0xa0, 0x0f, 0xb8, 0x0b]))).toEqual({ ext: "webp", width: 4000, height: 3000 });
    expect(imageInfo(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeUndefined();
    expect(imageInfo(Buffer.from("not an image at all"))).toBeUndefined();
    expect(imageInfo(png(4000, 3000).subarray(0, 20))).toBeUndefined();
  });

  it("refuses a small file declaring a huge canvas before Typst decodes it", async () => {
    for (const side of [4000, 12000]) {
      const r = await measured(`Hello\n\n![big chart](${dataUri(png(side, side, false, true))})\n`);
      expect(r.out!.warnings).toEqual([`skipped an inline image of ${side}x${side} px; the limit is ${MAX_IMAGE_PIXELS / 1e6} megapixels`]);
      expect(r.out!.layout.blocks.map((b) => b.text)).toEqual(["Hello", "big chart"]);
      expect(r.peak).toBeLessThan(55 * MiB);
    }
  });

  it("refuses SVG and unknown formats, and goes by the bytes rather than the declared type", async () => {
    const svg = dataUri(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' width='9000' height='9000'/>"), "image/svg+xml");
    const out = (await measured(`![vector](${svg})\n\n![junk](${dataUri(Buffer.from("junkjunkjunk"))})\n\n![lies](${dataUri(png(20, 20), "image/gif")})\n`)).out!;
    expect(out.warnings).toEqual(["skipped an inline image that is not PNG, JPEG, GIF or WebP (SVG is not embedded)"]);
    expect(out.layout.blocks.map((b) => b.text)).toEqual(["vector", "junk", "lies"]);
  });

  it("bounds memory for the largest allowed images and caps their total", async () => {
    const side = Math.floor(Math.sqrt(MAX_IMAGE_PIXELS));
    const images = (n: number) => Array.from({ length: n }, (_, i) => `Figure ${i}\n\n![f${i}](${dataUri(png(side, side, true))})`).join("\n\n");
    const three = await measured(images(3));
    expect(three.out!.warnings).toEqual([]);
    expect(three.peak).toBeLessThan(90 * MiB);
    const five = await measured(images(5));
    expect(five.out!.warnings).toEqual([`skipped inline images beyond ${MAX_DOCUMENT_IMAGE_PIXELS / 1e6} megapixels per document`]);
    expect(five.peak).toBeLessThan(90 * MiB);
  }, 120_000);
});

describe("long single blocks", () => {
  const prose = "The quick brown fox jumps over the lazy dog, again and again. ";
  const fill = (unit: string) => {
    let s = "";
    while (s.length < 500_000) s += unit;
    return s;
  };

  it("keeps 500 KB of any single block type within the memory of 500 KB of paragraphs", async () => {
    const reference = await measured(fill(prose.repeat(8) + "\n\n"));
    expect(reference.out!.layout.pages).toBeGreaterThan(250);
    const cases: Record<string, string> = {
      "one paragraph": fill(prose),
      table: "|a|b|\n|-|-|\n" + fill("|xxxx yyyy zzzz|aaaa bbbb cccc|\n"),
      "code block": "```\n" + fill("some code line here, with words\n") + "```\n",
      "quote of paragraphs": fill("> " + prose.repeat(4) + "\n>\n"),
      "quote of one paragraph": "> " + fill(prose),
      list: fill("- " + prose + "\n"),
    };
    for (const [name, source] of Object.entries(cases)) {
      const r = await measured(source);
      // 15% headroom: the cases paginate differently from the reference, so peaks are close, not equal.
      expect(r.peak, name).toBeLessThanOrEqual(reference.peak * 1.15);
      expect(r.ms, name).toBeLessThan(20_000);
      // Either it fits on paper as one block, or it is refused as too long to read, early.
      if (r.error) expect(r.error.message, name).toMatch(new RegExp(`^${PRESS_REJECT_PREFIX}document lays out to more than ${MAX_TEXT_PAGES} pages`));
      else expect(new Set(r.out!.layout.blocks.map((b) => b.id)).size, name).toBe(1);
    }
  }, 600_000);

  it("emits long blocks in pieces that keep one id and the block's source lines", async () => {
    const code = "```py\n" + Array.from({ length: 600 }, (_, i) => `value_${i} = compute(${i})  # a comment`).join("\n") + "\n```\n";
    const parsed = parseMarkdown(code, "");
    const statements = emit(parsed.root, parsed.options).statements.slice(1);
    expect(statements.length).toBeGreaterThan(3);
    const { out } = await measured(code);
    const blocks = out!.layout.blocks;
    expect(new Set(blocks.map((b) => b.id))).toEqual(new Set(["b1"]));
    expect(blocks.map((b) => b.page)).toEqual(Array.from({ length: out!.layout.pages }, (_, i) => i + 1));
    expect(blocks[0]!.src).toEqual({ start_line: 1, end_line: 602 });
  });

  it("handles a 130,000-row table and a 100,000-column row without overflowing the stack", async () => {
    const rows = await measured("|a|\n|-|\n" + "|x|\n".repeat(130_000));
    expect(rows.error?.message).toMatch(new RegExp(`^${PRESS_REJECT_PREFIX}document lays out to more than`));
    expect(rows.ms).toBeLessThan(10_000);
    const wide = await measured("|" + "a|".repeat(100_000) + "\n|" + "-|".repeat(100_000) + "\n");
    expect(wide.out!.warnings[0]).toMatch(/printed a table with 100000 columns as text/);
  }, 60_000);
});

describe("pathological nesting falls back before any parser sees it", () => {
  const cases: [string, string, "markdown" | "html", RegExp][] = [
    ["5,000 nested quotes", "> ".repeat(5000) + "x\n", "markdown", /block quotes or lists nested 5000 deep/],
    ["5,000 nested list markers", "- ".repeat(5000) + "x\n", "markdown", /nested 5000 deep/],
    ["3,000 alternating list and quote markers", "- > ".repeat(3000) + "x\n", "markdown", /nested 6000 deep/],
    ["a list indented 200 levels", Array.from({ length: 200 }, (_, i) => "  ".repeat(i) + "- x").join("\n"), "markdown", /indented 257 columns \(line 129\)/],
    ["20,000 emphasis markers around one letter", "*".repeat(20_000) + "x" + "*".repeat(20_000), "markdown", /run of over 200 emphasis markers/],
    ["2,500 setext underlines", "a\n" + "=\n".repeat(2500), "markdown", /paragraph of over 2000 lines/],
    ["20,000 unclosed links", "[a](".repeat(20_000), "markdown", /brackets in one paragraph/],
    ["50,000 nested brackets", "[".repeat(50_000) + "x" + "]".repeat(50_000), "markdown", /brackets in one paragraph/],
    ["20,000 nested divs", "<html><body><p>hi</p>" + "<div>".repeat(20_000) + "x</body></html>", "html", /nested over 256 deep/],
    ["100,000 nested divs", "<html><body><p>hi</p>" + "<div>".repeat(100_000) + "x</body></html>", "html", /nested over 256 deep/],
    ["20,000 nested em", "<html><body><p>" + "<em>".repeat(20_000) + "x</p></body></html>", "html", /nested over 256 deep/],
  ];
  for (const [name, source, type, why] of cases) {
    it(name, async () => {
      const r = await measured(source, type);
      expect(r.error).toBeUndefined();
      expect(r.out!.warnings[0]).toMatch(/^input too deeply nested to typeset \(/);
      expect(r.out!.warnings[0]).toMatch(why);
      expect(r.ms).toBeLessThan(2000);
    });
  }

  it("stays linear on a paragraph of 50,000 lone dollar signs", async () => {
    const r = await measured("costs $5 ".repeat(50_000));
    expect(r.out!.warnings).toEqual([]);
    expect(r.ms).toBeLessThan(10_000);
  }, 60_000);

  it("leaves ordinary deep-ish documents alone", async () => {
    const quote = "> ".repeat(80) + "deep but fine\n";
    const list = Array.from({ length: 60 }, (_, i) => "  ".repeat(i) + "- level").join("\n");
    const thematic = "*".repeat(400);
    const r = await measured(`${quote}\n${list}\n\n${thematic}\n\nEnd.\n`);
    expect(r.out!.warnings).toEqual([]);
  });
});

describe("maths within time and memory", () => {
  // A one-line document peaks at about 48 MiB; images are held to 90 MiB of the Worker's 128 MB.
  const PEAK = 90 * MiB;

  it("prints formulas beyond the per-document count as source", async () => {
    const md = Array.from({ length: MAX_DOCUMENT_FORMULAS + 500 }, (_, i) => `Step $x_{${i}} = ${i}$.`).join("\n\n");
    const r = await measured(md);
    expect(r.error).toBeUndefined();
    expect(r.out!.warnings).toContain(
      `could not typeset the formula on line ${2 * MAX_DOCUMENT_FORMULAS + 1} (over ${MAX_DOCUMENT_FORMULAS} formulas in the document); printed its LaTeX source`,
    );
    expect(r.out!.warnings.at(-1)).toMatch(/^492 more formulas could not be typeset/);
    expect(r.peak).toBeLessThan(PEAK);
    expect(r.ms).toBeLessThan(60_000);
  }, 120_000);

  it("prints an enormous matrix as source and lays out the largest allowed one", async () => {
    const matrix = (n: number) => `$$\n\\begin{pmatrix} ${Array.from({ length: n }, () => Array.from({ length: n }, () => "\\frac{a}{b}").join(" & ")).join(" \\\\ ")} \\end{pmatrix}\n$$`;
    const big = await measured(matrix(100));
    expect(big.out!.warnings[0]).toMatch(/formula on line 1 \(longer than 2000 characters\)/);
    const most = await measured(matrix(11));
    expect(most.out!.warnings.filter((w) => w.startsWith("could not"))).toEqual([]);
    expect(most.ms).toBeLessThan(5_000);
    const cells = await measured(`$$\n\\begin{matrix} ${"a & ".repeat(MAX_FORMULA_CELLS + 1)} a \\end{matrix}\n$$`);
    expect(cells.out!.warnings[0]).toMatch(/more than 400 matrix cells/);
  }, 60_000);

  it("bounds deeply nested fractions, roots and scripts", async () => {
    const deep = [
      "\\frac{".repeat(12) + "x" + "}{y}".repeat(12),
      "\\sqrt{".repeat(12) + "x" + "}".repeat(12),
      "x^{".repeat(12) + "y" + "}".repeat(12),
      "\\hat".repeat(13) + " x",
      "\\frac".repeat(500) + " x".repeat(501),
      "{".repeat(5000) + "x" + "}".repeat(5000),
      "\\left(".repeat(300) + "x" + "\\right)".repeat(300),
    ];
    const md = deep.map((d) => `$$\n${d}\n$$\n\nAnd inline $${d}$.`).join("\n\n");
    const r = await measured(md);
    expect(r.error).toBeUndefined();
    expect(r.out!.warnings.filter((w) => w.startsWith("typesetting failed"))).toEqual([]);
    expect(r.ms).toBeLessThan(10_000);
    expect(r.peak).toBeLessThan(PEAK);
  }, 60_000);

  it("keeps 200 KB of dense display maths within the memory of prose", async () => {
    const formula = "\\sum_{k=0}^{n} \\binom{n}{k} \\frac{x^{k} y^{n-k}}{\\sqrt{1 + k^2}} = \\int_0^1 \\left( \\frac{a_k}{b_k} \\right)^2 dx";
    const md = Array.from({ length: Math.ceil(MAX_DOCUMENT_MATH_CHARS / formula.length) + 50 }, (_, i) => `## ${i}\n\n$$\n${formula}\n$$`).join("\n\n");
    const r = await measured(md);
    expect(r.error?.message ?? "").not.toMatch(/trapped/);
    if (r.out) {
      expect(r.out.warnings.some((w) => w.includes("characters of maths in the document"))).toBe(true);
      expect(r.out.warnings.filter((w) => w.startsWith("typesetting failed"))).toEqual([]);
    } else {
      expect(r.error!.message).toMatch(new RegExp(`^${PRESS_REJECT_PREFIX}document lays out to more than`));
    }
    expect(r.peak).toBeLessThan(PEAK);
    console.log(`200 KB of maths: ${r.out?.layout.pages ?? "rejected"} pages in ${r.ms.toFixed(0)} ms, peak ${(r.peak / MiB).toFixed(0)} MiB`);
  }, 300_000);
});
