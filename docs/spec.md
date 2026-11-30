# inkloop hub: build spec

Status: authoritative for the rebuild on branch `hub-rebuild` (2026-11-29). It replaces the earlier Python prototype and its spec (see git history on `main`). Research behind the choices is in `research-notes/inbox-outbox-research.md`.

## 1. What it is

inkloop puts anything worth reading with a pen onto Nicholas's Supernote Manta and brings his ink back as something useful.

Two profiles:

- **review**: an agent wrote it (plan, PR explanation, questionnaire). The output is a structured review the agent can act on.
- **read**: Nicholas loaded it (article, email, PDF). The output is an annotated PDF plus his highlights and notes as text.

Principles: simple but not too simple; reliability, performance and UX matter. TypeScript on Cloudflare. No Python, no Docker.

## 2. Flow

```
source -> Item (received) -> typeset (rendered) -> device transport (delivered)
       -> ink observed (annotating) -> Done signal (done)
       -> interpret (reviewed) -> sinks (deliveries)
```

- A **source** authenticates and normalises input into an Item. Sources: HTTP API, email, Dropbox inbox folder, URL fetch.
- **Typeset** turns markdown, HTML or a PDF into a 3:4 PDF for the Manta, page images, and a layout map.
- A **device transport** moves the PDF to the tablet and the ink back. Transports: Dropbox (works today), the Manta plugin (HTTPS, unverified on device).
- **Done is explicit.** Every page footer carries a small "Done" box; ink in it on any page finishes the item. The plugin's Done button and `inkloop done <id>` do the same. Ink without Done only moves the item to `annotating`; nothing is interpreted or sent. After a review exists, later ink is stored but starts nothing: a second review needs an explicit signal (the plugin button or `inkloop done`), so a ticked box never re-sends on every sync.
- **Interpret** segments the ink deterministically, then uses vision models to transcribe and classify, producing a Review.
- **Sinks** push the review out. Pull by id always works. Sinks: GitHub PR comment, Notion page, Dropbox folder, webhook, GitHub `repository_dispatch`.

## 3. Components

| Path | What | Secrets |
|---|---|---|
| `packages/core` | Types, zod schemas, ids, R2 key layout. The contract between everything else | none |
| `packages/render` | Typst (WASM) typesetting: markdown/HTML/PDF to PDF + page PNGs + layout map | none |
| `packages/ink` | `.mark` parser, ink segmentation, compositing, crops, annotated PDF | none |
| `packages/interpret` | Prompts, model providers, review assembly, summary and notes rendering | none (keys passed in) |
| `apps/press` | Worker `inkloop-press`: stateless heavy lifting (render + ink). R2 binding only. Called over a service binding (RPC) | none |
| `apps/hub` | Worker `inkloop-hub`: HTTP API, email handler, queue consumer, cron, D1, R2, sources, transports, sinks, model calls | Dropbox, model keys, GitHub, Notion, signing key |
| `apps/cli` | `inkloop` command line client | user token in `~/.config/inkloop/config.json` |
| `apps/plugin` | Supernote Manta plugin: Fetch and Done buttons | device token |
| `skill/` | Agent skill (uses the CLI, falls back to curl) | |
| `examples/github/` | GitHub Action: explain a PR and send it; post the review back | |

Two Workers, not one: untrusted input (markdown, PDFs, `.mark` bytes) and the memory-heavy WASM run in `press`, which holds no credentials and has no reason to talk to the internet. `hub` holds every credential and never parses hostile binary formats.

## 4. Data

**D1 tables** (hub): `tokens`, `items`, `ink` (observations), `reviews`, `deliveries`, `inbound` (dedupe), `kv` (cursors, small state), `events` (append-only audit trail per item).

**Item status**: `received -> rendered -> delivered -> annotating -> done -> reviewed`, plus `failed` and `cancelled`. Every transition writes an `events` row with a reason, so "why is this stuck" is one query (`GET /v1/items/:id` returns the trail).

**R2 layout** (one private bucket, helpers in `packages/core/src/keys.ts`):

