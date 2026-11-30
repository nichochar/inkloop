import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { DOCUMENT_CONTRACT, MAX_SOURCE_BYTES, REVIEW_RULES, Review, type BuildReview } from "@inkloop/core";
import { auth, Client, StreamableHTTPClientTransport, type OAuthClientProvider } from "@modelcontextprotocol/client";
import { beforeEach, describe, expect, it } from "vitest";
import { cropLabel, INSTRUCTIONS, selectCrops } from "../src/mcp/server.ts";
import { fakeBuildReview, mark } from "./support/fakes.ts";
import { ADMIN, BASE, item, submitMd, type World } from "./support/harness.ts";
import { connect, getPage, Jar, MCP, mcpRaw, OWNER_PASSWORD, oauthWorld, postForm, REDIRECT } from "./support/oauth.ts";

type Era = "modern" | "legacy";
const ERAS: Era[] = ["modern", "legacy"];
const FOLDER = "/Supernote/Document/Inkloop";

type ToolResult = {
  isError?: boolean;
  content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  structuredContent?: Record<string, any>;
};

/** Requests from the SDK client go straight into the hub Worker, with a bearer token. */
function hubFetch(w: World, token: string | null): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const headers = new Headers(req.headers);
    if (token) headers.set("authorization", `Bearer ${token}`);
    const ctx = createExecutionContext();
    const res = await w.worker.fetch!(new Request(req, { headers }) as never, w.env, ctx);
    await waitOnExecutionContext(ctx);
    return res as unknown as Response;
  }) as typeof fetch;
}

async function mcpClient(w: World, token: string, era: Era): Promise<Client> {
  const client = new Client({ name: "inkloop-test", version: "1.0.0" }, era === "modern" ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {});
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP), { fetch: hubFetch(w, token) }));
  return client;
}

async function call(c: Client, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  return (await c.callTool({ name, arguments: args })) as ToolResult;
}

const textOf = (r: ToolResult) => r.content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");

/** Drive an item through the fake tablet until its review exists. */
async function review(w: World, id: string): Promise<void> {
  await w.drain();
  const it = await item(w, id);
  expect(it.status).toBe("delivered");
  w.dbx.put(`${FOLDER}/${it.device_filename}.mark`, mark([1], true));
  await w.cron();
  await w.drain();
  expect((await item(w, id)).status).toBe("reviewed");
}

/** The fake review, plus a low-confidence note so "uncertain" has something to pick. */
const unsureReview: BuildReview = async (input) => {
  const out = await fakeBuildReview()(input);
  out.review.annotations[0]!.note = { text: "use LRU", confidence: "low", source: "model:test", alternatives: ["use LFU"] };
  return out;
};

beforeEach(async () => {
  // D1 is shared by the tests in a file: the fake Dropbox cursor lives in kv.
  await oauthWorld().env.DB.prepare(`DELETE FROM kv`).run();
});

