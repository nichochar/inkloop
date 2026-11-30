import { describe, expect, it } from "vitest";
import { MAX_UNAPPROVED_CLIENTS } from "../src/oauth/clients.ts";
import { hashToken } from "../src/lib/crypto.ts";
import { PASSWORD_LIMITS } from "../src/oauth/endpoints.ts";
import { redirectUriMatches, redirectUriProblem } from "../src/oauth/clients.ts";
import { ADMIN, BASE, makeWorld, submitMd, type World } from "./support/harness.ts";
import {
  approve,
  connect,
  getPage,
  Jar,
  MCP,
  mcpRaw,
  OWNER_PASSWORD,
  oauthWorld,
  pkce,
  postForm,
  REDIRECT,
  registerClient,
  tokenRequest,
} from "./support/oauth.ts";

async function oauthErr(res: Response): Promise<string> {
  return ((await res.json()) as { error: string }).error;
}

/** Ask for a code and return it with the verifier. */
async function codeFor(w: World, client_id: string, jar = new Jar(), extra: Record<string, string> = {}) {
  const { verifier, challenge } = await pkce();
  const { location } = await approve(w, { client_id, code_challenge: challenge, state: "s", ...extra }, jar);
  return { code: location.searchParams.get("code")!, verifier, jar };
}

