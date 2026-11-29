# Write /workspace/inkloop/README.md (root README only)

You are Claude Opus. Write **only** `/workspace/inkloop/README.md`. Do not edit other files, do not deploy, do not commit, do not print or invent secrets.

This README will be the front page of a **private** GitHub repo (`nichochar/inkloop`). It must explain usage to someone (including Nicholas, or another agent) who clones it. No time, effort, or schedule estimates.

**Verify every command against the live CLI** before writing it. From `/workspace/inkloop/host`, run `uv run inkloop --help` and the `--help` of `push`, `watch`, `auth`, `deliver`, `render`, and `serve`. Cross-check paths and env vars against `inkloop/config.py`, `inkloop/cli.py`, and `host/docs/dropbox-credentials.md`. If help text and docs disagree, trust the CLI and the code.

## What to cover

1. **What inkloop is** and the **round-trip flow**, in plain language: an agent (or Nicholas) typesets a markdown plan to a 3:4 e-ink PDF; it lands in Dropbox `/Supernote/Document/Plans/`; Nicholas annotates on the Supernote Manta; ink lives in a sidecar `<name>.pdf.mark` (the PDF is not modified); after he syncs, a watcher builds a review (annotated PDF, page/crop images, `summary.md`, `manifest.json`) into an outbox the agent can use. Keep this short. Link to `docs/spec-core-idea-and-requirements.md` for the full product spec and `docs/proposed-solution.md` for the proposed Cloudflare design (do not paste those docs).

2. **Repo layout**, one short section:
   - `host/` — the live Python CLI and pipeline (`inkloop`)
   - `workers/` — Cloudflare Workers (api / sync / render), built and tested locally, **not deployed**
   - `docs/` — product spec and proposed solution
   - `briefs/` — design and implementation briefs
   - `schemas/` — review bundle schema
   - `deploy/` — host service unit (box watcher)
   Also mention `PLAN.md` if useful, but don't make it the primary doc.

3. **How to use the live host pipeline today** (this is the main usage section). Be accurate:
   - Prerequisites: Python 3.12+, `uv`, `pandoc`, and `typst` on PATH.
   - Install: `cd host && uv sync`
   - Config path: `~/.config/inkloop/config.toml` (override: `--config` or `INKLOOP_CONFIG`). Data dir: `~/inkloop` (`INKLOOP_HOME`) — `state.sqlite`, `outbox/`, `plans/`, `sources/`.
   - Secrets path only, never values: `~/.config/inkloop/dropbox.secrets` (mode 0600, written by `inkloop auth`). Keys in that file are `DROPBOX_APP_KEY` and `DROPBOX_REFRESH_TOKEN`. **Never commit secrets. Never print them.**
   - `inkloop auth` / `--dry-run` / `--force`. PKCE, paste-the-code, no app secret, empty redirect URI. For a **second** Dropbox app (Cloudflare), use `--app-key <key> --secrets-file ~/.config/inkloop/dropbox-cloud.secrets` so the box token is not overwritten. Never `--force` the default file with a different app's key.
   - Set `transport = "dropbox"` in config to use Dropbox; `upload_outbox = true` is required if you want the outbox uploaded to Dropbox.
   - `inkloop push plan.md` and `inkloop push plan.md --upload` (upload requires credentials; goes to `/Supernote/Document/Plans/`, add-only, no overwrite).
   - `inkloop watch` (90s debounce default), `inkloop watch --once` (one iteration, processes pending marks immediately — note that `-v` must precede the subcommand: `inkloop -v watch --once`). `--local-root` for a local folder instead of Dropbox.
   - `inkloop render` and `inkloop deliver <review_dir>`.
   - Outbox layout: local `~/inkloop/outbox/<doc_id>/<review_id>/` (annotated.pdf, summary.md / marks.md, manifest.json, pages/, crops/). Dropbox mirror when enabled: `/Inkloop/outbox/<doc_id>/<review_id>/`.
   - Webhook env vars (optional; paths/names only): `webhook_url` or `INKLOOP_WEBHOOK_URL` (env wins); `INKLOOP_WEBHOOK_SECRET` or `webhook_secret_file`. Signature `X-Inkloop-Signature: sha256=…`, `Idempotency-Key: <review_id>`. No URL means outbox-only.
   - Dropbox path allowlist, enforced in code: `/Supernote` and `/Inkloop` only. New PDFs only under `/Supernote/Document/Plans/`. The host never writes, moves, or deletes `.mark` files. The account root is never listed.
   - Daily-use note already in host/README: close the PDF on the Manta before tapping sync.
   - Point to `host/docs/dropbox-credentials.md` for the App Console checklist (Full Dropbox, development app, three scopes, Allow public clients). Do not paste any real app key. If you mention the key at all, use a placeholder like `<APP_KEY>`.

4. **Cloudflare workers status.** Built and tested locally (wrangler/miniflare, golden tests against a gitignored real `.mark` fixture). **Not deployed.** Shadow mode is the default (`INKLOOP_SHADOW=1`): typeset/render into D1/R2, do not write under `/Supernote`. Point to `workers/README.md` for local test commands and to `workers/skill/SKILL.md` for the curl-only agent skill. Do not instruct anyone to `wrangler deploy` or `wrangler login`.

5. **How to run tests:**
   - Host: `cd host && uv run pytest`
   - Workers: `cd workers && npm install && npm test` and `npm run typecheck`; `npm run test:integration` starts `inkloop serve` and runs sync tests against it (uses the gitignored real fixture if present).
   - The real handwriting fixture `host/tests/fixtures/real/` and local `reviews/` are gitignored and must never be committed.

6. **Security one-liner:** this repo is intended to be private; still, never commit `*.secrets`, `.dev.vars`, `.env`, tokens, or handwriting fixtures.

Keep it tight, accurate, and scannable (short sections, commands in fenced blocks). No time estimates. No secret values. Write the file now.
