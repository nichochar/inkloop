import { readFileSync } from "node:fs";
import { MARGIN_PT, PX_PER_PT } from "@inkloop/core";
import { describe, expect, it } from "vitest";
import { MAX_DIAGRAMS } from "../src/diagram.ts";
import { emit } from "../src/emit.ts";
import { parseMarkdown } from "../src/sources.ts";
import { ANSWER_LINE_PT, BODY_BOTTOM_PT, TEXT_WIDTH_PT } from "../src/template.ts";
import { chunkStatements, CHUNK_CODE_CHARS } from "../src/typeset.ts";
import { decodeGray, inkInMargin, run } from "./helpers.ts";

const lesson = readFileSync(new URL("../../../examples/diagrams.md", import.meta.url), "utf8");
const fence = (lang: string, body: string) => `~~~${lang}\n${body}\n~~~`;
const flow = fence("diagram flow", "User -> Cache: lookup\nCache -> Fetch: miss\nCache -> Reply: hit\nFetch -> Reply");
const ascii = fence("", `┌─────────┐\n${"│         │\n".repeat(8)}└─────────┘`);
const fill = "Filler.\n\n".repeat(17);

describe("tablet diagrams", () => {
  it("renders the complete example with four mapped figures, the right margin clear and space to answer", async () => {
    const out = await run(lesson, "markdown");
    expect(out.warnings).toEqual([]);
    expect(out.layout.pages).toBe(3);
    const figures = out.layout.blocks.filter((b) => b.type === "diagram");
    expect(figures.map((b) => b.page)).toEqual([1, 1, 2, 3]);
    for (const figure of figures) {
      const { start_line, end_line } = figure.src!;
      expect(lesson.split("\n").slice(start_line, end_line - 1).join("\n")).toBe(figure.text);
      expect(figure.y1 - figure.y0).toBeGreaterThan(60);
      const caption = out.layout.blocks[out.layout.blocks.indexOf(figure) + 1]!;
      expect(caption).toMatchObject({ page: figure.page, type: "paragraph" });
    }
    for (const png of out.pagePngs) expect(inkInMargin(png)).toBe(0);
    const box = out.layout.fields.find((f) => f.kind === "answer")!;
    expect(box.page).toBe(2);
    expect(box.rect_pt.h).toBe(6 * ANSWER_LINE_PT);
    expect(box.rect_pt.y + box.rect_pt.h).toBeLessThan(BODY_BOTTOM_PT);
  });

  it("draws actual paths and circles at the coordinates on the page", async () => {
    const md = fence("diagram sketch", "circle 150 40 30\nline 80 40 220 40\ndot 150 40\nbox 120 90 60 24 Value");
    const out = await run(md, "markdown");
    expect(out.warnings).toEqual([]);
    const figure = out.layout.blocks[0]!;
    expect(figure.type).toBe("diagram");
    const png = decodeGray(out.pagePngs[0]!);
    const pixel = (dx: number, dy: number) => png.at((MARGIN_PT.left + TEXT_WIDTH_PT / 2 + dx) * PX_PER_PT, (figure.y0 + dy) * PX_PER_PT);
    expect(pixel(0, 0)).toBeLessThan(100);
    expect(pixel(0, 15)).toBeGreaterThan(220);
    expect(pixel(60, 30)).toBeLessThan(100);
    expect(pixel(0, 60)).toBeLessThan(100);
    expect(pixel(0, 80)).toBeLessThan(100);
  });

  it("keeps labels inert and handles repeated paths, feedback and names that are object keys", async () => {
    const md = [
      fence("diagram flow lr", 'constructor -> __proto__: a\n__proto__ --> constructor: b\nconstructor -> __proto__: c'),
      fence("diagram sequence", 'A -> B: "); panic("x"); "\nB --> A: #read("/img/1")'),
      fence("diagram bars", "Empty: 0 ms\nCold: 0.4 ms"),
      fence("diagram sketch", 'label 150 20 #set page(width: 999pt)'),
    ].join("\n\n");
    const out = await run(md, "markdown");
    expect(out.warnings).toEqual([]);
    expect(out.layout.blocks.map((b) => b.type)).toEqual(Array(4).fill("diagram"));
    for (const png of out.pagePngs) expect(inkInMargin(png)).toBe(0);
  });

  it("prints malformed and excessive drawings as source without losing the rest of the document", async () => {
    const bad = [
      ["flow", "a -> b -> c"], ["sequence", "A -> A: loop"], ["bars", "slow: 1 s\nfast: 12 ms"],
      ["sketch", "dot 999 1"], ["sketch", 'line 0 0 2 3);panic("bad")'], ["sketch", "line 0 0 20 20\n".repeat(50)],
      ["flow", "x".repeat(3001)], ["flow", "A -> B\n".repeat(13)], ["javascript", "hello"],
    ];
    const md = [...bad.map(([mode, body]) => fence(`diagram ${mode}`, body!)), flow, "Question?", "~~~answer math\n~~~"].join("\n\n");
    const out = await run(md, "markdown");
    expect(out.warnings).toHaveLength(bad.length);
    for (const warning of out.warnings) expect(warning).toMatch(/could not draw diagram on line \d+ .*printed its source/);
    expect(out.layout.blocks[0]).toMatchObject({ type: "code", text: "a -> b -> c" });
    expect(out.layout.blocks.filter((b) => b.type === "diagram")).toHaveLength(1);
    expect(out.layout.fields.find((f) => f.kind === "answer")).toMatchObject({ math: true });
    const parsed = parseMarkdown((fence("diagram bars", "A: 1") + "\n\n").repeat(MAX_DIAGRAMS + 2), "");
    const emitted = emit(parsed.root, parsed.options);
    expect(emitted.blocks.filter((b) => b.type === "diagram")).toHaveLength(MAX_DIAGRAMS);
    expect(emitted.warnings).toHaveLength(1);
  });
});

