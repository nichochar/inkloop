import { PX_PER_PT, TEXT_RIGHT_EDGE_PT, MARGIN_PT, type LayoutField } from "@inkloop/core";
import { describe, expect, it } from "vitest";
import { ANSWER_LINE_PT } from "../src/index.ts";
import { decodeGray, fixtureText, run, type Gray } from "./helpers.ts";

/**
 * Field rectangles are what ink is hit-tested against, so they are checked
 * against the rendered pixels: the outline must be drawn exactly on the
 * rectangle's edges (strokes are centred on them) and the inside must be blank.
 */
function outlineMatches(img: Gray, f: LayoutField): void {
  const { x, y, w, h } = f.rect_pt;
  const px = (v: number) => v * PX_PER_PT;
  const dark = (gx: number, gy: number) => img.at(gx, gy) < 100;
  const light = (gx: number, gy: number) => img.at(gx, gy) > 200;
  const steps = 12;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    // On each edge, along its length.
    expect(dark(px(x + w * t), px(y)), `${f.id} top edge`).toBe(true);
    expect(dark(px(x + w * t), px(y + h)), `${f.id} bottom edge`).toBe(true);
    expect(dark(px(x), px(y + h * t)), `${f.id} left edge`).toBe(true);
    expect(dark(px(x + w), px(y + h * t)), `${f.id} right edge`).toBe(true);
    // Just outside: blank (2 pt clear of the stroke).
    expect(light(px(x - 2), px(y + h * t)), `${f.id} outside left`).toBe(true);
    expect(light(px(x + w + 2), px(y + h * t)), `${f.id} outside right`).toBe(true);
  }
  // Just inside the corners: blank (a tick mark or ruled line never reaches them).
  for (const [cx, cy] of [
    [x + 1.6, y + 1.6],
    [x + w - 1.6, y + 1.6],
    [x + 1.6, y + h - 1.6],
    [x + w - 1.6, y + h - 1.6],
  ] as const) {
    expect(light(px(cx), px(cy)), `${f.id} inside corner`).toBe(true);
  }
}

describe("field rectangles match the rendered pixels", async () => {
  const out = await run(fixtureText("questionnaire.md"), "markdown");
  const pages = out.pagePngs.map(decodeGray);
  const { fields } = out.layout;

  it("finds every field of the questionnaire", () => {
    expect(fields.filter((f) => f.kind === "checkbox")).toHaveLength(7);
    expect(fields.filter((f) => f.kind === "answer").map((f) => f.label)).toEqual([
      "What should the first screen after sign-up show?",
      "Which metric tells us onboarding works? Name one, and the target.",
      "",
    ]);
    expect(fields.filter((f) => f.kind === "done")).toHaveLength(out.layout.pages);
    expect(fields.find((f) => f.id === "cb2")?.prechecked).toBe(true);
  });

  it("draws checkbox, answer and Done outlines exactly on their rectangles", () => {
    for (const f of fields) outlineMatches(pages[f.page - 1]!, f);
  });

  it("sizes answer boxes to the text column and the requested lines", () => {
    const answers = fields.filter((f) => f.kind === "answer");
    for (const a of answers) {
      expect(a.rect_pt.x).toBeCloseTo(MARGIN_PT.left, 5);
      expect(a.rect_pt.x + a.rect_pt.w).toBeCloseTo(TEXT_RIGHT_EDGE_PT, 5);
    }
    expect(answers.map((a) => a.rect_pt.h)).toEqual([3 * ANSWER_LINE_PT, 6 * ANSWER_LINE_PT, 2 * ANSWER_LINE_PT]);
  });

  it("ticks a pre-checked box and leaves the others empty", () => {
    const centreDark = (f: LayoutField) => {
      const img = pages[f.page - 1]!;
      let dark = 0;
      for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          if (img.at((f.rect_pt.x + f.rect_pt.w / 2 + dx) * PX_PER_PT, (f.rect_pt.y + f.rect_pt.h / 2 + dy) * PX_PER_PT) < 100) dark++;
        }
      }
      return dark;
    };
    for (const f of fields.filter((f) => f.kind === "checkbox")) {
      if (f.prechecked) expect(centreDark(f)).toBeGreaterThan(0);
      else expect(centreDark(f)).toBe(0);
    }
  });

  it("ties each field to the block it is printed in", () => {
    const blockIds = new Set(out.layout.blocks.map((b) => b.id));
    for (const f of fields.filter((f) => f.kind !== "done")) {
      expect(blockIds.has(f.block_id!)).toBe(true);
      const block = out.layout.blocks.find((b) => b.id === f.block_id && b.page === f.page)!;
      expect(f.rect_pt.y).toBeGreaterThanOrEqual(block.y0 - 1);
      expect(f.rect_pt.y + f.rect_pt.h).toBeLessThanOrEqual(block.y1 + 1);
    }
  });
});
