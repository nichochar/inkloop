#!/usr/bin/env node
// Integration run: start the real renderer (`inkloop serve`, the same code the
// Container runs) on localhost, then run the sync tests against it. Dropbox
// stays the in-memory fake. Needs uv, pandoc and typst; no Docker.
//
//   npm run test:integration
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const host = path.resolve(root, "../host");
const port = Number(process.env.INKLOOP_SERVE_PORT ?? 8765);
const url = `http://127.0.0.1:${port}`;

const server = spawn("uv", ["run", "--project", host, "inkloop", "serve", "--host", "127.0.0.1", "--port", String(port)], {
  cwd: host,
  stdio: ["ignore", "inherit", "inherit"],
});
const stop = () => server.kill("SIGTERM");
process.on("exit", stop);

let ok = false;
for (let i = 0; i < 120 && !ok; i++) {
  await new Promise((r) => setTimeout(r, 500));
  try {
    ok = (await fetch(`${url}/healthz`)).ok;
  } catch {
    /* not up yet */
  }
}
if (!ok) {
  console.error(`inkloop serve did not come up on ${url}`);
  process.exit(1);
}
console.error(`inkloop serve is up on ${url}; running sync tests against it`);
const r = spawnSync(path.join(root, "node_modules/.bin/vitest"), ["run", "--project", "sync"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, INKLOOP_RENDER_URL: url },
});
stop();
process.exit(r.status ?? 1);
