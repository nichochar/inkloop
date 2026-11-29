import { keys, newDocId, newItemId, type ContentType, type Kind, type Profile } from "@inkloop/core";
import type { Hub } from "./context.ts";
import { eventStmt, getItem, type ItemRow } from "./db.ts";
import { enqueue } from "./pipeline/jobs.ts";

export interface NewItem {
  /** "api", "email", "inbox", "url"... */
  source: string;
  /** Dedupe key within the source (Idempotency-Key, Message-ID, path + hash, URL). */
  externalId?: string;
  /** Fingerprint of the request; a reused key with a different fingerprint is reported. */
  requestHash?: string;
  title: string;
  /** The title was guessed (filename, <title>, H1): press may replace it with a better one. */
  titleDerived?: boolean;
  /** The page the content was fetched from. */
  sourceUrl?: string;
  /** A duplicate whose item was cancelled or failed is replaced by a new item instead of returned. */
  replaceTerminal?: boolean;
  kind: Kind;
  profile: Profile;
  contentType: ContentType;
  body: Uint8Array;
  replyTo: string[];
  context?: unknown;
  threadKey?: string;
  sourceLabel?: string;
  ownerTokenId: string | null;
}

export type IntakeResult =
  | { item: ItemRow; duplicate: false }
  | { item: ItemRow; duplicate: true; sameRequest: boolean };

const EXT: Record<ContentType, "md" | "html" | "txt" | "pdf"> = { markdown: "md", html: "html", text: "txt", pdf: "pdf" };

const MIME: Record<ContentType, string> = {
  markdown: "text/markdown; charset=utf-8",
  html: "text/html; charset=utf-8",
  text: "text/plain; charset=utf-8",
  pdf: "application/pdf",
};

/** The item an earlier request with this dedupe key created, if any. */
export async function findDuplicate(hub: Hub, source: string, externalId: string, requestHash?: string): Promise<IntakeResult | null> {
  const row = await hub.env.DB.prepare(`SELECT item_id, request_hash FROM inbound WHERE source = ?1 AND external_id = ?2`)
    .bind(source, externalId)
    .first<{ item_id: string; request_hash: string | null }>();
  if (!row) return null;
  const item = await getItem(hub, row.item_id);
  if (!item) return null;
  return { item, duplicate: true, sameRequest: !requestHash || !row.request_hash || row.request_hash === requestHash };
}

/**
 * The one way an item comes into existence: store the source in R2, insert the
 * item, its dedupe row and first event in one transaction, then queue the
 * render. Safe to call twice with the same external id.
 */
export async function createItem(hub: Hub, input: NewItem): Promise<IntakeResult> {
  if (input.externalId) {
    const dup = await findDuplicate(hub, input.source, input.externalId, input.requestHash);
    if (dup && !(input.replaceTerminal && (dup.item.status === "cancelled" || dup.item.status === "failed"))) return dup;
    if (dup) {
      await hub.env.DB.prepare(`DELETE FROM inbound WHERE source = ?1 AND external_id = ?2 AND item_id = ?3`)
        .bind(input.source, input.externalId, dup.item.id)
        .run();
    }
  }
  const id = newItemId();
  const ext = EXT[input.contentType];
  await hub.env.ARTIFACTS.put(keys.source(id, ext), input.body, { httpMetadata: { contentType: MIME[input.contentType] } });

  const db = hub.env.DB;
  const now = hub.now();
  for (let attempt = 1; ; attempt++) {
    const docId = newDocId();
    const stmts = [
      db.prepare(
        `INSERT INTO items (id, doc_id, title, kind, profile, status, revision, thread_key, source, source_label,
                            content_type, reply_to, context, owner_token_id, created_at, updated_at, title_derived, source_url)
         VALUES (?1, ?2, ?3, ?4, ?5, 'received',
                 CASE WHEN ?6 IS NULL THEN 1 ELSE (SELECT COALESCE(MAX(revision), 0) + 1 FROM items WHERE thread_key = ?6) END,
                 ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13, ?14, ?15)`,
      ).bind(
        id,
        docId,
        input.title,
        input.kind,
        input.profile,
        input.threadKey ?? null,
        input.source,
        input.sourceLabel ?? null,
        input.contentType,
        JSON.stringify(input.replyTo),
        input.context === undefined ? null : JSON.stringify(input.context),
        input.ownerTokenId,
        now,
        input.titleDerived ? 1 : 0,
        input.sourceUrl ?? null,
      ),
      eventStmt(hub, id, "status.received", `${input.source}: ${input.contentType}, ${input.body.byteLength} bytes`),
    ];
    if (input.externalId) {
      stmts.push(
        db.prepare(`INSERT INTO inbound (source, external_id, item_id, request_hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5)`).bind(
          input.source,
          input.externalId,
          id,
          input.requestHash ?? null,
          now,
        ),
      );
    }
    try {
      await db.batch(stmts);
      break;
    } catch (e) {
      const msg = String(e);
      if (input.externalId && /UNIQUE constraint failed: inbound/.test(msg)) {
        // A concurrent request with the same key won; this one's R2 object is dropped.
        await hub.env.ARTIFACTS.delete(keys.source(id, ext));
        const dup = await findDuplicate(hub, input.source, input.externalId, input.requestHash);
        if (dup) return dup;
      }
      if (/UNIQUE constraint failed: items\.doc_id/.test(msg) && attempt < 5) continue;
      await hub.env.ARTIFACTS.delete(keys.source(id, ext));
      throw e;
    }
  }
  await enqueue(hub, { type: "render", itemId: id });
  return { item: (await getItem(hub, id))!, duplicate: false };
}

/** A title when the submitter gave none: the first markdown H1, the HTML <title>, else the fallback. */
export function deriveTitle(contentType: ContentType, body: Uint8Array, fallback: string): string {
  if (contentType === "markdown" || contentType === "html") {
    const head = new TextDecoder().decode(body.subarray(0, 64 * 1024));
    const m = contentType === "markdown" ? /^#[ \t]+(.+?)[ \t#]*$/m.exec(head) : /<title[^>]*>([^<]{1,300})<\/title>/i.exec(head);
    const t = m?.[1]?.trim();
    if (t) return t.slice(0, 200);
  }
  return fallback;
}
