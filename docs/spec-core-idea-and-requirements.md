# inkloop — core idea and requirements

**Product:** inkloop
**Owner:** Nicholas Charriere
**Status:** requirements for v1. This document states *what* the product must do and the environment it must live in. It deliberately contains no design, technology, or architecture choices; those belong in a separate solution document that references the requirement IDs below.

**Conventions.** MUST, MUST NOT, SHOULD, SHOULD NOT, and MAY are used as in RFC 2119. Every requirement has a stable ID (`FR-`, `NFR-`, `SEC-`, `PLAT-`, `OOS-`, `SC-`) so other documents can cite it. Facts are labelled **[verified]** when they were checked on Nicholas's own device or files, **[official]** when taken from the vendor's documentation, and **[unverified]** or **[assumption]** otherwise.

---

## 1. Core idea

AI agents and coding tools produce plans and documents. Nicholas wants to read those documents on his **Supernote Manta** e-ink tablet, annotate them by hand with the pen, and get the annotations back to the AI so it can revise the plan.

inkloop is that round-trip: **document out to the tablet, handwritten review back to the agent.**

v1 is a **generic, agent-agnostic** interface. Any agent — in a GitHub pull request flow, in a chat conversation, in a sandbox, or on any computer — must be able to submit a document and later retrieve the review. There is no vendor-specific bridge (not Cursor-only, not Claude-only, etc.).

## 2. Inspiration (product context, not a spec)

