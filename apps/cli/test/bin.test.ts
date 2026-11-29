import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeHub, TOKEN } from "./fake-hub.ts";
import { tempDir } from "./helpers.ts";

const BIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const exec = promisify(execFile);

let hub: FakeHub;
beforeAll(async () => {
  hub = await new FakeHub().start();
});
afterAll(() => hub.stop());

/** The real entry point under plain `node` (native type stripping), as `npm link` runs it. */
async function bin(args: string[], input?: string) {
  const env = { PATH: process.env.PATH, HOME: await tempDir(), INKLOOP_URL: hub.url, INKLOOP_TOKEN: TOKEN };
  const child = exec(process.execPath, [BIN, ...args], { env });
  if (input !== undefined) child.child.stdin!.end(input);
  try {
    const { stdout, stderr } = await child;
    return { code: 0, stdout, stderr };
  } catch (e) {
    const err = e as { code: number; stdout: string; stderr: string };
    return { code: err.code, stdout: err.stdout, stderr: err.stderr };
  }
}

describe("bin", () => {
  it("runs under node and sends stdin", async () => {
    const r = await bin(["send", "-", "--title", "From a pipe"], "# Hello\n");
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^itm_\d+ {2}a1b2c3 {2}received\n$/);
  });

  it("propagates exit codes", async () => {
    const id = hub.addItem().id;
    expect((await bin(["review", id])).code).toBe(3);
    expect((await bin(["nope"])).code).toBe(2);
  });
});
