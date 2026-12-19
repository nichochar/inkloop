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

- A **source** authenticates and normalises input into an Item. Sources: HTTP API (and the MCP endpoint, which calls the same code), email, Dropbox inbox folder, URL fetch.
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
| `apps/hub` | Worker `inkloop-hub`: HTTP API, MCP endpoint, OAuth authorization server, email handler, queue consumer, cron, D1, R2, sources, transports, sinks, model calls | Dropbox, model keys, GitHub, Notion, signing key, owner password |
| `apps/cli` | `inkloop` command line client | token (and, after a browser login, a refresh token) in `~/.config/inkloop/config.json` |
| `apps/plugin` | Supernote Manta plugin: Fetch and Done buttons | device token |
| `skill/` | Agent skill (uses the MCP tools, falls back to the CLI, then curl) | |
| `examples/github/` | GitHub Action: explain a PR and send it; post the review back | |

Two Workers, not one: untrusted input (markdown, PDFs, `.mark` bytes) and the memory-heavy WASM run in `press`, which holds no credentials and has no reason to talk to the internet. `hub` holds every credential and never parses hostile binary formats.

## 4. Data

**D1 tables** (hub): `tokens`, `items`, `ink` (observations), `reviews`, `deliveries`, `inbound` (dedupe), `kv` (cursors, small state), `events` (append-only audit trail per item), `rate_limits`, and for OAuth `oauth_clients`, `oauth_grants`, `oauth_codes`, `oauth_refresh_tokens`.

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
- GFM task-list items (`- [ ]`) are checkbox fields. An `answer` fence gives six ruled lines by default. `lines=N` sets the count explicitly (1 to 20). `math` marks the field as expecting a formula, recorded as `math: true` and passed to the transcription prompt. An answer box stays with the block just before it (its question) when the pair fits.
- Maths (5.1 below): LaTeX in `$...$` and `$$...$$`, typeset by Typst with New Computer Modern Math.
- Layout map (`layout.json`): page count and size, blocks (id, page, y-range, source lines, plain text), fields (id, kind, page, rect, label). Types in `packages/core`.
- No remote fetches during typesetting. Images must be inlined by the source.
- Top-level `diagram` fences draw high-contrast vector figures with selectable text (5.2 below).

### 5.1 Maths

