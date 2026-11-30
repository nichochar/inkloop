/** Drives the hub's OAuth flow the way a browser and an MCP client would. */
import { b64url, sha256 } from "../../src/lib/crypto.ts";
import { BASE, makeWorld, type World, type WorldOptions } from "./harness.ts";

export const OWNER_PASSWORD = "correct horse battery staple";
export const REDIRECT = "http://127.0.0.1:33418/callback";
export const MCP = `${BASE}/mcp`;

export function oauthWorld(opts: WorldOptions = {}): World {
  return makeWorld({ ...opts, env: { OWNER_PASSWORD, ...opts.env } });
}

export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  const verifier = b64url(b);
  return { verifier, challenge: b64url(await sha256(verifier)) };
}

/** A browser's cookies for the hub. */
export class Jar {
  cookies = new Map<string, string>();
  /** Raw Set-Cookie lines seen, for attribute checks. */
  raw: string[] = [];
  take(res: Response): void {
    for (const line of res.headers.getSetCookie()) {
      this.raw.push(line);
      const [pair] = line.split(";");
      const i = pair!.indexOf("=");
      this.cookies.set(pair!.slice(0, i).trim(), pair!.slice(i + 1).trim());
    }
  }
  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

export async function registerClient(w: World, body: Record<string, unknown> = {}): Promise<{ client_id: string } & Record<string, unknown>> {
  const res = await w.fetch("/oauth/register", {
    method: "POST",
    token: null,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Test Client", redirect_uris: [REDIRECT], ...body }),
  });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as { client_id: string };
}

export interface AuthParams {
  client_id: string;
  redirect_uri?: string;
  state?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  response_type?: string;
  scope?: string;
  resource?: string;
}

export function authorizeQuery(p: AuthParams): string {
  const q = new URLSearchParams({ response_type: "code", redirect_uri: REDIRECT, code_challenge_method: "S256", resource: MCP, ...p } as Record<string, string>);
  return `/oauth/authorize?${q}`;
}

export async function getPage(w: World, p: AuthParams, jar = new Jar(), headers: Record<string, string> = {}): Promise<{ res: Response; html: string; fields: Record<string, string>; jar: Jar }> {
  const res = await w.fetch(authorizeQuery(p), { token: null, headers: { cookie: jar.header(), ...headers } });
  jar.take(res);
  const html = await res.text();
  return { res, html, fields: hiddenFields(html), jar };
}

const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

export function hiddenFields(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) out[unescape(m[1]!)] = unescape(m[2]!);
  return out;
}

export async function postForm(
  w: World,
  fields: Record<string, string>,
  jar: Jar,
  headers: Record<string, string> = {},
): Promise<Response> {
  const res = await w.fetch("/oauth/authorize", {
    method: "POST",
    token: null,
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: jar.header(), origin: BASE, "sec-fetch-site": "same-origin", ...headers },
    body: new URLSearchParams(fields).toString(),
  });
  jar.take(res);
  return res;
}

/** GET the page, then Approve (with the password unless the jar holds an owner session). Returns the redirect. */
export async function approve(w: World, p: AuthParams, jar = new Jar(), password: string | null = OWNER_PASSWORD): Promise<{ res: Response; location: URL; jar: Jar }> {
  const page = await getPage(w, p, jar);
  if (page.res.status !== 200) throw new Error(`authorize page: ${page.res.status} ${page.html.slice(0, 300)}`);
  const res = await postForm(w, { ...page.fields, decision: "approve", ...(password !== null ? { password } : {}) }, jar);
  return { res, location: new URL(res.headers.get("location") ?? "about:blank"), jar };
}

export async function tokenRequest(w: World, params: Record<string, string>, headers: Record<string, string> = {}): Promise<Response> {
  return w.fetch("/oauth/token", {
    method: "POST",
    token: null,
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(params).toString(),
  });
}

export interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
  scope: string;
}

/** Register, approve, exchange: what an MCP client does the first time. */
export async function connect(
  w: World,
  opts: { jar?: Jar; clientName?: string; resource?: string; scope?: string; redirect?: string } = {},
): Promise<Tokens & { client_id: string; jar: Jar }> {
  const redirect = opts.redirect ?? REDIRECT;
  const { client_id } = await registerClient(w, { client_name: opts.clientName ?? "Test Client", redirect_uris: [redirect] });
  const { verifier, challenge } = await pkce();
  const { location, jar } = await approve(
    w,
    { client_id, code_challenge: challenge, state: "st-1", redirect_uri: redirect, resource: opts.resource ?? MCP, ...(opts.scope ? { scope: opts.scope } : {}) },
    opts.jar,
  );
  const code = location.searchParams.get("code");
  if (!code) throw new Error(`no code: ${location}`);
  const res = await tokenRequest(w, { grant_type: "authorization_code", code, redirect_uri: redirect, client_id, code_verifier: verifier, resource: opts.resource ?? MCP });
  if (res.status !== 200) throw new Error(`token: ${res.status} ${await res.text()}`);
  return { ...((await res.json()) as Tokens), client_id, jar };
}

/** One raw JSON-RPC call to /mcp (2025-era stateless shape). */
export async function mcpRaw(w: World, token: string | null, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<Response> {
  return w.fetch("/mcp", {
    method: "POST",
    token,
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}
