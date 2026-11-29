// Hard rules from the brief, checked against the actual config/source files.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const repo = path.resolve(root, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
/** Strip TOML / TS line comments so only live config/code is checked. */
const live = (s: string) =>
  s
    .split("\n")
    .filter((l) => !/^\s*(#|\/\/|\*|\/\*)/.test(l))
    .map((l) => l.replace(/\s#.*$/, ""))
    .join("\n");

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? walk(p) : [p];
  });
}

describe("wrangler configs", () => {
  const api = live(read("apps/api/wrangler.toml"));
  const sync = live(read("apps/sync/wrangler.toml"));
  const render = live(read("apps/render/wrangler.toml"));

  it("container: max_instances <= 2, small instance, short sleepAfter, no internet", () => {
    const max = Number(/max_instances\s*=\s*(\d+)/.exec(render)![1]);
    expect(max).toBeGreaterThanOrEqual(1);
    expect(max).toBeLessThanOrEqual(2);
    expect(render).toMatch(/instance_type\s*=\s*"(lite|basic|standard-1)"/);
    const src = read("apps/render/src/index.ts");
    const sleep = /sleepAfter\s*=\s*"(\d+)(s|m)"/.exec(src)!;
    const seconds = Number(sleep[1]) * (sleep[2] === "m" ? 60 : 1);
    expect(seconds).toBeGreaterThanOrEqual(30);
    expect(seconds).toBeLessThanOrEqual(120);
    expect(src).toMatch(/enableInternet\s*=\s*false/);
  });

  it("no routes, zones or custom domains anywhere; sync and render have no public URL", () => {
    for (const t of [api, sync, render]) {
      expect(t).not.toMatch(/^\s*routes?\s*=|\[\[routes\]\]|zone_name|custom_domain|nicholascharriere/m);
      expect(t).not.toMatch(/account_id\s*=\s*"[0-9a-f]{32}"/);
    }
    for (const t of [sync, render]) {
      expect(t).toMatch(/^workers_dev\s*=\s*false$/m);
      expect(t).toMatch(/^preview_urls\s*=\s*false$/m);
    }
  });

  it("sync: cron every 10 min, DO with SQLite, D1 + R2 bindings, shadow on by default", () => {
    expect(sync).toMatch(/crons\s*=\s*\["\*\/10 \* \* \* \*"\]/);
    expect(sync).toMatch(/new_sqlite_classes\s*=\s*\["SyncCoordinator"\]/);
    expect(sync).toMatch(/INKLOOP_SHADOW\s*=\s*"1"/);
    for (const t of [api, sync]) {
      expect(t).toMatch(/database_name\s*=\s*"inkloop"/);
      expect(t).toMatch(/database_id\s*=\s*"REPLACE_ME"/);
      expect(t).toMatch(/bucket_name\s*=\s*"inkloop-artifacts"/);
    }
    expect(api).toMatch(/binding\s*=\s*"SYNC"\s*\nservice\s*=\s*"inkloop-sync"/);
    expect(sync).toMatch(/binding\s*=\s*"RENDER"\s*\nservice\s*=\s*"inkloop-render"/);
  });

  it("Dropbox credentials are referenced only by inkloop-sync", () => {
    for (const f of ["apps/api/wrangler.toml", "apps/render/wrangler.toml"]) expect(live(read(f))).not.toMatch(/DROPBOX/);
    for (const dir of ["apps/api/src", "apps/render/src"]) {
      for (const f of walk(path.join(root, dir))) {
        expect(live(fs.readFileSync(f, "utf8")), f).not.toMatch(/DROPBOX_|dropboxapi\.com/);
      }
    }
    // and the sync wrangler.toml never contains a value for them (secrets only)
    expect(sync).not.toMatch(/DROPBOX_(APP_KEY|REFRESH_TOKEN|APP_SECRET)\s*=/);
  });

  it("Dockerfile: no secrets, builds from host/, short allow-list .dockerignore", () => {
    const docker = read("apps/render/Dockerfile");
    expect(live(docker)).not.toMatch(/DROPBOX|SECRET|TOKEN|\.secrets|fixtures/i);
    expect(docker).toMatch(/COPY host\/inkloop/);
    expect(docker).toMatch(/inkloop", "serve"/);
    const ignore = fs.readFileSync(path.join(repo, ".dockerignore"), "utf8");
    expect(ignore.split("\n")[2]).toBe("*");
    expect(ignore).not.toMatch(/^!.*fixtures/m);
  });
});

describe("repo hygiene", () => {
  it("the real .mark fixture is gitignored and not copied anywhere under workers/", () => {
    const gi = fs.readFileSync(path.join(repo, ".gitignore"), "utf8");
    expect(gi).toMatch(/^host\/tests\/fixtures\/real\/$/m);
    const marks = walk(root).filter((p) => !p.includes("node_modules") && p.endsWith(".mark"));
    expect(marks).toEqual([]);
  });

  it(".dev.vars.example holds placeholders only", () => {
    const ex = read(".dev.vars.example");
    for (const line of ex.split("\n").filter((l) => /=/.test(l) && !l.startsWith("#"))) {
      const v = line.split("=", 2)[1]!.trim();
      expect(v === "" || /REPLACE_ME|placeholder|^http:\/\/127\.0\.0\.1|^[01]$/i.test(v), line).toBe(true);
    }
  });
});

describe("mint script", () => {
  const script = path.join(root, "scripts/mint-token.mjs");

  it("prints only the token on stdout and only its hash in the SQL (dry run)", () => {
    const r = spawnSync(process.execPath, [script, "--name", "unit-agent", "--dry-run"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    const token = r.stdout.trim();
    expect(r.stdout.split("\n").filter(Boolean)).toHaveLength(1);
    expect(token).toMatch(/^ilk_[A-Za-z0-9_-]{43}$/);
    const hash = createHash("sha256").update("inkloop.token.v1:" + token).digest("hex");
    expect(r.stderr).toContain(hash);
    expect(r.stderr).not.toContain(token);
  });

  it("refuses --remote and bad input", () => {
    for (const argv of [["--name", "a", "--remote"], ["--name", "a'; DROP TABLE tokens;--"], ["--name", "a", "--scopes", "admin"], []]) {
      const r = spawnSync(process.execPath, [script, ...argv, "--dry-run"], { encoding: "utf8" });
      expect(r.status, argv.join(" ")).toBe(2);
      expect(r.stdout).toBe("");
    }
  });

  it("inserts the hash into a local D1 (wrangler --local, temp dir)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "inkloop-d1-"));
    const wrangler = path.join(root, "node_modules/.bin/wrangler");
    const cfg = path.join(root, "apps/api/wrangler.toml");
    const envv = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
    try {
      const m = spawnSync(wrangler, ["d1", "migrations", "apply", "inkloop", "--local", "-c", cfg, "--persist-to", tmp], { encoding: "utf8", env: envv });
      expect(m.status, m.stderr).toBe(0);
      const r = spawnSync(process.execPath, [script, "--name", "local-agent", "--persist-to", tmp], { encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      const token = r.stdout.trim();
      const q = spawnSync(
        wrangler,
        ["d1", "execute", "inkloop", "--local", "-c", cfg, "--persist-to", tmp, "--json", "--command", "SELECT name, token_hash, scopes FROM tokens"],
        { encoding: "utf8", env: envv },
      );
      expect(q.status, q.stderr).toBe(0);
      const rows = JSON.parse(q.stdout)[0].results;
      expect(rows).toEqual([
        { name: "local-agent", token_hash: createHash("sha256").update("inkloop.token.v1:" + token).digest("hex"), scopes: "submit read:own" },
      ]);
      expect(q.stdout).not.toContain(token);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
