import type { Hub } from "../context.ts";
import type { Env } from "../env.ts";
import type { ItemRow } from "../db.ts";
import { hashToken, timingSafeEqual, TOKEN_PREFIX } from "../lib/crypto.ts";
import { HttpError, json, type Params } from "../lib/http.ts";
import { hit, LIMITS } from "./limits.ts";
import type { ApiCtx } from "./index.ts";

export const SCOPES = ["submit", "read", "device", "admin"] as const;
export type Scope = (typeof SCOPES)[number];

export interface Principal {
  /** Null for the bootstrap admin credential. */
  tokenId: string | null;
  name: string;
  scopes: ReadonlySet<Scope>;
}

export const isAdmin = (p: Principal) => p.scopes.has("admin");

interface TokenRow {
  id: string;
  name: string;
  scopes: string;
  last_used_at: number | null;
}

/**
 * Who presents this `Authorization` header, or null. The bootstrap
 * `INKLOOP_ADMIN_TOKEN` is compared in constant time; other tokens are looked
 * up by hash. Needs only D1, so it works even when the config is invalid.
 */
export async function resolvePrincipal(
  req: Request,
  env: Env,
  now: number,
): Promise<{ principal: Principal; row: TokenRow | null } | null> {
  const m = /^Bearer\s+(\S{1,256})$/i.exec(req.headers.get("authorization") ?? "");
  if (!m) return null;
  const presented = m[1]!;
  const admin = env.INKLOOP_ADMIN_TOKEN;
  if (admin && timingSafeEqual(presented, admin)) {
    return { principal: { tokenId: null, name: "bootstrap-admin", scopes: new Set(SCOPES) }, row: null };
  }
  if (!presented.startsWith(TOKEN_PREFIX)) return null;
  const row = await env.DB.prepare(
    `SELECT id, name, scopes, last_used_at FROM tokens
      WHERE token_hash = ?1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?2)`,
  )
    .bind(await hashToken(presented), now)
    .first<TokenRow>();
  if (!row) return null;
  return { principal: { tokenId: row.id, name: row.name, scopes: new Set(row.scopes.split(/\s+/).filter(Boolean) as Scope[]) }, row };
}

/** Resolve the bearer token and require one of `anyOf` (admin satisfies every scope). */
export async function authenticate(req: Request, hub: Hub, anyOf: readonly Scope[], exec?: ExecutionContext): Promise<Principal> {
  if (!/^Bearer\s+\S/i.test(req.headers.get("authorization") ?? "")) throw new HttpError(401, "unauthorized", "missing or malformed bearer token");
  const now = hub.now();
  const found = await resolvePrincipal(req, hub.env, now);
  const principal = found?.principal ?? null;
  const row = found?.row;
  if (row && (!row.last_used_at || row.last_used_at < now - 60_000)) {
    const touch = hub.env.DB.prepare(`UPDATE tokens SET last_used_at = ?1 WHERE id = ?2`).bind(now, row.id).run();
    if (exec) exec.waitUntil(touch);
    else await touch;
  }
  if (!principal) throw new HttpError(401, "unauthorized", "unknown, expired or revoked token");
  await hit(hub, `tok:${principal.tokenId ?? "admin"}`, LIMITS.tokenRequestsPerMinute, 60_000);
  if (!isAdmin(principal) && !anyOf.some((s) => principal.scopes.has(s))) {
    throw new HttpError(403, "forbidden", `token needs scope ${anyOf.join(" or ")}`);
  }
  return principal;
}

/** A token sees only items it submitted, unless it is admin. */
export function canSee(p: Principal, item: ItemRow): boolean {
  return isAdmin(p) || (p.tokenId !== null && item.owner_token_id === p.tokenId);
}

/** Who the presented token is: for the CLI's `inkloop whoami` and config checks. */
export async function whoami(req: Request, _params: Params, ctx: ApiCtx): Promise<Response> {
  const p = await authenticate(req, ctx.hub, SCOPES, ctx.exec);
  return json({ token_id: p.tokenId, name: p.name, scopes: [...p.scopes], admin: isAdmin(p) });
}
