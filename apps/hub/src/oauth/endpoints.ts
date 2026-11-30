import type { Hub } from "../context.ts";
import { HttpError, mediaType, readBodyCapped } from "../lib/http.ts";
import { clientIp, hit } from "../api/limits.ts";
import { getClient, isLoopbackRedirect, OAuthError, redirectUriMatches, redirectUriProblem, registerClient, type OAuthClient } from "./clients.ts";
import {
  csrfFor,
  csrfValid,
  hasOwnerSession,
  ownerPasswordProblem,
  passwordMatches,
  sessionCookie,
} from "./owner.ts";
import { approvalPage, errorPage, PAGE_HEADERS } from "./page.ts";
import { apiResource, canonicalResource, issuer, knownResources, mcpResource, mcpResourceMetadataUrl, OAUTH_SCOPES } from "./resources.ts";
import {
  consumeCode,
  consumeRefresh,
  createCode,
  getGrant,
  grantScopes,
  issueTokens,
  pkceMatches,
  PKCE_CHALLENGE_RE,
  REFRESH_PREFIX,
  revokeGrant,
} from "./tokens.ts";
import { hashToken, TOKEN_PREFIX } from "../lib/crypto.ts";

/**
 * The hub as its own OAuth 2.1 authorization server, per the MCP
 * authorization spec (2026-07-28): RFC 8414 and RFC 9728 metadata, Client ID
 * Metadata Documents and RFC 7591 registration, authorization code + PKCE
 * S256, rotating refresh tokens with reuse detection, RFC 7009 revocation,
 * RFC 9207 `iss` in every authorization response.
 */

const MAX_FORM_BYTES = 16 * 1024;
const MAX_STATE = 1024;

/** Password attempts on the approval page: per IP, and for the whole hub. */
export const PASSWORD_LIMITS = {
  perIp: { limit: 5, windowMs: 15 * 60_000 },
  // High enough that a stranger cannot lock the owner out; far too low to guess a 12-character password.
  global: { limit: 200, windowMs: 24 * 60 * 60_000 },
} as const;
const TOKEN_REQUESTS_PER_IP_PER_MINUTE = 60;
const REGISTRATIONS_PER_IP_PER_HOUR = 20;

const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
  "access-control-max-age": "86400",
};

function oauthJson(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", pragma: "no-cache", ...CORS, ...headers },
  });
}

function oauthError(status: number, error: string, description: string, headers: Record<string, string> = {}): Response {
  return oauthJson(status, { error, error_description: description }, headers);
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

/** A 429 from the shared rate limiter as an OAuth-style error. */
async function limited(hub: Hub, bucket: string, limit: number, windowMs: number): Promise<Response | null> {
  try {
    await hit(hub, bucket, limit, windowMs);
    return null;
  } catch (e) {
    if (e instanceof HttpError && e.status === 429) {
      const wait = String(e.details.retry_after ?? 60);
      return oauthError(429, "rate_limited", e.message, { "retry-after": wait });
    }
    throw e;
  }
}

// ---------------------------------------------------------------- metadata

export function authorizationServerMetadata(hub: Hub): Response {
  const base = issuer(hub);
  return oauthJson(200, {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    scopes_supported: [...OAUTH_SCOPES],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  });
}

/** RFC 9728. `which`: the MCP endpoint (path-inserted URI) or the HTTP API (root URI). */
export function protectedResourceMetadata(hub: Hub, which: "mcp" | "api"): Response {
  return oauthJson(200, {
    resource: which === "mcp" ? mcpResource(hub) : apiResource(hub),
    authorization_servers: [issuer(hub)],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: which === "mcp" ? "inkloop (MCP)" : "inkloop API",
  });
}

/** The 401 challenge for `/mcp` (RFC 6750 §3, RFC 9728 §5.1). */
export function mcpChallenge(hub: Hub, error?: { code: "invalid_token" | "insufficient_scope"; description: string }): string {
  const parts = [`resource_metadata="${mcpResourceMetadataUrl(hub)}"`, `scope="${OAUTH_SCOPES.join(" ")}"`];
  if (error) parts.push(`error="${error.code}"`, `error_description="${error.description.replace(/["\\]/g, "")}"`);
  return `Bearer ${parts.join(", ")}`;
}

// ---------------------------------------------------------------- registration

export async function register(req: Request, hub: Hub): Promise<Response> {
  const lim = await limited(hub, `oauth-register:${clientIp(req)}`, REGISTRATIONS_PER_IP_PER_HOUR, 3_600_000);
  if (lim) return lim;
  if (mediaType(req) !== "application/json") return oauthError(400, "invalid_client_metadata", "send the client metadata as application/json");
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(await readBodyCapped(req, MAX_FORM_BYTES)));
  } catch (e) {
    if (e instanceof HttpError) return oauthError(e.status, "invalid_client_metadata", e.message);
    return oauthError(400, "invalid_client_metadata", "body is not valid JSON");
  }
  try {
    return oauthJson(201, await registerClient(hub, body));
  } catch (e) {
    if (e instanceof OAuthError) return oauthError(e.status, e.error, e.description);
    throw e;
  }
}

