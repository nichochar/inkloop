# inkloop: box-free design — Cloudflare is the stateful system (DESIGN ONLY)

You are Claude Opus. This is a **design-only** revision. Do **not** change application code under `/workspace/inkloop/host` (or elsewhere). Do not create tokens, Dropbox apps, or deploy anything. Do not print secrets. Do not use `ANTHROPIC_API_KEY`.

## Deliverable

Revise **`/workspace/inkloop/briefs/agent-mechanism-design.md`** so it presents a **box-free** design in which **Cloudflare is the sole stateful system** and **the Dropbox client**.

The previous (box-as-Dropbox-client, box polls a relay) design has already been archived at:

`/workspace/inkloop/briefs/agent-mechanism-design-v1-box-relay.md`

Do not overwrite that file. In the revised `agent-mechanism-design.md`, keep a short "Previous design (v1, box as the Dropbox client)" section that points at that file and says in a few sentences why we moved on: Nicholas does not want to rely on the inkloop box computer.

The revised document must be self-contained: someone should be able to read it without opening v1, except for historical detail.

## Nicholas's new constraint (mandatory baseline)

His words: he does not like the reliance on "your computer" (the inkloop Linux box). He wants **another computer** — his website, or another Cloudflare app — to be the **stateful one managing the inbox / outbox**.

He later added: **"We can probably build the dropbox sync from a stateful app."**

**Treat this as the baseline, not one option among several:** Dropbox sync (detect `.mark` changes, download PDF+mark, upload new plan PDFs, write reviews to `/Inkloop/outbox/`) runs **inside the stateful Cloudflare app**. Concrete shape to evaluate and recommend within Cloudflare: a **Durable Object** and/or a **Worker with Cron + Dropbox webhooks**. Do not fall back to "the box still does Dropbox, Cloudflare only holds tickets" as the recommended design. You may mention the box as a temporary bridge in a migration phase only, clearly labelled as optional/temporary.

## What already exists (read, don't redo)

Read `/workspace/inkloop/PLAN.md` and the host code (`webhook.py`, `cli.py`, `dropbox_io.py`, `watcher.py`, `outbox.py`, `typeset.py`, `markrender.py`, `regions.py`) enough to stay accurate. Live facts:

- Private Full Dropbox app, refresh token today on the box only. Code allowlist: `/Supernote` and `/Inkloop` only. App Folder cannot see `/Supernote` at account root (Supernote syncs only there).
- `inkloop push` is pandoc + Typst, page 460.8×614.4 pt.
- `.mark` parsing is supernotelib 0.7.3 (Python) + Pillow/numpy/scipy + PyMuPDF, then region split and crop PNGs. Host OCR is off; handwriting is in the images.
- Watcher today: Dropbox `list_folder/longpoll` + 10-min full scan. Webhook is optional HMAC POST of a review bundle (manifest + summary, binaries not inlined).
- Site: Astro on **Cloudflare Pages**, repo `github.com/nichochar/nicholascharriere.com`, already has Pages Functions + D1, DNS on Cloudflare in Nicholas's account. R2/D1/KV available. Bloggy can implement site endpoints if asked. A standalone Worker on a subdomain is preferred in v1 for blast radius.

## What you must answer concretely

Verify **current** Cloudflare limits and features from official docs (WebSearch / WebFetch). Cite URLs. **Never invent numbers, plan prices, or feature availability.** If a fact is uncertain or docs conflict, say so. Today's date is 2026-11-29; use current docs, not training-data memory.

### (1) Typesetting markdown → Manta PDF without the box

Compare at least:

- Typst compiled to WASM in a Worker (check Worker size limits, CPU time, paid plan);
- Cloudflare Browser Rendering (HTML/CSS → PDF);
- Cloudflare Containers running our existing Python + pandoc + Typst pipeline.

Recommend one. Be honest about typography: we already have a carefully tuned typst template for e-ink (wide right margin, 3:4 page). Prefer keeping typst if feasible.

### (2) Parsing `.mark` and rendering ink → PNG crops

supernotelib is Python (Pillow, numpy, scipy, PyMuPDF). Options:

- Port enough of the pipeline to TS/WASM;
- Python on Workers / Pyodide: **does supernotelib or its native-heavy deps actually work there?** Check docs; do not assume;
- Cloudflare Containers running the existing Python package.

Recommend one. The real 3.31.45 fixture parsing and region-split logic is non-trivial; a full TS rewrite is a large cost.

### (3) Dropbox from the Cloudflare app (baseline)

- Refresh token stored as a **Worker secret** (or the most secure CF secret store the docs support). Never in D1 plaintext, never in the public API worker's source.
- The same **`/Supernote` and `/Inkloop` allowlist** enforced in code. Never list `/`.
- **Change detection via a Dropbox webhook** (the Dropbox app can POST to a URL when files change) as the primary trigger, **replacing longpoll**. Cron (and/or a Durable Object alarm) as a safety-net full scan, analogous to today's 10-minute scan.
- How a Durable Object (or Queue + Worker) would serialize sync so two webhook deliveries don't double-process the same `.mark`.
- `files/get_latest_cursor` + `list_folder/continue` still apply; the webhook payload is typically just "something changed in this account," so the Worker still needs a cursor. Spell this out.

### (4) Security tradeoff

Compare putting a **Full Dropbox token** in an **internet-facing** Worker vs it living only on the box (the reason v1 rejected exposing the box). Mitigations, and whether they are enough:

- **Separate Workers**: a public agent-facing API Worker, and a private "Dropbox sync" Worker, talking only via **service bindings** (or similar). The token is bound only to the sync Worker and **never exposed to agent-facing code**.
- Narrowest scopes (`files.metadata.read`, `files.content.read`, `files.content.write`).
- Whether an **App Folder** Dropbox app is possible — almost certainly **no**, because Supernote writes to `/Supernote` at the account root. Say so clearly.
- Other mitigations: allowlist, no root listing, webhook signature verification, token rotation, Cloudflare Access on admin routes, limited deploy tokens.
- Be honest: a leaked Worker secret is still a Full Dropbox credential. What actually reduces blast radius, and what only feels better.

### (5) Phased plan and effort estimate

- A phased plan to get off the box, with a realistic effort estimate (days/weeks of agent work, and what Nicholas has to do).
- What is needed from Nicholas, including:
  - Cloudflare plan (Workers Paid is often cited at $5/mo — **verify the current price and what it unlocks**: Containers, Browser Rendering, longer CPU, Cron, Queues, Durable Objects).
  - Whether **Containers** are available on his account/plan, or what he must enable.
  - **Cloudflare credentials for deploys**: install the Cloudflare plugin/MCP, or wrangler with a **scoped API token** (say which permissions; never ask for the account password). Who runs `wrangler deploy` (inkloop agent vs Bloggy vs Nicholas).
- Skill, tokens, PR sweeper, and webhook-URL mapping can carry over from v1 where they still fit; update them so the **relay and the Dropbox client are the same Cloudflare system** (possibly two Workers, one account). `INKLOOP_WEBHOOK_URL` may become an internal service-binding call rather than a public URL — say what happens to it.

## Document shape

Pragmatic, for Nicholas, short sections and lists. Lead with a TL;DR recommendation. Then the five answers. Then security, phases, and **at most 4 decisions only he can make**. Flag assumptions. Cite Cloudflare and Dropbox doc URLs. No sample tokens that look real. No code beyond a tiny API/route sketch if it helps.

When finished, `/workspace/inkloop/briefs/agent-mechanism-design.md` is the new box-free design, and the v1 file is untouched.
