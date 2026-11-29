import { b64url, hmacSha256, timingSafeEqual } from "./crypto.ts";

/**
 * Expiring links to item files: `/v1/items/<id>/files/<path>?exp=<unix s>&sig=<b64url HMAC>`.
 * The MAC covers the item id, the path and the expiry, so neither can be
 * changed without invalidating the link.
 */

export const DEFAULT_LINK_TTL_S = 3600;
export const MAX_LINK_TTL_S = 7 * 24 * 3600;

/** Item-relative file paths: no traversal, no empty or dot segments. */
export const FILE_PATH_RE = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

function payload(itemId: string, path: string, exp: number): string {
  return `inkloop.file.v1\n${itemId}\n${path}\n${exp}`;
}

export function filePath(itemId: string, path: string): string {
  return `/v1/items/${itemId}/files/${path}`;
}

export async function signFileUrl(
  secret: string,
  baseUrl: string,
  itemId: string,
  path: string,
  nowMs: number,
  ttlS = DEFAULT_LINK_TTL_S,
): Promise<string> {
  if (!FILE_PATH_RE.test(path)) throw new Error(`refusing to sign ${path}`);
  const exp = Math.floor(nowMs / 1000) + Math.min(ttlS, MAX_LINK_TTL_S);
  const sig = b64url(await hmacSha256(secret, payload(itemId, path, exp)));
  return `${baseUrl}${filePath(itemId, path)}?exp=${exp}&sig=${sig}`;
}

export async function verifyFileSig(
  secret: string,
  itemId: string,
  path: string,
  exp: string | null,
  sig: string | null,
  nowMs: number,
): Promise<boolean> {
  if (!secret || !exp || !sig || !/^\d{1,12}$/.test(exp)) return false;
  const e = Number(exp);
  if (e * 1000 < nowMs) return false;
  if (e * 1000 > nowMs + MAX_LINK_TTL_S * 1000 + 60_000) return false;
  const want = b64url(await hmacSha256(secret, payload(itemId, path, e)));
  return timingSafeEqual(want, sig);
}

const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  md: "text/markdown; charset=utf-8",
  json: "application/json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  html: "text/plain; charset=utf-8",
  mark: "application/octet-stream",
};

/** HTML is served as text so a stored source can never execute in a browser. */
export function contentTypeFor(path: string): string {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return TYPES[ext] ?? "application/octet-stream";
}
