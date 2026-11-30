import { execFile, spawn, type ChildProcess } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFile as readText, stat } from "node:fs/promises";
import { configPath } from "../src/config.ts";
import { cli, makeIo, tempDir } from "./helpers.ts";

/**
 * The real CLI entry against the real hub Worker under `wrangler dev --local`
 * (workerd, local D1/R2/Queues). The press service is not running, so items
 * stop before rendering: this covers the API contract, not the pipeline.
 * Wrangler runs from a generated config in a temp folder so its state and
 * temp files never land in apps/hub.
 */

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const hubDir = join(repo, "apps/hub");
const WRANGLER = join(repo, "node_modules/.bin/wrangler");
const BIN = join(repo, "apps/cli/src/main.ts");
const ADMIN = "adm_e2e_" + Math.random().toString(36).slice(2);
const OWNER_PASSWORD = "e2e owner password " + Math.random().toString(36).slice(2);
const exec = promisify(execFile);

let dir: string;
let url: string;
let server: ChildProcess;

async function freePort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  await new Promise((r) => srv.close(r));
  return port;
}

async function hubConfig(): Promise<string> {
  const raw = await readFile(join(hubDir, "wrangler.jsonc"), "utf8");
  const cfg = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, "")) as Record<string, unknown> & {
    d1_databases: { migrations_dir: string }[];
  };
  delete cfg.$schema;
  cfg.main = join(hubDir, String(cfg.main));
  for (const db of cfg.d1_databases) db.migrations_dir = join(hubDir, db.migrations_dir);
  const path = join(dir, "wrangler.json");
  await writeFile(path, JSON.stringify(cfg));
  return path;
}

const wranglerEnv = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false", NO_COLOR: "1" };

