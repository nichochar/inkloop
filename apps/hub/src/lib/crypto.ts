/** WebCrypto helpers (no Node APIs). */

const enc = new TextEncoder();

export type Bytes = ArrayBuffer | ArrayBufferView | string;

export function toBytes(data: Bytes): Uint8Array<ArrayBuffer> {
  if (typeof data === "string") return enc.encode(data) as Uint8Array<ArrayBuffer>;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);
}

export function hex(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

export function b64(bytes: Uint8Array): string {
  let bin = "";
  for (const x of bytes) bin += String.fromCharCode(x);
  return btoa(bin);
}

export function b64Decode(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function b64url(bytes: Uint8Array): string {
  return b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256(data: Bytes): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", toBytes(data)));
}

export async function hmacSha256(key: string | Uint8Array, data: Bytes): Promise<Uint8Array> {
  const raw = typeof key === "string" ? enc.encode(key) : key;
  const k = await crypto.subtle.importKey("raw", raw as Uint8Array<ArrayBuffer>, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, toBytes(data)));
}

/** Constant-time string comparison (leaks only the length). */
export function timingSafeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/**
 * API tokens: `ilk_<base64url(32 random bytes)>`. Only a SHA-256 of the full
 * string is stored; a slow KDF buys nothing for 256-bit random secrets.
 */
export const TOKEN_PREFIX = "ilk_";

export function generateToken(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return TOKEN_PREFIX + b64url(b);
}

export async function hashToken(token: string): Promise<string> {
  return hex(await sha256("inkloop.token.v1:" + token));
}

/** Dropbox's `X-Dropbox-Signature`: hex HMAC-SHA256 of the raw body keyed with the app secret. */
export async function verifyDropboxSignature(appSecret: string, rawBody: Bytes, signature: string | null): Promise<boolean> {
  if (!signature) return false;
  const expected = hex(await hmacSha256(appSecret, rawBody));
  return timingSafeEqual(expected, signature.trim().toLowerCase());
}

/**
 * Dropbox `content_hash`: SHA-256 over the concatenated SHA-256 digests of
 * each 4 MiB block. Lets the hub recognise its own earlier upload.
 */
export async function dropboxContentHash(data: Uint8Array): Promise<string> {
  const BLOCK = 4 * 1024 * 1024;
  const digests: Uint8Array[] = [];
  for (let o = 0; o < data.byteLength; o += BLOCK) digests.push(await sha256(data.subarray(o, o + BLOCK)));
  const all = new Uint8Array(digests.length * 32);
  digests.forEach((d, i) => all.set(d, i * 32));
  return hex(await sha256(all));
}

const B64_VALUES = (() => {
  const t = new Int16Array(128).fill(-1);
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < abc.length; i++) t[abc.charCodeAt(i)] = i;
  return t;
})();

/**
 * Decode base64 (whitespace allowed, padding optional) straight into one
 * buffer: no stripped copy of the text and no binary string in between,
 * which matters for megabytes in a 128 MB isolate. Null when malformed.
 */
export function base64ToBytes(s: string): Uint8Array | null {
  const out = new Uint8Array(Math.floor((s.length * 3) / 4) + 3);
  let o = 0;
  let acc = 0;
  let bits = 0;
  let pad = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) continue;
    if (c === 61) {
      pad++;
      continue;
    }
    const v = c < 128 ? B64_VALUES[c]! : -1;
    if (v < 0 || pad) return null;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
    }
  }
  if (pad > 2 || bits >= 6) return null;
  return out.subarray(0, o);
}
