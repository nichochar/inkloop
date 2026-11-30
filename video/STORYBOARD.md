# inkloop explainer video: storyboard

Audience: Nicholas. Technical, owns the project, has not read any of the code (it was built by AI agents in one afternoon, 2026-11-29). Goal: after watching he can explain the system, its architecture, the decisions and why, how to use it, and what is still unverified.

Format: 1920x1080, 30 fps, silent. Narration is on-screen captions (one or two short sentences at a time, bottom of frame, about 2.5 words per second of reading time, minimum 3.5 s each). Visuals carry the explanation; captions say what a voiceover would. Every fact below was checked against the repo. Do not invent facts, numbers, file names or commands. If a visual needs a detail that is not here, read the repo (paths given) rather than guess.

Look: e-ink and paper. Warm off-white paper background, near-black ink, one pen-blue accent for "ink" (handwriting, flows, highlights) and a sparing red for labels/warnings (the real pipeline draws cluster labels in red and ink in blue, see `public/assets/overview-p1.png`). Serif display type for headings (the typeset pages use a slab-like serif; match the feel), a monospace for code, a handwriting font (Caveat) for pen notes. No gradients-on-dark "tech" look, no emoji. Motion is calm: things draw on like pen strokes, slide short distances, fade. Diagrams build up piece by piece in step with the captions.

Persistent chrome: small chapter label top-left ("03 · Typesetting"), thin progress bar across the very bottom, caption area above it.

Real footage available in `public/assets/`:
- `page1.png`, `page2.png`, `page3.png`: real output of the repo's typesetter for `packages/render/test/fixtures/review-plan.md` (1920x2560 grayscale each). Page 1 has title, paragraphs, a numbered list. Page 2 has a code block and the checklist with 7 checkboxes (first two pre-ticked). Page 3 has the "Decision" answer box, a blockquote, a list and a table. Every page has a footer with `doc ae0a8a`, `Page n of 3` and a Done box.
- `layout.json`: the real layout map for those pages (blocks with page, y-range in pt, source lines, text; fields with rect in pt). 1 pt = 4.1667 px. Useful rects in px on the page images: Done box (every page) x 1683 y 2429 w 92 h 92; checkbox cb3 "Hash-based idempotency" (page 2) x 150 y 1556 w 54 h 54; answer box ans1 (page 3) x 150 y 292 w 1312 h 325; text column ends at x 1462, note margin is x 1462..1920.
- `overview-p1.png`: real output of the ink analyser on synthetic strokes: page 1 with ink in blue and four clusters boxed and numbered in red (1 circle in body, 2 scribble in margin, 3 strike in body, 4 scribble in margin). The scribbles are synthetic zigzags, not handwriting. When shown, label it "real analyser output, synthetic ink".
- `regions.json`: the analyser's output for that ink.

Hand annotations drawn in the video (Caveat font + SVG strokes over the real page images) are illustrations. The running example, used consistently:
- Page 1, list item 2: circle around "(default 90 s)" with an arrow to a margin note "too long? try 30s". The layout block is the whole list (b7), source lines 13 to 17 (blocks are top-level, so the anchor is the list, not the single item). This becomes annotation a1: kind circle, intent question.
- Page 1, Context paragraph: underline under "three duplicate reviews". Source line 7. Annotation a2: underline, emphasize, no note.
- Page 2: a tick in checkbox cb3 "Hash-based idempotency…".
- Page 3: handwriting in the answer box: "60 s, covers two syncs".
- Page 3: a tick in the Done box.

---

## Chapters

Durations are targets; set each scene's length from its captions. Total about 10 to 11 minutes.

### 00 · Title (8 s)
Visual: paper. A pen stroke draws a loop that becomes the "o o" in "inkloop". Subtitle types in.
- Title: **inkloop**
- Subtitle: "Read anything with a pen. Get the ink back as something useful."
- Small: "A guided tour of what the agents built · 29 Nov 2026"