// ---------------------------------------------------------------- authorize

class PageError extends Error {
  constructor(
    readonly status: number,
    readonly title: string,
    message: string,
  ) {
    super(message);
  }
}

/** An error the client should hear about: sent back to its (already validated) redirect URI. */
class RedirectError extends Error {
  constructor(
    readonly redirectUri: string,
    readonly state: string | null,
    readonly error: string,
    message: string,
  ) {
    super(message);
  }
}

const AUTH_PARAMS = ["response_type", "client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope", "resource"] as const;
type AuthParam = (typeof AUTH_PARAMS)[number];

interface AuthRequest {
  client: OAuthClient;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  scope: string;
  resource: string;
  /** The parameters as received, carried through the form. */
  raw: Partial<Record<AuthParam, string>>;
}

function readAuthParams(params: URLSearchParams): Partial<Record<AuthParam, string>> {
  const out: Partial<Record<AuthParam, string>> = {};
  for (const p of AUTH_PARAMS) {
    const all = params.getAll(p);
    if (all.length > 1) throw new PageError(400, "Invalid request", `The parameter ${p} appears more than once.`);
    if (all.length === 1) out[p] = all[0]!;
  }
  return out;
}

/**
 * Validate an authorization request (RFC 6749 §4.1.2.1 order): problems with
 * the client or redirect URI are shown here and never redirected (no open
 * redirects); everything after that goes back to the client.
 */
async function validateAuthRequest(hub: Hub, params: URLSearchParams, ip: string): Promise<AuthRequest> {
  const raw = readAuthParams(params);
  if (!raw.client_id) throw new PageError(400, "Invalid request", "The app did not say who it is (client_id is missing).");
  let client: OAuthClient;
  try {
    client = await getClient(hub, raw.client_id, true, ip);
  } catch (e) {
    if (e instanceof OAuthError) throw new PageError(400, "Unknown app", e.description);
    throw e;
  }
  const ru = raw.redirect_uri;
  if (!ru) throw new PageError(400, "Invalid request", "The app did not say where to return (redirect_uri is missing).");
  if (redirectUriProblem(ru) || !redirectUriMatches(client.redirect_uris, ru)) {
    throw new PageError(400, "Invalid redirect", "This redirect_uri is not registered for the app, so the hub will not send anything there.");
  }
  const state = raw.state ?? null;
  if (state !== null && state.length > MAX_STATE) throw new RedirectError(ru, null, "invalid_request", `state is longer than ${MAX_STATE} characters`);
  if (raw.response_type !== "code") throw new RedirectError(ru, state, "unsupported_response_type", "only response_type=code is supported");
  if (!raw.code_challenge || !PKCE_CHALLENGE_RE.test(raw.code_challenge)) {
    throw new RedirectError(ru, state, "invalid_request", "PKCE is required: send code_challenge (S256, 43 characters)");
  }
  if (raw.code_challenge_method !== "S256") throw new RedirectError(ru, state, "invalid_request", "code_challenge_method must be S256");
  let resource = mcpResource(hub);
  if (raw.resource !== undefined) {
    const r = canonicalResource(raw.resource);
    if (!r || !knownResources(hub).includes(r)) throw new RedirectError(ru, state, "invalid_target", `unknown resource; use ${mcpResource(hub)}`);
    resource = r;
  }
  return { client, redirectUri: ru, state, codeChallenge: raw.code_challenge, scope: grantScopes(raw.scope ?? null), resource, raw };
}

/** What the CSRF token is bound to: the validated request, in a fixed order. */
const fingerprint = (a: AuthRequest) => JSON.stringify([a.client.client_id, a.redirectUri, a.state, a.codeChallenge, a.scope, a.resource]);