describe("keeping explanations together", () => {
  for (const [name, drawing] of Object.entries({ flow, ascii })) {
    it(`moves a ${name} diagram, lead-in and caption together across a page break without a heading`, async () => {
      const md = `${fill}Look at this path.\n\n${drawing}\n\nNotice where the reply goes.`;
      const out = await run(md, "markdown");
      expect(out.warnings).toEqual([]);
      const parts = out.layout.blocks.filter((b) => b.text !== "Filler.");
      expect(parts.map((b) => b.page)).toEqual([2, 2, 2]);
      expect(parts[1]!.src?.start_line).toBe(37);
    });
  }

  it("keeps a whole named step together even when there is no diagram, preserving fields and maths", async () => {
    const md = `${fill}### Try this\n\nStep one.\n\nStep two.\n\n$$x^2$$\n\nWhat is the result?\n\n~~~answer lines=12 math\n~~~`;
    const out = await run(md, "markdown");
    const step = out.layout.blocks.filter((b) => b.text !== "Filler.");
    expect(out.warnings).toEqual([]);
    expect(step.map((b) => b.type)).toEqual(["heading", "paragraph", "paragraph", "math", "paragraph", "code"]);
    expect(new Set(step.map((b) => b.page))).toEqual(new Set([2]));
    const field = out.layout.fields.find((f) => f.kind === "answer")!;
    expect(field.rect_pt.h).toBe(12 * ANSWER_LINE_PT);
    expect(field.rect_pt.y + field.rect_pt.h).toBeLessThan(BODY_BOTTOM_PT);
  });

  it("lets oversized explanations and code flow, without splitting their fitting figures or losing the question", async () => {
    const long = "A step which needs several pages. ".repeat(110);
    const md = `### Example\n\n${long}\n\n${ascii}\n\nWhat next?\n\n~~~answer\n~~~\n\n${fence("ts", "const x = 1;\n".repeat(100))}`;
    const out = await run(md, "markdown");
    expect(out.warnings).toEqual([]);
    const blocks = out.layout.blocks;
    expect(blocks.filter((b) => b.text.startsWith("A step")).length).toBeGreaterThan(1);
    expect(blocks.filter((b) => b.text.startsWith("const x")).length).toBeGreaterThan(1);
    expect(blocks.filter((b) => b.text.startsWith("┌"))).toHaveLength(1);
    expect(blocks.find((b) => b.text === "What next?")!.page).toBe(out.layout.fields.find((f) => f.kind === "answer")!.page);
    for (const b of blocks) expect(b.y1).toBeLessThanOrEqual(BODY_BOTTOM_PT + 4);
  });

  it("keeps the figure and explanation in one compilation chunk when the previous chunk is full", () => {
    const parsed = parseMarkdown(`## Step\n\nFirst.\n\nSecond.\n\n${flow}\n\nCaption.`, "");
    const { statements } = emit(parsed.root, { ...parsed.options, explainer: true });
    statements[0]!.weight = CHUNK_CODE_CHARS;
    const chunks = chunkStatements(statements);
    expect(chunks).toHaveLength(2);
    for (const s of ["Step", "First.", "Second.", "Cache", "Caption."]) expect(chunks[1]!.code).toContain(s);
  });
});
