import { createMcpHandler } from "@modelcontextprotocol/server";
import type { Hub } from "../context.ts";
import { HttpError } from "../lib/http.ts";
import { authenticate, type Principal } from "../api/auth.ts";
import { mcpChallenge } from "../oauth/endpoints.ts";
import { issuer, mcpResource } from "../oauth/resources.ts";
import { buildServer } from "./server.ts";

/**
 * `/mcp`: Streamable HTTP, stateless. Each request authenticates its bearer
 * token (audience `<base>/mcp`), then a fresh server answers it. The SDK's
 * `createMcpHandler` speaks the 2026-07-28 revision (per-request `_meta`, no
 * sessions) and, for 2025-era clients, the stateless `initialize` fallback.
 * Nothing is kept between requests, so no Durable Object or KV is needed.
 */

/** Markdown is capped at 512 KiB by submit; JSON escaping can multiply that. */
const MAX_BODY = 4 * 1024 * 1024;

/** Browsers only: the hub's own origin and loopback pages (local inspectors). Server-side clients send no Origin. */
function originAllowed(hub: Hub, origin: string): boolean {
  if (origin === new URL(issuer(hub)).origin) return true;
  try {
    const u = new URL(origin);
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

function corsHeaders(origin: string): Record<string, string> {
  return {
    "access-control-allow-origin": origin,
    vary: "origin",
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-method, mcp-name, mcp-session-id, last-event-id",
    "access-control-expose-headers": "www-authenticate, mcp-session-id",
    "access-control-max-age": "86400",
  };
}

function jsonRpcError(status: number, message: string, headers: Record<string, string>): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

export async function handleMcp(req: Request, hub: Hub, exec: ExecutionContext): Promise<Response> {
  const origin = req.headers.get("origin");
  if (origin && !originAllowed(hub, origin)) return jsonRpcError(403, "origin not allowed", {});
  const cors = origin ? corsHeaders(origin) : {};
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

  let p: Principal;
  try {
    p = await authenticate(req, hub, ["read", "submit"], exec, mcpResource(hub));
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    if (e.status === 401) {
      const presented = /^Bearer\s+\S/i.test(req.headers.get("authorization") ?? "");
      const challenge = mcpChallenge(hub, presented ? { code: "invalid_token", description: "unknown, expired or revoked token" } : undefined);
      return jsonRpcError(401, presented ? "invalid token" : "authorization required", { ...cors, "www-authenticate": challenge });
    }
    if (e.status === 403) {
      const challenge = mcpChallenge(hub, { code: "insufficient_scope", description: "the token needs scope read or submit" });
      return jsonRpcError(403, "insufficient scope", { ...cors, "www-authenticate": challenge });
    }
    if (e.status === 429) return jsonRpcError(429, e.message, { ...cors, "retry-after": String(e.details.retry_after ?? 60) });
    throw e;
  }

  const handler = createMcpHandler(() => buildServer(hub, p), {
    legacy: "stateless",
    maxRequestBodySize: MAX_BODY,
    onerror: (err) => console.error(JSON.stringify({ msg: "mcp error", error: err.message })),
  });
  const res = await handler.fetch(req);
  if (!origin) return res;
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
  return out;
}
