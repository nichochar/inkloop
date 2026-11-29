import { describe, expect, it } from "vitest";
import type { LayoutBlock } from "@inkloop/core";
import { blocksOnPage } from "@inkloop/core";
import { enforceStructure, geometryStructure, structurePage } from "../src/structure.ts";
import { ambiguousContext } from "../src/quote.ts";
import type { StructureResponse } from "../src/schemas.ts";
import { cluster, clusters, fakeProvider, layout, ok, type Call } from "./fixtures.ts";

const page1 = clusters.filter((c) => c.page === 1);
const blocks1 = blocksOnPage(layout, 1);

function ann(over: Partial<StructureResponse["annotations"][number]>): StructureResponse["annotations"][number] {
  return { cluster_ids: [], kind: "other", intent: "comment", block_id: null, quote: "", note_cluster_ids: [], confidence: "high", ...over };
}

describe("enforceStructure", () => {
  it("keeps a valid grouping and takes lines and quote from the layout", () => {
    const r = enforceStructure(
      { annotations: [ann({ cluster_ids: ["p1c1", "p1c2", "p1c3"], note_cluster_ids: ["p1c3"], kind: "strike", intent: "replace", block_id: "b2", quote: "on every write" })] },
      page1,
      blocks1,
      "claude-sonnet-5-5",
    );
    expect(r.groups).toHaveLength(1);
    const g = r.groups[0]!;
    expect(g.clusters.map((c) => c.id)).toEqual(["p1c1", "p1c2", "p1c3"]);
    expect(g.noteClusters.map((c) => c.id)).toEqual(["p1c3"]);
    expect(g.block?.src).toEqual({ start_line: 3, end_line: 6 });
    expect(g.quoteVerified).toBe(true);
    expect(g.confidence).toBe("high");
    expect(g.source).toBe("model:claude-sonnet-5-5");
    expect(r.unclassified.map((c) => c.id)).toEqual(["p1c4", "p1c5"]);
  });

  it("drops unknown cluster ids, uses each cluster once, and reports the rest as unclassified", () => {
    const r = enforceStructure(
      {
        annotations: [
          ann({ cluster_ids: ["p1c1", "p9c9"], block_id: "b2" }),
          ann({ cluster_ids: ["p1c1", "p1c4"], block_id: "b3" }),
          ann({ cluster_ids: ["nope"] }),
          ann({ cluster_ids: ["p2c1"] }),
        ],
      },
      page1,
      blocks1,
      "m",
    );
    expect(r.groups.map((g) => g.clusters.map((c) => c.id))).toEqual([["p1c1"], ["p1c4"]]);
    expect(r.unclassified.map((c) => c.id)).toEqual(["p1c2", "p1c3", "p1c5"]);
  });

  it("adds a note cluster the model forgot to list under cluster_ids", () => {
    const r = enforceStructure({ annotations: [ann({ cluster_ids: ["p1c1"], note_cluster_ids: ["p1c3"], block_id: "b2" })] }, page1, blocks1, "m");
    expect(r.groups[0]!.clusters.map((c) => c.id)).toEqual(["p1c1", "p1c3"]);
    expect(r.groups[0]!.noteClusters.map((c) => c.id)).toEqual(["p1c3"]);
  });

  it("lowers confidence and flags a quote that is not in the block", () => {
    const r = enforceStructure({ annotations: [ann({ cluster_ids: ["p1c1"], block_id: "b2", quote: "on each write" })] }, page1, blocks1, "m");
    expect(r.groups[0]).toMatchObject({ quote: "on each write", quoteVerified: false, confidence: "medium" });
  });

  it("replaces an unknown block id with the block under the ink, at lower confidence", () => {
    const r = enforceStructure({ annotations: [ann({ cluster_ids: ["p1c4"], block_id: "b99", quote: "get_user" })] }, page1, blocks1, "m");
    expect(r.groups[0]!.block?.id).toBe("b3");
    expect(r.groups[0]!.quoteVerified).toBe(true);
    expect(r.groups[0]!.confidence).toBe("medium");
  });

  it("respects a note that is not about printed text", () => {
    const r = enforceStructure({ annotations: [ann({ cluster_ids: ["p1c3"], note_cluster_ids: ["p1c3"], kind: "margin_note" })] }, page1, blocks1, "m");
    expect(r.groups[0]!.block).toBeUndefined();
    expect(r.groups[0]!.confidence).toBe("high");
  });

  it("never verifies a quote on a placed PDF page and caps confidence at medium", () => {
    const pdfBlock: LayoutBlock = { id: "pg1", page: 1, y0: 0, y1: 614, type: "page", text: "" };
    const c = cluster("p1c1", 1, "body", [100, 100, 80, 5], ["pg1"]);
    const r = enforceStructure({ annotations: [ann({ cluster_ids: ["p1c1"], block_id: "pg1", quote: "net revenue rose 4%" })] }, [c], [pdfBlock], "m");
    expect(r.groups[0]).toMatchObject({ quote: "net revenue rose 4%", quoteVerified: false, confidence: "medium" });
    expect(r.groups[0]!.block?.src).toBeUndefined();
  });
});

