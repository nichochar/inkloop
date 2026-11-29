# inkloop: build the Cloudflare workers locally (NO DEPLOY)

You are Claude Opus. Implement the box-free design in `/workspace/inkloop/briefs/agent-mechanism-design.md`. **Do not deploy** to Cloudflare. Do not create Cloudflare or Dropbox apps or accounts. Do not touch DNS. Do not print, invent, or write live secrets (no refresh tokens, no API tokens, no webhook secrets that look real). Do not use `ANTHROPIC_API_KEY`.

This box has **Node 24, npm, uv, typst, pandoc, Python 3.13**. **Docker is not available** — still write a complete Dockerfile and wrangler Container config, and test `/typeset` and `/render` by running the Python HTTP server locally. If you try to install Docker and it is not feasible without a long privileged install, skip it and document that. Install wrangler as a dev dependency (it is not global).

## Hard rules (must hold in code and configs)

- Cap Container **max instances low** (1, or 2 at most) and set **sleepAfter short** (e.g. 30s–2m). Look up the current wrangler.toml field names from docs; do not invent them.
- Cloudflare / Dropbox credentials, if any example files exist, go only in gitignored `.dev.vars.example` placeholders — never real values. Never write `~/.config/inkloop/` secrets.
- Do not touch DNS or add `inkloop.nicholascharriere.com` to any live zone. wrangler `workers_dev` / local routes only.
- Dropbox allowlist `/Supernote` and `/Inkloop` is enforced in **inkloop-sync** code (port the rules from `host/inkloop/dropbox_io.py`: NFC, case-insensitive, no `..`, never list `/`). Writes: new PDFs only to `/Supernote/Document/Plans/` with add/no-overwrite; also `/Inkloop/sources/` and `/Inkloop/outbox/`. Nothing else under `/Supernote` is written, moved, or deleted.
- The Dropbox token is referenced **only** in `inkloop-sync` (env/secret binding). `inkloop-api` and `inkloop-render` must not declare or log `DROPBOX_*` secrets.
- Do not copy `/workspace/inkloop/host/tests/fixtures/real/*.mark` into a tracked path. Tests may *read* that gitignored fixture in place. Keep it gitignored.

## Layout

Create `/workspace/inkloop/workers/` as a small monorepo (npm workspaces or three packages with a root package.json). Suggested:

```
workers/
  README.md                 # local dev, test, and "do not deploy yet"
  package.json
  .gitignore
  .dev.vars.example
  skill/SKILL.md            # curl-only agent skill (v1)
  packages/shared/          # allowlist types, token hashing helpers if useful
  apps/api/                 # inkloop-api  (public Worker)
  apps/sync/                # inkloop-sync (private Worker + Durable Object)
  apps/render/              # Container: Dockerfile + wrangler container config
                            #   + Python HTTP entrypoint (can live here or in host/)
  schema/d1/                # SQL migrations
  tests/                    # worker tests (vitest + wrangler/miniflare)
```

Each app has its own `wrangler.toml` with **placeholder** account/database IDs clearly marked `REPLACE_ME` or omitted if wrangler allows local-only. Compatibility date current. Service bindings: api → sync (rpc). sync → render (container or local service). D1 `inkloop` bound to api and sync. R2 `inkloop-artifacts` bound to api and sync. Cron on sync: `*/10 * * * *`. Document that production custom domain is later and not configured now.

## inkloop-api

Public routes from the design:

- `POST /v1/tickets` Bearer agent token, scope submit. Body `{title, markdown, source?}`. 201 `{ticket_id, status:"queued", poll_url}`.
- `GET /v1/tickets/{id}` and `GET /v1/tickets/{id}/review` (own tickets only).
- `GET /v1/files/{signed}` short-lived signed R2-style links (HMAC, expiry) — can be implemented over a local/R2 binding.
- `GET|POST /dropbox/webhook` — GET echoes `challenge` as `text/plain` with nosniff. POST verifies `X-Dropbox-Signature` (HMAC-SHA256 of raw body with `DROPBOX_APP_SECRET` — but **api must NOT hold the Dropbox app secret or refresh token**). Design said the webhook lands on api and api calls `SYNC.poke(raw_body, sig)`. So **signature verification happens on sync**, and api just forwards the raw body + signature header. Follow that: api does not get `DROPBOX_APP_SECRET`.
- Per-agent tokens: stored **hashed** in D1 (`tokens`, `tickets`, `reviews`). Scopes `submit` and `read:own`. Limits from the design (markdown ≤ 512 KB; strip remote images/includes reasonably; 20 submits/token/day; 10 open tickets/token; rate limit).
- A **local mint script** (`workers/scripts/mint-token.mjs` or similar) that generates a token, prints it once to stdout (tests capture it), and inserts the hash into local D1. In tests only. Add a comment: production mint is run by Nicholas later.
- After a successful submit, call `SYNC.submit(ticket_id)` via service binding (in tests, a stub/mock is fine if the integration test covers the DO separately).

