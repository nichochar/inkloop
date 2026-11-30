import type { LayoutMap } from "@inkloop/core";
import { describe, expect, it } from "vitest";
import { emit, type Statement } from "../src/emit.ts";
import { ANSWER_LINE_PT } from "../src/index.ts";
import { parseMarkdown } from "../src/sources.ts";
import { BODY_BOTTOM_PT } from "../src/template.ts";
import { CHUNK_CODE_CHARS, chunkStatements } from "../src/typeset.ts";
import { run } from "./helpers.ts";

/**
 * An answer box is kept on the page of the block printed just before it (the
 * question), the way a heading is kept with what follows. Otherwise a reader
 * finds a question at the foot of a page and writes the answer under it,
 * outside the box.
 */

const QUESTION = "What is one thing you would change about this layout?";

/** `n` one-line filler paragraphs, a question and a three-line answer box. Returns the markdown and the question's line. */
function questionAfter(n: number): { md: string; questionLine: number } {
  const lines: string[] = [];
  for (let i = 1; i <= n; i++) lines.push(`Filler paragraph number ${i}.`, "");
  const questionLine = lines.length + 1;
  lines.push(QUESTION, "", "```answer lines=3", "```", "");
  return { md: lines.join("\n"), questionLine };
}

const blocksWithLine = (layout: LayoutMap, line: number) => layout.blocks.filter((b) => b.src?.start_line === line);

/** Nothing runs past the body band (a full page's last line may hang its descenders a little below it). */
function expectInsideBody(layout: LayoutMap): void {
  for (const b of layout.blocks) expect(b.y1, `${b.id} p${b.page}`).toBeLessThanOrEqual(BODY_BOTTOM_PT + 4);
  for (const f of layout.fields.filter((x) => x.kind !== "done")) {
    expect(f.rect_pt.y + f.rect_pt.h, f.id).toBeLessThanOrEqual(BODY_BOTTOM_PT + 0.5);
  }
}

describe("answer boxes stay with their question", () => {
  it("moves the question to the next page with the box instead of leaving it behind", async () => {
    // Step the question down the page one line at a time, across the foot of page 1.
    let migrated = 0;
    for (let n = 14; n <= 24; n++) {
      const { md, questionLine } = questionAfter(n);
      const { layout } = await run(md, "markdown");
      const question = blocksWithLine(layout, questionLine);
      const answer = layout.fields.find((f) => f.kind === "answer")!;
      // One piece, on the page of the box, above it.
      expect(question, `n=${n}`).toHaveLength(1);
      expect(question[0]!.page, `n=${n}`).toBe(answer.page);
      expect(question[0]!.y1, `n=${n}`).toBeLessThanOrEqual(answer.rect_pt.y);
      expect(question[0]!.text).toBe(QUESTION);
      // The field and its block are intact.
      expect(answer.rect_pt.h).toBeCloseTo(3 * ANSWER_LINE_PT, 5);
      const box = layout.blocks.find((b) => b.id === answer.block_id)!;
      expect(box.page).toBe(answer.page);
      expect(box.src).toEqual({ start_line: questionLine + 2, end_line: questionLine + 3 });
      expectInsideBody(layout);
      // Page 1 ends early when the pair would not fit under the last filler.
      const lastFiller = blocksWithLine(layout, questionLine - 2)[0]!;
      if (lastFiller.page < answer.page) migrated++;
    }
    // The sweep really crossed the page break with the pair moved, not split.
    expect(migrated).toBeGreaterThan(0);
  });

  it("keeps a heading, its question and the box together", async () => {
    const filler = Array.from({ length: 19 }, (_, i) => `Filler paragraph number ${i + 1}.`).join("\n\n");
    const md = `${filler}\n\n## Answers\n\n${QUESTION}\n\n\`\`\`answer lines=3\n\`\`\`\n`;
    const { layout } = await run(md, "markdown");
    const heading = layout.blocks.find((b) => b.type === "heading" && b.text === "Answers")!;
    const question = layout.blocks.find((b) => b.text === QUESTION)!;
    const answer = layout.fields.find((f) => f.kind === "answer")!;
    expect(heading.page).toBe(answer.page);
    expect(question.page).toBe(answer.page);
    expectInsideBody(layout);
  });

  it("still breaks a question longer than the space left, and longer than a page, without overflowing", async () => {
    const long = "This question goes on and on so that it cannot fit on one page at all. ".repeat(60);
    const giant = "A sentence in a giant question paragraph that is emitted in pieces. ".repeat(220);
    for (const [name, text] of Object.entries({ long, giant })) {
      const md = `Intro paragraph.\n\n${text}\n\n\`\`\`answer lines=4\n\`\`\`\n`;
      const { layout } = await run(md, "markdown");
      const parts = layout.blocks.filter((b) => b.src?.start_line === 3);
      expect(parts.length, name).toBeGreaterThan(1);
      const answer = layout.fields.find((f) => f.kind === "answer")!;
      expect(parts.at(-1)!.page, name).toBe(answer.page);
      expect(new Set(parts.map((p) => p.id)).size, name).toBe(1);
      expectInsideBody(layout);
    }
  });

  it("marks only the last piece of the question and the box itself", () => {
    const giant = "A sentence in a giant question paragraph that is emitted in pieces. ".repeat(220);
    const parsed = parseMarkdown(`${giant}\n\n\`\`\`answer lines=2\n\`\`\`\n\n## Next\n\n\`\`\`answer\n\`\`\`\n`, "");
    const { statements } = emit(parsed.root, parsed.options);
    const body = statements.slice(1);
    const pieces = body.filter((s) => s.code.includes('"b1"'));
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.slice(0, -1).every((s) => !s.code.startsWith("keep("))).toBe(true);
    expect(pieces.at(-1)!.code.startsWith('keep(blk("b1"')).toBe(true);
    const answers = body.filter((s) => s.code.includes("answer("));
    expect(answers.map((s) => s.keepWithPrevious)).toEqual([true, true]);
    // A heading is sticky already: it is not wrapped again.
    expect(body.find((s) => s.heading)!.code.startsWith("keep(")).toBe(false);
  });

  it("never starts a compilation chunk between a question and its box", () => {
    const big = (code: string): Statement => ({ code, weight: CHUNK_CODE_CHARS, heading: false, footnotesBefore: 0 });
    const chunks = chunkStatements([
      big("A"),
      big("keep(Q)"),
      { ...big("ANSWER"), keepWithPrevious: true },
      big("B"),
    ]);
    expect(chunks.map((c) => c.code)).toEqual(["A", "keep(Q)\nANSWER", "B"]);
  });
});
