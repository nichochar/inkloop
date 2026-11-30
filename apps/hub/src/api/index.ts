import { ConfigError, loadConfig } from "../config.ts";
import { makeHub, type Deps, type Hub } from "../context.ts";
import { dropboxConfigured, hasSecret, SECRET_NAMES, type Env } from "../env.ts";
import { effectiveRoutes, effectiveSinks, sinkProblem } from "../routing.ts";
import { errorMessage } from "../errors.ts";
import { HttpError, json, Router } from "../lib/http.ts";
import { POLL_STATUS_KEY } from "../pipeline/consumer.ts";
import { createToken, dropboxChallenge, dropboxHook, revokeToken } from "./admin.ts";
import { resolvePrincipal, whoami } from "./auth.ts";
import * as device from "./device.ts";
import { clientIp, hit, LIMITS } from "./limits.ts";
import * as items from "./items.ts";
import { listGrants, revokeGrantByAdmin } from "./grants.ts";
import * as oauth from "../oauth/endpoints.ts";
import { handleMcp } from "../mcp/endpoint.ts";

export interface ApiCtx {
  hub: Hub;
  exec: ExecutionContext;
}

const router = new Router<ApiCtx>()
  .on("GET", "/v1/whoami", whoami)
  .on("POST", "/v1/items", items.submit)
  .on("GET", "/v1/items", items.list)
  .on("GET", "/v1/items/:id", items.get)
  .on("POST", "/v1/items/:id/done", items.done)
  .on("POST", "/v1/items/:id/cancel", items.cancel)
  .on("GET", "/v1/items/:id/review", items.review)
  .on("GET", "/v1/items/:id/files/*", items.file)
  .on("GET", "/v1/device/pending", device.pending)
  .on("POST", "/v1/device/ack", device.ack)
  .on("POST", "/v1/device/ink", device.ink)
  .on("GET", "/v1/hooks/dropbox", dropboxChallenge)
  .on("POST", "/v1/hooks/dropbox", dropboxHook)
  .on("POST", "/v1/tokens", createToken)
  .on("DELETE", "/v1/tokens/:id", revokeToken)
  .on("GET", "/v1/oauth/grants", listGrants)
  .on("DELETE", "/v1/oauth/grants/:id", revokeGrantByAdmin);

/** OAuth (the hub is its own authorization server) and MCP. Handlers answer in their own formats. */
const oauthRouter = new Router<ApiCtx>()
  .on("GET", "/.well-known/oauth-authorization-server", async (_r, _p, c) => oauth.authorizationServerMetadata(c.hub))
  .on("GET", "/.well-known/oauth-protected-resource", async (_r, _p, c) => oauth.protectedResourceMetadata(c.hub, "api"))
  .on("GET", "/.well-known/oauth-protected-resource/mcp", async (_r, _p, c) => oauth.protectedResourceMetadata(c.hub, "mcp"))
  .on("POST", "/oauth/register", (r, _p, c) => oauth.register(r, c.hub))
  .on("GET", "/oauth/authorize", (r, _p, c) => oauth.authorizeGet(r, c.hub))
  .on("POST", "/oauth/authorize", (r, _p, c) => oauth.authorizePost(r, c.hub))
  .on("POST", "/oauth/token", (r, _p, c) => oauth.token(r, c.hub))
  .on("POST", "/oauth/revoke", (r, _p, c) => oauth.revoke(r, c.hub));
for (const path of ["/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/oauth/register", "/oauth/token", "/oauth/revoke"]) {
  oauthRouter.on("OPTIONS", path, async () => oauth.preflight());
}

const isOAuthPath = (p: string) => p.startsWith("/oauth/") || p.startsWith("/.well-known/");

/**
 * Public: `{ok, config_valid}` only (503 when the config is invalid, without
 * the reason). With any valid token: which integrations are configured (names
 * only, never values), effective sinks and routes, poll status, errors.
 */