## inkloop-sync

- **No public route** in wrangler (no workers.dev if possible; document that production has no public URL).
- RPC: `submit(ticket_id)`, `poke(raw_body, signature)`.
- Durable Object owns: Dropbox cursor, 90s debounce, `seen` hashes, job leases so two webhooks don't double-process the same `.mark`.
- Dropbox client in TS: refresh token + PKCE-style refresh (`grant_type=refresh_token`, `client_id`, no app secret unless present). Methods: get_latest_cursor, list_folder/continue, download, upload (create parent folders, allowlist first), webhook signature verify.
- **Inject a fake Dropbox client in tests** (in-memory folder tree). Never call real Dropbox.
- **Shadow mode** (config/env `INKLOOP_SHADOW=1` default for local): process and write to D1/R2/outbox layout, but **do not upload to `/Supernote`**. Required for the one-week shadow run later; default on until cutover.
- Cron handler: full scan safety net.
- After debounce, call render `/typeset` or `/render` (in unit tests, stub; in an integration test, hit the local Python server if running).
- Port allowlist tests from `host/tests/test_dropbox_io.py` as much as is practical.

## inkloop-render (Container wrapping the existing Python package)

- Add a small HTTP entrypoint to the **existing** `host` package, e.g. `inkloop serve --port 8080`, with:
  - `POST /typeset` JSON `{markdown, title, doc_id, revision}` → `application/pdf`
  - `POST /render` multipart `{pdf, mark, source.md?, meta}` → `application/x-tar` or a zip of the review dir (annotated.pdf, summary.md, manifest.json, crops/, pages/, …)
- Dockerfile in `workers/apps/render/` (or `host/Dockerfile`) based on Python 3.12, uv, typst, pandoc, fonts (DejaVu is fine as fallback if Literata isn't easily licensed-bundled; do not commit non-redistributable fonts). Copy the `host` package. Expose the serve port. **No secrets in the image.**
- wrangler container config: max instances 1 (or 2), short sleepAfter.
- Golden tests (run locally against the host package / `inkloop serve`, not requiring Docker):
  - typeset of `host/examples/inkloop-sample-plan.md` (or a tiny fixture md) produces a PDF of 460.8 × 614.4 pt.
  - if `host/tests/fixtures/real/inkloop-sample-plan.pdf.mark` exists, `/render` (or `build_review`) produces the expected pairings (circle on `.mark`, bracket, underline `manual sync`, circle `default 90 s`, circle `state.sqlite`, three table-row notes) and a `summary.md` that references pair crops. Skip cleanly if the gitignored fixture is absent.
- Do not rewrite supernotelib or the typst template.

## Tests to run yourself

```
cd /workspace/inkloop/workers && npm test
# and/or
cd /workspace/inkloop/host && uv run pytest
# plus any new host tests for `inkloop serve`
```

Worker tests should use vitest + wrangler/miniflare (or `@cloudflare/vitest-pool-workers`). Cover: webhook challenge, hashed tokens, ticket submit/get without Dropbox, allowlist rejects `/Photos`, debounce/dedupe in the DO with a fake clock if possible, shadow mode does not upload to `/Supernote`.

## Docs

- `workers/README.md`: how to `npm test`, `wrangler dev` locally, `inkloop serve`, and a one-liner that **we are not deploying**. Point at the design doc. List placeholders (account id, D1 id, secrets) for later.
- `workers/skill/SKILL.md`: curl-only skill from the design (submit, check, retrieve; never wait hours; never print the token; `INKLOOP_API_URL` + `INKLOOP_API_TOKEN`).
- Root `/workspace/inkloop/.gitignore` if you init or assume a repo: ignore `node_modules`, `.wrangler`, `.dev.vars`, `.venv`, `*.secrets`, `.env`, `host/tests/fixtures/real/`, `logs/`, `reviews/` maybe leave tracked? Prefer ignoring local outbox/logs; do not ignore `workers/` source.

If `/workspace/inkloop` is not a git repo, you may create `.gitignore` but **do not `git init` or commit** — the orchestrator will do that after review.

Do not run `wrangler deploy` or `wrangler login`. Local `wrangler dev` / test only.

When done, leave `workers/IMPLEMENTATION-NOTES.md` listing what was built, exact test commands and results, and anything unverified (Docker absent, wrangler field names, etc.).