function redirectTo(hub: Hub, redirectUri: string, params: Record<string, string | null>, extraHeaders: Record<string, string> = {}): Response {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== null) u.searchParams.set(k, v);
  u.searchParams.set("iss", issuer(hub));
  const headers = new Headers({ location: u.toString(), "cache-control": "no-store", "referrer-policy": "no-referrer" });
  for (const [k, v] of Object.entries(extraHeaders)) headers.append(k, v);
  return new Response(null, { status: 302, headers });
}

function authErrorResponse(hub: Hub, e: unknown): Response {
  if (e instanceof PageError) return errorPage(e.status, e.title, e.message);
  if (e instanceof RedirectError) return redirectTo(hub, e.redirectUri, { error: e.error, error_description: e.message, state: e.state });
  if (e instanceof HttpError && e.status === 429) {
    return errorPage(429, "Too many attempts", `Too many attempts. Try again in ${e.details.retry_after ?? 60} seconds.`, {
      "retry-after": String(e.details.retry_after ?? 60),
    });
  }
  throw e;
}

/**
 * The remembered browser skips the password only for an app the owner has
 * approved before. A new app always needs it, so a page that tricks a click
 * onto Approve cannot hand a token to an app it registered itself.
 */
async function needsPassword(hub: Hub, req: Request, a: AuthRequest): Promise<boolean> {
  return a.client.approved_at === null || !(await hasOwnerSession(hub, req));
}

async function renderApproval(hub: Hub, req: Request, a: AuthRequest, status: number, error?: string): Promise<Response> {
  const { token, setCookie } = await csrfFor(hub, req, fingerprint(a));
  const fields: Record<string, string> = {};
  for (const [k, v] of Object.entries(a.raw)) if (v !== undefined) fields[k] = v;
  fields.csrf = token;
  const html = approvalPage({
    clientName: a.client.client_name,
    kind: a.client.kind,
    clientId: a.client.client_id,
    redirectUri: a.redirectUri,
    loopback: isLoopbackRedirect(new URL(a.redirectUri)),
    scopes: a.scope.split(" "),
    audience: a.resource === mcpResource(hub) ? "mcp" : "api",
    fields,
    needPassword: await needsPassword(hub, req, a),
    ...(error ? { error } : {}),
  });
  const headers = new Headers(PAGE_HEADERS);
  if (setCookie) headers.append("set-cookie", setCookie);
  return new Response(html, { status, headers });
}

export async function authorizeGet(req: Request, hub: Hub): Promise<Response> {
  const problem = ownerPasswordProblem(hub);
  if (problem) return errorPage(503, "Approvals are switched off", problem);
  try {
    const a = await validateAuthRequest(hub, new URL(req.url).searchParams, clientIp(req));
    return await renderApproval(hub, req, a, 200);
  } catch (e) {
    return authErrorResponse(hub, e);
  }
}

