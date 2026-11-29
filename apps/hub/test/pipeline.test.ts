import { keys, PRESS_REJECT_PREFIX, Review } from "@inkloop/core";
import { beforeEach, describe, expect, it } from "vitest";
import { b64, hmacSha256 } from "../src/lib/crypto.ts";
import { STUCK_AFTER_MS } from "../src/pipeline/cron.ts";
import { MAX_ATTEMPTS } from "../src/pipeline/jobs.ts";
import { mark } from "./support/fakes.ts";
import { item, makeWorld, submitMd, WEBHOOK_SECRET, type World } from "./support/harness.ts";

const FOLDER = "/Supernote/Document/Inkloop";
/** What every cron tick enqueues besides recovered work. */
const POLLS = ["device.poll", "source.poll"];

async function events(w: World, id: string): Promise<string[]> {
  return (await item(w, id)).events.map((e: { type: string }) => e.type);
}

beforeEach(async () => {
  // The device cursor is global state; each test starts from a fresh fake Dropbox.
  const { env } = makeWorld();
  await env.DB.prepare(`DELETE FROM kv`).run();
});

describe("happy path (Dropbox transport)", () => {
  it("submit -> rendered -> delivered -> annotating -> done -> reviewed -> webhook sent", async () => {
    const w = makeWorld({ config: { routes: { review: ["hook"], read: [] } } });
    const { id, doc_id } = await submitMd(w, { context: { session: "s1" } });
    expect(w.queue.types()).toEqual(["render"]);

    await w.drain();
    let it = await item(w, id);
    expect(it.status).toBe("delivered");
    expect(it.pages).toBe(1);
    const pdfPath = `${FOLDER}/Cache plan [${doc_id}].pdf`;
    expect(it.device_filename).toBe(`Cache plan [${doc_id}].pdf`);
    expect(new TextDecoder().decode(w.dbx.file(pdfPath))).toContain(doc_id);
    expect(w.dbx.uploads()).toEqual([{ endpoint: "files/upload", path: pdfPath, mode: "add" }]);

    // Ink without Done: annotating, nothing interpreted.
    w.dbx.put(`${pdfPath}.mark`, mark([1]));
    expect((await w.hook()).status).toBe(200);
    await w.drain();
    it = await item(w, id);
    expect(it.status).toBe("annotating");
    expect(w.interpretInputs).toHaveLength(0);

    // The same file seen again (cron rescan) is not downloaded twice.
    await w.cron();
    await w.drain();
    expect(w.dbx.calls.filter((c) => c.endpoint === "files/download")).toHaveLength(1);

    // Done box ticked.
    w.dbx.put(`${pdfPath}.mark`, mark([1], true));
    await w.cron();
    await w.drain();
    it = await item(w, id);
    expect(it.status).toBe("reviewed");
    expect(it.review_id).toMatch(/^rev_/);
    expect(it.deliveries).toEqual([{ sink: "hook", state: "sent", attempts: 1, error: null }]);
    expect(w.interpretInputs[0]!.doneVia).toBe("done_box");
    expect(w.interpretInputs[0]!.item.context).toEqual({ session: "s1" });

    // Review artifacts are stored and served.
    const reviewRes = await w.fetch(`/v1/items/${id}/review`);
    expect(reviewRes.status).toBe(200);
    const review = (await reviewRes.json()) as Review & { links: Record<string, any> };
    expect(Review.parse(review).annotations).toHaveLength(1);
    expect(review.links.crops["a1.png"]).toMatch(/\/files\/reviews\/rev_[0-9a-f]+\/crops\/a1\.png\?exp=\d+&sig=/);
    const md = await w.fetch(`/v1/items/${id}/review?format=md`);
    expect(md.headers.get("content-type")).toContain("text/markdown");
    expect(await md.text()).toContain("1 annotations");

    // A crop link works without a token.
    const crop = await w.fetch(new URL(review.links.crops["a1.png"]).pathname + new URL(review.links.crops["a1.png"]).search, { token: null });
    expect(crop.status).toBe(200);
    expect(crop.headers.get("content-type")).toBe("image/png");

    // The webhook is a signed Standard Webhook.
    expect(w.webhooks).toHaveLength(1);
    const hook = w.webhooks[0]!;
    const wid = hook.headers.get("webhook-id")!;
    const ts = hook.headers.get("webhook-timestamp")!;
    const key = Uint8Array.from(atob(WEBHOOK_SECRET.slice(6)), (c) => c.charCodeAt(0));
    expect(hook.headers.get("webhook-signature")).toBe(`v1,${b64(await hmacSha256(key, `${wid}.${ts}.${hook.body}`))}`);
    const payload = JSON.parse(hook.body);
    expect(payload.data).toMatchObject({ item_id: id, review_id: it.review_id, context: { session: "s1" } });
    expect(payload.data.links.annotated_pdf_url).toContain("sig=");

    // The trail explains everything; the hub never wrote or touched a .mark.
    expect(await events(w, id)).toEqual(
      expect.arrayContaining(["status.received", "status.rendered", "status.delivered", "ink.received", "ink.inspected", "status.annotating", "review.started", "status.done", "review.ready", "status.reviewed", "delivery.sent"]),
    );
    expect(w.dbx.calls.filter((c) => c.endpoint === "files/upload" && c.path?.endsWith(".mark"))).toEqual([]);
    expect(w.queue.dlq).toEqual([]);
  });

  it("empty ink is recorded and changes nothing", async () => {
    const w = makeWorld();
    const { id, doc_id } = await submitMd(w);
    await w.drain();
    w.dbx.put(`${FOLDER}/Cache plan [${doc_id}].pdf.mark`, mark([]));
    await w.cron();
    await w.drain();
    const it = await item(w, id);
    expect(it.status).toBe("delivered");
    expect(it.events.find((e: any) => e.type === "ink.inspected").detail).toContain("no ink");
  });

  it("ignores sidecars that are not inkloop files or belong to unknown doc ids", async () => {
    const w = makeWorld();
    await submitMd(w);
    await w.drain();
    w.dbx.put(`${FOLDER}/Some book.pdf.mark`, mark([1], true));
    w.dbx.put(`${FOLDER}/Other [abcdef].pdf.mark`, mark([1], true));
    await w.cron();
    await w.drain();
    expect(w.dbx.calls.filter((c) => c.endpoint === "files/download")).toEqual([]);
  });

  it("recovers from a cursor reset with a full listing; dedupe keeps it harmless", async () => {
    const w = makeWorld();
    const { id, doc_id } = await submitMd(w);
    await w.drain();
    w.dbx.put(`${FOLDER}/Cache plan [${doc_id}].pdf.mark`, mark([1]));
    await w.cron();
    await w.drain();
    expect((await item(w, id)).status).toBe("annotating");

    w.dbx.resetNextContinue = true;
    await w.cron();
    await w.drain();
    expect(w.dbx.calls.filter((c) => c.endpoint === "files/list_folder").length).toBeGreaterThanOrEqual(2);
    const inks = await w.env.DB.prepare(`SELECT COUNT(*) AS n FROM ink WHERE item_id = ?1`).bind(id).first<{ n: number }>();
    expect(inks!.n).toBe(1);
    expect(w.dbx.calls.filter((c) => c.endpoint === "files/download")).toHaveLength(1);
  });

  it("an existing identical PDF counts as delivered; a different one fails loudly", async () => {
    const w = makeWorld();
    const a = await submitMd(w, { title: "Twin" });
    await w.drain(1); // render only
    const pdf = await w.env.ARTIFACTS.get(keys.pdf(a.id));
    w.dbx.put(`${FOLDER}/Twin [${a.doc_id}].pdf`, new Uint8Array(await pdf!.arrayBuffer()));
    await w.drain();
    expect((await item(w, a.id)).status).toBe("delivered");

    const b = await submitMd(w, { title: "Clash" });
    await w.drain(1);
    w.dbx.put(`${FOLDER}/Clash [${b.doc_id}].pdf`, "%PDF-1.7 someone else's file");
    await w.drain();
    const it = await item(w, b.id);
    expect(it.status).toBe("failed");
    expect(it.error).toMatch(/refusing to overwrite/);
    expect(new TextDecoder().decode(w.dbx.file(`${FOLDER}/Clash [${b.doc_id}].pdf`))).toBe("%PDF-1.7 someone else's file");
  });
});

