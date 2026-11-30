import { hit } from "../api/limits.ts";
import type { Hub } from "../context.ts";
import { b64url } from "../lib/crypto.ts";
import { isForbiddenHost } from "../sources/url.ts";

/**
 * OAuth clients. Two ways in, both described in the MCP authorization spec
 * (2026-07-28):
 *
 * - Client ID Metadata Documents (preferred): the client_id is an https URL;
 *   the hub fetches the JSON document there (public hosts only, no
 *   redirects, 10 KB) and caches it.
 * - Dynamic Client Registration (RFC 7591, deprecated in MCP but still what
 *   many clients use): `POST /oauth/register`.
 *
 * Every client is public (`token_endpoint_auth_method: none`) and must use
 * PKCE S256. A registration only names redirect URIs; nothing is issued until
 * the owner approves on the authorize page.
 */

export class OAuthError extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
    readonly description: string,
  ) {
    super(description);
  }
}

export interface OAuthClient {
  client_id: string;
  kind: "dcr" | "cimd";
  client_name: string;
  client_uri: string | null;
  redirect_uris: string[];
  created_at: number;
  expires_at: number | null;
  approved_at: number | null;
}

interface ClientRow extends Omit<OAuthClient, "redirect_uris"> {
  redirect_uris: string;
}

const MAX_REDIRECT_URIS = 10;
const MAX_URI_LENGTH = 2000;
const MAX_NAME = 100;
const CIMD_MAX_BYTES = 10 * 1024;
const CIMD_TIMEOUT_MS = 5000;
const CIMD_TTL_MS = { min: 5 * 60_000, default: 60 * 60_000, max: 24 * 60 * 60_000 };

/** Schemes that must never receive an authorization code. */
const FORBIDDEN_SCHEMES = new Set(["javascript", "data", "file", "blob", "about", "vbscript", "ftp", "ws", "wss", "mailto", "tel", "sms", "intent", "chrome", "view-source", "filesystem"]);

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);

export function isLoopbackRedirect(u: URL): boolean {
  return u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname);
}

/**
 * Allowed redirect URIs: https anywhere; http only to the loopback interface
 * (native apps, RFC 8252 §7.3); and private-use schemes such as `cursor://`
 * (RFC 8252 §7.1), which desktop clients register. No fragments, no
 * credentials. Returns why a URI is refused, or null.
 */
export function redirectUriProblem(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return "redirect URIs must be non-empty strings";
  if (raw.length > MAX_URI_LENGTH) return "redirect URI is too long";
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return `not an absolute URI: ${raw}`;
  }
  if (raw.includes("#")) return "redirect URIs must not contain a fragment";
  if (u.username || u.password) return "redirect URIs must not contain credentials";
  const scheme = u.protocol.slice(0, -1).toLowerCase();
  if (scheme === "https") return u.hostname ? null : "https redirect URI needs a host";
  if (scheme === "http") return isLoopbackRedirect(u) ? null : "plain http redirect URIs are allowed only for 127.0.0.1, [::1] and localhost";
  if (FORBIDDEN_SCHEMES.has(scheme) || !/^[a-z][a-z0-9+.-]*$/.test(scheme)) return `redirect URI scheme ${scheme}: is not allowed`;
  return null;
}

/**
 * Exact string match against a registered URI. For loopback redirects the
 * port may differ (native apps pick a free port at run time, RFC 8252
 * §7.3); scheme, host, path and query must still match exactly.
 */
export function redirectUriMatches(registered: readonly string[], presented: string): boolean {
  if (registered.includes(presented)) return true;
  let p: URL;
  try {
    p = new URL(presented);
  } catch {
    return false;
  }
  if (!isLoopbackRedirect(p) || presented.includes("#")) return false;
  return registered.some((r) => {
    let u: URL;
    try {
      u = new URL(r);
    } catch {
      return false;
    }
    return isLoopbackRedirect(u) && u.hostname === p.hostname && u.pathname === p.pathname && u.search === p.search && !p.username && !p.password;
  });
}

/** Printable, single-line, bounded: the name is shown on the approval page. */
function cleanName(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const s = raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  return s || fallback;
}

function cleanUri(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > MAX_URI_LENGTH) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function checkRedirectUris(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new OAuthError(400, "invalid_redirect_uri", "redirect_uris must be a non-empty array");
  if (raw.length > MAX_REDIRECT_URIS) throw new OAuthError(400, "invalid_redirect_uri", `at most ${MAX_REDIRECT_URIS} redirect_uris`);
  for (const r of raw) {
    const problem = redirectUriProblem(r);
    if (problem) throw new OAuthError(400, "invalid_redirect_uri", problem);
  }
  return [...new Set(raw as string[])];
}

