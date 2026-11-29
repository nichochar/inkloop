import { env, exports } from "cloudflare:workers";
import {
  InkRegions,
  keys,
  LayoutMap,
  PRESS_REJECT_PREFIX,
  PX_PER_PT,
  type PressService,
  type Rect,
  type TypesetRequest,
} from "@inkloop/core";
import { InkCanvas, writeMark } from "@inkloop/ink/testing";
import { PDFDocument } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { MAX_CROPS } from "../src/ink.ts";

interface TestEnv {
  ARTIFACTS: R2Bucket;
  REVIEW_PLAN_MD: ArrayBuffer;
}

const E = env as unknown as TestEnv;
const press = (exports as unknown as { default: PressService }).default;
const ITEM = "inked";
const k = PX_PER_PT;

function failure(call: Promise<unknown>): Promise<Error> {
  return call.then(
    () => {
      throw new Error("expected the call to fail");
    },
    (e: Error) => e,
  );
}

async function sha256(bytes: Uint8Array): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Stores a sidecar under its content address and returns the hash. */
async function storeMark(bytes: Uint8Array): Promise<string> {
  const sha = await sha256(bytes);
  await E.ARTIFACTS.put(keys.mark(ITEM, sha), bytes);
  return sha;
}

async function bytesAt(key: string): Promise<Uint8Array> {
  const o = await E.ARTIFACTS.get(key);
  expect(o, key).not.toBeNull();
  return new Uint8Array(await o!.arrayBuffer());
}

function pngSize(png: Uint8Array): { w: number; h: number } {
  expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const v = new DataView(png.buffer, png.byteOffset + 16, 8);
  return { w: v.getUint32(0), h: v.getUint32(4) };
}

function tick(c: InkCanvas, r: Rect): void {
  c.stroke([
    [(r.x + 0.2 * r.w) * k, (r.y + 0.55 * r.h) * k],
    [(r.x + 0.42 * r.w) * k, (r.y + 0.8 * r.h) * k],
    [(r.x + 0.85 * r.w) * k, (r.y + 0.15 * r.h) * k],
  ]);
}

/**
 * The real typesetter's layout meets the real ink analysis: strokes are placed
 * from the layout.json that typeset wrote, exactly as a pen would land on the
 * printed page.
 */