- **Syntax.** `$...$` is inline maths, `$$...$$` display maths (a block between `$$` lines, or a paragraph that is only `$$...$$`). A fenced block with language `math`, `latex` or `tex` is display maths too, unless a `latex`/`tex` block holds a document (`\documentclass`, `\usepackage`...), which prints as code. The parser is micromark-extension-math with a stricter inline rule (Pandoc's): a single `$` opens maths only when the next character is not a space, and closes it only when the character before is not a space and the one after is not a digit. So "costs $5 and $10", "$5-$10" and "US$5" stay prose; `\$` is always a dollar. A scan that finds no closing is remembered, so a paragraph of thousands of lone `$` stays linear.
- **Conversion.** `tex2typst` (pure JS) turns LaTeX into Typst maths. A small pass first rewrites what it lacks (`\cfrac`, `\big`-family sizing, `\tag`, `align`/`gather`/`split`/`equation` environments, `smallmatrix`, `\hline`) and renames the few symbols it names for an older Typst.
- **Security.** Typst maths can call any function in scope, embed code after `#`, and end at `$` or a `//` comment, and the converter passes unknown commands through as names (`\read` becomes `read`) and does not escape quotes in `\text{}`. So every converted formula is re-tokenised with Typst's maths lexing rules (`packages/render/src/math.ts`) and must use only: single letters, numbers, operators; string literals with well-formed escapes; names from an allowlist of the maths module's symbols, operator names (`sin`, `lim`) and layout functions (`frac`, `mat`, `cases`, `lr`, `bb`...; not `equation` or `text`); field access on symbols only (`arrow.r.double`); named arguments from a list (`delim`, `align`, `augment`...); and `#` only as `#none`, `#true`, `#false`, `#left`, `#center`, `#right` or a one- or two-digit number. Anything else (`#` code, `$`, comments, a trailing `\`, line breaks, spread arguments, `std`, any other name) rejects the formula. Preamble definitions are hyphenated or not maths names, so no maths name can reach them; a test checks the allowlist against the engine's own maths scope.
- **Limits.** Per formula: 2000 characters, nesting 12 deep (groups, `\left`, `\begin`, and runs of argument-taking commands written without braces, because the converter's time doubles per level), 400 matrix cells, Typst parentheses 24 deep. Per document: 2000 formulas and 200,000 characters of maths. `\def`, `\newcommand` and similar are refused, never expanded. Beyond a limit the formula prints as source.
- **Failing soft.** A formula that does not convert or breaks a limit prints as its LaTeX source (inline: code type; display: a code block labelled "LaTeX, not typeset") with a warning naming its source line. A formula that converts but that Typst rejects is found from the compile error: every formula is emitted on a line of its own behind a `/*mN*/` marker, so the error's line names it; that formula prints as source and the document compiles again (up to 6 rounds per attempt, one extra compile per bad formula, none when all compile). An error that cannot be traced falls back to printing every formula as source, then to the existing fallbacks.
- **Layout.** Display maths is its own block (type `math`, with source lines; its text is the LaTeX in `$$`). It is set at its natural width when it fits; shrunk down to 75% when it does not; wider still, set as display-style inline maths that breaks after relations and operators, shrunk only as far as its widest unbreakable part needs and clipped as a last resort so nothing reaches the note margin. Each of these adds a warning. Inline maths sits in its line (Typst raises the line only as much as a fraction needs). Maths works in headings, lists, task items, table cells, quotes and footnotes; block text keeps the LaTeX in `$...$`.
- **Font.** New Computer Modern Math, Book weight (darker strokes for e-ink), set at 1.08 em to match Literata's x-height. GUST Font License, recorded in `packages/render/wasm/fonts/GUST-NewCMMath.txt`.

### 5.2 Diagrams and page breaks

Put a [diagram](../examples/diagrams.md) in its own Markdown fence with one instruction per line. Put the takeaway in the paragraph immediately below it.

| Fence | Contents |
|---|---|
| `diagram flow` | One `Source -> Destination: label` per line. Labels are optional. Reuse names to branch or join. Dagre positions nodes and routes edges from top to bottom. Use `diagram flow lr` for left to right. Up to 10 nodes and 12 connections. |
| `diagram sequence` | Same connections in time order. First mention sets column order. Use 2 to 4 participants and up to 12 messages. Both modes take `->` for solid arrows and `-->` for dashed arrows. |
| `diagram bars` | Up to 12 rows like `Hit: 10 ms`, all nonnegative decimals with the same unit. Bar lengths start at zero and scale to the largest value. |
| `diagram sketch` | Up to 48 lines on a canvas 300 points wide and up to 380 high. The origin is at the top left. `line`, `dash` and `arrow` take 2 to 17 pairs of x and y coordinates. Also `circle x y radius`, `dot x y`, `label x y text` (centred) and `box left top width height text`. |

Press draws only built-in Typst shapes and escaped literal text. It accepts no diagram scripts, raw SVG or external resources. The layout block has type `diagram`, the original fence's source lines and its contents for matching handwritten notes. An unsupported or excessive drawing prints as code with a warning. Limits include 3,000 characters and 110 drawing operations per figure and 40 diagrams per document. Mermaid and Graphviz stay plain code.

Typst measures short code blocks, including older ASCII diagrams, at the actual column width. It also measures figures with captions and introductory paragraphs, and Markdown sections starting at `###` up to the next heading. For `kind: explainer` this applies to every heading level and to individual paragraphs and blockquotes. A group that fits a fresh page moves intact if needed. Larger groups flow at their internal boundaries, keeping smaller groups intact when possible. Very long blocks and sections still use the bounded compilation chunks. Every block inside a group keeps its own source range and ink targets.

## 6. Ink

- `.mark` sidecars are parsed in TypeScript (RATTA_RLE layers, footer `PAGE` keys are 1-based PDF pages). An empty sidecar is "no ink", not an error.
- Ink is a per-page alpha mask at device resolution. Screen px map to PDF pt by 0.24.
- Segmentation is deterministic: connected ink grouped into clusters by proximity; each cluster is tagged margin or body and gets the layout blocks it overlaps. Field rectangles are hit-tested first (Done box, checkboxes: empty / marked / ambiguous by ink coverage).
- Models never decide geometry. They receive:
  1. a **structure pass** per page: the page with ink in colour and numbered clusters, plus the page's block text. They group clusters into annotations (mark + note pairs) and name the target block.
  2. a **transcription pass** per annotation: a full-resolution crop, with a literal-transcription prompt. Two models from different vendors; disagreement lowers confidence and a third breaks the tie.
- **Handwritten maths.** When the writing is or contains a formula, each model also returns `latex`: the reading with each formula in LaTeX between `$` signs (words stay plain), while `text` keeps the plain reading. The prompt asks for the formula as written (mistakes kept, nothing simplified or completed) and for null over a plausible guess. An answer box marked `answer math` adds a line to the user message saying a formula is expected. Two readings agree only when their words agree (`readingKey`) and their LaTeX agrees after normalising away what does not change the printed formula: spacing, `\left`/`\big` sizing, braces around one token, the order of a sub- and superscript, synonyms (`\le`/`\leq`, `\dfrac`/`\frac`) and Unicode for a command (`θ`/`\theta`). One model giving LaTeX and the other none is a disagreement. The tiebreak sees both formulas and decides the LaTeX too (medium); losing LaTeX readings are kept as alternatives. Illegible writing never carries LaTeX. Real model behaviour on handwritten maths has not been measured yet.
- Ink the structure pass leaves out is never dropped. Clusters beside a note's writing join that note; other left-out clusters are joined by proximity and, unless they are specks, transcribed like any note. What reads as writing becomes a `margin_note` or `inline_note` (intent `comment`, placed by geometry: the nearest block within about two lines, else the page only); the rest goes to `unclassified[]` with a crop.
- Every derived value records its source (`geometry`, `model:<id>`) and a confidence. A quote the model says was marked must be found in the target block's text, or it is flagged. Illegible is `null`, never a guess. Crops are kept as ground truth.
- Default models: `claude-haiku-5-5` and Gemini Flash-Lite, tie-break `claude-sonnet-5-5`. All configurable; with one key present it runs single-model and says so in the review.

## 7. Review output

`review.json` (schema `inkloop.review.v2`, types in `packages/core/src/review.ts`): document identity, `fields[]`, `annotations[]` (kind, intent, target quote and source lines, note transcription, crops), `unclassified[]`, `summary_markdown`.

- `summary.md`: paste-ready for an agent. One entry per annotation: what was marked, where (source lines), what the note says, with confidence shown when it is not high. A reading with maths adds its LaTeX (`As LaTeX: "$...$"`) with the same confidence, and the summary says once that the LaTeX is a model's reading to check against the crop.
- `Transcription.latex` (optional) is additive under `inkloop.review.v2`: older readers ignore it, and `text` still holds the plain reading. `LayoutField.math` is additive under `inkloop.layout.v1` in the same way.
- `notes.md` (read profile): highlights and notes in page order; a reading with maths adds its LaTeX in a code span.
- `annotated.pdf`: the original pages with ink overlaid.

## 8. HTTP API (hub)

Bearer tokens, hashed in D1, scopes: `submit`, `read`, `device`, `admin`. Two kinds:

- **Minted** (`POST /v1/tokens`, `inkloop token create`): for CI and automation. Long-lived, no audience. Sees only the items it submitted unless it has `admin`.
- **OAuth** (section 8.2): the owner's own clients, approved in a browser. One hour, refreshed with a rotating refresh token, bound to one resource (`<hub>/mcp` or `<hub>`), and flagged `sees_all`: they see every item, so a document sent from one client can be picked up from another. They never get `device` or `admin`.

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
GET  /v1/oauth/grants, DELETE /v1/oauth/grants/:id   admin: OAuth approvals; revoking one revokes its tokens
GET  /v1/whoami                token id, name, scopes, admin, sees_all
```

Submit body: `title`, `kind`, `profile`, exactly one of `markdown` | `html` | `text` | `url` | `pdf_base64` (or a multipart file part), `reply_to[]` (names of configured sinks), `context` (opaque JSON returned in the review), `thread_key`, `source_label`.

### 8.1 MCP endpoint

`/mcp`, Streamable HTTP, stateless: every request authenticates its bearer token and is answered by a fresh server, with no session and nothing kept between requests (no Durable Object, no KV). The official TypeScript SDK (`@modelcontextprotocol/server` v2) serves the 2026-07-28 revision (per-request `_meta`, `server/discover`) and, for 2025-era clients, the stateless `initialize` fallback. Tokens must carry `read` or `submit` and, if they have an audience, it must be `<hub>/mcp`. Requests from a browser `Origin` other than the hub's own or a loopback page are refused.

| Tool | Calls (same function as) | |
|---|---|---|
| `send_to_tablet` | `POST /v1/items` | `title`, `kind`, `profile`, exactly one of `markdown`, `text`, `url` (a page or a PDF the hub fetches), `context`, `thread_key`, `reply_to`. The idempotency key is a hash of the arguments, like the CLI's |
| `get_review` | `GET /v1/items/:id/review` and `?format=md` | Summary, then the review JSON; `crops: "uncertain" \| "all"` adds crops as image content (at most 20 images, 5 MB) |
| `get_status` | `GET /v1/items/:id` | Status, event trail, deliveries |
| `list_items` | `GET /v1/items` | `status`, `profile`, `limit`, `before` |
| `cancel_item` | `POST /v1/items/:id/cancel` | |

The server's `instructions` and the tool descriptions carry the document contract (`DOCUMENT_CONTRACT` in `packages/core/src/contract.ts`, also section 1 of the skill, checked by a test) and the rules: reviews take hours, send once, report the full id and stop, never poll; model readings are guesses and the crop is ground truth. PDFs come only by URL; there is no base64 upload through a tool argument.

### 8.2 OAuth

The hub is its own OAuth 2.1 authorization server, following the MCP authorization spec (2026-07-28):

```
GET  /.well-known/oauth-protected-resource/mcp   RFC 9728, resource <hub>/mcp
GET  /.well-known/oauth-protected-resource       RFC 9728, resource <hub> (the HTTP API)
GET  /.well-known/oauth-authorization-server     RFC 8414
POST /oauth/register                             RFC 7591 (public clients only)
GET  /oauth/authorize, POST /oauth/authorize     the owner's approval page
POST /oauth/token                                authorization_code (PKCE S256), refresh_token
POST /oauth/revoke                               RFC 7009
```

- **Clients**: Client ID Metadata Documents (an https `client_id` the hub fetches: public hosts only, no redirects, 10 KB, cached per `Cache-Control`, 5 minutes to 24 hours) or dynamic registration. All are public clients; PKCE S256 is required.
- **Redirect URIs**: exact match; https, `http://` loopback (`127.0.0.1`, `[::1]`, `localhost`, any port at run time, RFC 8252), or a private-use scheme (`cursor://...`). Problems with the client or redirect URI are shown on the page, never redirected.
- **Approval**: a server-rendered page shows the client (its name, and for a metadata document the host it was fetched from), where it returns, a warning for loopback redirects, and what it may do. The owner proves himself with `OWNER_PASSWORD` (constant-time check; 5 attempts per IP per 15 minutes and 20 per hour hub-wide), after which an HttpOnly, Secure, SameSite=Lax cookie signed with a key derived from a random per-hub secret and the password keeps the browser recognised for 30 days. CSRF: a SameSite=Strict nonce cookie plus a form token MACed over the nonce, an expiry and the exact request; the POST must also come from the hub's own origin. The page cannot be framed. Without `OWNER_PASSWORD` (or with one under 12 characters) the endpoint refuses everything.
- **Codes**: single use, two minutes; a second redemption revokes what the first produced. Responses carry `state` and `iss` (RFC 9207).
- **Tokens**: access tokens are `tokens` rows (one hour, `sees_all`, audience = the requested `resource`, default `<hub>/mcp`). Refresh tokens last 30 days from their last use and rotate; presenting a used one revokes the whole grant. The 401 from `/mcp` carries `WWW-Authenticate: Bearer resource_metadata=..., scope="submit read"`.
- **Idempotency and limits**: the owner's OAuth tokens share one namespace (`owner`) for rate limits and idempotency keys, since their ids rotate.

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

Notifications, digests, change bars between revisions, a web UI. Deployment to the Cloudflare account and DNS changes are left for Nicholas to trigger.
