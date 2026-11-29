import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { defaultProfile, idempotencyKey, parseContext, type Input, type SubmitMeta } from "../src/commands/send.ts";
import { FakeHub, TOKEN } from "./fake-hub.ts";
import { cli, makeIo, writeConfig, type TestIo } from "./helpers.ts";

let hub: FakeHub;
beforeAll(async () => {
  hub = await new FakeHub().start();
});
afterAll(() => hub.stop());

async function loggedIn(over: Parameters<typeof makeIo>[0] = {}): Promise<TestIo> {
  const io = await makeIo(over);
  await writeConfig(io, { url: hub.url, token: TOKEN });
  return io;
}

const md = (s: string): Input => ({ kind: "stdin", contentType: "markdown", bytes: new TextEncoder().encode(s) });

describe("defaults", () => {
  it("review for markdown and text, read for URLs, HTML and PDFs", () => {
    const file = (contentType: "markdown" | "text" | "html" | "pdf"): Input => ({ kind: "file", path: "/x", name: "x", contentType, bytes: new Uint8Array() });
    expect(defaultProfile(md("# hi"))).toBe("review");
    expect(defaultProfile(file("markdown"))).toBe("review");
    expect(defaultProfile(file("text"))).toBe("review");
    expect(defaultProfile(file("html"))).toBe("read");
    expect(defaultProfile(file("pdf"))).toBe("read");
    expect(defaultProfile({ kind: "url", url: "https://a.example" })).toBe("read");
  });

  it("idempotency key is stable, order-insensitive, and changes with content or options", () => {
    const meta: SubmitMeta = { profile: "review", title: "Plan", reply_to: ["a", "b"], context: { x: 1, y: { b: 2, a: 1 } } };
    const k = idempotencyKey(md("# Plan"), meta);
    expect(k).toMatch(/^cli-[0-9a-f]{40}$/);
    expect(idempotencyKey(md("# Plan"), { ...meta, reply_to: ["b", "a"], context: { y: { a: 1, b: 2 }, x: 1 } })).toBe(k);
    expect(idempotencyKey(md("# Plan!"), meta)).not.toBe(k);
    expect(idempotencyKey(md("# Plan"), { ...meta, title: "Other" })).not.toBe(k);
    expect(idempotencyKey(md("# Plan"), { ...meta, reply_to: ["a"] })).not.toBe(k);
    expect(idempotencyKey(md("# Plan"), { ...meta, profile: "read" })).not.toBe(k);
    expect(idempotencyKey({ kind: "url", url: "https://a.example/1" }, meta)).not.toBe(idempotencyKey({ kind: "url", url: "https://a.example/2" }, meta));
  });

  it("context: --context-json, then key=value pairs with JSON values", () => {
    expect(parseContext({ "context-json": '{"repo":"o/r","pr":1}', context: ["pr=12", "draft=false", "branch=feat/x", "meta={\"a\":[1]}", "eq=a=b"] })).toEqual({
      repo: "o/r",
      pr: 12,
      draft: false,
      branch: "feat/x",
      meta: { a: [1] },
      eq: "a=b",
    });
    expect(parseContext({})).toBeUndefined();
    expect(() => parseContext({ context: ["novalue"] })).toThrow(/key=value/);
    expect(() => parseContext({ "context-json": "[1]" })).toThrow(/object/);
    expect(() => parseContext({ context: [`big=${"x".repeat(17 * 1024)}`] })).toThrow(/16 KiB/);
  });
});