```
items/<itemId>/source.<ext>
items/<itemId>/doc.pdf
items/<itemId>/layout.json
items/<itemId>/pages/p001.png              grayscale, device resolution
items/<itemId>/ink/<sha256>.mark
items/<itemId>/reviews/<reviewId>/regions.json
items/<itemId>/reviews/<reviewId>/overview/p001.png
items/<itemId>/reviews/<reviewId>/crops/<name>.png
items/<itemId>/reviews/<reviewId>/annotated.pdf
items/<itemId>/reviews/<reviewId>/review.json
items/<itemId>/reviews/<reviewId>/summary.md
items/<itemId>/reviews/<reviewId>/notes.md
```

**Work queue**: one Cloudflare Queue, `inkloop-jobs`, with typed messages (`render`, `deliver`, `device.poll`, `ink.observed`, `interpret`, `sink`). D1 is the source of truth; handlers are idempotent and re-read state. A cron trigger every 5 minutes re-enqueues anything stuck and polls the device transport, so a lost message or webhook delays work but never loses it. Failed messages retry with backoff, then land in a dead-letter queue and mark the row `failed` with the error.

## 5. Typesetting

- Engine: Typst compiled to WASM, running in `press`. One engine typesets, places foreign PDF pages, rasterises pages to PNG, and reports element positions.
- Markdown: parsed to mdast (`remark-parse` + `remark-gfm`), emitted as Typst markup by our own emitter. Each top-level block carries its source line range into the layout map. No pandoc.
- HTML (articles, email bodies): Readability extraction, converted to mdast, same emitter.
- PDF: each page placed onto a Manta page beside the note margin, scaled to fit.
- Page: 460.8 x 614.4 pt (3:4; 1920 x 2560 px at 0.24 pt per px). Margins 36 pt, right margin 110 pt for notes. High-contrast serif, no mid-greys.
- Every page footer: doc id, "Page n of N", and a **Done box**.
- Fields: GFM task-list items (`- [ ]`) are checkbox fields. A fenced block with language `answer` is a ruled answer box (`lines=N` in the info string). An answer box stays on the page of the block just before it (its question), as a heading stays with what follows.
- Layout map (`layout.json`): page count and size, blocks (id, page, y-range, source lines, plain text), fields (id, kind, page, rect, label). Types in `packages/core`.
- No remote fetches during typesetting. Images must be inlined by the source.
- Diagrams (Mermaid, Graphviz) are out of the first build; fenced diagram source prints as code.

## 6. Ink

- `.mark` sidecars are parsed in TypeScript (RATTA_RLE layers, footer `PAGE` keys are 1-based PDF pages). An empty sidecar is "no ink", not an error.
- Ink is a per-page alpha mask at device resolution. Screen px map to PDF pt by 0.24.
- Segmentation is deterministic: connected ink grouped into clusters by proximity; each cluster is tagged margin or body and gets the layout blocks it overlaps. Field rectangles are hit-tested first (Done box, checkboxes: empty / marked / ambiguous by ink coverage).
- Models never decide geometry. They receive:
  1. a **structure pass** per page: the page with ink in colour and numbered clusters, plus the page's block text. They group clusters into annotations (mark + note pairs) and name the target block.
  2. a **transcription pass** per annotation: a full-resolution crop, with a literal-transcription prompt. Two models from different vendors; disagreement lowers confidence and a third breaks the tie.
- Ink the structure pass leaves out is never dropped. Clusters beside a note's writing join that note; other left-out clusters are joined by proximity and, unless they are specks, transcribed like any note. What reads as writing becomes a `margin_note` or `inline_note` (intent `comment`, placed by geometry: the nearest block within about two lines, else the page only); the rest goes to `unclassified[]` with a crop.
- Every derived value records its source (`geometry`, `model:<id>`) and a confidence. A quote the model says was marked must be found in the target block's text, or it is flagged. Illegible is `null`, never a guess. Crops are kept as ground truth.
- Default models: `claude-haiku-5-5` and Gemini Flash-Lite, tie-break `claude-sonnet-5-5`. All configurable; with one key present it runs single-model and says so in the review.

## 7. Review output

`review.json` (schema `inkloop.review.v2`, types in `packages/core/src/review.ts`): document identity, `fields[]`, `annotations[]` (kind, intent, target quote and source lines, note transcription, crops), `unclassified[]`, `summary_markdown`.

