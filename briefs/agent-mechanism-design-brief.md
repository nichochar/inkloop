# inkloop: agent inbox/relay mechanism — DESIGN ONLY

You are Claude Opus. This is a **design-only** assignment. Do **not** change any application code under `/workspace/inkloop/host` (or elsewhere). Do not create Dropbox apps, tokens, or webhook URLs. Do not print secrets. Do not use `ANTHROPIC_API_KEY`.

Write a pragmatic architecture design document to:

**`/workspace/inkloop/briefs/agent-mechanism-design.md`**

That path is the only required deliverable. You may take scratch notes under `/workspace/inkloop/research-notes/` if useful.

## Read first

1. `/workspace/inkloop/PLAN.md` — v1 architecture (Dropbox transport, outbox, optional HMAC webhook, plugin later).
2. The host code, enough to be accurate about what already exists:
   - `host/inkloop/webhook.py` — HMAC-SHA256 `X-Inkloop-Signature`, `Idempotency-Key = review_id`, optional URL, retries, review bundle (manifest + summary.md + artifact paths, binaries not inlined).
   - `host/inkloop/cli.py` — `push`, `render`, `watch`, `auth`, `deliver`.
   - `host/inkloop/dropbox_io.py` — code-enforced allowlist `/Supernote` and `/Inkloop` only.
   - `host/inkloop/watcher.py`, `outbox.py`, `config.py` — how a review is produced and (optionally) POSTed.
3. Do not redo Dropbox/Manta research. Treat current live state as given:
   - Watcher runs on this Linux box with Dropbox API (private Full Dropbox app, refresh token only on the box).
   - Plans land in `/Supernote/Document/Plans/`; reviews land in `/Inkloop/outbox/<doc_id>/<review_id>/`.
   - Nicholas annotates on a Supernote Manta hours later, then syncs; the box watcher renders and writes the outbox.
   - Host OCR is off; summaries point at crop images.

## Nicholas's question (his words, slightly cleaned)

He needs a webhook URL. He asked: maybe use his personal website? He wants more ways through this flow. Eventually a **skill** he can give **any agent on any computer or sandbox**, so the agent knows how to **send documents here and retrieve them**. This might happen during a **GitHub PR flow**, or in a **conversation**, etc. What is a good mechanism?

## Confirmed hosting facts (do not re-litigate; use these)

These were confirmed by Bloggy, the agent that maintains his site. Treat them as ground truth:

- Personal site: **nicholascharriere.com**, an **Astro** site on **Cloudflare Pages** (not GitHub Pages). Repo: `github.com/nichochar/nicholascharriere.com`. Push to `main` auto-deploys.
- The site **already uses Cloudflare Pages Functions** in `functions/` (example: `functions/api/subscribe.ts` writes to a **D1** database; bindings are in `wrangler.toml`).
- **DNS is already on Cloudflare**, in **Nicholas's own account**. So he has a Cloudflare account.
- A **standalone Worker on a subdomain** in the same account is also an option.
- **R2, D1, and KV** are available in that account.
- **Bloggy can implement an endpoint on the site once Nicholas confirms.** That is an implementation path, not a blocker.

The earlier assumption that the site is static GitHub Pages and cannot run server logic is **wrong**. Functions already exist on the marketing site.

## Design constraints

- Agents elsewhere (Claude Code in a GitHub PR/Actions run, a chat agent, a random sandbox) have **no Dropbox access** and **must not** receive his main Dropbox token (the account has sensitive material; extreme caution). The Dropbox credential stays on the inkloop box. The relay must never proxy arbitrary Dropbox access.
- v1 stays generic: no Cursor/Claude/ChatGPT-only bridge required, but a skill that those agents can follow is the point.
- Annotation is **async and human-paced**: hours later, not seconds. A polling loop in a CI job or a chat turn will time out if it waits for the pen. The mechanism must return a ticket and support poll / callback / later retrieval.
- For GitHub PRs: a good path is “submit plan → Nicholas marks it up → review is posted back as a **PR comment**” (and/or a check), without the Actions runner sitting open for hours.
- Security: per-client **revocable** scoped tokens (submit and/or fetch a review, not account-wide); size limits; HMAC or equivalent on callbacks; no secrets in the skill that would leak into logs/PRs if copied carelessly. Prefer a skill that holds a short-lived or narrowly scoped token, or tells the human how to inject one via env.
- The current optional “webhook URL” (`INKLOOP_WEBHOOK_URL`) must have a clear role in the new design: what does the box POST to, and what does an external agent call?

