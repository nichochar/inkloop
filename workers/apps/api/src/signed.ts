import { b64url, b64urlDecode, hmacSha256, timingSafeEqual } from "@inkloop/shared";

/** R2 prefixes that may ever be served through a signed link. */
const SIGNABLE = ["reviews/", "plans/"];
export const DEFAULT_LINK_TTL_S = 24 * 3600;
export const MAX_LINK_TTL_S = 7 * 24 * 3600;

const enc = new TextEncoder();
const dec = new TextDecoder();

/** `<b64url(JSON{k,e})>.<b64url(HMAC-SHA256)>`; `e` is unix seconds. */
export async function signKey(secret: string, key: string, nowMs: number, ttlS = DEFAULT_LINK_TTL_S): Promise<{ token: string; expires: number }> {
  if (!SIGNABLE.some((p) => key.startsWith(p)) || key.includes("..")) throw new Error(`refusing to sign ${key}`);
  if (!secret) throw new Error("FILE_SIGNING_KEY is not configured");
  const expires = Math.floor(nowMs / 1000) + Math.min(ttlS, MAX_LINK_TTL_S);
  const payload = b64url(enc.encode(JSON.stringify({ k: key, e: expires })));
  const sig = b64url(await hmacSha256(secret, payload));
  return { token: `${payload}.${sig}`, expires };
}

export async function verifySigned(secret: string, token: string, nowMs: number): Promise<string | null> {
  if (!secret) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts as [string, string];
  const want = b64url(await hmacSha256(secret, payload));
  if (!timingSafeEqual(want, sig)) return null;
  try {
    const { k, e } = JSON.parse(dec.decode(b64urlDecode(payload))) as { k: string; e: number };
    if (typeof k !== "string" || typeof e !== "number") return null;
    if (e * 1000 < nowMs) return null;
    if (!SIGNABLE.some((p) => k.startsWith(p)) || k.includes("..")) return null;
    return k;
  } catch {
    return null;
  }
}

const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  md: "text/markdown; charset=utf-8",
  json: "application/json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
};

export function contentTypeFor(key: string): string {
  const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  return TYPES[ext] ?? "application/octet-stream";
}
