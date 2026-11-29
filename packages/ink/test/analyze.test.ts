import type { InkCluster, LayoutField } from "@inkloop/core";
import { describe, expect, it } from "vitest";
import { analyzeInk, analyzePage, BOX_FIELD_RULES, inspectInk } from "../src/analyze.ts";
import { MarkError, MarkFile } from "../src/mark.ts";
import { InkCanvas, writeMark } from "../src/testing.ts";
import { inkOf, layout, px } from "./helpers.ts";

const checkbox: LayoutField = { id: "cb1", kind: "checkbox", page: 1, rect_pt: { x: 60, y: 100, w: 10, h: 10 }, label: "Ship it" };
const done: LayoutField = { id: "done-p1", kind: "done", page: 1, rect_pt: { x: 400, y: 584, w: 14, h: 14 }, label: "Done" };
const answer: LayoutField = { id: "ans1", kind: "answer", page: 1, rect_pt: { x: 40, y: 200, w: 300, h: 60 }, label: "Why?" };

// Checkbox in px: x 250..291.7, y 416.7..458.3; its 1 pt-inset core rounds to x 254..288, y 421..454 = 34 x 33 px.
const CORE_AREA = 34 * 33;

function analyze(canvas: InkCanvas, fields: LayoutField[] = [], blocks = layout().blocks) {
  return analyzePage(inkOf(canvas), { ...layout(), fields, blocks });
}

function hit(canvas: InkCanvas, field: LayoutField = checkbox) {
  const a = analyze(canvas, [field]);
  return { ...a.fields[0]!, clusters: a.clusters };
}

describe("checkbox hit-testing", () => {
  it("marks a tick, an X, a filled box and a scribble", () => {
    const tick = hit(new InkCanvas().stroke([[258, 438], [267, 449], [285, 423]]));
    const x = hit(new InkCanvas().line(256, 423, 286, 452).line(286, 423, 256, 452));
    const filled = hit(new InkCanvas().fill(250, 417, 42, 42));
    const scribble = hit(new InkCanvas().stroke([[255, 425], [287, 430], [256, 438], [286, 444], [257, 451]], 4));
    for (const h of [tick, x, filled, scribble]) expect(h.state).toBe("marked");
    expect(x.coverage).toBeGreaterThan(tick.coverage);
    expect(filled.coverage).toBe(1);
    expect([tick, x, filled, scribble].every((h) => h.clusters.length === 0)).toBe(true);
  });

  it("applies the two thresholds", () => {
    const { ambiguous, marked } = BOX_FIELD_RULES.checkbox;
    const at = (w: number, h: number) => hit(new InkCanvas().fill(260, 425, w, h));
    expect(at(2, 10)).toMatchObject({ state: "empty", coverage: Math.round((20 / CORE_AREA) * 1e4) / 1e4 });
    expect(20 / CORE_AREA).toBeLessThan(ambiguous);
    expect(at(6, 4).state).toBe("ambiguous"); // 24 px
    expect(at(10, 6).state).toBe("ambiguous"); // 60 px
    expect(60 / CORE_AREA).toBeLessThan(marked);
    expect(at(10, 7).state).toBe("marked"); // 70 px
  });

  it("ignores a stroke passing nearby and keeps it as a cluster", () => {
    const h = hit(new InkCanvas().line(200, 405, 340, 405, 4));
    expect(h).toMatchObject({ state: "empty", coverage: 0 });
    expect(h.clusters).toHaveLength(1);
  });

  it("ignores a stroke that only grazes the border", () => {
    expect(hit(new InkCanvas().line(251, 380, 251, 500, 3))).toMatchObject({ state: "empty", coverage: 0 });
  });

  it("counts a tick that overshoots the box and leaves no stray cluster", () => {
    const h = hit(new InkCanvas().stroke([[258, 440], [268, 452], [310, 385]]));
    expect(h.state).toBe("marked");
    expect(h.clusters).toHaveLength(0);
  });
});