describe("Done after a review", () => {
  it("later saves with the box still ticked start nothing; an explicit Done starts one more review", async () => {
    const w = makeWorld({ config: { routes: { review: ["hook"], read: [] } } });
    const { id, doc_id } = await submitMd(w);
    await w.drain();
    const path = `${FOLDER}/Cache plan [${doc_id}].pdf.mark`;
    w.dbx.put(path, mark([1], true));
    await w.cron();
    await w.drain();
    const first = await item(w, id);
    expect(first.status).toBe("reviewed");

    // The tablet keeps saving: more ink, box still ticked, every save a new hash.
    for (const pages of [[1, 2], [1, 2, 3]]) {
      w.dbx.put(path, mark(pages, true));
      await w.cron();
      await w.drain();
    }
    let it = await item(w, id);
    expect(it).toMatchObject({ status: "reviewed", review_id: first.review_id });
    expect(it.deliveries).toHaveLength(1);
    expect(w.webhooks).toHaveLength(1);
    expect(it.events.filter((e: any) => e.type === "ink.after_review")).toHaveLength(2);

    // An explicit Done reviews the latest ink and the sinks fire once more.
    expect((await w.fetch(`/v1/items/${id}/done`, { method: "POST" })).status).toBe(202);
    await w.drain();
    it = await item(w, id);
    expect(it.status).toBe("reviewed");
    expect(it.review_id).not.toBe(first.review_id);
    expect(it.deliveries).toHaveLength(2);
    expect(w.webhooks).toHaveLength(2);
    expect(w.interpretInputs.map((i) => i.doneVia)).toEqual(["done_box", "api"]);

    // The plugin's Done button with new ink also counts.
    const device = await w.mint("device");
    const up = await w.fetch(`/v1/device/ink?doc_id=${doc_id}&done=true`, { method: "POST", token: device.token, headers: { "content-type": "application/octet-stream" }, body: mark([1, 2, 3, 4], true) });
    expect(up.status).toBe(202);
    await w.drain();
    expect(w.interpretInputs.map((i) => i.doneVia)).toEqual(["done_box", "api", "plugin"]);
    expect(w.webhooks).toHaveLength(3);
  });
});

