import {
  ItemStatus,
  keys,
  MAX_PDF_BYTES,
  MAX_SOURCE_BYTES,
  Profile,
  Review,
  sha256Hex,
  SubmitRequest,
  type ContentType,
  type ItemView,
  type SubmitResponse,
} from "@inkloop/core";
import { getItem, itemView, transition, type ItemRow } from "../db.ts";
import { requestDone } from "../ink.ts";
import { createItem, deriveTitle, type IntakeResult } from "../intake.ts";
import { sinkProblem } from "../routing.ts";
import { ingestUrl, normalizeUrl, UrlRejected } from "../sources/url.ts";
import { base64ToBytes } from "../lib/crypto.ts";
import { HttpError, json, mediaType, readForm, readJson, text, type Params } from "../lib/http.ts";
import { contentTypeFor, DEFAULT_LINK_TTL_S, FILE_PATH_RE, verifyFileSig } from "../lib/signed.ts";
import { fileUrl, reviewFilePath, reviewLinks, type ReviewLinks } from "../links.ts";
import { authenticate, canSee, isAdmin, requireScope, type Principal } from "./auth.ts";
import type { Hub } from "../context.ts";
import type { ApiCtx } from "./index.ts";
import { hit, LIMITS } from "./limits.ts";

const MAX_CONTEXT_BYTES = 16 * 1024;
/**
 * PDFs inside JSON (`pdf_base64`) are held three times over while parsing
 * (body, string, bytes); bigger PDFs go as a multipart file part.
 */
export const MAX_JSON_PDF_BYTES = 5 * 1024 * 1024;
/** A JSON envelope around the largest base64 PDF (or a heavily escaped 512 KB markdown). */
const MAX_JSON_BYTES = Math.ceil(MAX_JSON_PDF_BYTES / 3) * 4 + 4 * 1024 * 1024;
const MAX_MULTIPART_BYTES = MAX_PDF_BYTES + 256 * 1024;
const MAX_IDEMPOTENCY_KEY = 200;

const FILE_TYPES: Record<string, ContentType> = {
  md: "markdown",
  markdown: "markdown",
  txt: "text",
  html: "html",
  htm: "html",
  pdf: "pdf",
};

const enc = new TextEncoder();

function badRequest(code: string, message: string, details: Record<string, unknown> = {}): HttpError {
  return new HttpError(400, code, message, details);
}

function zodDetails(issues: readonly { path: PropertyKey[]; message: string }[]) {
  return { issues: issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message })) };
}

async function loadVisible(hub: Hub, p: Principal, id: string): Promise<ItemRow> {
  const item = await getItem(hub, id);
  // Invisible items are reported as missing so ids cannot be probed.
  if (!item || !canSee(p, item)) throw new HttpError(404, "not_found", `no item ${id}`);
  return item;
}

type SubmitMeta = Omit<SubmitRequest, "markdown" | "html" | "text" | "url" | "pdf_base64">;

export type ParsedSubmit =
  | { meta: SubmitMeta; url?: undefined; contentType: ContentType; body: Uint8Array; fileName?: string }
  | { meta: SubmitMeta; url: string };

function checkSize(contentType: ContentType, body: Uint8Array): void {
  const max = contentType === "pdf" ? MAX_PDF_BYTES : MAX_SOURCE_BYTES;
  if (body.byteLength > max) throw new HttpError(413, "too_large", `${contentType} content exceeds ${max} bytes`);
  if (body.byteLength === 0) throw badRequest("empty_content", "content is empty");
  if (contentType === "pdf" && new TextDecoder().decode(body.subarray(0, 5)) !== "%PDF-") {
    throw badRequest("not_a_pdf", "content does not start with %PDF-");
  }
}

