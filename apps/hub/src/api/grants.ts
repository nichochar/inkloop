import { HttpError, json, type Params } from "../lib/http.ts";
import { revokeGrant } from "../oauth/tokens.ts";
import { authenticate } from "./auth.ts";
import type { ApiCtx } from "./index.ts";

/**
 * Admin view of OAuth approvals: which clients hold access, and a way to cut
 * one off (a lost laptop, a client you no longer use). Revoking a grant
 * revokes its access and refresh tokens at once.
 */

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export async function listGrants(req: Request, _params: Params, ctx: ApiCtx): Promise<Response> {
  await authenticate(req, ctx.hub, ["admin"], ctx.exec);
  const rows = await ctx.hub.env.DB.prepare(
    `SELECT g.id, g.client_id, c.client_name, c.kind, g.scope, g.resource, g.created_at, g.last_used_at, g.revoked_at, g.revoked_reason
       FROM oauth_grants g LEFT JOIN oauth_clients c ON c.client_id = g.client_id
      ORDER BY g.created_at DESC LIMIT 200`,
  ).all<{
    id: string;
    client_id: string;
    client_name: string | null;
    kind: string | null;
    scope: string;
    resource: string;
    created_at: number;
    last_used_at: number | null;
    revoked_at: number | null;
    revoked_reason: string | null;
  }>();
  return json({
    grants: rows.results.map((g) => ({
      id: g.id,
      client_id: g.client_id,
      client_name: g.client_name,
      client_kind: g.kind,
      scope: g.scope,
      resource: g.resource,
      created_at: iso(g.created_at),
      last_used_at: iso(g.last_used_at),
      revoked_at: iso(g.revoked_at),
      revoked_reason: g.revoked_reason,
    })),
  });
}

export async function revokeGrantByAdmin(req: Request, params: Params, ctx: ApiCtx): Promise<Response> {
  await authenticate(req, ctx.hub, ["admin"], ctx.exec);
  if (!(await revokeGrant(ctx.hub, params.id!, "revoked by an admin"))) throw new HttpError(404, "not_found", `no active grant ${params.id}`);
  return json({ id: params.id, revoked: true });
}