### 01 · The idea (30 s)
Visual: left, an "agent" card emitting documents (plan.md, PR explanation, questionnaire). Middle, a Supernote Manta tablet outline (portrait 3:4 e-ink slab, thin bezel) showing `page1.png`. Right, a structured review card. A loop arrow connects them into a cycle. The pen annotations of the running example draw on the tablet.
Captions:
1. "Agents write a lot for you: plans, PR explanations, questionnaires."
2. "inkloop puts that on your Supernote Manta, so you review it with a pen."
3. "When you tick Done, your ink comes back as a structured review the agent can act on."
4. "It also works for things you just want to read: articles, emails, PDFs."

### 02 · Two profiles (25 s)
Visual: two columns.
- **review**: "an agent wrote it" · examples: plan, PR explainer, questionnaire · output: `review.json` + `summary.md` for the agent · default route: pull only.
- **read**: "you loaded it" · examples: article, email, PDF · output: `annotated.pdf` + `notes.md` (highlights and notes) · default route: Notion page under "AI inbox", Dropbox folder as fallback.
Captions:
1. "Every document is an Item with one of two profiles."
2. "review: an agent wrote it. The output is a structured review that maps your marks to source lines."
3. "read: you loaded it. The output is an annotated PDF plus your highlights and notes, filed in Notion."

### 03 · The pipeline (45 s)
Visual: the central diagram of the video. A horizontal chain that builds left to right:
`source → typeset → tablet → ink → Done → interpret → sinks`
Under it, the Item status track lighting up in step: `received → rendered → delivered → annotating → done → reviewed` (plus `failed`, `cancelled` shown small and grey). A token (small page icon) travels along. Between "tablet" and "Done" show a clock/long gap: "hours or days".
Captions:
1. "One pipeline. A source accepts a document and stores it as an Item: received."
2. "It is typeset into a tablet-shaped PDF: rendered. A device transport puts it on the Manta: delivered."
3. "You write on it. The hub sees ink and marks it annotating. Nothing else happens yet."
4. "Only an explicit Done starts interpretation. Then sinks push the review out: reviewed."
5. "The rest of this video walks that chain left to right, then looks at the architecture under it."
(Reuse a compact version of this chain as a "you are here" strip at the top of chapters 04 to 12, with the current stage highlighted.)

### 04 · Sources: four ways in (40 s)
Visual: four inlets funnel into one "Item" box. Each inlet shows its auth and its dedupe key as small tags.
| Source | Auth | Dedupe key | Default profile |
| HTTP API (CLI, agent skill, GitHub Action) · `POST /v1/items` | bearer token | `Idempotency-Key` | review |
| Email to `in@inkloop.nicholascharriere.com` | `dmarc=pass` + From on an allowlist | `Message-ID` | read |
| Dropbox folder `/Inkloop/inbox/` | the Dropbox token | path + content hash | read |
| URL (`inkloop send https://…`) | token with `submit`; the hub fetches | the URL | read |
Extra details to show: email with a PDF attachment becomes a PDF item, otherwise the body is typeset; `in+review@` switches profile; inbox accepts `.md .txt .html .pdf .url .webloc` and moves processed files to `/Inkloop/inbox/processed/`.
Captions:
1. "Four ways in, and all of them normalise to the same Item."
2. "The HTTP API is the core. The CLI, the agent skill and the GitHub Action are thin clients of it."
3. "Email, a Dropbox inbox folder and URL fetch cover things you want to read."
4. "Each source authenticates in its own way and has its own dedupe key, so a retry never creates a second document."

