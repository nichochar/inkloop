/** Small WebCrypto helpers shared by the Workers (no Node APIs). */

const enc = new TextEncoder();

export type Bytes = ArrayBuffer | ArrayBufferView | string;

function toBytes(data: Bytes): Uint8Array {
  if (typeof data === "string") return enc.encode(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

export function hex(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

export function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const x of bytes) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("invalid base64url");
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Hex(data: Bytes): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", toBytes(data)));
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
}

export async function hmacSha256(secret: string, data: Bytes): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), toBytes(data)));
}

export async function hmacSha256Hex(secret: string, data: Bytes): Promise<string> {
  return hex(await hmacSha256(secret, data));
}

/** Constant-time string comparison (length leak only). */
export function timingSafeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

/**
 * Agent tokens: `ilk_<base64url(32 random bytes)>`. Only the SHA-256 of the full
 * token string is stored (high-entropy secrets don't need a slow KDF).
 */
export const TOKEN_PREFIX = "ilk_";

export function generateAgentToken(): string {
  return TOKEN_PREFIX + b64url(randomBytes(32));
}

export async function hashAgentToken(token: string): Promise<string> {
  return sha256Hex("inkloop.token.v1:" + token);
}

/** Verify Dropbox's X-Dropbox-Signature: hex HMAC-SHA256 of the raw body keyed with the app secret. */
export async function verifyDropboxSignature(appSecret: string, rawBody: Bytes, signature: string | null): Promise<boolean> {
  if (!signature) return false;
  const expected = await hmacSha256Hex(appSecret, rawBody);
  return timingSafeEqual(expected, signature.trim().toLowerCase());
}
