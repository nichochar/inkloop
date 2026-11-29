// SyncCoordinator (Durable Object) in workerd with real local SQLite/D1/R2.
// Dropbox is the in-memory FakeDropbox; the renderer is FakeRender; time is a
// fake clock in 2030 so Miniflare never fires an alarm on its own mid-test.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { hmacSha256Hex, PLANS_DIR } from "@inkloop/shared";
import type { SyncCoordinator } from "../../apps/sync/src/coordinator";
import type { SyncEnv } from "../../apps/sync/src/env";
import { coordinator, handlePoke } from "../../apps/sync/src/index";
import { FakeDropbox } from "../support/fake-dropbox";
import { FakeRender } from "../support/fake-render";

const E = env as unknown as SyncEnv;
const T0 = Date.UTC(2030, 0, 1, 12);
const DEBOUNCE = 90_000;
const PDF = `${PLANS_DIR}/2030-01-01--cache-plan--abc123.pdf`;
const MARK = `${PDF}.mark`;

let seq = 0;

interface Harness {
  stub: DurableObjectStub<SyncCoordinator>;
  fake: FakeDropbox;
  render: FakeRender;
  clock: { t: number };
  run: () => Promise<Awaited<ReturnType<SyncCoordinator["runOnce"]>>>;
  status: () => Promise<any>;
  sql: (q: string, ...b: unknown[]) => Promise<any[]>;
}

async function harness(opts: { shadow?: boolean; env?: Partial<SyncEnv>; stub?: DurableObjectStub<SyncCoordinator> } = {}): Promise<Harness> {
  const stub = opts.stub ?? E.SYNC_DO.get(E.SYNC_DO.idFromName(`test-${++seq}-${Math.random()}`));
  const fake = new FakeDropbox();
  fake.folder(PLANS_DIR);
  const render = new FakeRender();
  const clock = { t: T0 };
  await runInDurableObject(stub, (inst: SyncCoordinator) => {
    inst.deps = { fetch: fake.fetch, render, now: () => clock.t };
    const extra: Partial<SyncEnv> = { ...(opts.env ?? {}) };
    if (opts.shadow === false) extra.INKLOOP_SHADOW = "0";
    (inst as any).env = { ...(inst as any).env, ...extra };
    inst.resetClient();
  });
  return {
    stub,
    fake,
    render,
    clock,
    run: () => runInDurableObject(stub, (inst: SyncCoordinator) => inst.runOnce()),
    status: () => runInDurableObject(stub, (inst: SyncCoordinator) => inst.status()),
    sql: (q, ...b) => runInDurableObject(stub, (inst: SyncCoordinator) => inst.sql.exec(q, ...b).toArray()),
  };
}

async function newTicket(title = "Cache plan", md = "# Cache plan\n\nBody.\n", updatedAt = T0): Promise<string> {
  const id = "tkt_" + Array.from(crypto.getRandomValues(new Uint8Array(8)), (x) => x.toString(16).padStart(2, "0")).join("");
  const tok = `tok_${id.slice(4)}`;
  await E.DB.prepare(`INSERT INTO tokens (id, name, token_hash, created_at) VALUES (?1, 'a', ?2, ?3)`).bind(tok, `h-${id}`, T0).run();
  await E.DB.prepare(
    `INSERT INTO tickets (id, token_id, title, status, md_sha256, md_bytes, created_at, updated_at)
     VALUES (?1, ?2, ?3, 'queued', 'x', ?4, ?5, ?6)`,
  )
    .bind(id, tok, title, md.length, T0, updatedAt)
    .run();
  await E.ARTIFACTS.put(`submissions/${id}/plan.md`, md);
  return id;
}

const ticket = (id: string) => E.DB.prepare(`SELECT * FROM tickets WHERE id = ?1`).bind(id).first<Record<string, any>>();

// ---------------------------------------------------------------- webhook