describe("discovery", () => {
  it("publishes authorization server and protected resource metadata", async () => {
    const w = oauthWorld();
    const as = await w.fetch("/.well-known/oauth-authorization-server", { token: null });
    expect(as.status).toBe(200);
    expect(as.headers.get("access-control-allow-origin")).toBe("*");
    expect(await as.json()).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/oauth/authorize`,
      token_endpoint: `${BASE}/oauth/token`,
      registration_endpoint: `${BASE}/oauth/register`,
      revocation_endpoint: `${BASE}/oauth/revoke`,
      code_challenge_methods_supported: ["S256"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      scopes_supported: ["submit", "read"],
    });
    const prm = await (await w.fetch("/.well-known/oauth-protected-resource/mcp", { token: null })).json();
    expect(prm).toMatchObject({ resource: MCP, authorization_servers: [BASE], bearer_methods_supported: ["header"] });
    const root = await (await w.fetch("/.well-known/oauth-protected-resource", { token: null })).json();
    expect(root).toMatchObject({ resource: BASE, authorization_servers: [BASE] });
    expect((await w.fetch("/oauth/token", { method: "OPTIONS", token: null })).status).toBe(204);
  });

  it("answers /mcp without a token with 401 and a WWW-Authenticate challenge", async () => {
    const w = oauthWorld();
    const res = await mcpRaw(w, null, "initialize", {});
    expect(res.status).toBe(401);
    const h = res.headers.get("www-authenticate")!;
    expect(h).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
    expect(h).toContain('scope="submit read"');
    expect(h).not.toContain("error=");
    const bad = await mcpRaw(w, "ilk_not-a-real-token", "initialize", {});
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toContain('error="invalid_token"');
    // A device-only token is authenticated but may not use MCP.
    const dev = await w.mint("device");
    const forbidden = await mcpRaw(w, dev.token, "initialize", {});
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
  });
});

describe("dynamic client registration", () => {
  it("registers public clients only", async () => {
    const w = oauthWorld();
    const c = await registerClient(w, { token_endpoint_auth_method: "client_secret_basic", client_name: "  Claude\u0000 Code  " });
    expect(c).toMatchObject({ client_name: "Claude Code", token_endpoint_auth_method: "none", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"] });
    expect(c.client_id).toMatch(/^cli_/);
    expect(c).not.toHaveProperty("client_secret");
  });

  it("refuses unsafe redirect URIs and unsupported grant shapes", async () => {
    const w = oauthWorld();
    const cases: [unknown, string][] = [
      [{ redirect_uris: ["http://evil.example/cb"] }, "invalid_redirect_uri"],
      [{ redirect_uris: ["javascript:alert(1)"] }, "invalid_redirect_uri"],
      [{ redirect_uris: ["https://ok.example/cb#frag"] }, "invalid_redirect_uri"],
      [{ redirect_uris: ["https://user:pw@ok.example/cb"] }, "invalid_redirect_uri"],
      [{ redirect_uris: [] }, "invalid_redirect_uri"],
      [{}, "invalid_redirect_uri"],
      [{ redirect_uris: ["https://ok.example/cb"], grant_types: ["client_credentials"] }, "invalid_client_metadata"],
      [{ redirect_uris: ["https://ok.example/cb"], response_types: ["token"] }, "invalid_client_metadata"],
    ];
    for (const [body, code] of cases) {
      const res = await w.fetch("/oauth/register", { method: "POST", token: null, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect([res.status, await oauthErr(res)], JSON.stringify(body)).toEqual([400, code]);
    }
    const notJson = await w.fetch("/oauth/register", { method: "POST", token: null, headers: { "content-type": "application/json" }, body: "{" });
    expect(notJson.status).toBe(400);
    // Private-use schemes (desktop apps such as Cursor) and https are fine.
    await registerClient(w, { redirect_uris: ["cursor://anysphere.cursor-retrieval/oauth/callback", "https://claude.ai/api/mcp/auth_callback"] });
  });

  it("limits registrations per IP", async () => {
    const w = oauthWorld();
    const reg = () =>
      w.fetch("/oauth/register", {
        method: "POST",
        token: null,
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
        body: JSON.stringify({ redirect_uris: [REDIRECT] }),
      });
    for (let i = 0; i < 20; i++) expect((await reg()).status).toBe(201);
    const res = await reg();
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
  });
});

describe("authorize, approve, exchange, refresh", () => {
  it("runs the whole flow: password once, then the cookie; tokens rotate", async () => {
    const w = oauthWorld();
    const { client_id } = await registerClient(w, { client_name: "Claude <b>Code</b>" });
    const { verifier, challenge } = await pkce();
    const page = await getPage(w, { client_id, code_challenge: challenge, state: "xyz" });
    expect(page.res.status).toBe(200);
    // What the owner sees: the client (escaped), where it returns, what it can do, a password field.
    expect(page.html).toContain("Claude &lt;b&gt;Code&lt;/b&gt;");
    expect(page.html).not.toContain("<b>Code</b>");
    expect(page.html).toContain("127.0.0.1:33418");
    expect(page.html).toContain("this computer");
    expect(page.html).toContain("Send documents to your tablet");
    expect(page.html).toContain('type="password"');
    expect(page.html).toContain('autocomplete="current-password"');
    // Clickjacking and caching headers.
    expect(page.res.headers.get("x-frame-options")).toBe("DENY");
    expect(page.res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(page.res.headers.get("cache-control")).toBe("no-store");
    expect(page.jar.cookies.has("__Host-inkloop_csrf")).toBe(true);

    const res = await postForm(w, { ...page.fields, decision: "approve", password: OWNER_PASSWORD }, page.jar);
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location")!);
    expect(`${loc.origin}${loc.pathname}`).toBe(REDIRECT);
    expect(loc.searchParams.get("state")).toBe("xyz");
    expect(loc.searchParams.get("iss")).toBe(BASE);
    const code = loc.searchParams.get("code")!;
    expect(code).toMatch(/^ilc_/);
    const session = page.jar.raw.find((c) => c.startsWith("__Host-inkloop_owner="))!;
    expect(session).toMatch(/; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/);

    // Only hashes are stored.
    const codeRow = await w.env.DB.prepare(`SELECT * FROM oauth_codes WHERE code_hash = ?1`).bind(await hashToken(code)).first();
    expect(JSON.stringify(codeRow)).not.toContain(code);

    const tok = await tokenRequest(w, { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id, code_verifier: verifier, resource: MCP });
    expect(tok.status).toBe(200);
    expect(tok.headers.get("cache-control")).toBe("no-store");
    const t = (await tok.json()) as { access_token: string; refresh_token: string; expires_in: number; scope: string; token_type: string };
    expect(t).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "submit read" });
    expect(t.access_token).toMatch(/^ilk_/);
    expect(t.refresh_token).toMatch(/^ilr_/);
    const rows = await w.env.DB.prepare(`SELECT * FROM tokens WHERE grant_id IS NOT NULL`).all();
    expect(JSON.stringify(rows.results)).not.toContain(t.access_token);

    // The access token works on /mcp, and only there (it was issued for <base>/mcp).
    expect((await mcpRaw(w, t.access_token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } })).status).toBe(200);
    expect((await w.fetch("/v1/items", { token: t.access_token })).status).toBe(401);
    // A refresh token is never a bearer token.
    expect((await mcpRaw(w, t.refresh_token, "initialize", {})).status).toBe(401);

    // Refresh rotates both tokens.
    const r1 = await tokenRequest(w, { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id });
    expect(r1.status).toBe(200);
    const t2 = (await r1.json()) as typeof t;
    expect(t2.refresh_token).not.toBe(t.refresh_token);
    expect(t2.access_token).not.toBe(t.access_token);
    expect((await mcpRaw(w, t2.access_token, "initialize", {})).status).not.toBe(401);

    // The same app again in this browser needs no password: one click.
    const { challenge: c2 } = await pkce();
    const page2 = await getPage(w, { client_id, code_challenge: c2 }, page.jar);
    expect(page2.html).not.toContain('type="password"');
    expect(page2.html).toContain("signed in as the owner");
    const res2 = await postForm(w, { ...page2.fields, decision: "approve" }, page.jar);
    expect(res2.status).toBe(302);
    expect(new URL(res2.headers.get("location")!).searchParams.get("code")).toMatch(/^ilc_/);

    // An app never approved before needs the password even in a remembered browser,
    // so a tricked click on Approve gives a self-registered app nothing.
    const fresh = await registerClient(w, { client_name: "Codex" });
    const { challenge: c3 } = await pkce();
    const page3 = await getPage(w, { client_id: fresh.client_id, code_challenge: c3 }, page.jar);
    expect(page3.html).toContain('type="password"');
    const noPw = await postForm(w, { ...page3.fields, decision: "approve" }, page.jar);
    expect(noPw.status).toBe(401);
    expect(noPw.headers.get("location")).toBeNull();
    const withPw = await postForm(w, { ...page3.fields, decision: "approve", password: OWNER_PASSWORD }, page.jar);
    expect(withPw.status).toBe(302);
  });

  it("refuses an access token whose grant was revoked, even if the token row was missed", async () => {
    const w = oauthWorld();
    const t = await connect(w);
    expect((await mcpRaw(w, t.access_token, "initialize", {})).status).not.toBe(401);
    await w.env.DB.prepare(`UPDATE oauth_grants SET revoked_at = ?1 WHERE client_id = ?2`).bind(w.clock.t, t.client_id).run();
    expect((await mcpRaw(w, t.access_token, "initialize", {})).status).toBe(401);
  });

  it("stops storing unapproved apps once too many are waiting", async () => {
    const w = oauthWorld();
    const now = w.clock.t;
    for (let i = 0; i < MAX_UNAPPROVED_CLIENTS; i += 50) {
      await w.env.DB.batch(
        Array.from({ length: 50 }, (_, j) =>
          w.env.DB.prepare(`INSERT INTO oauth_clients (client_id, kind, client_name, redirect_uris, created_at) VALUES (?1, 'dcr', 'x', '[]', ?2)`).bind(`filler-${i + j}`, now),
        ),
      );
    }
    const res = await w.fetch("/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "one more", redirect_uris: [REDIRECT] }) });
    expect(res.status).toBe(503);
    // Tests in this file share a database.
    await w.env.DB.prepare(`DELETE FROM oauth_clients WHERE client_id LIKE 'filler-%'`).run();
  });

  it("detects refresh token reuse and revokes the whole grant", async () => {
    const w = oauthWorld();
    const t = await connect(w);
    const r1 = (await (await tokenRequest(w, { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client_id })).json()) as { access_token: string; refresh_token: string };
    // The old refresh token again: someone else has it.
    const reuse = await tokenRequest(w, { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client_id });
    expect(reuse.status).toBe(400);
    expect(await oauthErr(reuse)).toBe("invalid_grant");
    // Everything in the family is dead: the newest access and refresh tokens too.
    expect((await mcpRaw(w, r1.access_token, "initialize", {})).status).toBe(401);
    expect((await mcpRaw(w, t.access_token, "initialize", {})).status).toBe(401);
    const after = await tokenRequest(w, { grant_type: "refresh_token", refresh_token: r1.refresh_token, client_id: t.client_id });
    expect(await oauthErr(after)).toBe("invalid_grant");
    const grant = await w.env.DB.prepare(`SELECT revoked_reason FROM oauth_grants WHERE client_id = ?1`).bind(t.client_id).first<{ revoked_reason: string }>();
    expect(grant?.revoked_reason).toBe("refresh token reused");
  });

  it("expires access tokens after an hour and refresh tokens after 30 days unused", async () => {
    const w = oauthWorld();
    const t = await connect(w);
    w.clock.t += 61 * 60_000;
    expect((await mcpRaw(w, t.access_token, "initialize", {})).status).toBe(401);
    const ok = await tokenRequest(w, { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client_id });
    expect(ok.status).toBe(200);
    const t2 = (await ok.json()) as { refresh_token: string };
    w.clock.t += 31 * 86_400_000;
    const late = await tokenRequest(w, { grant_type: "refresh_token", refresh_token: t2.refresh_token, client_id: t.client_id });
    expect(await oauthErr(late)).toBe("invalid_grant");
  });

  it("refresh: scope may narrow, never widen; another client's refresh token is refused", async () => {
    const w = oauthWorld();
    const t = await connect(w, { scope: "read" });
    expect(t.scope).toBe("read");
    const widen = await tokenRequest(w, { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client_id, scope: "read submit" });
    expect(await oauthErr(widen)).toBe("invalid_scope");

    const w2 = oauthWorld();
    const a = await connect(w2);
    const narrow = (await (await tokenRequest(w2, { grant_type: "refresh_token", refresh_token: a.refresh_token, client_id: a.client_id, scope: "read" })).json()) as {
      scope: string;
      refresh_token: string;
    };
    expect(narrow.scope).toBe("read");
    const other = await registerClient(w2, { client_name: "Other" });
    const stolen = await tokenRequest(w2, { grant_type: "refresh_token", refresh_token: narrow.refresh_token, client_id: other.client_id });
    expect(await oauthErr(stolen)).toBe("invalid_grant");
  });

  it("revokes a grant from the client (RFC 7009) and from the admin API", async () => {
    const w = oauthWorld();
    const t = await connect(w);
    const rev = await w.fetch("/oauth/revoke", {
      method: "POST",
      token: null,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: t.refresh_token, client_id: t.client_id }).toString(),
    });
    expect(rev.status).toBe(200);
    expect((await mcpRaw(w, t.access_token, "initialize", {})).status).toBe(401);

    const t2 = await connect(w, { clientName: "Laptop" });
    const list = (await (await w.fetch("/v1/oauth/grants")).json()) as { grants: { id: string; client_name: string; revoked_at: string | null }[] };
    const live = list.grants.find((g) => g.client_name === "Laptop" && !g.revoked_at)!;
    expect(live).toBeTruthy();
    expect((await w.fetch(`/v1/oauth/grants/${live.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await mcpRaw(w, t2.access_token, "initialize", {})).status).toBe(401);
    expect(await oauthErr(await tokenRequest(w, { grant_type: "refresh_token", refresh_token: t2.refresh_token, client_id: t2.client_id }))).toBe("invalid_grant");
    // Only admins see or revoke grants.
    const reader = await w.mint("read submit");
    expect((await w.fetch("/v1/oauth/grants", { token: reader.token })).status).toBe(403);
  });

  it("issues tokens for the HTTP API when the resource is the hub itself (inkloop login)", async () => {
    const w = oauthWorld();
    const t = await connect(w, { resource: BASE });
    expect((await w.fetch("/v1/whoami", { token: t.access_token })).status).toBe(200);
    expect((await mcpRaw(w, t.access_token, "initialize", {})).status).toBe(401);
  });
});