function fromRequest(r: SubmitRequest): ParsedSubmit {
  const { markdown, html, text: plain, url, pdf_base64, ...meta } = r;
  if (url !== undefined) return { meta, url };
  if (pdf_base64 !== undefined) {
    if (Math.floor((pdf_base64.length * 3) / 4) > MAX_JSON_PDF_BYTES + 3) {
      throw new HttpError(413, "too_large", `pdf_base64 is limited to ${MAX_JSON_PDF_BYTES} bytes; upload larger PDFs as a multipart file part (inkloop send does)`);
    }
    const body = base64ToBytes(pdf_base64);
    if (!body) throw badRequest("bad_base64", "pdf_base64 is not valid base64");
    if (body.byteLength > MAX_JSON_PDF_BYTES) {
      throw new HttpError(413, "too_large", `pdf_base64 is limited to ${MAX_JSON_PDF_BYTES} bytes; upload larger PDFs as a multipart file part (inkloop send does)`);
    }
    return { meta, contentType: "pdf", body };
  }
  if (markdown !== undefined) return { meta, contentType: "markdown", body: enc.encode(markdown) };
  if (html !== undefined) return { meta, contentType: "html", body: enc.encode(html) };
  return { meta, contentType: "text", body: enc.encode(plain ?? "") };
}

/** Validate a submit body (`POST /v1/items` JSON, or the MCP `send_to_tablet` arguments). */
export function parseSubmit(raw: unknown): ParsedSubmit {
  const r = SubmitRequest.safeParse(raw);
  if (!r.success) throw badRequest("invalid_request", "request body does not match the submit schema", zodDetails(r.error.issues));
  return fromRequest(r.data);
}

async function parseJsonSubmit(req: Request): Promise<ParsedSubmit> {
  return parseSubmit(await readJson(req, MAX_JSON_BYTES));
}

async function parseMultipartSubmit(req: Request): Promise<ParsedSubmit> {
  const form = await readForm(req, MAX_MULTIPART_BYTES);
  const files = [...form.values()].filter((v): v is File => typeof v !== "string");
  if (files.length !== 1) throw badRequest("invalid_request", "multipart submit needs exactly one file part");
  const file = files[0]!;
  const ext = file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase();
  const contentType = FILE_TYPES[ext];
  if (!file.name.includes(".") || !contentType) {
    throw badRequest("unsupported_file", `file must be one of .${Object.keys(FILE_TYPES).join(", .")}`);
  }
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" && v !== "" ? v : undefined;
  };
  const replyTo = form.getAll("reply_to").flatMap((v) => (typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : []));
  let context: unknown;
  const ctxRaw = str("context");
  if (ctxRaw !== undefined) {
    try {
      context = JSON.parse(ctxRaw);
    } catch {
      throw badRequest("invalid_request", "context must be a JSON object");
    }
  }
  // Metadata is validated by the same schema as JSON submits; the empty text
  // stands in for the file so the "exactly one content field" rule passes.
  const r = SubmitRequest.safeParse({
    title: str("title"),
    kind: str("kind"),
    profile: str("profile"),
    reply_to: replyTo.length ? replyTo : undefined,
    context,
    thread_key: str("thread_key"),
    source_label: str("source_label"),
    text: "",
  });
  if (!r.success) throw badRequest("invalid_request", "form fields do not match the submit schema", zodDetails(r.error.issues));
  const { text: _placeholder, ...meta } = r.data;
  if (file.size > (contentType === "pdf" ? MAX_PDF_BYTES : MAX_SOURCE_BYTES)) {
    throw new HttpError(413, "too_large", `${contentType} content exceeds the size limit`);
  }
  return { meta, contentType, body: new Uint8Array(await file.arrayBuffer()), fileName: file.name };
}

export async function submit(req: Request, _params: Params, ctx: ApiCtx): Promise<Response> {
  const { hub } = ctx;
  const p = await authenticate(req, hub, ["submit"], ctx.exec);
  const key = req.headers.get("idempotency-key");
  // The key is checked before the body is read, as it always was.
  checkIdempotencyKey(key);
  const mt = mediaType(req);
  let parsed: ParsedSubmit;
  if (mt === "application/json") parsed = await parseJsonSubmit(req);
  else if (mt === "multipart/form-data") parsed = await parseMultipartSubmit(req);
  else throw new HttpError(415, "unsupported_media_type", "send application/json or multipart/form-data");
  const result = await submitItem(hub, p, parsed, key);
  return json(submitView(hub, result), result.duplicate ? 200 : 202, { location: statusUrl(hub, result.item.id) });
}

function checkIdempotencyKey(key: string | null): void {
  if (key !== null && (key.length === 0 || key.length > MAX_IDEMPOTENCY_KEY || !/^[\x21-\x7e]+$/.test(key))) {
    throw badRequest("bad_idempotency_key", `Idempotency-Key must be 1-${MAX_IDEMPOTENCY_KEY} printable ASCII characters`);
  }
}