describe("MCP server", () => {
  for (const era of ERAS) {
    it(`lists five tools and instructions carrying the document contract (${era})`, async () => {
      const w = oauthWorld();
      const t = await connect(w);
      const c = await mcpClient(w, t.access_token, era);
      expect(c.getNegotiatedProtocolVersion()).toBe(era === "modern" ? "2026-07-28" : "2025-11-25");
      const tools = await c.listTools();
      expect(tools.tools.map((x) => x.name)).toEqual(["send_to_tablet", "get_review", "get_status", "list_items", "cancel_item"]);
      const instructions = c.getInstructions()!;
      expect(instructions).toContain(DOCUMENT_CONTRACT);
      expect(instructions).toContain(REVIEW_RULES);
      const send = tools.tools.find((x) => x.name === "send_to_tablet")!;
      expect(send.description).toContain(DOCUMENT_CONTRACT);
      expect(send.description).toMatch(/never wait or poll/);
      expect(Object.keys(send.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["title", "kind", "profile", "markdown", "text", "url", "context", "thread_key", "reply_to"]));
      await c.close();
    });

    it(`sends, reports status, lists and cancels; the HTTP API sees the same item (${era})`, async () => {
      const w = oauthWorld();
      const t = await connect(w);
      const c = await mcpClient(w, t.access_token, era);
      const sent = await call(c, "send_to_tablet", {
        title: `Plan: cache layer (${era})`,
        kind: "plan",
        markdown: "# Plan\n\n- [ ] LRU\n- [ ] TTL\n\n```answer lines=3\n```\n",
        context: { repo: "o/r", pr: 12 },
        thread_key: "o/r#12",
      });
      expect(sent.isError).toBeFalsy();
      const id = sent.structuredContent!.id as string;
      expect(id).toMatch(/^itm_/);
      expect(textOf(sent)).toContain(id);
      expect(textOf(sent)).toMatch(/end your turn; do not wait or poll/);

      const http = await item(w, id);
      expect(http).toMatchObject({ title: `Plan: cache layer (${era})`, kind: "plan", profile: "review", thread_key: "o/r#12", source: "api", status: "received" });

      // Identical arguments: the same item, as the CLI's content-hash key does.
      const again = await call(c, "send_to_tablet", { title: `Plan: cache layer (${era})`, kind: "plan", markdown: "# Plan\n\n- [ ] LRU\n- [ ] TTL\n\n```answer lines=3\n```\n", context: { repo: "o/r", pr: 12 }, thread_key: "o/r#12" });
      expect(again.structuredContent).toMatchObject({ id, duplicate: true });
      const other = await call(c, "send_to_tablet", { title: `Plan v2 (${era})`, markdown: "# Plan v2\n" });
      expect(other.structuredContent!.id).not.toBe(id);

      const status = await call(c, "get_status", { id });
      expect(textOf(status)).toContain(`${id} "Plan: cache layer (${era})": received`);
      expect(status.structuredContent!.events.map((e: { type: string }) => e.type)).toContain("status.received");

      const listed = await call(c, "list_items", { limit: 5 });
      expect(listed.structuredContent!.items.map((i: { id: string }) => i.id)).toEqual(expect.arrayContaining([id]));
      expect(textOf(listed)).toContain(`${id} [received] Plan: cache layer (${era})`);

      const cancelled = await call(c, "cancel_item", { id });
      expect(cancelled.structuredContent).toEqual({ id, status: "cancelled" });
      expect((await item(w, id)).status).toBe("cancelled");
      expect((await call(c, "list_items", { status: "cancelled" })).structuredContent!.items.map((i: { id: string }) => i.id)).toContain(id);
      await c.close();
    });
  }

  it("send_to_tablet validates exactly as POST /v1/items does", async () => {
    const w = oauthWorld();
    const t = await connect(w);
    const c = await mcpClient(w, t.access_token, "modern");
    const cases: [Record<string, unknown>, string][] = [
      [{ markdown: "# a", url: "https://example.com/a" }, "invalid_request"],
      [{ title: "nothing to send" }, "invalid_request"],
      [{ markdown: "" }, "empty_content"],
      [{ markdown: "x".repeat(MAX_SOURCE_BYTES + 1) }, "too_large"],
      [{ markdown: "# a", reply_to: ["nope"] }, "unknown_sink"],
      [{ markdown: "# a", context: { big: "x".repeat(17 * 1024) } }, "too_large"],
      [{ url: "http://127.0.0.1/admin" }, "forbidden_host"],
    ];
    for (const [args, code] of cases) {
      const r = await call(c, "send_to_tablet", args);
      expect(r.isError, JSON.stringify(args).slice(0, 60)).toBe(true);
      expect(textOf(r).startsWith(`${code}:`), textOf(r)).toBe(true);
      const res = await w.fetch("/v1/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) });
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
    }
    expect(textOf(await call(c, "send_to_tablet", { markdown: "# a", reply_to: ["nope"] }))).toContain("Valid sinks: dropbox_folder, hook");
    expect(textOf(await call(c, "send_to_tablet", { markdown: "# a", url: "https://example.com" }))).toContain("set exactly one of markdown");
    await c.close();
  });

  it("send_to_tablet takes a PDF by URL; the hub fetches it", async () => {
    const w = oauthWorld();
    const pdf = new TextEncoder().encode("%PDF-1.4\n% fake\n");
    w.hosts.set("papers.example", () => new Response(pdf, { headers: { "content-type": "application/pdf" } }));
    const t = await connect(w);
    const c = await mcpClient(w, t.access_token, "legacy");
    const r = await call(c, "send_to_tablet", { url: "https://papers.example/paper.pdf", title: "A paper" });
    expect(r.isError).toBeFalsy();
    const it = await item(w, r.structuredContent!.id);
    expect(it).toMatchObject({ title: "A paper", profile: "read", kind: "article", source: "url" });
    await c.close();
  });

  for (const era of ERAS) {
    it(`get_review: not ready, then summary and JSON, then crops as images (${era})`, async () => {
      const w = oauthWorld({ buildReview: unsureReview });
      const t = await connect(w);
      const c = await mcpClient(w, t.access_token, era);
      const id = (await call(c, "send_to_tablet", { title: "Cache plan", markdown: `# Cache plan\n\nBody (${era}).\n` })).structuredContent!.id as string;

      const early = await call(c, "get_review", { id });
      expect(early.isError).toBeFalsy();
      expect(early.structuredContent).toEqual({ ready: false, id, status: "received" });
      expect(textOf(early)).toMatch(/No review yet .*Do not poll/);

      await review(w, id);
      const r = await call(c, "get_review", { id });
      expect(r.isError).toBeFalsy();
      expect(r.content[0]!.type).toBe("text");
      expect(textOf(r)).toContain("# Review of Cache plan");
      expect(textOf(r)).toContain('crops="uncertain"');
      const json = (r.content[1] as { text: string }).text;
      expect(Review.parse(JSON.parse(json.slice(json.indexOf("{")))).annotations[0]!.note!.text).toBe("use LRU");
      expect(r.content.some((x) => x.type === "image")).toBe(false);
      expect(r.structuredContent!.links.crops["a1.png"]).toMatch(/sig=/);
      // The summary is the same file GET /v1/items/:id/review?format=md serves.
      const md = await (await w.fetch(`/v1/items/${id}/review?format=md`)).text();
      expect(textOf(r)).toContain(md);

      const withCrops = await call(c, "get_review", { id, crops: "uncertain" });
      const images = withCrops.content.filter((x) => x.type === "image") as { data: string; mimeType: string }[];
      expect(images).toHaveLength(1);
      expect(images[0]!.mimeType).toBe("image/png");
      expect(atob(images[0]!.data).charCodeAt(1)).toBe(0x50); // \x89PNG
      expect(textOf(withCrops)).toContain('Crop a1.png: annotation a1, underline, intent comment (high); note read as "use LRU" (low)');
      expect(withCrops.structuredContent!.crops_included).toEqual(["a1.png"]);
      expect((await call(c, "get_review", { id, crops: "all" })).content.filter((x) => x.type === "image")).toHaveLength(1);
      await c.close();
    });
  }

  it("selects uncertain crops: low readings, unverified quotes, unsure fields, all unclassified ink", () => {
    const base = {
      id: "a1",
      kind: "underline" as const,
      intent: "comment" as const,
      confidence: "high" as const,
      source: "geometry",
      target: { page: 1, quote_verified: true, quote: "x", region_pt: { x: 0, y: 0, w: 1, h: 1 } },
      cluster_ids: [],
      crop: "a1.png",
    };
    const rev = {
      annotations: [
        base,
        { ...base, id: "a2", crop: "a2.png", confidence: "medium" as const },
        { ...base, id: "a3", crop: "a3.png", target: { ...base.target, quote_verified: false } },
        { ...base, id: "a4", crop: "a4.png", note: { text: "ok", confidence: "high" as const, source: "m", alternatives: [] } },
      ],
      fields: [
        { field_id: "f1", kind: "checkbox", label: "LRU", page: 1, state: "ambiguous", crop: "f1.png" },
        { field_id: "f2", kind: "answer", label: "Q1", page: 1, answer: { text: "yes", confidence: "high", source: "m", alternatives: [] }, crop: "f2.png" },
      ],
      unclassified: [{ cluster_id: "c9", page: 2, region_pt: { x: 0, y: 0, w: 1, h: 1 }, crop: "u1.png" }],
      artifacts: { crops: ["a1.png", "a2.png", "a3.png", "a4.png", "f1.png", "f2.png", "u1.png"] },
    } as unknown as Review;
    expect(selectCrops(rev, "uncertain")).toEqual(["a2.png", "a3.png", "f1.png", "u1.png"]);
    expect(selectCrops(rev, "all")).toHaveLength(7);
    expect(selectCrops(rev, "none")).toEqual([]);
  });

  it("labels a crop with the LaTeX of a reading that has maths", () => {
    const note = { text: "x^2 + 1", latex: "$x^2 + 1$", confidence: "medium" as const, source: "models:tiebreak", alternatives: [] };
    const rev = {
      annotations: [{ id: "a1", kind: "margin_note", intent: "comment", confidence: "high", crop: "a1.png", note }],
      fields: [{ field_id: "ans1", kind: "answer", label: "Q1", page: 1, answer: { ...note, confidence: "high" }, crop: "f.png" }],
      unclassified: [],
    } as unknown as Review;
    expect(cropLabel(rev, "a1.png")).toBe('Crop a1.png: annotation a1, margin_note, intent comment (high); note read as "x^2 + 1", as LaTeX "$x^2 + 1$" (medium)');
    expect(cropLabel(rev, "f.png")).toBe('Crop f.png: field ans1 "Q1"; answer read as "x^2 + 1", as LaTeX "$x^2 + 1$" (high)');
  });

  it("errors are tool results; scopes and visibility follow the token", async () => {
    const w = oauthWorld();
    const reader = await w.mint("read", "reader");
    const c = await mcpClient(w, reader.token, "modern");
    const denied = await call(c, "send_to_tablet", { markdown: "# x" });
    expect(denied.isError).toBe(true);
    expect(textOf(denied)).toContain("forbidden: token needs scope submit");
    expect((await call(c, "cancel_item", { id: "itm_0000" })).isError).toBe(true);
    // A minted token sees only its own items over MCP too.
    const someoneElses = await submitMd(w, { title: "Admin's" }, ADMIN);
    const hidden = await call(c, "get_status", { id: someoneElses.id });
    expect(hidden.isError).toBe(true);
    expect(textOf(hidden)).toContain("not_found");
    expect((await call(c, "list_items", {})).structuredContent!.items).toEqual([]);
    // Schema errors are reported, not thrown.
    const bad = await call(c, "get_status", { id: "nope" });
    expect(bad.isError).toBe(true);
    await c.close();

    // The owner's OAuth client sees the admin's item.
    const t = await connect(w);
    const owner = await mcpClient(w, t.access_token, "legacy");
    expect((await call(owner, "get_status", { id: someoneElses.id })).isError).toBeFalsy();
    await owner.close();
  });

  it("an item sent from one client is picked up from another", async () => {
    const w = oauthWorld({ buildReview: unsureReview });
    const laptop = await connect(w, { clientName: "Claude Code" });
    const a = await mcpClient(w, laptop.access_token, "modern");
    const id = (await call(a, "send_to_tablet", { title: "Plan", markdown: "# Plan picked up elsewhere\n" })).structuredContent!.id as string;
    await a.close();
    await review(w, id);
    const phone = await connect(w, { clientName: "claude.ai", jar: laptop.jar });
    const b = await mcpClient(w, phone.access_token, "legacy");
    const r = await call(b, "get_review", { id });
    expect(r.structuredContent).toMatchObject({ ready: true, id });
    await b.close();
  });

  it("guards the endpoint: origins, methods and the stateless legacy GET", async () => {
    const w = oauthWorld();
    const t = await connect(w);
    const init = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } };
    expect((await mcpRaw(w, t.access_token, "initialize", init, { origin: "https://evil.example" })).status).toBe(403);
    const local = await mcpRaw(w, t.access_token, "initialize", init, { origin: "http://localhost:6274" });
    expect(local.status).toBe(200);
    expect(local.headers.get("access-control-allow-origin")).toBe("http://localhost:6274");
    const pre = await w.fetch("/mcp", { method: "OPTIONS", token: null, headers: { origin: "http://localhost:6274" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-expose-headers")).toContain("www-authenticate");
    // 2025-era clients may try to open a GET stream; the stateless server says no.
    const get = await w.fetch("/mcp", { token: t.access_token, headers: { accept: "text/event-stream" } });
    expect(get.status).toBe(405);
    expect((await w.fetch("/mcp", { token: null })).status).toBe(401);
  });
});

describe("the MCP SDK's own OAuth client", () => {
  class MemoryProvider implements OAuthClientProvider {
    info: any;
    toks: any;
    verifier = "";
    authUrl: URL | undefined;
    constructor(readonly clientMetadataUrl?: string) {}
    get redirectUrl() {
      return REDIRECT;
    }
    get clientMetadata() {
      return { client_name: "SDK test client", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
    }
    clientInformation() {
      return this.info;
    }
    saveClientInformation(i: unknown) {
      this.info = i;
    }
    tokens() {
      return this.toks;
    }
    saveTokens(t: unknown) {
      this.toks = t;
    }
    redirectToAuthorization(u: URL) {
      this.authUrl = u;
    }
    saveCodeVerifier(v: string) {
      this.verifier = v;
    }
    codeVerifier() {
      return this.verifier;
    }
  }

  /** What the browser does with the URL the client opened: approve with the password. */
  async function approveInBrowser(w: World, authUrl: URL): Promise<URL> {
    expect(authUrl.origin).toBe(BASE);
    const jar = new Jar();
    const res = await w.fetch(authUrl.pathname + authUrl.search, { token: null, headers: { cookie: jar.header() } });
    jar.take(res);
    const html = await res.text();
    expect(res.status, html.slice(0, 300)).toBe(200);
    const page = await getPage(w, Object.fromEntries(authUrl.searchParams) as never, jar);
    const post = await postForm(w, { ...page.fields, decision: "approve", password: OWNER_PASSWORD }, jar);
    return new URL(post.headers.get("location")!);
  }

  for (const mode of ["registration", "metadata document"] as const) {
    it(`discovers, ${mode === "registration" ? "registers" : "uses a client ID metadata document"}, exchanges, refreshes, and calls a tool`, async () => {
      const w = oauthWorld();
      const cimd = mode === "metadata document" ? "https://sdk.example/client.json" : undefined;
      const provider = new MemoryProvider(cimd);
      if (cimd) {
        w.hosts.set("sdk.example", () => Response.json({ client_id: cimd, ...provider.clientMetadata }));
      }
      const fetchFn = hubFetch(w, null);
      expect(await auth(provider, { serverUrl: MCP, fetchFn })).toBe("REDIRECT");
      expect(provider.authUrl!.searchParams.get("code_challenge_method")).toBe("S256");
      expect(provider.authUrl!.searchParams.get("resource")).toBe(MCP);
      if (cimd) expect(provider.authUrl!.searchParams.get("client_id")).toBe(cimd);
      else expect(provider.info.client_id).toMatch(/^cli_/);

      const back = await approveInBrowser(w, provider.authUrl!);
      expect(back.searchParams.get("iss")).toBe(BASE);
      expect(await auth(provider, { serverUrl: MCP, fetchFn, authorizationCode: back.searchParams.get("code")!, iss: back.searchParams.get("iss")! })).toBe("AUTHORIZED");
      expect(provider.toks.access_token).toMatch(/^ilk_/);

      // The SDK refreshes on its own when asked to authorize again with a refresh token.
      const before = provider.toks.access_token;
      expect(await auth(provider, { serverUrl: MCP, fetchFn })).toBe("AUTHORIZED");
      expect(provider.toks.access_token).not.toBe(before);

      const c = new Client({ name: "sdk", version: "1" }, { versionNegotiation: { mode: "auto" } });
      await c.connect(new StreamableHTTPClientTransport(new URL(MCP), { fetch: fetchFn, authProvider: provider }));
      const r = await call(c, "list_items", {});
      expect(r.isError).toBeFalsy();
      await c.close();
    });
  }
});

describe("one source of truth for the document contract", () => {
  it("the server instructions embed it verbatim", () => {
    expect(INSTRUCTIONS).toContain(DOCUMENT_CONTRACT);
  });
});
