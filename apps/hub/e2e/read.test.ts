// Scenarios b, c and d: the read profile over the plugin transport, the URL and
// email sources, and the sidecars a real device produces besides finished ones.
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { keys, Review } from "@inkloop/core";
import { beforeEach, describe, expect, it } from "vitest";
import { b64 } from "../src/lib/crypto.ts";
import { fakeNotion } from "../test/support/fake-notion.ts";
import { item, makeWorld, type World } from "../test/support/harness.ts";
import { E, fakeModels, InkCanvas, layoutOf, noModels, writeMark } from "./support.ts";

const FOLDER = "/Supernote/Document/Inkloop";

beforeEach(async () => {
  await makeWorld().env.DB.prepare(`DELETE FROM kv WHERE key LIKE '%cursor%'`).run();
});

const pdfBase64 = () => b64(new Uint8Array(E.SAMPLE_PDF));

async function json(res: Response): Promise<any> {
  return res.json();
}

/** The plugin's side of the loop: list, download by signed URL, ack, upload ink with Done. */
async function viaPlugin(w: World, id: string, mark: Uint8Array): Promise<void> {
  const device = await w.mint("device", "manta");
  const pending = await json(await w.fetch("/v1/device/pending", { token: device.token }));
  const entry = pending.items.find((i: any) => i.id === id);
  const url = new URL(entry.pdf_url);
  const pdf = await w.fetch(url.pathname + url.search, { token: null });
  expect(pdf.status).toBe(200);
  expect(new Uint8Array(await pdf.arrayBuffer())).toEqual(new Uint8Array(await (await E.ARTIFACTS.get(keys.pdf(id)))!.arrayBuffer()));
  const ack = await w.fetch("/v1/device/ack", { method: "POST", token: device.token, headers: { "content-type": "application/json" }, body: JSON.stringify({ filename: entry.filename }) });
  expect((await json(ack)).status).toBe("delivered");
  const form = new FormData();
  form.set("done", "true");
  form.set("mark", new File([mark as Uint8Array<ArrayBuffer>], `${entry.filename}.mark`));
  expect((await w.fetch("/v1/device/ink", { method: "POST", token: device.token, body: form })).status).toBe(202);
  await w.drain();
}

/** Margin scribbles beside the first placed page: ink a reader would leave on a PDF. */
function marginNotes(): Uint8Array {
  const c = new InkCanvas();
  c.scribbleText(1560, 600, 3);
  c.line(200, 900, 1300, 900, 6);
  return writeMark({ 1: c });
}

