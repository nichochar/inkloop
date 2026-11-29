# inkloop workers: implementation notes (2026-11-29)

Built locally from [`../briefs/agent-mechanism-design.md`](../briefs/agent-mechanism-design.md)
and the brief `../briefs/build-workers-local.md`. **Nothing was deployed.** No `wrangler deploy`,
`wrangler login`, `secret put`, `d1 create`, or `--remote`. No Cloudflare or Dropbox apps or accounts
were created, DNS was not touched, and there are no real secrets anywhere (test values are named
`test-…-placeholder`). `ANTHROPIC_API_KEY` was not used. The repo was not `git init`'d and nothing
was committed.

## What was built

### `workers/` (npm workspaces)

- **`packages/shared`**: the path allowlist and write policy (a port of `host/inkloop/dropbox_io.py`:
  NFC, case-insensitive, no `.`/`..`, no whitespace-padded segments, never `/`), WebCrypto helpers
  (token generation and hashing, Dropbox webhook HMAC verification, constant-time compare), a
  USTAR reader/writer, plan naming (a port of `default_pdf_name`, `slugify`, `parse_pdf_name`), and
  the `SyncRpc` interface.
- **`apps/api` (`inkloop-api`)**: `POST /v1/tickets`, `GET /v1/tickets/{id}`,
  `GET /v1/tickets/{id}/review` (own tickets only; another token's ticket returns 404),
  `GET /v1/files/{signed}` (HMAC + expiry, 24 h by default, 7 d max, only the `reviews/` and
  `plans/` prefixes), and `GET|POST /dropbox/webhook` (the challenge is echoed as `text/plain` +
  `nosniff`; a POST forwards the raw body + `X-Dropbox-Signature` to `SYNC.poke` and returns 200
  immediately). Tokens are SHA-256 hashed in D1 with scopes `submit` / `read:own`. Limits:
  markdown ≤ 512 KB, 20 submits/token/24 h, 10 open tickets/token, 60 req/min/token,
  120 req/min/IP, 60 webhook POSTs/min/IP (fixed-window counters in D1). The markdown sanitizer
  strips images, loading HTML, pandoc raw blocks, includes, and control chars. **No Dropbox
  binding of any kind.**
- **`apps/sync` (`inkloop-sync`)**: a `WorkerEntrypoint` with RPC `submit(ticket_id)` and
  `poke(raw_body, sig)`, a `scheduled()` handler (cron `*/10 * * * *`), and a 404 `fetch`.
  `workers_dev = false`, `preview_urls = false`, no routes.
  - `SyncCoordinator` Durable Object (SQLite): the cursor (stored with its scope, so the allowlist
    is re-checked on every use), the `dirty`/`full_scan` flags, `pending` (90 s debounce from the
    *last* change), `seen` (path → rev, sha256), `jobs` (mark_key = `doc_id|path, sha256(mark),
    request` with a 10-min lease and 3 attempts), and `ticket_queue` (backoff 60 s × attempts,
    3 attempts, then `failed`). All Dropbox and render work happens in `alarm()`. Pokes only set
    `dirty` and arm an alarm 3 s out, so bursts collapse. A cursor `reset` gets a new cursor and
    a full scan.
  - `DropboxClient` (fetch-based): refresh-token grant with `client_id` and no secret (PKCE);
    the access token is cached in memory and re-refreshed once on 401. It implements
    `get_latest_cursor`, `list_folder` / `continue`, `download`, `create_folder_v2` (only inside
    `/Inkloop`), and `upload` (`mode: add`, `strict_conflict`, parents created first; the write
    policy is checked before any network use). The `Dropbox-API-Arg` header is ASCII-escaped.
    The client never echoes token-endpoint bodies.
  - **Shadow mode** (`INKLOOP_SHADOW`, default `"1"` in `wrangler.toml` and in code when unset).
    Tickets are typeset into R2 `plans/<doc_id>.pdf` and the ticket status becomes `typeset`.
    Reviews are written to R2 `reviews/<review_id>/…` and D1 `reviews` (`shadow = 1`).
    **Nothing is uploaded to Dropbox** unless `INKLOOP_SHADOW_OUTBOX="1"`, and even then the write
    policy refuses all of `/Supernote` in shadow mode. Live mode (`"0"`) uploads
    `Plans/<date>--<slug>--<doc_id>.pdf`, `/Inkloop/sources/<doc_id>.md`, and
    `/Inkloop/outbox/<doc_id>/<review_id>/…`.
  - Render client: the `RENDER` service binding, or `RENDER_URL` (local `inkloop serve`) when set.
- **`apps/render` (`inkloop-render`)**: a Worker plus a `RenderContainer extends Container` with
  `defaultPort = 8080`, `sleepAfter = "90s"`, and `enableInternet = false`. It routes only
  `POST /typeset`, `POST /render`, and `GET /healthz` to a single named instance. `wrangler.toml`
  has `[[containers]] max_instances = 1`, `instance_type = "basic"`,
  `image = "./Dockerfile"`, and `image_build_context = "../../.."`, with
  `workers_dev = false` and `preview_urls = false`.
- **`apps/render/Dockerfile`**: `python:3.12-slim-bookworm` + uv 0.13.9, plus pandoc 3.1.11.1 and
  typst 0.15.1 (both pinned with sha256 checksums I computed from the release downloads today),
  DejaVu fonts, and Literata (SIL OFL, fetched from google/fonts at a pinned commit and checksum;
  it is not committed). It runs as a non-root user with `CMD inkloop serve --host 0.0.0.0 --port 8080`.
  There are no secrets. The repo-root `.dockerignore` (plus `Dockerfile.dockerignore`) is an
  allow-list: only `host/{pyproject.toml,uv.lock,README.md,inkloop/,templates/}`.
- **`schema/d1/0001_init.sql`**: tables `tokens`, `tickets`, `reviews`, and `rate_limits`.
- **`scripts/mint-token.mjs`**: a local-only mint. The token goes to stdout once; only its hash goes into
  local D1 via `wrangler d1 execute --local`. It refuses `--remote` and validates every input.
  The code comment notes that the production mint is run by Nicholas later.
- **`scripts/integration.mjs`**: starts `uv run inkloop serve`, then runs the sync tests against it.
- **`skill/SKILL.md`**: the curl-only agent skill (submit / check once / retrieve and look at the
  crops / revise). It says never wait in a loop and never print the token, and uses
  `INKLOOP_API_URL` + `INKLOOP_API_TOKEN`.
- `README.md`, `.dev.vars.example` (placeholders only), `.gitignore`, `tsconfig.json`.

### `host/` (the existing package, additive only)

- **`inkloop/serve.py`** + `inkloop serve [--host 127.0.0.1] [--port 8080]` in `cli.py`.
  `POST /typeset` (JSON → `application/pdf`, with headers `X-Inkloop-Doc-Id`, `-Pages`, `-Pdf-Name`)
  and `POST /render` (multipart `pdf`, `mark`, `source.md?`, `meta` → `application/x-tar` of the
  review dir, or `200 {"status":"no_marks"}`; an unparseable mark returns 422). It uses the stdlib
  only (`http.server`, `email` multipart parser, `tarfile`), so there are no new dependencies. One job runs at a time,
  bodies are capped (1 MiB typeset, 64 MiB render), and it never reads `~/.config/inkloop`.
  It calls the existing `typeset.typeset` and `outbox.build_review` unchanged. supernotelib and
  `plan.typ` are untouched.
- **`tests/test_serve.py`**: 16 tests, including the golden sample-plan page size and the real-ink
  pairs over HTTP.
- `README.md`: two lines about `inkloop serve`.

### Repo root

- **`/workspace/inkloop/.gitignore`** (new): secrets (`.env*`, `*.secrets`, `.dev.vars`),
  `node_modules/`, `.wrangler/`, `.venv/`, Python caches, `*.sqlite`, `logs/`,
  `host/tests/fixtures/real/`, and **`reviews/`**. I chose to ignore `reviews/` because those
  dirs are renders of real handwriting; un-ignore it if you want them tracked. `workers/` source
  is not ignored.
- **`/workspace/inkloop/.dockerignore`** (new): the allow-list for the render image build context.

## Test commands and results (run on this box, 2026-11-29)

| Command | Result |
|---|---|
| `cd workers && npm test` | **116 passed, 2 skipped** (6 files: unit 84, api 20, sync 12 + 2 integration skipped) |
| `cd workers && npm run test:integration` | **14 passed**. The sync DO typesets through the real `inkloop serve` and renders the real `.mark` fixture into D1 + R2 (8 anchored marks: circle, bracket, underline, circle, circle, 3 margin notes; every pair crop referenced in `summary.md` and present in R2) |
| `cd workers && npm run typecheck` | clean (`tsc --noEmit`, strict) |
| `cd host && uv run pytest` | **156 passed** (140 before + 16 new in `test_serve.py`) |
| `wrangler dev` smoke (api + sync, local D1/R2/DO, `RENDER_URL` → `inkloop serve`) | challenge echo OK (`text/plain`, `nosniff`); minted a token into local D1; `POST /v1/tickets` → 201; the ticket became `typeset` with `doc_id` and `pdf_name` within a second; webhook POST → `ok`; sync logged `dropbox credentials not configured; skipping pull`. I removed the temp `.dev.vars` and state afterwards |
| Dockerfile Python steps, simulated | `uv sync --frozen --no-dev [--no-install-project]` on CPython 3.12.16 using only the allow-listed files: OK; `inkloop --version`, template path resolves, `supernotelib`/`pymupdf`/`scipy` import |

What the tests cover, by the brief's list:

- **Webhook challenge**: `tests/api/api.test.ts` (through the Worker's real `fetch`).
- **Hashed tokens**: the api tests check that only the hash is in D1. `config-invariants.test.ts` mints into a real local D1 with wrangler and checks the stored hash.
- **Ticket submit/get without Dropbox**: api tests with a recording `SYNC` fake. Also covered: limits (413, open-ticket and daily caps, IP rate limit with `retry-after`), scopes and revocation, and signed links (valid, expired, tampered).
- **Allowlist rejects `/Photos`**: `tests/unit/allowlist.test.ts` and `dropbox-client.test.ts` (no network call happens); the sync tests also check that nothing outside `/Supernote/Document` is listed.
- **Debounce and dedupe with a fake clock**: `tests/sync/coordinator.test.ts` (the 90 s quiet period counts from the last change; identical bytes are not re-rendered; an expired lease is retried exactly once; burst pokes produce one alarm; a cursor reset triggers a full scan).
- **Shadow mode doesn't upload to `/Supernote`**: sync tests (zero uploads and zero folder creates in shadow; in live mode the *only* `/Supernote` write is the new Plans PDF, with `mode: add`); unit tests for the write policy.
- Port of `host/tests/test_dropbox_io.py`: parents get created, existing folders count as success, uploads never overwrite, a file in the way of a parent folder raises, outside-allowlist paths raise without calls, and parents above a narrower root are never created.

## Unverified / open items

1. **Docker is absent** (no docker, podman, or buildah, no socket, no root), so installing it wasn't feasible and I skipped it. **The image has never been built.** The pinned URLs and checksums were downloaded and verified on this box, and the uv steps were simulated (above). Not yet run in a real container: `apt-get` on bookworm, `dpkg -i` of the pandoc deb, font discovery by typst inside the image, and the non-root runtime. First thing to do with Docker: `docker build -f workers/apps/render/Dockerfile -t inkloop-render .` from the repo root, then run `host/tests/test_serve.py`-style requests against it and diff its output with local output (design Phase 1).
2. **Container field names** were taken from the installed wrangler 4.169.1 types and the Cloudflare docs: `[[containers]] class_name / image / image_build_context / max_instances / instance_type`. **`sleepAfter` and `enableInternet` are `Container` class properties** (`@cloudflare/containers` 0.3.7), not wrangler fields. The docs now call `[[migrations]]` "legacy" in favor of `exports`; I kept `migrations` + `new_sqlite_classes` because it's still supported and is what the vitest plugin understands. Recheck before the first deploy.
3. `instance_type = "basic"` (1 GiB per the design) hasn't been measured: cold start and peak memory on the real fixture are still unknown.
4. **Whether the Container honors `enableInternet = false`** hasn't been tested (it needs Cloudflare).
5. `compatibility_date = "2026-11-27"`, the newest date the bundled workerd (1.20261127) supports.
6. The **Dropbox client was tested only against the fake.** Real-API details to confirm in the shadow run: the shape of the `reset` error, the summaries for `create_folder_v2` conflicts, and whether `upload` auto-creates `/Supernote/Document/Plans` if it were missing (the code never creates folders under `/Supernote`).
7. `.dev.vars.example` is **tracked** and holds placeholders only. The brief's wording ("gitignored `.dev.vars.example` placeholders") is ambiguous; the real `.dev.vars` files are gitignored at both levels. Add the example to `.gitignore` if you want it untracked.
8. Webhook signatures are verified on sync **only if `DROPBOX_APP_SECRET` is set**. Without it, a poke is accepted, which is harmless by design: one coalesced `list_folder/continue`.
9. `parent_ticket` (revision + 1) is v1.1 and not implemented. The skill tells agents to put it in `source` for now.
10. Rate limits use D1 counters, not Cloudflare's Rate Limiting binding or WAF rules. An edge rate-limit rule on `/dropbox/webhook` is still recommended at deploy time.
11. R2's 30-day lifecycle rule is documented as a later deploy step and isn't configured.
12. GitHub PR workflows (`inkloop-submit.yml` / `inkloop-sweep.yml`) are v1.1 and not included.
