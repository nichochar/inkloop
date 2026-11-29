import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN, FakeHub, TOKEN } from "./fake-hub.ts";
import { cli, makeIo, writeConfig } from "./helpers.ts";

let hub: FakeHub;
beforeAll(async () => {
  hub = await new FakeHub().start();
});
afterAll(() => hub.stop());

describe("inkloop token", () => {
  it("create prints the new secret once on stdout, details on stderr", async () => {
    const io = await makeIo();
    await writeConfig(io, { url: hub.url, token: ADMIN });
    hub.requests = [];
    expect(await cli(io, "token", "create", "--name", "ci", "--scopes", "submit,read", "--scopes", "read", "--expires-days", "30")).toBe(0);
    expect(hub.requests.at(-1)!.json).toEqual({ name: "ci", scopes: ["submit", "read"], expires_in_days: 30 });
    expect(io.out).toBe("ilk_freshly_minted\n");
    expect(io.err).toContain('Created tok_new "ci" (submit, read)');
    expect(io.err + io.out).not.toContain(ADMIN);
  });

  it("validates scopes and needs admin", async () => {
    const io = await makeIo();
    await writeConfig(io, { url: hub.url, token: TOKEN });
    expect(await cli(io, "token", "create", "--name", "x", "--scopes", "write")).toBe(2);
    expect(io.err).toContain("unknown scope write");
    expect(await cli(io, "token", "create", "--scopes", "read")).toBe(2);
    expect(await cli(io, "token", "create", "--name", "x", "--scopes", "read")).toBe(4);
    expect(io.err).toContain("token needs scope admin");
  });

  it("revoke", async () => {
    const io = await makeIo();
    await writeConfig(io, { url: hub.url, token: ADMIN });
    expect(await cli(io, "token", "revoke", "tok_1")).toBe(0);
    expect(io.out).toBe("tok_1  revoked\n");
    expect(await cli(io, "token", "revoke", "tok_zzz")).toBe(1);
    expect(await cli(io, "token", "revoke", "ilk_secret")).toBe(2);
  });
});

describe("inkloop doctor", () => {
  it("reports config, hub health, routes and identity", async () => {
    const io = await makeIo();
    await writeConfig(io, { url: hub.url, token: TOKEN });
    expect(await cli(io, "doctor")).toBe(0);
    expect(io.out).toMatch(/^ok {4}config .*config\.json \(mode 600\)$/m);
    expect(io.out).toMatch(/^ok {4}hub {4}HTTP 200$/m);
    expect(io.out).toMatch(/^ok {4}auth {3}laptop \(submit, read\)$/m);
    expect(io.out).toContain("sinks         github_pr_comment, dropbox_folder, inbox (notion)");
    expect(io.out).toContain("route review  pull only");
    expect(io.out).toContain("route read    inbox");
    expect(io.out).toContain("integrations  dropbox, anthropic, notion");
    expect(io.out).toContain("not set up    gemini");
    expect(io.out).not.toContain(TOKEN);
  });

  it("warns about a readable config and fails on a bad token", async () => {
    const io = await makeIo();
    await writeConfig(io, { url: hub.url, token: "ilk_bad" }, 0o644);
    expect(await cli(io, "doctor", "--json")).toBe(1);
    const r = JSON.parse(io.out);
    expect(r.ok).toBe(false);
    expect(r.checks.find((c: { name: string }) => c.name === "config").ok).toBe("warn");
    expect(r.checks.find((c: { name: string }) => c.name === "auth").ok).toBe(false);
    expect(io.out).not.toContain("ilk_bad");
  });

  it("shows why the hub config is invalid", async () => {
    const io = await makeIo();
    await writeConfig(io, { url: hub.url, token: TOKEN });
    hub.configError = 'INKLOOP_CONFIG: routes.read: "inbox" is not a configured sink';
    try {
      expect(await cli(io, "doctor")).toBe(1);
    } finally {
      hub.configError = null;
    }
    expect(io.out).toContain('FAIL  hub    HTTP 503; INKLOOP_CONFIG: routes.read: "inbox" is not a configured sink');
    expect(io.out).not.toContain("route review");
  });

  it("fails when the hub is unreachable", async () => {
    const io = await makeIo();
    io.env.INKLOOP_URL = "http://127.0.0.1:9";
    io.env.INKLOOP_TOKEN = TOKEN;
    expect(await cli(io, "doctor")).toBe(1);
    expect(io.out).toMatch(/^FAIL {2}hub {4}cannot reach/m);
    expect(io.out).toContain("not found; using environment");
  });
});