beforeAll(async () => {
  dir = await tempDir();
  const config = await hubConfig();
  const state = join(dir, "state");
  await exec(WRANGLER, ["d1", "migrations", "apply", "inkloop", "--local", "--config", config, "--persist-to", state], { cwd: dir, env: wranglerEnv });
  const port = await freePort();
  url = `http://127.0.0.1:${port}`;
  server = spawn(
    WRANGLER,
    ["dev", "--local", "--config", config, "--persist-to", state, "--ip", "127.0.0.1", "--port", String(port), "--var", `INKLOOP_ADMIN_TOKEN:${ADMIN}`, "--var", "FILE_SIGNING_KEY:e2e", "--var", `OWNER_PASSWORD:${OWNER_PASSWORD}`, "--var", `INKLOOP_CONFIG:${JSON.stringify({ public_base_url: url })}`],
    { cwd: dir, env: wranglerEnv, detached: true, stdio: "ignore" },
  );
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${url}/healthz`)).ok) break;
    } catch {
      // Not listening yet.
    }
    if (i > 120) throw new Error("wrangler dev did not start within 30 s");
    await new Promise((r) => setTimeout(r, 250));
  }
}, 60_000);

afterAll(() => {
  // wrangler starts workerd as a child; kill the whole group.
  if (server?.pid) process.kill(-server.pid, "SIGTERM");
});

async function inkloop(args: string[], opts: { token?: string; input?: string } = {}) {
  const env: Record<string, string> = { PATH: process.env.PATH!, HOME: dir, XDG_CONFIG_HOME: join(dir, "config") };
  if (opts.token) env.INKLOOP_TOKEN = opts.token;
  const child = exec(process.execPath, [BIN, ...args], { env, cwd: dir });
  child.child.stdin!.end(opts.input ?? "");
  try {
    const { stdout, stderr } = await child;
    return { code: 0, out: stdout, err: stderr };
  } catch (e) {
    const x = e as { code: number; stdout: string; stderr: string };
    return { code: x.code, out: x.stdout, err: x.stderr };
  }
}

describe("CLI against the real hub Worker", () => {
  let token = "";
  let tokenId = "";
  let itemId = "";

  it("logs in with the admin token and passes doctor", async () => {
    const login = await inkloop(["login", "--url", url], { input: ADMIN + "\n" });
    expect(login.err).toBe("");
    expect(login.out).toContain("as bootstrap-admin (submit, read, device, admin)");
    const doctor = await inkloop(["doctor"]);
    expect(doctor.code).toBe(0);
    expect(doctor.out).toContain("route review  pull only");
    expect(doctor.out).toContain("integrations  signed_links, bootstrap_admin");
    expect(doctor.out).not.toContain(ADMIN);
  });

  it("mints a submit/read token", async () => {
    const r = await inkloop(["token", "create", "--name", "e2e", "--scopes", "submit,read", "--json"]);
    expect(r.code).toBe(0);
    ({ token, id: tokenId } = JSON.parse(r.out) as { token: string; id: string });
    expect(token).toMatch(/^ilk_/);
  });

  it("sends markdown, dedupes the repeat, and rejects an unknown sink", async () => {
    const doc = "# E2E plan\n\n- [ ] ok?\n\n```answer lines=2\n```\n";
    const first = await inkloop(["send", "-", "--kind", "plan", "--context", "pr=1"], { token, input: doc });
    expect(first.err).toBe("");
    const m = /^(itm_\w+) {2}([0-9a-f]{6}) {2}received\n$/.exec(first.out);
    expect(m).not.toBeNull();
    itemId = m![1]!;
    const again = await inkloop(["send", "-", "--kind", "plan", "--context", "pr=1"], { token, input: doc });
    expect(again.out).toContain(`${itemId}  `);
    expect(again.out).toContain("already sent");
    const bad = await inkloop(["send", "-", "--reply-to", "nope"], { token, input: doc });
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("unknown sink: nope");
  });

  it("lists, shows status, and has no review yet (exit 3)", async () => {
    const list = await inkloop(["list"], { token });
    expect(list.out).toMatch(new RegExp(`^${itemId}\\s+\\w+\\s+review\\s+\\d+s\\s+E2E plan$`, "m"));
    const status = await inkloop(["status", itemId, "--json"], { token });
    expect(status.code).toBe(0);
    expect(JSON.parse(status.out)).toMatchObject({ id: itemId, kind: "plan", profile: "review" });
    const review = await inkloop(["review", itemId], { token });
    expect(review.code).toBe(3);
    expect(review.err).toContain("No review yet");
  });

  it("done needs ink; cancel works", async () => {
    const done = await inkloop(["done", itemId], { token });
    expect(done.code).toBe(1);
    expect(done.err).toContain("no ink");
    const cancel = await inkloop(["cancel", itemId], { token });
    expect(cancel.out).toBe(`${itemId}  cancelled\n`);
  });

  it("a revoked token is refused with exit 4", async () => {
    expect((await inkloop(["token", "revoke", tokenId])).code).toBe(0);
    const r = await inkloop(["list"], { token });
    expect(r.code).toBe(4);
    expect(r.err + r.out).not.toContain(token);
  });
});

/** What the owner does in the browser: open the approval page, enter the password, Approve, follow the redirect. */
async function approveInBrowser(authUrl: string): Promise<void> {
  const page = await fetch(authUrl, { redirect: "manual" });
  expect(page.status).toBe(200);
  const cookie = page.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const html = await page.text();
  expect(html).toContain("inkloop CLI");
  expect(html).toContain("the inkloop HTTP API");
  const fields = Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1]!, m[2]!.replace(/&amp;/g, "&")]));
  const post = await fetch(`${url}/oauth/authorize`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie, origin: url },
    body: new URLSearchParams({ ...fields, decision: "approve", password: OWNER_PASSWORD }).toString(),
  });
  expect(post.status).toBe(302);
  await fetch(post.headers.get("location")!);
}

describe("browser login against the real hub Worker", () => {
  it("logs in through the approval page, refreshes once under parallel use, sees every item, and logs out", async () => {
    const opened: string[] = [];
    let clock = Date.now();
    const io = await makeIo({
      env: { XDG_CONFIG_HOME: join(dir, "browser-config") },
      stdinIsTTY: true,
      now: () => clock,
      openBrowser: async (u) => {
        opened.push(u);
        void approveInBrowser(u);
        return true;
      },
    });
    expect(await cli(io, "login", "--url", url)).toBe(0);
    expect(io.out).toMatch(/as oauth: inkloop CLI \(.+\) \(submit, read\)/);
    expect(io.err).toContain("Opened your browser");
    const auth = new URL(opened[0]!);
    expect(auth.searchParams.get("resource")).toBe(url);
    expect(auth.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const path = configPath(io);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const first = JSON.parse(await readText(path, "utf8")) as { token: string; oauth: { refresh_token: string; client_id: string } };
    expect(first.token).toMatch(/^ilk_/);
    expect(first.oauth.refresh_token).toMatch(/^ilr_/);
    expect(io.out + io.err).not.toContain(first.token);

    // A browser login is the owner's: it sees items minted tokens sent.
    expect(await cli(io, "list", "--json")).toBe(0);
    expect((JSON.parse(io.out) as { items: { title: string }[] }).items.map((i) => i.title)).toContain("E2E plan");

    // An hour later the token is refreshed before use; two commands at once rotate it only once.
    clock += 2 * 3600_000;
    const [a, b] = await Promise.all([cli(io, "list"), cli(await makeIo({ ...io, out: "", err: "" } as never), "list")]);
    expect([a, b]).toEqual([0, 0]);
    const second = JSON.parse(await readText(path, "utf8")) as typeof first;
    expect(second.token).not.toBe(first.token);
    expect(second.oauth.refresh_token).not.toBe(first.oauth.refresh_token);
    expect(second.oauth.client_id).toBe(first.oauth.client_id);
    // The rotated-out refresh token is dead, and the grant survived (no reuse was detected).
    expect(await cli(io, "doctor")).toBe(0);

    // Logging in again reuses this machine's registration.
    opened.length = 0;
    expect(await cli(io, "login", "--url", url)).toBe(0);
    expect(new URL(opened[0]!).searchParams.get("client_id")).toBe(first.oauth.client_id);
    const third = JSON.parse(await readText(path, "utf8")) as typeof first;

    expect(await cli(io, "logout")).toBe(0);
    expect(io.out).toContain("revoked on the hub");
    expect(JSON.parse(await readText(path, "utf8"))).toEqual({ url });
    const after = await fetch(`${url}/v1/whoami`, { headers: { authorization: `Bearer ${third.token}` } });
    expect(after.status).toBe(401);
  });
});