describe("ink over a typeset document, in workerd", () => {
  let layout: LayoutMap;
  let sha: string;
  const field = (id: string) => layout.fields.find((f) => f.id === id)!;

  beforeAll(async () => {
    await E.ARTIFACTS.put(keys.source(ITEM, "md"), E.REVIEW_PLAN_MD);
    const req: TypesetRequest = {
      itemId: ITEM,
      docId: "ae0a8a",
      title: "",
      kind: "plan",
      profile: "review",
      revision: 1,
      contentType: "markdown",
      date: "2026-11-29",
    };
    const result = await press.typeset(req);
    expect(result.sourceTitle).toBe("Debounce and idempotency for the .mark watcher");
    layout = LayoutMap.parse(JSON.parse(new TextDecoder().decode(await bytesAt(keys.layout(ITEM)))));

    const p1 = new InkCanvas();
    const p2 = new InkCanvas();
    const p3 = new InkCanvas();
    tick(p1, field("done-p1").rect_pt);
    // Circle "Manta" on the first line of the Context paragraph, with a note beside it in the margin.
    const context = layout.blocks.find((b) => b.text.startsWith("The Manta writes"))!;
    p1.ellipse(75 * k, (context.y0 + 9) * k, 26 * k, 9 * k);
    p1.scribbleText(366 * k, (context.y0 + 2) * k, 3);
    tick(p2, field("cb3").rect_pt);
    const answer = field("ans1").rect_pt;
    p3.scribbleText((answer.x + 10) * k, (answer.y + 8) * k, 5);
    sha = await storeMark(writeMark({ 1: p1, 2: p2, 3: p3 }));
  });

  it("inspectInk sees the pages and the Done tick, and writes nothing", async () => {
    const before = (await E.ARTIFACTS.list({ prefix: `items/${ITEM}/` })).objects.length;
    expect(await press.inspectInk({ itemId: ITEM, markSha256: sha })).toEqual({ status: "ok", pagesWithInk: [1, 2, 3], done: true });
    expect((await E.ARTIFACTS.list({ prefix: `items/${ITEM}/` })).objects.length).toBe(before);
  });

  it("analyzeInk finds the fields and the clusters with their blocks, and writes its artefacts", async () => {
    const regions = InkRegions.parse(await press.analyzeInk({ itemId: ITEM, reviewId: "r1", markSha256: sha }));
    expect(regions).toMatchObject({ status: "ok", done: true, pages_with_ink: [1, 2, 3], mark_sha256: sha });
    const state = (id: string) => regions.fields.find((f) => f.field_id === id)?.state;
    expect(state("done-p1")).toBe("marked");
    expect(state("done-p2")).toBe("empty");
    expect(state("cb3")).toBe("marked");
    expect(state("cb1")).toBe("empty");
    expect(state("ans1")).toBe("marked");

    const context = layout.blocks.find((b) => b.text.startsWith("The Manta writes"))!;
    const body = regions.clusters.find((c) => c.zone === "body");
    const margin = regions.clusters.find((c) => c.zone === "margin");
    expect(body).toMatchObject({ page: 1, id: "p1c1" });
    expect(margin).toMatchObject({ page: 1, id: "p1c2" });
    expect(body!.block_ids[0]).toBe(context.id);
    expect(margin!.block_ids[0]).toBe(context.id);
    // Ticks and answer handwriting belong to their fields, not to clusters.
    expect(regions.clusters).toHaveLength(2);

    const stored = InkRegions.parse(JSON.parse(new TextDecoder().decode(await bytesAt(keys.regions(ITEM, "r1")))));
    expect(stored).toEqual(regions);
    // Overviews: page 1 (clusters) and page 3 (answer ink); page 2 has only a ticked box.
    const overviews = (await E.ARTIFACTS.list({ prefix: `items/${ITEM}/reviews/r1/overview/` })).objects.map((o) => o.key);
    expect(overviews.sort()).toEqual([keys.overview(ITEM, "r1", 1), keys.overview(ITEM, "r1", 3)]);
    expect(pngSize(await bytesAt(keys.overview(ITEM, "r1", 1)))).toEqual({ w: 1200, h: 1600 });
    const annotated = await PDFDocument.load(await bytesAt(keys.annotatedPdf(ITEM, "r1")));
    expect(annotated.getPageCount()).toBe(layout.pages);
  });

  it("analyzeInk is idempotent", async () => {
    const again = await press.analyzeInk({ itemId: ITEM, reviewId: "r1", markSha256: sha });
    expect(JSON.stringify(again)).toBe(new TextDecoder().decode(await bytesAt(keys.regions(ITEM, "r1"))));
  });

  it("crop cuts full-resolution composites, clamped to the page", async () => {
    const regions = InkRegions.parse(JSON.parse(new TextDecoder().decode(await bytesAt(keys.regions(ITEM, "r1")))));
    const body = regions.clusters.find((c) => c.zone === "body")!;
    const pad = (r: Rect, p: number): Rect => ({ x: r.x - p, y: r.y - p, w: r.w + 2 * p, h: r.h + 2 * p });
    const { written } = await press.crop({
      itemId: ITEM,
      reviewId: "r1",
      markSha256: sha,
      crops: [
        { name: "p1c1.png", page: 1, rect_px: pad(body.bbox_px, 40) },
        { name: "edge.png", page: 1, rect_px: { x: 1800, y: 2500, w: 400, h: 400 } },
        // Page 2's ink is only a tick; a crop elsewhere on a page without ink still works.
        { name: "blank-area.png", page: 2, rect_px: { x: 0, y: 0, w: 100, h: 50 } },
      ],
    });
    expect(written).toEqual([keys.crop(ITEM, "r1", "p1c1.png"), keys.crop(ITEM, "r1", "edge.png"), keys.crop(ITEM, "r1", "blank-area.png")]);
    expect(pngSize(await bytesAt(written[0]!))).toEqual({ w: body.bbox_px.w + 80, h: body.bbox_px.h + 80 });
    expect(pngSize(await bytesAt(written[1]!))).toEqual({ w: 120, h: 60 });
  });

  it("crop rejects unsafe names, off-page rectangles and oversized requests", async () => {
    const base = { itemId: ITEM, reviewId: "r1", markSha256: sha };
    const rect = { x: 0, y: 0, w: 10, h: 10 };
    for (const name of ["../x.png", "a/b.png", "x.jpg", ".hidden.png", ""]) {
      const e = await failure(press.crop({ ...base, crops: [{ name, page: 1, rect_px: rect }] }));
      expect(e.message.startsWith(PRESS_REJECT_PREFIX), name).toBe(true);
    }
    expect((await failure(press.crop({ ...base, crops: [{ name: "off.png", page: 1, rect_px: { x: 5000, y: 0, w: 10, h: 10 } }] }))).message).toMatch(
      /outside the page/,
    );
    expect((await failure(press.crop({ ...base, crops: [{ name: "p9.png", page: 9, rect_px: rect }] }))).message).toMatch(/page 9/);
    const many = Array.from({ length: MAX_CROPS + 1 }, (_, i) => ({ name: `c${i}.png`, page: 1, rect_px: rect }));
    expect((await failure(press.crop({ ...base, crops: many }))).message).toMatch(/crops requested/);
    const huge = Array.from({ length: 5 }, (_, i) => ({ name: `h${i}.png`, page: 1, rect_px: { x: 0, y: 0, w: 1920, h: 2560 } }));
    expect((await failure(press.crop({ ...base, crops: huge }))).message).toMatch(/crops cover/);
  });

  it("an empty sidecar is a status, not an error", async () => {
    const empty = await storeMark(new Uint8Array(0));
    expect(await press.inspectInk({ itemId: ITEM, markSha256: empty })).toEqual({ status: "empty", pagesWithInk: [], done: false });
    const regions = await press.analyzeInk({ itemId: ITEM, reviewId: "r2", markSha256: empty });
    expect(regions).toMatchObject({ status: "empty", done: false, clusters: [] });
    expect((await E.ARTIFACTS.list({ prefix: `items/${ITEM}/reviews/r2/overview/` })).objects).toHaveLength(0);
  });

  it("rejects a sidecar that is not one, and one whose bytes do not match their hash", async () => {
    const garbage = await storeMark(new TextEncoder().encode("definitely not a supernote file, just some bytes"));
    for (const call of [
      () => press.inspectInk({ itemId: ITEM, markSha256: garbage }),
      () => press.analyzeInk({ itemId: ITEM, reviewId: "r3", markSha256: garbage }),
      () => press.crop({ itemId: ITEM, reviewId: "r3", markSha256: garbage, crops: [] }),
    ]) {
      expect((await failure(call())).message).toMatch(new RegExp(`^${PRESS_REJECT_PREFIX}mark not-supernote`));
    }
    const wrong = "0".repeat(64);
    await E.ARTIFACTS.put(keys.mark(ITEM, wrong), new Uint8Array(0));
    expect((await failure(press.inspectInk({ itemId: ITEM, markSha256: wrong }))).message).toMatch(new RegExp(`^${PRESS_REJECT_PREFIX}mark bytes hash`));
  });

  it("rejects ink on a page the document does not have", async () => {
    const beyond = await storeMark(writeMark({ 7: new InkCanvas().line(100, 100, 600, 100) }));
    expect((await failure(press.inspectInk({ itemId: ITEM, markSha256: beyond }))).message).toMatch(new RegExp(`^${PRESS_REJECT_PREFIX}mark mismatch`));
  });

  it("leaves missing objects as retryable errors", async () => {
    const e = await failure(press.inspectInk({ itemId: "nothing-here", markSha256: sha }));
    expect(e.message).toBe(`mark not found: ${keys.mark("nothing-here", sha)}`);
  });
});
