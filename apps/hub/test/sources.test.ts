import { keys, MAX_HTML_BYTES } from "@inkloop/core";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { isForbiddenHost, normalizeUrl } from "../src/sources/url.ts";
import { shortcutUrl } from "../src/sources/inbox.ts";
import { ADMIN, item, makeWorld, type World } from "./support/harness.ts";

const html = (title: string, body = "<p>Story.</p>") => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;

function page(body: string | Uint8Array, contentType = "text/html; charset=utf-8", status = 200, headers: Record<string, string> = {}) {
  return () => new Response(body, { status, headers: { "content-type": contentType, ...headers } });
}

async function submitUrl(w: World, url: string, extra: Record<string, unknown> = {}, token = ADMIN) {
  return w.fetch("/v1/items", { method: "POST", token, headers: { "content-type": "application/json" }, body: JSON.stringify({ url, ...extra }) });
}

async function code(res: Response): Promise<[number, string]> {
  return [res.status, ((await res.json()) as { error: { code: string } }).error.code];
}

beforeEach(async () => {
  const { env } = makeWorld();
  await env.DB.prepare(`DELETE FROM kv`).run();
});

describe("URL source", () => {
  it("refuses non-public hosts", () => {
    for (const h of ["localhost", "a.localhost", "printer.local", "db.internal", "intranet", "127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "[::1]", "[::]", "[fd00::1]", "[fe80::1]", "[::ffff:10.0.0.1]"]) {
      expect(isForbiddenHost(h), h).toBe(true);
    }
    for (const h of ["example.com", "8.8.8.8", "[2606:4700::1111]", "[::ffff:8.8.8.8]"]) expect(isForbiddenHost(h), h).toBe(false);
  });

  it("normalises URLs for dedupe", () => {
    expect(normalizeUrl("https://Example.com/a?utm_source=x&b=2&a=1&fbclid=z#frag")).toBe("https://example.com/a?a=1&b=2");
  });

  it("fetches an HTML page as a read article; press may improve a derived title", async () => {
    const w = makeWorld();
    w.hosts.set("news.test", page(html("Site | Story")));
    w.press.sourceTitle = "The real headline";
    const res = await submitUrl(w, "https://news.test/2030/story?utm_campaign=x#top");
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    expect(await item(w, id)).toMatchObject({ title: "Site | Story", profile: "read", kind: "article", source: "url", source_label: "news.test/2030/story" });
    expect(await (await w.env.ARTIFACTS.get(keys.source(id, "html")))!.text()).toContain("Story.");
    expect(w.http[0]!.headers.get("user-agent")).toMatch(/^Mozilla\/5\.0/);
    await w.drain();
    const it = await item(w, id);
    expect(it.title).toBe("The real headline");
    expect(it.device_filename).toMatch(/^The real headline \[[0-9a-f]{6}\]\.pdf$/);

    // The same link again (other tracking params, other fragment): the existing item, no fetch.
    const again = await submitUrl(w, "https://news.test/2030/story?utm_source=y#comments");
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ id, duplicate: true });
    expect(w.http).toHaveLength(1);
  });

  it("an explicit title and source label are kept; a cancelled item is replaced on re-send", async () => {
    const w = makeWorld();
    w.hosts.set("news.test", page(html("x")));
    w.press.sourceTitle = "Press title";
    const { id } = (await (await submitUrl(w, "https://news.test/a", { title: "Mine", profile: "review", source_label: "newsletter #12" })).json()) as { id: string };
    await w.drain();
    expect(await item(w, id)).toMatchObject({ title: "Mine", profile: "review", source_label: "newsletter #12" });
    await w.env.DB.prepare(`UPDATE items SET status = 'cancelled' WHERE id = ?1`).bind(id).run();
    const again = await submitUrl(w, "https://news.test/a");
    expect(again.status).toBe(202);
    expect(((await again.json()) as { id: string }).id).not.toBe(id);
  });

  it("stores PDFs, refuses other types, caps size, decodes legacy charsets", async () => {
    const w = makeWorld();
    w.hosts.set("papers.test", (req) => {
      const p = new URL(req.url).pathname;
      if (p === "/paper.pdf") return new Response("%PDF-1.7 paper", { headers: { "content-type": "application/pdf" } });
      if (p === "/fake.pdf") return new Response("<html>", { headers: { "content-type": "application/pdf" } });
      if (p === "/img") return new Response("png", { headers: { "content-type": "image/png" } });
      if (p === "/big") return new Response("x", { headers: { "content-type": "text/html", "content-length": String(MAX_HTML_BYTES + 1) } });
      if (p === "/latin1") return new Response(new Uint8Array([0x63, 0x61, 0x66, 0xe9]), { headers: { "content-type": "text/html; charset=iso-8859-1" } });
      return new Response("nope", { status: 404 });
    });
    const pdf = (await (await submitUrl(w, "https://papers.test/paper.pdf")).json()) as { id: string };
    expect(await item(w, pdf.id)).toMatchObject({ title: "paper", source_label: "papers.test/paper.pdf" });
    expect(await w.env.ARTIFACTS.head(keys.source(pdf.id, "pdf"))).not.toBeNull();
    expect(await code(await submitUrl(w, "https://papers.test/fake.pdf"))).toEqual([415, "not_a_pdf"]);
    expect(await code(await submitUrl(w, "https://papers.test/img"))).toEqual([415, "unsupported_content"]);
    expect(await code(await submitUrl(w, "https://papers.test/big"))).toEqual([413, "too_large"]);
    expect(await code(await submitUrl(w, "https://papers.test/missing"))).toEqual([502, "fetch_failed"]);
    const l1 = (await (await submitUrl(w, "https://papers.test/latin1")).json()) as { id: string };
    expect(await (await w.env.ARTIFACTS.get(keys.source(l1.id, "html")))!.text()).toBe("café");
  });

  it("re-validates every redirect hop and stops after five", async () => {
    const w = makeWorld();
    w.hosts.set("short.test", (req) => {
      const n = Number(new URL(req.url).searchParams.get("n") ?? "0");
      if (new URL(req.url).pathname === "/evil") return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } });
      if (new URL(req.url).pathname === "/loop") return new Response(null, { status: 302, headers: { location: `/loop?n=${n + 1}` } });
      return new Response(null, { status: 301, headers: { location: "https://news.test/final" } });
    });
    w.hosts.set("news.test", page(html("Final")));
    const ok = (await (await submitUrl(w, "https://short.test/x")).json()) as { id: string };
    expect(await item(w, ok.id)).toMatchObject({ title: "Final", source_label: "news.test/final" });
    expect(await code(await submitUrl(w, "https://short.test/evil"))).toEqual([400, "forbidden_host"]);
    expect(await code(await submitUrl(w, "https://short.test/loop"))).toEqual([502, "too_many_redirects"]);
    expect(await code(await submitUrl(w, "http://localhost:8080/admin"))).toEqual([400, "forbidden_host"]);
    expect(await code(await submitUrl(w, "https://user:pw@news.test/"))).toEqual([400, "bad_url"]);
    expect(w.http.some((c) => c.url.includes("169.254"))).toBe(false);
  });

  it("needs scope submit", async () => {
    const w = makeWorld();
    const reader = await w.mint("read");
    expect((await submitUrl(w, "https://news.test/a", {}, reader.token)).status).toBe(403);
  });
});

