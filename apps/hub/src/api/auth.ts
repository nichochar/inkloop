import type { Hub } from "../context.ts";
import type { Env } from "../env.ts";
import type { ItemRow } from "../db.ts";
import { hashToken, timingSafeEqual, TOKEN_PREFIX } from "../lib/crypto.ts";
import { HttpError, json, type Params } from "../lib/http.ts";
import { apiResource } from "../oauth/resources.ts";
import { hit, LIMITS } from "./limits.ts";
import type { ApiCtx } from "./index.ts";

export const SCOPES = ["submit", "read", "device", "admin"] as const;
export type Scope = (typeof SCOPES)[number];

export interface Principal {
  /** Null for the bootstrap admin credential. */
  tokenId: string | null;
  name: string;
  scopes: ReadonlySet<Scope>;
  /**
   * Sees every item, not only the ones it submitted. Set on tokens issued
   * through the OAuth flow, which the owner approved for his own clients;
   * minted tokens (CI, automation) keep seeing only their own items.
   */
  seesAll: boolean;
  /**
   * Stable namespace for rate limits and idempotency keys: a minted token's
   * id, or "owner" for OAuth tokens, whose ids rotate every hour (a retry
   * after a refresh still finds the first item, and limits stay put).
   */
  key: string;
}

export const isAdmin = (p: Principal) => p.scopes.has("admin");

/** The owner's OAuth tokens share one namespace for limits and idempotency. */
export const OWNER_KEY = "owner";

interface TokenRow {
  id: string;
  name: string;
  scopes: string;
  last_used_at: number | null;
  sees_all: 0 | 1;
  resource: string | null;
  grant_id: string | null;
}

/**
 * Who presents this `Authorization` header, or null. The bootstrap
 * `INKLOOP_ADMIN_TOKEN` is compared in constant time; other tokens are looked
 * up by hash. Needs only D1, so it works even when the config is invalid.
 *
 * `audience` is the resource being called (`<base>` for the HTTP API,
 * `<base>/mcp` for MCP). A token issued for another resource (RFC 8707) is
 * refused; minted tokens have no audience and work on both. Only `/healthz`
 * omits it, and it reveals nothing that depends on it.
 */
export async function resolvePrincipal(
  req: Request,
  env: Env,
  now: number,
  audience?: string,
): Promise<{ principal: Principal; row: TokenRow | null } | null> {
  const m = /^Bearer\s+(\S{1,256})$/i.exec(req.headers.get("authorization") ?? "");
  if (!m) return null;
  const presented = m[1]!;
  const admin = env.INKLOOP_ADMIN_TOKEN;
  if (admin && timingSafeEqual(presented, admin)) {
    return { principal: { tokenId: null, name: "bootstrap-admin", scopes: new Set(SCOPES), seesAll: true, key: "admin" }, row: null };
  }
  if (!presented.startsWith(TOKEN_PREFIX)) return null;
  const row = await env.DB.prepare(
    `SELECT t.id, t.name, t.scopes, t.last_used_at, t.sees_all, t.resource, t.grant_id
       FROM tokens t LEFT JOIN oauth_grants g ON g.id = t.grant_id
      WHERE t.token_hash = ?1 AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > ?2)
        AND (t.grant_id IS NULL OR g.revoked_at IS NULL)`,
  )
    .bind(await hashToken(presented), now)
    .first<TokenRow>();
  if (!row) return null;
  if (audience !== undefined && row.resource !== null && row.resource !== audience) return null;
  const principal: Principal = {
    tokenId: row.id,
    name: row.name,
    scopes: new Set(row.scopes.split(/\s+/).filter(Boolean) as Scope[]),
    seesAll: row.sees_all === 1,
    key: row.grant_id ? OWNER_KEY : row.id,
  };
  return { principal, row };
}

/** Throws 403 unless the principal has one of `anyOf` (admin satisfies every scope). */
export function requireScope(p: Principal, anyOf: readonly Scope[]): void {
  if (!isAdmin(p) && !anyOf.some((s) => p.scopes.has(s))) {
    throw new HttpError(403, "forbidden", `token needs scope ${anyOf.join(" or ")}`);
  }
}

/**
 * Resolve the bearer token for `audience` (default: the HTTP API), count the
 * request against the token's rate limit, and require one of `anyOf`.
 */
export async function authenticate(
  req: Request,
  hub: Hub,
  anyOf: readonly Scope[],
  exec?: ExecutionContext,
  audience: string = apiResource(hub),
): Promise<Principal> {
  if (!/^Bearer\s+\S/i.test(req.headers.get("authorization") ?? "")) throw new HttpError(401, "unauthorized", "missing or malformed bearer token");
  const now = hub.now();
  const found = await resolvePrincipal(req, hub.env, now, audience);
  const principal = found?.principal ?? null;
  const row = found?.row;
  if (row && (!row.last_used_at || row.last_used_at < now - 60_000)) {
    const touch = hub.env.DB.prepare(`UPDATE tokens SET last_used_at = ?1 WHERE id = ?2`).bind(now, row.id).run();
    if (exec) exec.waitUntil(touch);
    else await touch;
  }
  if (!principal) throw new HttpError(401, "unauthorized", "unknown, expired or revoked token");
  await hit(hub, `tok:${principal.key}`, LIMITS.tokenRequestsPerMinute, 60_000);
  requireScope(principal, anyOf);
  return principal;
}

/** Minted tokens see only the items they submitted; admin and the owner's OAuth tokens see all. */
export function canSee(p: Principal, item: ItemRow): boolean {
  return isAdmin(p) || p.seesAll || (p.tokenId !== null && item.owner_token_id === p.tokenId);
}

/** Who the presented token is: for the CLI's `inkloop whoami` and config checks. */
export async function whoami(req: Request, _params: Params, ctx: ApiCtx): Promise<Response> {
  const p = await authenticate(req, ctx.hub, SCOPES, ctx.exec);
  return json({ token_id: p.tokenId, name: p.name, scopes: [...p.scopes], admin: isAdmin(p), sees_all: isAdmin(p) || p.seesAll });
}
