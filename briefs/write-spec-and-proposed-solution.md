# Write two standalone markdown docs (no code, no deploy)

You are Claude Opus. Write exactly these two files and nothing else:

1. `/workspace/inkloop/docs/spec-core-idea-and-requirements.md`
2. `/workspace/inkloop/docs/proposed-solution.md`

Do **not** edit any other files. Do **not** deploy. Do **not** change workers/ or host/ code. Do **not** put time, calendar, effort, week, day, hour, or "agent-hours" estimates anywhere in either document. Nicholas's stated priorities are **simplicity, features, and reliability**; time and effort are not a concern — say that once in the spec under non-functionals, and never quantify work.

These docs will be read by other people and other AIs who have **zero context**. Each document MUST be self-contained. Don't assume the reader has seen this repo, this chat, PLAN.md, or any brief. Don't write "as we discussed" or "see the previous design." Do name the product **inkloop** and the owner **Nicholas Charriere**.

Cite only verified facts. If something is an assumption or is still unverified, label it clearly. Do not invent firmware behavior, file-format details, or Cloudflare capabilities.

---

## Document 1 — core idea and requirements ONLY

Path: `/workspace/inkloop/docs/spec-core-idea-and-requirements.md`

**Hard rule: NO solutions, technologies, or architecture.** Do not mention Cloudflare, Workers, Durable Objects, D1, R2, Containers, Typst, pandoc, Python, wrangler, webhooks as a proposed mechanism, a "host", a "box", longpoll, a particular programming language, or any implementation choice. Platform constraints that are *facts about the tablet and its sync* (below) are allowed, because they are the environment the product must live in — not a proposed design.

Use **MUST / SHOULD / MAY** (RFC 2119 style). Give every requirement a stable ID (`FR-1`, `NFR-2`, `SEC-3`, `PLAT-1`, etc.) so document 2 can reference them. Keep the doc tight but complete.

Cover, in this order:

### Core idea
AI agents and coding tools produce plans and documents. Nicholas wants to read those documents on his **Supernote Manta** e-ink tablet, annotate them by hand with a pen, and get the annotations back to the AI so it can revise the plan. The product is this round-trip. v1 is a **generic, agent-agnostic** interface: any agent, in a GitHub PR, a chat, a sandbox, or any computer, should be able to submit a document and later retrieve the review. No vendor-specific bridge (Cursor-only, Claude-only, etc.).

### Inspiration (product context, not a spec)
https://x.com/huntie/status/2126278478295109862 — @huntie (Alex Hunt), 2026-11-27, "My favourite way to review agent plans ☕️". Two photographs of a typeset proposal PDF on a Supernote Manta (portrait e-ink, stylus). Visible marks in the photos, which you may describe as inspiration only: a diagonal cross-out of a code block, strike-throughs, a bracket around a numbered principle, and a margin note "rewrite" with a leader to the bracketed text. These photos motivate the product; they do not by themselves define required annotation types (those come from Nicholas's stated needs and from marks observed on his own tablet, below).

### Users and actors
- **Nicholas**: the only human reviewer in v1. He reads on the Manta, writes with the pen, and syncs the tablet.
- **Agents**: any AI agent or coding tool, on any computer or sandbox, in a GitHub PR flow, in a chat conversation, etc. Many agents may exist over time. An agent is not trusted with Nicholas's full personal files.

### Core user journeys
Write the journeys in user language, including the **asynchronous gap of hours** (sometimes a day): an agent MUST submit and then stop; it MUST NOT sit in a polling loop waiting for the pen. Later, Nicholas or a later session of the agent retrieves the review. Journeys: sending a document; it appearing on the Manta; reading and annotating; returning the annotations; the agent retrieving and using them (including images of handwriting). Mention that a review can arrive after the original conversation is gone, so a ticket/handle the agent can save is part of the requirement, without prescribing an API.

