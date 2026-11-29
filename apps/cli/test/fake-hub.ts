import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** The hub's error shape. */
const err = (status: number, code: string, message: string, details: Record<string, unknown> = {}) =>
  Response.json({ error: { code, message, ...details } }, { status });

export interface Recorded {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  json?: unknown;
  form?: FormData;
}

export interface FakeItem {
  id: string;
  doc_id: string;
  title: string;
  kind: string;
  profile: string;
  status: string;
  revision: number;
  thread_key: string | null;
  source: string;
  source_label: string | null;
  pages: number | null;
  device_filename: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
  review_id: string | null;
  events: { at: string; type: string; detail?: string }[];
  deliveries: { sink: string; state: string; attempts: number; error: string | null }[];
}

export const TOKEN = "ilk_test_token";
export const ADMIN = "ilk_admin_token";
export const PDF = new TextEncoder().encode("%PDF-1.7 fake annotated pdf");
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

export function makeReview(itemId: string, reviewId = "rev_1", withNotes = false) {
  return {
    schema: "inkloop.review.v2",
    review_id: reviewId,
    item_id: itemId,
    created_at: "2026-11-29T10:00:00.000Z",
    doc: { doc_id: "a1b2c3", title: "Plan", kind: "plan", profile: "review", revision: 1, pages: 2 },
    context: { repo: "o/r", pr: 7 },
    done_via: "done_box",
    mark_sha256: "abc",
    fields: [],
    annotations: [
      {
        id: "a1",
        kind: "circle",
        intent: "question",
        confidence: "high",
        source: "models:agree",
        target: { page: 1, quote: "retry", quote_verified: true, region_pt: { x: 1, y: 2, w: 3, h: 4 } },
        note: { text: "why 5?", confidence: "medium", source: "models:agree", alternatives: [] },
        cluster_ids: ["c1"],
        crop: "a1.png",
      },
    ],
    unclassified: [],
    summary_markdown: "# Review of Plan\n\n- a1: circled\n",
    generator: { mode: "two-model", models: ["m1", "m2"], version: "1" },
    artifacts: {
      annotated_pdf: "annotated.pdf",
      summary: "summary.md",
      ...(withNotes ? { notes: "notes.md" } : {}),
      crops: ["a1.png", "f-ans1.png"],
    },
  };
}

/**
 * Enough of the hub for the CLI: bearer auth, the error shape, JSON and
 * multipart submit with Idempotency-Key, items, review with signed and
 * unsigned file links, tokens, whoami and healthz.
 */
export class FakeHub {
  server!: Server;
  url = "";
  requests: Recorded[] = [];
  items = new Map<string, FakeItem>();
  reviews = new Map<string, ReturnType<typeof makeReview>>();
  idem = new Map<string, string>();
  /** Set to false to simulate a hub without the whoami route. */
  hasWhoami = true;
  /** Makes /healthz answer 503 with this reason, like a hub with an invalid INKLOOP_CONFIG. */
  configError: string | null = null;
  rateLimited = false;
  /** Origin to use in signed links; lets a test check the token never leaves the hub. */
  linkOrigin = "";
  private seq = 0;

  async start(): Promise<this> {
    this.server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const request = new Request(`http://${req.headers.host}${req.url}`, {
        method: req.method,
        headers,
        ...(body.length ? { body } : {}),
      });
      const out = await this.handle(request);
      const outHeaders: Record<string, string> = {};
      out.headers.forEach((v, k) => (outHeaders[k] = v));
      res.writeHead(out.status, outHeaders);
      res.end(Buffer.from(await out.arrayBuffer()));
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    this.linkOrigin ||= this.url;
    return this;
  }

  stop(): Promise<void> {
    return new Promise((r) => this.server.close(() => r()));
  }