describe("done box", () => {
  it("sets done for a marked Done box only", () => {
    const tick = new InkCanvas().stroke([[1676, 2455], [1690, 2475], [1716, 2440]], 5);
    expect(analyzeInk(MarkFile.parse(writeMark({ 1: tick })), layout({ fields: [done] }), "sha").done).toBe(true);
    const dot = new InkCanvas().dot(1695, 2462, 5.5);
    const regions = analyzeInk(MarkFile.parse(writeMark({ 1: dot })), layout({ fields: [done] }), "sha");
    expect(regions.fields[0]!.state).toBe("ambiguous");
    expect(regions.done).toBe(false);
  });

  it("marks a tick in a large box the same as in a small one", () => {
    // The typesetter's Done box is 22 pt; the thresholds are stated for 10 pt.
    const big: LayoutField = { ...done, rect_pt: { x: 404, y: 583, w: 22, h: 22 } };
    const [x, y, w] = [px(404), px(583), px(22)];
    const tick = new InkCanvas().stroke([[x + 0.2 * w, y + 0.55 * w], [x + 0.42 * w, y + 0.8 * w], [x + 0.85 * w, y + 0.15 * w]], 4);
    expect(analyze(tick, [big]).fields[0]!.state).toBe("marked");
    const dot = new InkCanvas().dot(x + w / 2, y + w / 2, 3);
    expect(analyze(dot, [big]).fields[0]!.state).not.toBe("marked");
  });

  it("inspectInk reports pages and done without clustering", () => {
    const tick = new InkCanvas().stroke([[1676, 2455], [1690, 2475], [1716, 2440]], 5);
    const mark = MarkFile.parse(writeMark({ 1: new InkCanvas().dot(100, 100, 5), 2: tick }));
    const l = layout({ pages: 2, fields: [{ ...done, id: "done-p2", page: 2 }] });
    expect(inspectInk(mark, l)).toEqual({ status: "ok", pagesWithInk: [1, 2], done: true });
    expect(inspectInk(MarkFile.parse(new Uint8Array(0)), l)).toEqual({ status: "empty", pagesWithInk: [], done: false });
  });
});

describe("answer box", () => {
  it("keeps handwriting inside the box attributed to the field", () => {
    const a = analyze(new InkCanvas().scribbleText(200, 870, 4), [answer]);
    expect(a.fields[0]!.state).toBe("marked");
    expect(a.clusters).toHaveLength(0);
  });

  it("calls a pen tap empty and a short mark ambiguous", () => {
    expect(analyze(new InkCanvas().dot(400, 900, 2.5), [answer]).fields[0]!.state).toBe("empty");
    expect(analyze(new InkCanvas().line(400, 900, 420, 900, 4), [answer]).fields[0]!.state).toBe("ambiguous");
  });
});