A post by @huntie (Alex Hunt) on 2026-11-27, "My favourite way to review agent plans ☕️" (https://x.com/huntie/status/2126278478295109862), shows two photographs of a typeset proposal PDF on a Supernote Manta held in portrait, with a stylus. Visible marks include a diagonal cross-out of a code block, strike-throughs, a bracket around a numbered principle, and a margin note reading "rewrite" with a leader line to the bracketed text.

These photos motivate the product. They do not by themselves define which annotation types are required; those come from Nicholas's stated needs and from marks observed on his own tablet (§5.3).

## 3. Users and actors

- **Nicholas** — the only human reviewer in v1. He reads on the Manta, writes with the pen, and syncs the tablet.
- **Agents** — any AI agent or coding tool, on any computer or sandbox, in a GitHub PR flow, in a chat conversation, and so on. Many agents may exist over time. An agent is **not** trusted with Nicholas's personal files.

## 4. Core user journeys

The defining property of every journey is an **asynchronous gap of hours, sometimes a day**, between sending a document and the review existing. Nobody waits synchronously for the pen.

**J1 — Sending a document.** An agent has a plan in markdown. It submits the plan to inkloop and immediately receives a **handle** (a ticket) that identifies this submission. The agent saves the handle wherever it can (in its notes, in a PR comment, in a reply to the user) and then **stops**. It does not sit in a loop waiting for Nicholas.

**J2 — It appears on the Manta.** Without Nicholas doing anything other than his normal tablet sync, the document shows up in a known folder on the Manta as a readable, full-screen document with room in the margin to write.

**J3 — Reading and annotating.** Nicholas reads it whenever he likes. He circles words, underlines, brackets paragraphs, strikes things out, crosses out blocks, and writes notes in the margin, often with an arrow to what the note is about. He may annotate in several sittings.

**J4 — Returning the annotations.** Nicholas syncs the tablet. That is the only action he takes. inkloop notices the annotations and turns them into a review.

**J5 — The agent retrieves and uses the review.** Later — possibly after the original conversation, sandbox, or CI run is gone — Nicholas, the same agent, or a later session of it uses the saved handle to fetch the review. The review tells the agent what was marked, where, and which handwritten note belongs to which passage, and includes images of the handwriting. The agent revises the plan and, if needed, submits the revision as a new document (J1 again).

## 5. Functional requirements

### 5.1 Submission and retrieval

- **FR-1** An agent MUST be able to submit a document and receive a handle in the same exchange, without waiting for any human action.
- **FR-2** The handle MUST be durable and self-sufficient: an agent that holds only the handle and its own access credential MUST be able to retrieve the review hours or days later, in a different session or on a different computer.
- **FR-3** An agent MUST be able to check the state of a submission (for example: not yet on the tablet, on the tablet, reviewed) with a single, cheap request. The interface MUST NOT require an agent to keep a connection or process open until a review exists.
- **FR-4** The interface MUST be usable by any agent with ordinary internet access and the ability to make HTTPS requests; it MUST NOT require a vendor-specific client.
- **FR-5** An agent MUST only be able to see submissions and reviews it is authorised for (by default, its own).
- **FR-6** A revised plan MUST be delivered as a **new document**. inkloop MUST NOT overwrite or replace a document already delivered to the tablet (see PLAT-5).
- **FR-7** Annotating the same document again after a review was produced MAY produce additional (draft) reviews of that document. Each MUST be distinguishable and retrievable.

### 5.2 Input

- **FR-10** inkloop MUST accept **markdown**, GitHub-flavoured: headings, paragraphs, emphasis, ordered and unordered lists, task lists, tables, block quotes, inline code, and fenced code blocks.
- **FR-11** Other input formats MAY be supported later.
- **FR-12** inkloop MAY enforce a size limit on submissions. The working cap is **512 KB** of markdown. Over-limit submissions MUST be rejected with a clear error rather than silently truncated.
- **FR-13** Content in a submission that would cause inkloop to fetch remote resources (for example remote images or includes) SHOULD NOT be fetched; it MAY be dropped or shown as a placeholder.
- **FR-14** Each submission SHOULD carry a title and MAY carry a free-form source description (for example a repository and PR, or a chat).

### 5.3 Reading experience on the Manta

- **FR-20** A delivered document MUST fill the Manta's **1920×2560 portrait (3:4)** screen without letterboxing: the page aspect ratio MUST be 3:4.
- **FR-21** Every page MUST leave generous **right-margin room** for handwritten notes.
- **FR-22** Type MUST be high-contrast and comfortable to read on e-ink. Mid-grey fills that dither on e-ink MUST be avoided.
- **FR-23** Code blocks, tables, and task lists MUST remain legible and recognisable as such.
- **FR-24** Each page SHOULD show the document's identity (title and/or identifier) and its position (page *n* of *N*).
- **FR-25** The delivered document's name SHOULD let Nicholas recognise it in the tablet's file list, and SHOULD carry an identifier that ties it back to the submission.

### 5.4 Annotations that MUST be understood

Annotation types, as needed for the product and, where noted, as observed on Nicholas's own Manta (firmware Chauvet 3.31.45) on a real annotated test document **[verified]**:

- **FR-30** **Circles** around a word or short span. *(observed)*
- **FR-31** **Underlines**. *(observed)*
- **FR-32** **Brackets** around a block of text. *(observed)*
- **FR-33** **Strikes / strike-throughs** through words or lines. *(required by Nicholas's needs and the inspiration; not present on the real test document)*
- **FR-34** A **cross-out (X)** of a block SHOULD be understood. *(seen only in the inspiration photos; not yet observed on Nicholas's device, hence SHOULD)*
- **FR-35** **Margin notes paired with what they point at** MUST be understood, including:
  - a note connected to its target by a drawn leader or arrow *(observed)*;
  - several notes stacked beside a table, each tied to its own row *(observed)*.
- **FR-36** For every note, inkloop MUST present **both** the mark on the body text and the note, **as a pair**, so the agent can see what the note refers to.
- **FR-37** Ink that inkloop cannot classify MUST still be returned (as an unclassified mark with its location and image), never discarded.
- **FR-38** Handwritten text in notes does **not** need to be transcribed (see OOS-1).

### 5.5 What the agent gets back

- **FR-40** The agent MUST be able to determine what was marked, where (page and printed text), and which notes attach to which marked spans.
- **FR-41** **Images of handwriting are an acceptable way to convey note content. OCR is not required in v1.** This is a decided requirement.
- **FR-42** The review SHOULD include:
  - a short written summary listing each mark, its kind, the marked words, and enough surrounding printed text to identify the anchor unambiguously;
  - an image of each mark, and an image of each mark-plus-note pair showing the note next to the printed text it refers to;
  - annotated page images and/or an annotated PDF (the original pages with the ink overlaid).
- **FR-43** The review MUST carry enough identity to be unambiguous: which document, which review of that document, and which page each mark is on.
- **FR-44** The original source markdown SHOULD be retrievable together with the review.
- **FR-45** The summary MUST NOT present guessed transcriptions of handwriting as fact.

## 6. Non-functional requirements

Nicholas's stated priorities are **simplicity, features, and reliability**. **Time and effort are not a concern.** Requirements below are not to be traded away to finish sooner, and no document about inkloop needs to quantify work.

- **NFR-1 Simplicity.** The system MUST be simple enough for Nicholas (or a new agent with no context) to operate and to reason about end to end. Fewer moving parts SHOULD be preferred when features and reliability are equal.
- **NFR-2 Features.** Features that serve the journeys in §4 MUST NOT be stripped to ship faster.
- **NFR-3 Reliability: no lost annotations.** Once inkloop has observed an annotation file with ink, the resulting review MUST eventually be produced and stored durably, even across crashes, restarts, or missed change notifications.
- **NFR-4 Idempotency.** Processing the same annotation bytes for the same document more than once MUST NOT create a new review. Only changed annotations produce a new review.
- **NFR-5 Settling.** inkloop SHOULD wait until annotations have stopped changing for a quiet period before producing a review, so a single sync or a burst of syncs yields one review rather than many partial ones.
- **NFR-6 Eventual detection.** New annotations MUST be detected without Nicholas doing anything beyond syncing the tablet, and MUST be detected even if an individual change signal is lost.
- **NFR-7 Availability.** Agents SHOULD be able to submit and retrieve at any time. Temporary unavailability of an internal step MUST delay work, not lose it.
- **NFR-8 Observability.** It SHOULD be possible to see, for any submission, what state it is in and why it is stuck if it is.
- **NFR-9 Fidelity.** Annotation positions in returned images and annotated pages MUST line up with the printed text they were drawn on.

## 7. Security and privacy

Nicholas's **main Dropbox** account holds sensitive material unrelated to this product.

- **SEC-1** Access to that Dropbox MUST be limited to **Supernote-related paths**: the tablet's synced tree (`/Supernote` at the account root) plus a product-owned tree (for example `/Inkloop`) if one is used. The rest of the account MUST NOT be listed, searched, read, or written.
- **SEC-2** Within `/Supernote`, inkloop SHOULD only add new documents to the agreed plans folder and read annotation files; it MUST NOT modify, move, or delete Nicholas's existing files there.
- **SEC-3** **No Dropbox credential MAY be given to agents** or exposed through any agent-facing interface. No agent action MAY result in arbitrary Dropbox access.
- **SEC-4** The agent interface MUST be generic and agent-agnostic (restates FR-4 as a security boundary: one interface, one access model).
- **SEC-5** The system MUST NOT depend on a particular always-on personal computer (a laptop, the bot's machine, a home server). Nicholas has rejected designs that stop working when such a machine is asleep or gone.
- **SEC-6** Each agent's access MUST be **revocable independently**, without rotating Dropbox credentials and without affecting other agents.
- **SEC-7** Agent credentials SHOULD be scoped to the minimum (submit, and read own submissions) and SHOULD expire.
- **SEC-8** Annotations MUST NOT be lost (duplicate-safe, durable once observed; see NFR-3, NFR-4).
- **SEC-9** Review artifacts (images of Nicholas's handwriting, his source documents) MUST NOT be publicly listable. Any shareable links to them SHOULD be unguessable and SHOULD expire.
- **SEC-10** Untrusted agent-submitted content MUST be treated as hostile input. Processing it MUST NOT expose Dropbox credentials.
- **SEC-11** Agent credentials MUST NOT be stored in a form that lets anyone who reads the stored data use them.

## 8. Platform constraints

These are facts about the tablet and its sync that the product must live with. They are not design choices.

- **PLAT-1** The device is a **Supernote Manta**, firmware **Chauvet 3.31.45**, screen **1920×2560** pixels portrait, device code `N5` (recorded in its annotation files). **[verified]**
- **PLAT-2** The Manta syncs **natively via Dropbox** (Settings → Drive → Dropbox). A folder named `Supernote` is created at the Dropbox account root and must not be renamed or moved. **[official]**
- **PLAT-3** Nicholas's plans folder is **`/Supernote/Document/Plans/`**. **[verified]** (An earlier invisible soft-hyphen in the folder name was fixed by renaming; the folder is now a clean `Plans`.)
- **PLAT-4** Sync on the device is a **manual tap** of the sync icon. Official documentation describes Auto Sync for Supernote Cloud, not for Dropbox. **[official]** The product therefore cannot assume annotations arrive promptly or continuously.
- **PLAT-5** Ink on a PDF is stored in a **sidecar file** named `<pdf filename>.pdf.mark` next to the PDF. **The PDF itself is not modified.** The sidecar is matched to its PDF **by filename only**; renaming or replacing the PDF orphans or mis-aligns the ink. **[verified on a real annotated document; sidecar naming also documented in community sources]**
- **PLAT-6** Stroke coordinates in the sidecar are **screen pixels** (1920×2560 on the Manta), not PDF units. **[verified]**
- **PLAT-7** Pages in the sidecar are identified by footer `PAGE` keys that are **1-based** PDF page numbers. Only pages with ink appear. **[verified]**
- **PLAT-8** A real sidecar from this firmware has been parsed successfully; its file signature is `SN_FILE_VER_20260016`. **[verified]**
- **PLAT-9** On that real sidecar, on-device handwriting recognition was not present (`RECOGNSTATUS=0`, no recognised text). inkloop MUST NOT depend on device-side OCR in v1. **[verified]**
- **PLAT-10** Community sources report that merely opening a PDF can produce an empty sidecar. **[unverified for this project]** inkloop SHOULD treat an empty or ink-free sidecar as "no review" rather than as an error.
- **PLAT-11** Annotations are assumed to be made with the page un-zoomed and in portrait; the sidecar is assumed to store un-zoomed page coordinates. **[assumption]**

## 9. Out of scope for v1

- **OOS-1** OCR or transcription of handwriting (see FR-41).
- **OOS-2** On-device AI chat. A tablet-side action or plugin is neither required nor forbidden for v1; whether v1 needs an explicit on-tablet "done" signal is open (Q1).
- **OOS-3** A vendor-specific agent bridge (Cursor-only, Claude-only, etc.).
- **OOS-4** Zoomed or landscape annotation (relies on PLAT-11 **[assumption]**).
- **OOS-5** Producing the same document at A4/Letter for printing or sharing, where that conflicts with full-screen 3:4 (FR-20). See Q3.
- **OOS-6** Granting agents any Dropbox access (SEC-3).
- **OOS-7** Any dependence on one personal machine being online (SEC-5).
- **OOS-8** Human reviewers other than Nicholas.

## 10. Open questions (product only)

- **Q1** Does v1 need an explicit on-tablet "done" signal (for example Approve / Revise), or is a settled annotation file after a quiet period (NFR-5) enough to call a review ready? (This is why OOS-2 does not rule out tablet-side software.) Until answered, reviews produced from settled annotations are treated as drafts (FR-7).
- **Q2** In addition to path restriction on the main Dropbox account (SEC-1), does Nicholas want a separate Dropbox account used only for the Manta, so that any Dropbox credential can reach only tablet material?
- **Q3** Are A4/Letter variants of documents wanted later (OOS-5)?

## 11. Success criteria

v1 is successful when all of the following can be demonstrated:

- **SC-1** An agent with only an HTTPS client and its own credential submits markdown and immediately receives a handle (FR-1, FR-4).
- **SC-2** After a normal tablet sync, the document is in `/Supernote/Document/Plans/` and reads full-screen on the Manta with no letterboxing and a usable right margin; code, tables, and checklists are legible (FR-20–FR-24).
- **SC-3** Nicholas circles, underlines, brackets, strikes, and writes margin notes (including arrowed notes and notes beside table rows); after sync, the review lists each mark with its anchor text and pairs each note with its target, with images (FR-30–FR-36, FR-40–FR-43).
- **SC-4** The agent, in a new session hours later, retrieves that review — including handwriting images and the source markdown — using only the saved handle and its own credential, with no Dropbox credential (FR-2, FR-44, SEC-3).
- **SC-5** Re-observing the same annotation file does not create a new review; changing it does (NFR-4, FR-7).
- **SC-6** Annotations are not lost if a change signal is missed or a processing step fails and restarts (NFR-3, NFR-6).
- **SC-7** Revoking one agent's access stops that agent only, without touching Dropbox credentials or other agents (SEC-6).
- **SC-8** Nothing outside `/Supernote` and the product-owned tree is ever listed, read, or written in Dropbox (SEC-1).
- **SC-9** The whole flow works with every personal computer of Nicholas's switched off (SEC-5).
