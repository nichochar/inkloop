import { z } from "zod";
import { sanitizeTitle } from "@inkloop/core";
import type { Hub } from "../context.ts";
import { errorMessage } from "../errors.ts";
import { fileUrl, reviewFilePath } from "../links.ts";
import { MAX_LINK_TTL_S } from "../lib/signed.ts";
import { markdownToBlocks, paragraph, type Block } from "./notion-blocks.ts";
import { defineSink, type SinkResult } from "./types.ts";

const API = "https://api.notion.com/v1";
/** Current API version (checked against developers.notion.com, 2026-11): `in_trash` replaced `archived`. */
export const NOTION_VERSION = "2026-03-11";
const TIMEOUT_MS = 20_000;
/** Single-part File Upload limit. */
const MAX_UPLOAD = 20 * 1024 * 1024;
const CHILDREN_PER_REQUEST = 100;

const Options = z.object({
  type: z.literal("notion"),
  /** The page new pages go under ("AI inbox"); shared with the integration. 32 hex digits, dashes optional. */
  parent_page_id: z
    .string()
    .transform((s) => s.replace(/-/g, "").toLowerCase())
    .refine((s) => /^[0-9a-f]{32}$/.test(s), { message: "parent_page_id must be a Notion page id (32 hex digits)" }),
});

class NotionError extends Error {
  constructor(
    readonly result: SinkResult,
    readonly status = 0,
  ) {
    super(result.error);
  }
}

async function notion(hub: Hub, method: string, path: string, body?: unknown | FormData): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await hub.deps.fetch(API + path, {
      method,
      headers: {
        authorization: `Bearer ${hub.env.NOTION_TOKEN}`,
        "notion-version": NOTION_VERSION,
        // FormData sets its own multipart boundary.
        ...(body !== undefined && !(body instanceof FormData) ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new NotionError({ ok: false, retryable: true, error: `Notion request failed: ${errorMessage(e)}` });
  }
  if (res.ok) return (await res.json()) as Record<string, unknown>;
  let message = "";
  try {
    message = ((await res.json()) as { message?: string }).message ?? "";
  } catch {
    // Not JSON.
  }
  const error = `Notion ${method} ${path.split("?")[0]} answered HTTP ${res.status}${message ? `: ${message.slice(0, 200)}` : ""}`;
  // 409 is a write conflict Notion asks clients to retry.
  const retryable = res.status === 429 || res.status === 409 || res.status >= 500;
  const after = Number(res.headers.get("retry-after"));
  throw new NotionError({ ok: false, retryable, error, ...(retryable && after > 0 ? { retryAfterSeconds: after } : {}) }, res.status);
}

/** Create a File Upload, send the bytes, return its id for a `pdf` block. */
async function uploadPdf(hub: Hub, name: string, bytes: Uint8Array): Promise<string> {
  const created = await notion(hub, "POST", "/file_uploads", { mode: "single_part", filename: name, content_type: "application/pdf" });
  const id = String(created.id);
  const form = new FormData();
  form.set("file", new File([bytes as Uint8Array<ArrayBuffer>], name, { type: "application/pdf" }));
  await notion(hub, "POST", `/file_uploads/${id}/send`, form);
  return id;
}

interface Progress {
  page_id?: string;
  complete?: boolean;
}

/**
 * One page per review under `parent_page_id`: a header line, the reader's
 * notes (read profile) or the agent summary (review profile) as blocks, and
 * the annotated PDF. The page id is saved as soon as the page exists; a retry
 * after a partial failure trashes that page and builds a fresh one, so there
 * is never a half page next to a whole one.
 */
export const notionSink = defineSink({
  type: "notion",
  options: Options,
  async deliver(ctx, review, item, target): Promise<SinkResult> {
    const { hub } = ctx;
    if (!hub.env.NOTION_TOKEN) return { ok: false, retryable: false, error: "NOTION_TOKEN is not configured" };
    try {
      const prior = (ctx.delivery.receipt ? JSON.parse(ctx.delivery.receipt) : {}) as Progress;
      if (prior.page_id && prior.complete) return { ok: true, receipt: prior as Record<string, unknown> };
      if (prior.page_id) {
        try {
          await notion(hub, "PATCH", `/pages/${prior.page_id}`, { in_trash: true });
        } catch (e) {
          // Already gone (deleted by hand) is fine; anything else is retried.
          if (!(e instanceof NotionError && (e.status === 404 || e.status === 400))) throw e;
        }
      }

      const md = (await ctx.readReviewFile(item.profile === "read" ? "notes.md" : "summary.md")) ?? new TextEncoder().encode(review.summary_markdown);
      const body = markdownToBlocks(new TextDecoder().decode(md));
      // The page title already says it.
      if (body[0]?.type === "heading_1") body.shift();

      const header = [
        item.source_label,
        new Date(item.created_at).toISOString().slice(0, 10),
        review.doc.pages ? `${review.doc.pages} page${review.doc.pages === 1 ? "" : "s"}` : null,
        item.source_url ? `[original](${item.source_url})` : null,
      ]
        .filter(Boolean)
        .join(" · ");

      const blocks: Block[] = [...paragraph(header), { object: "block", type: "divider", divider: {} }, ...body];
      const pdf = await ctx.readReviewFile("annotated.pdf");
      if (pdf && pdf.byteLength <= MAX_UPLOAD) {
        const uploadId = await uploadPdf(hub, `${sanitizeTitle(item.title)} [${item.doc_id}].pdf`, pdf);
        blocks.push({ object: "block", type: "pdf", pdf: { type: "file_upload", file_upload: { id: uploadId } } });
      } else if (pdf) {
        // A link stored in Notion should last as long as signed links can.
        const url = await fileUrl(hub, item.id, reviewFilePath(item.id, review.review_id, "annotated.pdf"), MAX_LINK_TTL_S);
        blocks.push(...paragraph(`[Annotated PDF](${url}) (too large to attach; the link expires in 7 days)`));
      }

      const page = await notion(hub, "POST", "/pages", {
        parent: { page_id: target.parent_page_id },
        properties: { title: { title: [{ type: "text", text: { content: item.title.slice(0, 2000) } }] } },
        children: blocks.slice(0, CHILDREN_PER_REQUEST),
      });
      const pageId = String(page.id);
      await ctx.saveProgress({ page_id: pageId, complete: false });
      for (let i = CHILDREN_PER_REQUEST; i < blocks.length; i += CHILDREN_PER_REQUEST) {
        await notion(hub, "PATCH", `/blocks/${pageId}/children`, { children: blocks.slice(i, i + CHILDREN_PER_REQUEST) });
      }
      return { ok: true, receipt: { page_id: pageId, url: page.url ?? null, complete: true } };
    } catch (e) {
      if (e instanceof NotionError) return e.result;
      throw e;
    }
  },
});