describe("poke (webhook doorbell)", () => {
  it("drops a bad signature and accepts a good one; bursts collapse into one alarm", async () => {
    const stub = coordinator(E);
    const h = await harness({ stub });
    const body = '{"list_folder":{"accounts":["dbid:A"]}}';
    expect(await handlePoke(E, body, "00".repeat(32))).toEqual({ accepted: false });
    expect(await handlePoke(E, body, null)).toEqual({ accepted: false });
    expect((await h.status()).alarm).toBeNull();

    const sig = await hmacSha256Hex(E.DROPBOX_APP_SECRET!, body);
    for (let i = 0; i < 5; i++) expect(await handlePoke(E, body, sig)).toEqual({ accepted: true });
    const st = await h.status();
    expect(st.dirty).toBe(true);
    expect(st.alarm).toBe(T0 + 3000);

    // One alarm does the pull; afterwards nothing is left to run.
    expect(await runDurableObjectAlarm(h.stub)).toBe(true);
    expect(h.fake.calls.filter((c) => c.endpoint === "files/list_folder/get_latest_cursor")).toHaveLength(1);
    expect(await runDurableObjectAlarm(h.stub)).toBe(false);
  });
});

// ------------------------------------------------------- debounce + dedupe

describe("mark pipeline", () => {
  it("debounces 90 s from the LAST change, renders once, dedupes identical bytes, shadow uploads nothing", async () => {
    const h = await harness(); // shadow mode is the default
    h.fake.put(PDF, "%PDF-plan");
    h.fake.put(MARK, "mark-v1");

    await h.stub.poke();
    let rep = await h.run(); // first run: cursor + full scan picks up the existing mark
    expect(rep.scanned).toBe(1);
    expect(h.render.renderCalls).toHaveLength(0);
    expect((await h.status()).pending.map((p: any) => p.path)).toEqual([MARK]);

    h.clock.t = T0 + 60_000; // the device writes again before the quiet period ends
    h.fake.put(MARK, "mark-v2");
    await h.stub.poke();
    rep = await h.run();
    expect(rep.pulled).toBe(1);
    expect((await h.status()).alarm).toBe(T0 + 60_000 + DEBOUNCE);

    h.clock.t = T0 + 100_000; // 100 s after the first change, only 40 s after the last
    rep = await h.run();
    expect(rep.processed).toEqual({});

    h.clock.t = T0 + 60_000 + DEBOUNCE;
    rep = await h.run();
    expect(Object.values(rep.processed)).toEqual([expect.stringMatching(/^review abc123-r1-/)]);
    expect(h.render.renderCalls).toHaveLength(1);
    expect(new TextDecoder().decode(h.render.renderCalls[0]!.mark)).toBe("mark-v2");
    expect(h.render.renderCalls[0]!.pdfName).toBe("2030-01-01--cache-plan--abc123.pdf");

    const reviewId = Object.values(rep.processed)[0]!.replace("review ", "");
    const row = await E.DB.prepare(`SELECT * FROM reviews WHERE review_id = ?1`).bind(reviewId).first<Record<string, any>>();
    expect(row).toMatchObject({ doc_id: "abc123", shadow: 1, r2_prefix: `reviews/${reviewId}/`, ticket_id: null });
    expect(await (await E.ARTIFACTS.get(`reviews/${reviewId}/crops/p001-pair-r01-r02.png`))!.arrayBuffer()).toBeTruthy();

    // Same bytes re-synced (new rev): no second render.
    h.clock.t += 1000;
    h.fake.put(MARK, "mark-v2");
    await h.stub.poke();
    await h.run();
    h.clock.t += DEBOUNCE;
    rep = await h.run();
    expect(Object.values(rep.processed)).toEqual(["duplicate: done"]);
    expect(h.render.renderCalls).toHaveLength(1);

    // Shadow mode: Dropbox was only read. Nothing uploaded anywhere.
    expect(h.fake.uploads()).toEqual([]);
    expect(h.fake.calls.filter((c) => c.endpoint === "files/create_folder_v2")).toEqual([]);
  });

  it("skips zero-byte marks without rendering", async () => {
    const h = await harness();
    h.fake.put(PDF, "%PDF");
    await h.stub.poke();
    await h.run(); // cursor
    h.fake.put(MARK, "");
    await h.stub.poke();
    await h.run();
    h.clock.t += DEBOUNCE;
    const rep = await h.run();
    expect(Object.values(rep.processed)).toEqual(["skipped: zero-byte mark"]);
    expect(h.render.renderCalls).toHaveLength(0);
  });

  it("records strokeless marks as no_marks", async () => {
    const h = await harness();
    h.render.noMarks = true;
    h.fake.put(PDF, "%PDF");
    h.fake.put(MARK, "pages-but-no-ink");
    await h.stub.poke();
    await h.run();
    h.clock.t += DEBOUNCE;
    const rep = await h.run();
    expect(Object.values(rep.processed)).toEqual(["no marks"]);
    expect((await h.status()).jobs[0].state).toBe("no_marks");
  });

  it("a live job lease blocks a second processing of the same mark until it expires", async () => {
    const h = await harness();
    h.fake.put(PDF, "%PDF");
    h.fake.put(MARK, "mark-bytes");
    await h.stub.poke();
    await h.run();
    // Simulate an earlier alarm that crashed mid-render while holding the lease.
    const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("mark-bytes")))]
      .map((x) => x.toString(16).padStart(2, "0"))
      .join("");
    await h.sql(
      `INSERT INTO jobs (mark_key, path, state, lease_until, attempts, updated_at) VALUES (?, ?, 'running', ?, 1, ?)`,
      `abc123|${sha}|`,
      MARK,
      T0 + 10 * 60_000,
      T0,
    );
    h.clock.t += DEBOUNCE;
    let rep = await h.run();
    expect(Object.values(rep.processed)).toEqual(["skipped: lease held"]);
    expect(h.render.renderCalls).toHaveLength(0);
    h.clock.t = T0 + 11 * 60_000; // lease expired -> retried exactly once
    rep = await h.run();
    expect(Object.values(rep.processed)).toEqual([expect.stringMatching(/^review /)]);
    expect(h.render.renderCalls).toHaveLength(1);
    expect((await h.status()).jobs[0]).toMatchObject({ state: "done", attempts: 2 });
  });

  it("a cursor reset gets a new cursor and full-scans", async () => {
    const h = await harness();
    h.fake.put(PDF, "%PDF");
    await h.stub.poke();
    await h.run();
    h.fake.put(MARK, "m");
    h.fake.resetNextContinue = true;
    await h.stub.poke();
    const rep = await h.run();
    expect(rep.scanned).toBe(1);
    expect(h.fake.calls.filter((c) => c.endpoint === "files/list_folder/get_latest_cursor")).toHaveLength(2);
    expect(h.fake.calls.some((c) => c.endpoint === "files/list_folder")).toBe(true);
  });

  it("never lists '/' and only scans /Supernote/Document", async () => {
    const h = await harness();
    h.fake.put("/Photos/private.jpg", "x");
    h.fake.put(PDF, "%PDF");
    await h.stub.cron();
    await h.run();
    const paths = h.fake.calls.map((c) => c.path).filter(Boolean);
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths) expect(p!.toLowerCase().startsWith("/supernote/document")).toBe(true);
  });
});

