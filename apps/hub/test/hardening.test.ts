// Findings of the independent review (pass 4): leases, stale reviews,
// cancellation, repo allowlists, email sender binding, memory and give-up rules.
import { createExecutionContext, createMessageBatch, waitOnExecutionContext } from "cloudflare:test";
import { MAX_CROP_PIXELS_PER_CALL, MAX_CROPS_PER_CALL, type CropRequest } from "@inkloop/core";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_JSON_PDF_BYTES } from "../src/api/items.ts";
import { base64ToBytes, b64 } from "../src/lib/crypto.ts";
import { cropBatches } from "../src/pipeline/crops.ts";
import { MAX_REQUEUES, STUCK_AFTER_MS } from "../src/pipeline/cron.ts";
import { interpret } from "../src/pipeline/interpret.ts";
import { deliverToSink } from "../src/pipeline/sink.ts";
import { fakeBuildReview, mark } from "./support/fakes.ts";
import { ADMIN, item, makeWorld, submitMd, type World } from "./support/harness.ts";

const FOLDER = "/Supernote/Document/Inkloop";

beforeEach(async () => {
  await makeWorld().env.DB.prepare(`DELETE FROM kv WHERE key LIKE '%cursor%'`).run();
});

/** Submit, tick Done, run to `reviewed`. */
async function reviewed(w: World, body: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const { id, doc_id } = await submitMd(w, body);
  await w.drain();
  w.dbx.put(`${FOLDER}/Cache plan [${doc_id}].pdf.mark`, mark([1], true));
  await w.cron();
  await w.drain();
  return { id, doc_id, ...(await item(w, id)) };
}

async function deliveryOf(w: World, itemId: string) {
  return (await w.env.DB.prepare(`SELECT * FROM deliveries WHERE item_id = ?1 ORDER BY created_at`).bind(itemId).all<Record<string, any>>()).results;
}

describe("2. one consumer per delivery and per review", () => {
  it("two concurrent runs of one delivery post once", async () => {
    const w = makeWorld({ config: { routes: { review: ["hook"], read: [] } } });
    const it0 = await reviewed(w);
    const [d] = await deliveryOf(w, it0.id);
    await w.env.DB.prepare(`UPDATE deliveries SET state = 'pending' WHERE id = ?1`).bind(d!.id).run();
    const before = w.webhooks.length;
    await Promise.all([deliverToSink(w.hub(), d!.id), deliverToSink(w.hub(), d!.id)]);
    expect(w.webhooks.length - before).toBe(1);
  });

  it("the cron leaves deliveries alone while they wait out Retry-After or hold a lease", async () => {
    const w = makeWorld({ config: { routes: { review: ["hook"], read: [] } } });
    const it0 = await reviewed(w);
    const [d] = await deliveryOf(w, it0.id);
    const old = w.clock.t - STUCK_AFTER_MS.delivery - 60_000;
    const cronSinkJobs = async () => {
      w.queue.pending.length = 0;
      await w.cron();
      return w.queue.types().filter((t) => t === "sink").length;
    };
    // Waiting out a 1-hour Retry-After.
    await w.env.DB.prepare(`UPDATE deliveries SET state = 'pending', updated_at = ?1, next_attempt_at = ?2 WHERE id = ?3`).bind(old, w.clock.t + 3_600_000, d!.id).run();
    expect(await cronSinkJobs()).toBe(0);
    // Held by a live lease.
    await w.env.DB.prepare(`UPDATE deliveries SET next_attempt_at = NULL, lease_until = ?1 WHERE id = ?2`).bind(w.clock.t + 60_000, d!.id).run();
    expect(await cronSinkJobs()).toBe(0);
    // Neither: stuck, re-enqueued.
    await w.env.DB.prepare(`UPDATE deliveries SET lease_until = NULL WHERE id = ?1`).bind(d!.id).run();
    expect(await cronSinkJobs()).toBe(1);
  });

  it("a review is built once even when two interpret runs race, and the cron skips a leased review", async () => {
    const w = makeWorld();
    const { id, doc_id } = await submitMd(w);
    await w.drain();
    w.dbx.put(`${FOLDER}/Cache plan [${doc_id}].pdf.mark`, mark([1], true));
    await w.cron();
    while (w.queue.pending.length && !w.queue.types().includes("interpret")) await w.drain(1);
    const job = w.queue.pending.find((m) => m.body.type === "interpret")!.body as { itemId: string; reviewId: string };
    w.queue.pending.length = 0;
    await Promise.all([interpret(w.hub(), job.itemId, job.reviewId), interpret(w.hub(), job.itemId, job.reviewId)]);
    expect(w.interpretInputs).toHaveLength(1);
    expect((await item(w, id)).status).toBe("reviewed");

    // A pending review whose builder still holds the lease is not re-enqueued.
    await w.env.DB.prepare(`UPDATE reviews SET state = 'pending', lease_until = ?1, updated_at = ?2 WHERE id = ?3`)
      .bind(w.clock.t + 600_000, w.clock.t - STUCK_AFTER_MS.review - 1, job.reviewId)
      .run();
    await w.cron();
    expect(w.queue.types()).not.toContain("interpret");
  });
});

