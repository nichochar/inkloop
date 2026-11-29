/**
 * inkloop-api — the public Worker (agent API + Dropbox webhook doorbell).
 *
 *   POST /v1/tickets                 Bearer (submit)   -> 201 {ticket_id, status, poll_url}
 *   GET  /v1/tickets/{id}            Bearer (read:own) -> status, doc_id, reviews[]
 *   GET  /v1/tickets/{id}/review     Bearer (read:own) -> summary_markdown, verdict, files[{path,url}]
 *   GET  /v1/files/{signed}          signed R2 link (HMAC + expiry), no bearer
 *   GET  /dropbox/webhook?challenge= echo as text/plain + nosniff
 *   POST /dropbox/webhook            forward raw body + X-Dropbox-Signature to SYNC.poke()
 *
 * This Worker holds NO Dropbox credential. Signature verification happens on
 * inkloop-sync, which is the only Worker bound to DROPBOX_APP_SECRET.
 */
import { sha256Hex } from "@inkloop/shared";
import { authenticate } from "./auth";
import type { ApiEnv } from "./env";
import { error, HttpError, json, readBodyCapped } from "./http";
import { checkSubmitQuota, hit, LIMITS } from "./limits";
import { sanitizeMarkdown } from "./sanitize";
import { contentTypeFor, signKey, verifySigned } from "./signed";

export type { ApiEnv } from "./env";

interface Ctx {
  waitUntil(p: Promise<unknown>): void;
}

const TICKET_RE = /^tkt_[0-9a-f]{16}$/;

function clientIp(req: Request): string {
  return req.headers.get("cf-connecting-ip") ?? "local";
}

function baseUrl(req: Request, env: ApiEnv): string {
  return (env.PUBLIC_BASE_URL || new URL(req.url).origin).replace(/\/+$/, "");
}

function newTicketId(): string {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return "tkt_" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

// ------------------------------------------------------------------ tickets

async function createTicket(req: Request, env: ApiEnv, ctx: Ctx, now: number): Promise<Response> {
  await hit(env.DB, `ip:${clientIp(req)}:60s`, LIMITS.ipRequestsPerMinute, 60_000, now);
  const who = await authenticate(req, env.DB, "submit", now);
  await hit(env.DB, `tok:${who.tokenId}:60s`, LIMITS.tokenRequestsPerMinute, 60_000, now);

  const raw = await readBodyCapped(req, LIMITS.requestMaxBytes);
  let body: { title?: unknown; markdown?: unknown; source?: unknown };
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw new HttpError(400, "bad_json", "body must be JSON {title, markdown, source?}");
  }
  if (typeof body !== "object" || body === null) throw new HttpError(400, "bad_json", "body must be a JSON object");
  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title || title.length > LIMITS.titleMaxChars) {
    throw new HttpError(400, "bad_title", `title must be 1..${LIMITS.titleMaxChars} characters`);
  }
  if (typeof body.markdown !== "string" || !body.markdown.trim()) {
    throw new HttpError(400, "bad_markdown", "markdown must be a non-empty string");
  }
  if (new TextEncoder().encode(body.markdown).byteLength > LIMITS.markdownMaxBytes) {
    throw new HttpError(413, "markdown_too_large", `markdown must be <= ${LIMITS.markdownMaxBytes} bytes`);
  }
  let sourceJson: string | null = null;
  if (body.source !== undefined && body.source !== null) {
    if (typeof body.source !== "object" || Array.isArray(body.source)) {
      throw new HttpError(400, "bad_source", "source must be an object, e.g. {repo, pr, branch}");
    }
    sourceJson = JSON.stringify(body.source);
    if (sourceJson.length > LIMITS.sourceMaxBytes) throw new HttpError(413, "source_too_large", "source too large");
  }

  await checkSubmitQuota(env.DB, who.tokenId, now);

  const { markdown, report } = sanitizeMarkdown(body.markdown);
  const id = newTicketId();
  const bytes = new TextEncoder().encode(markdown);
  await env.ARTIFACTS.put(`submissions/${id}/plan.md`, bytes, {
    httpMetadata: { contentType: "text/markdown; charset=utf-8" },
  });
  await env.DB.prepare(
    `INSERT INTO tickets (id, token_id, title, status, source_json, md_sha256, md_bytes, created_at, updated_at)
     VALUES (?1, ?2, ?3, 'queued', ?4, ?5, ?6, ?7, ?7)`,
  )
    .bind(id, who.tokenId, title, sourceJson, await sha256Hex(bytes), bytes.byteLength, now)
    .run();

  // Typesetting + Dropbox delivery happen on inkloop-sync. A failed RPC is not
  // fatal: the sync Cron retries tickets stuck in "queued".
  ctx.waitUntil(
    Promise.resolve()
      .then(() => env.SYNC.submit(id))
      .catch((e) => console.error("SYNC.submit failed (cron will retry)", id, String(e))),
  );

  return json(
    { ticket_id: id, status: "queued", poll_url: `${baseUrl(req, env)}/v1/tickets/${id}`, sanitized: report },
    201,
    { location: `/v1/tickets/${id}` },
  );
}

