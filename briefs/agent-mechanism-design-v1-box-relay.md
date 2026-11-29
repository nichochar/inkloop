# inkloop: how any agent sends a plan to the Manta and gets the review back

*Design only. Written 2026-11-29 for Nicholas. No code was changed for this.*

## TL;DR

- **Build a small relay ("inbox") as a standalone Cloudflare Worker at `inkloop.nicholascharriere.com`.** It gets its own D1 database (tickets, tokens) and its own R2 bucket (markdown in, review crops/PDF out). It is separate from the marketing site's Pages project.
- **The box stays the only Dropbox client, and it never accepts inbound connections.** It polls the relay for new submissions, runs `inkloop push --upload`, and sends reviews back through the webhook it already has. **`INKLOOP_WEBHOOK_URL` becomes the relay's `POST /v1/box/reviews`.** The box has one notifier and no second path. Fan-out to agents is the relay's job.
- **Agents get a curl-only `SKILL.md`** and two env vars, `INKLOOP_API_URL` and `INKLOOP_API_TOKEN`. The token is per-agent, scoped, and revocable. Submitting returns a ticket immediately. The agent never waits for the pen: it checks back later (chat), or a scheduled GitHub workflow posts the review as a PR comment (PRs).
- **v1:** submit, ticket, GET review, box-side relay loop, curl skill. **v1.1:** PR workflows. **Later:** GitHub App, admin page, MCP.

---

## 1. What exists today (the starting point)

Facts from the code, which the design has to fit:

- `inkloop push <md> --upload` typesets markdown with pandoc and Typst, then uploads the PDF to `/Supernote/Document/Plans/` and the source to `/Inkloop/sources/<doc_id>.md`. `--doc-id` and `--revision` can be passed in.
- `inkloop watch` longpolls Dropbox, debounces `.pdf.mark` changes, and writes `outbox/<doc_id>/<review_id>/`. That directory holds `manifest.json`, `summary.md`, `annotated.pdf`, `pages/`, `crops/`, and pair crops. `review_id = <doc_id>-r<rev>-<UTC timestamp>`, which the box mints **when a review is rendered, not when a plan is pushed**.
- `webhook.py` POSTs the bundle: the manifest, `summary_markdown` inlined, and a file list with sha256 and sizes. **The binaries themselves are not sent.** Headers: `X-Inkloop-Signature: sha256=<HMAC>`, `Idempotency-Key: <review_id>`, and `X-Inkloop-Event`. The body is deterministic, so a retry is byte-identical.
- The Dropbox allowlist (`/Supernote`, `/Inkloop`) is enforced **in our code**. The token itself is a Full Dropbox token. If the refresh token leaks, the whole account is exposed. This fact drives most of the hosting decision below.

Gaps that matter for this design (flagged; none is a blocker):

- **Every review is `review.draft` until the M4 plugin ships**, because the verdict comes from the plugin. The watcher only POSTs drafts when `post_drafts = true`, so the relay setup has to turn it on. Each new sync of the same plan creates a **new draft review**, and the relay must handle several reviews per plan.
- **The "24 h retry" in PLAN.md is not implemented.** `post()` tries 5 times. A failure leaves `delivery_failed` in state and `delivery.failed` in the outbox, and `inkloop deliver <dir>` re-sends it by hand. The relay design tolerates this (idempotent upsert), but the box should eventually sweep `delivery_failed` reviews.
- The bundle carries `local_path` and `review_dir`, which are box filesystem paths. The relay ignores them.

## 2. The core problem in one picture

```
agent (PR runner / chat sandbox / laptop)        no Dropbox, untrusted-ish
        │  submit markdown, get ticket   ▲ poll / callback / PR comment
        ▼                                │
   ┌──────────── something reachable from the internet ───────────┐
   └───────────────────────────────────────────────────────────────┘
        ▲  box pulls submissions         │  box pushes reviews (existing webhook)
        │                                ▼
   inkloop box (Dropbox refresh token, pandoc/Typst, watcher)  ⇄  Dropbox  ⇄  Manta
                                                         (hours of human time)
```

Two hard rules: the Dropbox credential never leaves the box, and nothing waits synchronously for a human.

