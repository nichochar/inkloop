// inkloop-api in workerd with real (local) D1 + R2. inkloop-sync is replaced by
// a recording fake: ticket submit/get works without Dropbox or a renderer.
import { exports as workerExports } from "cloudflare:workers";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { generateAgentToken, hashAgentToken, type SyncRpc } from "@inkloop/shared";
import { handle, type ApiEnv } from "../../apps/api/src/index";
import { LIMITS } from "../../apps/api/src/limits";

const E = env as unknown as ApiEnv & { TEST_MIGRATIONS: unknown };

class FakeSync implements SyncRpc {
  submitted: string[] = [];
  pokes: { body: string; sig: string | null }[] = [];
  async submit(id: string) {
    this.submitted.push(id);
  }
  async poke(body: string, sig: string | null) {
    this.pokes.push({ body, sig });
    return { accepted: true };
  }
}

let sync: FakeSync;
let clock = Date.UTC(2026, 10, 29, 12);

async function call(req: Request, now = clock): Promise<Response> {
  const pending: Promise<unknown>[] = [];
  const res = await handle(req, { ...E, SYNC: sync }, { waitUntil: (p) => pending.push(p) }, now);
  await Promise.all(pending);
  return res;
}

let n = 0;
/** Same steps as scripts/mint-token.mjs: random token, store only its hash. */
async function mint(scopes = "submit read:own", name = "test-agent"): Promise<{ token: string; id: string }> {
  const token = generateAgentToken();
  const id = `tok_test${++n}_${Math.random().toString(16).slice(2, 8)}`;
  await E.DB.prepare(`INSERT INTO tokens (id, name, token_hash, scopes, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`)
    .bind(id, name, await hashAgentToken(token), scopes, clock, clock + 90 * 86400_000)
    .run();
  return { token, id };
}