interface TicketRow {
  id: string;
  token_id: string;
  title: string;
  status: string;
  doc_id: string | null;
  revision: number;
  pdf_name: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

async function loadOwnTicket(req: Request, env: ApiEnv, id: string, now: number): Promise<TicketRow> {
  await hit(env.DB, `ip:${clientIp(req)}:60s`, LIMITS.ipRequestsPerMinute, 60_000, now);
  const who = await authenticate(req, env.DB, "read:own", now);
  await hit(env.DB, `tok:${who.tokenId}:60s`, LIMITS.tokenRequestsPerMinute, 60_000, now);
  if (!TICKET_RE.test(id)) throw new HttpError(404, "not_found", "no such ticket");
  const t = await env.DB.prepare(`SELECT * FROM tickets WHERE id = ?1`).bind(id).first<TicketRow>();
  // Another token's ticket is indistinguishable from a missing one.
  if (!t || t.token_id !== who.tokenId) throw new HttpError(404, "not_found", "no such ticket");
  return t;
}

const iso = (ms: number) => new Date(ms).toISOString();

async function getTicket(req: Request, env: ApiEnv, id: string, now: number): Promise<Response> {
  const t = await loadOwnTicket(req, env, id, now);
  const { results } = await env.DB.prepare(
    `SELECT review_id, event, verdict, created_at FROM reviews WHERE ticket_id = ?1 ORDER BY created_at`,
  )
    .bind(id)
    .all<{ review_id: string; event: string; verdict: string | null; created_at: number }>();
  return json({
    ticket_id: t.id,
    title: t.title,
    status: t.status,
    doc_id: t.doc_id,
    revision: t.revision,
    pdf_name: t.pdf_name,
    error: t.error,
    created_at: iso(t.created_at),
    updated_at: iso(t.updated_at),
    reviews: results.map((r) => ({ ...r, created_at: iso(r.created_at) })),
    review_url: results.length ? `${baseUrl(req, env)}/v1/tickets/${t.id}/review` : null,
  });
}

interface Artifact {
  path: string;
}

function artifactPaths(manifest: Record<string, any>): string[] {
  const a = (manifest.artifacts ?? {}) as Record<string, Artifact | Artifact[] | null>;
  const out: string[] = [];
  for (const key of ["summary_md", "annotated_pdf", "source_md"]) {
    const v = a[key] as Artifact | null | undefined;
    if (v?.path) out.push(v.path);
  }
  for (const key of ["pair_crops", "crops", "pages"]) {
    for (const v of (a[key] as Artifact[] | undefined) ?? []) if (v?.path) out.push(v.path);
  }
  return [...new Set(out)];
}

async function getReview(req: Request, env: ApiEnv, id: string, now: number): Promise<Response> {
  const t = await loadOwnTicket(req, env, id, now);
  const wanted = new URL(req.url).searchParams.get("review_id");
  const r = await env.DB.prepare(
    wanted
      ? `SELECT * FROM reviews WHERE ticket_id = ?1 AND review_id = ?2`
      : `SELECT * FROM reviews WHERE ticket_id = ?1 ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(...(wanted ? [id, wanted] : [id]))
    .first<{
      review_id: string;
      event: string;
      verdict: string | null;
      summary_markdown: string;
      manifest_json: string;
      r2_prefix: string;
      created_at: number;
    }>();
  if (!r) {
    return json({ error: "not_reviewed", message: "no review yet; check back later", ticket_status: t.status }, 404);
  }
  const manifest = JSON.parse(r.manifest_json) as Record<string, any>;
  const base = baseUrl(req, env);
  const files = [];
  for (const path of artifactPaths(manifest)) {
    const { token, expires } = await signKey(env.FILE_SIGNING_KEY, `${r.r2_prefix}${path}`, now);
    files.push({ path, url: `${base}/v1/files/${token}`, expires_at: new Date(expires * 1000).toISOString() });
  }
  return json({
    ticket_id: t.id,
    review_id: r.review_id,
    event: r.event,
    verdict: r.verdict,
    created_at: iso(r.created_at),
    summary_markdown: r.summary_markdown,
    files,
  });
}

async function getFile(req: Request, env: ApiEnv, token: string, now: number): Promise<Response> {
  await hit(env.DB, `ip:${clientIp(req)}:60s`, LIMITS.ipRequestsPerMinute, 60_000, now);
  const key = await verifySigned(env.FILE_SIGNING_KEY, token, now);
  if (!key) return error(403, "bad_link", "invalid or expired link");
  const obj = await env.ARTIFACTS.get(key);
  if (!obj) return error(404, "not_found", "file not found (expired from storage?)");
  const name = key.slice(key.lastIndexOf("/") + 1).replace(/[^A-Za-z0-9._-]/g, "_");
  return new Response(obj.body, {
    headers: {
      "content-type": contentTypeFor(key),
      "content-disposition": `inline; filename="${name}"`,
      "cache-control": "private, max-age=300",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}

// ------------------------------------------------------------------ webhook

async function dropboxWebhook(req: Request, env: ApiEnv, ctx: Ctx, now: number): Promise<Response> {
  if (req.method === "GET") {
    const challenge = new URL(req.url).searchParams.get("challenge") ?? "";
    if (!challenge || challenge.length > 512) return error(400, "bad_challenge", "missing challenge");
    return new Response(challenge, {
      headers: { "content-type": "text/plain", "x-content-type-options": "nosniff" },
    });
  }
  await hit(env.DB, `whk:${clientIp(req)}:60s`, LIMITS.webhookPerIpPerMinute, 60_000, now);
  const raw = await readBodyCapped(req, LIMITS.webhookMaxBytes);
  const sig = req.headers.get("x-dropbox-signature");
  const body = new TextDecoder().decode(raw);
  // Acknowledge fast (Dropbox wants < 10 s); the DO coalesces pokes into one alarm.
  ctx.waitUntil(
    Promise.resolve()
      .then(() => env.SYNC.poke(body, sig))
      .catch((e) => console.error("SYNC.poke failed", String(e))),
  );
  return new Response("ok", { headers: { "content-type": "text/plain", "x-content-type-options": "nosniff" } });
}

// ------------------------------------------------------------------- router

export async function handle(req: Request, env: ApiEnv, ctx: Ctx, now = Date.now()): Promise<Response> {
  const url = new URL(req.url);
  const p = url.pathname;
  try {
    if (p === "/dropbox/webhook") {
      if (req.method !== "GET" && req.method !== "POST") return error(405, "method_not_allowed", "GET or POST");
      return await dropboxWebhook(req, env, ctx, now);
    }
    if (p === "/v1/tickets") {
      if (req.method !== "POST") return error(405, "method_not_allowed", "POST");
      return await createTicket(req, env, ctx, now);
    }
    let m = /^\/v1\/tickets\/([^/]+)$/.exec(p);
    if (m) {
      if (req.method !== "GET") return error(405, "method_not_allowed", "GET");
      return await getTicket(req, env, m[1]!, now);
    }
    m = /^\/v1\/tickets\/([^/]+)\/review$/.exec(p);
    if (m) {
      if (req.method !== "GET") return error(405, "method_not_allowed", "GET");
      return await getReview(req, env, m[1]!, now);
    }
    m = /^\/v1\/files\/([A-Za-z0-9_.-]+)$/.exec(p);
    if (m) {
      if (req.method !== "GET" && req.method !== "HEAD") return error(405, "method_not_allowed", "GET");
      return await getFile(req, env, m[1]!, now);
    }
    if (p === "/" || p === "/healthz") return json({ service: "inkloop-api", ok: true });
    return error(404, "not_found", "no such route");
  } catch (e) {
    if (e instanceof HttpError) return e.toResponse();
    console.error("unhandled", p, e instanceof Error ? e.message : String(e));
    return error(500, "internal", "internal error");
  }
}

export default {
  fetch(req: Request, env: ApiEnv, ctx: ExecutionContext): Promise<Response> {
    return handle(req, env, ctx);
  },
} satisfies ExportedHandler<ApiEnv>;