async function health(req: Request, env: Env, now: number): Promise<Response> {
  let configValid = true;
  try {
    loadConfig(env);
  } catch {
    configValid = false;
  }
  let authorized = false;
  try {
    authorized = (await resolvePrincipal(req, env, now)) !== null;
  } catch {
    // D1 down: answer the public view.
  }
  if (!authorized) return json({ ok: configValid, config_valid: configValid }, configValid ? 200 : 503);

  const secrets = Object.fromEntries(SECRET_NAMES.map((n) => [n, hasSecret(env, n)]));
  const errors: string[] = [];
  let config: Record<string, unknown>;
  try {
    const cfg = loadConfig(env);
    const sinks = effectiveSinks(cfg, env);
    config = {
      ok: true,
      delivery: cfg.device.delivery,
      device_folder: cfg.device.folder,
      inbox_folder: cfg.inbox_folder,
      sinks: Object.fromEntries(
        Object.entries(sinks).map(([name, e]) => {
          const problem = sinkProblem(e, env);
          return [name, { type: e.type, usable: !problem, ...(problem ? { problem } : {}) }];
        }),
      ),
      // What each profile actually routes to, defaults applied.
      routes: effectiveRoutes(cfg, env, sinks),
      dropbox_webhook: hasSecret(env, "DROPBOX_APP_SECRET") ? "signed" : cfg.dropbox_webhook.allow_unsigned ? "unsigned" : "disabled",
    };
  } catch (e) {
    const message = e instanceof ConfigError ? e.message : "could not load config";
    errors.push(message);
    config = { ok: false, error: message };
  }
  let db: Record<string, unknown>;
  try {
    const rows = await env.DB.prepare(`SELECT key, value FROM kv WHERE key = ?1 OR key LIKE 'source.%.status'`)
      .bind(POLL_STATUS_KEY)
      .all<{ key: string; value: string }>();
    const status = Object.fromEntries(rows.results.map((r) => [r.key, JSON.parse(r.value) as unknown]));
    db = { ok: true, polls: status };
  } catch {
    errors.push("D1 is not reachable");
    db = { ok: false };
  }
  const integrations = {
    dropbox: dropboxConfigured(env),
    dropbox_webhook_signature: hasSecret(env, "DROPBOX_APP_SECRET"),
    anthropic: hasSecret(env, "ANTHROPIC_API_KEY"),
    gemini: hasSecret(env, "GEMINI_API_KEY"),
    github: hasSecret(env, "GITHUB_TOKEN"),
    notion: hasSecret(env, "NOTION_TOKEN"),
    webhook_signing: hasSecret(env, "WEBHOOK_SECRET"),
    signed_links: hasSecret(env, "FILE_SIGNING_KEY"),
    bootstrap_admin: hasSecret(env, "INKLOOP_ADMIN_TOKEN"),
  };
  const ok = errors.length === 0;
  return json(
    {
      ok,
      errors,
      config,
      db,
      integrations,
      unconfigured: Object.entries(secrets)
        .filter(([, v]) => !v)
        .map(([k]) => k),
    },
    ok ? 200 : 503,
  );
}

export async function handleFetch(req: Request, env: Env, deps: Deps, exec: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === "/healthz" && (req.method === "GET" || req.method === "HEAD")) return health(req, env, deps.now());
  try {
    let hub: Hub;
    try {
      hub = makeHub(env, deps);
    } catch (e) {
      if (e instanceof ConfigError) throw new HttpError(503, "config_invalid", e.message);
      throw e;
    }
    // The Dropbox webhook has its own, tighter bucket.
    if (!url.pathname.startsWith("/v1/hooks/")) await hit(hub, `ip:${clientIp(req)}`, LIMITS.ipRequestsPerMinute, 60_000);
    if (url.pathname === "/mcp") return await handleMcp(req, hub, exec);
    if (isOAuthPath(url.pathname)) return await oauthRouter.handle(req, { hub, exec });
    return await router.handle(req, { hub, exec });
  } catch (e) {
    if (e instanceof HttpError) return e.toResponse();
    console.error(JSON.stringify({ msg: "unhandled", method: req.method, path: url.pathname, error: errorMessage(e) }));
    return new HttpError(500, "internal", "internal error").toResponse();
  }
}