/**
 * Create an item from a parsed submit: the one path for `POST /v1/items` and
 * the MCP `send_to_tablet` tool, so scopes, limits, sink checks, sizes and
 * idempotency are the same for both.
 */
export async function submitItem(hub: Hub, p: Principal, parsed: ParsedSubmit, key: string | null): Promise<IntakeResult> {
  requireScope(p, ["submit"]);
  await hit(hub, `submit:${p.key}`, LIMITS.submitsPerTokenPerDay, 86_400_000);
  checkIdempotencyKey(key);
  const { meta } = parsed;
  const replyTo = [...new Set(meta.reply_to ?? [])];
  const unknown = replyTo.filter((s) => !hub.sinks[s]);
  if (unknown.length) {
    throw badRequest("unknown_sink", `unknown sink${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}`, {
      valid: Object.keys(hub.sinks),
    });
  }
  for (const name of replyTo) {
    const problem = sinkProblem(hub.sinks[name]!, hub.env);
    if (problem) throw badRequest("sink_unusable", `sink ${name} cannot deliver: ${problem}`, { sink: name });
  }
  if (meta.context !== undefined && enc.encode(JSON.stringify(meta.context)).byteLength > MAX_CONTEXT_BYTES) {
    throw new HttpError(413, "too_large", `context exceeds ${MAX_CONTEXT_BYTES} bytes`);
  }

  if (parsed.url !== undefined) return submitUrl(hub, p, meta, replyTo, parsed.url);
  const { contentType, body } = parsed;
  checkSize(contentType, body);

  const fallbackTitle = parsed.fileName ? parsed.fileName.replace(/\.[^.]+$/, "") : "Untitled";
  const title = meta.title ?? deriveTitle(contentType, body, fallbackTitle);
  const profile = meta.profile ?? "review";
  const requestHash = await sha256Hex(JSON.stringify({ meta, contentType, content: await sha256Hex(body) }));

  const result = await createItem(hub, {
    source: "api",
    ...(key ? { externalId: `${p.key}:${key}`, requestHash } : {}),
    title,
    titleDerived: meta.title === undefined,
    kind: meta.kind ?? (profile === "read" ? "article" : "document"),
    profile,
    contentType,
    body,
    replyTo,
    ...(meta.context !== undefined ? { context: meta.context } : {}),
    ...(meta.thread_key ? { threadKey: meta.thread_key } : {}),
    ...(meta.source_label ? { sourceLabel: meta.source_label } : {}),
    ownerTokenId: p.tokenId,
  });
  if (result.duplicate && !result.sameRequest) {
    throw new HttpError(409, "idempotency_conflict", "this Idempotency-Key was used with a different request", { id: result.item.id });
  }
  return result;
}

const statusUrl = (hub: Hub, id: string) => `${hub.config.public_base_url}/v1/items/${id}`;

export function submitView(hub: Hub, result: IntakeResult): SubmitResponse {
  return {
    id: result.item.id,
    doc_id: result.item.doc_id,
    status: result.item.status,
    status_url: statusUrl(hub, result.item.id),
    duplicate: result.duplicate,
  };
}

/**
 * URL submissions dedupe on the normalised URL per token (Idempotency-Key is
 * not needed): sending a link again returns the existing item.
 */
async function submitUrl(hub: Hub, p: Principal, meta: SubmitMeta, replyTo: string[], url: string): Promise<IntakeResult> {
  try {
    return await ingestUrl(hub, {
      url,
      source: "url",
      externalId: `${p.key}:${normalizeUrl(url)}`,
      ownerTokenId: p.tokenId,
      ...(meta.title ? { title: meta.title } : {}),
      profile: meta.profile ?? "read",
      kind: meta.kind ?? "article",
      replyTo,
      ...(meta.context !== undefined ? { context: meta.context } : {}),
      ...(meta.thread_key ? { threadKey: meta.thread_key } : {}),
      ...(meta.source_label ? { sourceLabel: meta.source_label } : {}),
    });
  } catch (e) {
    if (e instanceof UrlRejected) throw new HttpError(e.status, e.code, e.message);
    throw e;
  }
}