describe("plugin transport", () => {
  it("pending -> ack -> ink upload with done=true -> reviewed", async () => {
    const w = makeWorld({ config: { device: { delivery: "plugin" } }, dropbox: false });
    const device = await w.mint("device", "manta");
    const { id, doc_id } = await submitMd(w, { reply_to: ["hook"] });
    await w.drain();
    expect((await item(w, id)).status).toBe("rendered");

    const pending = (await (await w.fetch("/v1/device/pending", { token: device.token })).json()) as any;
    expect(pending.delivery).toBe("plugin");
    const entry = pending.items.find((i: any) => i.id === id);
    expect(entry.filename).toBe(`Cache plan [${doc_id}].pdf`);
    const pdfUrl = new URL(entry.pdf_url);
    const pdf = await w.fetch(pdfUrl.pathname + pdfUrl.search, { token: null });
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");

    const ack = await w.fetch("/v1/device/ack", {
      method: "POST",
      token: device.token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ filename: entry.filename }),
    });
    expect(((await ack.json()) as any).status).toBe("delivered");
    const again = (await (await w.fetch("/v1/device/pending", { token: device.token })).json()) as any;
    expect(again.items.find((i: any) => i.id === id)).toBeUndefined();

    // Ink without done, as a raw body.
    const raw = await w.fetch(`/v1/device/ink?doc_id=${doc_id}`, {
      method: "POST",
      token: device.token,
      headers: { "content-type": "application/octet-stream" },
      body: mark([1]),
    });
    expect(raw.status).toBe(202);
    await w.drain();
    expect((await item(w, id)).status).toBe("annotating");

    // The Done button: multipart with done=true.
    const form = new FormData();
    form.set("done", "true");
    form.set("mark", new File([mark([1])], `Cache plan [${doc_id}].pdf.mark`));
    const up = await w.fetch("/v1/device/ink", { method: "POST", token: device.token, body: form });
    expect(up.status).toBe(202);
    await w.drain();
    const it = await item(w, id);
    expect(it.status).toBe("reviewed");
    expect(w.interpretInputs[0]!.doneVia).toBe("plugin");
    expect(it.deliveries).toEqual([{ sink: "hook", state: "sent", attempts: 1, error: null }]);
  });

  it("a device token cannot read items or other files", async () => {
    const w = makeWorld({ config: { device: { delivery: "plugin" } } });
    const device = await w.mint("device");
    const { id } = await submitMd(w);
    await w.drain();
    expect((await w.fetch(`/v1/items/${id}`, { token: device.token })).status).toBe(403);
    expect((await w.fetch(`/v1/items/${id}/files/doc.pdf`, { token: device.token })).status).toBe(200);
    expect((await w.fetch(`/v1/items/${id}/files/layout.json`, { token: device.token })).status).toBe(404);
  });
});

