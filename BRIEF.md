# Inkloop v1 architecture plan — research and writing brief

You are Claude Opus. Write a researched v1 architecture plan for Nicholas Charriere's Supernote Manta project ("inkloop"). You do the research and thinking. The final deliverable is a single markdown file:

**`/workspace/inkloop/PLAN.md`**

Work in `/workspace/inkloop`. You may write scratch notes under `/workspace/inkloop/research-notes/`, but `PLAN.md` is the only document that must be finished and self-contained.

## How to research (important)

1. **Read existing research first. Do not redo it.** Prior research already fetched official docs and a reference plugin README. It lives at:
   - `/workspace/inkloop/prior-research/` (symlink to `/workspace/supernote-research/`)
   - Files: `llms.txt`, `api.txt`, `environment.md`, `plugin-ui.md`, `element-op.md`, `translations.md`, `sncopilot.md`
2. Then do **gap research only**, using WebSearch / WebFetch (and GitHub) for anything not already covered. Cite concrete URLs in the plan.
3. If a claim is uncertain, say so explicitly. Do not invent firmware behavior, file formats, or API capabilities.

Inspiration tweet (fetch if possible, and use it as product context, not as a spec): https://x.com/huntie/status/2126278478295109862

## Product

A Supernote plugin plus a host pipeline that lets Nicholas hand-annotate AI plans (agent/coding plans, docs) as PDFs on his **Supernote Manta**, then round-trip the annotations back to an AI.

Stay **generic for v1**: annotated output goes to a generic webhook and/or outbox folder so Nicholas can paste it into any chat/system. **No agent-specific bridge** (no Cursor/Claude/ChatGPT-only integration) in v1.

## Decisions already made (treat as constraints, not open questions)

- Sync via **Dropbox using Supernote's native cloud/Drive sync**. A Dropbox connector on the host/box can be installed later; do not assume it is already connected. Describe what Nicholas must provide (no secrets in the plan).
- v1 is generic.
- Plans go to the tablet as **e-ink-friendly PDFs** in a **Plans** folder.
- Annotated results go back to a generic **outbox/webhook**, along with:
  - a clean exported PDF
  - page PNGs
  - a text summary of the marks
- Nicholas liked a **'Send review' plugin button** with optional AI chat and Approve/Revise. **On-device AI chat is secondary** to the generic round-trip. Scope v1 vs v2 accordingly.
- Official plugin install needs Win/Mac plus USB/adb, so **his Mac may be needed once**.
- Manta firmware: needs **Chauvet 3.30.45+**; latest is **3.31.45**; he will update to latest.
- Official plugin SDK shipped **October 2026**: React Native 0.79, `sn-plugin-lib`, `.snplg` files. Docs: https://docs.supernote.com/en/first-plugin
- Known APIs (confirm/cite from prior research + official docs, do not rediscover from scratch): `getCurrentDocText`, `generateCurrentDocImage`, `getMarkPages`, `getElements`, `recognizeElements`, plus file/comm APIs in `prior-research/api.txt`.
- MIT plugins to fork or learn from:
  - https://github.com/j-raghavan/sn-copilot
  - https://github.com/eternauta1337/superclaude
  - A copy of the sn-copilot README is already at `prior-research/sncopilot.md`. Note: that README says install can be "copy `.snplg` into MyStyles, then Settings → Apps → Plugins → Add Plugin". Reconcile this with the "official install needs Win/Mac + USB/adb" statement: explain what is actually required, when adb/USB is needed vs when a `.snplg` sideload via sync folder is enough, and what Nicholas should do on his Mac.

## Open question you must answer explicitly

**What is the best way to move PDFs back and forth?**

Starting view to compare against: a Dropbox folder pair (`Plans/` in, `Reviewed/` out) plus a box watcher that posts to a webhook.

