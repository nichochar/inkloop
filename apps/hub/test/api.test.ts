import { keys, MAX_SOURCE_BYTES } from "@inkloop/core";
import { describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { hex, hmacSha256 } from "../src/lib/crypto.ts";
import { signFileUrl } from "../src/lib/signed.ts";
import { ADMIN, BASE, item, makeWorld, SIGNING_KEY, submitMd } from "./support/harness.ts";

const jsonPost = (body: unknown, token?: string | null, headers: Record<string, string> = {}) => ({
  method: "POST",
  ...(token !== undefined ? { token } : {}),
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

async function errorCode(res: Response): Promise<string> {
  return ((await res.json()) as { error: { code: string } }).error.code;
}

describe("production entry", () => {
  it("wires every handler (and @inkloop/interpret resolves)", () => {
    expect(typeof worker.fetch).toBe("function");
    expect(typeof worker.queue).toBe("function");
    expect(typeof worker.scheduled).toBe("function");
    expect(typeof worker.email).toBe("function");
  });
});

describe("auth and scoping", () => {
  it("rejects missing, malformed, unknown and revoked tokens", async () => {
    const w = makeWorld();
    expect((await w.fetch("/v1/items", { token: null })).status).toBe(401);
    expect((await w.fetch("/v1/items", { token: "ilk_nope" })).status).toBe(401);
    expect((await w.fetch("/v1/items", { token: ADMIN + "x" })).status).toBe(401);
    const t = await w.mint("read");
    expect((await w.fetch("/v1/items", { token: t.token })).status).toBe(200);
    expect((await w.fetch(`/v1/tokens/${t.id}`, { method: "DELETE" })).status).toBe(200);
    const res = await w.fetch("/v1/items", { token: t.token });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { code: "unauthorized", message: "unknown, expired or revoked token" } });
  });

  it("enforces scopes", async () => {
    const w = makeWorld();
    const reader = await w.mint("read");
    expect((await w.fetch("/v1/items", jsonPost({ markdown: "# x" }, reader.token))).status).toBe(403);
    expect((await w.fetch("/v1/tokens", jsonPost({ name: "x", scopes: ["read"] }, reader.token))).status).toBe(403);
    expect((await w.fetch("/v1/device/pending", { token: reader.token })).status).toBe(403);
  });

  it("a token sees only its own items; admin sees all", async () => {
    const w = makeWorld();
    const a = await w.mint("submit read", "agent-a");
    const b = await w.mint("submit read", "agent-b");
    const itemA = await submitMd(w, { title: "A's plan" }, a.token);
    await submitMd(w, { title: "B's plan" }, b.token);

    expect((await w.fetch(`/v1/items/${itemA.id}`, { token: a.token })).status).toBe(200);
    const hidden = await w.fetch(`/v1/items/${itemA.id}`, { token: b.token });
    expect(hidden.status).toBe(404);
    expect((await w.fetch(`/v1/items/${itemA.id}/done`, { method: "POST", token: b.token })).status).toBe(404);
    expect((await w.fetch(`/v1/items/${itemA.id}/files/source.md`, { token: b.token })).status).toBe(404);
    expect((await w.fetch(`/v1/items/${itemA.id}/files/source.md`, { token: a.token })).status).toBe(200);

    const listB = (await (await w.fetch("/v1/items", { token: b.token })).json()) as { items: { title: string }[] };
    expect(listB.items.map((i) => i.title)).toEqual(["B's plan"]);
    const listAll = (await (await w.fetch("/v1/items?limit=200")).json()) as { items: { id: string }[] };
    expect(listAll.items.map((i) => i.id)).toContain(itemA.id);
  });

  it("mints tokens that work, storing only a hash", async () => {
    const w = makeWorld();
    const res = await w.fetch("/v1/tokens", jsonPost({ name: "laptop", scopes: ["submit", "read"], expires_in_days: 30 }));
    expect(res.status).toBe(201);
    const t = (await res.json()) as { id: string; token: string; expires_at: string };
    expect(t.token).toMatch(/^ilk_/);
    const row = await w.env.DB.prepare(`SELECT * FROM tokens WHERE id = ?1`).bind(t.id).first<Record<string, unknown>>();
    expect(JSON.stringify(row)).not.toContain(t.token);
    expect((await w.fetch("/v1/items", { token: t.token })).status).toBe(200);

    w.clock.t += 31 * 86_400_000;
    expect((await w.fetch("/v1/items", { token: t.token })).status).toBe(401);
    expect(await errorCode(await w.fetch("/v1/tokens", jsonPost({ name: "x", scopes: ["root"] })))).toBe("invalid_request");
  });
});

describe("submit", () => {
  it("validates the body", async () => {
    const w = makeWorld();
    const cases: [unknown, number, string][] = [
      [{ title: "x" }, 400, "invalid_request"],
      [{ markdown: "a", html: "b" }, 400, "invalid_request"],
      [{ markdown: "a", profile: "nope" }, 400, "invalid_request"],
      [{ markdown: "" }, 400, "empty_content"],
      [{ markdown: "x".repeat(MAX_SOURCE_BYTES + 1) }, 413, "too_large"],
      [{ pdf_base64: btoa("not a pdf") }, 400, "not_a_pdf"],
      [{ pdf_base64: "@@@" }, 400, "bad_base64"],
      [{ markdown: "a", reply_to: ["hook", "nope"] }, 400, "unknown_sink"],
      [{ markdown: "a", context: { big: "x".repeat(17 * 1024) } }, 413, "too_large"],
    ];
    for (const [body, status, code] of cases) {
      const res = await w.fetch("/v1/items", jsonPost(body));
      expect([res.status, await errorCode(res)], JSON.stringify(body).slice(0, 80)).toEqual([status, code]);
    }
    const bad = await w.fetch("/v1/items", { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
    expect(await errorCode(bad)).toBe("bad_json");
    const unknownSink = await w.fetch("/v1/items", jsonPost({ markdown: "a", reply_to: ["nope"] }));
    expect(((await unknownSink.json()) as any).error.valid).toEqual(["dropbox_folder", "hook"]);
    expect((await w.fetch("/v1/items", { method: "POST", headers: { "content-type": "text/plain" }, body: "hi" })).status).toBe(415);
  });

  it("derives title, kind and profile, and stores the source", async () => {
    const w = makeWorld();
    const res = await w.fetch("/v1/items", jsonPost({ markdown: "intro\n\n# Real title\n\nbody", thread_key: "t-1" }));
    expect(res.status).toBe(202);
    const out = (await res.json()) as { id: string; doc_id: string; status_url: string; duplicate: boolean };
    expect(out).toMatchObject({ status: "received", duplicate: false, status_url: `${BASE}/v1/items/${out.id}` });
    expect(res.headers.get("location")).toBe(out.status_url);
    const it = await item(w, out.id);
    expect(it).toMatchObject({ title: "Real title", kind: "document", profile: "review", revision: 1, source: "api" });
    expect(await (await w.env.ARTIFACTS.get(keys.source(out.id, "md")))!.text()).toContain("# Real title");

    const rev2 = (await (await w.fetch("/v1/items", jsonPost({ markdown: "# v2", thread_key: "t-1" }))).json()) as { id: string };
    expect((await item(w, rev2.id)).revision).toBe(2);
  });

  it("accepts multipart files", async () => {
    const w = makeWorld();
    const form = new FormData();
    form.set("file", new File(["%PDF-1.7 hello"], "Paper.pdf", { type: "application/pdf" }));
    form.set("profile", "read");
    form.set("reply_to", "hook");
    form.set("context", JSON.stringify({ k: 1 }));
    const res = await w.fetch("/v1/items", { method: "POST", body: form });
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    expect(await item(w, id)).toMatchObject({ title: "Paper", kind: "article", profile: "read" });
    expect(await w.env.ARTIFACTS.head(keys.source(id, "pdf"))).not.toBeNull();

    const bad = new FormData();
    bad.set("file", new File(["x"], "evil.exe"));
    expect(await errorCode(await w.fetch("/v1/items", { method: "POST", body: bad }))).toBe("unsupported_file");
    const two = new FormData();
    two.append("a", new File(["# a"], "a.md"));
    two.append("b", new File(["# b"], "b.md"));
    expect(await errorCode(await w.fetch("/v1/items", { method: "POST", body: two }))).toBe("invalid_request");
  });

  it("honours Idempotency-Key per token", async () => {
    const w = makeWorld();
    const a = await w.mint("submit read");
    const b = await w.mint("submit read");
    const body = { markdown: "# Same", title: "Same" };
    const first = await w.fetch("/v1/items", jsonPost(body, a.token, { "idempotency-key": "k-1" }));
    expect(first.status).toBe(202);
    const one = (await first.json()) as { id: string };
    const again = await w.fetch("/v1/items", jsonPost(body, a.token, { "idempotency-key": "k-1" }));
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ id: one.id, duplicate: true });

    const conflict = await w.fetch("/v1/items", jsonPost({ ...body, markdown: "# Other" }, a.token, { "idempotency-key": "k-1" }));
    expect(conflict.status).toBe(409);
    expect(await errorCode(conflict)).toBe("idempotency_conflict");

    const otherToken = (await (await w.fetch("/v1/items", jsonPost(body, b.token, { "idempotency-key": "k-1" }))).json()) as { id: string };
    expect(otherToken.id).not.toBe(one.id);

    // Concurrent requests with one key create one item.
    const results = await Promise.all(
      [1, 2, 3].map(() => w.fetch("/v1/items", jsonPost(body, a.token, { "idempotency-key": "k-race" }))),
    );
    const ids = new Set(await Promise.all(results.map(async (r) => ((await r.json()) as { id: string }).id)));
    expect(ids.size).toBe(1);
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 202]);
    expect(w.queue.sent.filter((j) => j.type === "render")).toHaveLength(3);
  });
});