describe("3. GitHub sinks only write to allowed repos", () => {
  const gh = (allowed?: string[]) => ({
    config: { sinks: { gh: { type: "github_pr_comment", ...(allowed ? { allowed_repos: allowed } : {}) } } },
    env: { GITHUB_TOKEN: "ghp_test" },
  });

  it("a repo outside allowed_repos is a permanent failure; owner/* matches", async () => {
    const w = makeWorld(gh(["acme/*"]));
    w.hosts.set("api.github.com", () => new Response("no", { status: 500 }));
    const it0 = await reviewed(w, { reply_to: ["gh"], context: { repo: "victim/secrets", pr: 1 } });
    expect(it0.deliveries[0]).toMatchObject({ state: "failed", attempts: 1, error: "repository victim/secrets is not in this sink's allowed_repos" });
    expect(w.http.filter((c) => c.url.includes("github"))).toEqual([]);
  });

  it("without allowed_repos the sink is unusable: rejected at submit, flagged in /healthz", async () => {
    const w = makeWorld(gh());
    const res = await w.fetch("/v1/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ markdown: "# x", reply_to: ["gh"] }) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatchObject({ code: "sink_unusable", message: expect.stringContaining("allowed_repos is empty") });
    const h = (await (await w.fetch("/healthz", { token: ADMIN })).json()) as any;
    expect(h.config.sinks.gh).toMatchObject({ type: "github_pr_comment", usable: false });
  });
});

describe("4. email From must be one address in the DMARC-passing domain", () => {
  const AR = (from: string) => `Authentication-Results: mx.cloudflare.net; dkim=pass; spf=pass; dmarc=pass header.from=${from}`;
  function raw(headers: string[]): string {
    return [...headers, "To: in@inkloop.nicholascharriere.com", "Subject: hi", `Message-ID: <${Math.random()}@x>`, "Content-Type: text/plain", "", "Body."].join("\r\n");
  }
  async function send(w: World, r: string): Promise<string[]> {
    const bytes = new TextEncoder().encode(r);
    const rejects: string[] = [];
    const msg = { to: "in@inkloop.nicholascharriere.com", raw: new Response(bytes).body!, rawSize: bytes.byteLength, setReject: (x: string) => rejects.push(x) };
    const ctx = createExecutionContext();
    await w.worker.email!(msg as unknown as ForwardableEmailMessage, w.env, ctx);
    await waitOnExecutionContext(ctx);
    return rejects;
  }

  it("rejects spoofing shapes and accepts the honest one", async () => {
    const w = makeWorld({ config: { email: { allow_from: ["nick@example.com"] } } });
    expect(await send(w, raw([AR("evil.com"), "From: nick@example.com", "From: eve@evil.com"]))).toEqual(["exactly one From address is required"]);
    expect(await send(w, raw([AR("example.com"), "From: nick@example.com, eve@evil.com"]))).toEqual(["exactly one From address is required"]);
    expect(await send(w, raw([AR("evil.com"), 'From: "nick@example.com" <eve@evil.com>']))).toEqual(["sender not allowed"]);
    expect(await send(w, raw([AR("evil.com"), "From: nick@example.com"]))).toEqual(["DMARC passed for a different domain than From"]);
    expect(await send(w, raw([AR("mail.example.com"), "From: nick@example.com"]))).toEqual(["DMARC passed for a different domain than From"]);
    expect(await send(w, raw(["Authentication-Results: mx.cloudflare.net; dmarc=pass", "From: nick@example.com"]))).toEqual(["sender not authenticated (DMARC)"]);
    expect(await send(w, raw([AR("EXAMPLE.com"), "From: Nick <Nick@Example.com>"]))).toEqual([]);
  });
});

describe("5. a stale review finishing last does not become current", () => {
  it("the newer review stays current and the stale one delivers nothing", async () => {
    const w = makeWorld({ config: { routes: { review: ["hook"], read: [] } } });
    const { id, doc_id } = await submitMd(w);
    await w.drain();
    w.dbx.put(`${FOLDER}/Cache plan [${doc_id}].pdf.mark`, mark([1], true));
    await w.cron();
    while (w.queue.pending.length && !w.queue.types().includes("interpret")) await w.drain(1);
    const stale = w.queue.pending.splice(w.queue.pending.findIndex((m) => m.body.type === "interpret"), 1)[0]!;

    // An explicit Done with newer ink starts a second review, which finishes first.
    const device = await w.mint("device");
    await w.fetch(`/v1/device/ink?doc_id=${doc_id}&done=true`, { method: "POST", token: device.token, headers: { "content-type": "application/octet-stream" }, body: mark([1, 2], true) });
    await w.drain();
    const current = (await item(w, id)).review_id;
    expect(current).not.toBeNull();

    w.queue.pending.push(stale);
    await w.drain();
    const it = await item(w, id);
    expect(it.review_id).toBe(current);
    expect(it.events.map((e: any) => e.type)).toContain("review.superseded");
    expect(it.deliveries).toHaveLength(1);
    expect(w.webhooks).toHaveLength(1);
  });
});

describe("6. memory and endless retries", () => {
  it("pdf_base64 is capped at 5 MB with a pointer to multipart", async () => {
    const w = makeWorld();
    const big = new Uint8Array(MAX_JSON_PDF_BYTES + 1);
    big.set(new TextEncoder().encode("%PDF-1.7"));
    const res = await w.fetch("/v1/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pdf_base64: b64(big) }) });
    expect(res.status).toBe(413);
    expect(((await res.json()) as any).error.message).toMatch(/multipart/);
  });

  it("base64 decodes in one pass, tolerating whitespace and rejecting garbage", () => {
    const bytes = crypto.getRandomValues(new Uint8Array(1000));
    const text = b64(bytes).replace(/.{60}/g, "$&\r\n");
    expect(base64ToBytes(text)).toEqual(bytes);
    expect(base64ToBytes("QUJD")).toEqual(new TextEncoder().encode("ABC"));
    expect(base64ToBytes("QUI")).toEqual(new TextEncoder().encode("AB"));
    for (const bad of ["@@@", "QUJD=QUJD", "Q", "QUJD===="]) expect(base64ToBytes(bad), bad).toBeNull();
  });

  it("PDF-carrying jobs in one batch run one at a time", async () => {
    const w = makeWorld({ config: { sinks: { a: { type: "webhook", url: "https://hooks.test/a" }, b: { type: "webhook", url: "https://hooks.test/b" } } } });
    let inFlight = 0;
    let peak = 0;
    w.hosts.set("slow.test", async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 20));
      inFlight--;
      return new Response("ok");
    });
    w.env.INKLOOP_CONFIG = JSON.stringify({
      public_base_url: "https://hub.test",
      sinks: { a: { type: "webhook", url: "https://slow.test/a" }, b: { type: "webhook", url: "https://slow.test/b" } },
    });
    const { id, doc_id } = await submitMd(w, { reply_to: ["a", "b"] });
    await w.drain();
    w.dbx.put(`${FOLDER}/Cache plan [${doc_id}].pdf.mark`, mark([1], true));
    await w.cron();
    while (w.queue.pending.length && w.queue.types().filter((t) => t === "sink").length < 2) await w.drain(1);
    const sinkJobs = w.queue.pending.filter((m) => m.body.type === "sink");
    w.queue.pending.length = 0;
    const batch = createMessageBatch("inkloop-jobs", sinkJobs.map((m) => ({ id: m.id, timestamp: w.clock.t, attempts: 1, body: m.body })));
    const ctx = createExecutionContext();
    await w.worker.queue!(batch as never, w.env, ctx);
    await waitOnExecutionContext(ctx);
    expect((await item(w, id)).deliveries.map((d: any) => d.state)).toEqual(["sent", "sent"]);
    expect(peak).toBe(1);
  });

  it(`an item whose step keeps dying is failed after ${MAX_REQUEUES} cron re-enqueues`, async () => {
    const w = makeWorld();
    const { id } = await submitMd(w);
    // The render handler "dies" every time: its messages simply vanish.
    for (let i = 0; i <= MAX_REQUEUES; i++) {
      w.queue.pending.length = 0;
      w.clock.t += STUCK_AFTER_MS.received + 1;
      await w.cron();
    }
    const it = await item(w, id);
    expect(it.status).toBe("failed");
    expect(it.error).toMatch(/re-enqueued 3 times without finishing/);
    expect(it.events.filter((e: any) => e.type === "cron.requeue")).toHaveLength(MAX_REQUEUES);
  });
});

