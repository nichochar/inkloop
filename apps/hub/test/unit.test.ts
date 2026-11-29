import { describe, expect, it } from "vitest";
import exampleConfig from "../config.example.json?raw";
import wranglerText from "../wrangler.jsonc?raw";
import { ConfigError, parseConfig } from "../src/config.ts";
import { DropboxClient, RemoteConflict } from "../src/device/dropbox-client.ts";
import { PathNotAllowed } from "../src/lib/allowlist.ts";
import { dropboxContentHash, generateToken, hashToken, timingSafeEqual } from "../src/lib/crypto.ts";
import { Router } from "../src/lib/http.ts";
import { signFileUrl, verifyFileSig } from "../src/lib/signed.ts";
import { backoffSeconds, QUEUE_MAX_RETRIES } from "../src/pipeline/jobs.ts";
import { signWebhook } from "../src/sinks/webhook.ts";
import { FAKE_APP_KEY, FAKE_REFRESH_TOKEN, FakeDropbox } from "./support/fake-dropbox.ts";

describe("config", () => {
  it("has sensible defaults", () => {
    const c = parseConfig(undefined);
    expect(c).toMatchObject({
      public_base_url: "http://localhost:8787",
      device: { delivery: "dropbox", folder: "/Supernote/Document/Inkloop" },
      inbox_folder: "/Inkloop/inbox",
      routes: {},
      sinks: {},
      dropbox_webhook: { allow_unsigned: false },
      email: { allow_from: [] },
    });
    expect(c.models.transcribers.length).toBeGreaterThan(0);
  });

  it("the documented example config is valid", () => {
    const c = parseConfig(exampleConfig);
    expect(Object.keys(c.sinks).sort()).toEqual(["agent", "ci", "notion", "outbox", "pr"]);
    expect(c.routes).toEqual({ review: [] });
  });

  it("reports every problem at once", () => {
    const bad = JSON.stringify({
      device: { folder: "/Photos" },
      sinks: { a: { type: "webhook", url: "http://example.com/x" }, b: { type: "fax" } },
      routes: { read: ["missing"] },
    });
    let msg = "";
    try {
      parseConfig(bad);
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      msg = (e as Error).message;
    }
    expect(msg).toContain("device.folder must be inside /Supernote");
    expect(msg).toContain("sinks.a");
    expect(msg).toContain('unknown type "fax"');
    expect(msg).toContain('routes.read: "missing"');
    expect(() => parseConfig("{nope")).toThrow(/not valid JSON/);
    expect(() => parseConfig('{"sinks":{"Bad Name":{"type":"webhook"}}}')).toThrow(ConfigError);
  });

  it("wrangler.jsonc keeps max_retries in step with the code, and runs the cron every 5 minutes", () => {
    const cfg = JSON.parse(wranglerText.replace(/^\s*\/\/.*$/gm, "")) as any;
    expect(cfg.queues.consumers[0].max_retries).toBe(QUEUE_MAX_RETRIES);
    expect(cfg.queues.consumers[0].dead_letter_queue).toBe("inkloop-jobs-dlq");
    expect(cfg.triggers.crons).toEqual(["*/5 * * * *"]);
    expect(cfg.routes).toBeUndefined();
    let total = 0;
    for (let a = 1; a <= QUEUE_MAX_RETRIES; a++) total += backoffSeconds(a);
    expect(total).toBeLessThan(10 * 60);
  });
});