describe("clustering", () => {
  const zones = (cs: InkCluster[]) => cs.map((c) => c.zone);
  const edge = px(350.8); // 1461.7

  it("keeps a body circle and a margin note apart across a small gap", () => {
    const c = new InkCanvas().ellipse(1300, 600, 140, 40, 4).scribbleText(1470, 580, 2, { wordWidth: 70, gap: 20 });
    const { clusters } = analyze(c);
    expect(zones(clusters)).toEqual(["body", "margin"]);
    expect(clusters[0]!.bbox_px.x + clusters[0]!.bbox_px.w).toBeLessThan(edge);
  });

  it("joins the words and lines of one note", () => {
    const c = new InkCanvas().scribbleText(1490, 1000, 3, { wordWidth: 60, gap: 30 }).scribbleText(1490, 1055, 2, { wordWidth: 60, gap: 30 });
    expect(analyze(c).clusters).toHaveLength(1);
  });

  it("keeps two notes stacked beside table rows apart", () => {
    const c = new InkCanvas().scribbleText(1490, 1000, 2, { wordWidth: 60 }).scribbleText(1490, 1083, 2, { wordWidth: 60 });
    const { clusters } = analyze(c);
    expect(zones(clusters)).toEqual(["margin", "margin"]);
  });

  it("makes one cluster of a mark joined to its note by an arrow", () => {
    const c = new InkCanvas().ellipse(800, 1500, 100, 30, 4).line(900, 1500, 1520, 1480, 4).scribbleText(1530, 1460, 2, { wordWidth: 60 });
    expect(zones(analyze(c).clusters)).toEqual(["both"]);
  });

  it("tags ink written across the column edge as both", () => {
    const { clusters } = analyze(new InkCanvas().scribbleText(1300, 2000, 3, { wordWidth: 100, gap: 20 }));
    expect(zones(clusters)).toEqual(["both"]);
  });

  it("drops specks", () => {
    const { clusters } = analyze(new InkCanvas().dot(100, 2400, 2).line(300, 300, 600, 300, 4));
    expect(clusters).toHaveLength(1);
  });

  it("numbers in reading order: rows top to bottom, body before margin", () => {
    const c = new InkCanvas()
      .scribbleText(1500, 1190, 1) // margin note, slightly higher
      .line(200, 1230, 900, 1232, 4) // body underline at the same height
      .line(200, 400, 900, 402, 4); // body underline further up
    const { clusters } = analyze(c);
    expect(clusters.map((x) => [x.id, x.zone])).toEqual([
      ["p1c1", "body"],
      ["p1c2", "body"],
      ["p1c3", "margin"],
    ]);
    expect(clusters[1]!.bbox_px.y).toBeGreaterThan(1200);
  });

  it("lists overlapping blocks nearest first", () => {
    const blocks = layout({
      blocks: [
        { id: "b1", y0: 100, y1: 140 },
        { id: "b2", y0: 145, y1: 160 },
        { id: "b3", y0: 300, y1: 320 },
      ],
    }).blocks;
    // A margin note spanning y 135..150 pt overlaps b1 and b2; its centre is nearer b2's.
    const c = new InkCanvas().scribbleText(1500, px(135), 2, { height: px(14) });
    expect(analyze(c, [], blocks).clusters[0]!.block_ids).toEqual(["b2", "b1"]);
  });

  it("names the paragraph a circled word sits on before the heading its top edge grazes", () => {
    const blocks = layout({
      blocks: [
        { id: "b1", y0: 194.7, y1: 216.9 },
        { id: "b2", y0: 216.4, y1: 339.8 },
      ],
    }).blocks;
    const c = new InkCanvas().ellipse(px(75), px(225), px(26), px(9), 4);
    expect(analyze(c, [], blocks).clusters[0]!.block_ids).toEqual(["b2", "b1"]);
  });

  it("is deterministic", () => {
    const c = new InkCanvas().ellipse(800, 1500, 100, 30, 4).scribbleText(1490, 1000, 3).scribbleText(200, 300, 5).fill(100, 2000, 600, 40, 0x66);
    const a = JSON.stringify(analyze(c, [checkbox, done]));
    const b = JSON.stringify(analyze(c, [checkbox, done]));
    expect(a).toBe(b);
  });
});

describe("analyzeInk", () => {
  it("assembles regions across pages and reports every field", () => {
    const mark = MarkFile.parse(writeMark({ 1: new InkCanvas().line(200, 400, 900, 402, 4), 3: new InkCanvas().scribbleText(1500, 900, 2) }));
    const l = layout({ pages: 3, fields: [checkbox, { ...checkbox, id: "cb2", page: 2 }] });
    const r = analyzeInk(mark, l, "abc123");
    expect(r).toMatchObject({ schema: "inkloop.regions.v1", mark_sha256: "abc123", status: "ok", pages_with_ink: [1, 3], done: false });
    expect(r.fields.map((f) => [f.field_id, f.state])).toEqual([
      ["cb1", "empty"],
      ["cb2", "empty"],
    ]);
    expect(r.clusters.map((c) => c.id)).toEqual(["p1c1", "p3c1"]);
    expect(r.device).toEqual({ signature: "SN_FILE_VER_20260016", equipment: "N5", width: 1920, height: 2560 });
  });

  it("returns empty regions for an empty sidecar", () => {
    const r = analyzeInk(MarkFile.parse(new Uint8Array(0)), layout({ fields: [checkbox] }), "e3b0");
    expect(r).toMatchObject({ status: "empty", pages_with_ink: [], done: false, clusters: [] });
    expect(r.fields).toEqual([{ field_id: "cb1", state: "empty", coverage: 0 }]);
  });

  it("refuses ink on a page the document does not have", () => {
    const mark = MarkFile.parse(writeMark({ 4: new InkCanvas().dot(50, 50, 5) }));
    expect(() => analyzeInk(mark, layout({ pages: 2 }), "x")).toThrow(MarkError);
  });
});
