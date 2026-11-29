# inkloop

Round-trip AI plans through a Supernote Manta. You write a plan, annotate it by hand on e-ink, and get the ink back as a review an agent can act on.

## How it works

1. An agent (or Nicholas) typesets a markdown plan into a 3:4 e-ink PDF (`inkloop push`).
2. The PDF is uploaded to Dropbox `/Supernote/Document/Plans/` and syncs to the Manta.
3. Nicholas annotates it on the Manta. The ink is stored in a sidecar file, `<name>.pdf.mark`. The PDF itself is not modified.
4. After he syncs, the watcher (`inkloop watch`) sees the changed `.mark` and writes a review to the outbox: an annotated PDF, page and crop images, `summary.md`, and `manifest.json`.
5. The agent reads the review from the outbox, or gets it from an optional webhook.

Full product spec: [`docs/spec-core-idea-and-requirements.md`](docs/spec-core-idea-and-requirements.md).
Proposed Cloudflare design: [`docs/proposed-solution.md`](docs/proposed-solution.md).

## Repo layout

| Path | What |
|---|---|
| `host/` | The live Python CLI and pipeline (`inkloop`) |
| `workers/` | Cloudflare Workers (api / sync / render). Built and tested locally, **not deployed** |
| `docs/` | Product spec and proposed solution |
| `briefs/` | Design and implementation briefs |
| `schemas/` | Review bundle schema (`review.v1.json`) |
| `deploy/` | systemd user unit for the box watcher (`inkloop.service`) |
| `PLAN.md` | Original build plan and design notes (background reading) |

## Using the host pipeline

### Prerequisites

Python 3.12+, [`uv`](https://docs.astral.sh/uv/), `pandoc`, and `typst`, all on `PATH`.

```sh
cd host
uv sync
uv run inkloop --help
```

Every command below runs from `host/` as `uv run inkloop ...`. Global flags go **before** the subcommand: `inkloop [--config PATH] [-v] <command> ...`.

### Config and data

| What | Default | Override |
|---|---|---|
| Config (TOML, every key optional) | `~/.config/inkloop/config.toml` | `--config PATH` or `INKLOOP_CONFIG` |
| Data dir | `~/inkloop` | `INKLOOP_HOME` |

The data dir holds `state.sqlite`, `outbox/`, `plans/` (pushed PDFs), and `sources/` (copies of the plan markdown).

The config file never holds secrets. To use Dropbox instead of a local folder:

```toml
# ~/.config/inkloop/config.toml
transport = "dropbox"
upload_outbox = true      # optional: also mirror reviews to /Inkloop/outbox in Dropbox
```

### Dropbox credentials

`inkloop auth` uses OAuth PKCE with paste-the-code. There is no app secret, and the app's redirect URI stays empty. It writes `~/.config/inkloop/dropbox.secrets` (mode 0600), which contains `DROPBOX_APP_KEY` and `DROPBOX_REFRESH_TOKEN`. **Never print this file and never commit it.**

```sh
uv run inkloop auth --dry-run   # print the App Console checklist and an example URL; writes nothing
uv run inkloop auth             # print URL, open it in any browser, paste the code back
uv run inkloop auth --force     # replace existing credentials (same app only)
```

For the App Console setup (Full Dropbox, development app, the three `files.*` scopes, **Allow public clients**), see [`host/docs/dropbox-credentials.md`](host/docs/dropbox-credentials.md).

To mint a token for a **second** Dropbox app (for example the Cloudflare one) without touching the box token:

```sh
uv run inkloop auth --app-key <APP_KEY> --secrets-file ~/.config/inkloop/dropbox-cloud.secrets
```

Never run `--force` against the default `dropbox.secrets` with a different app's key. That overwrites the box's live token.

### Push a plan

```sh
uv run inkloop push plan.md            # typeset to ~/inkloop/plans/<date>--<slug>--<id>.pdf
uv run inkloop push plan.md --upload   # also upload to /Supernote/Document/Plans/
```

`--upload` requires credentials. The upload is add-only: it never overwrites an existing file. Other options: `--out`, `--title`, `--doc-id`, `--revision`.

### Watch for ink

```sh
uv run inkloop watch                   # long-running; 90 s debounce by default (--debounce N)
uv run inkloop -v watch --once         # one iteration; processes pending marks immediately
uv run inkloop watch --local-root DIR  # use a local folder (acts as Dropbox "/") instead of Dropbox
```

`-v` is a global flag, so it goes before `watch`. The box runs the watcher as a service from `deploy/inkloop.service`.

**Daily use:** close the PDF on the Manta before you tap sync.

### Render and deliver by hand

```sh
uv run inkloop render plan.pdf plan.pdf.mark [--source plan.md] [--out DIR] [--all-pages]
uv run inkloop deliver ~/inkloop/outbox/<doc_id>/<review_id>
```

### Review output

Local: `~/inkloop/outbox/<doc_id>/<review_id>/`

```
annotated.pdf   original + flattened ink
summary.md      paste-ready summary (marks.md is an identical copy)
manifest.json   inkloop.review.v1 payload (schema: schemas/review.v1.json)
pages/          composited page images
crops/          one image per marked region and note/target pair
```

Dropbox mirror (only when `upload_outbox = true`): `/Inkloop/outbox/<doc_id>/<review_id>/`.

### Webhook (optional)

With no URL configured, reviews go to the outbox only.

- URL: `INKLOOP_WEBHOOK_URL`, else config `webhook_url` (env wins).
- HMAC secret: `INKLOOP_WEBHOOK_SECRET`, else the 0600 file at config `webhook_secret_file`.
- Headers: `X-Inkloop-Signature: sha256=<hex HMAC-SHA256 of the body>` and `Idempotency-Key: <review_id>`.

### Dropbox safety rails (enforced in code)

- Path allowlist: `/Supernote` and `/Inkloop` only. The account root is never listed.
- New PDFs go only under `/Supernote/Document/Plans/`, in add mode with no overwrite.
- The host never writes, moves, or deletes `.mark` files.

## Cloudflare workers (not deployed)

`workers/` holds the api, sync, and render Workers. They are built and tested locally with wrangler and miniflare, including golden tests against a gitignored real `.mark` fixture. **They are not deployed.** Don't run `wrangler login` or `wrangler deploy`.

Shadow mode is the default (`INKLOOP_SHADOW=1`): plans are typeset and rendered into D1/R2, and nothing is written under `/Supernote`.

- Local setup and test commands: [`workers/README.md`](workers/README.md)
- Curl-only agent skill: [`workers/skill/SKILL.md`](workers/skill/SKILL.md)

## Tests

```sh
# host
cd host && uv run pytest

# workers
cd workers
npm install
npm test
npm run typecheck
npm run test:integration   # starts `inkloop serve` and runs the sync tests against it
```

`test:integration` uses the real handwriting fixture if it is present. That fixture (`host/tests/fixtures/real/`) and the local `reviews/` directory are gitignored. **Never commit them.**

## Security

This repo is meant to stay private. Even so, never commit `*.secrets`, `.dev.vars`, `.env`, tokens, or handwriting fixtures.
