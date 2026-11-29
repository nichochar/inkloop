// A task the source already had checked (`- [x]`) is printed with a tick. The
// review must not report it as open just because the reviewer left it alone.
import { describe, expect, it } from "vitest";
import type { InkRegions, LayoutMap, Review } from "@inkloop/core";
import { planFields, renderNotes, renderPrComment, renderSummary } from "../src/index.ts";

const layout: LayoutMap = {
  schema: "inkloop.layout.v1",
  doc_id: "abc123",
  pages: 1,
  page_size_pt: { w: 460.8, h: 614.4 },
  px_per_pt: 1920 / 460.8,
  text_right_edge_pt: 350.8,
  blocks: [],
  fields: [
    { id: "cb1", kind: "checkbox", page: 1, rect_pt: { x: 36, y: 100, w: 10, h: 10 }, label: "Already done", prechecked: true },
    { id: "cb2", kind: "checkbox", page: 1, rect_pt: { x: 36, y: 120, w: 10, h: 10 }, label: "Still open", prechecked: false },
    { id: "cb3", kind: "checkbox", page: 1, rect_pt: { x: 36, y: 140, w: 10, h: 10 }, label: "Done and ticked", prechecked: true },
  ],
};

const regions: InkRegions = {
  schema: "inkloop.regions.v1",
  mark_sha256: "0".repeat(64),
  status: "ok",
  pages_with_ink: [1],
  done: false,
  fields: [{ field_id: "cb3", state: "marked", coverage: 0.2 }],
  clusters: [],
};

describe("pre-checked checkboxes", () => {
  const fields = planFields(layout, regions).map((p) => p.field);

  it("carry the printed state next to the reviewer's ink", () => {
    expect(fields.map((f) => [f.field_id, f.state, f.prechecked])).toEqual([
      ["cb1", "empty", true],
      ["cb2", "empty", undefined],
      ["cb3", "marked", true],
    ]);
  });

  it("render as checked in the summary, the PR comment and the notes", () => {
    const review: Review = {
      schema: "inkloop.review.v2",
      review_id: "rev_1",
      item_id: "itm_1",
      created_at: "2030-01-01T00:00:00.000Z",
      doc: { doc_id: "abc123", title: "Plan", kind: "plan", profile: "review", revision: 1, pages: 1 },
      done_via: "api",
      mark_sha256: "0".repeat(64),
      fields,
      annotations: [],
      unclassified: [],
      summary_markdown: "",
      generator: { mode: "none", models: [], version: "test" },
      artifacts: { annotated_pdf: "annotated.pdf", summary: "summary.md", crops: [] },
    };
    const summary = renderSummary(review);
    expect(summary).toContain("- [x] Already done (p1, printed checked)");
    expect(summary).toContain("- [ ] Still open (p1)");
    expect(summary).toContain("- [x] Done and ticked (p1, printed checked, ticked again)");
    expect(renderPrComment(review)).toContain("- [x] Already done (p1, printed checked)");
    expect(renderNotes(review)).toContain("- [x] Already done");
  });
});