## 3. Mechanisms considered

### A. Hosted relay API on Cloudflare, with the box polling it (recommended)

A small HTTP API holds tickets and review artifacts. Agents talk only to the relay, and the box talks to the relay **outbound only**.

- Pros: agents get a stable HTTPS API and a ticket. The box needs no open port. Agent tokens are relay tokens with no Dropbox meaning. Tokens are cheap to mint and revoke. The relay is a natural home for callbacks and GitHub posting later.
- Cons: a new small service, with its own storage, to build and maintain (on the order of a few hundred lines of TypeScript). Review data (crops of his handwriting) is copied to R2.
- Where to host it is the main sub-question. See §4.

### B. Expose the box directly (Cloudflare Tunnel or Tailscale Funnel)

Run a small HTTP server in Python on the box. `cloudflared` or Funnel makes it reachable at e.g. `inkloop-box.nicholascharriere.com`, with no inbound firewall ports.

- Pros: no new storage and no copying artifacts. One codebase in one language. The box reads its own outbox. Quick to prototype.
- Cons, and why this is rejected: **the internet-facing process would run on the machine that holds a Full Dropbox refresh token.** Any bug in the HTTP handler, or in pandoc/Typst handling hostile markdown, can be escalated into the whole Dropbox account. The allowlist doesn't help, because it is code and not a token scope. Separately, the API's availability becomes the box's availability: a reboot or a sleeping laptop means agents see errors instead of a queued ticket.
- Could be used later for an admin-only path behind Cloudflare Access. Not for agents.

### C. A private GitHub repo as the mailbox

Agents commit `inbox/<id>.md` to e.g. a private `inkloop-inbox` repo. The box pulls via git and commits `reviews/<id>/` back.

- Pros: no new service. Git history is the audit log. GitHub handles auth.
- Cons: fine-grained PATs can't be scoped to a path, so **every agent token can read every other agent's plans and reviews.** Tokens are tied to his GitHub identity. Binary crops end up in git history forever. Chat sandboxes need git plus a token anyway. A PR comment on the *source* repo still needs a separate step.
- Verdict: a workable fallback, but per-client isolation is worse than A.

### D. Expose Dropbox to agents (a shared folder, file requests, a second app)

Listed only to rule it out. Any Dropbox-side credential or shared link widens access to an account with sensitive material, which conflicts with the hard constraint. Not considered further.

## 4. Where the relay lives

| | **Pages Function on the site** (`nicholascharriere.com/api/inkloop/*`) | **Standalone Worker** (`inkloop.nicholascharriere.com`) | **The box itself** (Tunnel/Funnel) |
|---|---|---|---|
| Time to first endpoint | Fastest. Bloggy already ships `functions/api/*` with D1 wired up | About the same. One `wrangler.toml` plus a DNS route, same account | Fast to prototype |
| Deploy coupling | Every site push to `main` redeploys the relay, and a broken build takes down both | Independent deploys and rollbacks | Independent |
| Who can change relay code | Anyone or any agent with write access to the site repo (Bloggy) | Whoever has the relay repo (suggest a `relay/` dir in the inkloop repo, or its own repo) | Box owner |
| Secret scope | Relay secrets (HMAC, token pepper) sit in the same Pages env as the site's and the subscribe endpoint's | Own secrets, own bindings, nothing shared | Next to the Dropbox token (bad) |
| Bug blast radius | A bug or bad dependency in shared Functions code touches the public site and newsletter D1 | Contained to inkloop data | **The Dropbox account** |
| Scheduled jobs (expire tickets, retry callbacks, post to GitHub) | Pages Functions have no Cron Triggers, so you'd need a second Worker anyway | Cron Triggers built in | systemd timers |
| Storage | Can bind a separate D1/R2, but it's the same project config | Own D1 `inkloop-relay` and R2 `inkloop-artifacts` | Local sqlite and outbox |
| Uptime | Cloudflare | Cloudflare | Box uptime |