export async function authorizePost(req: Request, hub: Hub): Promise<Response> {
  const problem = ownerPasswordProblem(hub);
  if (problem) return errorPage(503, "Approvals are switched off", problem);
  // Browsers say where a POST comes from; a form on another site is refused outright.
  const origin = req.headers.get("origin");
  const site = req.headers.get("sec-fetch-site");
  // "Origin: null" is what a browser sends when a referrer policy hides the origin; Sec-Fetch-Site, which a page
  // cannot forge, then says whether the form was the hub's own.
  const opaqueOrigin = origin === "null";
  const foreignOrigin = !!origin && !opaqueOrigin && origin !== new URL(issuer(hub)).origin;
  if (foreignOrigin || (opaqueOrigin && site !== "same-origin") || (site && site !== "same-origin" && site !== "none")) {
    return errorPage(403, "Request refused", "This approval did not come from the hub's own page.");
  }
  try {
    if (mediaType(req) !== "application/x-www-form-urlencoded") throw new PageError(415, "Invalid request", "Unexpected form encoding.");
    let form: URLSearchParams;
    try {
      form = new URLSearchParams(new TextDecoder().decode(await readBodyCapped(req, MAX_FORM_BYTES)));
    } catch {
      throw new PageError(413, "Invalid request", "The form is too large.");
    }
    const a = await validateAuthRequest(hub, form, clientIp(req));
    if (!(await csrfValid(hub, req, fingerprint(a), form.get("csrf")))) {
      throw new PageError(403, "Approval expired", "This approval form expired or did not come from this page. Go back to the app and start the sign-in again.");
    }
    const decision = form.get("decision");
    if (decision === "deny") throw new RedirectError(a.redirectUri, a.state, "access_denied", "the owner denied the request");
    if (decision !== "approve") throw new PageError(400, "Invalid request", "Choose Approve or Deny.");

    const extra: Record<string, string> = {};
    if (await needsPassword(hub, req, a)) {
      const password = form.get("password") ?? "";
      if (!password) return await renderApproval(hub, req, a, 401, "Enter the owner password.");
      await hit(hub, `owner-pw:${clientIp(req)}`, PASSWORD_LIMITS.perIp.limit, PASSWORD_LIMITS.perIp.windowMs);
      await hit(hub, "owner-pw:all", PASSWORD_LIMITS.global.limit, PASSWORD_LIMITS.global.windowMs);
      if (!(await passwordMatches(hub, password))) {
        console.log(JSON.stringify({ msg: "oauth: wrong owner password", client: a.client.client_id }));
        return await renderApproval(hub, req, a, 401, "Wrong password.");
      }
      extra["set-cookie"] = await sessionCookie(hub);
    }
    const code = await createCode(hub, {
      clientId: a.client.client_id,
      redirectUri: a.redirectUri,
      codeChallenge: a.codeChallenge,
      scope: a.scope,
      resource: a.resource,
    });
    console.log(JSON.stringify({ msg: "oauth: approved", client: a.client.client_id, name: a.client.client_name, scope: a.scope, resource: a.resource }));
    return redirectTo(hub, a.redirectUri, { code, state: a.state }, extra);
  } catch (e) {
    return authErrorResponse(hub, e);
  }
}

// ---------------------------------------------------------------- token

async function readTokenForm(req: Request): Promise<URLSearchParams | Response> {
  if (mediaType(req) !== "application/x-www-form-urlencoded") return oauthError(400, "invalid_request", "send application/x-www-form-urlencoded");
  let form: URLSearchParams;
  try {
    form = new URLSearchParams(new TextDecoder().decode(await readBodyCapped(req, MAX_FORM_BYTES)));
  } catch {
    return oauthError(400, "invalid_request", "body too large");
  }
  for (const k of new Set(form.keys())) {
    if (form.getAll(k).length > 1) return oauthError(400, "invalid_request", `parameter ${k} appears more than once`);
  }
  return form;
}

/** Public clients send client_id in the body; some send it as HTTP Basic with an empty secret. */
function clientIdOf(req: Request, form: URLSearchParams): string | Response {
  const body = form.get("client_id");
  const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(req.headers.get("authorization") ?? "");
  let basic: string | null = null;
  if (m) {
    try {
      const decoded = atob(m[1]!);
      basic = decodeURIComponent(decoded.slice(0, decoded.includes(":") ? decoded.indexOf(":") : undefined));
    } catch {
      return oauthError(401, "invalid_client", "malformed Basic credentials");
    }
  }
  if (body && basic && body !== basic) return oauthError(400, "invalid_request", "client_id differs between body and Authorization header");
  const id = body ?? basic;
  if (!id) return oauthError(401, "invalid_client", "client_id is required");
  return id;
}

export async function token(req: Request, hub: Hub): Promise<Response> {
  const lim = await limited(hub, `oauth-token:${clientIp(req)}`, TOKEN_REQUESTS_PER_IP_PER_MINUTE, 60_000);
  if (lim) return lim;
  const form = await readTokenForm(req);
  if (form instanceof Response) return form;
  const clientId = clientIdOf(req, form);
  if (clientId instanceof Response) return clientId;
  let client: OAuthClient;
  try {
    client = await getClient(hub, clientId, false);
  } catch (e) {
    if (e instanceof OAuthError) return oauthError(401, "invalid_client", e.description);
    throw e;
  }
  const grantType = form.get("grant_type");
  if (grantType === "authorization_code") return exchangeCode(hub, client, form);
  if (grantType === "refresh_token") return refresh(hub, client, form);
  return oauthError(400, "unsupported_grant_type", "grant_type must be authorization_code or refresh_token");
}

