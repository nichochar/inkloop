# inkloop — proposed solution (box-free design)

**Product:** inkloop
**Owner:** Nicholas Charriere

This document describes **one proposed way** to satisfy the inkloop requirements. It is not the spec. The requirements live in a separate document, *inkloop — core idea and requirements* (`docs/spec-core-idea-and-requirements.md`), and are cited here by ID (`FR-`, `NFR-`, `SEC-`, `PLAT-`, `OOS-`, `SC-`, `Q`).

In one sentence: inkloop lets any AI agent submit a markdown plan, typesets it for Nicholas's Supernote Manta e-ink tablet, delivers it through the Dropbox folder the tablet already syncs, detects his handwritten annotations when he syncs, and returns a review (summary text plus images of each mark and each mark+note pair) that the agent fetches later with a ticket.

**Labels.** **[doc]** = checked against official Cloudflare or Dropbox documentation during this project. **[code]** = observed in the existing inkloop code or its test run on a real annotation file. **[unverified]** = a working assumption to test. **[decision]** = a choice Nicholas has made.

---

## 1. Status of this design

- **[decision]** Nicholas approved the box-free Cloudflare design below as the direction to build. The previous design, in which a machine operated by Nicholas or his bot was the only Dropbox client, was rejected because it violates SEC-5 (§5.1).
- **Still open:** how the **render step** (typesetting markdown and turning annotation files into review images) is implemented. Two families are compared in §4. Nothing in this document closes that decision.
- Priorities are those of NFR-1/NFR-2/NFR-3: **simplicity, features, reliability.** No effort or schedule considerations appear here by design.

## 2. What already exists and is verified

A Python package (referred to as **the existing pipeline**) already implements the document side and the annotation side, and has been run against a real sidecar from Nicholas's Manta (firmware Chauvet 3.31.45, PLAT-1, PLAT-8). **[code]**

