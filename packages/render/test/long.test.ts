import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { CHUNK_CODE_CHARS, typeset } from "../src/typeset.ts";
import { decodeGray, engine, run } from "./helpers.ts";

const MiB = 1024 * 1024;
const para = "The quick brown fox jumps over the lazy dog, again and again. ".repeat(8);

function longMarkdown(bytes: number): { md: string; blocks: number } {
  const parts: string[] = [];
  for (let i = 0; parts.join("\n\n").length < bytes; i++) {
    if (i % 25 === 0) parts.push(`## Section ${i}`);
    parts.push(i % 40 === 7 ? `${para}[^n${i}]\n\n[^n${i}]: Note ${i}.` : para);
  }
  return { md: parts.join("\n\n"), blocks: parts.length };
}

describe("long documents are laid out in chunks", () => {
  it("numbers pages, Done boxes and blocks continuously across chunks", async () => {
    const { md, blocks } = longMarkdown(CHUNK_CODE_CHARS * 3);
    const out = await run(md, "markdown", "Long");
    const { layout } = out;
    expect(layout.pages).toBeGreaterThan(40);
    expect(layout.fields.filter((f) => f.kind === "done").map((f) => f.page)).toEqual(
      Array.from({ length: layout.pages }, (_, i) => i + 1),
    );
    expect(new Set(layout.blocks.map((b) => b.id)).size).toBe(blocks);
    // Blocks never go backwards in page order.
    const pages = layout.blocks.map((b) => b.page);
    expect(pages).toEqual([...pages].sort((a, b) => a - b));
    // The merged PDF has every page and the document's metadata.
    const pdf = await PDFDocument.load(out.pdf);
    expect(pdf.getPageCount()).toBe(layout.pages);
    expect(pdf.getTitle()).toBe("Long");
    expect(out.pagePngs).toHaveLength(layout.pages);
    // Every page after the first has the running header, including the first page of each chunk.
    out.pagePngs.forEach((png, i) => {
      const img = decodeGray(png);
      let dark = 0;
      for (let y = 85; y < 140; y++) for (let x = 150; x < 1460; x++) if (img.at(x, y) < 100) dark++;
      if (i === 0) expect(dark, "page 1 has no running header").toBe(0);
      else expect(dark, `page ${i + 1} running header`).toBeGreaterThan(500);
    });
  });

  it("keeps a long list as one block even when it is emitted in runs", async () => {
    const md = Array.from({ length: 400 }, (_, i) => `${i + 1}. item number ${i + 1}`).join("\n");
    const out = await run(md, "markdown");
    const ids = new Set(out.layout.blocks.map((b) => b.id));
    expect(ids).toEqual(new Set(["b1"]));
    expect(out.layout.blocks.map((b) => b.page)).toEqual(Array.from({ length: out.layout.pages }, (_, i) => i + 1));
  });

  it("stays inside a Worker's memory for 500 KB of markdown", async () => {
    const { md } = longMarkdown(500_000);
    let peak = 0;
    const out = await typeset(
      engine,
      { docId: "ae0a8a", title: "", kind: "document", profile: "read", revision: 1, date: "2026-11-29", contentType: "markdown", source: new TextEncoder().encode(md) },
      { onPage: () => void (peak = Math.max(peak, engine.residentBytes)) },
    );
    expect(out.layout.pages).toBeGreaterThan(250);
    expect(out.warnings.some((w) => w.startsWith("typesetting failed"))).toBe(false);
    expect(peak).toBeLessThan(90 * MiB);
  }, 300_000);
});

describe("engine memory", () => {
  it("does not grow across compiles: freed documents give their memory back", () => {
    const src = "#for i in range(20) { lorem(400); parbreak() }";
    engine.compile(src).free();
    const before = engine.residentBytes;
    for (let i = 0; i < 5; i++) engine.compile(src).free();
    expect(engine.residentBytes).toBe(before);
  });
});