- `summary.md`: paste-ready for an agent. One entry per annotation: what was marked, where (source lines), what the note says, with confidence shown when it is not high.
- `notes.md` (read profile): highlights and notes in page order.
- `annotated.pdf`: the original pages with ink overlaid.

## 8. HTTP API (hub)

Bearer tokens, hashed in D1, scopes: `submit`, `read`, `device`, `admin`. A token sees only items it submitted unless it has `admin`.

```
POST /v1/items                 submit (JSON or multipart). Idempotency-Key honoured. Returns {id, status, status_url}
GET  /v1/items                 list (filters: status, profile)
GET  /v1/items/:id             status + event trail
POST /v1/items/:id/done        force Done using the latest observed ink
POST /v1/items/:id/cancel
GET  /v1/items/:id/review      latest review (JSON; ?format=md for the summary)
GET  /v1/items/:id/files/*     artifacts (auth) ; signed, expiring links for images
GET  /v1/device/pending        plugin: PDFs waiting, with signed URLs
POST /v1/device/ack            plugin: PDF saved on device
POST /v1/device/ink            plugin: upload .mark for a doc, optional done=true
POST /v1/hooks/dropbox         Dropbox webhook (doorbell only)
POST /v1/tokens, DELETE /v1/tokens/:id     admin
```

Submit body: `title`, `kind`, `profile`, exactly one of `markdown` | `html` | `text` | `url` | `pdf_base64` (or a multipart file part), `reply_to[]` (names of configured sinks), `context` (opaque JSON returned in the review), `thread_key`, `source_label`.

## 9. Sources

| Source | Auth | Dedupe key | Default profile |
|---|---|---|---|
| HTTP / CLI / skill | bearer token | `Idempotency-Key` | review |
| Email to `in@inkloop.nicholascharriere.com` | `dmarc=pass` from Cloudflare's `Authentication-Results` and header `From` on an allowlist | `Message-ID` | read |
| Dropbox `/Inkloop/inbox/` | the Dropbox token | path + content hash | read |
| URL (`inkloop send https://...`) | token with `submit`; hub fetches | URL | read |

Email: a PDF attachment becomes a PDF item; otherwise the HTML or text body is typeset. `in+review@` sets the profile. Inbox folder: `.md`, `.txt`, `.html`, `.pdf`, and `.url`/`.webloc` files; processed files move to `/Inkloop/inbox/processed/`.

## 10. Device transports

- **Dropbox**: PDFs are added (never overwritten) to `/Supernote/Document/Inkloop/`. Changes are detected by webhook plus cron polling of a `list_folder` cursor. Path allowlist: `/Supernote` and `/Inkloop` only, enforced in one function. The hub never writes, moves or deletes `.mark` files.
- **Plugin**: the tablet calls `/v1/device/*` over HTTPS. Fetch downloads waiting PDFs into the same folder; Done uploads the open document's `.mark`.
- `device.delivery` in config picks which one delivers PDFs. Ink is accepted from either.
- File name on the device: `<Title> [<docid>].pdf`. The doc id ties the sidecar back to the item.

## 11. Sinks and routing

A sink is named in config. An item's sinks are `reply_to` if given, else the default for its profile. Pull is always available.

| Sink | Sends |
|---|---|
| `github_pr_comment` | One structured comment on `context.repo` / `context.pr`. Only repos on the sink's `allowed_repos` list |
| `notion` | A page under the configured parent ("AI inbox") with notes, plus the annotated PDF |
| `dropbox_folder` | `/Inkloop/outbox/<Title> [<docid>]/` with `annotated.pdf`, `notes.md`, `review.json` |
| `webhook` | Standard Webhooks signed POST with links |
| `github_dispatch` | `repository_dispatch` carrying the item id |

Defaults: review -> pull only; read -> `notion`, falling back to `dropbox_folder` when Notion is not configured. Each sink delivery is a row with its own retries.

## 12. Out of the first build

MCP server, notifications, diagrams, digests, change bars between revisions, a web UI. Deployment to the Cloudflare account and DNS changes are left for Nicholas to trigger.