  addItem(over: Partial<FakeItem> = {}): FakeItem {
    const id = over.id ?? `itm_${String(++this.seq).padStart(4, "0")}`;
    const item: FakeItem = {
      id,
      doc_id: "a1b2c3",
      title: "Plan",
      kind: "plan",
      profile: "review",
      status: "delivered",
      revision: 1,
      thread_key: null,
      source: "api",
      source_label: null,
      pages: 2,
      device_filename: "Plan [a1b2c3].pdf",
      error: null,
      created_at: new Date(Date.now() - 3 * 3600_000).toISOString(),
      updated_at: new Date(Date.now() - 3600_000).toISOString(),
      review_id: null,
      events: [{ at: new Date(Date.now() - 3 * 3600_000).toISOString(), type: "received" }],
      deliveries: [],
      ...over,
    };
    this.items.set(id, item);
    return item;
  }

  addReview(itemId: string, withNotes = false) {
    const r = makeReview(itemId, "rev_1", withNotes);
    this.reviews.set(itemId, r);
    const item = this.items.get(itemId)!;
    item.review_id = r.review_id;
    item.status = "reviewed";
    return r;
  }

  private async handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const rec: Recorded = { method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers };
    this.requests.push(rec);
    const p = url.pathname;

    if (p === "/healthz") {
      if (this.configError) {
        return Response.json(
          { ok: false, errors: [this.configError], config: { ok: false, error: this.configError }, db: { ok: true, polls: {} }, integrations: {}, unconfigured: [] },
          { status: 503 },
        );
      }
      return Response.json({
        ok: true,
        errors: [],
        config: {
          ok: true,
          delivery: "dropbox",
          device_folder: "/Supernote/Document/Inkloop",
          inbox_folder: "/Inkloop/inbox",
          sinks: { github_pr_comment: "github_pr_comment", dropbox_folder: "dropbox_folder", inbox: "notion" },
          routes: { review: [], read: ["inbox"] },
          dropbox_webhook: "signed",
        },
        db: { ok: true, polls: {} },
        integrations: { dropbox: true, anthropic: true, notion: true, gemini: false },
        unconfigured: ["GEMINI_API_KEY"],
      });
    }

