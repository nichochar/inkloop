import { hashAgentToken, TOKEN_PREFIX, type Scope } from "@inkloop/shared";
import { HttpError } from "./http";

export interface Principal {
  tokenId: string;
  name: string;
  scopes: Set<string>;
}

/** Resolve `Authorization: Bearer ilk_...` against hashed tokens in D1. */
export async function authenticate(req: Request, db: D1Database, need: Scope, now: number): Promise<Principal> {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  if (!m || !m[1]!.startsWith(TOKEN_PREFIX) || m[1]!.length > 200) {
    throw new HttpError(401, "unauthorized", "missing or malformed bearer token", {});
  }
  const hash = await hashAgentToken(m[1]!);
  const row = await db
    .prepare(
      `SELECT id, name, scopes FROM tokens
        WHERE token_hash = ?1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?2)`,
    )
    .bind(hash, now)
    .first<{ id: string; name: string; scopes: string }>();
  if (!row) throw new HttpError(401, "unauthorized", "unknown, expired or revoked token");
  const scopes = new Set(row.scopes.split(/\s+/).filter(Boolean));
  if (!scopes.has(need)) throw new HttpError(403, "forbidden", `token lacks scope ${need}`);
  return { tokenId: row.id, name: row.name, scopes };
}
