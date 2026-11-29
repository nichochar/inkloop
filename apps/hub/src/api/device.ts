import { DOC_ID_RE, parseDeviceFilename } from "@inkloop/core";
import { getItem, getItemByDocId, transition, type ItemRow } from "../db.ts";
import { MAX_MARK_BYTES } from "../device/dropbox.ts";
import { recordInk } from "../ink.ts";
import { HttpError, json, mediaType, readBodyCapped, readForm, readJson, type Params } from "../lib/http.ts";
import { fileUrl } from "../links.ts";
import { authenticate } from "./auth.ts";
import type { ApiCtx } from "./index.ts";

const PENDING_LINK_TTL_S = 3600;

/** Find the item a device request is about: by item id, doc id, or device file name (PDF or sidecar). */
async function resolveItem(ctx: ApiCtx, ref: { id?: string | null; doc_id?: string | null; filename?: string | null }): Promise<ItemRow> {
  let item: ItemRow | null = null;
  if (ref.id) item = await getItem(ctx.hub, ref.id);
  else if (ref.doc_id) item = DOC_ID_RE.test(ref.doc_id) ? await getItemByDocId(ctx.hub, ref.doc_id) : null;
  else if (ref.filename) {
    const parsed = parseDeviceFilename(ref.filename);
    item = parsed ? await getItemByDocId(ctx.hub, parsed.docId) : null;
  } else throw new HttpError(400, "invalid_request", "give one of id, doc_id or filename");
  if (!item) throw new HttpError(404, "not_found", "no matching item");
  return item;
}

/** PDFs waiting for the plugin to fetch (only when the plugin is the delivery transport). */
export async function pending(req: Request, _params: Params, ctx: ApiCtx): Promise<Response> {
  const { hub } = ctx;
  await authenticate(req, hub, ["device"], ctx.exec);
  const delivery = hub.config.device.delivery;
  if (delivery !== "plugin") return json({ delivery, items: [] });
  const rows = await hub.env.DB.prepare(`SELECT * FROM items WHERE status = 'rendered' ORDER BY created_at LIMIT 50`).all<ItemRow>();
  const items = await Promise.all(
    rows.results.map(async (r) => ({
      id: r.id,
      doc_id: r.doc_id,
      title: r.title,
      filename: r.device_filename,
      pages: r.pages,
      pdf_url: await fileUrl(hub, r.id, "doc.pdf", PENDING_LINK_TTL_S),
      created_at: new Date(r.created_at).toISOString(),
    })),
  );
  return json({ delivery, items });
}

/** The plugin saved the PDF on the device. */
export async function ack(req: Request, _params: Params, ctx: ApiCtx): Promise<Response> {
  await authenticate(req, ctx.hub, ["device"], ctx.exec);
  const body = (await readJson(req, 4096)) as Record<string, unknown> | null;
  const s = (k: string) => (body && typeof body[k] === "string" ? (body[k] as string) : null);
  const item = await resolveItem(ctx, { id: s("id"), doc_id: s("doc_id"), filename: s("filename") });
  if (item.status === "received") throw new HttpError(409, "not_rendered", "the PDF does not exist yet");
  await transition(ctx.hub, item.id, ["rendered"], "delivered", "plugin: saved on device", { delivered_via: "plugin" });
  const now = await getItem(ctx.hub, item.id);
  return json({ id: item.id, status: now!.status });
}

/**
 * The plugin uploads a sidecar: multipart (fields id | doc_id | filename, a
 * file part, optional done) or a raw body with the same fields as query
 * parameters. `done=true` finishes the item with this ink.
 */
export async function ink(req: Request, _params: Params, ctx: ApiCtx): Promise<Response> {
  await authenticate(req, ctx.hub, ["device"], ctx.exec);
  let fields: (k: string) => string | null;
  let bytes: Uint8Array;
  if (mediaType(req) === "multipart/form-data") {
    const form = await readForm(req, MAX_MARK_BYTES + 64 * 1024);
    const files = [...form.values()].filter((v): v is File => typeof v !== "string");
    if (files.length !== 1) throw new HttpError(400, "invalid_request", "send exactly one file part with the .mark bytes");
    bytes = new Uint8Array(await files[0]!.arrayBuffer());
    fields = (k) => {
      const v = form.get(k);
      return typeof v === "string" ? v : k === "filename" ? files[0]!.name : null;
    };
  } else {
    bytes = await readBodyCapped(req, MAX_MARK_BYTES);
    const q = new URL(req.url).searchParams;
    fields = (k) => q.get(k);
  }
  if (bytes.byteLength === 0) throw new HttpError(400, "empty_content", "the .mark body is empty");
  if (bytes.byteLength > MAX_MARK_BYTES) throw new HttpError(413, "too_large", `.mark exceeds ${MAX_MARK_BYTES} bytes`);
  const item = await resolveItem(ctx, { id: fields("id"), doc_id: fields("doc_id"), filename: fields("filename") });
  if (item.status === "cancelled") throw new HttpError(409, "cancelled", "the item is cancelled");
  const forceDone = /^(1|true|yes)$/i.test(fields("done") ?? "");
  const r = await recordInk(ctx.hub, item, bytes, { via: "plugin", ...(forceDone ? { forceDone: "plugin" as const } : {}) });
  return json({ id: item.id, sha256: r.sha256, new: r.isNew, done: r.done ?? null }, 202);
}