describe("forced done", () => {
  it("409 without ink, then a review from the latest ink via the API", async () => {
    const w = makeWorld();
    const { id, doc_id } = await submitMd(w);
    await w.drain();
    const none = await w.fetch(`/v1/items/${id}/done`, { method: "POST" });
    expect(none.status).toBe(409);
    expect(((await none.json()) as any).error.code).toBe("no_ink");

    w.dbx.put(`${FOLDER}/Cache plan [${doc_id}].pdf.mark`, mark([1]));
    await w.cron();
    await w.drain();
    const res = await w.fetch(`/v1/items/${id}/done`, { method: "POST" });
    expect(res.status).toBe(202);
    await w.drain();
    expect((await item(w, id)).status).toBe("reviewed");
    expect(w.interpretInputs[0]!.doneVia).toBe("api");

    // Asking again returns the same review.
    const again = await w.fetch(`/v1/items/${id}/done`, { method: "POST" });
    expect(again.status).toBe(200);
    expect(((await again.json()) as any).review_id).toBe((await item(w, id)).review_id);
  });

  it("forcing Done while the ink is still uninspected finishes after inspection", async () => {
    const w = makeWorld();
    const { id, doc_id } = await submitMd(w);
    await w.drain();
    w.dbx.put(`${FOLDER}/Cache plan [${doc_id}].pdf.mark`, mark([1]));
    await w.cron();
    await w.drain(1); // device.poll only: ink stored, inspection queued
    expect(w.queue.types()).toContain("ink.observed");
    expect(((await (await w.fetch(`/v1/items/${id}/done`, { method: "POST" })).json()) as any).state).toBe("pending");
    await w.drain();
    expect((await item(w, id)).status).toBe("reviewed");
    expect(w.interpretInputs).toHaveLength(1);
  });
});

describe("retries and the dead-letter queue", () => {
  it("transient press errors retry with backoff and then succeed", async () => {
    const w = makeWorld();
    w.press.typesetErrors.push(new Error("press overloaded"), new Error("press overloaded"));
    const { id } = await submitMd(w);
    await w.drain();
    expect((await item(w, id)).status).toBe("delivered");
    expect(w.queue.retries.map((r) => [r.type, r.attempts, r.delaySeconds])).toEqual([
      ["render", 1, 15],
      ["render", 2, 30],
    ]);
    expect((await events(w, id)).filter((e) => e === "render.retry")).toHaveLength(2);
  });

  it("after the retry budget the item is failed and the message lands in the DLQ", async () => {
    const w = makeWorld();
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) w.press.typesetErrors.push(new Error("press down"));
    const { id } = await submitMd(w);
    await w.drain();
    const it = await item(w, id);
    expect(it.status).toBe("failed");
    expect(it.error).toMatch(/gave up after 6 attempts: press down/);
    expect(w.queue.dlq.map((m) => m.body)).toEqual([{ type: "render", itemId: id }]);
    expect(w.press.calls.filter((c) => c.startsWith("typeset"))).toHaveLength(MAX_ATTEMPTS);
  });

  it("press rejections are permanent: failed at once, no retry, no DLQ", async () => {
    const w = makeWorld();
    w.press.typesetErrors.push(new Error(`${PRESS_REJECT_PREFIX}unsupported PDF encryption`));
    const { id } = await submitMd(w);
    await w.drain();
    const it = await item(w, id);
    expect(it.status).toBe("failed");
    expect(it.error).toContain("unsupported PDF encryption");
    expect(w.queue.retries).toEqual([]);
    expect(w.queue.dlq).toEqual([]);
  });

  it("a webhook answering 500 is retried; a 400 fails the delivery without touching the item", async () => {
    const w = makeWorld({ config: { routes: { review: ["hook"], read: [] } } });
    w.webhookStatuses.push(503);
    const a = await submitMd(w);
    await w.drain();
    w.dbx.put(`${FOLDER}/Cache plan [${a.doc_id}].pdf.mark`, mark([1], true));
    await w.cron();
    await w.drain();
    let it = await item(w, a.id);
    expect(it.deliveries).toEqual([{ sink: "hook", state: "sent", attempts: 2, error: null }]);
    expect(w.webhooks.map((h) => h.headers.get("webhook-id"))).toEqual([w.webhooks[0]!.headers.get("webhook-id"), w.webhooks[0]!.headers.get("webhook-id")]);

    w.webhookStatuses.push(400);
    const b = await submitMd(w, { title: "Second" });
    await w.drain();
    w.dbx.put(`${FOLDER}/Second [${b.doc_id}].pdf.mark`, mark([1], true));
    await w.cron();
    await w.drain();
    it = await item(w, b.id);
    expect(it.status).toBe("reviewed");
    expect(it.deliveries).toEqual([{ sink: "hook", state: "failed", attempts: 1, error: "webhook answered HTTP 400" }]);
  });

  it("malformed messages are dropped", async () => {
    const w = makeWorld();
    await w.queue.send({ type: "nonsense" } as never);
    await w.drain();
    expect(w.queue.retries).toEqual([]);
  });
});