describe("items", () => {
  it("lists with filters and paging", async () => {
    const w = makeWorld();
    const t = await w.mint("submit read");
    for (let i = 0; i < 3; i++) {
      await submitMd(w, { title: `n${i}` }, t.token);
      w.clock.t += 1000;
    }
    await submitMd(w, { title: "reader", profile: "read" }, t.token);
    const page = (await (await w.fetch("/v1/items?limit=2&profile=review", { token: t.token })).json()) as any;
    expect(page.items.map((i: any) => i.title)).toEqual(["n2", "n1"]);
    const next = (await (await w.fetch(`/v1/items?limit=2&profile=review&before=${page.next_before}`, { token: t.token })).json()) as any;
    expect(next.items.map((i: any) => i.title)).toEqual(["n0"]);
    expect(next.next_before).toBeNull();
    expect((await w.fetch("/v1/items?status=bogus", { token: t.token })).status).toBe(400);
  });

  it("cancel stops the pipeline; reviewed items cannot be cancelled", async () => {
    const w = makeWorld();
    const { id } = await submitMd(w);
    expect(await (await w.fetch(`/v1/items/${id}/cancel`, { method: "POST" })).json()).toEqual({ id, status: "cancelled" });
    await w.drain();
    expect(w.press.calls).toEqual([]);
    await w.env.DB.prepare(`UPDATE items SET status = 'reviewed' WHERE id = ?1`).bind(id).run();
    expect(await errorCode(await w.fetch(`/v1/items/${id}/cancel`, { method: "POST" }))).toBe("not_cancellable");
  });

  it("review is 404 until one exists; unknown routes and methods are JSON errors", async () => {
    const w = makeWorld();
    const { id } = await submitMd(w);
    expect(await errorCode(await w.fetch(`/v1/items/${id}/review`))).toBe("no_review");
    expect(await errorCode(await w.fetch(`/v1/nope`))).toBe("not_found");
    expect(await errorCode(await w.fetch(`/v1/items/${id}`, { method: "DELETE" }))).toBe("method_not_allowed");
  });
});

