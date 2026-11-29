# inkloop on Cloudflare (workers/)

> **We are not deploying yet.** Nothing here has been deployed, and nothing should be.
> Don't run `wrangler deploy`, `wrangler login`, `wrangler secret put`, `d1 create`,
> or anything with `--remote` until Nicholas says so.

This is the box-free design from
[`../briefs/agent-mechanism-design.md`](../briefs/agent-mechanism-design.md):
three Workers on one account, each with a narrow job.

| Worker | Dir | Reachable from | Holds |
|---|---|---|---|
| `inkloop-api` | `apps/api` | public (`workers_dev` only for now) | `FILE_SIGNING_KEY`. **No Dropbox credential** |
| `inkloop-sync` | `apps/sync` | only `inkloop-api`, via service binding (RPC). `workers_dev = false`, no route | the Dropbox secrets, plus the `SyncCoordinator` Durable Object and the 10-min Cron |
| `inkloop-render` | `apps/render` | only `inkloop-sync` (service binding) | nothing. A Container running `inkloop serve` from `../host` |

Shared code is in `packages/shared` (path allowlist, write policy, crypto, tar,
naming). The D1 schema is in `schema/d1`, and the tests are in `tests/`. The agent
skill is [`skill/SKILL.md`](skill/SKILL.md).

## Test

```sh
cd workers
npm install                 # wrangler, vitest, @cloudflare/vitest-plugin (dev deps)
npm test                    # unit (Node) + api (workerd) + sync (workerd)
npm run typecheck           # tsc --noEmit
npm run test:integration    # starts `inkloop serve` from ../host, runs the sync tests against it
cd ../host && uv run pytest # Python package, incl. tests/test_serve.py
```

- Dropbox is **always** an in-memory fake (`tests/support/fake-dropbox.ts`, injected
  as `fetch`). No test talks to the real Dropbox.
- The api tests use real local D1 and R2 (Miniflare) and a recording fake for `SYNC`.
- The sync tests drive the Durable Object with a fake clock: debounce, dedupe,
  leases, cursor reset, shadow mode, live-mode write paths, and ticket retries.
- `test:integration` adds a real typeset through the Python renderer. If the
  gitignored `host/tests/fixtures/real/*.mark` exists, it also renders the real
  ink end to end. The fixture is read in place (a Miniflare data-blob binding)
  and never copied.

## Local dev (`wrangler dev`, local only)

```sh
cd workers
# Copy the two sections of .dev.vars.example into apps/api/.dev.vars and
# apps/sync/.dev.vars (both gitignored), with any local-only signing key.
npm run db:migrate:local      # D1 schema into .wrangler/state
node scripts/mint-token.mjs --name me > /tmp/inkloop-token   # local D1 only; prints the token once
(cd ../host && uv run inkloop serve --port 8080) &          # the renderer, no Docker needed
npm run dev:api               # wrangler dev, api + sync in one process, local D1/R2/DO
```

Then `INKLOOP_API_URL=http://127.0.0.1:8787` and `INKLOOP_API_TOKEN=$(cat /tmp/inkloop-token)`
work with the curl recipes in `skill/SKILL.md`. With `INKLOOP_SHADOW=1` (the
default), a ticket goes `queued → typeset` and the PDF lands in local R2. Nothing
goes to Dropbox, and with no Dropbox values in `apps/sync/.dev.vars` the pull is
skipped with a log line. Cron doesn't fire under `wrangler dev`.

`inkloop-render` under `wrangler dev` needs Docker, which this build box doesn't
have. Use `RENDER_URL` (above) instead, which wins over the `RENDER` binding.

### The renderer: `inkloop serve`

```sh
cd host
uv run inkloop serve --port 8080      # binds 127.0.0.1 by default; the Container uses --host 0.0.0.0
curl -s localhost:8080/healthz
curl -s -X POST localhost:8080/typeset -H 'content-type: application/json' \
     -d '{"markdown":"# Hi\n\nBody","title":"Hi","doc_id":"a1b2c3","revision":1}' -o plan.pdf
curl -s -X POST localhost:8080/render -F pdf=@plan.pdf -F mark=@plan.pdf.mark \
     -F 'meta={"dropbox_outbox_root":"/Inkloop/outbox"}' -o review.tar
```

The Container image is `apps/render/Dockerfile`. Its build context is the repo
root, filtered by an allow-list `.dockerignore`, so only `host/` sources go in.
It installs Python 3.12, uv, pandoc 3.1.11.1, typst 0.15.1, DejaVu, and Literata
(SIL OFL, fetched at a pinned commit and checksum, never committed). The image
holds no secrets.

## Safety rails (enforced in code and checked by tests)

- **Allowlist** (`packages/shared/src/allowlist.ts`, ported from `host/inkloop/dropbox_io.py`):
  only `/Supernote` and `/Inkloop`. Paths are NFC-normalized and compared
  case-insensitively, `..` is rejected, and `/` is never allowed, so nothing can list the root.
- **Write policy:** new PDFs only, directly in `/Supernote/Document/Plans/`, uploaded with `mode: add`
  and `strict_conflict`, so nothing is ever overwritten. The only other writes go to
  `/Inkloop/sources/` and `/Inkloop/outbox/`. There is no move, delete, or copy code.
  Folders are only ever created inside `/Inkloop`.
- **Shadow mode** (`INKLOOP_SHADOW`, default `"1"`): never writes under `/Supernote`.
  By default it writes nothing to Dropbox at all (`INKLOOP_SHADOW_OUTBOX="1"`
  mirrors reviews to `/Inkloop/outbox` during shadow). Flip it to `"0"` only at cutover.
- **Dropbox secrets only on `inkloop-sync`.** `api` and `render` have no `DROPBOX_*`
  bindings, and a test greps their configs and sources to keep it that way.
- **Container:** `max_instances = 1`, `sleepAfter = "90s"`, `enableInternet = false`.
- **Agent tokens** are stored as a SHA-256 hash in D1, with scopes `submit` and `read:own`. The limits are
  markdown ≤ 512 KB, 20 submits per token per day, 10 open tickets per token, and per-token and
  per-IP rate limits.

## Placeholders to fill in later (by Nicholas, not now)

| What | Where | How (later) |
|---|---|---|
| Cloudflare account id | `account_id` (commented) in each `wrangler.toml`, or `CLOUDFLARE_ACCOUNT_ID` | dashboard |
| D1 database id | `database_id = "REPLACE_ME"` in `apps/api` + `apps/sync` | `wrangler d1 create inkloop` |
| R2 bucket | `inkloop-artifacts` | `wrangler r2 bucket create inkloop-artifacts` + a 30-day lifecycle rule |
| `FILE_SIGNING_KEY` | api secret | `wrangler secret put FILE_SIGNING_KEY` |
| `DROPBOX_APP_KEY`, `DROPBOX_REFRESH_TOKEN`, `DROPBOX_APP_SECRET` | **sync secrets only** | new `inkloop-cloud` Dropbox app + PKCE once, then `wrangler secret put` under Nicholas's login |
| Production agent tokens | D1 `tokens` | Nicholas runs the production mint later (`scripts/mint-token.mjs` refuses `--remote`) |
| Custom domain `inkloop.nicholascharriere.com` | dashboard, on `inkloop-api` only | **not configured here**; no routes or zones in any config |
| Dropbox webhook URL | Dropbox app console | `https://<api host>/dropbox/webhook`, after the api is live |

See [`IMPLEMENTATION-NOTES.md`](IMPLEMENTATION-NOTES.md) for what was built, the test
results, and what is still unverified.