// ---------------------------------------------------------------- email

const ALLOWED = "nick@example.com";
const CF_PASS = "Authentication-Results: mx.cloudflare.net; dkim=pass header.d=example.com; spf=pass smtp.mailfrom=example.com; dmarc=pass header.from=example.com";

function rawMail(opts: { auth?: string[]; from?: string; subject?: string; id?: string; body: string; contentType: string }): string {
  return [
    ...(opts.auth ?? [CF_PASS]),
    `From: Nick <${opts.from ?? ALLOWED}>`,
    "To: in@inkloop.nicholascharriere.com",
    `Subject: ${opts.subject ?? "Fwd: Re: Interesting article"}`,
    `Message-ID: <${opts.id ?? `m${Math.random().toString(36).slice(2)}`}@example.com>`,
    "References: <r1@example.com> <r2@example.com>",
    "MIME-Version: 1.0",
    `Content-Type: ${opts.contentType}`,
    "",
    opts.body,
  ].join("\r\n");
}

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const htmlWithImage = [
  "--b2",
  "Content-Type: text/html; charset=utf-8",
  "",
  '<html><body><p>Hello</p><img src="cid:img1@x" alt="chart"></body></html>',
  "--b2",
  "Content-Type: image/png",
  "Content-ID: <img1@x>",
  "Content-Disposition: inline",
  "Content-Transfer-Encoding: base64",
  "",
  PNG_B64,
  "--b2--",
].join("\r\n");

