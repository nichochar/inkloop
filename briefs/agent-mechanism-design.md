# inkloop: a box-free design, with Cloudflare as the stateful system and the Dropbox client

*This is a design document only. Written 2026-11-29 for Nicholas, and it changes no code. Cloudflare and Dropbox facts were checked against the official docs on 2026-11-29; the links are in [Sources](#sources).*

Labels: **[doc]** means I read it in an official doc today. **[code]** means I read it in our repo. **[unverified]** means a working assumption to check while building.

## TL;DR

- **Cloudflare replaces the inkloop box completely.** It holds the inbox and outbox, the tickets, and the **Dropbox refresh token**, and it is the only Dropbox client. No computer of yours or mine needs to be on.
- **Three Workers on one Cloudflare account, each with a narrow job:**
  1. **`inkloop-api`** is public at `inkloop.nicholascharriere.com`. It serves the agent API (tickets, reviews, signed file links) and receives the Dropbox webhook. It holds **no Dropbox credential**.
  2. **`inkloop-sync`** is private: it has no route, and only a service binding can reach it. It holds the Dropbox token as a Worker secret. It runs a **Durable Object (DO)** that owns the Dropbox cursor, the debounce, and dedupe, plus a **10-minute Cron** full scan as a safety net.
  3. **`inkloop-render`** is a **Cloudflare Container** running **our existing Python package** with pandoc, Typst, supernotelib, PyMuPDF, and scipy. It gets bytes in and returns bytes out. It holds **no secrets** and never talks to Dropbox.
- **Typesetting stays pandoc + Typst** with the tuned `plan.typ`, inside the Container. **`.mark` parsing stays supernotelib + our `markrender`/`regions` code**, also inside the Container. No rewrite in TypeScript or WASM.
- **Change detection:** a Dropbox webhook "pokes" the sync DO, which then runs `list_folder/continue` on its stored cursor. This replaces longpoll. A Cron full scan every 10 min is the backstop, as today.
- **Needs:** **Workers Paid** (minimum $5/month; Containers require it [doc]); a **new Dropbox app dedicated to Cloudflare**; and deploy tokens **scoped per Worker**, so agents can deploy `api` and `render` but **only you (or a CI job you approve) can deploy `inkloop-sync`**.
- **Effort:** about **2 to 3 weeks of agent work** in four phases, plus **about 1 to 2 hours of your time**, spread across setup and the cutover check. The box can shadow-run during cutover if you want. That is optional and temporary.

---

## Previous design (v1, box as the Dropbox client)

v1 is archived at [`agent-mechanism-design-v1-box-relay.md`](agent-mechanism-design-v1-box-relay.md). In v1, a Cloudflare Worker was only a relay for tickets and review files. The inkloop Linux box stayed the only Dropbox client: it polled the relay outbound, ran `inkloop push`, and POSTed reviews back through `INKLOOP_WEBHOOK_URL`. v1's main argument was to keep the Full Dropbox token off anything internet-facing.

**Why we moved on:** you don't want the system to depend on the inkloop box ("your computer"). In v1 the box was a single point of failure: a reboot, a sleep, or a lost machine stops every review. You asked for another computer, meaning your website or another Cloudflare app, to be the stateful one, with the Dropbox sync running inside it. This document makes that the baseline. It accepts the security cost of the move and puts the mitigations that actually reduce risk in its place (§4).

---

## 0. What we keep from today (read from the repo)

- **`inkloop push`** runs `pandoc -f gfm -t typst`, wraps the result in `templates/plan.typ`, runs `typst compile`, and stamps the doc id into the PDF metadata. The page is 460.8×614.4 pt, with a 110 pt right margin and Literata as the body font. [code: `typeset.py`, `plan.typ`]
- **Rendering** is supernotelib 0.7.3 for the mark layer, PyMuPDF for page raster, composite, annotated PDF, and anchor words, and numpy, scipy (`ndimage`), and Pillow for regions and crops. Host OCR is off, so the handwriting lives only in the crop images. [code: `markrender.py`, `regions.py`]
- **`import supernotelib` eagerly imports its converter**, which pulls in `potrace`, `svgwrite`, `svglib` (which needs **lxml**, a C extension), and **reportlab**. This matters for §2. [code: installed `supernotelib/converter.py`]
- **Watcher semantics carry over as-is:** a recursive cursor on `/Supernote/Document`, a 90 s debounce, zero-byte `.mark` files skipped, idempotency on `(doc_id or path, sha256(mark), request path)`, and the host only **reads** under `/Supernote`, except for creating new plan PDFs. [code: `watcher.py`, PLAN.md §2]
- **Review bundle** `inkloop.review.v1`: a manifest, inline `summary_markdown`, and `files[]` entries with sha256. `review_id = <doc_id>-r<rev>-<ts>`. [code: `outbox.py`, `webhook.py`]
- **Dropbox auth** is OAuth code flow with **PKCE, with no app secret**. The scopes are `files.metadata.read`, `files.content.read`, and `files.content.write`. The allowlist `/Supernote` and `/Inkloop` is enforced in our code. [code: `auth.py`, `dropbox_io.py`, `docs/dropbox-credentials.md`]

The Python package stays the **single source of truth** for typesetting and rendering. It now runs in a Container instead of on the box. Tests and local runs keep working on any dev machine.

---

## 1. Typesetting markdown → Manta PDF without the box

| | **Typst WASM in a Worker** | **Browser Run (formerly Browser Rendering): HTML/CSS → PDF** | **Container running our pipeline** |
|---|---|---|---|
| Keeps `plan.typ` | Yes for Typst. **But pandoc has to be replaced**: there's no pandoc in a Worker, so we'd need a pandoc-WASM build or a Typst-native markdown package [unverified, both] | **No.** The typography would have to be rebuilt in CSS (page size via `@page`, margins, fonts, code tint) | **Yes, byte-for-byte the current output** |
| Fit within limits | The compiler WASM is about **7.62 MB gzipped**, plus about 4.4 MB of base fonts [doc: typst.ts]. That's under the **64 MiB** Worker size limit [doc]. Risks: the **1 s Worker startup limit** and **128 MB memory** [doc] with WASM plus fonts, which nobody I found has published numbers for [unverified] | Free: 10 min/day. Paid: 10 h/month included, then $0.09/h [doc] | Instance sizes range from `lite` (1/16 vCPU, 256 MiB) to `standard-4`. Image ≤ instance disk [doc] |
| CPU | Paid: 30 s by default, configurable to 5 min [doc]. Fine | n/a | Not the constraint |
| Work | Medium: port the pandoc step, bundle fonts, then fight the startup and memory limits | Medium to high: rebuild the template and re-tune it on the device | **Small: a thin HTTP wrapper around `typeset.py`** |
| Plan | Paid (for the CPU) | Free or Paid | **Paid only** [doc] |

**Recommendation: Container.** It is the only option that keeps the exact e-ink typography we already tuned on the Manta, and it reuses pandoc. Typst-WASM in a Worker is a reasonable **later** optimization if we ever want to remove the Container. The real blocker there is pandoc, not Typst. Browser Run is rejected because it throws away the template.

## 2. Parsing `.mark` and rendering ink → PNG crops

| | **Port to TS/WASM** | **Python Workers (Pyodide)** | **Container running our package** |
|---|---|---|---|
| Feasibility | Possible: decode the `.mark` layers ourselves (the format is known from supernotelib and obsidian-supernote-annotations), use pdf.js or PDFium-WASM for the page raster, and write our own connected components | **Not as-is.** Python Workers support "pure and PyEmscripten Python packages" plus packages in Pyodide [doc]. Pyodide includes **numpy, scipy, Pillow, lxml, svgwrite**, but **not PyMuPDF and not reportlab** [doc: Pyodide package list]. We use PyMuPDF throughout, and supernotelib imports reportlab at import time [code]. Cloudflare says WASM package support is "still in early stages" [doc] | **Works**: it's the same code and the same tests as today |
| Limits | 128 MB per isolate [doc]. One 1920×2560 RGBA page is about 19.7 MB raw, and label arrays add more. That's tight but doable in TS | The same 128 MB, plus Pyodide's own footprint. Very tight with scipy [unverified] | `basic` = 1 GiB, `standard-1` = 4 GiB [doc] |
| Fidelity risk | **High.** The 3.31.45 fixture parsing, `placement()`, and the region-split heuristics were tuned in Python against real fixtures and would all need re-verification | Medium to high: a PyMuPDF replacement plus a patched supernotelib import | **None** |
| Effort | **About 2 to 4 weeks** of agent work, plus a second implementation to keep in sync | 1 to 2 weeks with an uncertain outcome | **About 1 day** (shared with §1) |

**Recommendation: Container**, the same image as §1. One `inkloop-render` image exposes two endpoints, `POST /typeset` and `POST /render`. Pyodide doesn't work today without replacing PyMuPDF and patching supernotelib's imports, and a full TS port costs weeks while adding fidelity risk. Revisit only if Containers turn out to be unreliable or expensive in practice.

**Cost sanity check.** Containers bill only while running, and they sleep after an idle timeout [doc]. Workers Paid includes 25 GiB-hours of memory and 375 vCPU-minutes per month [doc]. At about 50 renders a month with roughly 2 minutes awake each on `basic` (1 GiB), that's under 2 GiB-hours. **We expect to stay inside the $5 minimum** [estimate]. Cold start time isn't documented, so we'll measure it [unverified]. Seconds of cold start don't matter against hours of human review time.

## 3. Dropbox from Cloudflare (the baseline)

### Credential

- **Create a new Dropbox app** (e.g. `inkloop-cloud`): Scoped, **Full Dropbox**, PKCE, with the same three scopes. You mint a new refresh token for it once. A separate app from the box's lets you **revoke Cloudflare's access on its own** in Dropbox's connected-apps page, and it gives the webhook its own app (the webhook URL is configured per app).
- **An App Folder app is not possible.** The Manta syncs to **`/Supernote` at the Dropbox root**, and an App Folder app only sees `/Apps/<name>/`. This is the same reason as today.
- The refresh token is stored as a **Worker secret on `inkloop-sync` only** (`wrangler secret put DROPBOX_REFRESH_TOKEN`), along with `DROPBOX_APP_KEY`. Values aren't viewable after they're set [doc]. It never goes in D1, R2, source code, or `inkloop-api`.
  - **Secrets Store** (account-level, bindable to Workers) is still **open beta** [doc]. Use per-Worker secrets for v1.
- Short-lived access tokens are refreshed with `grant_type=refresh_token` plus `client_id`, with no secret thanks to PKCE [code/docs, as today]. They're cached in DO memory until they expire.

### Allowlist, ported into TypeScript

- Every Dropbox call goes through one function that normalizes the path (NFC, lowercase compare, no `..`) and rejects anything outside `/Supernote` or `/Inkloop`. **No call ever lists `/`.** The tests from `test_dropbox_io.py` get ported alongside it.
- Writes are restricted further: new PDFs only into `/Supernote/Document/Plans/`, using `mode: add` with no overwrite. The other allowed writes are `/Inkloop/sources/` and `/Inkloop/outbox/`. Nothing else under `/Supernote` is ever written, moved, or deleted.

### Change detection: webhook first, cursor always

The Dropbox webhook doc says verification is a `GET ?challenge=…` that you echo back as `text/plain` with `nosniff`. Notifications are `POST {list_folder:{accounts:[…]}, delta:{users:[…]}}` and **do not include the file changes**. Each POST carries `X-Dropbox-Signature`, an HMAC-SHA256 of the body **keyed with the app secret**. You must answer within 10 s. Retries last about 10 minutes, and a webhook with too many failures gets disabled. Dropbox recommends acknowledging fast, queueing the work, and calling `list_folder/continue` with your stored cursor while guarding against concurrent processing [doc].

So the webhook is just a **"something changed in your account" doorbell**. The flow:

1. **Setup:** `files/list_folder/get_latest_cursor` on `/Supernote/Document` (`recursive: true`) gives a cursor, which is stored in the DO, followed by one full scan to catch marks that predate it. (Same as `ensure_cursor()` today.)
2. **Webhook:** `inkloop-api` `GET /dropbox/webhook` echoes the challenge. On `POST /dropbox/webhook`, it passes the raw body and signature to `env.SYNC.poke(body, sig)` over RPC and returns `200` right away.
3. **Poke** (in the sync DO): verify the signature if the app secret is configured (see below), set a `dirty` flag, and set an alarm a few seconds out if none is pending. Duplicate and burst webhooks collapse into a single alarm.
4. **Alarm:** loop `files/list_folder/continue(cursor)` while `has_more`, **persisting the cursor after every page**. Filter for `*.pdf.mark` (and later `Inkloop/requests/*.json`) and update `pending[path].last_change`. Re-arm the alarm at the earliest `last_change + 90 s` (the debounce).
5. **Cursor reset** (Dropbox returns a `reset` error): get a new cursor and do a full scan. Per-mark idempotency makes the rescan harmless.
6. **Safety net:** a **Cron trigger every 10 min** on `inkloop-sync` calls `poke()` and a full `list_folder` scan of `/Supernote/Document/Plans`, comparing each file's `rev` against the DO's `seen` table. This covers a disabled webhook, missed deliveries, and Cron delays. Cron Triggers have minute granularity, Paid allows 1,000 per account, and the docs make no timing guarantee [doc].

**Webhook signature.** Verifying it needs the **app secret**, which our PKCE setup otherwise never uses. **Correctness doesn't depend on it:** a forged POST can only cause one extra coalesced `list_folder/continue`, so it reads no data and writes nothing. Recommendation: store the app secret as a second secret on `inkloop-sync` only (never on `api`), verify there, and drop invalid pokes. Also rate-limit `/dropbox/webhook` at the edge.

### Serialization: why a single Durable Object

- There is **one DO instance per Dropbox account** (`idFromName("dropbox:<account_id>")`). It owns the cursor, `pending`, `seen(path, rev, sha256)`, and `jobs(mark_key, state, lease_until)` in its SQLite storage.
- **Only one `alarm()` runs at a time per object**, and alarms are at-least-once with retries [doc]. All Dropbox pulls and all render dispatches happen inside `alarm()`, so two webhooks can't run two pulls at once.
- **Idempotency still matters, because alarms can repeat.** Before rendering a mark, insert `jobs(mark_key = doc_id|path + sha256(mark))`. If the row exists and is `done`, or `running` with a live lease, skip it. Then render, write results, and mark the row `done`. This is exactly today's rule. A crashed job's lease expires and the next alarm retries it.
- **Queues are not needed in v1.** At about a dozen marks a day, one DO is plenty. If renders get slow enough to stall the alarm loop, add a **Queue** between the DO and the renderer and keep the DO as the dedupe authority [option].

### Sync data flow

```
Manta ⇄ Dropbox ──webhook──▶ inkloop-api /dropbox/webhook ──RPC poke──▶ inkloop-sync (DO)
                                                                          │ list_folder/continue (cursor)
                                                                          │ download PDF + .mark + /Inkloop/sources/<id>.md
                                                                          ▼
                                                     inkloop-render (Container)  POST /render  → review tar
                                                                          │
                     R2 reviews/<review_id>/…  ◀──────────────────────────┤
                     D1 reviews + ticket status ◀─────────────────────────┤
                     Dropbox /Inkloop/outbox/<doc_id>/<review_id>/ ◀──────┘   (your archive, as today)
```

The DO is the only code that talks to Dropbox. The Container receives the bytes over the call and has no network access to Dropbox. Outbound bodies from a DO or Container are capped at 100 MiB by default [doc], far above our sizes.

## 4. Security tradeoff: a Full Dropbox token on Cloudflare

**What changes compared with v1.** v1 kept the Full Dropbox credential on a machine with no inbound connections. Now it lives in Cloudflare, on an account that also serves internet traffic. **A leaked Worker secret is a Full Dropbox credential, with read and write access to the whole account.** The allowlist is our code, not a token scope, and nothing below changes that. What we can control is **which code and which people can get to the secret**.

### What actually reduces blast radius

1. **Separate Workers, with the token on one of them.** `inkloop-sync` has **no route and no `workers.dev` URL**, and other Workers reach it only through a service binding [doc: service bindings let you deploy a Worker "not reachable via the public Internet"]. The internet-facing parser of agent JSON, bearer tokens, and webhook bodies is `inkloop-api`, which **has no Dropbox secret in its `env`**. A bug in `api` can't read a secret that isn't bound to it.
2. **A narrow RPC surface from `api` to `sync`.** There are two methods, `submit(ticket_id)` and `poke(raw_body, sig)`. Neither takes a path or returns Dropbox data. `sync` reads the markdown from R2 itself, by ticket id. Even a fully compromised `api` can only ask `sync` to typeset a ticket that exists or to re-check the cursor.
3. **Hostile input never meets the token.** Agent markdown goes through pandoc and Typst, and the `.mark` bytes through the parsers, **inside the Container, which has no secrets**. This is better than v1, where hostile markdown was rendered on the machine holding the token. We'll also check whether the Container can run with outbound internet disabled [unverified].
4. **Per-Worker deploy authority.** This is the biggest real control. Anyone who can **deploy code to `inkloop-sync`** can read its secret: they just deploy a version that sends `env` somewhere. Cloudflare API tokens support **resource-level scoping to an individual Worker**, and deploying an existing Worker requires the **Editor** role scoped to it [doc]. So:
   - **Agent deploy token:** Editor on `inkloop-api` and `inkloop-render` only, plus D1 and R2 for those. **No permissions on `inkloop-sync`.**
   - **`inkloop-sync` deploys:** either you run `wrangler deploy` under your own login, or a GitHub Actions job behind an environment that **requires your approval**. That Worker should rarely change once it's stable.
5. **Least scopes in Dropbox:** `files.metadata.read`, `files.content.read`, `files.content.write`, and nothing for sharing or account info. This rules out sharing links and account changes, but **not** reading or overwriting any file.
6. **Revocability:** the dedicated Dropbox app means one click in Dropbox revokes Cloudflare's access, separately from everything else. To rotate: re-run PKCE, `wrangler secret put`, then revoke the old token.
7. **Account hygiene:** 2FA on Cloudflare (your DNS already depends on it), **Cloudflare Access** on any `/admin` route, and no Global API Key anywhere.

### What only *feels* better

- **The allowlist.** It stops *our* bugs from wandering. It doesn't stop someone who has the token.
- **Secrets Store instead of a Worker secret.** It is centralized, but it's still readable by code bound to it, and it's still in beta.
- **Webhook signature verification.** It's good hygiene, but forged pokes were already harmless.
- **"It's a private Worker."** That protects against the internet. It does nothing against anyone with deploy rights to it.

### Residual risk, stated plainly

The token can now be read by (a) whoever can deploy `inkloop-sync`, (b) anyone who takes over your Cloudflare account, and (c) Cloudflare itself. With item 4 in place, (a) is just you. (b) was already a risk to your site and DNS. If that's not acceptable, the remaining lever is **a dedicated Dropbox account** used only for Supernote sync, so the token's "Full Dropbox" covers only plans and ink. That's Decision 2.

### Other credentials (carried over from v1, unchanged in spirit)

- **Agent tokens:** per agent or repo, `submit` + `read:own`, 90-day default expiry. They're stored hashed in D1 and can be revoked in seconds. A leaked one allows spam up to the quota and reading that token's own tickets. **It never gives Dropbox access.**
- **No box token and no box HMAC.** They disappear because there's no box.
- **Limits:** markdown ≤ 512 KB with remote images and includes stripped, 20 submits per token per day, at most 10 open tickets per token, and rate limits per token and per IP on `api`.

## 5. The rest of the system (carried over from v1, updated)

### Storage

- **D1 `inkloop`** (bound to `api` and `sync`): `tokens`, `tickets`, and `reviews` (the review manifest JSON). D1 is strongly consistent, which tickets need.
- **R2 `inkloop-artifacts`** (bound to `api` and `sync`): `submissions/<ticket_id>/plan.md`, `plans/<doc_id>.pdf`, and `reviews/<review_id>/{summary.md, crops/*, annotated.pdf}`. A lifecycle rule deletes blobs after 30 days. Never public.
- **Sync DO SQLite** (private to `sync`): the cursor, `pending`, `seen`, `jobs`, and the cached access token. KV isn't used.
- **Dropbox `/Inkloop/outbox/`** keeps receiving the full review dir, so your existing archive stays in one place.

### Flow, end to end

```
1. Agent  POST /v1/tickets {title, markdown, source}  → 201 {ticket_id, status:"queued"}
          api: R2 put plan.md, D1 insert, ctx.waitUntil(SYNC.submit(ticket_id))
2. sync   render.typeset(md) → PDF → Dropbox upload /Supernote/Document/Plans/<date>--<slug>--<doc_id>.pdf (mode:add)
          + /Inkloop/sources/<doc_id>.md → D1 ticket "on_device"   (Cron retries tickets stuck in "queued")
3. You    sync the Manta, annotate, sync again (hours later)
4. Dropbox webhook → api → SYNC.poke → DO alarm → cursor → debounce 90 s → render.render(pdf, mark, md)
          → R2 + Dropbox outbox + D1 review (keyed by review_id) → ticket "reviewed"
5. Agent  GET /v1/tickets/{id} → GET /v1/tickets/{id}/review → summary_markdown + signed crop URLs
```

Ticket states, the API shapes, and "ticket ≠ review_id" are the same as v1. Several draft reviews per plan are possible until the M4 plugin's verdict produces `final`. **Drafts are always recorded** now, because no `post_drafts` gate is needed: the review goes straight into D1. Reviews of plans you pushed by hand are rendered and archived to Dropbox as today, but no agent can see them.

### API sketch (shapes only)

```
# inkloop-api (public)
POST /v1/tickets                     Bearer agent token, scope submit
GET  /v1/tickets/{id}                scope read (own)      → status, doc_id, reviews[]
GET  /v1/tickets/{id}/review         → summary_markdown, verdict, files[{path,url}]
GET  /v1/files/{signed}              signed R2 link, 24 h (7 d for PR comments)
GET|POST /dropbox/webhook            challenge echo | poke (no auth; harmless by design)
/admin/*                             Cloudflare Access only (later)

# inkloop-sync (no route; RPC via service binding)
submit(ticket_id) → void             poke(raw_body, signature) → void
# inkloop-render (Container; reached only from sync)
POST /typeset  {markdown, title, doc_id, revision} → application/pdf
POST /render   multipart {pdf, mark, source.md, meta} → application/x-tar (review dir)
```

### What happens to `INKLOOP_WEBHOOK_URL`

- **It is no longer a production setting.** In v1 it was the box's single outbound notification to the relay. Now the producer and the relay are **the same Cloudflare system**: `sync` writes the review into D1 and R2 directly. That's an internal write, not an HTTP hop. You could optionally route it as an RPC `api.ingestReview(bundle)` if we'd rather `sync` not write `reviews` itself.
- **The `inkloop.review.v1` bundle format stays.** It's what `render` returns in its tar and what D1 stores. Agent-facing callbacks (v1.1) are signed with the same `X-Inkloop-Signature` scheme and per-token secrets, and `Idempotency-Key = review_id` is still the primary key.
- **The Python `webhook.py` stays** for local and dev use and for the optional bridge (Phase 4), where the box POSTs to a temporary internal route on `api`.

### Skill, PR flow, GitHub

These are unchanged from v1. Agents use a curl-only `SKILL.md` with `INKLOOP_API_URL` and `INKLOOP_API_TOKEN`, submit and get a ticket, and never wait for the pen. For PRs, `inkloop-submit.yml` posts a ticket marker comment, and the scheduled `inkloop-sweep.yml` posts the review using `GITHUB_TOKEN`. Later, a GitHub App owned by `api` can post instantly; it's a separate credential, and it never shares a Worker with the Dropbox token. The skill's privacy note still applies: PR comments link to signed crop URLs that expire, and they never embed the images.

## 6. Phased plan and effort

These are agent-days of focused work, with your time listed separately. The estimates assume no surprises from Containers, which is the main unknown.

| Phase | What | Agent effort | Your part |
|---|---|---|---|
| **0. Accounts** | Turn on Workers Paid. Create the scoped deploy tokens. Create the custom domain `inkloop.nicholascharriere.com` in the dashboard, so the agent token needs no zone permissions | 0.5 day writing the checklist | **About 30 min** |
| **1. `inkloop-render` Container** | A Dockerfile with Python 3.12, uv, our package, pandoc, Typst, and the fonts (Literata, mono). Add a small `inkloop serve` HTTP entrypoint for `/typeset` and `/render`. Golden tests: Container output equals local output on the 3.31.45 fixture and the sample plan. Measure cold start and memory, then choose `basic` or `standard-1` | **2 to 3 days** | None |
| **2. `inkloop-sync`** | A fetch-based Dropbox client in TS (token refresh, `get_latest_cursor`, `list_folder`/`continue`, download, upload with `mode:add`), the allowlist and its ported tests, the DO (cursor, debounce alarm, `seen`, job leases), Cron full scan, R2/D1/outbox writes, typeset-and-upload for tickets. **First real run in shadow mode:** write to R2 only, never to `/Supernote` | **4 to 6 days** | **About 20 min:** create the `inkloop-cloud` Dropbox app, run PKCE once, `wrangler secret put` under your login |
| **3. `inkloop-api`** | Tickets, reviews, signed links, token mint/revoke script, `/dropbox/webhook`, rate limits, `SKILL.md`. Register the webhook URL in the Dropbox console | **2 to 3 days** | **About 5 min:** paste the webhook URL into the Dropbox app |
| **4. Cutover** | Shadow: the box `watch` (if it's still running) and Cloudflare both process the same marks, and we diff the outputs for a few real reviews. Then enable Plans uploads from Cloudflare and stop the box service. **The box bridge is optional and temporary.** Skip it if the fixture golden tests are enough for you | **1 to 2 days** | **About 30 min:** annotate one or two real plans, approve the cutover |
| **v1.1** | PR workflows, callbacks, `parent_ticket` → revision+1 | 2 days | Add the repo secret per repo |

**Total: about 10 to 16 agent-days, so 2 to 3 calendar weeks.** Your time is about 1 to 1.5 hours plus normal reviewing. The biggest schedule risks are Container provisioning and deploy auth (see below) and porting the Dropbox client and allowlist correctly. The rendering pipeline itself carries no rewrite risk.

### What I need from you

1. **Cloudflare plan: Workers Paid.** The docs give a "minimum charge of $5 USD per month for an account" [doc]. It includes 10M requests and 30M CPU-ms per month, CPU up to 5 min per request or Cron (the default is 30 s), 1,000 Cron Triggers, Durable Objects (1M requests and 400k GB-s included), Queues (1M ops), and **Containers (Paid only**; 25 GiB-h memory, 375 vCPU-min, 200 GB-h disk included). Browser Run includes 10 h/month on Paid, but we don't use it. D1 and R2 have their own included tiers [doc: pricing]. Containers became generally available on 2026-04-13 [doc: changelog], so there's nothing to request. Upgrading to Paid is the enablement step. *Assumption:* there's no extra account-level Containers toggle. The first deploy takes "several minutes" to provision [doc].
2. **Deploy credentials.** Use **account-owned API tokens** with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` [doc]. Never your password, and never the Global API Key.
   - Creating a new Worker requires **Admin** at the Workers product scope, while deploying an existing one requires **Editor** on that Worker [doc]. So **you create the three Workers once** (an empty `wrangler deploy` under your login, or via the dashboard). After that, the **agent token** gets Editor on `inkloop-api` and `inkloop-render`, D1 edit, and R2 edit. That's narrower than the "Edit Cloudflare Workers" template, which grants Workers Scripts, KV, R2, Routes, and Tail write account-wide [doc].
   - **Containers push permission is unclear.** The docs don't name the permission needed to push images, and a community report shows a Containers-scoped token still failing [unverified]. Fallback: you run the first Container deploy under your own `wrangler login`, and we sort out the token afterwards.
   - **The Cloudflare MCP/plugin** is fine for the agent to *read* (logs, D1 queries) under the same scoped token. **Deploys go through wrangler** with that token.
   - **Docker is needed wherever the Container is built and deployed** [doc]. That's GitHub Actions or the agent's dev machine, not the box.
3. **Who runs `wrangler deploy`:** the **inkloop agent** deploys `api` and `render`. **You, or a GitHub Actions job you approve**, deploy `sync`. **Bloggy is not involved**: this stays off the site repo and the site's Pages project, and the site only links to it.

## 7. Assumptions to verify (flagged)

- That `wrangler` can deploy the Container with a scoped token (see above), and whether the Container can have outbound internet disabled.
- Container cold start and memory on the real fixture (target: `basic`, 1 GiB).
- The DO alarm handler's wall-clock budget is enough for a slow render. If not, add a Queue (§3).
- Dropbox webhooks work for a PKCE-only development app with one connected user (I expect so; the doc only requires `files.metadata.read` for scoped apps).
- Pricing figures are from today's docs. Workers Logs pricing changes on 2026-12-01 [doc], which is irrelevant at our volume.
- Agent sandboxes can reach `*.nicholascharriere.com` over HTTPS.

## Decisions only you can make

1. **Accept Workers Paid (≥ $5/month)?** It's required for Containers, and therefore for keeping pandoc, Typst, and supernotelib unchanged. The alternative is a 2 to 4 week TS/WASM rewrite with fidelity risk. **Recommended: yes.**
2. **Where the Full Dropbox token points:** your main Dropbox account, using a new dedicated `inkloop-cloud` app (recommended, revocable on its own), **or** a separate Dropbox account used only for Manta sync, which limits what a leaked token can reach and costs some setup on the Manta.
3. **Deploy authority over `inkloop-sync`,** the Worker that can read the token: **you only** (wrangler under your login), **or** a GitHub Actions job gated on your approval. **Recommended: you only until it's stable, then CI with approval.** Agents never get it.
4. **Cutover:** run the box in shadow mode for a week and compare outputs (safer), **or** switch straight to Cloudflare once the golden tests pass (faster, and the box can be retired right away).

## Sources

Cloudflare (all read 2026-11-29):
- Workers limits (64 MiB size, 128 MB memory, CPU 30 s default / 5 min max, 1 s startup, Cron 15 min wall, account limits): https://developers.cloudflare.com/workers/platform/limits/
- Workers pricing (Paid $5/month minimum; DO, Queues, Containers, D1, R2, KV, Workflows tiers): https://developers.cloudflare.com/workers/platform/pricing/
- Containers overview ("Available on Workers Paid plan"): https://developers.cloudflare.com/containers/
- Containers limits (instance types, image size): https://developers.cloudflare.com/containers/platform-details/limits/
- Containers pricing (active-time billing, sleep): https://developers.cloudflare.com/containers/pricing/
- Containers get-started (Docker needed for deploy, provisioning delay): https://developers.cloudflare.com/containers/get-started/
- Containers GA, 2026-04-13: https://developers.cloudflare.com/changelog/post/2026-04-13-containers-sandbox-ga/
- Python Workers and packages: https://developers.cloudflare.com/workers/languages/python/ , https://developers.cloudflare.com/workers/languages/python/packages/
- Browser Run (formerly Browser Rendering): https://developers.cloudflare.com/browser-rendering/ , pricing https://developers.cloudflare.com/browser-run/pricing/
- Service bindings: https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/
- Durable Object alarms: https://developers.cloudflare.com/durable-objects/api/alarms/
- Cron Triggers: https://developers.cloudflare.com/workers/configuration/cron-triggers/
- Worker secrets: https://developers.cloudflare.com/workers/configuration/secrets/ ; Secrets Store (open beta): https://developers.cloudflare.com/secrets-store/
- Workers authorization (per-Worker resource scoping, Editor vs Admin): https://developers.cloudflare.com/workers/authorization/
- API token templates ("Edit Cloudflare Workers" contents): https://developers.cloudflare.com/fundamentals/api/reference/template/
- CI deploy env vars: https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/

Dropbox:
- Webhooks (challenge, signature with the app secret, 10 s, retries, cursor pattern): https://docs.dropboxapi.com/dropbox-api/docs/webhooks
- HTTP API (`list_folder`, `list_folder/continue`, `get_latest_cursor`, upload `mode`): https://www.dropbox.com/developers/documentation/http/documentation
- OAuth / PKCE: https://docs.dropboxapi.com/dropbox-api/docs/oauth

Other:
- Pyodide built-in packages (numpy, scipy, Pillow, lxml yes; PyMuPDF, reportlab no): https://pyodide.org/en/stable/usage/packages-in-pyodide.html
- typst.ts asset sizes: https://myriad-dreamin.github.io/typst.ts/cookery/get-started.html
- Community report on Containers token auth (unanswered): https://www.answeroverflow.com/m/1410972523062890697
