import type { Hub } from "../context.ts";
import { b64url, hex, hmacSha256, timingSafeEqual } from "../lib/crypto.ts";

/**
 * Proving the owner on the approval page: the `OWNER_PASSWORD` secret, then
 * a signed cookie that keeps the browser recognised for 30 days.
 *
 * Signing key: HMAC(random per-hub secret kept in D1 `kv`, OWNER_PASSWORD).
 * The random half means a stolen cookie cannot be used to guess the password
 * offline; the password half means changing OWNER_PASSWORD signs every
 * browser out. No new secret to manage.
 */

export const OWNER_PASSWORD_MIN = 12;
export const SESSION_COOKIE = "__Host-inkloop_owner";
export const CSRF_COOKIE = "__Host-inkloop_csrf";
export const SESSION_TTL_S = 30 * 86_400;
const CSRF_TTL_S = 30 * 60;
const SECRET_KEY = "oauth.signing_secret";

export function ownerPasswordProblem(hub: Hub): string | null {
  const pw = hub.env.OWNER_PASSWORD;
  if (!pw) return "OWNER_PASSWORD is not set on the hub, so no client can be approved. Set it with `wrangler secret put OWNER_PASSWORD`.";
  if (pw.length < OWNER_PASSWORD_MIN) return `OWNER_PASSWORD is shorter than ${OWNER_PASSWORD_MIN} characters, so it is not accepted. Set a longer one.`;
  return null;
}

async function hubSecret(hub: Hub): Promise<string> {
  const db = hub.env.DB;
  const existing = await db.prepare(`SELECT value FROM kv WHERE key = ?1`).bind(SECRET_KEY).first<{ value: string }>();
  if (existing) return existing.value;
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  // Two first requests at once: one insert wins and both read it back.
  await db.prepare(`INSERT INTO kv (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT (key) DO NOTHING`).bind(SECRET_KEY, hex(b), hub.now()).run();
  return (await db.prepare(`SELECT value FROM kv WHERE key = ?1`).bind(SECRET_KEY).first<{ value: string }>())!.value;
}

async function signingKey(hub: Hub): Promise<Uint8Array> {
  return hmacSha256(await hubSecret(hub), "inkloop.owner.v1\n" + (hub.env.OWNER_PASSWORD ?? ""));
}

/** Constant-time password check: both sides are MACed first, so neither length nor content leaks. */
export async function passwordMatches(hub: Hub, presented: string): Promise<boolean> {
  const pw = hub.env.OWNER_PASSWORD;
  if (!pw || ownerPasswordProblem(hub)) return false;
  const k = await signingKey(hub);
  const [a, b] = await Promise.all([hmacSha256(k, "pw\n" + presented), hmacSha256(k, "pw\n" + pw)]);
  return timingSafeEqual(b64url(a), b64url(b));
}

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function cookie(name: string, value: string, maxAge: number, sameSite: "Lax" | "Strict"): string {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=${sameSite}`;
}

/** `v1.<exp>.<mac>`: the cookie that says "this browser belongs to the owner". */
export async function sessionCookie(hub: Hub): Promise<string> {
  const exp = Math.floor(hub.now() / 1000) + SESSION_TTL_S;
  const mac = b64url(await hmacSha256(await signingKey(hub), `session.v1\n${exp}`));
  return cookie(SESSION_COOKIE, `v1.${exp}.${mac}`, SESSION_TTL_S, "Lax");
}

export async function hasOwnerSession(hub: Hub, req: Request): Promise<boolean> {
  if (ownerPasswordProblem(hub)) return false;
  const m = /^v1\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(readCookie(req, SESSION_COOKIE) ?? "");
  if (!m) return false;
  const exp = Number(m[1]);
  if (exp * 1000 <= hub.now() || exp * 1000 > hub.now() + SESSION_TTL_S * 1000 + 60_000) return false;
  const want = b64url(await hmacSha256(await signingKey(hub), `session.v1\n${exp}`));
  return timingSafeEqual(want, m[2]!);
}

/**
 * CSRF: a random nonce in a SameSite=Strict cookie, and a form token that is
 * a MAC over that nonce, an expiry and the exact authorization request. A
 * forged POST has neither the cookie nor a token for it, and a token cannot be
 * moved to a different request.
 */
export async function csrfFor(hub: Hub, req: Request, fingerprint: string): Promise<{ token: string; setCookie: string | null }> {
  let nonce = readCookie(req, CSRF_COOKIE);
  let setCookie: string | null = null;
  if (!nonce || !/^[A-Za-z0-9_-]{22,64}$/.test(nonce)) {
    const b = new Uint8Array(24);
    crypto.getRandomValues(b);
    nonce = b64url(b);
    setCookie = cookie(CSRF_COOKIE, nonce, CSRF_TTL_S, "Strict");
  }
  const exp = Math.floor(hub.now() / 1000) + CSRF_TTL_S;
  const mac = b64url(await hmacSha256(await signingKey(hub), `csrf.v1\n${nonce}\n${exp}\n${fingerprint}`));
  return { token: `${exp}.${mac}`, setCookie };
}

export async function csrfValid(hub: Hub, req: Request, fingerprint: string, token: string | null): Promise<boolean> {
  const nonce = readCookie(req, CSRF_COOKIE);
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token ?? "");
  if (!nonce || !m) return false;
  const exp = Number(m[1]);
  if (exp * 1000 <= hub.now()) return false;
  const want = b64url(await hmacSha256(await signingKey(hub), `csrf.v1\n${nonce}\n${exp}\n${fingerprint}`));
  return timingSafeEqual(want, m[2]!);
}
