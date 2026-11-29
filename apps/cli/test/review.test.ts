import { readdir, readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeHub, PDF, PNG, TOKEN } from "./fake-hub.ts";
import { cli, makeIo, tempDir, writeConfig, type TestIo } from "./helpers.ts";

let hub: FakeHub;
let io: TestIo;
beforeAll(async () => {
  hub = await new FakeHub().start();
  io = await makeIo();
  await writeConfig(io, { url: hub.url, token: TOKEN });
});
afterAll(() => hub.stop());

describe("inkloop review", () => {
  it("exits 3 with a come-back-later message when there is no review", async () => {
    const it = hub.addItem({ status: "delivered" });
    for (const extra of [[], ["--json"], ["--download", "out"]]) {
      expect(await cli(io, "review", it.id, ...extra)).toBe(3);
      expect(io.err.trim().split("\n")).toHaveLength(1);
      expect(io.err).toContain(`No review yet for ${it.id} (status: delivered)`);
      expect(io.err).toContain("do not wait or poll");
      expect(io.out).toBe("");
    }
  });

  it("prints the summary markdown", async () => {
    const it = hub.addItem();
    hub.addReview(it.id);
    expect(await cli(io, "review", it.id)).toBe(0);
    expect(io.out).toBe("# Review of Plan\n\n- a1: circled\n");
  });

  it("--json prints review.json without the expiring links", async () => {
    const it = hub.addItem();
    const r = hub.addReview(it.id);
    expect(await cli(io, "review", it.id, "--json")).toBe(0);
    expect(JSON.parse(io.out)).toEqual(r);
  });

  it("--download saves the bundle; the token goes only to unsigned hub links", async () => {
    const it = hub.addItem();
    const r = hub.addReview(it.id, true);
    hub.requests = [];
    const dir = join(await tempDir(), "rev");
    expect(await cli(io, "review", it.id, "--download", dir)).toBe(0);
    expect(io.out).toBe(`${join(dir, "summary.md")}\nrev_1: 1 annotation, 0 fields, 0 unclassified marks, 2 crops in ${join(dir, "crops")}\n`);
    expect((await readdir(dir)).sort()).toEqual(["annotated.pdf", "crops", "notes.md", "review.json", "summary.md"]);
    expect((await readdir(join(dir, "crops"))).sort()).toEqual(["a1.png", "f-ans1.png"]);
    expect(JSON.parse(await readFile(join(dir, "review.json"), "utf8"))).toEqual(r);
    expect(await readFile(join(dir, "summary.md"), "utf8")).toBe(r.summary_markdown);
    expect(new Uint8Array(await readFile(join(dir, "annotated.pdf")))).toEqual(PDF);
    expect(new Uint8Array(await readFile(join(dir, "crops", "a1.png")))).toEqual(PNG);
    const signed = hub.requests.find((q) => q.path.endsWith("annotated.pdf"))!;
    expect(signed.headers.get("authorization")).toBeNull();
    const unsigned = hub.requests.find((q) => q.path.endsWith("a1.png"))!;
    expect(unsigned.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("--download --json lists the files; no notes.md for review items", async () => {
    const it = hub.addItem();
    hub.addReview(it.id);
    const dir = await tempDir();
    expect(await cli(io, "review", it.id, "--download", dir, "--json")).toBe(0);
    expect(JSON.parse(io.out)).toEqual({
      dir,
      summary: join(dir, "summary.md"),
      review_id: "rev_1",
      counts: { annotations: 1, fields: 0, unclassified: 0, crops: 2 },
      files: ["annotated.pdf", "crops/a1.png", "crops/f-ans1.png", "review.json", "summary.md"],
    });
  });

  it("never sends the token to a link on another origin", async () => {
    const seen: (string | undefined)[] = [];
    const other: Server = createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.end("%PDF-1.7");
    });
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
    const saved = hub.linkOrigin;
    hub.linkOrigin = `http://localhost:${(other.address() as AddressInfo).port}`;
    try {
      const it = hub.addItem();
      hub.addReview(it.id);
      expect(await cli(io, "review", it.id, "--download", await tempDir())).toBe(0);
      expect(seen).toEqual([undefined]);
    } finally {
      hub.linkOrigin = saved;
      await new Promise((r) => other.close(r));
    }
  });

  it("refuses crop names that would escape the folder", async () => {
    const it = hub.addItem();
    const r = hub.addReview(it.id);
    r.artifacts.crops = ["../../evil.png"];
    expect(await cli(io, "review", it.id, "--download", await tempDir())).toBe(1);
    expect(io.err).toContain("refusing to save a crop");
  });
});
