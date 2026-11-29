import { LayoutMap, MARGIN_PT, PRESS_REJECT_PREFIX, TEXT_RIGHT_EDGE_PT } from "@inkloop/core";
import { describe, expect, it } from "vitest";
import { MAX_PDF_PAGES } from "../src/index.ts";
import { decodeGray, engine, fixture, fixtureText, makePdf, run } from "./helpers.ts";

describe("html", () => {
  it("extracts the article, its title and byline, and drops page chrome", async () => {
    const out = await run(fixtureText("article.html"), "html");
    expect(out.sourceTitle).toBe("The quiet case for paper");
    expect(out.warnings).toEqual(["remote images are not fetched; printed their alt text instead"]);
    const text = out.layout.blocks.map((b) => b.text).join("\n");
    expect(text).toContain("Reading on paper is slower");
    expect(text).not.toMatch(/Subscribe|track\(\)|©/);
    expect(out.layout.blocks.map((b) => b.type)).toEqual([
      "paragraph",
      "paragraph",
      "heading",
      "paragraph",
      "blockquote",
      "list",
      "paragraph",
      "table",
      "paragraph",
    ]);
    // Lines of re-serialised HTML would not match the submitted source.
    for (const b of out.layout.blocks) expect(b.src).toBeUndefined();
    expect(() => LayoutMap.parse(out.layout)).not.toThrow();
  });

  it("falls back to the whole body for a short email", async () => {
    const html = "<html><body><p>Hi,</p><p>Can you <b>sign</b> this by Friday?</p><p>— Sam</p></body></html>";
    const out = await run(html, "html", "Signature needed");
    expect(out.layout.blocks.map((b) => b.text)).toEqual(["Hi,", "Can you sign this by Friday?", "— Sam"]);
  });

  it("survives broken markup", async () => {
    const out = await run("<p>unclosed <b>bold <i>both</p><table><tr><td>cell<div>x</table><script>alert(1)", "html");
    expect(out.layout.blocks.length).toBeGreaterThan(0);
    expect(out.warnings.some((w) => w.startsWith("typesetting failed"))).toBe(false);
  });
});

describe("text", () => {
  it("splits on blank lines, reflows hard-wrapped prose and keeps short lines", async () => {
    const out = await run(fixtureText("email.txt"), "text", "Launch plan");
    const blocks = out.layout.blocks;
    expect(blocks.map((b) => b.src)).toEqual([
      { start_line: 1, end_line: 1 },
      { start_line: 3, end_line: 4 },
      { start_line: 6, end_line: 8 },
      { start_line: 10, end_line: 11 },
      { start_line: 13, end_line: 14 },
    ]);
    expect(blocks[1]!.text).toBe(
      "Following up on our call. The proposal is attached, but the short version is below so you can read it on the train and mark it up before Thursday's meeting.",
    );
    expect(blocks[2]!.text).toBe("1. Move the launch to March 3.\n2. Keep the beta group at 40 people.\n3. Hire one more support person before launch.");
  });

  it("does not interpret markdown", async () => {
    const out = await run("# not a heading\n\n- [ ] not a box\n", "text");
    expect(out.layout.blocks.map((b) => b.type)).toEqual(["paragraph", "paragraph"]);
    expect(out.layout.fields.filter((f) => f.kind !== "done")).toEqual([]);
  });
});

describe("pdf", () => {
  it("places each source page beside the note margin, with Done boxes", async () => {
    const out = await run(fixture("sample.pdf"), "pdf", "Sample plan");
    expect(out.layout.pages).toBe(3);
    expect(out.layout.blocks.map((b) => [b.id, b.page, b.type, b.text])).toEqual([
      ["p1", 1, "page", ""],
      ["p2", 2, "page", ""],
      ["p3", 3, "page", ""],
    ]);
    for (const b of out.layout.blocks) {
      expect(b.src).toBeUndefined();
      expect(b.y0).toBeCloseTo(MARGIN_PT.top, 5);
      // The source is 3:4 like the page, so it is limited by the column width: 314.8 pt * 4/3.
      expect(b.y1 - b.y0).toBeCloseTo((TEXT_RIGHT_EDGE_PT - MARGIN_PT.left) * (4 / 3), 0);
    }
    expect(out.layout.fields.map((f) => f.id)).toEqual(["done-p1", "done-p2", "done-p3"]);
    // The placed page is actually drawn: its title text is dark pixels near the top.
    const img = decodeGray(out.pagePngs[0]!);
    let dark = 0;
    for (let y = 300; y < 500; y++) for (let x = 250; x < 1200; x++) if (img.at(x, y) < 100) dark++;
    expect(dark).toBeGreaterThan(1000);
  });

  it("scales a landscape page to the column width", async () => {
    const landscape = new TextDecoder().decode(makePdf(1)).replace("/MediaBox [0 0 300 400]", "/MediaBox [0 0 800 400]");
    const out = await run(new TextEncoder().encode(landscape), "pdf", "Wide");
    const [b] = out.layout.blocks;
    expect(b!.y1 - b!.y0).toBeCloseTo((TEXT_RIGHT_EDGE_PT - MARGIN_PT.left) / 2, 0);
  });

  it("rejects encrypted, broken and oversized PDFs", async () => {
    const h = "11".repeat(32);
    const encrypted = makePdf(1, `/Encrypt << /Filter /Standard /V 1 /R 2 /O <${h}> /U <${h}> /P -4 >> /ID [<${"ab".repeat(16)}> <${"ab".repeat(16)}>] `);
    await expect(run(encrypted, "pdf", "x")).rejects.toThrow(`${PRESS_REJECT_PREFIX}PDF is encrypted`);
    await expect(run(new TextEncoder().encode("%PDF-1.4 nonsense"), "pdf", "x")).rejects.toThrow(`${PRESS_REJECT_PREFIX}PDF could not be read`);
    await expect(run(makePdf(MAX_PDF_PAGES + 1), "pdf", "x")).rejects.toThrow(`${PRESS_REJECT_PREFIX}PDF has 201 pages`);
  });

  it("accepts the maximum page count", async () => {
    const out = await run(makePdf(MAX_PDF_PAGES), "pdf", "Long");
    expect(out.layout.pages).toBe(MAX_PDF_PAGES);
  }, 120_000);
});

describe("engine", () => {
  it("reports Typst errors with line numbers", () => {
    expect(() => engine.compile("ok\n#let x = (\n")).toThrow(/typst: line 2/);
  });

  it("stays usable after errors and frees documents", () => {
    for (let i = 0; i < 5; i++) expect(() => engine.compile("#panic()")).toThrow();
    const doc = engine.compile("hello");
    expect(doc.pages).toBe(1);
    doc.free();
    expect(() => doc.pdf("x")).toThrow("already freed");
  });

  it("recovers from a trap with a fresh instance", () => {
    const doc = engine.compile("page");
    // typst-render unwraps the pixmap allocation, so an absurd resolution panics inside wasm.
    expect(() => doc.png(0, 1e6)).toThrow(/typst engine trapped: .*panicked/);
    expect(() => doc.pdf("x")).toThrow("discarded engine instance");
    const fresh = engine.compile("still alive");
    expect(fresh.pages).toBe(1);
    expect(fresh.png(0, 1).length).toBeGreaterThan(100);
    fresh.free();
  });
});