**Recommendation: standalone Worker on a subdomain.** The Pages route is a few hours faster at best. In exchange, relay secrets and the newsletter DB would share a deploy, and the relay's security would depend on the site repo's hygiene. The missing Cron Triggers alone would push you to a Worker within weeks. Bloggy can still write it, since it's the same Cloudflare and TypeScript skill set; it just deploys as its own Worker. *Assumption:* Bloggy (or the inkloop agent) gets `wrangler` access through Nicholas's own login, not a broadly scoped Cloudflare API token handed to an agent.

### Storage layout (relay)

- **D1** (strongly consistent, which tickets need): `tokens` (hash, label, scopes, expiry, revoked_at, quotas, callback secret), `tickets` (id, token_id, title, source metadata, status, doc_id, timestamps), and `reviews` (review_id, ticket_id, event, verdict, created_at, manifest JSON).
- **R2**: `submissions/<ticket_id>/plan.md` and `reviews/<review_id>/{summary.md, crops/*, annotated.pdf}`. A lifecycle rule deletes blobs after **30 days**. Metadata stays about 180 days.
- **KV: not used.** Its eventual consistency is wrong for ticket state, and D1 covers everything else.
- Files are served only through the Worker: either with the bearer token or as **short-lived signed URLs** (an HMAC in the query string, 24 h by default). The bucket is never public.

## 5. The recommended flow, end to end

```
1. Agent    POST /v1/tickets  {title, markdown, source}        → 201 {ticket_id, status:"queued", poll_url}
2. Box      GET  /v1/box/inbox (every ~60 s, outbound)         → [{ticket_id, title, markdown_url}]
3. Box      sandboxed `inkloop push --upload --doc-id <new>`, records ticket_id↔doc_id in state.sqlite
            POST /v1/box/tickets/{id}/ack {doc_id, revision, pdf_name}   → status "on_device"
4. Nicholas annotates hours later, syncs. Watcher renders outbox/<doc_id>/<review_id>/
5. Box      POST /v1/box/reviews  (= today's webhook, HMAC, Idempotency-Key=review_id)
                                                     → 200 {ticket_id, missing_files:[...]}
            PUT  /v1/box/reviews/{review_id}/files/{path} for summary, pair crops, annotated.pdf
                                                     → ticket status "reviewed"
6. Agent    GET /v1/tickets/{id} (poll with backoff) or receives callback / PR comment
            GET /v1/tickets/{id}/review → summary_markdown + signed URLs to crops
```

Notes:

- **Ticket ≠ review_id.** The relay mints a random `ticket_id` at submit (unguessable, unlike `doc_id`). The box links tickets to reviews by `doc.id` in the manifest. One ticket can have many reviews, one per sync. `GET /review` returns the latest and lists earlier ones as superseded.
- **Ticket states:** `queued` → `on_device` → `reviewed` (at least one draft) → `final` (a `review.submitted` with a verdict, once M4 ships) | `rejected` (the box refused to render it) | `expired` (no review after N days, default 14).
- **Box offline:** tickets just stay `queued`. `GET /v1/tickets/{id}` includes `box_last_seen`, so a human can tell "waiting on Nicholas" apart from "the box is down".
- **Reviews of plans no agent submitted** (Nicholas pushing by hand) also reach the relay. With no ticket attached, they are stored under no client and visible only to admin. Alternatively the box can skip them: add a config flag to POST only ticketed docs. Default: skip them, to keep the relay's data minimal.

### Tiny API sketch (shapes only)

```
POST /v1/tickets                         Authorization: Bearer <agent token>   scope: submit
  { "title": "...", "markdown": "...",
    "source": { "kind": "github_pr", "repo": "owner/name", "pr": 123, "head_sha": "..." }
           | { "kind": "chat", "label": "..." },
    "callback_url": "https://..." }      # optional, v1.1
→ 201 { "ticket_id": "tk_<random>", "status": "queued",
        "poll_url": "/v1/tickets/tk_<random>", "expires_at": "..." }

GET /v1/tickets/{id}                     scope: read (own tickets only)
→ 200 { "ticket_id", "status", "doc_id", "box_last_seen",
        "reviews": [{ "review_id", "event", "verdict", "created_at", "superseded": false }] }
   headers: ETag, Retry-After: 600

GET /v1/tickets/{id}/review              → { "review_id", "event", "verdict", "note",
                                             "summary_markdown",
                                             "files": [{ "path", "content_type", "bytes", "url" }] }

# box only (box token + HMAC)
GET  /v1/box/inbox
POST /v1/box/tickets/{id}/ack | /reject {reason}
POST /v1/box/reviews                     # == INKLOOP_WEBHOOK_URL
PUT  /v1/box/reviews/{review_id}/files/{path}   # sha256 must match the bundle listing
```