describe("signed file links", () => {
  async function setup() {
    const w = makeWorld();
    const { id } = await submitMd(w);
    await w.drain();
    return { w, id };
  }
  const pathOf = (u: string) => {
    const url = new URL(u);
    return url.pathname + url.search;
  };

  it("serve without a token until they expire", async () => {
    const { w, id } = await setup();
    const url = await signFileUrl(SIGNING_KEY, BASE, id, "pages/p001.png", w.clock.t, 60);
    const ok = await w.fetch(pathOf(url), { token: null });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/png");
    w.clock.t += 61_000;
    expect(await errorCode(await w.fetch(pathOf(url), { token: null }))).toBe("bad_signature");
  });

  it("reject tampering with path, item, expiry or signature", async () => {
    const { w, id } = await setup();
    const url = await signFileUrl(SIGNING_KEY, BASE, id, "pages/p001.png", w.clock.t, 600);
    const tampered = [
      url.replace("pages/p001.png", "doc.pdf"),
      url.replace(/exp=(\d+)/, (_m, e) => `exp=${Number(e) + 1}`),
      url.replace(/sig=(.)/, (_m, c) => `sig=${c === "A" ? "B" : "A"}`),
      url.replace(id, "itm_00000000000000000000"),
      (await signFileUrl("another-key", BASE, id, "pages/p001.png", w.clock.t, 600)),
    ];
    for (const u of tampered) expect((await w.fetch(pathOf(u), { token: null })).status).toBe(403);
    expect((await w.fetch(`/v1/items/${id}/files/pages/p001.png`, { token: null })).status).toBe(401);
  });

  it("refuse traversal and serve HTML as text", async () => {
    const { w, id } = await setup();
    expect((await w.fetch(`/v1/items/${id}/files/../../${id}/doc.pdf`)).status).toBe(404);
    // Encoded slashes survive URL normalisation and decode to a traversal.
    expect((await w.fetch(`/v1/items/${id}/files/pages%2F..%2F..%2Fitm_other%2Fdoc.pdf`)).status).toBe(404);
    expect((await w.fetch(`/v1/items/${id}/files/.%2Fdoc.pdf`)).status).toBe(404);
    await w.env.ARTIFACTS.put(keys.source(id, "html"), "<script>alert(1)</script>");
    const res = await w.fetch(`/v1/items/${id}/files/source.html`);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
  });
});

