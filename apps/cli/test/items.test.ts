import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeHub, TOKEN } from "./fake-hub.ts";
import { cli, makeIo, writeConfig, type TestIo } from "./helpers.ts";

let hub: FakeHub;
let io: TestIo;
beforeAll(async () => {
  hub = await new FakeHub().start();
  io = await makeIo();
  await writeConfig(io, { url: hub.url, token: TOKEN });
});
afterAll(() => hub.stop());

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

describe("inkloop status", () => {
  it("says what a delivered item waits for, with the trail", async () => {
    const it = hub.addItem({
      title: "Plan: cache",
      thread_key: "o/r#7",
      events: [
        { at: ago(3 * 3600_000), type: "received" },
        { at: ago(2 * 3600_000), type: "delivered", detail: "dropbox: Plan [a1b2c3].pdf" },
      ],
    });
    expect(await cli(io, "status", it.id)).toBe(0);
    expect(io.out).toContain(it.id);
    expect(io.out).toContain("delivered for 2h: on the tablet, waiting for the pen");
    expect(io.out).toContain("thread  o/r#7");
    expect(io.out).toMatch(/2h ago\s+delivered\s+dropbox: Plan \[a1b2c3\]\.pdf/);
    expect(io.out).not.toContain("stuck");
  });

  it("flags a pipeline stage that has not moved, and failed sinks", async () => {
    const it = hub.addItem({
      status: "received",
      events: [{ at: ago(40 * 60_000), type: "render.retry", detail: "press timeout" }],
      deliveries: [{ sink: "github_pr_comment", state: "failed", attempts: 5, error: "HTTP 404" }],
    });
    expect(await cli(io, "status", it.id)).toBe(0);
    expect(io.out).toContain("looks stuck");
    expect(io.out).toContain("render.retry: press timeout");
    expect(io.out).toContain("sink github_pr_comment: failed after 5 attempts: HTTP 404");
  });

  it("shows why an item failed", async () => {
    const it = hub.addItem({ status: "failed", error: "press-reject: markdown too deep" });
    expect(await cli(io, "status", it.id)).toBe(0);
    expect(io.out).toContain("why: press-reject: markdown too deep");
  });

  it("--json prints the item view; unknown ids exit 1", async () => {
    const it = hub.addItem();
    expect(await cli(io, "status", it.id, "--json")).toBe(0);
    expect(JSON.parse(io.out).id).toBe(it.id);
    expect(await cli(io, "status", "itm_missing")).toBe(1);
    expect(io.err).toBe("inkloop: no item itm_missing\n");
  });
});

describe("inkloop list", () => {
  it("prints an aligned table and passes filters", async () => {
    hub.requests = [];
    expect(await cli(io, "list", "--status", "delivered", "--profile", "review", "-n", "5")).toBe(0);
    const q = hub.requests.at(-1)!.query;
    expect(Object.fromEntries(q)).toEqual({ status: "delivered", profile: "review", limit: "5" });
    const lines = io.out.trimEnd().split("\n");
    expect(lines[0]).toMatch(/^ID\s+STATUS\s+PROFILE\s+AGE\s+TITLE$/);
    expect(lines[1]).toMatch(/^itm_\d+\s+delivered\s+review\s+3h\s+\S/);
    expect(lines.every((l) => l.indexOf("STATUS") === -1 || l.indexOf("STATUS") === lines[1]!.indexOf("delivered"))).toBe(true);
  });

  it("says so when empty, on stderr", async () => {
    expect(await cli(io, "list", "--status", "annotating")).toBe(0);
    expect(io.out).toBe("");
    expect(io.err).toBe("No items.\n");
  });

  it("--json prints the hub response", async () => {
    expect(await cli(io, "list", "--json")).toBe(0);
    expect(Array.isArray(JSON.parse(io.out).items)).toBe(true);
  });
});

describe("inkloop done / cancel", () => {
  it("done starts the review once ink exists, and explains when it does not", async () => {
    const a = hub.addItem({ status: "annotating" });
    expect(await cli(io, "done", a.id)).toBe(0);
    expect(io.out).toContain("review is being built");
    const b = hub.addItem({ status: "delivered" });
    expect(await cli(io, "done", b.id)).toBe(1);
    expect(io.err).toContain("no ink has been seen");
  });

  it("cancel", async () => {
    const a = hub.addItem();
    expect(await cli(io, "cancel", a.id)).toBe(0);
    expect(io.out).toBe(`${a.id}  cancelled\n`);
    const b = hub.addItem({ status: "reviewed" });
    expect(await cli(io, "cancel", b.id)).toBe(1);
    expect(io.err).toContain("cannot be cancelled");
  });
});