/** Only the public-client, authorization-code profile is supported. */
function checkGrantShape(meta: Record<string, unknown>, err: string): void {
  const grants = meta.grant_types;
  if (grants !== undefined) {
    if (!Array.isArray(grants) || !grants.includes("authorization_code") || grants.some((g) => g !== "authorization_code" && g !== "refresh_token")) {
      throw new OAuthError(400, err, "grant_types must be authorization_code (and optionally refresh_token)");
    }
  }
  const responses = meta.response_types;
  if (responses !== undefined && (!Array.isArray(responses) || responses.length !== 1 || responses[0] !== "code")) {
    throw new OAuthError(400, err, 'response_types must be ["code"]');
  }
}

function fromRow(r: ClientRow): OAuthClient {
  return { ...r, redirect_uris: JSON.parse(r.redirect_uris) as string[] };
}

export function newClientId(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return "cli_" + b64url(b);
}

/**
 * RFC 7591 registration. The client is always registered as public
 * (`token_endpoint_auth_method: none`, no secret), whatever it asked for;
 * RFC 7591 §3.2.1 lets the server replace requested values and clients must
 * use the ones returned.
 */
export async function registerClient(hub: Hub, meta: unknown): Promise<Record<string, unknown>> {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw new OAuthError(400, "invalid_client_metadata", "body must be a JSON object");
  const m = meta as Record<string, unknown>;
  const redirectUris = checkRedirectUris(m.redirect_uris);
  checkGrantShape(m, "invalid_client_metadata");
  const name = cleanName(m.client_name, "Unnamed client");
  const clientUri = cleanUri(m.client_uri);
  await assertRoomForNewClient(hub);
  const id = newClientId();
  const now = hub.now();
  await hub.env.DB.prepare(
    `INSERT INTO oauth_clients (client_id, kind, client_name, client_uri, redirect_uris, created_at) VALUES (?1, 'dcr', ?2, ?3, ?4, ?5)`,
  )
    .bind(id, name, clientUri, JSON.stringify(redirectUris), now)
    .run();
  return {
    client_id: id,
    client_id_issued_at: Math.floor(now / 1000),
    client_name: name,
    ...(clientUri ? { client_uri: clientUri } : {}),
    redirect_uris: redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

/** A client_id that names a Client ID Metadata Document: https, a host, a path, nothing else. */
export function isCimdClientId(clientId: string): boolean {
  if (!clientId.startsWith("https://")) return false;
  try {
    const u = new URL(clientId);
    return u.toString() === clientId && u.pathname !== "/" && !u.hash && !u.username && !u.password && !/(^|\/)\.\.?(\/|$)/.test(u.pathname);
  } catch {
    return false;
  }
}

function cacheTtl(res: Response): number {
  const cc = res.headers.get("cache-control") ?? "";
  if (/no-store|no-cache/i.test(cc)) return CIMD_TTL_MS.min;
  const m = /max-age=(\d+)/i.exec(cc);
  const ms = m ? Number(m[1]) * 1000 : CIMD_TTL_MS.default;
  return Math.min(Math.max(ms, CIMD_TTL_MS.min), CIMD_TTL_MS.max);
}

async function readCapped(res: Response): Promise<string> {
  if (Number(res.headers.get("content-length") ?? "0") > CIMD_MAX_BYTES) throw new Error("document too large");
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > CIMD_MAX_BYTES) {
      await reader.cancel();
      throw new Error("document too large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return new TextDecoder().decode(out);
}

/**
 * Fetch and validate a Client ID Metadata Document. Public hosts only (the
 * URL source's SSRF rules), no redirects, 5 s, 10 KB.
 */
async function fetchCimd(hub: Hub, clientId: string): Promise<{ meta: Record<string, unknown>; ttl: number }> {
  const u = new URL(clientId);
  if (isForbiddenHost(u.hostname)) throw new OAuthError(400, "invalid_client", `refusing to fetch client metadata from ${u.hostname}`);
  let res: Response;
  try {
    res = await hub.deps.fetch(clientId, {
      redirect: "manual",
      signal: AbortSignal.timeout(CIMD_TIMEOUT_MS),
      headers: { accept: "application/json", "user-agent": "inkloop-hub (OAuth client metadata)" },
    });
  } catch {
    throw new OAuthError(400, "invalid_client", "could not fetch the client metadata document");
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new OAuthError(400, "invalid_client", `the client metadata document answered HTTP ${res.status}`);
  }
  let meta: unknown;
  try {
    meta = JSON.parse(await readCapped(res));
  } catch {
    throw new OAuthError(400, "invalid_client", "the client metadata document is not JSON of at most 10 KB");
  }
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw new OAuthError(400, "invalid_client", "the client metadata document is not a JSON object");
  return { meta: meta as Record<string, unknown>, ttl: cacheTtl(res) };
}

function checkCimd(clientId: string, m: Record<string, unknown>): { name: string; redirectUris: string[]; clientUri: string | null } {
  if (m.client_id !== clientId) throw new OAuthError(400, "invalid_client", "client_id in the metadata document does not match its URL");
  if (typeof m.client_name !== "string" || !m.client_name.trim()) throw new OAuthError(400, "invalid_client", "the client metadata document has no client_name");
  if ("client_secret" in m || "client_secret_expires_at" in m) throw new OAuthError(400, "invalid_client", "a client metadata document must not carry a client secret");
  const auth = m.token_endpoint_auth_method;
  if (auth !== undefined && auth !== "none") throw new OAuthError(400, "invalid_client", "only public clients (token_endpoint_auth_method none) are supported");
  let redirectUris: string[];
  try {
    redirectUris = checkRedirectUris(m.redirect_uris);
    checkGrantShape(m, "invalid_client");
  } catch (e) {
    if (e instanceof OAuthError) throw new OAuthError(400, "invalid_client", e.description);
    throw e;
  }
  return { name: cleanName(m.client_name, "Unnamed client"), redirectUris, clientUri: cleanUri(m.client_uri) };
}

/**
 * The client for `clientId`, or an OAuthError. A CIMD client is fetched when
 * it is unknown or its cache expired and `refresh` is set (the authorize
 * page); the token endpoint uses the cached copy the authorize step made.
 */
/** Clients nobody has approved yet are stored by unauthenticated requests, so their number is capped. */
export const MAX_UNAPPROVED_CLIENTS = 500;
export const CIMD_FETCHES_PER_IP_PER_HOUR = 20;

/** Refuses to store another unapproved client when too many are waiting (they expire after a day). */
export async function assertRoomForNewClient(hub: Hub): Promise<void> {
  const row = await hub.env.DB.prepare(`SELECT COUNT(*) AS n FROM oauth_clients WHERE approved_at IS NULL`).first<{ n: number }>();
  if ((row?.n ?? 0) >= MAX_UNAPPROVED_CLIENTS) {
    throw new OAuthError(503, "temporarily_unavailable", "too many apps are waiting for approval; try again tomorrow");
  }
}

export async function getClient(hub: Hub, clientId: string, refresh: boolean, ip = "unknown"): Promise<OAuthClient> {
  if (!clientId || clientId.length > MAX_URI_LENGTH) throw new OAuthError(400, "invalid_client", "missing or malformed client_id");
  const row = await hub.env.DB.prepare(`SELECT * FROM oauth_clients WHERE client_id = ?1`).bind(clientId).first<ClientRow>();
  const now = hub.now();
  if (row && (row.kind === "dcr" || !refresh || (row.expires_at ?? 0) > now)) return fromRow(row);
  if (!isCimdClientId(clientId)) throw new OAuthError(400, "invalid_client", "unknown client_id; register first (POST /oauth/register) or use a client metadata document URL");
  if (!refresh) throw new OAuthError(401, "invalid_client", "unknown client_id");
  // Fetching and storing is work an unauthenticated caller triggers: limit it per IP, and cap what waits unapproved.
  await hit(hub, `oauth-cimd:${ip}`, CIMD_FETCHES_PER_IP_PER_HOUR, 3_600_000);
  if (!row) await assertRoomForNewClient(hub);
  const { meta, ttl } = await fetchCimd(hub, clientId);
  const { name, redirectUris, clientUri } = checkCimd(clientId, meta);
  await hub.env.DB.prepare(
    `INSERT INTO oauth_clients (client_id, kind, client_name, client_uri, redirect_uris, created_at, expires_at)
     VALUES (?1, 'cimd', ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT (client_id) DO UPDATE SET client_name = excluded.client_name, client_uri = excluded.client_uri,
       redirect_uris = excluded.redirect_uris, expires_at = excluded.expires_at`,
  )
    .bind(clientId, name, clientUri, JSON.stringify(redirectUris), now, now + ttl)
    .run();
  return { client_id: clientId, kind: "cimd", client_name: name, client_uri: clientUri, redirect_uris: redirectUris, created_at: row?.created_at ?? now, expires_at: now + ttl, approved_at: row?.approved_at ?? null };
}
