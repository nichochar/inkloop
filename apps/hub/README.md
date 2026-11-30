# inkloop-hub

The Worker that owns state: HTTP API, MCP endpoint and its OAuth server, email handler, queue pipeline, cron, D1, R2, sources, device transports and sinks. Heavy lifting (typesetting, ink analysis) is done by `inkloop-press` over RPC; review assembly by `@inkloop/interpret`. See `docs/spec.md`.

```
npm test -w @inkloop/hub            # vitest in workerd: local D1/R2, fake press, fake Dropbox/GitHub/Notion/web
npm run typecheck -w @inkloop/hub
npm run db:migrate:local -w @inkloop/hub && npm run dev -w @inkloop/hub
```

## Configuration

Non-secret settings: one JSON var, `INKLOOP_CONFIG` (schema and defaults in `src/config.ts`; a complete example, checked by a test, in [`config.example.json`](config.example.json)). Secrets are all optional (`.dev.vars.example`). `GET /healthz` without a token answers only `{ok, config_valid}` (503 when the config is invalid); with any valid token it lists which secrets are missing, the effective sinks (with `usable` and the problem when not), routes, poll status and the config error. An invalid config makes the API answer `config_invalid`, and the queue re-send its messages every 5 minutes without spending their retries.

| Key | Default | |
|---|---|---|
| `public_base_url` | `http://localhost:8787` | Origin for links in reviews, webhooks, comments |
| `device.delivery` | `dropbox` | `dropbox` pushes PDFs; `plugin` waits for `/v1/device/pending` |
| `device.folder` | `/Supernote/Document/Inkloop` | Must be inside `/Supernote` |
| `inbox_folder` | `/Inkloop/inbox` | Must be inside `/Inkloop` |
| `email.allow_from` | `[]` | Header `From:` addresses accepted by the email source |
| `dropbox_webhook.allow_unsigned` | `false` | Without `DROPBOX_APP_SECRET`, webhooks are refused unless this is set; the cron poll is the fallback |
| `sinks` | `{}` | Name -> `{type, ...options}` |
| `routes.review` / `routes.read` | see below | Sink names per profile; `[]` = pull only |
| `models` | core `DEFAULT_MODELS` | Passed to `buildReview` |

**Routing.** An item's sinks are its `reply_to` when non-empty (unknown names are a 400 listing the valid ones), else its profile's route. Without an explicit route: `review` is pull only; `read` goes to the first `notion` sink when `NOTION_TOKEN` is set, else to `dropbox_folder` when Dropbox is configured, else nowhere. A sink named `dropbox_folder` (default options) exists implicitly whenever Dropbox is configured. Pull (`GET /v1/items/:id/review`) always works.

## Layout

| Path | What |
|---|---|
| `src/index.ts` | Production entry: wires the real `buildReview` |
| `src/worker.ts` | `fetch`, `queue`, `scheduled`, `email` handlers around injected `Deps` |
| `src/api/` | Routes (`index.ts`), auth and scopes, rate limits, items (handlers and the shared functions they and MCP call), device (plugin), tokens, OAuth grants and Dropbox webhook |
| `src/mcp/` | `/mcp`: bearer check, then a fresh SDK server per request (`endpoint.ts`); the five tools and the instructions (`server.ts`) |
| `src/oauth/` | The authorization server: metadata and endpoints, clients (registration, metadata documents, redirect rules), the owner's password, cookie and CSRF, codes and tokens, the approval page |
| `src/intake.ts` | `createItem`: the one way an item comes into existence (R2 source, D1 row, dedupe, render job) |
| `src/ink.ts` | Recording sidecars, Done signals, starting reviews |
| `src/routing.ts` | Effective sinks and per-profile routes |
| `src/pipeline/` | Queue jobs, the consumer with retry/DLQ, one file per step, `cron.ts` |
| `src/device/` | Dropbox client and transports (add-only upload, cursor polling) and plugin |
| `src/sources/` | `url.ts` (used by the API and the inbox), `email.ts`, `inbox.ts`, registry |
| `src/sinks/` | `webhook`, `github_pr_comment`, `github_dispatch`, `dropbox_folder`, `notion`, registry |
| `src/lib/` | Allowlist, crypto, signed links, HTTP helpers and router |
| `migrations/` | D1 schema |

## Pipeline

Every step is a typed queue message carrying ids only. Handlers re-read D1, skip work already done, and change status with a compare-and-set that writes its `events` row in the same transaction. Deliveries and reviews are claimed with a lease (`lease_until`) before any work, so duplicate messages, cron re-enqueues and retries never run one twice at once; a delivery's `next_attempt_at` records when its retry may run. PDF-carrying jobs (`deliver`, `sink`, `interpret`) run one at a time within a batch. Errors that retrying cannot fix (`PermanentError`, press's `press-reject:` prefix, a sink's non-retryable result) fail the row at once. Other errors retry with backoff (15 s doubling, 5 retries; a sink's `Retry-After` is honoured up to an hour); the last attempt marks the row `failed` and the message moves to `inkloop-jobs-dlq`. The cron (every 5 minutes) re-enqueues rows that have not moved past their threshold and hold no live lease (deliveries also not before `next_attempt_at`); a step re-enqueued 3 times without finishing (a handler that keeps dying, e.g. out of memory) is marked `failed` with that reason. It also finishes Done signals whose follow-up was lost, and queues `device.poll` and one `source.poll` per polling source. A Dropbox webhook queues `device.poll` plus the inbox poll.