describe("authorization codes", () => {
  it("are single use: a second redemption fails and revokes what the first produced", async () => {
    const w = oauthWorld();
    const { client_id } = await registerClient(w);
    const { code, verifier } = await codeFor(w, client_id);
    const body = { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id, code_verifier: verifier };
    const first = await tokenRequest(w, body);
    expect(first.status).toBe(200);
    const t = (await first.json()) as { access_token: string };
    const again = await tokenRequest(w, body);
    expect(await oauthErr(again)).toBe("invalid_grant");
    expect((await mcpRaw(w, t.access_token, "initialize", {})).status).toBe(401);
  });

  it("expire after two minutes and demand the right verifier, redirect, client and resource", async () => {
    const w = oauthWorld();
    const { client_id } = await registerClient(w);
    const other = await registerClient(w, { client_name: "Other" });
    const jar = new Jar();
    const check = async (mutate: (b: Record<string, string>) => void, err: string, advanceMs = 0) => {
      const { code, verifier } = await codeFor(w, client_id, jar);
      const body: Record<string, string> = { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id, code_verifier: verifier };
      mutate(body);
      w.clock.t += advanceMs;
      const res = await tokenRequest(w, body);
      expect([res.status, await oauthErr(res)]).toEqual([err === "invalid_client" ? 401 : 400, err]);
    };
    await check(() => {}, "invalid_grant", 2 * 60_000 + 1);
    await check((b) => (b.code_verifier = (b.code_verifier as string).slice(1) + "A"), "invalid_grant");
    await check((b) => delete b.code_verifier, "invalid_grant");
    await check((b) => (b.redirect_uri = "http://127.0.0.1:33418/other"), "invalid_grant");
    await check((b) => delete b.redirect_uri, "invalid_grant");
    await check((b) => (b.client_id = other.client_id), "invalid_grant");
    await check((b) => (b.client_id = "cli_unknown"), "invalid_client");
    await check((b) => (b.resource = "https://elsewhere.example/mcp"), "invalid_target");
    await check((b) => (b.grant_type = "password"), "unsupported_grant_type");
    expect(await oauthErr(await tokenRequest(w, { grant_type: "authorization_code", code: "ilc_nope", client_id }))).toBe("invalid_grant");
    const json = await w.fetch("/oauth/token", { method: "POST", token: null, headers: { "content-type": "application/json" }, body: "{}" });
    expect(await oauthErr(json)).toBe("invalid_request");
  });
});

