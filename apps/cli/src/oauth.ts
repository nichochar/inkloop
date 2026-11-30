import { createHash, randomBytes } from "node:crypto";
import { open, readFile, stat, unlink } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { hostname } from "node:os";
import { USER_AGENT } from "./client.ts";
import { configPath, saveConfig, type OAuthStored, type ResolvedConfig, type StoredConfig } from "./config.ts";
import { CliError, EXIT } from "./errors.ts";
import type { Io } from "./io.ts";

/**
 * `inkloop login` in a browser: the hub is an OAuth 2.1 authorization server
 * and the CLI a public client (RFC 8252 native app). Discovery (RFC 8414),
 * registration (RFC 7591) with a loopback redirect whose port is picked at run
 * time, PKCE S256, the issuer check of RFC 9207, and tokens bound to the hub
 * API (`resource` = the hub URL). Access tokens last an hour and are refreshed
 * before use; refresh tokens rotate.
 */

const CALLBACK_PATH = "/callback";
const REGISTERED_REDIRECT = `http://127.0.0.1${CALLBACK_PATH}`;
const LOGIN_TIMEOUT_MS = 5 * 60_000;
/** Refresh this long before the access token expires. */
const REFRESH_MARGIN_MS = 2 * 60_000;
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 15_000;

interface Metadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  revocation_endpoint?: string;
  code_challenge_methods_supported?: string[];
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
}

const b64url = (b: Buffer) => b.toString("base64url");

async function getJson<T>(io: Io, url: string, init: RequestInit = {}): Promise<{ status: number; body: T | null }> {
  let res: Response;
  try {
    res = await io.fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(30_000), headers: { "user-agent": USER_AGENT, accept: "application/json", ...init.headers } });
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    throw new CliError(`cannot reach ${new URL(url).origin}: ${err.cause?.code ?? err.message}`);
  }
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) as T };
  } catch {
    return { status: res.status, body: null };
  }
}

/** RFC 8414 metadata, checked: the issuer is the hub itself, S256 is supported, endpoints stay on the hub's origin. */
export async function discover(io: Io, hubUrl: string): Promise<Metadata> {
  const { status, body } = await getJson<Metadata>(io, `${hubUrl}/.well-known/oauth-authorization-server`);
  if (status !== 200 || !body) throw new CliError(`${hubUrl} does not offer browser login (no OAuth metadata, HTTP ${status}). Update the hub, or log in with a token: inkloop login --url ${hubUrl} --paste-token`);
  if (body.issuer !== hubUrl) throw new CliError(`the hub's OAuth issuer is ${body.issuer}, not ${hubUrl}; refusing to continue`);
  if (!body.code_challenge_methods_supported?.includes("S256")) throw new CliError("the hub does not support PKCE S256; refusing to continue");
  const origin = new URL(hubUrl).origin;
  for (const k of ["authorization_endpoint", "token_endpoint", "registration_endpoint", "revocation_endpoint"] as const) {
    const v = body[k];
    if (v !== undefined && new URL(v).origin !== origin) throw new CliError(`the hub's ${k} is on another origin (${v}); refusing to continue`);
  }
  return body;
}

async function register(io: Io, meta: Metadata): Promise<string> {
  if (!meta.registration_endpoint) throw new CliError("the hub does not accept client registration");
  const { status, body } = await getJson<{ client_id?: string; error_description?: string }>(io, meta.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: `inkloop CLI (${hostname().slice(0, 60)})`,
      redirect_uris: [REGISTERED_REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: "native",
    }),
  });
  if (status !== 201 || !body?.client_id) throw new CliError(`client registration failed (HTTP ${status})${body?.error_description ? `: ${body.error_description}` : ""}`);
  return body.client_id;
}

