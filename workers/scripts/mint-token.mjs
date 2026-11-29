#!/usr/bin/env node
// Mint an inkloop agent token into the LOCAL D1 database (wrangler --local).
//
//   node scripts/mint-token.mjs --name my-agent [--scopes "submit read:own"] [--days 90]
//                               [--persist-to .wrangler/state] [--dry-run]
//
// Prints the token ONCE on stdout (and nothing else on stdout); everything
// else goes to stderr. Only SHA-256("inkloop.token.v1:" + token) is stored —
// the same hash as packages/shared/src/crypto.ts hashAgentToken().
//
// LOCAL/TEST ONLY. This script refuses --remote. The production mint is run by
// Nicholas later, under his own Cloudflare login; agents never mint
// production tokens.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

function die(msg) {
  process.stderr.write(`mint-token: ${msg}\n`);
  process.exit(2);
}

const args = process.argv.slice(2);
if (args.some((a) => a === "--remote" || a.startsWith("--remote="))) {
  die("refusing --remote: production tokens are minted by Nicholas later, not by this script");
}
const opt = { name: null, scopes: "submit read:own", days: 90, persistTo: path.join(root, ".wrangler/state"), dryRun: false };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const next = () => (i + 1 < args.length ? args[++i] : die(`${a} needs a value`));
  if (a === "--name") opt.name = next();
  else if (a === "--scopes") opt.scopes = next();
  else if (a === "--days") opt.days = Number(next());
  else if (a === "--persist-to") opt.persistTo = path.resolve(next());
  else if (a === "--dry-run") opt.dryRun = true;
  else die(`unknown argument ${a}`);
}
if (!opt.name || !/^[A-Za-z0-9 ._:/-]{1,64}$/.test(opt.name)) die("--name is required ([A-Za-z0-9 ._:/-], <= 64 chars)");
const scopes = opt.scopes.split(/\s+/).filter(Boolean);
if (!scopes.length || scopes.some((s) => s !== "submit" && s !== "read:own")) die("--scopes must be from: submit read:own");
if (!Number.isInteger(opt.days) || opt.days < 1 || opt.days > 365) die("--days must be 1..365");

const token = "ilk_" + randomBytes(32).toString("base64url");
const hash = createHash("sha256").update("inkloop.token.v1:" + token).digest("hex");
const id = "tok_" + randomBytes(6).toString("hex");
const now = Date.now();
const expires = now + opt.days * 86400_000;
// All values are validated above (name charset, hex, integers): safe to inline.
const sql =
  `INSERT INTO tokens (id, name, token_hash, scopes, created_at, expires_at) ` +
  `VALUES ('${id}', '${opt.name}', '${hash}', '${scopes.join(" ")}', ${now}, ${expires});`;

if (opt.dryRun) {
  process.stderr.write(`[dry-run] would run against local D1:\n${sql}\n`);
} else {
  const wrangler = path.join(root, "node_modules/.bin/wrangler");
  const r = spawnSync(
    wrangler,
    ["d1", "execute", "inkloop", "--local", "-c", path.join(root, "apps/api/wrangler.toml"), "--persist-to", opt.persistTo, "--command", sql],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } },
  );
  if (r.status !== 0) die(`wrangler d1 execute failed:\n${r.stderr || r.stdout}`);
  process.stderr.write(`minted ${id} (${opt.name}, scopes "${scopes.join(" ")}", expires ${new Date(expires).toISOString()}) into local D1 at ${opt.persistTo}\n`);
}
process.stderr.write("the token is printed once below; store it as INKLOOP_API_TOKEN and never echo it\n");
process.stdout.write(token + "\n");