## What the document must cover

Propose **2–4 mechanisms** with honest tradeoffs, then **recommend one**. Include:

1. **A small hosted inbox/relay API** as at least one option (submit a document → get a `review_id` / ticket; poll or GET the review when ready; optional webhook/callback to the agent’s side). Per-agent scoped tokens. **Where to host it**, with a clear comparison of:
   - a **route/Pages Function on the existing site** (`nicholascharriere.com/api/...`), implemented later by Bloggy;
   - a **standalone Worker on a subdomain** (e.g. `inkloop.nicholascharriere.com`);
   - the **box itself** exposed (Tailscale Funnel, Cloudflare Tunnel, or similar).
   Weigh **blast radius vs convenience**. The site already has Functions and D1, so “the site can’t receive POSTs” is false — but a bug or a leaked token in a Function that shares the marketing site’s deployment may be a worse blast radius than a separate Worker. Be concrete about using D1/KV/R2 for tickets and artifacts (or not: maybe the relay only stores metadata + signed links, and binaries stay on the box or in R2).
2. **How the skill looks** for agents: curl-only `SKILL.md` vs a tiny CLI vs an MCP server. What the agent actually does in a PR vs in a conversation. How **async waiting** works: return a ticket immediately; poll with backoff; or register a callback. For GitHub PRs, how the review gets back as a PR comment (GitHub App? a callback Worker that uses a fine-scoped GitHub token? the box posts via `gh`? an Actions workflow_dispatch?).
3. **Security**, in plain language: Dropbox creds never leave the box; per-client revocable tokens; size limits; what is stored where; what happens if a skill file leaks; callback authentication.
4. **What the “webhook URL” becomes** in the recommended design. Map today’s `INKLOOP_WEBHOOK_URL` / HMAC / `Idempotency-Key` to the new pieces so we don’t invent a second parallel notification path without saying so.
5. **A phased minimal v1.** Smallest useful slice (e.g. submit + ticket + poll/GET, skill with curl, box already POSTs the bundle to the relay). Explicitly defer MCP, fancy PR bots, etc. if they are not needed for v1.

Keep it pragmatic and short enough that a technical founder can decide this week. Use short sections and lists. Flag assumptions. No code, or at most a tiny illustrative API sketch (routes + JSON shapes), not an implementation. No secrets, no sample tokens that look real.

## Recommendation guidance (you may disagree, but address this)

A reasonable default to evaluate (not a mandate):

- **Relay** as a **standalone Cloudflare Worker** on `inkloop.nicholascharriere.com` (or similar), same account, **separate** from the marketing site’s Pages project, to keep blast radius down. Use D1 or KV for ticket state, R2 for artifacts if needed (size limits). The existing site Function is convenient (Bloggy can ship a route quickly, D1 already wired) but shares deploy/blast radius with the public site and the newsletter subscribe endpoint — discuss that tradeoff honestly. Do not put the Dropbox token in Cloudflare.
- The **box watcher remains the only Dropbox client**. Flow: agent → relay (submit markdown/PDF) → box pulls or relay notifies the box (or the box polls the relay) → `inkloop push` into Plans → human annotates → watcher writes outbox → box POSTs the existing HMAC-signed review bundle to the relay → agent polls or gets a callback. Today’s webhook URL is the relay’s “review received” endpoint.
- **Skill v1:** a curl-only `SKILL.md` plus env `INKLOOP_API_URL` + `INKLOOP_API_TOKEN` (per-agent, revocable, scoped). No MCP in v1. Async: submit returns `{review_id, poll_url}`; CI must not busy-wait for hours — store the ticket on the PR (comment or label) and let a callback or a later workflow post the review.
- If you prefer a different recommendation (site Function first for speed, or tunnel-to-the-box to avoid a new service), say so and why, given the confirmed Cloudflare setup.

## Style

Write for Nicholas. Be concrete. End with a short **“Decisions only Nicholas can make”** list (at most 3–4), even though we now know he has a Cloudflare account. Remaining examples: subdomain vs site route; whether a callback should post to GitHub in v1; token-issuance UX (he mints tokens vs a tiny admin page).

When finished, the file `/workspace/inkloop/briefs/agent-mechanism-design.md` must exist and be self-contained.