describe("7. cancelling during interpretation", () => {
  it("delivers nothing", async () => {
    const holder: { w?: World } = {};
    const cancelling = fakeBuildReview();
    const w = makeWorld({
      config: { routes: { review: ["hook"], read: [] } },
      buildReview: async (input) => {
        await holder.w!.env.DB.prepare(`UPDATE items SET status = 'cancelled' WHERE id = ?1`).bind(input.item.id).run();
        return cancelling(input);
      },
    });
    holder.w = w;
    const it0 = await reviewed(w);
    expect(it0.status).toBe("cancelled");
    expect(it0.deliveries).toEqual([]);
    expect(w.webhooks).toEqual([]);
  });

  it("a delivery already queued for a cancelled item is failed, not sent", async () => {
    const w = makeWorld({ config: { routes: { review: ["hook"], read: [] } } });
    const it0 = await reviewed(w);
    const [d] = await deliveryOf(w, it0.id);
    await w.env.DB.prepare(`UPDATE deliveries SET state = 'pending' WHERE id = ?1`).bind(d!.id).run();
    await w.env.DB.prepare(`UPDATE items SET status = 'cancelled' WHERE id = ?1`).bind(it0.id).run();
    await w.queue.send({ type: "sink", deliveryId: d!.id });
    await w.drain();
    expect((await deliveryOf(w, it0.id))[0]).toMatchObject({ state: "failed", error: "the item was cancelled" });
    expect(w.webhooks).toHaveLength(1);
  });
});

describe("10. crop batching", () => {
  it("150 crop requests become calls press accepts", () => {
    const crops: CropRequest[] = Array.from({ length: 150 }, (_, i) => ({ name: `c${i}.png`, page: 1 + (i % 10), rect_px: { x: 0, y: 0, w: 1200, h: 800 } }));
    const batches = cropBatches(crops);
    expect(batches.flat()).toEqual(crops);
    for (const b of batches) {
      expect(b.length).toBeLessThanOrEqual(MAX_CROPS_PER_CALL);
      expect(b.reduce((n, c) => n + c.rect_px.w * c.rect_px.h, 0)).toBeLessThanOrEqual(MAX_CROP_PIXELS_PER_CALL);
    }
    // Small crops are limited by count, large ones by area; off-page parts are not counted.
    expect(cropBatches(crops.map((c) => ({ ...c, rect_px: { x: 0, y: 0, w: 10, h: 10 } }))).map((b) => b.length)).toEqual([64, 64, 22]);
    expect(cropBatches([{ name: "edge.png", page: 1, rect_px: { x: 1900, y: 2500, w: 5000, h: 5000 } }])).toHaveLength(1);
  });
});
