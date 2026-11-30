import { LayoutMap, PAGE_HEIGHT_PT, TEXT_RIGHT_EDGE_PT } from "@inkloop/core";
import { describe, expect, it } from "vitest";
import { fixtureText, inkInMargin, run } from "./helpers.ts";

const PLAN_TITLE = "Debounce and idempotency for the .mark watcher";

describe("markdown: sample plan", async () => {
  const out = await run(fixtureText("sample-plan.md"), "markdown", PLAN_TITLE);
  const { layout } = out;

  it("produces a valid layout map, one PNG per page, and a PDF", () => {
    expect(() => LayoutMap.parse(layout)).not.toThrow();
    expect(layout.pages).toBe(3);
    expect(out.pagePngs).toHaveLength(3);
    expect(new TextDecoder().decode(out.pdf.subarray(0, 5))).toBe("%PDF-");
    expect(out.warnings).toEqual([]);
  });

  it("maps every top-level block to its source lines, in order", () => {
    const ids = [...new Set(layout.blocks.map((b) => b.id))];
    expect(ids).toHaveLength(14);
    const first = (id: string) => layout.blocks.find((b) => b.id === id)!;
    // The leading H1 is printed as the title block and keeps its source line.
    expect(first("b1")).toMatchObject({ type: "heading", src: { start_line: 1, end_line: 1 }, text: PLAN_TITLE });
    expect(first("b3")).toMatchObject({ type: "heading", src: { start_line: 5, end_line: 5 }, text: "Context" });
    expect(first("b7")).toMatchObject({ type: "list", src: { start_line: 13, end_line: 17 } });
    expect(first("b8")).toMatchObject({ type: "code", src: { start_line: 19, end_line: 34 } });
    expect(first("b14")).toMatchObject({ type: "table", src: { start_line: 54, end_line: 58 } });
    const starts = ids.map((id) => first(id).src!.start_line);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });

  it("splits a block that breaks across pages into one entry per page with the same id", () => {
    const parts = layout.blocks.filter((b) => b.id === "b7");
    expect(parts.map((p) => p.page)).toEqual([1, 2]);
    expect(parts[0]!.y1).toBeGreaterThan(500);
    expect(parts[1]!.y0).toBeLessThan(60);
  });

  it("prints nothing in the note margin", () => {
    for (const png of out.pagePngs) expect(inkInMargin(png)).toBe(0);
  });

  it("keeps blocks inside the body band and in reading order on each page", () => {
    for (const b of layout.blocks) {
      expect(b.y0).toBeLessThan(b.y1);
      expect(b.y0).toBeGreaterThan(20);
      expect(b.y1).toBeLessThan(PAGE_HEIGHT_PT - 30);
    }
    for (let page = 1; page <= layout.pages; page++) {
      const ys = layout.blocks.filter((b) => b.page === page).map((b) => b.y0);
      expect(ys).toEqual([...ys].sort((a, b) => a - b));
    }
  });

  it("makes task-list items checkbox fields with their source state", () => {
    const boxes = layout.fields.filter((f) => f.kind === "checkbox");
    expect(boxes.map((b) => b.prechecked)).toEqual([true, true, false, false, false, false, false]);
    expect(boxes[0]!.label).toBe("Add pending map and ready() helper with an injectable clock");
    for (const b of boxes) {
      expect(b.block_id).toBe("b10");
      expect(b.rect_pt.w).toBeCloseTo(13, 5);
      expect(b.rect_pt.h).toBeCloseTo(13, 5);
    }
    // Neighbouring boxes on the same page are clearly apart (the list may break across pages).
    for (let i = 1; i < boxes.length; i++) {
      if (boxes[i]!.page !== boxes[i - 1]!.page) continue;
      expect(boxes[i]!.rect_pt.y - (boxes[i - 1]!.rect_pt.y + 13)).toBeGreaterThan(7);
    }
  });

  it("puts a Done box on every page, in the note margin", () => {
    const done = layout.fields.filter((f) => f.kind === "done");
    expect(done.map((d) => d.id)).toEqual(["done-p1", "done-p2", "done-p3"]);
    for (const d of done) {
      expect(d.rect_pt.x).toBeGreaterThan(TEXT_RIGHT_EDGE_PT);
      expect(d.rect_pt.w).toBe(22);
      expect(d.label).toBe("Done");
    }
  });
});