async function tokenRequest(io: Io, meta: Metadata, params: Record<string, string>): Promise<TokenResponse> {
  const { status, body } = await getJson<TokenResponse & { error?: string; error_description?: string }>(io, meta.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  if (status !== 200 || !body?.access_token) {
    const why = body?.error ? `${body.error}${body.error_description ? `: ${body.error_description}` : ""}` : `HTTP ${status}`;
    throw new CliError(`the hub refused the token request (${why})`, body?.error === "invalid_grant" ? EXIT.auth : EXIT.failure);
  }
  return body;
}

interface Callback {
  code: string;
  state: string | null;
  iss: string | null;
  error: string | null;
  errorDescription: string | null;
}

function parseCallback(u: URL): Callback {
  const q = u.searchParams;
  return { code: q.get("code") ?? "", state: q.get("state"), iss: q.get("iss"), error: q.get("error"), errorDescription: q.get("error_description") };
}

const PAGE = (msg: string) =>
  `<!doctype html><meta charset="utf-8"><title>inkloop</title><body style="font:16px system-ui;margin:3rem auto;max-width:30rem;padding:0 1rem"><p>${msg}</p></body>`;

/** Listen on 127.0.0.1 (random port) for the one redirect carrying our state. */
async function startCallbackServer(state: string): Promise<{ port: number; result: Promise<Callback>; close: () => void }> {
  let server!: Server;
  let timer: NodeJS.Timeout | undefined;
  const result = new Promise<Callback>((resolve, reject) => {
    server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname !== CALLBACK_PATH || u.searchParams.get("state") !== state) {
        res.writeHead(404, { "content-type": "text/plain" }).end("not found");
        return;
      }
      const cb = parseCallback(u);
      const ok = !cb.error && cb.code;
      res
        .writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" })
        .end(PAGE(ok ? "inkloop is logged in. You can close this tab." : "Login did not complete. See the terminal."));
      resolve(cb);
    });
    timer = setTimeout(() => reject(new CliError("no answer from the browser within 5 minutes", EXIT.auth)), LOGIN_TIMEOUT_MS);
    timer.unref();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = (server.address() as { port: number }).port;
  return {
    port,
    result,
    close: () => {
      clearTimeout(timer);
      server.close();
      server.closeAllConnections?.();
    },
  };
}

export interface BrowserLoginResult {
  token: string;
  oauth: OAuthStored;
}

/**
 * The whole flow. `noBrowser`: for a shell on another machine, print the URL
 * and read back the address the browser ended on (its page will not load,
 * but the address carries the code).
 */
export async function browserLogin(io: Io, hubUrl: string, opts: { noBrowser: boolean; clientId?: string }): Promise<BrowserLoginResult> {
  const meta = await discover(io, hubUrl);
  const clientId = opts.clientId ?? (await register(io, meta));
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(16));

  let server: Awaited<ReturnType<typeof startCallbackServer>> | null = null;
  let redirectUri = REGISTERED_REDIRECT;
  if (!opts.noBrowser) {
    server = await startCallbackServer(state);
    redirectUri = `http://127.0.0.1:${server.port}${CALLBACK_PATH}`;
  }
  const auth = new URL(meta.authorization_endpoint);
  for (const [k, v] of Object.entries({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    scope: "submit read",
    resource: hubUrl,
  })) {
    auth.searchParams.set(k, v);
  }

  let cb: Callback;
  try {
    if (server) {
      const opened = await io.openBrowser(auth.toString());
      io.stderr(
        opened
          ? `Opened your browser to approve this login. If it did not open, visit:\n  ${auth}\n`
          : `Open this address in a browser on this computer to approve the login:\n  ${auth}\n`,
      );
      io.stderr("Waiting for the approval...\n");
      cb = await server.result;
    } else {
      if (!io.stdinIsTTY) throw new CliError("--no-browser needs a terminal to paste the address into", EXIT.usage);
      io.stderr(
        `Open this address in any browser and approve:\n  ${auth}\nThe browser then tries to load an http://127.0.0.1/... page that will not open. Copy that address from the address bar.\n`,
      );
      const pasted = (await io.promptHidden("Address the browser ended on: ")).trim();
      let u: URL;
      try {
        u = new URL(pasted);
      } catch {
        throw new CliError("that is not an address; run inkloop login again", EXIT.usage);
      }
      cb = parseCallback(u);
      if (cb.state !== state) throw new CliError("that address is not from this login (state does not match)", EXIT.auth);
    }
  } finally {
    server?.close();
  }
  // RFC 9207: a response that names an issuer must name ours.
  if (cb.iss !== null && cb.iss !== meta.issuer) throw new CliError(`the approval came from ${cb.iss}, not ${meta.issuer}; refusing it`, EXIT.auth);
  if (cb.error) throw new CliError(cb.error === "access_denied" ? "the login was denied in the browser" : `login failed: ${cb.error}${cb.errorDescription ? ` (${cb.errorDescription})` : ""}`, EXIT.auth);
  if (!cb.code) throw new CliError("the browser returned no authorization code", EXIT.auth);

  const t = await tokenRequest(io, meta, {
    grant_type: "authorization_code",
    code: cb.code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
    resource: hubUrl,
  });
  if (!t.refresh_token) throw new CliError("the hub issued no refresh token");
  return { token: t.access_token, oauth: { issuer: meta.issuer, client_id: clientId, refresh_token: t.refresh_token, expires_at: io.now() + (t.expires_in ?? 3600) * 1000 } };
}

