import { describe, expect, it } from "vitest";
import { LIMITS } from "../src/api/limits.ts";
import { ADMIN, item, makeWorld, submitMd } from "./support/harness.ts";

describe("rate limits", () => {
  it("cap requests per token per minute, with retry-after; the next window is fresh", async () => {
    const w = makeWorld();
    const t = await w.mint("read");
    for (let i = 0; i < LIMITS.tokenRequestsPerMinute; i++) expect((await w.fetch("/v1/whoami", { token: t.token })).status).toBe(200);
    const res = await w.fetch("/v1/whoami", { token: t.token });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(((await res.json()) as any).error.code).toBe("rate_limited");
    // Another token is unaffected; a minute later the first one works again.
    expect((await w.fetch("/v1/whoami")).status).toBe(200);
    w.clock.t += 60_000;
    expect((await w.fetch("/v1/whoami", { token: t.token })).status).toBe(200);
  });

  it("cap requests per IP, including unauthenticated ones", async () => {
    const w = makeWorld();
    const ip = { "cf-connecting-ip": "198.51.100.9" };
    for (let i = 0; i < LIMITS.ipRequestsPerMinute; i++) await w.fetch("/v1/items", { token: null, headers: ip });
    expect((await w.fetch("/v1/items", { token: null, headers: ip })).status).toBe(429);
    expect((await w.fetch("/v1/items", { token: null, headers: { "cf-connecting-ip": "198.51.100.10" } })).status).toBe(401);
  });
});

describe("Dropbox webhook without a secret", () => {
  it("is refused unless explicitly allowed", async () => {
    const off = makeWorld({ env: { DROPBOX_APP_SECRET: undefined } });
    const res = await off.fetch("/v1/hooks/dropbox", { method: "POST", token: null, body: "{}" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error.code).toBe("webhook_disabled");
    expect(off.queue.sent).toEqual([]);
    expect(((await (await off.fetch("/healthz")).json()) as any).config.dropbox_webhook).toBe("disabled");

    const on = makeWorld({ env: { DROPBOX_APP_SECRET: undefined }, config: { dropbox_webhook: { allow_unsigned: true } } });
    expect((await on.fetch("/v1/hooks/dropbox", { method: "POST", token: null, body: "{}" })).status).toBe(200);
    expect(on.queue.types()).toEqual(["device.poll", "source.poll"]);
  });
});

describe("invalid config", () => {
  it("is reported by /healthz, and queued work is deferred without spending retries", async () => {
    const w = makeWorld({ env: { INKLOOP_CONFIG: '{"device":{"delivery":"carrier-pigeon"}}' } });
    const h = (await (await w.fetch("/healthz")).json()) as any;
    expect(h.ok).toBe(false);
    expect(h.errors[0]).toMatch(/^INKLOOP_CONFIG: device\.delivery/);

    await w.queue.send({ type: "render", itemId: "itm_x" });
    await w.drain(1);
    expect(w.queue.retries).toEqual([]);
    expect(w.queue.dlq).toEqual([]);
    // Re-sent as a fresh message (attempts back to 1).
    expect(w.queue.pending).toEqual([expect.objectContaining({ body: { type: "render", itemId: "itm_x" }, attempts: 1 })]);
  });
});

describe("plugin delivery", () => {
  it("does not queue a deliver message", async () => {
    const w = makeWorld({ config: { device: { delivery: "plugin" } } });
    const { id } = await submitMd(w);
    expect(await w.drain()).toEqual(["render"]);
    expect((await item(w, id)).status).toBe("rendered");
  });
});

describe("whoami and titles", () => {
  it("reports the token", async () => {
    const w = makeWorld();
    const t = await w.mint("submit read", "laptop");
    expect(await (await w.fetch("/v1/whoami", { token: t.token })).json()).toEqual({ token_id: t.id, name: "laptop", scopes: ["submit", "read"], admin: false, sees_all: false });
    expect(await (await w.fetch("/v1/whoami", { token: ADMIN })).json()).toMatchObject({ token_id: null, name: "bootstrap-admin", admin: true });
    expect((await w.fetch("/v1/whoami", { token: null })).status).toBe(401);
  });

  it("press's title replaces a derived one, never a given one", async () => {
    const w = makeWorld();
    w.press.sourceTitle = "From front matter";
    const derived = await w.fetch("/v1/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ markdown: "no heading here" }) });
    const given = await submitMd(w, { title: "Given" });
    await w.drain();
    expect((await item(w, ((await derived.json()) as any).id)).title).toBe("From front matter");
    expect((await item(w, given.id)).title).toBe("Given");
  });
});