describe("cron", () => {
  it("re-enqueues an item whose render message was lost, once per threshold", async () => {
    const w = makeWorld();
    const { id } = await submitMd(w);
    w.queue.pending.length = 0; // the message is lost

    await w.cron();
    expect(w.queue.types()).toEqual(POLLS);
    w.queue.pending.length = 0;

    w.clock.t += STUCK_AFTER_MS.received + 1;
    await w.cron();
    expect(w.queue.types()).toEqual(["render", ...POLLS]);
    await w.drain();
    expect((await item(w, id)).status).toBe("delivered");
    expect(await events(w, id)).toContain("cron.requeue");

    // Nothing stuck any more.
    w.clock.t += STUCK_AFTER_MS.received + 1;
    await w.cron();
    expect(w.queue.types()).toEqual(POLLS);
  });

  it("re-enqueues lost interpret and sink messages", async () => {
    const w = makeWorld({ config: { routes: { review: ["hook"], read: [] } } });
    const { id, doc_id } = await submitMd(w);
    await w.drain();
    w.dbx.put(`${FOLDER}/Cache plan [${doc_id}].pdf.mark`, mark([1], true));
    await w.cron();
    // Process until interpret is queued, then lose it.
    while (w.queue.pending.length && !w.queue.types().includes("interpret")) await w.drain(1);
    w.queue.pending.length = 0;
    expect((await item(w, id)).status).toBe("done");

    w.clock.t += STUCK_AFTER_MS.review + 1;
    await w.cron();
    expect(w.queue.types()).toContain("interpret");
    await w.drain(1);
    w.queue.pending = w.queue.pending.filter((m) => m.body.type !== "sink"); // lose the sink message too
    expect((await item(w, id)).deliveries).toEqual([{ sink: "hook", state: "pending", attempts: 0, error: null }]);

    w.clock.t += STUCK_AFTER_MS.delivery + 1;
    await w.cron();
    await w.drain();
    expect((await item(w, id)).deliveries).toEqual([{ sink: "hook", state: "sent", attempts: 1, error: null }]);
  });

  it("cancelled items are left alone", async () => {
    const w = makeWorld();
    const { id } = await submitMd(w);
    w.queue.pending.length = 0;
    expect((await w.fetch(`/v1/items/${id}/cancel`, { method: "POST" })).status).toBe(200);
    w.clock.t += STUCK_AFTER_MS.received + 1;
    await w.cron();
    expect(w.queue.types()).toEqual(POLLS);
    expect((await w.fetch(`/v1/items/${id}/cancel`, { method: "POST" })).status).toBe(200);
  });
});