function attachment(name: string, type: string, content: string): string {
  return ["--b1", `Content-Type: ${type}; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, "Content-Transfer-Encoding: base64", "", btoa(content)].join("\r\n");
}

async function deliverMail(w: World, raw: string, to = "in@inkloop.nicholascharriere.com", rawSize?: number) {
  const bytes = new TextEncoder().encode(raw);
  const rejects: string[] = [];
  const msg = {
    from: "bounce@example.com",
    to,
    headers: new Headers(),
    raw: new Response(bytes).body!,
    rawSize: rawSize ?? bytes.byteLength,
    setReject: (r: string) => rejects.push(r),
    forward: async () => ({}),
    reply: async () => ({}),
  } as unknown as ForwardableEmailMessage;
  const ctx = createExecutionContext();
  await w.worker.email!(msg, w.env, ctx);
  await waitOnExecutionContext(ctx);
  return rejects;
}

async function emailItems(w: World, since: number) {
  const rows = await w.env.DB.prepare(`SELECT * FROM items WHERE source = 'email' AND created_at >= ?1 ORDER BY rowid`).bind(since).all<Record<string, any>>();
  return rows.results;
}

describe("email source", () => {
  const cfg = { email: { allow_from: ["Nick@Example.com"] } };

  it("turns an HTML body into one read item, inlining small cid images", async () => {
    const w = makeWorld({ config: cfg });
    const raw = rawMail({ id: "body-1", contentType: 'multipart/related; boundary="b2"', body: htmlWithImage });
    expect(await deliverMail(w, raw)).toEqual([]);
    const [it, ...rest] = await emailItems(w, w.clock.t);
    expect(rest).toEqual([]);
    expect(it).toMatchObject({ title: "Interesting article", kind: "email", profile: "read", content_type: "html", owner_token_id: null, source_label: `email from ${ALLOWED}` });
    expect(JSON.parse(it!.context).email).toMatchObject({ message_id: "<body-1@example.com>", references: "<r1@example.com> <r2@example.com>" });
    const stored = await (await w.env.ARTIFACTS.get(keys.source(it!.id, "html")))!.text();
    expect(stored).toContain(`src="data:image/png;base64,`);
    expect(stored).not.toContain("cid:");
    expect(w.queue.types()).toEqual(["render"]);
    // Visible to admin only.
    expect((await w.fetch(`/v1/items/${it!.id}`)).status).toBe(200);
    const t = await w.mint("read");
    expect((await w.fetch(`/v1/items/${it!.id}`, { token: t.token })).status).toBe(404);

    // Redelivery of the same Message-ID creates nothing.
    await deliverMail(w, raw);
    expect(await emailItems(w, w.clock.t)).toHaveLength(1);
  });

  it("each PDF attachment is its own item (the body is then skipped); text attachments too; +review sets the profile", async () => {
    const w = makeWorld({ config: cfg });
    const body = [
      "--b1",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "See attached.",
      attachment("Paper One.pdf", "application/pdf", "%PDF-1.7 one"),
      attachment("paper-two.PDF", "application/pdf", "%PDF-1.7 two"),
      attachment("notes.md", "text/markdown", "# Notes\n\nhi"),
      attachment("photo.jpg", "image/jpeg", "jpeg"),
      "--b1--",
    ].join("\r\n");
    expect(await deliverMail(w, rawMail({ contentType: 'multipart/mixed; boundary="b1"', body }), "in+review@inkloop.nicholascharriere.com")).toEqual([]);
    const items = await emailItems(w, w.clock.t);
    expect(items.map((i) => [i.title, i.content_type, i.profile, i.kind])).toEqual([
      ["Paper One", "pdf", "review", "document"],
      ["paper-two", "pdf", "review", "document"],
      ["notes", "markdown", "review", "document"],
    ]);
  });

  it("a plain-text message becomes a text item", async () => {
    const w = makeWorld({ config: cfg });
    await deliverMail(w, rawMail({ subject: "RE: FW: Thoughts", contentType: "text/plain; charset=utf-8", body: "Just text." }));
    expect((await emailItems(w, w.clock.t)).map((i) => [i.title, i.content_type])).toEqual([["Thoughts", "text"]]);
  });

  it("rejects unauthenticated, unlisted, oversized or empty mail and stores nothing", async () => {
    const w = makeWorld({ config: cfg });
    const text = { contentType: "text/plain", body: "hi" };
    const cases: [string, string[], string?, number?][] = [
      [rawMail({ ...text, auth: ["Authentication-Results: mx.cloudflare.net; dmarc=fail header.from=example.com", "Authentication-Results: mx.cloudflare.net; dmarc=pass"] }), ["sender not authenticated (DMARC)"]],
      [rawMail({ ...text, auth: ["Authentication-Results: evil.example; dmarc=pass", CF_PASS] }), ["sender not authenticated (DMARC)"]],
      [rawMail({ ...text, auth: [] }), ["sender not authenticated (DMARC)"]],
      [rawMail({ ...text, from: "someone@example.com" }), ["sender not allowed"]],
      [rawMail({ ...text }), ["message too large for inkloop (max 25 MiB)"], undefined, 26 * 1024 * 1024],
      [rawMail({ contentType: "text/plain", body: "" }), ["nothing readable in this message"]],
    ];
    for (const [raw, want, to, size] of cases) expect(await deliverMail(w, raw, to, size)).toEqual(want);
    expect(await deliverMail(w, rawMail(text), "sales@inkloop.nicholascharriere.com")).toEqual(["this address does not accept mail"]);
    expect(await emailItems(w, w.clock.t)).toEqual([]);
    const counters = await w.env.DB.prepare(`SELECT key, value FROM kv WHERE key LIKE 'email.rejected.%'`).all<{ key: string; value: string }>();
    expect(Object.fromEntries(counters.results.map((r) => [r.key, Number(r.value)]))).toMatchObject({ "email.rejected.dmarc": 3, "email.rejected.sender": 1 });
  });
});