describe("inkloop send", () => {
  beforeEach(() => {
    hub.requests = [];
  });

  it("uploads a markdown file as multipart with every option", async () => {
    const io = await loggedIn();
    await writeFile(join(io.cwd, "plan.md"), "# Cache layer\n\nBody\n");
    const code = await cli(
      io,
      "send",
      "plan.md",
      "--title",
      "Plan: cache",
      "--kind",
      "plan",
      "--reply-to",
      "github_pr_comment",
      "--reply-to",
      "webhook",
      "--context",
      "repo=o/r",
      "--context",
      "pr=7",
      "--thread",
      "o/r#7",
      "--source-label",
      "github:o/r#7",
    );
    expect(io.err).toBe("");
    expect(code).toBe(0);
    expect(io.out).toMatch(/^itm_\d+ {2}a1b2c3 {2}received\n$/);
    const req = hub.requests.find((r) => r.method === "POST")!;
    expect(req.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(req.headers.get("idempotency-key")).toMatch(/^cli-/);
    const f = req.form!;
    expect((f.get("file") as File).name).toBe("plan.md");
    expect(await (f.get("file") as File).text()).toBe("# Cache layer\n\nBody\n");
    expect(f.get("title")).toBe("Plan: cache");
    expect(f.get("kind")).toBe("plan");
    expect(f.get("profile")).toBe("review");
    expect(f.getAll("reply_to")).toEqual(["github_pr_comment", "webhook"]);
    expect(JSON.parse(f.get("context") as string)).toEqual({ repo: "o/r", pr: 7 });
    expect(f.get("thread_key")).toBe("o/r#7");
    expect(f.get("source_label")).toBe("github:o/r#7");
  });

  it("sends stdin as JSON markdown and dedupes an accidental second send", async () => {
    const io = await loggedIn({ stdin: "# Questions\n\n```answer lines=3\n```\n" });
    expect(await cli(io, "send", "-", "--json")).toBe(0);
    const first = JSON.parse(io.out);
    expect(first.duplicate).toBe(false);
    const req = hub.requests.find((r) => r.method === "POST")!;
    expect(req.json).toEqual({ profile: "review", markdown: "# Questions\n\n```answer lines=3\n```\n" });
    expect(await cli(io, "send", "-")).toBe(0);
    expect(io.out).toBe(`${first.id}  a1b2c3  received  (already sent: same content and options)\n`);
    expect(await cli(io, "send", "-", "--idempotency-key", "again-1")).toBe(0);
    expect(io.out).not.toContain(first.id);
  });

  it("sends a PDF as a read item, and a URL as JSON", async () => {
    const io = await loggedIn();
    await writeFile(join(io.cwd, "paper.pdf"), "%PDF-1.4\n...");
    expect(await cli(io, "send", "paper.pdf")).toBe(0);
    expect(hub.requests.at(-1)!.form!.get("profile")).toBe("read");

    expect(await cli(io, "send", "https://example.com/article", "--profile", "review")).toBe(0);
    const req = hub.requests.at(-1)!;
    expect(req.json).toEqual({ profile: "review", url: "https://example.com/article" });
    expect(req.headers.get("idempotency-key")).toBeNull();
    expect(await cli(io, "send", "https://example.com/article")).toBe(0);
    expect(io.out).toContain("(already sent: same URL)");
  });

  it("reports a rate limit once, with the wait, without retrying", async () => {
    const io = await loggedIn({ stdin: "# x" });
    hub.rateLimited = true;
    try {
      expect(await cli(io, "send", "-")).toBe(1);
    } finally {
      hub.rateLimited = false;
    }
    expect(io.err).toBe("inkloop: rate limit exceeded (120 per 60 s); try again in 42 s\n");
    expect(hub.requests.filter((r) => r.method === "POST")).toHaveLength(1);
  });

  it("checks sizes, types and PDF headers locally, without a request", async () => {
    const io = await loggedIn();
    await writeFile(join(io.cwd, "big.md"), "x".repeat(512 * 1024 + 1));
    await writeFile(join(io.cwd, "fake.pdf"), "hello");
    await writeFile(join(io.cwd, "empty.txt"), "");
    await writeFile(join(io.cwd, "doc.docx"), "x");
    expect(await cli(io, "send", "big.md")).toBe(2);
    expect(io.err).toContain("the hub accepts text documents up to 512 KiB");
    expect(await cli(io, "send", "fake.pdf")).toBe(2);
    expect(io.err).toContain("does not look like a PDF");
    expect(await cli(io, "send", "empty.txt")).toBe(2);
    expect(io.err).toContain("empty");
    expect(await cli(io, "send", "doc.docx")).toBe(2);
    expect(await cli(io, "send", "missing.md")).toBe(2);
    expect(io.err).toContain("no such file: missing.md");
    expect(await cli(io, "send", "-", "--kind", "novel")).toBe(2);
    expect(await cli(io, "send", "-", "--idempotency-key", "has space")).toBe(2);
    expect(hub.requests.filter((r) => r.method === "POST")).toHaveLength(0);
  });

  it("surfaces hub errors and never prints the token", async () => {
    const io = await makeIo({ stdin: "# x" });
    await writeConfig(io, { url: hub.url, token: "ilk_revoked_secret" });
    expect(await cli(io, "send", "-")).toBe(4);
    expect(io.err).toContain("unknown, expired or revoked token");
    expect(io.err + io.out).not.toContain("ilk_revoked_secret");
  });
});