- **Typesetting:** pandoc converts GitHub-flavoured markdown to Typst; a tuned Typst template (`plan.typ`) produces a PDF page of **460.8 × 614.4 pt** (3:4, i.e. 1920×2560 at 300 dpi), with margins **36 pt left/top/bottom and 110 pt right** for pen notes, a high-contrast serif body, mono code with a very light tint (no mid-greys), a running header, and "Page n of N". The document id is placed in the filename and the PDF metadata. → FR-10, FR-20–FR-25.
- **Ink placement:** because the page is exactly 3:4, screen pixels map to PDF points by a single scale of **0.24**, with no letterboxing. On the real fixture, composited ink lines up visually with the printed text on all three pages. → NFR-9, PLAT-6.
- **Sidecar parsing:** supernotelib 0.7.3 parses the `SN_FILE_VER_20260016` sidecar in strict mode; footer `PAGE` keys are confirmed 1-based; no device recognition text is present. Empty or ink-free sidecars return "empty" rather than an error. → PLAT-7–PLAT-10.
- **Region splitting and pairing:** per-stroke heuristics separate circles, strikes/underlines, brackets, connectors (arrows), and notes, and link each note to its target; margin-only groups beside a table are split into rows. On the real fixture this yields: circles on `.mark`, `default 90 s`, and `state.sqlite`; a bracket on a paragraph; an underline on `manual sync`; each linked to its margin note; and three separate notes beside three table rows. These are asserted in a test. → FR-30–FR-32, FR-35, FR-36.
- **Review output:** a `summary.md` listing each mark with its marked words and surrounding sentence, with each note as a sub-bullet pointing at a **pair crop** image (note + target + the target's full printed line); per-mark crops; annotated page images; an annotated PDF; and a manifest (schema `inkloop.review.v1`) with sha256 per file. The summary states that handwriting is not transcribed. → FR-40–FR-45.

Limits of what is verified: the region thresholds are tuned on **one** real file. Strike-throughs and cross-outs (FR-33, FR-34) are handled by heuristics exercised only on synthetic strokes, not on real device ink. A note drawn far from its mark with no arrow stays unlinked. **[code]**

This is a verified capability on one fixture, not a promise about all future annotations.

## 3. The proposed design

### 3.1 Components

All on one Cloudflare account.

| Component | Exposure | Holds | Job |
|---|---|---|---|
| **`inkloop-api`** (Worker) | Public HTTPS | Bindings to D1 and R2; **no Dropbox credential** | Agent API (tickets, review retrieval, signed file links); receives the Dropbox webhook and forwards it |
| **`inkloop-sync`** (Worker + one Durable Object) | **No public URL**; reachable only through a service binding **[doc]** | The **Dropbox refresh token** and app key as Worker secrets (not readable after being set **[doc]**) | The only Dropbox client. The Durable Object owns the Dropbox cursor, a 90-second debounce, dedupe, and job leases. A Cron trigger every 10 minutes runs a full-scan backstop |
| **`inkloop-render`** | Reached only from `inkloop-sync` | **No secrets** | Typesets markdown → PDF, and renders PDF + sidecar → review artifacts. Implementation is the open decision in §4 |
| **D1** | Bound to `api` and `sync` | Agent tokens (hashed), tickets, review manifests | Strongly consistent records |
| **R2** | Bound to `api` and `sync`; never public | Submitted markdown, delivered PDFs, review artifacts | Blob storage |

### 3.2 Flow

1. **Submit (J1, FR-1).** An agent `POST`s markdown and a title to `inkloop-api` with its bearer token. `api` validates size (512 KB cap, FR-12), stores the markdown in R2, records a ticket in D1, returns the ticket id immediately, and asks `sync` (over the service binding) to process it.
2. **Deliver (J2).** `sync` sends the markdown to `render`'s typeset step, gets a PDF, and uploads it to `/Supernote/Document/Plans/` with a new, id-bearing filename using Dropbox's add-only upload mode, so a delivered PDF is never overwritten (FR-6, PLAT-5). It also archives the source markdown under `/Inkloop/sources/`. The ticket becomes "on device". The Cron backstop retries tickets stuck before delivery.
3. **Annotate and sync (J3, J4).** Nicholas syncs manually (PLAT-4).
4. **Detect (NFR-6).** Dropbox calls the webhook on `inkloop-api`. The webhook is only a **doorbell**: its payload names the account, not the changed files **[doc]**. `api` forwards the raw body and signature to `sync` and returns at once (Dropbox requires a reply within 10 seconds **[doc]**). The Durable Object calls `list_folder/continue` on its stored cursor (recursive on `/Supernote/Document`), persisting the cursor after each page, and notes changed `*.pdf.mark` files.
5. **Settle and dedupe (NFR-4, NFR-5).** A file is processed after 90 seconds with no further change. Each job is keyed by document id (or path) plus the sha256 of the sidecar bytes; an existing completed job, or a running job with a live lease, is skipped. Durable Object alarms are at-least-once **[doc]**, so this key is what makes repeats harmless.
6. **Render (FR-40–FR-45).** `sync` downloads the PDF, sidecar, and source markdown and passes the bytes to `render`. Results go to R2, a review record goes to D1 (several drafts per document allowed, FR-7), the ticket becomes "reviewed", and the review directory is also archived to `/Inkloop/outbox/`.
7. **Retrieve (J5, FR-2, FR-3).** Later, the agent `GET`s the ticket status, then the review: the summary markdown, manifest, and short-lived signed links to the crops, annotated pages/PDF, and source markdown.
8. **Backstop (NFR-3, NFR-6).** Every 10 minutes Cron triggers a full listing of the plans folder, compared against what the Durable Object has seen, to catch missed or failed webhooks. A Dropbox cursor reset triggers a fresh cursor plus full scan; dedupe makes the rescan harmless.

### 3.3 Dropbox access (SEC-1, SEC-2, SEC-3, SEC-6)

- A **new, dedicated Dropbox app** on Nicholas's **main** account, separate from the app used by the earlier box-based setup, so Cloudflare's access can be revoked on its own in Dropbox's connected-apps page.
- Permission type **Full Dropbox**, because the Manta syncs to `/Supernote` at the account root and an App Folder app only sees `/Apps/<name>/` **[doc]**. Scopes limited to `files.metadata.read`, `files.content.read`, `files.content.write` (no sharing or account scopes). OAuth with **PKCE**, no app secret in the token flow **[doc]**.
- A **path allowlist of `/Supernote` and `/Inkloop`** is enforced in `sync`'s code: every Dropbox call goes through one function that normalises the path and rejects anything else; nothing lists the account root. Writes are narrower still: new PDFs only into `/Supernote/Document/Plans/` (add-only), plus `/Inkloop/sources/` and `/Inkloop/outbox/`.
- Important limitation: **the allowlist is code, not a token scope.** A Full Dropbox token can reach the whole account if someone obtains it (§3.6).
- Verifying the webhook signature requires the app secret **[doc]**. The design stores it, if used, only on `sync`. A forged webhook can at most cause one extra cursor check, which reads nothing new and writes nothing, so correctness does not depend on the signature.

### 3.4 Agent access (FR-4, FR-5, SEC-3, SEC-6, SEC-7, SEC-11)

- Per-agent bearer tokens, stored **hashed** in D1, with scopes `submit` and `read:own`, an expiry, and per-token limits (submissions per day, open tickets, rate limits). Revoking one token affects only that agent.
- Agent tokens have **no Dropbox meaning**. The `api` → `sync` interface accepts only a ticket id or a webhook body; neither carries a path or returns Dropbox data.
- Artifact links are signed and expire; R2 is never public (SEC-9).

### 3.5 Agent skill

A **curl-only** instruction file (a "skill") given to any agent, using two environment variables (API URL and token). It teaches: submit and save the ticket; check status **once** if asked; retrieve the review later with the ticket. It explicitly says: never loop or sleep waiting for the pen, and never print the token. → FR-1–FR-4, OOS-3.

### 3.6 Security tradeoffs, stated plainly

Moving the Dropbox client off a personal machine into Cloudflare is what satisfies SEC-5. It has a real cost:

**A leaked `inkloop-sync` secret is a Full Dropbox credential to Nicholas's main account**, with read and write access everywhere, regardless of the allowlist. The refresh token can be read by:

1. **Anyone who can deploy code to `inkloop-sync`** — they can ship a version that sends its environment elsewhere. Being "private" (no public URL) does not protect against this.
2. **Anyone who takes over the Cloudflare account.**
3. **Cloudflare itself.**

Mitigations in the design:

- The allowlist, which stops inkloop's own bugs from wandering (not an attacker with the token).
- The dedicated Dropbox app, revocable alone; minimal scopes.
- **Deploy rights to `inkloop-sync` held only by Nicholas** (or a CI job requiring his approval). Cloudflare API tokens can be scoped to individual Workers **[doc]**; agent deploy tokens get no permission on `sync`.
- **No Dropbox secret on the public Worker**; hostile inputs (agent markdown, sidecar bytes) are processed in `render`, which holds no secrets (SEC-10).
- Hashed, revocable agent tokens that never grant Dropbox access.
- Two-factor authentication on the Cloudflare account; no global API key in use.

**Residual risk remains** after all of these: items 2 and 3 are not mitigated by anything in inkloop. The remaining lever is open question Q2: pointing the token at a separate Dropbox account used only for the Manta, so "Full Dropbox" covers only tablet material.

### 3.7 Cutover from the existing box

- A box-based version of inkloop exists today. The new system first runs in **shadow mode**: it detects annotations, typesets, and renders into D1/R2, but **does not write anything under `/Supernote`**. Its outputs are compared with the box's on real reviews.
- **[decision]** The agreed cutover plan is a **one-week shadow observation period**, after which Cloudflare starts delivering PDFs and the box service is stopped. (This is an operational choice, not an effort estimate.)

### 3.8 Platform requirements

- **Workers Paid** is required if Containers are used (Containers are available only on Workers Paid **[doc]**). Whether Paid is needed otherwise depends on the render decision and on CPU needs.
- Cron triggers have minute granularity and no exact-timing guarantee **[doc]**; the design treats Cron only as a backstop.

## 4. Open decision: how the render step is implemented

`inkloop-render` must (a) turn GitHub-flavoured markdown into a 3:4 PDF meeting FR-20–FR-25, and (b) turn a PDF plus a `.mark` sidecar into the review artifacts of FR-40–FR-45. Two families are on the table. They are compared **only** on simplicity, features, and reliability.

### Option A — a Cloudflare Container running the existing Python pipeline

The existing package (pandoc → Typst with the current `plan.typ`; supernotelib; PyMuPDF; the current region splitter and summariser) is packaged in a container image. Typeset and render are two HTTP endpoints receiving bytes and returning bytes. No secrets in the image; low maximum instance count; short idle sleep. Requires Workers Paid **[doc]**.

### Option B — native TypeScript in Workers

Some combination of:
- **Typst compiled to WASM** inside a Worker (this exists in the ecosystem, e.g. typst.ts **[doc]**);
- a **JavaScript markdown → Typst** path, because pandoc is not available in a Worker;
- a **TypeScript port** of the `.mark` decoder, the page rasterisation/compositing, and the region/summary logic.

### Comparison

| | **A. Container + existing pipeline** | **B. Native TypeScript/WASM in Workers** |
|---|---|---|
| **Features** | Produces the current typography exactly and the region/pair behaviour proven on the real 3.31.45 fixture (§2) **[code]** | Typst-WASM can keep `plan.typ`, but pandoc must be replaced by a different markdown front-end, so output parity is **not demonstrated**. Sidecar decoding and region/pair heuristics would be re-implemented; parity with observed behaviour is **not demonstrated** |
| **Reliability** | Same code and tests as today, including the real-fixture test. New failure modes: container cold start, memory sizing, image deploys, container availability — cold start and memory on the real fixture are **[unverified]** | No container layer. New failure modes: Worker memory (128 MB per isolate **[doc]**) and startup limits with a WASM compiler plus fonts, and a 1920×2560 RGBA page raster (≈19.7 MB raw) plus image-processing buffers — fit is **[unverified]**. A second implementation of tuned heuristics carries regression risk until re-validated on real ink |
| **Simplicity** | One implementation of typesetting and rendering, shared with local tests. Adds an operational component (image build, Docker needed to deploy **[doc]**, Container config, Workers Paid) | Operationally simpler: everything is Workers, no image, no Workers Paid solely for Containers. But two implementations exist (TypeScript in production, Python as the reference) unless the Python one is retired |
| **Security** | Hostile input is parsed in a secret-free container. Whether container outbound internet can be disabled is **[unverified]** | Hostile input is parsed in a secret-free Worker; the isolation boundary is the Worker itself |

### Ruled-out sub-options (as assessed in this project)

- **Python Workers (Pyodide)** cannot run the current stack as-is: Pyodide's package set includes numpy, scipy, Pillow, and lxml but **not PyMuPDF or reportlab** **[doc]**, and supernotelib imports reportlab at import time **[code]**. Cloudflare describes WASM package support for Python Workers as early-stage **[doc]**.
- **Cloudflare Browser Rendering** (HTML/CSS → PDF) would discard `plan.typ`; the e-ink typography would have to be rebuilt in CSS and re-tuned on the device.
- These assessments were made from documentation during design and have **not** been freshly re-verified.

### Recommendation for the alternatives analysis (not a closed decision)

On **features** and **reliability as demonstrated today**, A is ahead: it is the only option with proven output on a real sidecar. On **operational simplicity**, B is ahead. A reasonable position is A first, with B kept open as a later replacement if a TypeScript implementation can be shown to match A's output on real fixtures. This recommendation is offered for review; the decision remains open.

## 5. Alternatives already considered

### 5.1 Box relay

A machine operated by Nicholas or his bot is the only Dropbox client. A hosted service (e.g. a small Cloudflare Worker or a site endpoint) is only a mailbox: agents leave tickets there, and the machine polls it outbound, typesets, uploads, watches for annotations, and posts reviews back.

- Satisfies SEC-1 (allowlist on the machine), SEC-3 (agents never see Dropbox), SEC-6 (relay tokens), and keeps the Dropbox token off anything internet-facing — a genuine security advantage over §3.6.
- **Fails SEC-5.** If the machine sleeps, reboots, or is lost, every delivery and review stops (also weakens NFR-6, NFR-7). Nicholas rejected relying on "your computer". This is why the current design exists.

### 5.2 Exposing the box

Give the Dropbox-holding machine a public URL (e.g. via a tunnel) and let agents call a server on it directly.

- Same machine dependence as 5.1, so **fails SEC-5**; agents would see errors, not queued tickets, when it is down (NFR-7).
- Worse on SEC-10: the internet-facing handler and the processing of hostile markdown would run on the machine holding a Full Dropbox token; a bug there could be escalated to the whole account. Rejected.

### 5.3 A GitHub repository as the mailbox

Agents commit submissions to a private repo; a Dropbox-connected process pulls them and commits reviews back. This was considered at a light level only.

- Pros noted: no new service; git history as audit log; GitHub handles authentication.
- Cons noted: fine-grained GitHub tokens cannot be scoped to a path, so every agent token could read every other agent's plans and reviews (weak FR-5, SEC-6, SEC-7); tokens tie to Nicholas's GitHub identity; handwriting images would persist in git history (SEC-9); chat sandboxes would need git plus a token (FR-4).
- It still needs a **Dropbox-connected worker somewhere** to reach the tablet, so it does not by itself address SEC-5. Judged a workable fallback with worse isolation, not pursued.

### 5.4 Dropbox access for agents

Each agent (or a shared credential) talks to Dropbox directly — a token, a shared folder, or a second app.

- **Violates SEC-3** outright. A Full Dropbox token cannot be folder-scoped, so a leaked agent credential could reach the rest of the main account (SEC-1). Rejected without further design.

## 6. Known unknowns

- Container **cold start and memory** on the real fixture (option A). **[unverified]**
- Whether a **scoped Cloudflare API token can push a Container image**; the docs do not name the permission, and a community report shows a scoped token failing. **[unverified]**
- Whether **disabling Container outbound internet** is possible and holds. **[unverified]**
- Whether **Durable Object alarm execution time** comfortably covers a slow render; if not, a queue between the Durable Object and the renderer would be added. **[unverified]**
- Whether **Dropbox webhooks work for a PKCE-only development app with one linked user** (expected, since scoped apps need only `files.metadata.read` for webhooks, but not tested). **[unverified]**
- **Real Dropbox error shapes** (rate limiting, cursor reset, upload conflicts) as seen from Workers. **[unverified]**
- Whether a **TypeScript/WASM typesetter** can match the current typography, and whether a TypeScript port can match the current **region and pairing quality** (option B). **[unverified]**
- Whether Worker memory and startup limits accommodate Typst-WASM plus fonts (option B). **[unverified]**
- How the region heuristics perform on **real strike-throughs and cross-outs** and on notes without arrows (FR-33, FR-34, FR-35), since only one real fixture has been tested. **[unverified]**
- Whether an **empty sidecar appears on merely opening a PDF** on this firmware (PLAT-10). Handled defensively either way. **[unverified]**
- That agent sandboxes can reach the API's hostname over HTTPS. **[unverified]**
