/**
 * The narration script of the short cut: one entry per spoken line, per scene.
 * Each line is one visual beat (scenes sync to it with `C.cue(i)`), one audio
 * file (made by `npm run tts`) and one or more on-screen subtitles (long lines
 * are split automatically).
 *
 * The voice reads `spoken(text)` (see voice.ts), which spells out names and
 * abbreviations. Changing a line means re-running `npm run tts`; only changed
 * lines are regenerated.
 */
import { spoken } from "./voice.ts";

export const NARRATION: Record<string, string[]> = {
  S00: ["This is inkloop: a tour of what the agents built."],
  S01: [
    "Agents write a lot for you: plans, PR explanations, questionnaires.",
    "inkloop puts them on your Supernote Manta, so you review with a pen.",
    "Tick Done, and your ink comes back as a structured review the agent can act on. Articles and PDFs you just want to read work too.",
  ],
  S03: [
    "It is one pipeline. A source accepts a document and stores it as an Item.",
    "The item is typeset into a tablet-shaped PDF, and a device transport puts it on the Manta.",
    "You write on it, which can take hours or days.",
    "Only an explicit Done starts interpretation. Then sinks push the review out.",
  ],
  S04: [
    "There are four ways in. The HTTP API is the core, and the CLI, the agent skill and the GitHub Action are thin clients of it.",
    "Email, a Dropbox folder and URL fetch cover things you want to read. Each source has its own dedupe key, so a retry never creates a second document.",
  ],
  S05: [
    "Everything is re-typeset for the Manta's 3:4 screen, with a wide margin left free for notes.",
    "Task lists become boxes you can tick, an answer block becomes a ruled box for handwriting, and every page gets a Done box.",
    "These pages are real output from the repo's typesetter.",
    "Next to the PDF it writes a layout map, which later turns a pen stroke into a line range in your markdown.",
  ],
  S06: [
    "Two decisions shaped this stage. PDF, because with a fixed layout, ink at a pixel always sits on the same printed word.",
    "And you asked for no Python and no Docker, so the typesetter is Typst compiled to WebAssembly, inside an ordinary Worker.",
  ],
  S07: [
    "There are two device transports. Dropbox works today: the hub adds a PDF to a folder your tablet syncs.",
    "Your pen strokes are saved in a sidecar file next to the PDF, which the hub reads and never modifies.",
    "The second is a Manta plugin with Fetch and Done buttons. It is built, but has never run on a real device.",
  ],
  S08: [
    "Done is explicit. Ink without Done is stored, and nothing is interpreted or sent.",
    "There are three ways to say it: tick the box on any page, press the plugin button, or run inkloop done.",
    "After a review exists, later ink starts nothing, so a ticked box never re-sends on every sync.",
  ],
  S09: [
    "Reading the ink has two halves. The first is deterministic: no model involved.",
    "The sidecar becomes a pixel mask per page, and form fields are hit-tested first.",
    "The remaining ink is grouped into clusters, each tagged with the printed blocks it overlaps. This is real analyser output, on synthetic strokes.",
  ],
  S10: [
    "The second half uses vision models, only for what geometry cannot do.",
    "A structure pass groups clusters into annotations: this circle goes with that margin note, and it is about these printed words.",
    "A transcription pass reads each note from a close-up crop with two cheap models. If they disagree, a third breaks the tie and confidence drops.",
    "Every reading is labelled as a guess, and the crop of your handwriting is kept as ground truth.",
  ],
  S11: [
    "What comes back is a review bundle. The summary is written to paste straight into an agent: what you marked, where, and what your note says.",
    "For read items you get your highlights and notes in page order, plus the annotated PDF.",
  ],
  S12: [
    "Sinks push the review out: a PR comment, a Notion page, a Dropbox folder, a webhook, or a GitHub dispatch. Pulling by id always works.",
    "A sender can only name a sink you configured, never an arbitrary URL.",
  ],
  S13: [
    "Underneath are two Cloudflare Workers, on the $5 plan.",
    "The hub holds every credential and all state: D1 for records, R2 for files, one queue for work, and a cron every five minutes.",
    "Press does the risky work: typesetting, and parsing untrusted markdown, PDFs and ink files. It has no credentials and no public URL.",
    "That split is the security model: hostile input is only parsed where there is nothing to steal.",
  ],
  S14: [
    "Reviews take hours, so nothing can depend on a process staying alive.",
    "D1 is the source of truth. Queue messages carry only ids, and every handler is idempotent.",
    "A failed step retries with backoff, then lands in a dead-letter queue.",
    "A cron sweep re-enqueues anything stuck, so a lost message delays work but never loses it.",
    "And every transition is written to an audit trail.",
  ],
  S15: [
    "Day to day you use the inkloop CLI: send a file or a URL, check status, and download the review.",
    "Agents use the same CLI through a skill. Its main rule: send, record the id, and stop. Never wait for a review.",
  ],
  S16: [
    "The flow that started the project: a PR is opened, and a GitHub Action has Claude Code write an explanation with questions for you.",
    "It lands on your tablet. You review with a pen and tick Done, and your feedback returns as one structured PR comment.",
    "An optional second workflow starts a fresh agent run that applies your review to the branch.",
  ],
  S18: [
    "All of this was built by agents in about three hours.",
    "Two independent reviews then found real bugs, like reviews re-sending on every sync. Each fix came with a test.",
  ],
  S19: [
    "Be clear about the state. 479 tests pass locally, but nothing is deployed.",
    "Nothing has run against your real Manta, your Dropbox, or a live model API. So the first real document will find things.",
  ],
  S20: [
    "To take it live, follow the setup guide: Cloudflare resources, secrets, config, and email routing.",
    "Then send one short document, mark it up, and tick Done. That first real ink file is the most valuable thing you can bring back.",
  ],
  S21: ["That is the loop."],
};

/** What the voice reads for each line (used by scripts/tts.mjs). */
export const SAY = (text: string) => spoken(text);

/** A scene's lines for `buildCaptions`, with optional extra hold seconds per line (for visual build-ups). */
export const lines = (scene: string, holds: number[] = []) =>
  NARRATION[scene].map((text, i) => ({ text, hold: holds[i] ?? 0 }));
