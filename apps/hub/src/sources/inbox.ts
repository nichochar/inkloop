import { MAX_PDF_BYTES, MAX_SOURCE_BYTES, type ContentType } from "@inkloop/core";
import type { Hub } from "../context.ts";
import { kvGet, kvSet } from "../db.ts";
import { DropboxError, listChanges, NotFound, type DbxEntry, type DropboxClient } from "../device/dropbox-client.ts";
import { dropboxClient } from "../device/dropbox.ts";
import { dropboxConfigured } from "../env.ts";
import { errorMessage } from "../errors.ts";
import { createItem, findDuplicate } from "../intake.ts";
import { joinPath, parentPath, pathKey } from "../lib/allowlist.ts";
import type { Source } from "./types.ts";
import { ingestUrl, UrlRejected } from "./url.ts";

/**
 * Files dropped directly into the Dropbox inbox folder become `read` items and
 * are then moved to `<inbox>/processed/<YYYY-MM-DD>/`. Dedupe is on path +
 * Dropbox content hash, so a failed move never causes a second item.
 */

export const INBOX_CURSOR_KEY = "inbox.cursor";
const SHORTCUT_MAX_BYTES = 64 * 1024;

type Kind = { type: ContentType } | { type: "url" };

const EXTENSIONS: Record<string, Kind> = {
  md: { type: "markdown" },
  markdown: { type: "markdown" },
  txt: { type: "text" },
  html: { type: "html" },
  htm: { type: "html" },
  pdf: { type: "pdf" },
  url: { type: "url" },
  webloc: { type: "url" },
};

/** Partial downloads, editor temp files and hidden files are not documents (yet). */
function isTemporary(name: string): boolean {
  return /^[.~]/.test(name) || /\.(tmp|part|crdownload|download|partial)$/i.test(name);
}

/**
 * The URL in a Windows `.url` (`URL=...`) or macOS `.webloc` (XML or binary
 * plist: either way the URL appears as plain ASCII).
 */
export function shortcutUrl(bytes: Uint8Array): string | null {
  const text = new TextDecoder("latin1").decode(bytes);
  const ini = /^\s*URL\s*=\s*(\S+)\s*$/im.exec(text);
  const found = ini?.[1] ?? /https?:\/\/[^\s<>"'\x00-\x1f]+/.exec(text)?.[0];
  if (!found) return null;
  try {
    const u = new URL(found.replace(/&amp;/g, "&"));
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Leave a file in place and say why, once per (path, content). */
async function skipOnce(hub: Hub, externalId: string, path: string, reason: string): Promise<void> {
  const key = `inbox.skipped:${externalId}`;
  if (await kvGet(hub, key)) return;
  await kvSet(hub, key, reason);
  console.log(JSON.stringify({ msg: "inbox file left in place", path, reason }));
}

async function moveToProcessed(hub: Hub, c: DropboxClient, e: DbxEntry): Promise<void> {
  const day = new Date(hub.now()).toISOString().slice(0, 10);
  const to = joinPath(hub.config.inbox_folder, "processed", day, e.name);
  try {
    await c.moveToProcessed(e.path, to);
  } catch (err) {
    // Already moved by a concurrent poll, or a transient error: the dedupe key keeps it from being ingested twice.
    if (!(err instanceof NotFound)) console.error(JSON.stringify({ msg: "inbox move failed", path: e.path, error: errorMessage(err) }));
  }
}

async function ingest(hub: Hub, c: DropboxClient, e: DbxEntry): Promise<void> {
  const folder = hub.config.inbox_folder;
  if (e.tag !== "file" || pathKey(parentPath(e.path)) !== pathKey(folder) || isTemporary(e.name) || !e.contentHash) return;
  const externalId = `${pathKey(e.path)}:${e.contentHash}`;
  const dot = e.name.lastIndexOf(".");
  const kind = dot > 0 ? EXTENSIONS[e.name.slice(dot + 1).toLowerCase()] : undefined;
  if (!kind) return skipOnce(hub, externalId, e.path, "unsupported file type");

  if (await findDuplicate(hub, "inbox", externalId)) return moveToProcessed(hub, c, e);
  const title = e.name.slice(0, dot).trim().slice(0, 200) || "Untitled";
  const max = kind.type === "url" ? SHORTCUT_MAX_BYTES : kind.type === "pdf" ? MAX_PDF_BYTES : MAX_SOURCE_BYTES;
  if ((e.size ?? 0) > max) return skipOnce(hub, externalId, e.path, `larger than ${max} bytes`);

  let bytes: Uint8Array;
  try {
    bytes = await c.download(e.path, max);
  } catch (err) {
    if (err instanceof NotFound) return;
    if (err instanceof DropboxError && err.status === 413) return skipOnce(hub, externalId, e.path, err.message);
    throw err;
  }

  if (kind.type === "url") {
    const url = shortcutUrl(bytes);
    if (!url) return skipOnce(hub, externalId, e.path, "no http(s) URL in the shortcut");
    try {
      await ingestUrl(hub, { url, source: "inbox", externalId, ownerTokenId: null, title });
    } catch (err) {
      if (err instanceof UrlRejected) return skipOnce(hub, externalId, e.path, err.message);
      throw err;
    }
  } else {
    if (bytes.byteLength === 0) return skipOnce(hub, externalId, e.path, "empty file");
    if (kind.type === "pdf" && new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") {
      return skipOnce(hub, externalId, e.path, "not a PDF");
    }
    await createItem(hub, {
      source: "inbox",
      externalId,
      title,
      kind: kind.type === "html" ? "article" : "document",
      profile: "read",
      contentType: kind.type,
      body: bytes,
      replyTo: [],
      sourceLabel: "Dropbox inbox",
      ownerTokenId: null,
    });
  }
  await moveToProcessed(hub, c, e);
}

export const inboxSource: Source = {
  name: "inbox",
  onDropboxChange: true,

  async poll(hub) {
    if (!dropboxConfigured(hub.env)) return;
    const c = dropboxClient(hub);
    const cursor = await kvGet(hub, INBOX_CURSOR_KEY);
    // Direct children only: the processed/ subtree is never listed.
    const { entries, cursor: next } = await listChanges(c, hub.config.inbox_folder, false, cursor);
    for (const e of entries) await ingest(hub, c, e);
    // Saved only after every file is handled, so a crash replays (dedupe makes that safe) instead of skipping.
    if (next !== cursor) await kvSet(hub, INBOX_CURSOR_KEY, next);
  },
};