describe("the approval page refuses", () => {
  it("everything while OWNER_PASSWORD is unset or too short, and never falls back to open access", async () => {
    for (const env of [{ OWNER_PASSWORD: undefined }, { OWNER_PASSWORD: "" }, { OWNER_PASSWORD: "short" }]) {
      const w = makeWorld({ env });
      const { client_id } = await registerClient(w);
      const { challenge } = await pkce();
      const page = await getPage(w, { client_id, code_challenge: challenge });
      expect(page.res.status).toBe(503);
      expect(page.html).toContain("OWNER_PASSWORD");
      expect(page.html).not.toContain("<form");
      const post = await postForm(w, { client_id, redirect_uri: REDIRECT, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", decision: "approve", password: "" }, new Jar());
      expect(post.status).toBe(503);
      expect(post.headers.get("location")).toBeNull();
    }
  });

  it("unknown clients and unregistered redirect URIs, without redirecting anywhere", async () => {
    const w = oauthWorld();
    const { client_id } = await registerClient(w);
    const { challenge } = await pkce();
    const cases: [Record<string, string>, number][] = [
      [{ client_id: "cli_unknown" }, 400],
      [{ client_id: "" }, 400],
      [{ client_id, redirect_uri: "https://evil.example/cb" }, 400],
      [{ client_id, redirect_uri: "http://127.0.0.1:33418/callback/../evil" }, 400],
      [{ client_id, redirect_uri: "http://127.0.0.1:33418/callback?x=1" }, 400],
      [{ client_id, redirect_uri: "http://evil.example:33418/callback" }, 400],
    ];
    for (const [p, status] of cases) {
      const page = await getPage(w, { code_challenge: challenge, ...p } as never);
      expect(page.res.status, JSON.stringify(p)).toBe(status);
      expect(page.res.headers.get("location")).toBeNull();
      expect(page.html).not.toContain("<form");
    }
    const dup = await w.fetch(`/oauth/authorize?client_id=${client_id}&client_id=${client_id}&redirect_uri=${encodeURIComponent(REDIRECT)}`, { token: null });
    expect(dup.status).toBe(400);
  });

  it("bad requests from a known client, by redirecting the error back with state and iss", async () => {
    const w = oauthWorld();
    const { client_id } = await registerClient(w);
    const { challenge } = await pkce();
    const cases: [Record<string, string | undefined>, string][] = [
      [{ code_challenge: undefined }, "invalid_request"],
      [{ code_challenge: "short" }, "invalid_request"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ resource: "https://elsewhere.example/mcp" }, "invalid_target"],
    ];
    for (const [p, err] of cases) {
      const q = new URLSearchParams({ client_id, redirect_uri: REDIRECT, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "keep-me" });
      for (const [k, v] of Object.entries(p)) (v === undefined ? q.delete(k) : q.set(k, v));
      const res = await w.fetch(`/oauth/authorize?${q}`, { token: null });
      expect(res.status, err).toBe(302);
      const loc = new URL(res.headers.get("location")!);
      expect(`${loc.origin}${loc.pathname}`).toBe(REDIRECT);
      expect(loc.searchParams.get("error")).toBe(err);
      expect(loc.searchParams.get("state")).toBe("keep-me");
      expect(loc.searchParams.get("iss")).toBe(BASE);
    }
  });

  it("a wrong password, and rate limits password attempts per IP and overall", async () => {
    const w = oauthWorld();
    const { client_id } = await registerClient(w);
    const { challenge } = await pkce();
    const page = await getPage(w, { client_id, code_challenge: challenge });
    const tryPw = (password: string, ip: string) => postForm(w, { ...page.fields, decision: "approve", password }, page.jar, { "cf-connecting-ip": ip });

    const wrong = await tryPw(OWNER_PASSWORD + "x", "198.51.100.1");
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("location")).toBeNull();
    expect(await wrong.text()).toContain("Wrong password");
    expect(page.jar.cookies.has("__Host-inkloop_owner")).toBe(false);
    for (const pw of ["", OWNER_PASSWORD.slice(0, -1), OWNER_PASSWORD.toUpperCase()]) expect((await tryPw(pw, "198.51.100.1")).status).toBe(401);
    // Five attempts per IP per window (an empty field is not one); then even the right password waits.
    expect((await tryPw("nope", "198.51.100.1")).status).toBe(401);
    expect((await tryPw("nope again", "198.51.100.1")).status).toBe(401);
    const blocked = await tryPw(OWNER_PASSWORD, "198.51.100.1");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
    expect(blocked.headers.get("location")).toBeNull();
    // Another IP still works...
    expect((await tryPw(OWNER_PASSWORD, "198.51.100.2")).status).toBe(302);
    // ...until the hub-wide ceiling.
    const w2 = oauthWorld();
    const c2 = await registerClient(w2);
    const p2 = await getPage(w2, { client_id: c2.client_id, code_challenge: challenge });
    for (let i = 0; i < PASSWORD_LIMITS.global.limit; i++) {
      const r = await postForm(w2, { ...p2.fields, decision: "approve", password: "wrong" }, p2.jar, { "cf-connecting-ip": `192.0.2.${i}` });
      expect(r.status).toBe(401);
    }
    const r = await postForm(w2, { ...p2.fields, decision: "approve", password: OWNER_PASSWORD }, p2.jar, { "cf-connecting-ip": "192.0.2.200" });
    expect(r.status).toBe(429);
  });

  it("accepts the hub's own form when the browser sends Origin: null with Sec-Fetch-Site: same-origin", async () => {
    const w = oauthWorld();
    const { client_id } = await registerClient(w);
    const { challenge } = await pkce();
    const page = await getPage(w, { client_id, code_challenge: challenge });
    expect(page.res.headers.get("referrer-policy")).toBe("same-origin");
    const res = await postForm(w, { ...page.fields, decision: "approve", password: OWNER_PASSWORD }, page.jar, { origin: "null", "sec-fetch-site": "same-origin" });
    expect(res.status).toBe(302);
  });

  it("forged posts: no CSRF cookie, a token for other parameters, an expired form, another origin", async () => {
    const w = oauthWorld();
    const { client_id } = await registerClient(w);
    const { challenge } = await pkce();
    const page = await getPage(w, { client_id, code_challenge: challenge, state: "s1" });
    const good = { ...page.fields, decision: "approve", password: OWNER_PASSWORD };

    expect((await postForm(w, good, new Jar())).status).toBe(403);
    expect((await postForm(w, { ...good, state: "s2" }, page.jar)).status).toBe(403);
    expect((await postForm(w, { ...good, csrf: "" }, page.jar)).status).toBe(403);
    expect((await postForm(w, good, page.jar, { origin: "https://evil.example" })).status).toBe(403);
    expect((await postForm(w, good, page.jar, { origin: "null", "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await postForm(w, good, page.jar, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    // A swapped redirect_uri fails validation before anything else.
    expect((await postForm(w, { ...good, redirect_uri: "https://evil.example/cb" }, page.jar)).headers.get("location")).toBeNull();
    w.clock.t += 31 * 60_000;
    expect((await postForm(w, good, page.jar)).status).toBe(403);
    // Nothing was issued.
    expect((await w.env.DB.prepare(`SELECT COUNT(*) AS n FROM oauth_codes WHERE client_id = ?1`).bind(client_id).first<{ n: number }>())!.n).toBe(0);
  });

  it("forged, expired and stale owner cookies", async () => {
    const w = oauthWorld();
    const { client_id } = await registerClient(w);
    const first = await codeFor(w, client_id);
    const jar = first.jar;
    const { challenge } = await pkce();
    const needsPassword = async (j: Jar) => (await getPage(w, { client_id, code_challenge: challenge }, j)).html.includes('type="password"');
    expect(await needsPassword(jar)).toBe(false);

    const forged = new Jar();
    forged.cookies = new Map(jar.cookies);
    const [, exp] = jar.cookies.get("__Host-inkloop_owner")!.split(".");
    forged.cookies.set("__Host-inkloop_owner", `v1.${Number(exp) + 999999}.${"A".repeat(43)}`);
    expect(await needsPassword(forged)).toBe(true);
    // A forged cookie cannot approve without the password either.
    const page = await getPage(w, { client_id, code_challenge: challenge }, forged);
    expect((await postForm(w, { ...page.fields, decision: "approve" }, forged)).status).toBe(401);

    // Changing OWNER_PASSWORD signs every browser out.
    const w2 = makeWorld({ env: { OWNER_PASSWORD: "a completely different password" } });
    w2.clock.t = w.clock.t;
    const c2 = await registerClient(w2);
    expect((await getPage(w2, { client_id: c2.client_id, code_challenge: challenge }, jar)).html).toContain('type="password"');

    w.clock.t += 31 * 86_400_000;
    expect(await needsPassword(jar)).toBe(true);
  });

  it("sends Deny back as access_denied", async () => {
    const w = oauthWorld();
    const { client_id } = await registerClient(w);
    const { challenge } = await pkce();
    const page = await getPage(w, { client_id, code_challenge: challenge, state: "d" });
    const res = await postForm(w, { ...page.fields, decision: "deny" }, page.jar);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.searchParams.get("error")).toBe("access_denied");
    expect(loc.searchParams.get("state")).toBe("d");
    expect(loc.searchParams.get("iss")).toBe(BASE);
    expect(loc.searchParams.get("code")).toBeNull();
  });
});

describe("redirect URIs", () => {
  it("match exactly, except that a loopback port may change (RFC 8252)", () => {
    const reg = ["http://127.0.0.1:33418/callback", "http://localhost/cb", "https://app.example/cb", "cursor://x.y/cb"];
    expect(redirectUriMatches(reg, "http://127.0.0.1:51234/callback")).toBe(true);
    expect(redirectUriMatches(reg, "http://127.0.0.1/callback")).toBe(true);
    expect(redirectUriMatches(reg, "http://localhost:9999/cb")).toBe(true);
    expect(redirectUriMatches(reg, "http://127.0.0.1:51234/other")).toBe(false);
    expect(redirectUriMatches(reg, "http://localhost:9999/callback")).toBe(false);
    expect(redirectUriMatches(reg, "http://[::1]:9999/callback")).toBe(false);
    expect(redirectUriMatches(reg, "https://app.example:8443/cb")).toBe(false);
    expect(redirectUriMatches(reg, "https://app.example/cb/")).toBe(false);
    expect(redirectUriMatches(reg, "https://APP.example/cb")).toBe(false);
    expect(redirectUriMatches(reg, "cursor://x.y/cb")).toBe(true);
    expect(redirectUriMatches(reg, "cursor://x.y/cb2")).toBe(false);
    expect(redirectUriProblem("http://127.0.0.1:1/x")).toBeNull();
    expect(redirectUriProblem("http://10.0.0.1/x")).not.toBeNull();
    expect(redirectUriProblem("data:text/html,x")).not.toBeNull();
  });

  it("let a native client come back on another loopback port, through to the token", async () => {
    const w = oauthWorld();
    const { client_id } = await registerClient(w);
    const port = "http://127.0.0.1:51234/callback";
    const { code, verifier } = await codeFor(w, client_id, new Jar(), { redirect_uri: port });
    expect(code).toMatch(/^ilc_/);
    // The token request must repeat the URI actually used.
    expect(await oauthErr(await tokenRequest(w, { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id, code_verifier: verifier }))).toBe("invalid_grant");
    const { code: code2, verifier: v2 } = await codeFor(w, client_id, new Jar(), { redirect_uri: port });
    expect((await tokenRequest(w, { grant_type: "authorization_code", code: code2, redirect_uri: port, client_id, code_verifier: v2 })).status).toBe(200);
  });
});

describe("client ID metadata documents", () => {
  const CID = "https://client.example/oauth/client.json";
  const doc = (over: Record<string, unknown> = {}) => ({ client_id: CID, client_name: "Example Client", redirect_uris: ["https://client.example/cb"], token_endpoint_auth_method: "none", ...over });
  const serve = (w: World, body: unknown, init: ResponseInit = {}) =>
    w.hosts.set("client.example", () => new Response(JSON.stringify(body), { headers: { "content-type": "application/json", "cache-control": "max-age=600" }, ...init }));

  it("fetch the document, show its host, and complete the flow without registration", async () => {
    const w = oauthWorld();
    serve(w, doc());
    const { verifier, challenge } = await pkce();
    const p = { client_id: CID, code_challenge: challenge, redirect_uri: "https://client.example/cb" };
    const page = await getPage(w, p);
    expect(page.res.status).toBe(200);
    expect(page.html).toContain("Described at client.example");
    expect(page.html).not.toContain("this computer");
    const { location } = await approve(w, p, page.jar);
    const code = location.searchParams.get("code")!;
    const res = await tokenRequest(w, { grant_type: "authorization_code", code, redirect_uri: "https://client.example/cb", client_id: CID, code_verifier: verifier });
    expect(res.status).toBe(200);
    // Cached: the second page view did not fetch again.
    expect(w.http.filter((c) => c.url === CID)).toHaveLength(1);
  });

  it("refuse mismatched, secret-bearing, redirected, oversized and private-host documents", async () => {
    const { challenge } = await pkce();
    const bad: [unknown, ResponseInit?][] = [
      [doc({ client_id: "https://other.example/c.json" })],
      [doc({ client_name: undefined })],
      [doc({ token_endpoint_auth_method: "private_key_jwt" })],
      [doc({ client_secret: "s" })],
      [doc({ redirect_uris: ["http://evil.example/cb"] })],
      [doc(), { status: 302, headers: { location: "https://client.example/elsewhere.json" } }],
      [doc(), { status: 404 }],
      [{ ...doc(), padding: "x".repeat(11 * 1024) }],
    ];
    for (const [body, init] of bad) {
      const w = oauthWorld();
      serve(w, body, init);
      const page = await getPage(w, { client_id: CID, code_challenge: challenge, redirect_uri: "https://client.example/cb" });
      expect(page.res.status, JSON.stringify(body).slice(0, 80)).toBe(400);
      expect(page.res.headers.get("location")).toBeNull();
    }
    const w = oauthWorld();
    for (const id of ["https://127.0.0.1/c.json", "https://localhost/c.json", "https://intranet/c.json", "http://client.example/c.json", "https://client.example/"]) {
      const page = await getPage(w, { client_id: id, code_challenge: challenge, redirect_uri: "https://client.example/cb" });
      expect(page.res.status, id).toBe(400);
    }
    expect(w.http).toHaveLength(0);
  });
});

describe("visibility", () => {
  it("OAuth tokens see every item; minted tokens still see only their own", async () => {
    const w = oauthWorld();
    const minted = await w.mint("submit read", "ci");
    const other = await w.mint("submit read", "other-ci");
    const fromCi = await submitMd(w, { title: "From CI" }, minted.token);
    const fromAdmin = await submitMd(w, { title: "From admin" }, ADMIN);

    // An OAuth token for the HTTP API (as inkloop login gets) sees both.
    const api = await connect(w, { resource: BASE });
    expect((await w.fetch(`/v1/items/${fromCi.id}`, { token: api.access_token })).status).toBe(200);
    expect((await w.fetch(`/v1/items/${fromAdmin.id}`, { token: api.access_token })).status).toBe(200);
    const listed = (await (await w.fetch("/v1/items", { token: api.access_token })).json()) as { items: { id: string }[] };
    expect(listed.items.map((i) => i.id)).toEqual(expect.arrayContaining([fromCi.id, fromAdmin.id]));
    expect((await w.fetch(`/v1/items/${fromCi.id}/files/source.md`, { token: api.access_token })).status).toBe(200);

    // What the OAuth client sends, another minted token still cannot see.
    const fromOwner = await submitMd(w, { title: "From owner" }, api.access_token);
    expect((await w.fetch(`/v1/items/${fromOwner.id}`, { token: other.token })).status).toBe(404);
    const otherList = (await (await w.fetch("/v1/items", { token: other.token })).json()) as { items: unknown[] };
    expect(otherList.items).toHaveLength(0);
    expect((await w.fetch(`/v1/items/${fromCi.id}`, { token: other.token })).status).toBe(404);
    // whoami says so.
    expect(await (await w.fetch("/v1/whoami", { token: api.access_token })).json()).toMatchObject({ sees_all: true, admin: false });
    expect(await (await w.fetch("/v1/whoami", { token: minted.token })).json()).toMatchObject({ sees_all: false });
  });

  it("an item sent from one OAuth client is found from another, even after the first one's token rotated", async () => {
    const w = oauthWorld();
    const a = await connect(w, { resource: BASE, clientName: "Laptop" });
    const sent = await submitMd(w, { title: "Plan" }, a.access_token);
    await tokenRequest(w, { grant_type: "refresh_token", refresh_token: a.refresh_token, client_id: a.client_id });
    const b = await connect(w, { resource: BASE, clientName: "Phone", jar: a.jar });
    expect((await w.fetch(`/v1/items/${sent.id}`, { token: b.access_token })).status).toBe(200);
  });
});

describe("cleanup", () => {
  it("the cron drops unapproved clients, expired codes and refresh tokens, and old access tokens", async () => {
    const w = oauthWorld();
    const t = await connect(w);
    const idle = await registerClient(w, { client_name: "Never approved" });
    const count = async (sql: string, ...binds: unknown[]) => (await w.env.DB.prepare(sql).bind(...binds).first<{ n: number }>())!.n;
    w.clock.t += 2 * 86_400_000;
    await w.cron();
    expect(await count(`SELECT COUNT(*) AS n FROM oauth_clients WHERE client_id = ?1`, idle.client_id)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM oauth_clients WHERE client_id = ?1`, t.client_id)).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM oauth_codes WHERE client_id = ?1`, t.client_id)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM oauth_refresh_tokens WHERE client_id = ?1`, t.client_id)).toBe(1);
    w.clock.t += 31 * 86_400_000;
    await w.cron();
    expect(await count(`SELECT COUNT(*) AS n FROM oauth_refresh_tokens WHERE client_id = ?1`, t.client_id)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM tokens WHERE client_id = ?1`, t.client_id)).toBe(0);
  });
});