export async function list(req: Request, _params: Params, ctx: ApiCtx): Promise<Response> {
  const p = await authenticate(req, ctx.hub, ["read"], ctx.exec);
  const q = new URL(req.url).searchParams;
  const before = q.get("before");
  if (before !== null && !/^\d{1,15}$/.test(before)) throw badRequest("invalid_request", "before must be a unix ms timestamp");
  const limitRaw = Number(q.get("limit") ?? "50");
  return json(
    await listItems(ctx.hub, p, {
      status: q.get("status"),
      profile: q.get("profile"),
      before: before === null ? null : Number(before),
      limit: Number.isInteger(limitRaw) && limitRaw > 0 ? limitRaw : 50,
    }),
  );
}

export interface ListQuery {
  status?: string | null;
  profile?: string | null;
  /** Unix ms: only items created before this (paging). */
  before?: number | null;
  /** 1-200, default 50. */
  limit?: number;
}

/** Items the principal can see, newest first. */
export async function listItems(hub: Hub, p: Principal, q: ListQuery): Promise<{ items: ItemView[]; next_before: number | null }> {
  requireScope(p, ["read"]);
  const where: string[] = [];
  const binds: unknown[] = [];
  const add = (clause: string, v: unknown) => {
    binds.push(v);
    where.push(clause.replace("?", `?${binds.length}`));
  };
  if (!isAdmin(p) && !p.seesAll) add("owner_token_id = ?", p.tokenId);
  if (q.status != null) {
    if (!ItemStatus.safeParse(q.status).success) throw badRequest("invalid_request", `unknown status ${q.status}`);
    add("status = ?", q.status);
  }
  if (q.profile != null) {
    if (!Profile.safeParse(q.profile).success) throw badRequest("invalid_request", `unknown profile ${q.profile}`);
    add("profile = ?", q.profile);
  }
  if (q.before != null) {
    if (!Number.isSafeInteger(q.before) || q.before < 0) throw badRequest("invalid_request", "before must be a unix ms timestamp");
    add("created_at < ?", q.before);
  }
  const limit = q.limit !== undefined && Number.isInteger(q.limit) && q.limit > 0 ? Math.min(q.limit, 200) : 50;
  const rows = await hub.env.DB.prepare(
    `SELECT * FROM items ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC LIMIT ${limit}`,
  )
    .bind(...binds)
    .all<ItemRow>();
  const items = await Promise.all(rows.results.map((r) => itemView(hub, r, false)));
  const last = rows.results[rows.results.length - 1];
  return { items, next_before: rows.results.length === limit && last ? last.created_at : null };
}

export async function get(req: Request, params: Params, ctx: ApiCtx): Promise<Response> {
  const p = await authenticate(req, ctx.hub, ["read"], ctx.exec);
  return json(await getItemDetail(ctx.hub, p, params.id!));
}

/** Status, event trail and deliveries of one item the principal can see. */
export async function getItemDetail(hub: Hub, p: Principal, id: string): Promise<ItemView> {
  requireScope(p, ["read"]);
  return itemView(hub, await loadVisible(hub, p, id), true);
}

export async function done(req: Request, params: Params, ctx: ApiCtx): Promise<Response> {
  const p = await authenticate(req, ctx.hub, ["submit"], ctx.exec);
  const item = await loadVisible(ctx.hub, p, params.id!);
  const r = await requestDone(ctx.hub, item, "api");
  if (r.state === "no_ink") throw new HttpError(409, "no_ink", "no ink has been seen for this item yet");
  if (r.state === "cancelled") throw new HttpError(409, "cancelled", "the item is cancelled");
  return json({ id: item.id, review_id: r.review_id, state: r.state }, r.state === "ready" ? 200 : 202);
}

export async function cancel(req: Request, params: Params, ctx: ApiCtx): Promise<Response> {
  const p = await authenticate(req, ctx.hub, ["submit"], ctx.exec);
  return json(await cancelItem(ctx.hub, p, params.id!));
}

export async function cancelItem(hub: Hub, p: Principal, id: string): Promise<{ id: string; status: "cancelled" }> {
  requireScope(p, ["submit"]);
  const item = await loadVisible(hub, p, id);
  if (item.status === "cancelled") return { id: item.id, status: "cancelled" };
  const moved = await transition(hub, item.id, ["received", "rendered", "delivered", "annotating", "done"], "cancelled", `by ${p.name}`);
  if (!moved) throw new HttpError(409, "not_cancellable", `an item in status ${item.status} cannot be cancelled`);
  return { id: item.id, status: "cancelled" };
}