function submitReq(token: string | null, body: unknown, ip = "203.0.113.7"): Request {
  return new Request("https://api.test/v1/tickets", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "cf-connecting-ip": ip,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function getReq(token: string, path: string): Request {
  return new Request(`https://api.test${path}`, { headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": "203.0.113.8" } });
}

beforeEach(async () => {
  sync = new FakeSync();
  clock += 3600_000; // fresh rate-limit windows per test
});

describe("Dropbox webhook", () => {
  it("GET echoes the challenge as text/plain with nosniff (via the Worker's fetch)", async () => {
    const res = await (workerExports as any).default.fetch("https://api.test/dropbox/webhook?challenge=abc123XYZ");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("abc123XYZ");
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("GET without a challenge is 400", async () => {
    const res = await call(new Request("https://api.test/dropbox/webhook"));
    expect(res.status).toBe(400);
  });

  it("POST forwards the raw body + signature to SYNC.poke and returns 200 (no verification on api)", async () => {
    const body = '{"list_folder": {"accounts": ["dbid:AAA"]}}';
    const res = await call(
      new Request("https://api.test/dropbox/webhook", {
        method: "POST",
        body,
        headers: { "x-dropbox-signature": "deadbeef", "cf-connecting-ip": "198.51.100.1" },
      }),
    );
    expect(res.status).toBe(200);
    expect(sync.pokes).toEqual([{ body, sig: "deadbeef" }]);
  });

  it("api env carries no Dropbox credential", () => {
    expect(Object.keys(E).filter((k) => /DROPBOX/i.test(k))).toEqual([]);
  });
});

describe("tokens", () => {
  it("are stored hashed only", async () => {
    const { token, id } = await mint();
    const row = await E.DB.prepare(`SELECT * FROM tokens WHERE id = ?1`).bind(id).first<Record<string, unknown>>();
    expect(row!.token_hash).toBe(await hashAgentToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(JSON.stringify(row)).not.toContain(token.slice(4));
  });

  it("missing, unknown, revoked or expired tokens get 401; missing scope 403", async () => {
    expect((await call(submitReq(null, { title: "t", markdown: "x" }))).status).toBe(401);
    expect((await call(submitReq("ilk_not-a-real-token", { title: "t", markdown: "x" }))).status).toBe(401);
    const revoked = await mint();
    await E.DB.prepare(`UPDATE tokens SET revoked_at = 1 WHERE id = ?1`).bind(revoked.id).run();
    expect((await call(submitReq(revoked.token, { title: "t", markdown: "x" }))).status).toBe(401);
    const expired = await mint();
    await E.DB.prepare(`UPDATE tokens SET expires_at = 1 WHERE id = ?1`).bind(expired.id).run();
    expect((await call(submitReq(expired.token, { title: "t", markdown: "x" }))).status).toBe(401);
    const readOnly = await mint("read:own");
    const res = await call(submitReq(readOnly.token, { title: "t", markdown: "x" }));
    expect(res.status).toBe(403);
  });
});

describe("tickets", () => {
  it("submit -> 201 queued, markdown in R2, row in D1, SYNC.submit called", async () => {
    const { token, id: tokenId } = await mint();
    const res = await call(
      submitReq(token, { title: "Cache plan", markdown: "# Cache plan\n\n![x](https://evil.example/a.png)\n\nBody.", source: { repo: "o/r", pr: 7 } }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { ticket_id: string; status: string; poll_url: string; sanitized: { images: number } };
    expect(body.status).toBe("queued");
    expect(body.ticket_id).toMatch(/^tkt_[0-9a-f]{16}$/);
    expect(body.poll_url).toBe(`https://api.test/v1/tickets/${body.ticket_id}`);
    expect(body.sanitized.images).toBe(1);
    expect(sync.submitted).toEqual([body.ticket_id]);

    const md = await (await E.ARTIFACTS.get(`submissions/${body.ticket_id}/plan.md`))!.text();
    expect(md).toContain("[image: x]");
    expect(md).not.toContain("evil.example");
    const row = await E.DB.prepare(`SELECT * FROM tickets WHERE id = ?1`).bind(body.ticket_id).first<Record<string, any>>();
    expect(row).toMatchObject({ token_id: tokenId, title: "Cache plan", status: "queued", doc_id: null });
    expect(JSON.parse(row!.source_json)).toEqual({ repo: "o/r", pr: 7 });

    // GET own ticket
    const g = await call(getReq(token, `/v1/tickets/${body.ticket_id}`));
    expect(g.status).toBe(200);
    expect(await g.json()).toMatchObject({ ticket_id: body.ticket_id, status: "queued", reviews: [], review_url: null });
    // no review yet
    const r = await call(getReq(token, `/v1/tickets/${body.ticket_id}/review`));
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ error: "not_reviewed", ticket_status: "queued" });
  });

  it("a submit still succeeds if the SYNC RPC fails (cron retries)", async () => {
    const { token } = await mint();
    sync.submit = async () => {
      throw new Error("sync down");
    };
    const res = await call(submitReq(token, { title: "t", markdown: "x" }));
    expect(res.status).toBe(201);
  });

  it("other tokens' tickets are 404", async () => {
    const a = await mint();
    const b = await mint();
    const res = await call(submitReq(a.token, { title: "t", markdown: "x" }));
    const { ticket_id } = (await res.json()) as { ticket_id: string };
    expect((await call(getReq(b.token, `/v1/tickets/${ticket_id}`))).status).toBe(404);
    expect((await call(getReq(b.token, `/v1/tickets/${ticket_id}/review`))).status).toBe(404);
    expect((await call(getReq(a.token, `/v1/tickets/tkt_0000000000000000`))).status).toBe(404);
    expect((await call(getReq(a.token, `/v1/tickets/../../etc`))).status).toBe(404);
  });

  it.each([
    [{ markdown: "x" }, 400, "bad_title"],
    [{ title: "t" }, 400, "bad_markdown"],
    [{ title: "t".repeat(201), markdown: "x" }, 400, "bad_title"],
    [{ title: "t", markdown: "x", source: "nope" }, 400, "bad_source"],
    ["not json", 400, "bad_json"],
  ])("rejects bad bodies %#", async (body, status, code) => {
    const { token } = await mint();
    const res = await call(submitReq(token, body));
    expect(res.status).toBe(status);
    expect(((await res.json()) as { error: string }).error).toBe(code);
  });

  it("markdown over 512 KB is 413", async () => {
    const { token } = await mint();
    const res = await call(submitReq(token, { title: "t", markdown: "a".repeat(LIMITS.markdownMaxBytes + 1) }));
    expect(res.status).toBe(413);
    expect(sync.submitted).toEqual([]);
  });

  it("at most 10 open tickets per token", async () => {
    const { token } = await mint();
    for (let i = 0; i < LIMITS.openTicketsPerToken; i++) {
      expect((await call(submitReq(token, { title: `t${i}`, markdown: "x" }))).status).toBe(201);
    }
    const res = await call(submitReq(token, { title: "one too many", markdown: "x" }));
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: string }).error).toBe("too_many_open");
  });

  it("at most 20 submits per token per 24 h", async () => {
    const { token, id } = await mint();
    for (let i = 0; i < LIMITS.submitsPerTokenPerDay; i++) {
      expect((await call(submitReq(token, { title: `t${i}`, markdown: "x" }))).status).toBe(201);
      // close them so the open-ticket cap doesn't trigger first
      await E.DB.prepare(`UPDATE tickets SET status = 'reviewed' WHERE token_id = ?1`).bind(id).run();
    }
    const res = await call(submitReq(token, { title: "21st", markdown: "x" }));
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: string }).error).toBe("daily_quota");
    // a day later the window has moved on
    const later = await call(submitReq(token, { title: "next day", markdown: "x" }), clock + 25 * 3600_000);
    expect(later.status).toBe(201);
  });

  it("per-IP rate limit returns 429 with retry-after", async () => {
    const { token } = await mint();
    let last: Response | undefined;
    for (let i = 0; i <= LIMITS.ipRequestsPerMinute; i++) {
      last = await call(getReq(token, `/v1/tickets/tkt_0000000000000000`));
    }
    expect(last!.status).toBe(429);
    expect(Number(last!.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("reviews + signed files", () => {
  it("returns summary_markdown and short-lived signed links that fetch from R2", async () => {
    const { token } = await mint();
    const res = await call(submitReq(token, { title: "t", markdown: "x" }));
    const { ticket_id } = (await res.json()) as { ticket_id: string };
    const reviewId = "abc123-r1-20261129T120000Z";
    const manifest = {
      schema: "inkloop.review.v1",
      review_id: reviewId,
      artifacts: {
        summary_md: { path: "summary.md" },
        annotated_pdf: { path: "annotated.pdf" },
        pair_crops: [{ path: "crops/p001-pair-r01-r02.png" }],
      },
    };
    await E.ARTIFACTS.put(`reviews/${reviewId}/summary.md`, "# Review\n");
    await E.ARTIFACTS.put(`reviews/${reviewId}/crops/p001-pair-r01-r02.png`, new Uint8Array([137, 80, 78, 71]));
    await E.DB.prepare(
      `INSERT INTO reviews (review_id, ticket_id, doc_id, revision, event, summary_markdown, manifest_json, r2_prefix, created_at)
       VALUES (?1, ?2, 'abc123', 1, 'review.draft', '# Review', ?3, ?4, ?5)`,
    )
      .bind(reviewId, ticket_id, JSON.stringify(manifest), `reviews/${reviewId}/`, clock)
      .run();
    await E.DB.prepare(`UPDATE tickets SET status = 'reviewed' WHERE id = ?1`).bind(ticket_id).run();

    const t = (await (await call(getReq(token, `/v1/tickets/${ticket_id}`))).json()) as any;
    expect(t.status).toBe("reviewed");
    expect(t.reviews.map((r: any) => r.review_id)).toEqual([reviewId]);

    const r = await call(getReq(token, `/v1/tickets/${ticket_id}/review`));
    expect(r.status).toBe(200);
    const review = (await r.json()) as any;
    expect(review).toMatchObject({ review_id: reviewId, summary_markdown: "# Review", event: "review.draft" });
    expect(review.files.map((f: any) => f.path)).toEqual(["summary.md", "annotated.pdf", "crops/p001-pair-r01-r02.png"]);

    const crop = review.files[2];
    const fileRes = await call(new Request(crop.url));
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers.get("content-type")).toBe("image/png");
    expect(fileRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect([...new Uint8Array(await fileRes.arrayBuffer())]).toEqual([137, 80, 78, 71]);

    // expired after 24 h, tampered never
    expect((await call(new Request(crop.url), clock + 25 * 3600_000)).status).toBe(403);
    expect((await call(new Request(crop.url.replace(/.$/, (c: string) => (c === "A" ? "B" : "A"))))).status).toBe(403);
    // signed but missing object
    expect((await call(new Request(review.files[1].url))).status).toBe(404);
  });
});

it("unknown routes 404, wrong methods 405", async () => {
  expect((await call(new Request("https://api.test/nope"))).status).toBe(404);
  expect((await call(new Request("https://api.test/v1/tickets"))).status).toBe(405);
  expect((await call(new Request("https://api.test/dropbox/webhook", { method: "PUT" }))).status).toBe(405);
});