## 6. The skill

### Format: a curl-only `SKILL.md` in v1

| | curl `SKILL.md` | Tiny CLI (`inkloop-agent`) | MCP server |
|---|---|---|---|
| Works in any sandbox with a shell | Yes | Only if installable | Only in MCP-capable hosts |
| Install step | None (paste or check in the file) | pip/npx or a curl'd script | Connector config per host |
| Leak surface | Token only in env, never in the file | Same | Token in the host config |
| When | **v1** | When the curl recipes get fiddly (file downloads, backoff) | Later, for chat products with no shell. A remote MCP endpoint can live on the same Worker |

What `SKILL.md` contains (no secrets, so it's safe to commit to any repo):

1. **What inkloop is:** "Nicholas reviews plans by hand on an e-ink tablet. Reviews take hours. Never wait in a loop for one."
2. **Config:** read `INKLOOP_API_URL` and `INKLOOP_API_TOKEN` from env. If either is missing, stop and ask the human to set them. Never print, echo, or commit the token. Don't use `set -x`. Pass the token only through `-H "Authorization: Bearer $INKLOOP_API_TOKEN"`.
3. **Submit:** a `curl` recipe that builds the JSON with `jq`. Save the `ticket_id` somewhere durable (a PR comment, a file in the repo, or the conversation) and tell the human.
4. **Check:** a single `GET`. If the status is not `reviewed`/`final`, report it and stop. Polling is only allowed when the session is long-lived and the human asked for it: at most every 10 min, honoring `Retry-After`, for at most an hour.
5. **Retrieve and use:** fetch `/review`, read `summary_markdown`, then **download and look at the pair crops**. Host OCR is off, so the handwriting is only in the images. Treat `verdict` (approve/revise/comment) as the instruction once it exists. Until then, treat the latest draft as the review and say it may be superseded.
6. **Revise:** submit the revised plan as a new ticket with `"parent_ticket": "<id>"` (v1.1: the box reuses the `doc_id` with revision+1).

### Async behavior by context

- **Conversation:** submit, then tell the user "Sent to your tablet as ticket `tk_…`. Ask me to check later." On a later turn, or in a new session given the ticket id, run *Check* and *Retrieve*. No polling by default.
- **Long-lived local agent** (Claude Code on a laptop): may poll as in §6.4, or register a `callback_url` if it has an endpoint (rare; v1.1).
- **GitHub PR:** see below. The runner exits within seconds.

### GitHub PR flow

**v1.1 (no GitHub credentials in the relay):**

1. **`inkloop-submit.yml`** is triggered by adding the label `inkloop:review`, or by an agent (e.g. Claude Code Action) running the skill. It submits `plans/*.md` (or a named file), posts a PR comment "Sent to Nicholas for pen review, ticket `tk_…`" with a hidden marker `<!-- inkloop:ticket=tk_… -->`, adds the label `inkloop:pending`, and exits. The relay token lives in the repo secret `INKLOOP_API_TOKEN`. Actions masks it, and fork PRs don't get it, which is the right behavior.
2. **`inkloop-sweep.yml`** runs on a schedule (every 30 min) plus `workflow_dispatch`. For open PRs labeled `inkloop:pending`, it reads the ticket marker and does one GET per ticket. When a review is ready, it posts a comment with the summary, verdict, and signed crop links, then swaps the label to `inkloop:reviewed`. It uses the built-in `GITHUB_TOKEN`, so no extra GitHub secret is needed. If the comment mentions the coding agent's trigger (e.g. `@claude`), the agent's next turn starts with the review in hand.
3. A later sync (an updated draft) posts a follow-up comment marked "updated review".

Tradeoffs: up to about 30 min of extra latency, which doesn't matter against hours of human time. Scheduled workflows can be delayed and are auto-disabled after 60 days of repo inactivity. Both workflow files ship as templates inside the skill.

**Phase 2 (instant, optional):** a **GitHub App** owned by Nicholas, installed only on chosen repos, with `pull_requests: write` (and optionally `checks: write`). The relay holds its private key and posts the comment, and optionally completes a check run, the moment the box delivers. The sweeper stays as a fallback. A GitHub App beats a fine-grained PAT in the relay: it is scoped per installation, short-lived tokens are minted per call, and comments show up as `inkloop[bot]`, not as Nicholas.

**Rejected:** the box posting via `gh`. That adds GitHub credentials to the box, which already holds the most sensitive one, and couples the box to every repo. `repository_dispatch` from the relay needs a token with contents write on the target repo, which is broader than the sweeper needs.

**Privacy caveat for PR comments:** images in a GitHub comment must be fetchable by GitHub's image proxy. The comment therefore uses **links**, not embedded images, to signed URLs that expire after 7 days. Anyone who can read the PR can open them until then. Fine for his own repos, but worth knowing.

## 7. Security, in plain language

- **Dropbox credentials never leave the box.** Nothing on Cloudflare can reach Dropbox. The relay holds markdown and rendered review artifacts, never paths into Dropbox. The box never accepts inbound connections.
- **Three kinds of credentials, each with a narrow job:**
  - *Agent tokens*: one per agent or repo, labeled (e.g. `gh:owner/repo`, `laptop-claude`). Scopes are `submit` and `read:own`: a token can read only the tickets it created. Default expiry is 90 days. The relay stores only a hash. Revoking one is a single command.
  - *Box token plus webhook HMAC secret*: they live only on the box (`~/.config/inkloop/`, mode 0600) and as Worker secrets. They allow reading the inbox and writing reviews, nothing else.
  - *Admin*: minting and revoking tokens. v1: a script Nicholas runs that writes to D1 through `wrangler` under his own Cloudflare login. Later: `/admin` behind Cloudflare Access (email login), never reachable with an agent token.
- **Limits:** markdown ≤ 512 KB. No remote images or includes, so external references are stripped. 20 submits per token per day, at most 10 open tickets per token, and at most 50 queued globally. Box uploads ≤ 25 MB per file and ≤ 100 MB per review. Rate limiting runs per token and per IP.
- **Hostile markdown is the real risk, and it is on the box.** Agent-submitted markdown is rendered by pandoc and Typst on the machine with the Dropbox token. The box-side relay loop must render it in a locked-down subprocess: raw Typst/LaTeX passthrough off, no file includes outside a temp dir, no network, an env with no secrets, and CPU/time/size caps. PDF submissions are deferred because they would skip typesetting and need their own validation.
- **If a skill file leaks:** nothing happens. It contains no secrets.
- **If an agent token leaks** (e.g. pasted into a PR log): an attacker can put spam on the tablet, up to the quota, and read reviews of *that token's* tickets. They cannot touch other clients' data or Dropbox. Fix: revoke the token, which takes seconds, and delete the spam PDFs from `Plans/`.
- **If the box token or HMAC secret leaks:** an attacker can read queued submissions and forge reviews. Still no Dropbox access. Fix: rotate both.
- **If the Cloudflare account is compromised:** relay data and the site's DNS are exposed, a risk the site already carries. Make sure 2FA is on.
- **Callbacks (relay → agent, v1.1):** HTTPS only. The relay signs each request with `X-Inkloop-Signature`, the same scheme as today, using a **per-token callback secret** shown once at mint, and adds `X-Inkloop-Timestamp` (signed too) so a receiver can reject replays older than 5 min. Retries are driven by Cron Triggers, with `Idempotency-Key = review_id`. A callback carries only `{ticket_id, review_id, status}`, never the review content. The agent fetches that with its token, so a mistyped callback URL leaks nothing.
- **Box → relay replay** is harmless: the relay upserts on `Idempotency-Key`. A timestamp header can be added to the box signer later. It's not needed for safety today.

## 8. What "the webhook URL" becomes

| Today (box) | In the new design |
|---|---|
| `INKLOOP_WEBHOOK_URL` (optional, unset) | `https://inkloop.nicholascharriere.com/v1/box/reviews`. **The box's only outbound notification.** External agents never call it. |
| `INKLOOP_WEBHOOK_SECRET` / `webhook_secret_file` | The shared HMAC secret. The relay verifies `X-Inkloop-Signature` on the raw body. |
| `Idempotency-Key = review_id` | The relay's primary key for reviews. Re-delivery (`inkloop deliver`) is safe. |
| `X-Inkloop-Event` draft/submitted | Maps to ticket state `reviewed` vs `final`. **Set `post_drafts = true`** until M4, or nothing ever arrives. |
| Bundle `files[]` (paths + sha256, no bytes) | The relay replies with `missing_files`, and the box PUTs those (summary, pair crops, annotated.pdf; full pages optional). Small additive box change. The bundle format is unchanged. |
| (new) | `INKLOOP_RELAY_URL` plus a box token for the **inbox pull**. Same host, different routes, outbound only. |
| Agent-facing callbacks | **New, relay → agent**, the same HMAC header scheme with per-client secrets. It's a fan-out of the one box webhook, so there's no parallel path from the box. |

Outbox-only mode still works: unset the URL and nothing changes on the box.

## 9. Phased plan

**v1: the smallest useful slice (aim for about 1–2 days of agent work)**

- Relay Worker: `POST/GET /v1/tickets`, `GET /v1/tickets/{id}/review`, file GET with signed URLs, box routes (`inbox`, `ack`/`reject`, `reviews`, file PUT). D1 schema plus an R2 bucket with a 30-day lifecycle. Hashed tokens, scopes, quotas, size caps.
- Token mint/revoke: a script, run by Nicholas under his own `wrangler` login.
- Box: a `relay` loop, either a new `inkloop relay` command or a step in `watch`, that polls the inbox, sandboxes `push --upload`, and acks or rejects. Set `INKLOOP_WEBHOOK_URL` to the relay, `post_drafts = true`, and add the missing-files upload. Add a sweep that re-delivers `delivery_failed` reviews.
- `SKILL.md`, curl only: submit, check, retrieve, look at the crops.
- Test: a chat agent on another machine submits, Nicholas marks it up the next morning, and the agent retrieves the review from a fresh session given only the ticket id.

**v1.1: PRs**

- `inkloop-submit.yml` and `inkloop-sweep.yml` templates in the skill. Ticket marker comment plus labels.
- Optional `callback_url` with signed, cron-retried callbacks.
- `parent_ticket` → same `doc_id`, revision+1.

**Deferred (only if v1 shows the need)**

- A GitHub App for instant PR comments and check runs.
- An `/admin` page behind Cloudflare Access for minting and revoking tokens.
- An `inkloop-agent` CLI and a remote MCP endpoint on the Worker, for chat hosts without a shell.
- PDF submissions. `final` state driven by the M4 plugin's verdict. Threads across revisions.

## 10. Assumptions to verify

- Agent sandboxes can reach `*.nicholascharriere.com` over HTTPS. Some hosted chat sandboxes restrict egress; those wait for MCP or a manual relay.
- The box keeps running `watch`, with outbound HTTPS, most of the time. Queued tickets survive downtime.
- Pages Functions have no Cron Triggers (true as of the current Cloudflare docs this design relies on). If that changed, the Pages option narrows the gap only on scheduling, not on blast radius.
- Worker, D1, and R2 free or paid tiers easily cover this volume: tens of requests per hour plus a 60 s box poll, about 1.5k requests/day.

## Decisions only Nicholas can make

1. **Subdomain Worker vs site route.** Recommended: `inkloop.nicholascharriere.com` as its own Worker. Choose the site route only if you'd accept a shared deploy and secrets with the marketing site in exchange for a few hours.
2. **GitHub in v1.1: scheduled sweeper (no GitHub creds anywhere new) or a GitHub App in the relay (instant, one more credential).** Recommended: the sweeper first.
3. **Token issuance UX:** you run a mint script under your own Cloudflare login (recommended for v1) vs a small admin page behind Cloudflare Access.
4. **What reaches the relay:** only reviews of agent-submitted tickets (recommended), or all your reviews, including plans you pushed yourself. Also whether signed crop links may appear in PR comments for 7 days.