describe("enforceStructure with a quote that occurs twice", () => {
  const text =
    "We retry the request on timeout. Most failures are transient, so a second attempt usually works and the user never notices anything. " +
    "If the queue is full, do not retry the request on timeout: drop it and log the reason instead.";
  const block: LayoutBlock = { id: "b7", page: 1, y0: 100, y1: 200, type: "paragraph", src: { start_line: 20, end_line: 24 }, text };
  const proposal = { annotations: [ann({ cluster_ids: ["p1c9"], block_id: "b7", quote: "retry the request on timeout" })] };

  it("uses the ink's height in the block to choose the occurrence", () => {
    const low = cluster("p1c9", 1, "body", [60, 186, 120, 4], ["b7"]);
    const g = enforceStructure(proposal, [low], [block], "m").groups[0]!;
    expect(g).toMatchObject({ quoteVerified: true, confidence: "high" });
    expect(g.context).toContain("queue is full");
  });

  it("lowers confidence and says the quote repeats when the ink cannot tell", () => {
    const middle = cluster("p1c9", 1, "body", [60, 148, 120, 4], ["b7"]);
    const g = enforceStructure(proposal, [middle], [block], "m").groups[0]!;
    expect(g).toMatchObject({ quoteVerified: true, confidence: "medium", context: ambiguousContext(2) });
  });

  it("does not guess from height when the block continues on another page", () => {
    const low = cluster("p1c9", 1, "body", [60, 186, 120, 4], ["b7"]);
    const g = enforceStructure(proposal, [low], [block], "m", new Set(["b7"])).groups[0]!;
    expect(g).toMatchObject({ confidence: "medium", context: ambiguousContext(2) });
  });
});

describe("geometryStructure", () => {
  it("makes one low-confidence annotation per cluster, margin ink as notes", () => {
    const g = geometryStructure(page1, blocks1);
    expect(g).toHaveLength(5);
    expect(g.map((x) => x.kind)).toEqual(["other", "other", "margin_note", "other", "other"]);
    expect(g[2]!.noteClusters.map((c) => c.id)).toEqual(["p1c3"]);
    expect(g.every((x) => x.confidence === "low" && x.source === "geometry" && x.intent === "comment")).toBe(true);
    expect(g[0]!.block?.id).toBe("b2");
  });
});

describe("structurePage", () => {
  const base = { model: "claude-sonnet-5-5", page: 1, pages: 2, overview: new Uint8Array([1]), clusters: page1, blocks: blocks1 };

  it("falls back to geometry when the response is off-schema twice, losing no ink", async () => {
    const calls: Call[] = [];
    const provider = fakeProvider(() => ok({ groups: "nonsense" }, "claude-sonnet-5-5"), calls);
    const r = await structurePage({ ...base, provider });
    expect(calls).toHaveLength(2);
    expect(r.fallback).toBe("invalid_output");
    expect(r.groups.flatMap((g) => g.clusters.map((c) => c.id)).sort()).toEqual(page1.map((c) => c.id).sort());
    expect(r.unclassified).toEqual([]);
  });

  it("retries once after a refusal", async () => {
    let n = 0;
    const provider = fakeProvider(() =>
      n++ === 0 ? { ok: false, reason: "refusal" } : ok({ annotations: [ann({ cluster_ids: ["p1c4"], block_id: "b3" })] }, "claude-sonnet-5-5"),
    );
    const r = await structurePage({ ...base, provider });
    expect(r.fallback).toBeUndefined();
    expect(r.groups).toHaveLength(1);
  });

  it("sends the overview image and the page's blocks and clusters", async () => {
    const calls: Call[] = [];
    await structurePage({ ...base, provider: fakeProvider(() => ok({ annotations: [] }, "m"), calls) });
    const req = calls[0]!.req;
    expect(req.reasoning).toBe("low");
    expect(req.user[0]).toMatchObject({ type: "image" });
    const text = req.user[1]!.type === "text" ? req.user[1]!.text : "";
    expect(text).toContain("[b2] paragraph, source lines 3-6");
    expect(text).toContain("p1c3  margin");
    expect(text).toContain("overlaps b2");
  });
});
