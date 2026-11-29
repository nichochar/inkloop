// Real press: a ticked Done box reviews once; later saves do not; an explicit
// Done reviews again. And a review asking for more crops than one press call
// allows still completes.
import { keys, type BuildReview } from "@inkloop/core";
import { beforeEach, describe, expect, it } from "vitest";
import { item, makeWorld } from "../test/support/harness.ts";
import { E, InkCanvas, layoutOf, noModels, tick, writeMark } from "./support.ts";

const FOLDER = "/Supernote/Document/Inkloop";

beforeEach(async () => {
  await makeWorld().env.DB.prepare(`DELETE FROM kv WHERE key LIKE '%cursor%'`).run();
});

async function submitPlan(w: ReturnType<typeof makeWorld>, extra: Record<string, unknown> = {}) {
  const res = await w.fetch("/v1/items", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ markdown: new TextDecoder().decode(E.REVIEW_PLAN_MD), ...extra }),
  });
  const { id } = (await res.json()) as { id: string };
  await w.drain();
  const it = await item(w, id);
  return { id, path: `${FOLDER}/${it.device_filename}.mark` };
}

describe("Done is an edge", () => {
  it("tick Done -> reviewed; more saves with the box still ticked -> nothing; explicit Done -> one more review", async () => {
    const w = makeWorld({ press: "real", buildReview: noModels(), config: { routes: { review: ["hook"], read: [] } } });
    const { id, path } = await submitPlan(w);
    const layout = await layoutOf(id);
    const done = layout.fields.find((f) => f.id === "done-p1")!;
    const body = layout.blocks.find((b) => b.page === 1 && b.text.length > 40)!;

    const save = async (strokes: number) => {
      const c = new InkCanvas();
      tick(c, done.rect_pt);
      for (let i = 0; i < strokes; i++) c.line(200, (body.y0 + 6) * 4.1667 + i * 30, 900, (body.y0 + 6) * 4.1667 + i * 30, 5);
      w.dbx.put(path, writeMark({ 1: c }));
      await w.hook();
      await w.drain();
    };

    await save(1);
    const first = await item(w, id);
    expect(first.status).toBe("reviewed");
    expect(first.deliveries).toHaveLength(1);

    await save(2);
    await save(3);
    let it = await item(w, id);
    expect(it.review_id).toBe(first.review_id);
    expect(it.deliveries).toHaveLength(1);
    expect(w.webhooks).toHaveLength(1);
    const reviews = await w.env.DB.prepare(`SELECT COUNT(*) AS n FROM reviews WHERE item_id = ?1`).bind(id).first<{ n: number }>();
    expect(reviews!.n).toBe(1);
    expect(it.events.filter((e: any) => e.type === "ink.after_review")).toHaveLength(2);

    expect((await w.fetch(`/v1/items/${id}/done`, { method: "POST" })).status).toBe(202);
    await w.drain();
    it = await item(w, id);
    expect(it.status).toBe("reviewed");
    expect(it.review_id).not.toBe(first.review_id);
    expect(it.deliveries).toHaveLength(2);
    expect(w.webhooks).toHaveLength(2);
  });
});

describe("crop batching against the real press", () => {
  it("a review asking for 150 crops gets all of them", async () => {
    const geometry = noModels();
    const many: BuildReview = async (input) => {
      const crops = Array.from({ length: 150 }, (_, i) => ({ name: `bulk-${i}.png`, page: 1, rect_px: { x: (i % 10) * 150, y: Math.floor(i / 10) * 150, w: 600, h: 400 } }));
      await input.makeCrops(crops);
      for (const c of crops) expect((await input.loadCrop(c.name)).byteLength).toBeGreaterThan(0);
      return geometry(input);
    };
    const w = makeWorld({ press: "real", buildReview: many });
    const { id, path } = await submitPlan(w);
    const c = new InkCanvas();
    tick(c, (await layoutOf(id)).fields.find((f) => f.id === "done-p1")!.rect_pt);
    w.dbx.put(path, writeMark({ 1: c }));
    await w.hook();
    await w.drain();
    const it = await item(w, id);
    expect(it.status).toBe("reviewed");
    const listed = await E.ARTIFACTS.list({ prefix: keys.crop(id, it.review_id, "bulk-") });
    expect(listed.objects).toHaveLength(150);
  });
});