describe("b. read profile, plugin transport, PDF source", () => {
  it("Notion gets the page and the PDF upload", async () => {
    const w = makeWorld({
      press: "real",
      buildReview: fakeModels().buildReview,
      config: { device: { delivery: "plugin" }, sinks: { notion: { type: "notion", parent_page_id: "0123456789abcdef0123456789abcdef" } } },
      env: { NOTION_TOKEN: "ntn_test", ANTHROPIC_API_KEY: "x" },
    });
    const notion = fakeNotion(w);
    const { id } = await json(
      await w.fetch("/v1/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pdf_base64: pdfBase64(), title: "Sample paper", profile: "read" }) }),
    );
    await w.drain();
    expect((await item(w, id)).status).toBe("rendered");
    expect((await layoutOf(id)).blocks.every((b) => b.type === "page")).toBe(true);

    await viaPlugin(w, id, marginNotes());
    const it = await item(w, id);
    expect(it.status).toBe("reviewed");
    expect(it.deliveries).toEqual([{ sink: "notion", state: "sent", attempts: 1, error: null }]);
    const paths = w.http.filter((c) => c.url.startsWith("https://api.notion.com")).map((c) => `${c.method} ${new URL(c.url).pathname.replace(/\/[\w-]+\/send$/, "/:id/send")}`);
    expect(paths).toEqual(["POST /v1/file_uploads", "POST /v1/file_uploads/:id/send", "POST /v1/pages"]);
    const [page] = [...notion.pages.values()];
    expect(page!.title).toBe("Sample paper");
    expect(page!.children.at(-1).type).toBe("pdf");
    const review = Review.parse(await json(await w.fetch(`/v1/items/${id}/review`)));
    expect(review.done_via).toBe("plugin");
    expect(review.annotations.length + review.unclassified.length).toBeGreaterThan(0);
  });

  it("with only Dropbox, the dropbox_folder sink writes the four files", async () => {
    const w = makeWorld({ press: "real", buildReview: noModels(), config: { device: { delivery: "plugin" } } });
    const { id, doc_id } = await json(
      await w.fetch("/v1/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pdf_base64: pdfBase64(), title: "Sample paper", profile: "read" }) }),
    );
    await w.drain();
    await viaPlugin(w, id, marginNotes());
    const it = await item(w, id);
    expect(it.deliveries).toEqual([{ sink: "dropbox_folder", state: "sent", attempts: 1, error: null }]);
    const dir = `/Inkloop/outbox/Sample paper [${doc_id}]`;
    for (const f of ["review.json", "summary.md", "notes.md", "annotated.pdf"]) expect(w.dbx.file(`${dir}/${f}`)?.byteLength, f).toBeGreaterThan(0);
    expect(new TextDecoder().decode(w.dbx.file(`${dir}/annotated.pdf`)!.subarray(0, 5))).toBe("%PDF-");
  });
});

describe("c. HTML from the URL source and from email", () => {
  it("a fetched article is typeset with the article's own title", async () => {
    const w = makeWorld({ press: "real" });
    w.hosts.set("fieldnotes.test", () => new Response(E.ARTICLE_HTML, { headers: { "content-type": "text/html; charset=utf-8" } }));
    const { id } = await json(
      await w.fetch("/v1/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: "https://fieldnotes.test/quiet-case?utm_source=rss" }) }),
    );
    await w.drain();
    expect(await item(w, id)).toMatchObject({ status: "delivered", title: "The quiet case for paper", source_label: "fieldnotes.test/quiet-case", profile: "read" });
  });

  it("a forwarded email is typeset with its subject as the title", async () => {
    const w = makeWorld({ press: "real", config: { email: { allow_from: ["nicholas@example.com"] } } });
    const html = new TextDecoder().decode(E.ARTICLE_HTML);
    const raw = [
      "Received: from mail.example.com by mx.cloudflare.net",
      "Authentication-Results: mx.cloudflare.net; dkim=pass header.d=example.com header.s=s1; spf=pass smtp.mailfrom=example.com; dmarc=pass header.from=example.com",
      'From: "Nicholas" <nicholas@example.com>',
      "To: in@inkloop.nicholascharriere.com",
      "Subject: Fwd: The quiet case for paper",
      "Date: Tue, 1 Jan 2030 09:00:00 +0000",
      "Message-ID: <e2e-1@example.com>",
      "MIME-Version: 1.0",
      'Content-Type: multipart/alternative; boundary="alt"',
      "",
      "--alt",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Reading on paper is slower, and that is the point.",
      "--alt",
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      b64(new TextEncoder().encode(html)).replace(/.{76}/g, "$&\r\n"),
      "--alt--",
      "",
    ].join("\r\n");
    const bytes = new TextEncoder().encode(raw);
    const rejects: string[] = [];
    const msg = {
      from: "bounce@example.com",
      to: "in@inkloop.nicholascharriere.com",
      headers: new Headers(),
      raw: new Response(bytes).body!,
      rawSize: bytes.byteLength,
      setReject: (r: string) => rejects.push(r),
    } as unknown as ForwardableEmailMessage;
    const ctx = createExecutionContext();
    await w.worker.email!(msg, w.env, ctx);
    await waitOnExecutionContext(ctx);
    expect(rejects).toEqual([]);
    const row = await w.env.DB.prepare(`SELECT id FROM items WHERE source = 'email' AND created_at >= ?1`).bind(w.clock.t).first<{ id: string }>();
    await w.drain();
    expect(await item(w, row!.id)).toMatchObject({ status: "delivered", title: "The quiet case for paper", kind: "email", source_label: "email from nicholas@example.com" });
  });
});

describe("d. what devices really write", () => {
  async function delivered(w: World): Promise<{ id: string; path: string }> {
    const { id } = await json(
      await w.fetch("/v1/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ markdown: new TextDecoder().decode(E.REVIEW_PLAN_MD) }) }),
    );
    await w.drain();
    const it = await item(w, id);
    expect(it.status).toBe("delivered");
    return { id, path: `${FOLDER}/${it.device_filename}.mark` };
  }

  it("an empty sidecar changes nothing; a corrupt one is a failed observation, not a failed item", async () => {
    const w = makeWorld({ press: "real" });
    const { id, path } = await delivered(w);
    w.dbx.put(path, new Uint8Array(0));
    await w.hook();
    await w.drain();
    let it = await item(w, id);
    expect(it.status).toBe("delivered");
    expect(it.events.find((e: any) => e.type === "ink.inspected").detail).toContain("no ink");

    w.dbx.put(path, new TextEncoder().encode("not a supernote file"));
    await w.hook();
    await w.drain();
    it = await item(w, id);
    expect(it.status).toBe("delivered");
    expect(it.error).toBeNull();
    // Press refuses it as input (no retries), and the hub records that on the ink, not the item.
    expect(it.events.find((e: any) => e.type === "ink.failed").detail).toMatch(/press-reject: mark /);
    expect(w.queue.retries.filter((r) => r.type === "ink.observed")).toEqual([]);
    expect(w.queue.dlq).toEqual([]);
  });

  it("POST /done on an opened-but-unmarked document gives an empty review", async () => {
    const w = makeWorld({ press: "real", buildReview: noModels() });
    const { id, path } = await delivered(w);
    w.dbx.put(path, new Uint8Array(0));
    await w.hook();
    await w.drain();
    expect((await w.fetch(`/v1/items/${id}/done`, { method: "POST" })).status).toBe(202);
    await w.drain();
    const it = await item(w, id);
    expect(it.status).toBe("reviewed");
    const review = Review.parse(await json(await w.fetch(`/v1/items/${id}/review`)));
    expect(review).toMatchObject({ done_via: "api", annotations: [], unclassified: [] });
    // Nothing was ticked, and the two tasks the plan printed as done are still reported done.
    expect(review.fields.filter((f) => f.state === "marked")).toEqual([]);
    const printedDone = (await layoutOf(id)).fields.filter((f) => f.prechecked).map((f) => f.id);
    expect(printedDone).toHaveLength(2);
    expect(review.fields.filter((f) => f.prechecked).map((f) => f.field_id)).toEqual(printedDone);
    expect(await (await w.fetch(`/v1/items/${id}/review?format=md`)).text()).toContain("printed checked");
  });

  it("POST /done with unticked ink builds a review from geometry alone", async () => {
    const w = makeWorld({ press: "real", buildReview: noModels() });
    const { id, path } = await delivered(w);
    const layout = await layoutOf(id);
    const context = layout.blocks.find((b) => b.text.startsWith("The Manta writes"))!;
    const c = new InkCanvas();
    c.line(60 * 4.1667, (context.y0 + 14) * 4.1667, 200 * 4.1667, (context.y0 + 14) * 4.1667, 6);
    w.dbx.put(path, writeMark({ [context.page]: c }));
    await w.hook();
    await w.drain();
    expect((await item(w, id)).status).toBe("annotating");

    expect((await w.fetch(`/v1/items/${id}/done`, { method: "POST" })).status).toBe(202);
    await w.drain();
    expect((await item(w, id)).status).toBe("reviewed");
    const review = Review.parse(await json(await w.fetch(`/v1/items/${id}/review`)));
    expect(review).toMatchObject({ done_via: "api", generator: { mode: "none", models: [] } });
    expect(review.annotations[0]).toMatchObject({ source: "geometry", target: { block_id: context.id } });
  });
});