// ------------------------------------------------------------------ tickets

describe("tickets", () => {
  it("shadow mode: typesets into R2, marks the ticket 'typeset', never touches Dropbox", async () => {
    const h = await harness({ env: { DROPBOX_APP_KEY: "" } }); // shadow needs no Dropbox at all
    const id = await newTicket();
    await h.stub.submit(id);
    expect((await h.status()).alarm).toBe(T0);
    const rep = await h.run();
    expect(rep.tickets[id]).toMatch(/^typeset \(shadow\)/);
    const t = await ticket(id);
    expect(t).toMatchObject({ status: "typeset", error: null });
    expect(t!.doc_id).toMatch(/^[0-9a-f]{6}$/);
    expect(t!.pdf_name).toBe(`2030-01-01--cache-plan--${t!.doc_id}.pdf`);
    expect(t!.dropbox_pdf_path).toBeNull();
    expect(h.render.typesetCalls[0]).toMatchObject({ title: "Cache plan", doc_id: t!.doc_id, revision: 1, date: "2030-01-01" });
    expect(await (await E.ARTIFACTS.get(`plans/${t!.doc_id}.pdf`))!.text()).toContain("%PDF");
    expect(h.fake.calls).toEqual([]);
    // idempotent: a repeated submit for a non-queued ticket is a no-op
    await h.stub.submit(id);
    expect((await h.run()).tickets[id]).toBe("skipped: status typeset");
    expect(h.render.typesetCalls).toHaveLength(1);
  });

  it("live mode: Plans/ PDF (mode add) + /Inkloop/sources, then the review goes to /Inkloop/outbox", async () => {
    const h = await harness({ shadow: false });
    const id = await newTicket("Cache plan", "# Cache plan\n\nShip it.\n");
    await h.stub.submit(id);
    await h.run();
    const t = await ticket(id);
    expect(t!.status).toBe("on_device");
    const dest = `${PLANS_DIR}/2030-01-01--cache-plan--${t!.doc_id}.pdf`;
    expect(t!.dropbox_pdf_path).toBe(dest);
    expect(h.fake.uploads()).toEqual([
      { endpoint: "files/upload", path: dest, mode: "add" },
      { endpoint: "files/upload", path: `/Inkloop/sources/${t!.doc_id}.md`, mode: "add" },
    ]);

    // Nicholas annotates; the device syncs the .mark next to the PDF.
    h.clock.t += 3600_000;
    h.fake.put(`${dest}.mark`, "ink!");
    await h.stub.poke();
    await h.run();
    h.clock.t += DEBOUNCE;
    const rep = await h.run();
    const reviewId = Object.values(rep.processed)[0]!.replace("review ", "");
    expect(reviewId).toMatch(new RegExp(`^${t!.doc_id}-r1-`));
    expect(h.render.renderCalls[0]!.source).toBe("# Cache plan\n\nShip it.\n"); // from R2 submission
    expect((await ticket(id))!.status).toBe("reviewed");
    const review = await E.DB.prepare(`SELECT * FROM reviews WHERE review_id = ?1`).bind(reviewId).first<Record<string, any>>();
    expect(review).toMatchObject({ ticket_id: id, shadow: 0 });

    const outbox = h.fake.uploads().slice(2).map((c) => c.path);
    expect(outbox.sort()).toEqual(
      ["annotated.pdf", "crops/p001-pair-r01-r02.png", "manifest.json", "summary.md"].map(
        (f) => `/Inkloop/outbox/${t!.doc_id}/${reviewId}/${f}`,
      ),
    );
    // The ONLY write under /Supernote, ever, is the new plan PDF.
    const supernoteWrites = h.fake.calls.filter(
      (c) => c.endpoint !== "files/download" && c.endpoint.startsWith("files/") && !c.endpoint.startsWith("files/list_folder") && c.path?.toLowerCase().startsWith("/supernote"),
    );
    expect(supernoteWrites).toEqual([{ endpoint: "files/upload", path: dest, mode: "add" }]);
  });

  it("live mode: a PDF already delivered by an earlier attempt is not overwritten", async () => {
    const h = await harness({ shadow: false });
    const id = await newTicket();
    await E.DB.prepare(`UPDATE tickets SET doc_id = 'fedcba' WHERE id = ?1`).bind(id).run();
    h.fake.put(`${PLANS_DIR}/2030-01-01--cache-plan--fedcba.pdf`, "original");
    await h.stub.submit(id);
    await h.run();
    expect((await ticket(id))!.status).toBe("on_device");
    expect(new TextDecoder().decode(h.fake.file(`${PLANS_DIR}/2030-01-01--cache-plan--fedcba.pdf`))).toBe("original");
  });

  it("retries a failing typeset with backoff, then marks the ticket failed", async () => {
    const h = await harness();
    h.render.failTypeset = 5;
    const id = await newTicket();
    await h.stub.submit(id);
    await h.run();
    expect((await ticket(id))).toMatchObject({ status: "queued", attempts: 1 });
    h.clock.t += 60_000;
    await h.run();
    expect((await ticket(id))).toMatchObject({ status: "queued", attempts: 2 });
    h.clock.t += 120_000;
    await h.run();
    const t = await ticket(id);
    expect(t).toMatchObject({ status: "failed", attempts: 3 });
    expect(t!.error).toContain("fake typeset failure");
    expect(h.render.typesetCalls).toHaveLength(3);
  });

  it("cron re-queues tickets stuck in 'queued' (e.g. the submit RPC was lost)", async () => {
    const h = await harness({ env: { DROPBOX_APP_KEY: "" } });
    const id = await newTicket("Lost", "# Lost\n", T0 - 10 * 60_000);
    await h.stub.cron();
    const rep = await h.run();
    expect(rep.tickets[id]).toMatch(/^typeset/);
    expect(rep.errors).toEqual(["dropbox credentials not configured; skipping pull"]);
  });
});