describe("crypto", () => {
  it("tokens are random and hashed", async () => {
    const a = generateToken();
    expect(a).toMatch(/^ilk_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(generateToken());
    expect(await hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashToken(a)).not.toContain(a.slice(4));
  });

  it("timingSafeEqual", () => {
    expect(timingSafeEqual("abc", "abc")).toBe(true);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
    expect(timingSafeEqual("abc", "abcd")).toBe(false);
  });

  it("Standard Webhooks signature matches the spec's test vector", async () => {
    const sig = await signWebhook("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}');
    expect(sig).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("signed links: valid, expired, too far in the future, tampered", async () => {
    const now = Date.UTC(2030, 0, 1);
    const url = new URL(await signFileUrl("k", "https://h", "itm_1", "doc.pdf", now, 60));
    const exp = url.searchParams.get("exp");
    const sig = url.searchParams.get("sig");
    expect(await verifyFileSig("k", "itm_1", "doc.pdf", exp, sig, now)).toBe(true);
    expect(await verifyFileSig("k", "itm_1", "doc.pdf", exp, sig, now + 61_000)).toBe(false);
    expect(await verifyFileSig("k", "itm_2", "doc.pdf", exp, sig, now)).toBe(false);
    expect(await verifyFileSig("", "itm_1", "doc.pdf", exp, sig, now)).toBe(false);
    expect(await verifyFileSig("k", "itm_1", "doc.pdf", "99999999999", sig, now)).toBe(false);
    await expect(signFileUrl("k", "https://h", "itm_1", "../x", now)).rejects.toThrow(/refusing/);
  });

  it("Dropbox content hash (4 MiB blocks)", async () => {
    // Empty input: SHA-256 of the empty concatenation.
    expect(await dropboxContentHash(new Uint8Array())).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    const big = new Uint8Array(4 * 1024 * 1024 + 1);
    expect(await dropboxContentHash(big)).not.toBe(await dropboxContentHash(big.subarray(0, 4 * 1024 * 1024)));
  });
});

describe("router", () => {
  it("matches params and wildcards", async () => {
    const r = new Router<null>()
      .on("GET", "/a/:id", async (_q, p) => new Response(`id=${p.id}`))
      .on("GET", "/f/:id/files/*", async (_q, p) => new Response(`${p.id}|${p["*"]}`));
    expect(await (await r.handle(new Request("https://x/a/42"), null)).text()).toBe("id=42");
    expect(await (await r.handle(new Request("https://x/f/1/files/a/b%20c.png"), null)).text()).toBe("1|a/b c.png");
    await expect(r.handle(new Request("https://x/f/1/files"), null)).rejects.toMatchObject({ status: 404 });
    await expect(r.handle(new Request("https://x/a/42", { method: "POST" }), null)).rejects.toMatchObject({ status: 405 });
    await expect(r.handle(new Request("https://x/a/%E0%A4%A"), null)).rejects.toMatchObject({ status: 400 });
  });
});

describe("DropboxClient against the fake", () => {
  const client = (fake: FakeDropbox, refreshToken = FAKE_REFRESH_TOKEN) =>
    new DropboxClient({
      creds: { appKey: FAKE_APP_KEY, refreshToken },
      deviceFolder: "/Supernote/Document/Inkloop",
      inboxFolder: "/Inkloop/inbox",
      fetch: fake.fetch as typeof fetch,
      now: Date.now,
    });

  it("refreshes on 401 and never overwrites", async () => {
    const fake = new FakeDropbox();
    const c = client(fake);
    await c.upload("/Supernote/Document/Inkloop/a [abc123].pdf", new Uint8Array([1]));
    fake.validTokens.clear(); // access token revoked: the client refreshes once
    await expect(c.upload("/Supernote/Document/Inkloop/a [abc123].pdf", new Uint8Array([2]))).rejects.toBeInstanceOf(RemoteConflict);
    expect(fake.file("/Supernote/Document/Inkloop/a [abc123].pdf")).toEqual(new Uint8Array([1]));
    expect(fake.calls.filter((x) => x.endpoint === "oauth2/token").length).toBeGreaterThanOrEqual(1);
  });

  it("checks the allowlist before any network use", async () => {
    const fake = new FakeDropbox();
    const c = client(fake);
    await expect(c.listFolder("/", true)).rejects.toBeInstanceOf(PathNotAllowed);
    await expect(c.listFolder("/Photos", true)).rejects.toBeInstanceOf(PathNotAllowed);
    await expect(c.download("/Photos/x.jpg", 10)).rejects.toBeInstanceOf(PathNotAllowed);
    await expect(c.upload("/Supernote/Document/Inkloop/x.pdf.mark", new Uint8Array())).rejects.toBeInstanceOf(PathNotAllowed);
    await expect(c.upload("/Supernote/Note/x.pdf", new Uint8Array())).rejects.toBeInstanceOf(PathNotAllowed);
    await expect(c.getMetadata("/Photos/x")).rejects.toBeInstanceOf(PathNotAllowed);
    // Overwrite only in the outbox; moves only inbox -> processed.
    await expect(c.upload("/Supernote/Document/Inkloop/x.pdf", new Uint8Array(), { overwrite: true })).rejects.toBeInstanceOf(PathNotAllowed);
    await expect(c.moveToProcessed("/Supernote/Document/Inkloop/x.pdf.mark", "/Inkloop/inbox/processed/x")).rejects.toBeInstanceOf(PathNotAllowed);
    expect(fake.calls).toEqual([]);
  });

  it("hides entries outside the allowlist and caps downloads", async () => {
    const fake = new FakeDropbox();
    fake.put("/Supernote/Document/Inkloop/a.pdf.mark", "x".repeat(20));
    const c = client(fake);
    const { entries } = await c.listFolder("/Supernote/Document/Inkloop", true);
    expect(entries.map((e) => e.name)).toEqual(["a.pdf.mark"]);
    await expect(c.download("/Supernote/Document/Inkloop/a.pdf.mark", 10)).rejects.toMatchObject({ status: 413 });
  });

  it("never echoes token-refresh bodies", async () => {
    const fake = new FakeDropbox();
    const c = client(fake, "wrong-refresh-token");
    await expect(c.listFolder("/Supernote", false)).rejects.toThrow(/^token refresh failed \(HTTP 400\)$/);
    expect(String(c)).toBe("DropboxClient(<redacted>)");
  });
});