describe("markdown: titles and structure", () => {
  it("keeps a leading H1 that differs from the given title, and reports the source title", async () => {
    const out = await run("# Something else\n\nBody.\n", "markdown", "Given title");
    expect(out.sourceTitle).toBe("Something else");
    expect(out.layout.blocks.map((b) => b.type)).toEqual(["heading", "paragraph"]);
  });

  it("uses front matter for the title and keeps line numbers of the submitted source", async () => {
    const out = await run("---\ntitle: From front matter\nauthor: x\n---\n\nFirst paragraph.\n", "markdown");
    expect(out.sourceTitle).toBe("From front matter");
    expect(out.layout.blocks[0]).toMatchObject({ type: "paragraph", src: { start_line: 6, end_line: 6 } });
  });

  it("covers the GFM constructs without warnings", async () => {
    const md = [
      "Para with *em*, **strong**, ~~gone~~, `code`, a [link](https://example.com/a) and [same](https://x.io) text.",
      "Hard  ",
      "break and a footnote[^n].",
      "",
      "1. one",
      "   - nested",
      "     - deeper",
      "2. two",
      "",
      "> quote",
      ">",
      "> > nested quote",
      "",
      "---",
      "",
      "| L | C | R |",
      "|:--|:-:|--:|",
      "| a | b | c |",
      "",
      "```",
      "no language",
      "```",
      "",
      "[^n]: The note.",
      "",
    ].join("\n");
    const out = await run(md, "markdown");
    expect(out.warnings).toEqual([]);
    expect(out.layout.blocks.map((b) => b.type)).toEqual(["paragraph", "list", "blockquote", "thematicBreak", "table", "code"]);
    expect(out.layout.blocks[0]!.text).toContain("Hard\nbreak");
  });

  it("drops raw HTML with a warning, and silently drops comments", async () => {
    const out = await run("<div>raw</div>\n\n<!-- note -->\n\nText <span>inline</span>.\n", "markdown");
    expect(out.warnings).toEqual(["dropped raw HTML (line 1)", "dropped raw HTML (line 5)"]);
    expect(out.layout.blocks).toHaveLength(1);
  });

  it("prints alt text for remote images and embeds data: images", async () => {
    const png1x1 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==";
    const out = await run(`![remote](https://example.com/x.png)\n\n![dot](data:image/png;base64,${png1x1})\n`, "markdown");
    expect(out.warnings).toEqual(["remote images are not fetched; printed their alt text instead"]);
    expect(out.layout.blocks.map((b) => b.text)).toEqual(["remote", "dot"]);
  });

  it("retries without images when an inlined image is corrupt", async () => {
    // A valid PNG signature and IHDR (8x8) followed by garbage instead of pixel data.
    const header = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAAAAADhZOFiAAAA";
    const out = await run(`Before.\n\n![broken](data:image/png;base64,${header}${"QUJD".repeat(8)})\n\nAfter.\n`, "markdown");
    expect(out.warnings[0]).toMatch(/^typesetting failed with images; printed without them/);
    expect(out.layout.blocks.map((b) => b.text)).toEqual(["Before.", "broken", "After."]);
  });

  it("keeps wide tables and long words inside the text column", async () => {
    const header = `| ${Array.from({ length: 9 }, (_, i) => `column_heading_${i}`).join(" | ")} |`;
    const sep = `|${"---|".repeat(9)}`;
    const row = `| ${Array.from({ length: 9 }, () => "`a_rather_long_identifier_value`").join(" | ")} |`;
    const long = "x".repeat(400);
    const out = await run(`${header}\n${sep}\n${row}\n\n${long}\n\nhttps://example.com/${"path/".repeat(40)}\n`, "markdown");
    expect(out.warnings).toEqual([]);
    expect(out.layout.blocks.map((b) => b.type)).toEqual(["table", "paragraph", "paragraph"]);
    for (const png of out.pagePngs) expect(inkInMargin(png)).toBe(0);
  });
});