Compare that with real alternatives (at least: plugin-initiated HTTP POST from the device; USB/adb pull; WebDAV / Supernote Cloud / Partner app; local Dropbox client vs Dropbox API polling vs Dropbox webhook). Recommend one for v1, with tradeoffs (reliability, latency, setup cost, whether annotations are flushed before sync, conflict/overwrite risk, what happens offline). Be concrete about folder layout on both Dropbox and the device.

## What the plan must cover

1. **Plugin system feasibility** for the Manta: third-party plugins (SDK, RN 0.79, firmware requirements, how to sideload/install, relevant APIs: reading the current doc, annotations/strokes, export, network access, file writes, permissions). Cite sources/URLs. Use prior research; fill gaps (permissions, network/HTTP, writing files, install).

2. **How annotated PDFs are stored on Supernote**: is the PDF itself modified, or are annotations in a separate `.mark` file (or another sidecar)? How they sync to Dropbox (folder layout, e.g. `Supernote/Document`, `Supernote/Note`, and where `Plans/` should live). This is likely a gap — research `supernote-tool` / `supernotelib`, Ratta community docs, and GitHub. Cite sources. If evidence conflicts, present both and recommend a working assumption for v1.

3. **Turning annotations into AI-usable output**:
   - flattened annotated PDF (render strokes over pages, e.g. via supernote-tool / supernotelib in Python)
   - per-page PNGs
   - optional handwriting OCR / `recognizeElements` on-device vs host-side OCR
   - a structured payload (doc id, page, region, bbox, image crop) for the webhook
   - plus the required v1 artifacts: clean exported PDF, page PNGs, and a text summary of the marks

4. **Pipeline design**, end to end:
   - AI plan (markdown) → nicely typeset, e-ink-friendly PDF with wide margins → dropped into the inbound Plans folder on Dropbox → Nicholas annotates on the Manta → sync → watcher on this box detects change → export → POST to a generic webhook + write to an outbox folder.
   - Include Dropbox auth: what Nicholas needs to provide; **no secrets in the plan**.
   - Include detection strategy (Dropbox API polling vs webhook vs local synced folder). The watcher may run on this Linux box.

5. **Where the plugin adds value vs a pure pipeline** (e.g. a 'Send review' button that flushes/exports and signals the host). Recommend a **v1 scope that can ship fast**, and a **v2** (optional on-device AI chat, Approve/Revise). v1 should not be blocked on chat.

6. **Concrete milestones, repo layout, tech stack**, and **open decisions/inputs needed from Nicholas** — ranked, **at most ~4**. Do not re-ask things he already decided (Dropbox, generic webhook/outbox, Plans folder, firmware update, Send review button, chat is secondary).

7. **Exact checklist of what Nicholas does**, as a numbered, copy-pasteable procedure:
   - Firmware update to latest Chauvet (3.31.45) on the Manta
   - Setting up Dropbox sync on the Manta (**which folders** to enable / where Plans and Reviewed live)
   - Connecting the Dropbox connector (on the box/host) — what he will be asked to do, later, if the recommended design needs API access
   - The one-time plugin install via his Mac (tools, USB/adb vs folder copy, exact Settings path)

## Plan style

- Write for a technical founder who will implement this shortly. Be concrete: folder paths, library names, API names, repo layout, milestones with exit criteria.
- Prefer short sections and lists. Lead with a 1-paragraph summary and the recommendation on PDF transport.
- Cite sources with URLs inline or in a short Sources section.
- Flag speculation vs confirmed facts.
- Do not include secrets, tokens, or sample API keys.
- Do not implement the project in this pass — architecture plan only. No large scaffolding unless a tiny example path or payload schema helps the plan.

## Suggested work order

1. Read all of `/workspace/inkloop/prior-research/`.
2. Gap-research: `.mark` / annotation storage, Dropbox/Supernote Drive folder layout, supernote-tool/supernotelib, first-plugin install steps, superclaude repo, permissions/network APIs, the inspiration tweet.
3. Decide the transport recommendation.
4. Write `/workspace/inkloop/PLAN.md`.
5. Re-read PLAN.md and fix weak, unsourced, or contradictory claims before finishing.