// ---------------------------------------------------------------- inbox

const INBOX = "/Inkloop/inbox";

describe("Dropbox inbox source", () => {
  it("ingests supported files, moves them to processed/<date>/, leaves the rest", async () => {
    const w = makeWorld();
    w.hosts.set("blog.test", page(html("Blog post")));
    w.dbx.put(`${INBOX}/Essay.md`, "# Essay\n\nText.");
    w.dbx.put(`${INBOX}/Paper.pdf`, "%PDF-1.7 paper");
    w.dbx.put(`${INBOX}/Saved link.url`, "[InternetShortcut]\r\nURL=https://blog.test/post\r\n");
    w.dbx.put(`${INBOX}/photo.jpg`, "jpeg");
    w.dbx.put(`${INBOX}/.~lock.Essay.md#`, "lock");
    w.dbx.put(`${INBOX}/processed/2029-01-01/Old.md`, "# old");
    w.dbx.put(`/Inkloop/elsewhere/Other.md`, "# other");

    await w.cron();
    await w.drain();
    const rows = await w.env.DB.prepare(`SELECT * FROM items WHERE source = 'inbox' AND created_at >= ?1 ORDER BY title`).bind(w.clock.t).all<Record<string, any>>();
    expect(rows.results.map((r) => [r.title, r.content_type, r.profile, r.source_url])).toEqual([
      ["Essay", "markdown", "read", null],
      ["Paper", "pdf", "read", null],
      ["Saved link", "html", "read", "https://blog.test/post"],
    ]);
    const day = new Date(w.clock.t).toISOString().slice(0, 10);
    for (const name of ["Essay.md", "Paper.pdf", "Saved link.url"]) {
      expect(w.dbx.file(`${INBOX}/processed/${day}/${name}`), name).toBeDefined();
      expect(w.dbx.file(`${INBOX}/${name}`), name).toBeUndefined();
    }
    expect(w.dbx.file(`${INBOX}/photo.jpg`)).toBeDefined();
    expect(await w.env.DB.prepare(`SELECT COUNT(*) AS n FROM kv WHERE key LIKE 'inbox.skipped:%'`).first<{ n: number }>()).toEqual({ n: 1 });
    // Nothing outside the inbox's direct children was read, and nothing was deleted.
    expect(w.dbx.calls.filter((c) => c.endpoint === "files/download").map((c) => c.path).sort()).toEqual(
      [`${INBOX}/Essay.md`, `${INBOX}/Paper.pdf`, `${INBOX}/Saved link.url`].sort(),
    );
    expect(w.dbx.calls.some((c) => /delete/.test(c.endpoint))).toBe(false);

    // A webhook triggers the inbox poll too; a re-dropped file with the same name and new content is new.
    w.dbx.put(`${INBOX}/Essay.md`, "# Essay\n\nSecond draft.");
    expect((await w.hook()).status).toBe(200);
    await w.drain();
    const n = await w.env.DB.prepare(`SELECT COUNT(*) AS n FROM items WHERE source = 'inbox' AND title = 'Essay' AND created_at >= ?1`).bind(w.clock.t).first<{ n: number }>();
    expect(n!.n).toBe(2);
    expect(w.dbx.file(`${INBOX}/processed/${day}/Essay (1).md`)).toBeDefined();
  });

  it("a failed move never causes a second item", async () => {
    const w = makeWorld();
    w.dbx.put(`${INBOX}/Note.txt`, "hello");
    const realFetch = w.dbx.fetch;
    w.dbx.fetch = async (input, init) => {
      const req = input instanceof Request ? input : new Request(input, init);
      if (req.url.endsWith("/files/move_v2")) return new Response("busy", { status: 503 });
      return realFetch(req);
    };
    await w.cron();
    await w.drain();
    expect(w.dbx.file(`${INBOX}/Note.txt`)).toBeDefined();
    w.dbx.fetch = realFetch;
    await w.env.DB.prepare(`DELETE FROM kv WHERE key = 'inbox.cursor'`).run(); // force a full rescan
    await w.cron();
    await w.drain();
    const n = await w.env.DB.prepare(`SELECT COUNT(*) AS n FROM items WHERE source = 'inbox' AND title = 'Note' AND created_at >= ?1`).bind(w.clock.t).first<{ n: number }>();
    expect(n!.n).toBe(1);
    expect(w.dbx.file(`${INBOX}/Note.txt`)).toBeUndefined();
  });

  it("parses .url and .webloc shortcuts", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(shortcutUrl(enc("[InternetShortcut]\nURL=https://a.test/x?y=1\n"))).toBe("https://a.test/x?y=1");
    expect(shortcutUrl(enc('<?xml version="1.0"?><plist><dict><key>URL</key><string>https://b.test/p?a=1&amp;b=2</string></dict></plist>'))).toBe(
      "https://b.test/p?a=1&b=2",
    );
    expect(shortcutUrl(enc("bplist00Ñ\u0001\u0002SURL_\u0010\u0014https://c.test/page\u0008"))).toBe("https://c.test/page");
    expect(shortcutUrl(enc("[InternetShortcut]\nURL=file:///etc/passwd\n"))).toBeNull();
  });
});