    if (this.rateLimited) {
      return new Response(JSON.stringify({ error: { code: "rate_limited", message: "rate limit exceeded (120 per 60 s)", retry_after: 42 } }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "42" },
      });
    }

    const fileMatch = /^\/v1\/items\/([^/]+)\/files\/(.+)$/.exec(p);
    if (fileMatch && url.searchParams.has("sig")) {
      if (url.searchParams.get("sig") !== "good") return err(403, "bad_signature", "link signature is invalid or expired");
      return this.file(fileMatch[2]!);
    }

    const auth = req.headers.get("authorization");
    const token = auth?.startsWith("Bearer ") ? auth.slice(7) : undefined;
    if (!token) return err(401, "unauthorized", "missing or malformed bearer token");
    if (token !== TOKEN && token !== ADMIN) return err(401, "unauthorized", "unknown, expired or revoked token");
    const admin = token === ADMIN;

    if (fileMatch) return this.file(fileMatch[2]!);

    if (p === "/v1/whoami" && req.method === "GET") {
      if (!this.hasWhoami) return err(404, "not_found", "no such route");
      return Response.json(
        admin
          ? { token_id: null, name: "bootstrap-admin", scopes: ["submit", "read", "device", "admin"], admin: true }
          : { token_id: "tok_1", name: "laptop", scopes: ["submit", "read"], admin: false },
      );
    }

    if (p === "/v1/items" && req.method === "POST") {
      const ct = req.headers.get("content-type") ?? "";
      let meta: Record<string, unknown>;
      let contentType: string;
      if (ct.startsWith("application/json")) {
        rec.json = await req.json();
        meta = rec.json as Record<string, unknown>;
        contentType = ["markdown", "html", "text", "url", "pdf_base64"].find((k) => k in meta) ?? "?";
      } else if (ct.startsWith("multipart/form-data")) {
        rec.form = await req.formData();
        meta = { title: rec.form.get("title") ?? undefined, profile: rec.form.get("profile") };
        const file = rec.form.get("file");
        contentType = file instanceof File ? file.name.split(".").pop()! : "?";
      } else {
        return err(415, "unsupported_media_type", "send application/json or multipart/form-data");
      }
      // Like the hub: URLs dedupe on the URL, other content on Idempotency-Key.
      const key = contentType === "url" ? `url:${String(meta.url)}` : req.headers.get("idempotency-key");
      const prior = key ? this.idem.get(key) : undefined;
      if (prior) {
        const it = this.items.get(prior)!;
        return Response.json({ id: it.id, doc_id: it.doc_id, status: it.status, status_url: `${this.url}/v1/items/${it.id}`, duplicate: true });
      }
      const it = this.addItem({
        status: "received",
        title: String(meta.title ?? "Untitled"),
        profile: String(meta.profile ?? (contentType === "url" ? "read" : "review")),
      });
      if (key) this.idem.set(key, it.id);
      return Response.json({ id: it.id, doc_id: it.doc_id, status: it.status, status_url: `${this.url}/v1/items/${it.id}`, duplicate: false }, { status: 202 });
    }

    if (p === "/v1/items" && req.method === "GET") {
      const status = url.searchParams.get("status");
      const items = [...this.items.values()]
        .filter((i) => !status || i.status === status)
        .map(({ events: _e, deliveries: _d, ...v }) => v);
      return Response.json({ items, next_before: null });
    }

    const m = /^\/v1\/items\/([^/]+)(?:\/(done|cancel|review))?$/.exec(p);
    if (m) {
      const item = this.items.get(m[1]!);
      if (!item) return err(404, "not_found", `no item ${m[1]}`);
      const action = m[2];
      if (!action && req.method === "GET") return Response.json(item);
      if (action === "cancel" && req.method === "POST") {
        if (item.status === "reviewed") return err(409, "not_cancellable", "an item in status reviewed cannot be cancelled");
        item.status = "cancelled";
        return Response.json({ id: item.id, status: "cancelled" });
      }
      if (action === "done" && req.method === "POST") {
        if (item.status === "delivered") return err(409, "no_ink", "no ink has been seen for this item yet");
        return Response.json({ id: item.id, review_id: null, state: "started" }, { status: 202 });
      }
      if (action === "review" && req.method === "GET") {
        const r = this.reviews.get(item.id);
        if (!r) return err(404, "no_review", `no review yet (status ${item.status})`, { status: item.status });
        if (url.searchParams.get("format") === "md") {
          return new Response(r.summary_markdown, { headers: { "content-type": "text/markdown; charset=utf-8" } });
        }
        const base = `${this.url}/v1/items/${item.id}/files/reviews/${r.review_id}`;
        const signed = `${this.linkOrigin}/v1/items/${item.id}/files/reviews/${r.review_id}`;
        return Response.json({
          ...r,
          links: {
            status_url: `${this.url}/v1/items/${item.id}`,
            annotated_pdf_url: `${signed}/annotated.pdf?exp=1&sig=good`,
            // Unsigned (hub without FILE_SIGNING_KEY): needs the bearer token.
            notes_url: `${base}/notes.md`,
            crops: Object.fromEntries(r.artifacts.crops.map((c) => [c, `${base}/crops/${c}`])),
            expires_at: null,
          },
        });
      }
    }

    if (p === "/v1/tokens" && req.method === "POST") {
      if (!admin) return err(403, "forbidden", "token needs scope admin");
      rec.json = await req.json();
      const b = rec.json as { name: string; scopes: string[] };
      return Response.json({ id: "tok_new", token: "ilk_freshly_minted", name: b.name, scopes: b.scopes, expires_at: null }, { status: 201 });
    }
    const tm = /^\/v1\/tokens\/([^/]+)$/.exec(p);
    if (tm && req.method === "DELETE") {
      if (!admin) return err(403, "forbidden", "token needs scope admin");
      if (tm[1] !== "tok_1") return err(404, "not_found", `no active token ${tm[1]}`);
      return Response.json({ id: tm[1], revoked: true });
    }
    return err(404, "not_found", "no such route");
  }

  private file(path: string): Response {
    if (path.endsWith(".pdf")) return new Response(PDF, { headers: { "content-type": "application/pdf" } });
    if (path.endsWith(".png")) return new Response(PNG, { headers: { "content-type": "image/png" } });
    if (path.endsWith("notes.md")) return new Response("# Notes\n", { headers: { "content-type": "text/markdown" } });
    return err(404, "not_found", "no such file");
  }
}