async function withLock<T>(io: Io, fn: () => Promise<T>): Promise<T> {
  const lock = configPath(io) + ".lock";
  const start = io.now();
  for (;;) {
    try {
      const fh = await open(lock, "wx", 0o600);
      await fh.close();
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - (await stat(lock)).mtimeMs > LOCK_STALE_MS) await unlink(lock).catch(() => {});
      } catch {
        // Released between the open and the stat.
      }
      if (io.now() - start > LOCK_WAIT_MS) throw new CliError(`another inkloop is refreshing the login (${lock}); try again`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    return await fn();
  } finally {
    await unlink(lock).catch(() => {});
  }
}

/**
 * The token to use: the configured one, refreshed first when it came from a
 * browser login and is about to expire. Refreshing holds a lock on the config
 * file and re-reads it, so parallel commands rotate the refresh token once
 * (the hub revokes the whole login when a used refresh token comes back).
 */
export async function freshToken(io: Io, cfg: ResolvedConfig): Promise<string | undefined> {
  if (cfg.tokenSource !== "file" || !cfg.oauth || !cfg.url) return cfg.token;
  if (cfg.oauth.expires_at - REFRESH_MARGIN_MS > io.now()) return cfg.token;
  return withLock(io, async () => {
    // Another process may have refreshed while we waited.
    let stored: StoredConfig;
    try {
      stored = JSON.parse(await readFile(configPath(io), "utf8")) as StoredConfig;
    } catch {
      throw new CliError("the config changed while refreshing; run inkloop login again", EXIT.auth);
    }
    if (!stored.oauth || !stored.url) throw new CliError("the login was replaced; run inkloop login again", EXIT.auth);
    if (stored.token && stored.oauth.expires_at - REFRESH_MARGIN_MS > io.now()) return stored.token;
    const meta = await discover(io, stored.url);
    if (meta.issuer !== stored.oauth.issuer) throw new CliError("the hub's issuer changed; run inkloop login again", EXIT.auth);
    let t: TokenResponse;
    try {
      t = await tokenRequest(io, meta, { grant_type: "refresh_token", refresh_token: stored.oauth.refresh_token, client_id: stored.oauth.client_id, resource: stored.url });
    } catch (e) {
      if (e instanceof CliError && e.exitCode === EXIT.auth) throw new CliError("the browser login expired or was revoked; run inkloop login again", EXIT.auth);
      throw e;
    }
    const oauth: OAuthStored = { ...stored.oauth, refresh_token: t.refresh_token ?? stored.oauth.refresh_token, expires_at: io.now() + (t.expires_in ?? 3600) * 1000 };
    await saveConfig(io, { url: stored.url, token: t.access_token, oauth });
    return t.access_token;
  });
}

/** RFC 7009: revoke the browser login's grant on the hub. Best effort. */
export async function revokeLogin(io: Io, url: string, oauth: OAuthStored): Promise<boolean> {
  try {
    const meta = await discover(io, url);
    if (!meta.revocation_endpoint) return false;
    const { status } = await getJson(io, meta.revocation_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: oauth.refresh_token, token_type_hint: "refresh_token", client_id: oauth.client_id }).toString(),
    });
    return status === 200;
  } catch {
    return false;
  }
}
