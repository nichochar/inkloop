import { describe, expect, it } from "vitest";
import { Review, type InkCluster } from "@inkloop/core";
import { createBuildReview, freeNoteCropName } from "../src/build.ts";
import { LEFTOVER_RULES, joinLeftover, nearestBlock } from "../src/leftover.ts";
import { STRUCTURE_SYSTEM } from "../src/prompts.ts";
import type { CompleteRequest, CompleteResult } from "../src/providers/types.ts";
import { type Call, cluster, clusters, fakeResolver, goodStructure, imageName, layout, makeInput, ok, world } from "./fixtures.ts";

/**
 * Handwriting the structure model left out. The fixture's structure model
 * claims only the fixture's own clusters, so every extra cluster below is
 * ink it did not place.
 */

/** "LOVE" written in open space just below b4 (page 2, y 40-100), and its "!" split off as a separate cluster. */
const love = cluster("p2c2", 2, "body", [104, 112, 62, 22]);
const bang = cluster("p2c3", 2, "body", [178, 108, 1.5, 11]);

type Readings = Record<string, string | null>;

/** The fixture world, plus readings for the extra crops (same answer from every model unless given per model). */
function handler(readings: Readings, structure?: Record<number, unknown>) {
  return (req: CompleteRequest, role: Call["role"]): CompleteResult => {
    const img = imageName(req);
    if (role === "structure" && structure) return ok(structure[Number(img.replace("overview-", ""))], req.model);
    if (role === "transcribe" && img in readings) return ok({ text: readings[img], alternatives: [] }, req.model);
    return world(req, role);
  };
}

async function build(extra: InkCluster[], readings: Readings, structure?: Record<number, unknown>) {
  const h = makeInput();
  h.input.regions = { ...h.input.regions, clusters: [...clusters, ...extra] };
  const batches: string[][] = [];
  const make = h.input.makeCrops;
  h.input.makeCrops = async (c) => {
    batches.push(c.map((x) => x.name));
    await make(c);
  };
  const result = await createBuildReview({ resolveProvider: fakeResolver(h.calls, handler(readings, structure)) })(h.input);
  expect(() => Review.parse(result.review)).not.toThrow();
  return { ...result, h, batches };
}

/** Every cluster is accounted for exactly once. */
function expectPartition(review: Review, all: InkCluster[]): void {
  const seen = [...review.annotations.flatMap((a) => a.cluster_ids), ...review.unclassified.map((u) => u.cluster_id)];
  expect([...seen].sort()).toEqual(all.map((c) => c.id).sort());
}