### Functional requirements
- **Input:** markdown first (GitHub-flavored: headings, lists, task lists, tables, fenced code). Other formats MAY come later. Reasonable size limits MAY be stated as a requirement (512 KB was the working cap) without naming a stack.
- **Reading experience on a 3:4 e-ink screen:** the Manta display is **1920×2560** pixels, 3:4 portrait. A delivered document MUST fill that screen without letterboxing (page aspect MUST match 3:4). There MUST be generous **right-margin room** for pen notes. Type MUST be high-contrast and comfortable on e-ink (avoid mid-grey fills that dither). Code, tables, and checklists MUST remain legible. A running sense of title / document identity and page position SHOULD be visible. (Do **not** prescribe 460.8×614.4 pt, typst, or a font name in this document — those are solution details.)
- **Annotation types that MUST be understood**, as observed on Nicholas's own Manta (firmware Chauvet 3.31.45) and as needed for the product:
  - circles around a word or short span
  - underlines
  - brackets around a block
  - strikes / strike-throughs
  - a cross-out (X) of a block (seen in the inspiration; treat as SHOULD if we have not yet observed it on his own fixture — be honest)
  - **margin notes paired with what they point at**, including when a drawn leader/arrow connects them, and including several notes stacked beside a table, each tied to its row
  The system MUST present both the mark on the body text and the note, as a pair, so the agent can see what the note refers to. Handwritten text in notes does **not** need to be OCR'd.
- **What the agent gets back:** the AI MUST be able to understand what was marked, where, and which notes attach to which spans. **Images of handwriting are acceptable. OCR is not required** for v1 (this is a decided requirement, not an open question). The return SHOULD include: a short written summary of the marks (with enough surrounding text to identify the anchor), images of each mark and of each mark+note pair, annotated page images and/or an annotated PDF, and enough identity (document, review, page) to be unambiguous. The original source markdown SHOULD be retrievable with the review.

### Non-functional requirements
Priorities, in Nicholas's words: he cares about **simplicity, features, and reliability**. Time and effort are **not** a concern. Do not turn that into estimates. Express NFRs as MUST/SHOULD: the system MUST be simple enough to operate and to reason about; it MUST be reliable (no lost annotations — SEC/NFR); features that serve the journeys above MUST not be stripped to "ship faster."

Also: idempotent processing of the same annotation bytes (MUST); several draft reviews of the same document MAY occur if he annotates again; a revised plan MUST be a new document, not an overwrite of a PDF already on the tablet (because ink is bound to the PDF by filename — this is also a platform fact).