export async function review(req: Request, params: Params, ctx: ApiCtx): Promise<Response> {
  const { hub } = ctx;
  const p = await authenticate(req, hub, ["read"], ctx.exec);
  const format = new URL(req.url).searchParams.get("format");
  if (format === "md") return text(await reviewSummary(hub, p, params.id!), 200, "text/markdown; charset=utf-8");
  if (format !== null && format !== "json") throw badRequest("invalid_request", "format must be json or md");
  const { review: rev, links } = await loadReview(hub, p, params.id!);
  return json({ ...rev, links });
}

async function itemWithReview(hub: Hub, p: Principal, id: string): Promise<ItemRow & { review_id: string }> {
  requireScope(p, ["read"]);
  const item = await loadVisible(hub, p, id);
  if (!item.review_id) throw new HttpError(404, "no_review", `no review yet (status ${item.status})`, { status: item.status });
  return item as ItemRow & { review_id: string };
}

/** The latest review's paste-ready summary (`summary.md`). Throws 404 `no_review` until one exists. */
export async function reviewSummary(hub: Hub, p: Principal, id: string): Promise<string> {
  const item = await itemWithReview(hub, p, id);
  const md = await hub.env.ARTIFACTS.get(keys.summary(item.id, item.review_id));
  if (!md) throw new HttpError(404, "not_found", "summary.md is missing");
  return md.text();
}

export interface LoadedReview {
  item: ItemRow & { review_id: string };
  review: Review;
  links: ReviewLinks & { crops: Record<string, string> };
}

/** The latest review with its links (crops signed when FILE_SIGNING_KEY is set). Throws 404 `no_review` until one exists. */
export async function loadReview(hub: Hub, p: Principal, id: string): Promise<LoadedReview> {
  const item = await itemWithReview(hub, p, id);
  const obj = await hub.env.ARTIFACTS.get(keys.review(item.id, item.review_id));
  if (!obj) throw new HttpError(404, "not_found", "review.json is missing");
  const rev = Review.parse(await obj.json());
  const crops: Record<string, string> = {};
  for (const name of rev.artifacts.crops) {
    crops[name] = await fileUrl(hub, item.id, reviewFilePath(item.id, item.review_id, `crops/${name}`), DEFAULT_LINK_TTL_S);
  }
  return { item, review: rev, links: { ...(await reviewLinks(hub, item.id, item.review_id, DEFAULT_LINK_TTL_S)), crops } };
}

/**
 * Item files. A valid signature (`exp` + `sig`) is enough on its own; otherwise
 * a bearer token with `read` on the item, or `device` for the PDF only.
 */
export async function file(req: Request, params: Params, ctx: ApiCtx): Promise<Response> {
  const { hub } = ctx;
  const id = params.id!;
  const path = params["*"]!;
  if (!FILE_PATH_RE.test(path)) throw new HttpError(404, "not_found", "no such file");
  const q = new URL(req.url).searchParams;
  const signed = q.has("sig") && (await verifyFileSig(hub.env.FILE_SIGNING_KEY ?? "", id, path, q.get("exp"), q.get("sig"), hub.now()));
  if (q.has("sig") && !signed) throw new HttpError(403, "bad_signature", "link signature is invalid or expired");
  if (!signed) {
    const p = await authenticate(req, hub, ["read", "device"], ctx.exec);
    const item = await getItem(hub, id);
    const deviceOnly = !p.scopes.has("read") && !isAdmin(p);
    const ok = item && (deviceOnly ? path === "doc.pdf" : canSee(p, item));
    if (!ok) throw new HttpError(404, "not_found", "no such file");
  }
  const obj = await hub.env.ARTIFACTS.get(keys.itemPrefix(id) + path);
  if (!obj) throw new HttpError(404, "not_found", "no such file");
  return new Response(req.method === "HEAD" ? null : obj.body, {
    headers: {
      "content-type": contentTypeFor(path),
      "content-length": String(obj.size),
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": signed ? "private, max-age=300" : "private, no-store",
      etag: obj.httpEtag,
    },
  });
}