describe("Dropbox webhook", () => {
  it("echoes the challenge as plain text", async () => {
    const w = makeWorld();
    const res = await w.fetch("/v1/hooks/dropbox?challenge=abc123", { token: null });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("abc123");
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await w.fetch("/v1/hooks/dropbox", { token: null })).status).toBe(400);
  });

  it("verifies the signature when DROPBOX_APP_SECRET is set, then enqueues a poll", async () => {
    const w = makeWorld({ env: { DROPBOX_APP_SECRET: "app-secret" } });
    const body = JSON.stringify({ list_folder: { accounts: ["dbid:x"] } });
    const bad = await w.fetch("/v1/hooks/dropbox", { method: "POST", token: null, body, headers: { "x-dropbox-signature": "00" } });
    expect(bad.status).toBe(403);
    expect(w.queue.sent).toEqual([]);
    const sig = hex(await hmacSha256("app-secret", body));
    const ok = await w.fetch("/v1/hooks/dropbox", { method: "POST", token: null, body, headers: { "x-dropbox-signature": sig } });
    expect(ok.status).toBe(200);
    expect(w.queue.sent).toEqual([{ type: "device.poll" }, { type: "source.poll", source: "inbox" }]);
  });
});

describe("healthz", () => {
  it("tells the public only whether it is up; a token gets integrations by name only", async () => {
    const w = makeWorld({ env: { ANTHROPIC_API_KEY: "sk-ant-secret-value" } });
    const pub = await w.fetch("/healthz", { token: null });
    expect(pub.status).toBe(200);
    expect(await pub.json()).toEqual({ ok: true, config_valid: true });
    expect(await (await w.fetch("/healthz", { token: "ilk_wrong" })).json()).toEqual({ ok: true, config_valid: true });

    const t = await w.mint("read");
    const res = await w.fetch("/healthz", { token: t.token });
    const body = await res.text();
    expect(body).not.toContain("sk-ant-secret-value");
    expect(body).not.toContain(ADMIN);
    const h = JSON.parse(body);
    expect(h.integrations).toMatchObject({ anthropic: true, gemini: false, dropbox: true, signed_links: true });
    expect(h.unconfigured).toEqual(expect.arrayContaining(["GEMINI_API_KEY", "NOTION_TOKEN", "GITHUB_TOKEN"]));
    expect(h.config).toMatchObject({
      ok: true,
      delivery: "dropbox",
      sinks: { hook: { type: "webhook", usable: true }, dropbox_folder: { type: "dropbox_folder", usable: true } },
      routes: { review: [], read: ["dropbox_folder"] },
      dropbox_webhook: "signed",
    });
  });

  it("boots without any secrets; a broken config is a bare 503 in public and explained to a token", async () => {
    const w = makeWorld({
      dropbox: false,
      env: { INKLOOP_ADMIN_TOKEN: undefined, FILE_SIGNING_KEY: undefined, WEBHOOK_SECRET: undefined, INKLOOP_CONFIG: '{"sinks":{"x":{"type":"carrier-pigeon"}}}' },
    });
    const pub = await w.fetch("/healthz", { token: null });
    expect(pub.status).toBe(503);
    expect(await pub.json()).toEqual({ ok: false, config_valid: false });
    const t = await w.mint("read");
    const h = (await (await w.fetch("/healthz", { token: t.token })).json()) as any;
    expect(h.config.error).toContain('unknown type "carrier-pigeon"');
    expect(h.unconfigured).toContain("INKLOOP_ADMIN_TOKEN");
    expect(await errorCode(await w.fetch("/v1/items", { token: null }))).toBe("config_invalid");
  });
});