describe("free-standing handwriting", () => {
  it("becomes a transcribed note, with a split-off stroke merged into it", async () => {
    const { review, summaryMd, notesMd, h, batches } = await build([love, bang], { [freeNoteCropName("p2c3")]: "LOVE!" });
    expectPartition(review, [...clusters, love, bang]);

    const note = review.annotations.find((a) => a.cluster_ids.includes("p2c2"))!;
    expect(note).toMatchObject({
      id: "a4",
      kind: "inline_note",
      intent: "comment",
      confidence: "medium",
      source: "geometry",
      cluster_ids: ["p2c3", "p2c2"],
      crop: "a4.png",
      // Two models, agreeing: the usual transcription path and provenance.
      note: { text: "LOVE!", confidence: "high", source: "models:agree", alternatives: [] },
    });
    // Below b4 by 8 pt: tied to it, by position only.
    expect(note.target).toMatchObject({ page: 2, block_id: "b4", source_lines: { start_line: 13, end_line: 15 }, quote_verified: false });
    expect(note.target.quote).toBeUndefined();
    expect(note.target.region_pt).toEqual({ x: 104, y: 108, w: 75.5, h: 26 });
    expect(review.unclassified.map((u) => u.cluster_id)).toEqual(["p1c5"]);

    // Read once, from one close-up covering both clusters, before the other crops are cut.
    const crop = h.crops.find((c) => c.name === "note-p2c3.png")!;
    expect(batches[0]).toEqual(["note-p2c3.png"]);
    expect(crop.page).toBe(2);
    expect(crop.rect_px.x).toBeLessThanOrEqual(104 * layout.px_per_pt);
    expect(crop.rect_px.x + crop.rect_px.w).toBeGreaterThanOrEqual(179.5 * layout.px_per_pt);
    expect(h.calls.filter((c) => imageName(c.req) === "note-p2c3.png").map((c) => c.role)).toEqual(["transcribe", "transcribe"]);
    expect(h.crops.some((c) => c.name === "a4-note.png")).toBe(false);
    expect(review.artifacts.crops).toEqual(h.crops.map((c) => c.name));

    expect(summaryMd).toContain(
      [
        "4. **a4** (p2, L13-L15): handwritten note, intent: comment (medium confidence about what it refers to)",
        "   Where: written below L13-L15",
        '   Note: "LOVE!"',
        "   Crop: a4.png",
      ].join("\n"),
    );
    // The new note counts as handwriting read (the fixture's answer box is the one only Haiku read).
    expect(summaryMd).toContain("Two models read 3 of 4 handwritten notes; 1 was read by one model only");
    // In the reader's notes it is simply a note on page 2, after the margin note above it.
    expect(notesMd).toContain("## Page 2\n\nis a week enough?\n\nLOVE!\n\n## Answers");
  });

  it("is placed on the page only when no printed block is near, and in the margin when its ink is", async () => {
    const open = cluster("p2c2", 2, "body", [80, 420, 90, 24]);
    const side = cluster("p2c3", 2, "margin", [365, 470, 70, 30]);
    const { review, summaryMd } = await build([open, side], { "note-p2c2.png": "ship it", "note-p2c3.png": "v2?" });
    expectPartition(review, [...clusters, open, side]);
    const [a4, a5] = review.annotations.slice(3);
    expect(a4).toMatchObject({ kind: "inline_note", cluster_ids: ["p2c2"], note: { text: "ship it" } });
    expect(a5).toMatchObject({ kind: "margin_note", cluster_ids: ["p2c3"], note: { text: "v2?" } });
    for (const a of [a4!, a5!]) {
      expect(a.target.block_id).toBeUndefined();
      expect(a.target.source_lines).toBeUndefined();
    }
    expect(summaryMd).toContain("4. **a4** (p2): handwritten note, intent: comment (medium confidence about what it refers to)\n   Where: written on its own, away from the printed text\n");
  });

  it("leaves ink that is not writing unclassified, with its crop", async () => {
    const dot = cluster("p2c2", 2, "body", [100, 400, 2, 2]);
    const tick = cluster("p2c3", 2, "body", [100, 450, 12, 3]);
    const scribble = cluster("p2c4", 2, "body", [100, 500, 40, 20]);
    const { review, summaryMd, h } = await build([dot, tick, scribble], { "note-p2c3.png": "/", "note-p2c4.png": null });
    expectPartition(review, [...clusters, dot, tick, scribble]);
    expect(review.annotations).toHaveLength(3);
    expect(review.unclassified.map((u) => [u.cluster_id, u.crop])).toEqual([
      ["p1c5", "ink-p1c5.png"],
      ["p2c2", "ink-p2c2.png"],
      ["p2c3", "ink-p2c3.png"],
      ["p2c4", "ink-p2c4.png"],
    ]);
    // A dot is too small to send to a model; the stroke and the scribble were read and rejected.
    expect(h.calls.some((c) => imageName(c.req) === "note-p2c2.png")).toBe(false);
    expect(h.calls.filter((c) => imageName(c.req) === "note-p2c3.png")).toHaveLength(2);
    expect(summaryMd).toContain("## Unclassified ink");
  });

  it("leaves it unclassified when no model answers", async () => {
    const h = makeInput();
    h.input.regions = { ...h.input.regions, clusters: [...clusters, love] };
    const fail = (req: CompleteRequest, role: Call["role"]): CompleteResult =>
      imageName(req) === "note-p2c2.png" ? { ok: false, reason: "api_error", detail: "HTTP 500" } : world(req, role);
    const { review } = await createBuildReview({ resolveProvider: fakeResolver(h.calls, fail) })(h.input);
    expectPartition(review, [...clusters, love]);
    expect(review.unclassified.map((u) => u.cluster_id)).toEqual(["p1c5", "p2c2"]);
  });

  it("joins a stroke the model left out to the note it did make", async () => {
    const structure = {
      1: goodStructure[1],
      2: {
        annotations: [
          ...(goodStructure[2] as { annotations: unknown[] }).annotations,
          { cluster_ids: ["p2c2"], kind: "inline_note", intent: "comment", block_id: "b4", quote: "", note_cluster_ids: ["p2c2"], confidence: "high" },
        ],
      },
    };
    const { review, h } = await build([love, bang], { "a4-note.png": "LOVE!" }, structure);
    expectPartition(review, [...clusters, love, bang]);
    const a4 = review.annotations[3]!;
    expect(a4).toMatchObject({ kind: "inline_note", source: "model:claude-sonnet-5-5", cluster_ids: ["p2c2", "p2c3"], note: { text: "LOVE!" } });
    const crop = h.crops.find((c) => c.name === "a4-note.png")!;
    expect(crop.rect_px.x + crop.rect_px.w).toBeGreaterThanOrEqual(179.5 * layout.px_per_pt);
    expect(h.crops.some((c) => c.name.startsWith("note-"))).toBe(false);
  });
});

describe("leftover rules", () => {
  it("joins clusters by box proximity on one page only", () => {
    const far = cluster("p2c4", 2, "body", [104, 112 + 22 + LEFTOVER_RULES.joinYPt + 1, 60, 20]);
    const otherPage = cluster("p1c9", 1, "body", [104, 112, 62, 22]);
    expect(joinLeftover([far, bang, otherPage, love]).map((g) => g.map((c) => c.id))).toEqual([["p1c9"], ["p2c3", "p2c2"], ["p2c4"]]);
  });

  it("targets the nearest block within two lines, else none", () => {
    const blocks = layout.blocks.filter((b) => b.page === 2);
    expect(nearestBlock([cluster("x", 2, "body", [80, 100 + LEFTOVER_RULES.nearBlockPt - 0.5, 40, 20])], blocks)?.id).toBe("b4");
    expect(nearestBlock([cluster("x", 2, "body", [80, 100 + LEFTOVER_RULES.nearBlockPt + 1, 40, 20])], blocks)).toBeUndefined();
  });

  it("the structure prompt asks for notes in open space and keeps punctuation with its words", () => {
    expect(STRUCTURE_SYSTEM).toContain("open space between or below the printed blocks");
    expect(STRUCTURE_SYSTEM).toContain("inline_note when it is anywhere else on the page");
    expect(STRUCTURE_SYSTEM).toContain("belongs to the same note");
  });
});
