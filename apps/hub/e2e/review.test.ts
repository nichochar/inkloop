// Scenario a: a review-profile plan with a task list and an answer box, over
// the Dropbox transport, through the real press and the real review builder.
import { keys, LayoutMap, Review } from "@inkloop/core";
import { beforeEach, describe, expect, it } from "vitest";
import { b64, hmacSha256 } from "../src/lib/crypto.ts";
import { item, makeWorld, WEBHOOK_SECRET, type World } from "../test/support/harness.ts";
import { ANSWER_TEXT, circleWithNote, E, fakeModels, InkCanvas, layoutOf, NOTE_TEXT, scribbleIn, tick, writeMark } from "./support.ts";

const FOLDER = "/Supernote/Document/Inkloop";

beforeEach(async () => {
  await makeWorld().env.DB.prepare(`DELETE FROM kv WHERE key LIKE '%cursor%'`).run();
});

async function fetchOk(w: World, url: string, token: string | null = null): Promise<Response> {
  const u = new URL(url);
  const res = await w.fetch(u.pathname + u.search, { token });
  expect(res.status, url).toBe(200);
  return res;
}

describe("review profile, Dropbox transport, real press", () => {
  it("submit -> rendered -> delivered -> annotating -> reviewed, with fields, an annotation and a signed webhook", async () => {
    const models = fakeModels({ quote: "Manta" });
    const w = makeWorld({ press: "real", buildReview: models.buildReview, env: { ANTHROPIC_API_KEY: "x", GEMINI_API_KEY: "y" } });
    const md = new TextDecoder().decode(E.REVIEW_PLAN_MD);
    const res = await w.fetch("/v1/items", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ markdown: md, kind: "plan", reply_to: ["hook"], context: { session: "e2e" } }),
    });
    expect(res.status).toBe(202);
    const { id, doc_id } = (await res.json()) as { id: string; doc_id: string };

    // Rendered and delivered: real PDF, page images, layout; the PDF lands in the device folder.
    await w.drain();
    let it = await item(w, id);
    expect(it).toMatchObject({ status: "delivered", title: "Debounce and idempotency for the .mark watcher" });
    const layout = await layoutOf(id);
    expect(it.pages).toBe(layout.pages);
    const pdf = new Uint8Array(await (await E.ARTIFACTS.get(keys.pdf(id)))!.arrayBuffer());
    expect(new TextDecoder().decode(pdf.subarray(0, 5))).toBe("%PDF-");
    for (let p = 1; p <= layout.pages; p++) expect(await E.ARTIFACTS.head(keys.pagePng(id, p)), `page ${p}`).not.toBeNull();
    const pdfPath = `${FOLDER}/${it.device_filename}`;
    expect(it.device_filename).toBe(`Debounce and idempotency for the .mark watcher [${doc_id}].pdf`);
    expect(w.dbx.file(pdfPath)).toEqual(pdf);

    const field = (pred: (f: LayoutMap["fields"][number]) => boolean) => layout.fields.find(pred)!;
    const done = field((f) => f.id === "done-p1");
    const checkbox = field((f) => f.kind === "checkbox" && f.label.startsWith("Hash-based idempotency"));
    const answer = field((f) => f.kind === "answer");
    const context = layout.blocks.find((b) => b.text.startsWith("The Manta writes"))!;

    // Ink without Done: annotating, nothing interpreted.
    const draft = new InkCanvas();
    circleWithNote(draft, 75, context.y0 + 9);
    w.dbx.put(`${pdfPath}.mark`, writeMark({ [context.page]: draft }));
    expect((await w.hook()).status).toBe(200);
    await w.drain();
    it = await item(w, id);
    expect(it.status).toBe("annotating");
    expect(it.review_id).toBeNull();
    expect(models.calls).toEqual([]);

    // The device rewrites the sidecar: same marks plus Done, a checkbox tick and an answer.
    const pages: Record<number, InkCanvas> = {};
    const on = (p: number) => (pages[p] ??= new InkCanvas());
    circleWithNote(on(context.page), 75, context.y0 + 9);
    tick(on(done.page), done.rect_pt);
    tick(on(checkbox.page), checkbox.rect_pt);
    scribbleIn(on(answer.page), answer.rect_pt);
    w.dbx.put(`${pdfPath}.mark`, writeMark(pages));
    await w.hook();
    await w.drain();
    it = await item(w, id);
    expect(it.status).toBe("reviewed");
    expect(it.deliveries).toEqual([{ sink: "hook", state: "sent", attempts: 1, error: null }]);

    // The review, as a client sees it.
    const body = (await (await w.fetch(`/v1/items/${id}/review`)).json()) as Review & { links: Record<string, any> };
    const review = Review.parse(body);
    expect(review).toMatchObject({ item_id: id, done_via: "done_box", context: { session: "e2e" }, generator: { mode: "two-model" } });
    const f = (fid: string) => review.fields.find((x) => x.field_id === fid)!;
    expect(f(checkbox.id)).toMatchObject({ kind: "checkbox", state: "marked" });
    expect(review.fields.filter((x) => x.kind === "checkbox" && x.state === "marked").map((x) => x.field_id)).toEqual([checkbox.id]);
    expect(f(answer.id).answer).toMatchObject({ text: ANSWER_TEXT, source: "models:agree" });
    const a = review.annotations.find((x) => x.target.block_id === context.id)!;
    expect(a).toMatchObject({
      kind: "circle",
      target: { page: context.page, quote: "Manta", quote_verified: true, source_lines: { start_line: 7, end_line: 7 } },
      note: { text: NOTE_TEXT },
    });
    expect(models.calls.map((c) => c.role)).toContain("structure");

    // Every artefact is fetchable: summary and notes by token, files by signed link.
    expect(await (await w.fetch(`/v1/items/${id}/review?format=md`)).text()).toContain("Manta");
    expect(await (await fetchOk(w, body.links.notes_url)).text()).toContain(NOTE_TEXT);
    const annotated = await fetchOk(w, body.links.annotated_pdf_url);
    expect(annotated.headers.get("content-type")).toBe("application/pdf");
    expect(Object.keys(body.links.crops).length).toBeGreaterThan(0);
    for (const url of Object.values(body.links.crops) as string[]) expect((await fetchOk(w, url)).headers.get("content-type")).toBe("image/png");

    // The webhook in reply_to got a correctly signed delivery pointing at this review.
    expect(w.webhooks).toHaveLength(1);
    const hook = w.webhooks[0]!;
    const key = Uint8Array.from(atob(WEBHOOK_SECRET.slice(6)), (c) => c.charCodeAt(0));
    const signed = `${hook.headers.get("webhook-id")}.${hook.headers.get("webhook-timestamp")}.${hook.body}`;
    expect(hook.headers.get("webhook-signature")).toBe(`v1,${b64(await hmacSha256(key, signed))}`);
    expect(JSON.parse(hook.body).data).toMatchObject({ item_id: id, review_id: review.review_id });
  });
});