### Security and privacy
Nicholas's **main Dropbox** holds sensitive material unrelated to this product. Therefore:
- Access to that Dropbox MUST stay limited to **Supernote-related paths** (the tablet's synced tree, which is `/Supernote` at the account root, plus a product-owned tree such as `/Inkloop` if one is used). The rest of the account MUST NOT be listed, searched, or read.
- **No Dropbox credentials MAY be given to agents**, or to any agent-facing interface.
- The interface MUST be generic and agent-agnostic.
- The system MUST NOT depend on a particular always-on personal computer (laptop, "the bot's machine", a home box). Nicholas has rejected designs that stop working when that machine is asleep or gone.
- Per-agent access MUST be revocable independently, without rotating Dropbox credentials.
- Annotations MUST not be lost (duplicate-safe, durable once observed).

### Platform constraints (facts, verified unless labelled)
State these as constraints the product must live with, not as a design:

- The device is a **Supernote Manta**, firmware **Chauvet 3.31.45**, 1920×2560, device code `N5`.
- The Manta syncs **natively via Dropbox**. Official behavior: Settings → Drive → Dropbox; a folder named `Supernote` is created at the Dropbox account root and must not be renamed or moved. Nicholas's plans live at `/Supernote/Document/Plans/` (verified; earlier a soft-hyphen glitch in the folder name was renamed and is now a clean `Plans`). Sync on the device is a **manual** tap of the sync icon; official docs describe Auto Sync for Supernote Cloud, not for Dropbox.
- Ink is stored in a **sidecar** file named `<same-as-pdf>.pdf.mark` next to the PDF. **The PDF itself is not modified.** The sidecar is matched by filename only; renaming or replacing the PDF orphans or mis-aligns the ink.
- Stroke coordinates in the sidecar are **screen pixels** (1920×2560 on the Manta). Page identity in the sidecar uses footer `PAGE` keys (1-based). Only pages with ink appear in the sidecar.
- A real sidecar from this firmware has been parsed; file signature `SN_FILE_VER_20260016`. On that fixture, on-device handwriting recognition was not present (`RECOGNSTATUS=0`); do not depend on device OCR for v1.
- Empty sidecars from merely opening a PDF are reported in community sources; treat as **unverified** for this project unless you know we confirmed it — I believe we did **not** independently confirm empty-on-open, so label it unverified if you mention it.

### Out of scope for v1
OCR / transcribed handwriting; on-device AI chat; a vendor-specific agent bridge; zoomed or landscape annotation (assumed out; the sidecar stores un-zoomed page coordinates — label if that's an assumption); printing/sharing the same PDF at A4/Letter if that conflicts with 3:4 fill (can also be an open question); granting agents any Dropbox access; depending on one personal machine being online.

### Open questions
Product questions only, not "which cloud vendor." Candidates: whether v1 needs an explicit on-tablet "I'm done / Approve / Revise" action, or whether a settled sidecar after a quiet period is enough; whether a future dedicated Dropbox account (used only for the Manta) is desired in addition to path restriction on the main account; whether A4/Letter variants are wanted later. Keep the list short and honest.

### Success criteria
Testable, user-level, no stack names. E.g. an agent can submit markdown and receive a handle; the document is readable full-screen on the Manta with margin room; Nicholas can circle, underline, bracket, strike, and write margin notes that come back paired with their anchors; the agent can retrieve that review hours later, including handwriting images, without Dropbox credentials; repeating the same sidecar does not create a false new review; annotations are not lost; access is revocable per agent.

---

## Document 2 — proposed solution (separate from the spec)

Path: `/workspace/inkloop/docs/proposed-solution.md`

This is the **current proposed design**, kept strictly separate from the spec. It MUST reference requirement IDs from document 1 (`FR-…`, `SEC-…`, etc.). Open by saying this is one proposed way to satisfy the spec, not the spec itself.

### The proposed (box-free) design
Describe the Cloudflare design that Nicholas approved as the direction to build, in enough detail that a new reader can evaluate it:

- Three Workers on one Cloudflare account: **inkloop-api** (public, agent API + Dropbox webhook doorbell, **no** Dropbox credential), **inkloop-sync** (private, no public URL, service-binding only; holds the Dropbox refresh token; Durable Object owns cursor, 90-second debounce, dedupe, job leases; Cron every 10 minutes as a full-scan backstop), **inkloop-render** (a compute slot that typesets and renders; holds no secrets).
- D1 for tokens/tickets/reviews; R2 for markdown, PDFs, review artifacts; per-agent hashed tokens, scopes `submit` + `read:own`, limits.
- Change detection: Dropbox webhook → api forwards raw body + signature to sync → DO `list_folder/continue` on stored cursor. Webhook is a doorbell only (payload has no file list).
- New dedicated Dropbox app on his **main** account (separate from the existing box app), Full Dropbox + the three file scopes, PKCE, path allowlist `/Supernote` and `/Inkloop` enforced in sync code. Token only on inkloop-sync.
- Curl-only agent skill: submit, check once, retrieve later; never loop for hours; never print the token.
- **Shadow cutover:** run this system in shadow mode (typeset and render into D1/R2, **do not write under `/Supernote`**) alongside the existing box for a period, then cut over. Do not give a duration in "weeks of work"; you MAY say a one-week shadow observation period was the agreed cutover plan (that's a product/ops choice, not an effort estimate).
- Security tradeoffs, stated plainly: moving the Dropbox client to Cloudflare means the refresh token can be read by anyone who can deploy `inkloop-sync`, by a Cloudflare account takeover, and by Cloudflare itself. Mitigations: allowlist, dedicated app (revocable alone), deploy rights to sync held only by Nicholas, no Dropbox secret on the public Worker, hashed revocable agent tokens that never grant Dropbox access. Residual risk remains. Do not soft-pedal this.

Also mention, briefly and accurately, that an existing Python pipeline already typesets a 3:4 page (460.8×614.4 pt, 36/110/36/36 margins, scale 0.24 from screen px) and, on a real 3.31.45 sidecar, produces correctly aligned ink, region splits, and pair-crop summaries. That pipeline is what the Container option would wrap. This is a verified capability, not a promise.

### Render step = an explicit OPEN decision
Do **not** treat the Container as decided in this document. Present it as a decision still on the table. Compare **only** on simplicity, features, and reliability — **no time or effort estimates, no "weeks", no "days of porting."**

Two families:

**A. A Cloudflare Container running the existing Python package** (pandoc → Typst with the current `plan.typ`, supernotelib, PyMuPDF, the current region-splitter). Typeset and render are HTTP endpoints. No secrets in the image. Low max instances and short idle sleep. Workers Paid is required (Containers require it; this is a platform fact).

**B. Native TypeScript in Workers**, which would mean some combination of: Typst WASM in a Worker; a JavaScript markdown-to-Typst path (because pandoc is not available in a Worker); a TypeScript port of the `.mark` decoder and of the region/summary logic.

Be honest about verified vs unverified:

- The Python path already matches the typography and has been proven on a real sidecar (alignment, pairs, summary). That is a **features** and **reliability** point in A's favor.
- Typst-WASM exists in the ecosystem but has been assessed as not replacing pandoc+`plan.typ` without a markdown front-end change; Pyodide cannot run the current stack as-is (no PyMuPDF / reportlab in Pyodide). Browser Rendering would discard `plan.typ`. Label anything not freshly re-verified.
- B may be **simpler operationally** (no Container, no image, no Workers Paid solely for Containers) but must re-implement or substitute the typesetter and the sidecar decoder; feature parity with the current typography and with the observed region-split behavior is **not** demonstrated.
- A introduces Container operational complexity (cold start, memory size, image deploy). Cold start and memory on the real fixture, and whether Container outbound internet can be disabled, are **unverified**.
- Do not pick a winner unless you can do it only on simplicity / features / reliability, and even then present it as a recommendation for the alternatives analysis, not as a closed decision. Nicholas is about to run this through other AIs; leave the decision visible.

### Alternatives already considered
Describe each fairly, mapped to requirement IDs, and why it was set down (especially SEC and "no dependence on one personal machine"):

1. **Box relay:** a machine Nicholas or the bot operates is the only Dropbox client; Cloudflare (or a site) is only a mailbox/relay. Agents never see Dropbox. This satisfies path restriction and "no credentials to agents," but **fails** the "must not depend on a particular always-on personal machine" requirement — if the box sleeps, every review stops. Nicholas rejected relying on "your computer."
2. **Exposing the box** (giving the box a public URL, or opening its Dropbox-connected service to the internet). Similar machine dependence, larger attack surface on the machine that holds the token.
3. **A GitHub repo as mailbox** (agents open PRs or commit reviews; a process moves files). Discuss agency, access control, and that it still needs a Dropbox-connected worker somewhere to reach the tablet. Don't invent a design we didn't consider; stay at the level already considered in the mechanism work (if this was only lightly considered, say so honestly).
4. **Dropbox access for agents** (each agent, or a shared token, talks to Dropbox directly). Violates "no Dropbox credentials to agents" and cannot folder-scope a Full Dropbox token, so a leaked agent token could reach the rest of the main account.

### Known unknowns
List honestly, including: Container cold start and memory on the real fixture; whether a scoped Cloudflare API token can push a Container image; whether disabling Container internet actually holds; Durable Object alarm timing vs a slow render; Dropbox webhooks on a PKCE-only development app with one linked user; real Dropbox error shapes; whether a TypeScript/WASM typesetter can match the current typography and region quality. Do not hide uncertainty.

### Style
Tight, complete, no sales language, no effort estimates, no "2–3 weeks." Short labelled sections. When you cite a Cloudflare or Dropbox behavior, it should be something already checked against official docs in this project (webhooks, service bindings, Worker secrets not readable after set, Full Dropbox + PKCE scopes, etc.). If unverified, say so.

Write both files now.