async function exchangeCode(hub: Hub, client: OAuthClient, form: URLSearchParams): Promise<Response> {
  const code = form.get("code") ?? "";
  const found = await consumeCode(hub, code);
  if (!found) return oauthError(400, "invalid_grant", "unknown authorization code");
  const { row, reused } = found;
  if (reused) {
    // RFC 6749 §4.1.2 / OAuth 2.1 §4.1.3: a code used twice may be stolen; revoke what it produced.
    await revokeGrant(hub, row.grant_id, "authorization code reused");
    return oauthError(400, "invalid_grant", "authorization code was already used");
  }
  if (row.expires_at <= hub.now()) return oauthError(400, "invalid_grant", "authorization code expired");
  if (row.client_id !== client.client_id) return oauthError(400, "invalid_grant", "authorization code was issued to another client");
  if (form.get("redirect_uri") !== row.redirect_uri) return oauthError(400, "invalid_grant", "redirect_uri does not match the authorization request");
  if (!(await pkceMatches(form.get("code_verifier") ?? "", row.code_challenge))) return oauthError(400, "invalid_grant", "PKCE code_verifier does not match");
  const resource = form.get("resource");
  if (resource !== null && canonicalResource(resource) !== row.resource) return oauthError(400, "invalid_target", "resource does not match the authorization request");
  const grant = { id: row.grant_id, client_id: client.client_id, scope: row.scope, resource: row.resource, revoked_at: null };
  return oauthJson(200, await issueTokens(hub, grant, client.client_name, row.scope, true));
}

async function refresh(hub: Hub, client: OAuthClient, form: URLSearchParams): Promise<Response> {
  const found = await consumeRefresh(hub, form.get("refresh_token") ?? "");
  if (!found) return oauthError(400, "invalid_grant", "unknown, expired or revoked refresh token");
  const { row, reused } = found;
  if (reused) {
    await revokeGrant(hub, row.grant_id, "refresh token reused");
    return oauthError(400, "invalid_grant", "refresh token was already used; every token of this grant is now revoked, sign in again");
  }
  if (row.client_id !== client.client_id) {
    await revokeGrant(hub, row.grant_id, "refresh token presented by another client");
    return oauthError(400, "invalid_grant", "refresh token was issued to another client");
  }
  const grant = await getGrant(hub, row.grant_id);
  if (!grant || grant.revoked_at !== null) return oauthError(400, "invalid_grant", "the grant was revoked");
  const resource = form.get("resource");
  if (resource !== null && canonicalResource(resource) !== grant.resource) return oauthError(400, "invalid_target", "resource does not match the grant");
  let scope = grant.scope;
  const asked = form.get("scope");
  if (asked !== null) {
    const want = asked.split(" ").filter(Boolean);
    const have = grant.scope.split(" ");
    if (!want.length || want.some((s) => !have.includes(s))) return oauthError(400, "invalid_scope", `scope must be a subset of: ${grant.scope}`);
    scope = have.filter((s) => want.includes(s)).join(" ");
  }
  return oauthJson(200, await issueTokens(hub, grant, client.client_name, scope));
}

// ---------------------------------------------------------------- revoke

/** RFC 7009. Revokes the whole grant behind a refresh or OAuth access token. Always 200 for unknown tokens. */
export async function revoke(req: Request, hub: Hub): Promise<Response> {
  const lim = await limited(hub, `oauth-token:${clientIp(req)}`, TOKEN_REQUESTS_PER_IP_PER_MINUTE, 60_000);
  if (lim) return lim;
  const form = await readTokenForm(req);
  if (form instanceof Response) return form;
  const clientId = clientIdOf(req, form);
  if (clientId instanceof Response) return clientId;
  const tok = form.get("token");
  if (!tok) return oauthError(400, "invalid_request", "token is required");
  const hash = await hashToken(tok);
  let row: { grant_id: string | null; client_id: string | null } | null = null;
  if (tok.startsWith(REFRESH_PREFIX)) {
    row = await hub.env.DB.prepare(`SELECT grant_id, client_id FROM oauth_refresh_tokens WHERE token_hash = ?1`).bind(hash).first();
  } else if (tok.startsWith(TOKEN_PREFIX)) {
    row = await hub.env.DB.prepare(`SELECT grant_id, client_id FROM tokens WHERE token_hash = ?1`).bind(hash).first();
  }
  // Only the client a token was issued to may revoke it; minted tokens are revoked by an admin.
  if (row?.grant_id && row.client_id === clientId) await revokeGrant(hub, row.grant_id, "revoked by the client");
  return oauthJson(200, {});
}