### 05 · Typesetting (55 s)
Visual: left, markdown source (a few real lines from the fixture: the `## Approach` list item 2 "A path is *ready* once it has been quiet for `debounce_seconds` (default 90 s)…", a `- [ ] Hash-based idempotency…` line, and the fenced block ```` ```answer lines=3 ````). Arrow through a box "Typst → WebAssembly, in a Worker". Right, the real pages fan out (`page1.png`, `page2.png`, `page3.png`). Then zoom on a page and call out, with pen-blue outlines: the 110 pt note margin on the right, the Done box in the footer, a checkbox (page 2), the answer box (page 3). Then show `layout.json` as a small card: `{ id: "b7", page: 1, type: "list", src: { start_line: 13, end_line: 17 } }` and a field `{ id: "cb3", kind: "checkbox", page: 2, rect_pt: {…} }`, with a line from the block on the page to the line numbers in the markdown.
Facts: page is 460.8 × 614.4 pt, 3:4, exactly 1920 × 2560 px at 0.24 pt per px. Margins 36 pt, right margin 110 pt. Markdown is parsed to mdast (remark + remark-gfm) and emitted as Typst markup by the repo's own emitter; no pandoc. HTML goes through Readability first. A foreign PDF has each page placed onto a Manta page beside the note margin. Outputs: `doc.pdf`, `pages/p001.png…`, `layout.json`. No remote fetches during typesetting. This 3-page document typesets in about 0.2 s locally.
Captions:
1. "Everything is re-typeset for the Manta's 3:4 screen: 1920 by 2560 pixels, with a wide margin left free for notes."
2. "Task lists become boxes you can tick. An answer block becomes a ruled box for handwriting. Every page gets a Done box."
3. "These pages are real output from the repo's typesetter."
4. "Next to the PDF it writes a layout map: where every block and field sits, and which source lines it came from."
5. "That map is what later turns a pen stroke at some pixel into 'lines 13 to 17 of your markdown'."

### 06 · Decisions: PDF, and no Python (35 s)
Visual: two decision cards, each "question → options → choice → why".
Card A, "Why PDF on the tablet?": PDF (chosen): fixed layout, a stroke at a pixel always sits on the same word; ink lives in a sidecar file so the original is never modified. EPUB: reflows, ink mapping is fragile. `.note`: content becomes a background image.
Card B, "How to typeset without Python or Docker?": the prototype was Python; Nicholas said "I don't like python and docker". Options considered: Python in a Cloudflare Container, or Typst compiled to WebAssembly inside a plain Worker. Chosen: Typst WASM. One engine typesets, places foreign PDF pages, rasterises PNGs and reports element positions. Bundle about 39 MiB against a 64 MiB limit. Unmeasured: cold start on Cloudflare's real network.
Captions:
1. "Two decisions shaped this stage. First: PDF, because a fixed layout means ink at a pixel always sits on the same printed word."
2. "Second: you asked for no Python and no Docker. So the typesetter is Typst compiled to WebAssembly, running inside an ordinary Worker."
3. "It fits the bundle limit and is fast locally. Its cold start on Cloudflare's network has not been measured yet."

### 07 · Getting it onto the tablet (45 s)
Visual: hub on the left, Manta on the right, two lanes between them.
Lane 1 "Dropbox (works with what you have today)": hub adds `<Title> [ae0a8a].pdf` to `/Supernote/Document/Inkloop/`; you tap sync on the Manta; your ink lands in a sidecar `<name>.pdf.mark`; the hub notices via a Dropbox webhook plus a poll every 5 minutes. Rules shown as small locks: paths limited in code to `/Supernote` and `/Inkloop`; PDFs are added, never overwritten; `.mark` files are never written, moved or deleted.
Lane 2 "Plugin (built, never run on a device)": two buttons on the Manta. **Fetch** calls `GET /v1/device/pending`, saves PDFs, then `POST /v1/device/ack`. **Done** uploads the open document's `.mark` to `POST /v1/device/ink?done=true`.
Footer note: `device.delivery` in config picks which lane delivers PDFs; ink is accepted from either. The six-character doc id in the filename ties the sidecar back to the Item.
Captions:
1. "Two device transports. Dropbox is the one that works with your tablet today: the hub adds a PDF to a synced folder."
2. "Your pen strokes are saved by the Manta in a sidecar file next to the PDF. The hub reads it and never modifies it."
3. "The second transport is a Manta plugin with two buttons, Fetch and Done, talking to the hub over HTTPS."
4. "The plugin is built and unit-tested, but it has never run on a real device. Until it does, Dropbox is the path."

### 08 · Done is explicit (35 s)
Visual: zoom into the page footer; a pen ticks the Done box. A small state diagram: `annotating --Done--> done --> reviewed`. Three triggers side by side: "tick the Done box on any page", "plugin Done button", "`inkloop done <id>`". Then show a timeline of syncs after the review: the box is still ticked in every later save, but no second review fires; "edge, not level".
Captions:
1. "The old prototype guessed you were finished when you turned a page. Now Done is explicit."
2. "Ink without Done is stored and the item sits at annotating. Nothing is interpreted, nothing is sent."
3. "Three ways to say Done: tick the box on any page, press the plugin button, or run inkloop done."
4. "After a review exists, later ink is stored but starts nothing. A ticked box stays ticked, so it must not re-send on every sync."

### 09 · Reading the ink: geometry first (50 s)
Visual: the `.mark` sidecar opens into a per-page ink mask (blue strokes on transparent) over the page. Step 1, field hit-testing: zoom on a checkbox and the Done box; a coverage number appears (use the real ones from `regions.json`: Done 0.065, a ticked checkbox 0.12) and a three-state badge `empty / marked / ambiguous`. Step 2, clustering: show `overview-p1.png` (real analyser output, synthetic ink): four numbered red boxes; tags appear on each: `p1c1 body → b4`, `p1c2 margin → b4`, `p1c3 body → b7`, `p1c4 margin → b7`. Big line: "Models never decide geometry."
Facts: the `.mark` parser is TypeScript (RATTA_RLE layers), verified pixel-identical to supernotelib on 66 pages from 30 public device files, including Manta files. Ink is a per-page alpha mask at device resolution. Fields are hit-tested first. Remaining ink is grouped into clusters by proximity; each cluster is tagged margin, body or both, and gets the layout blocks it overlaps. Output: `regions.json`. Thresholds are tuned on synthetic strokes only.
Captions:
1. "Interpretation has two halves. The first is deterministic: no model involved."
2. "The sidecar is parsed in TypeScript into a pixel mask per page. Form fields are hit-tested first: is this box empty, marked, or ambiguous?"
3. "The remaining ink is grouped into clusters by proximity. Each cluster knows if it is in the margin or on the text, and which printed blocks it overlaps."
4. "This is real analyser output, on synthetic strokes. The thresholds have not yet been tuned on your handwriting."

### 10 · Reading the ink: models second (55 s)
Visual: two passes drawn as two rows.
Row 1 "Structure pass, once per inked page" (model `claude-sonnet-5-5`): input is the overview image plus the page's block text and cluster list; output groups clusters into annotations. Show clusters 1+2 merging into "a1: circle, intent question, block b7, quote "(default 90 s)"".
Row 2 "Transcription pass, once per note": a full-resolution crop of the note (draw the handwritten "too long? try 30s" crop) goes to two models from different vendors, `claude-haiku-5-5` and `gemini-3.1-flash-lite`. If they agree: confidence high. If they disagree: `claude-sonnet-5-5` breaks the tie and confidence drops. Show both branches.
Guard rails as a short list that ticks on: "transcribe literally, do not correct"; a quote must be found verbatim in the block's text or it is flagged (`quote_verified: false`); illegible is `null`, never a guess; every value records its source (`geometry`, `model:<id>`) and a confidence; the crop is kept as ground truth; ink no model could place is returned as `unclassified`, never dropped.
Cost note: about $0.17 per 1,000 crops on Haiku 5.5, $0.61 on Gemini 3.1 Flash-Lite: well under a dollar a month at personal volume. With one API key it runs single-model and says so in the review.
Captions:
1. "The second half uses vision models, but only for what geometry cannot do."
2. "A structure pass looks at each inked page and groups clusters into annotations: this circle goes with that margin note, and it is about these printed words."
3. "A transcription pass reads each note from a full-resolution crop, with two cheap models from different vendors."
4. "If they agree, confidence is high. If they disagree, a third model breaks the tie and the confidence drops."
5. "Every reading is labelled as a model's guess. The crop of your handwriting is kept as the ground truth."

### 11 · What comes back (40 s)
Visual: the review bundle as four files fanning out, then focus on `summary.md` rendered as a card with the running example:
```
# Handwritten review: Debounce and idempotency for the .mark watcher
Doc ae0a8a, revision 1, 3 pages. 2 annotations, 8 form fields.

1. a1 (p1, L13-L17): circled, intent: question
   Marked: "(default 90 s)"
   Note: "too long? try 30s"
   Crop: a1.png
2. a2 (p1, L7): underlined, intent: emphasize
   Marked: "three duplicate reviews"

Form answers
- [x] Hash-based idempotency on (doc_id, mark_sha256, request_path) (p2)
- Which debounce window should we ship, and why? (p3): "60 s, covers two syncs"
```
(This card is an illustration in the real format; the format is from `packages/interpret/test/__snapshots__/summary.md`.) Draw a line from "L13-L17" back to lines 13-17 of the markdown (the Approach list). Files: `review.json` (schema `inkloop.review.v2`: `fields[]`, `annotations[]` with kind, intent, target quote and source lines, note transcription, crop; `unclassified[]`), `summary.md` (paste-ready for an agent), `notes.md` (read profile: highlights and notes in page order), `annotated.pdf` (original pages with ink overlaid), `crops/*.png`.
Captions:
1. "The result is a review bundle. summary.md is written to be pasted straight into an agent."
2. "Each annotation says what you marked, where it is in the source, and what your note says."
3. "For read items you get notes.md instead: your highlights and notes in page order, plus the annotated PDF."

### 12 · Sinks: where the review goes (40 s)
Visual: review bundle on the left, five outlets on the right, each lighting up:
- `github_pr_comment`: one structured comment on the PR named in `context.repo` / `context.pr`
- `notion`: a page under the configured parent ("AI inbox") with notes and the annotated PDF
- `dropbox_folder`: `/Inkloop/outbox/<Title> [<docid>]/` with `annotated.pdf`, `notes.md`, `review.json`
- `webhook`: a signed POST (Standard Webhooks) with links
- `github_dispatch`: `repository_dispatch` carrying the item id, to start a new agent run
Plus a sixth, always-on: "pull by id" (`inkloop review <id>`).
Routing rule as a tiny flow: `reply_to` on the item, else the profile default. Defaults: review → pull only; read → notion, else dropbox_folder.
Safety tags: `reply_to` takes names of sinks configured on the hub, never a URL from the sender; GitHub sinks only write to repos on an `allowed_repos` list; each delivery is its own row with its own retries.
Captions:
1. "Sinks push the review out. Five kinds, and pulling by id always works."
2. "An item names its sinks with reply_to. Otherwise the profile decides: review items wait to be pulled, read items go to Notion."
3. "A sender can only name a sink you configured. It can never hand the hub an arbitrary URL to post your notes to."

### 13 · Architecture: two Workers (50 s)
Visual: the architecture diagram, built up in layers.
Left box **inkloop-hub** (Worker): four entry points on its edge: `fetch` (HTTP API), `email`, `queue` (consumer), `scheduled` (cron, every 5 min). Inside/attached: **D1** (tables `tokens, items, ink, reviews, deliveries, inbound, kv, events`), **R2** bucket `inkloop-artifacts`, **Queue** `inkloop-jobs` with a dead-letter queue. Outbound arrows to: Dropbox, Anthropic + Gemini, GitHub, Notion. Label: "holds every credential; never parses hostile binary formats".
Right box **inkloop-press** (Worker): "Typst WASM typesetting + ink analysis". Methods: `typeset`, `inspectInk`, `analyzeInk`, `crop`. Label: "no credentials, no routes, no public URL; only an R2 binding". Connection between them: "service binding (RPC)". Both read and write the shared R2 bucket by key, so large files never cross the RPC boundary.
Around them, the repo layout as a legend: `packages/core` (types, zod schemas, the contract), `packages/render`, `packages/ink`, `packages/interpret`, `apps/hub`, `apps/press`, `apps/cli`, `apps/plugin`, `skill/inkloop`, `examples/github`.
Captions:
1. "Under the pipeline: two Cloudflare Workers, TypeScript throughout, on the 5-dollar plan."
2. "The hub holds every credential and all state: D1 for records, R2 for files, one queue for work, a cron every five minutes."
3. "Press does the heavy, risky work: typesetting and parsing untrusted markdown, PDFs and ink files. It has no credentials and no public URL."
4. "The split is the security model. Hostile input is only ever parsed where there is nothing to steal."
5. "They talk over a service binding and share one R2 bucket, so big files are passed by key, not copied."

### 14 · Reliability (50 s)
Visual: a queue lane with typed messages moving through: `render`, `deliver`, `device.poll`, `ink.observed`, `interpret`, `sink`, `source.poll`. Above it D1 labelled "source of truth". Show a message being lost (fades out), then the cron sweep finds the stuck row and re-enqueues it. Show a failing job retrying with growing gaps 15 s, 30 s, 60 s, 120 s, 240 s, then landing in the DLQ and the row marked `failed`. Finally an event trail card for one item (as `inkloop status` shows it): `received → rendered → delivered → ink.received → review.started → reviewed`.
Facts: queue messages carry ids only; handlers re-read D1 and are idempotent. Retries: up to 5, backoff 15/30/60/120/240 s, then dead-letter queue and the row is marked failed with the error. Cron every 5 minutes re-enqueues anything stuck (no progress for 15 minutes; a pending review after 25) and polls Dropbox; a step re-enqueued 3 times without finishing is abandoned. Ink is stored by sha256, so the same sidecar uploaded twice is recorded once. Every status transition writes a row to `events`.
Captions:
1. "Reviews take hours, so nothing can depend on a process staying alive."
2. "D1 is the source of truth. Queue messages carry only ids, and every handler is idempotent."
3. "A failed step retries with backoff, then lands in a dead-letter queue and the item is marked failed with the reason."
4. "A cron sweep every five minutes re-enqueues anything stuck. A lost message delays work, but never loses it."
5. "Every transition is written to an audit trail, so 'why is this stuck' is one command: inkloop status."

### 15 · Using it: the CLI (50 s)
Visual: a terminal, commands typed one at a time with realistic output (keep output short).
```
$ inkloop login --url https://inkloop.nicholascharriere.com
$ inkloop send plan.md --kind plan
itm_3f9c2a1b7e0d4c5a6b7c  ae0a8a  received
$ inkloop send https://example.com/essay        # read profile; the hub fetches it
$ inkloop list --status delivered
$ inkloop status itm_3f9c…                      # where it is, why it is stuck, event trail
$ inkloop review itm_3f9c… --download ./review  # summary.md, review.json, annotated.pdf, crops/
$ inkloop done itm_3f9c…                        # force Done with the latest ink
```
Side notes that appear: markdown and .txt default to review, URLs/HTML/PDFs default to read; running the same send twice returns the first item ("already sent"); exit code 3 means "no review yet, come back later"; tokens are scoped `submit`, `read`, `device`, `admin`, stored hashed, revocable (`inkloop token create --name laptop --scopes submit,read`).
Then a second small panel "For agents: `skill/inkloop`" with its three rules: write short (under about 10 tablet pages), send once and record the id, never wait or poll for the review.
Captions:
1. "Day to day you use the inkloop CLI. send takes a file, stdin, or a URL."
2. "status explains where an item is and why. review downloads the bundle."
3. "Agents use the same CLI through a skill. Its main rule: send, record the id, and stop. Reviews take hours, so never wait."

### 16 · Using it: a PR, end to end (45 s)
Visual: a swimlane across GitHub, hub, tablet.
1. PR opened (not a draft) → `examples/github/explain-pr.yml` runs → Claude Code, with a full checkout, writes an explanation: summary, how it works, risk areas, numbered questions with tick boxes and answer boxes.
2. The workflow POSTs it to the hub with `reply_to: ["github_pr_comment"]`, `context: {repo, pr}` and an idempotency key of repo + PR + head SHA. A PR comment records the item id.
3. `PR #12 <title> [a1b2c3].pdf` appears on the tablet. You annotate, tick Done.
4. The hub posts one structured comment on the PR: each mark, what it points at, the transcribed note, links to the crops.
5. Optional: `apply-review.yml` is triggered by a `repository_dispatch` and has Claude Code address the review on the PR branch.
Decision tag: "Why a GitHub Action and not a webhook into the hub? The agent gets a full checkout, and the hub stays a simple authenticated submit endpoint."
Captions:
1. "The flow that started this project: a PR is opened, and an explanation lands on your tablet."
2. "A GitHub Action has Claude Code write the explanation, with questions you can answer by ticking boxes or writing."
3. "You review with a pen and tick Done. Your feedback returns as one structured PR comment."
4. "An optional second workflow starts a fresh agent run that applies your review to the branch."

### 17 · Using it: reading (25 s)
Visual: three small entry gestures → tablet → Notion page mock.
- forward an email to `in@inkloop.nicholascharriere.com`
- drop a file into `/Inkloop/inbox/` in Dropbox
- `inkloop send https://…`
Then the tablet with highlights, then a Notion page under "AI inbox" titled with the article name: annotated PDF attached, highlights as quotes, notes under them (format of `notes.md`).
Captions:
1. "For reading, forward an email, drop a file in a Dropbox folder, or send a URL."
2. "Highlight and scribble, tick Done, and your notes are filed as a page in your Notion AI inbox, with the annotated PDF."

### 18 · How it was built (35 s)
Visual: a timeline of the afternoon of 29 Nov 2026, about three hours, with agent dots appearing in waves.
- 19:13 You describe the idea. 5 research agents: device transports, Cloudflare building blocks, agent triggers and return paths, content types and ink capture, prior art.
- 19:21 30 product questions prepared. You answer the key ones: Dropbox is fine; a plugin is welcome; Done must be explicit; non-agent content is in scope; Notion for reading exports; no Python or Docker; "start building, don't stop at the spec".
- 20:03 A spec and shared type contracts (`packages/core`) are written first, so builders can work in parallel.
- 20:07 Wave 1, four Opus 5.5 builders: typesetting, ink parsing, hub core, interpretation.
- 20:44 Wave 2: sources and sinks, CLI + skill + GitHub workflows, the Manta plugin.
- 21:28 Two independent review agents find real defects: sinks re-firing on every sync after Done, double-posting under retries, memory blow-ups from hostile tables and images. All fixed, each with a test.
- 22:06 479 tests passing, typecheck clean. About 15,000 lines of TypeScript.
Captions:
1. "All of this was built by agents in about three hours."
2. "Research first, then your decisions, then a spec and shared types, so builders could work in parallel."
3. "Two independent reviews then found real bugs, including reviews re-sending on every sync. Each fix came with a test."

### 19 · What is verified, and what is not (40 s)
Visual: a two-column ledger. Left "Verified locally" (ticks), right "Not yet" (open boxes). Be exact.
Verified locally:
- 479 tests pass, including an end-to-end suite: submit → typeset → synthetic ink → review → sinks
- Typst WASM typesetting runs in the local Workers runtime (7 pages in about 0.25 s warm)
- `.mark` parser pixel-identical to supernotelib on 66 pages from public device files
Not yet:
- Nothing is deployed
- No sidecar from your own tablet; ink thresholds tuned on synthetic strokes only
- No live model call (no API keys on the build machine); request shapes tested against fakes
- Dropbox, GitHub, Notion, email: tested against fakes of each API
- The plugin has never run on a Manta
- Known gaps: CJK/Arabic/Hebrew print as boxes; math prints literally; diagrams print as code
Captions:
1. "Be clear about the state: built and tested locally, not deployed."
2. "Nothing has run against your real Manta, your Dropbox, or a live model API."
3. "So the first real document will find things. That is expected, and the setup guide is ordered to surface them one at a time."

### 20 · Your next steps (35 s)
Visual: a numbered checklist that ticks down the screen, each with its command or file.
1. Create Cloudflare resources: D1 `inkloop`, R2 `inkloop-artifacts`, queues `inkloop-jobs` + `inkloop-jobs-dlq`. Deploy press, then hub.
2. Set secrets on the hub (admin token, signing key, Dropbox, model keys, GitHub, Notion). `inkloop dropbox-auth` mints the Dropbox token.
3. Fill in `INKLOOP_CONFIG`; enable Email Routing for `in@inkloop.nicholascharriere.com`.
4. On the Manta, add `/Supernote/Document/Inkloop` to the Dropbox folders to sync.
5. Send a short markdown file. Annotate, tick Done, sync. Compare the review with what you wrote.
6. Keep that first real `.pdf.mark`: it is the fixture for tuning the ink thresholds.
Pointers: `docs/setup.md` (the checklist), `docs/spec.md` (the design), `apps/plugin/README.md` (device test checklist). Also: everything is uncommitted on branch `hub-rebuild`.
Captions:
1. "To take it live, follow docs/setup.md: Cloudflare resources, secrets, config, email routing."
2. "Then send one short document, mark it up, and tick Done."
3. "The first real ink file from your tablet is the most valuable thing you can bring back."

### 21 · End card (6 s)
Visual: the pipeline chain once more, small, with the loop closing back to the start. "inkloop" wordmark. Line: "source → typeset → tablet → ink → Done → interpret → sinks".