## Done

A ticked Done box starts a review only while the item is not yet `done` or `reviewed`. Ink keeps accumulating on the tablet and the box stays ticked, so later saves are stored and logged (`ink.after_review`) but start nothing. A new review needs an explicit Done: the plugin's `done=true` upload or `POST /v1/items/:id/done`; it supersedes the previous one (a superseded review that finishes late neither becomes current nor delivers). Deliveries are never created or sent for a cancelled item.

## Sources

| Source | Auth | Dedupe | Defaults |
|---|---|---|---|
| `POST /v1/items` (JSON, multipart) | token with `submit` | `Idempotency-Key` per token | review, document |
| `POST /v1/items {url}` | token with `submit` | normalised URL per token (no fragment, no `utm_*`/`fbclid`...); a cancelled or failed item is replaced | read, article |
| Email to `in@`, `in+review@`, `in+read@` | first `Authentication-Results` is `mx.cloudflare.net` with `dmarc=pass`, and header `From:` in `email.allow_from` | `Message-ID` + part index | read |
| Dropbox `inbox_folder` | the Dropbox token | path + Dropbox `content_hash` | read |

- URL fetches: http/https only, no credentials in the URL, no `localhost`/`.local`/`.internal`/single-label names or private, loopback, link-local IP literals (checked on every redirect hop, at most 5), 10 s deadline, `MAX_HTML_BYTES` for HTML and `MAX_PDF_BYTES` for PDFs (press enforces the post-extraction caps), browser-like User-Agent. A caller's `source_label` is kept, else the URL's host and path is used. HTML is stored as UTF-8 `source.html`; PDFs as PDF items; anything else is 415. A title guessed from `<title>` or the file name is replaced by press's `sourceTitle` when it returns one.
- Email: the message must have exactly one `From` header with exactly one address, and Cloudflare's `Authentication-Results` must show `dmarc=pass` with `header.from=` exactly that address's domain (no organisational-domain matching). Each PDF attachment becomes an item titled with its file name; without PDFs the body becomes one item (HTML preferred, `cid:` images inlined as data URIs up to 100 KB each and 300 KB in total, the rest dropped) titled with the subject minus `Re:`/`Fwd:`; `.md`/`.txt`/`.html` attachments become items too. `Message-ID`, `References` and `In-Reply-To` are kept in `context.email`. Rejected mail (`setReject` with a short reason) is only counted in `kv` (`email.rejected.<reason>`). Mail over 25 MiB is rejected before parsing. Email Routing for the address is set up in the Cloudflare dashboard.
- Inbox: direct children with `.md`, `.txt`, `.html`/`.htm`, `.pdf`, `.url`/`.webloc` (the URL goes through the URL source). Hidden and partial-download names are ignored, other types are left in place and logged once. After the item exists the file moves to `processed/<YYYY-MM-DD>/` (renamed on collision, never deleted). A failed move is only retried when the folder is listed in full again (first run, cursor reset); the file then stays in the inbox, and the dedupe key prevents a second item.
- Email and inbox items have no owner token: only admin tokens see them.

## Sinks

| Type | Needs | Options | Sends |
|---|---|---|---|
| `webhook` | `WEBHOOK_SECRET` | `url` | Standard Webhooks POST with links; `webhook-id` = delivery id |
| `github_pr_comment` | `GITHUB_TOKEN`, item `context.repo` + `context.pr` (or `context.github.*`) | `allowed_repos` (required: `owner/name` or `owner/*`), `image_links` (default true) | One comment from `renderPrComment`, marked `<!-- inkloop:<review_id> -->`; a retry finds the marker and edits the comment |
| `github_dispatch` | `GITHUB_TOKEN` | `allowed_repos` (required), `repo` (else `context.repo`), `event_type` (default `inkloop_review`) | `repository_dispatch` with item id, review id, doc id, title, status URL, context. Not idempotent on GitHub's side: receivers should dedupe on `review_id` |
| `dropbox_folder` | Dropbox | `folder` (default `/Inkloop/outbox`, must be inside it) | `<folder>/<Title> [<docid>]/` with `review.json`, `summary.md`, `notes.md`, `annotated.pdf`, overwritten on re-run |
| `notion` | `NOTION_TOKEN` | `parent_page_id` | One page under the parent: header line (source, date, pages, original URL), notes (read) or summary (review) as blocks, annotated PDF via File Upload. API version `2026-03-11`. The page id is saved as soon as the page exists; a retry trashes a half-built page and builds it again |