// ------------------------------------------------- integration (optional)

const RENDER_URL = (E as any).INKLOOP_RENDER_URL as string;

describe.skipIf(!RENDER_URL)("integration with a local `inkloop serve`", () => {
  it("typesets a ticket through the real renderer", async () => {
    const h = await harness();
    const { HttpRenderClient } = await import("../../apps/sync/src/render");
    await runInDurableObject(h.stub, (inst: SyncCoordinator) => {
      inst.deps.render = new HttpRenderClient({ fetch: (i, init) => fetch(i, init) }, RENDER_URL);
    });
    const id = await newTicket("Integration plan", "# Integration plan\n\n## Context\n\nHello from the sync test.\n");
    await h.stub.submit(id);
    const rep = await h.run();
    expect(rep.tickets[id]).toMatch(/^typeset/);
    const t = await ticket(id);
    const pdf = new Uint8Array(await (await E.ARTIFACTS.get(`plans/${t!.doc_id}.pdf`))!.arrayBuffer());
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-");
    expect(pdf.byteLength).toBeGreaterThan(1000);
  });

  const REAL_MARK = (E as any).REAL_MARK as ArrayBuffer | undefined;
  const REAL_PDF = (E as any).REAL_PDF as ArrayBuffer | undefined;

  it.skipIf(!REAL_MARK || !REAL_PDF)("renders the real .mark fixture into D1 + R2 (read in place, never copied)", async () => {
    const h = await harness();
    const { HttpRenderClient } = await import("../../apps/sync/src/render");
    await runInDurableObject(h.stub, (inst: SyncCoordinator) => {
      inst.deps.render = new HttpRenderClient({ fetch: (i, init) => fetch(i, init) }, RENDER_URL);
    });
    const pdfPath = `${PLANS_DIR}/inkloop-sample-plan.pdf`;
    h.fake.put(pdfPath, new Uint8Array(REAL_PDF!));
    h.fake.put(`${pdfPath}.mark`, new Uint8Array(REAL_MARK!));
    await h.stub.poke();
    await h.run();
    h.clock.t += DEBOUNCE;
    const rep = await h.run();
    const result = Object.values(rep.processed)[0]!;
    expect(result).toMatch(/^review /);
    const reviewId = result.replace("review ", "");
    const row = await E.DB.prepare(`SELECT * FROM reviews WHERE review_id = ?1`).bind(reviewId).first<Record<string, any>>();
    const manifest = JSON.parse(row!.manifest_json);
    expect(manifest.schema).toBe("inkloop.review.v1");
    const kinds = manifest.marks.filter((m: any) => m.role === "mark" || !m.links.length).map((m: any) => m.kind);
    expect(kinds).toEqual(["circle", "bracket", "underline", "circle", "circle", "margin_note", "margin_note", "margin_note"]);
    const pairs = manifest.artifacts.pair_crops.map((c: any) => c.path);
    expect(pairs.length).toBeGreaterThanOrEqual(8);
    for (const p of pairs) {
      expect(row!.summary_markdown).toContain(`\`${p}\``);
      expect(await E.ARTIFACTS.head(`reviews/${reviewId}/${p}`)).not.toBeNull();
    }
    expect(h.fake.uploads()).toEqual([]); // shadow
  });
});