GitHub: any submit token chooses `context.repo`, so both GitHub sinks write only to repos on their `allowed_repos`; a repo off the list is a permanent failure, and a sink with an empty list (or no `GITHUB_TOKEN`) is unusable: `/healthz` says so and naming it in `reply_to` is a 400 `sink_unusable`. 401/403/404/422 are permanent, 5xx and rate limits retry with `Retry-After`/`X-RateLimit-Reset`. Notion: 400/401/403/404 permanent, 409/429/5xx retry. Crop images in PR comments are signed links with the longest expiry (7 days). GitHub fetches them through its camo proxy and caches them, so they usually keep rendering after expiry, but that is not guaranteed; set `image_links: false` to print crop names instead.

## Adding a sink

1. Create `src/sinks/<name>.ts` exporting `defineSink({ type, options, deliver })`. `options` is a zod schema for the sink's entry in `INKLOOP_CONFIG.sinks` (validated at startup). `deliver(ctx, review, item, target)` returns `{ ok, retryable?, retryAfterSeconds?, receipt?, error? }`; use `ctx.hub.deps.fetch` for HTTP, `ctx.links` for URLs, `ctx.readReviewFile(name)` for artifacts, `ctx.saveProgress(receipt)` for multi-step work, and make it idempotent per `ctx.delivery.id`.
2. Add one line to `SINKS` in `src/sinks/index.ts`.
3. Configure it under `sinks`, then reference it from `routes` or an item's `reply_to`.

## Adding a source

1. Create `src/sources/<name>.ts` exporting a `Source`: `poll(hub)` runs as a queued job every 5 minutes (and on Dropbox webhooks with `onDropboxChange`); `email(message, hub)` is offered inbound mail and returns true when it took it. Turn input into an item with `createItem(hub, { source: "<name>", externalId, ... })`, which stores it, dedupes on `(source, externalId)` and queues the render.
2. Add one line to `SOURCES` in `src/sources/index.ts`.

## MCP and OAuth

`/mcp` is a stateless Streamable HTTP endpoint built on `@modelcontextprotocol/server` v2 (`createMcpHandler`): 2026-07-28 clients and 2025-era clients (stateless `initialize`) are both served, each request by a fresh server, so nothing needs a Durable Object or KV. Tools: `send_to_tablet`, `get_review`, `get_status`, `list_items`, `cancel_item`. Each calls the same function as its HTTP handler (`submitItem`, `loadReview` and `reviewSummary`, `getItemDetail`, `listItems`, `cancelItem` in `src/api/items.ts`), so scopes, limits, validation and idempotency match; an `HttpError` becomes a tool error with its code. The document contract in the instructions and the `send_to_tablet` description is `DOCUMENT_CONTRACT` from `@inkloop/core`.

OAuth (details in `docs/spec.md` §8.2): `/.well-known/oauth-protected-resource[/mcp]`, `/.well-known/oauth-authorization-server`, `/oauth/register`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke`. Access tokens are `tokens` rows with `sees_all = 1`, a `resource` (audience) and a `grant_id`; `resolvePrincipal` refuses a token whose audience is not the resource being called. Refresh tokens and codes have their own tables (`migrations/0004_oauth.sql`). The approval page needs `OWNER_PASSWORD` (12+ characters); the cookie signing key is derived from it and a random secret the hub keeps in `kv` (`oauth.signing_secret`), so no other secret is needed. The cron deletes expired codes, refresh tokens, week-old expired access tokens and unapproved registrations older than a day. Admins list and revoke approvals with `GET /v1/oauth/grants` and `DELETE /v1/oauth/grants/:id`.

Limits: 20 registrations per IP per hour, 60 token requests per IP per minute, 5 password attempts per IP per 15 minutes and 20 per hour hub-wide.

## API extras

`GET /v1/whoami` returns the token's id, name and scopes. `POST /v1/items` accepts `pdf_base64` in JSON only up to 5 MB decoded; larger PDFs (up to 20 MB) go as a multipart file part, which is what `inkloop send` uses. `GET /v1/items` takes `status`, `profile`, `limit` (max 200) and `before` (unix ms, for paging), newest first. Rate limits (fixed windows in D1): 300 requests per minute per IP, 120 per minute per token, 300 submits per day per token, 60 webhook posts per minute per IP; a 429 carries `Retry-After`.

## Safety rails

- Every Dropbox path goes through `src/lib/allowlist.ts` before any network use: reads only under `/Supernote` and `/Inkloop`; writes only as new PDFs directly in `device.folder` or under `/Inkloop/outbox/` (overwrite allowed only there); the only move is an inbox file into `<inbox>/processed/`. There is no delete code, and `.mark` files are never written or moved.
- Tokens, refresh tokens and authorization codes are stored as SHA-256 hashes; `INKLOOP_ADMIN_TOKEN` and `OWNER_PASSWORD` are compared in constant time. A minted token sees only its own items unless it has `admin`; the owner's OAuth tokens (`sees_all`) see all.
- File links signed with `FILE_SIGNING_KEY` cover item id, path and expiry. Stored HTML is served as text with a sandbox CSP.
