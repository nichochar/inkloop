# inkloop: inbox/outbox research and open product questions

Date: 2026-11-29. Research was done by five web-research agents; nothing here was tested on the Manta or deployed. Claims marked **[unverified]** came from search snippets, memory, or docs that were silent.

## 1. The problem, restated

The prototype has one way in (an HTTP ticket API or `inkloop push`), one way to the tablet (Dropbox, manual sync tap), and one way out (pull by ticket, optional webhook). You want any agent-written thing to reach the Manta from many sources, and the review to go back out through many sinks, without the core caring which.

There are three legs, and they are separate problems:

| Leg | What moves | Today | What you asked for |
|---|---|---|---|
| **Intake** (world to hub) | A document to review | HTTP submit, CLI | Webhooks in (PR opened), email-in, folder drop, more |
| **Device** (hub to tablet and back) | PDF out, ink back | Dropbox, manual tap, 90 s debounce | Less clunky |
| **Return** (hub to world) | The review | Pull by ticket, one optional webhook | Webhooks out, per-source routing |

"Dropbox is clunky" is a device-leg complaint. "Webhooks and email" are intake and return. Folder sync shows up twice: as the tablet transport, and as a possible laptop-side inbox/outbox. A channel-agnostic design should make all three legs pluggable, but the device leg has far fewer realistic options and is where the daily friction is.

## 2. Proposed shape (for discussion, not decided)

**Core records**

- **Channel**: a configured adapter instance (`http`, `email:plans`, `github:myrepo`, `folder:laptop`, `device:dropbox`). Has a direction, config, and a secret reference.
- **Item**: one thing to review. Fields: `kind`, `title`, `source_channel`, `external_id` (dedupe), `thread_key` and `revision`, `reply_to[]`, and an opaque `context` blob handed back verbatim (session id, PR number, email Message-ID).
- **Artifact**: source, typeset PDF, layout map, annotated pages, crops.
- **Review**: verdict, annotations, form answers, summary. Several drafts per item allowed.
- **Delivery**: one row per attempt to push something somewhere. Covers both "PDF to tablet" and "review to sink".

**Adapter contracts**

- Source: `handle(request | message | file) -> Item[]`. It authenticates and normalises. Pollers also take a cursor.
- Sink: `deliver(review, target) -> {ok, retryable, receipt}`.
- Device transport: `put(pdf)`, `changes(cursor) -> ink blobs`.

**Rules that fall out of the research**

- Every source normalises to "markdown or HTML or PDF, plus a `kind` hint" before the core sees it. A new document kind is a template and an extraction strategy, not a new pipeline.
- Reply routing resolves in order: explicit `reply_to` on the item, then the source channel's default, then the global default. Pull by id is always available.
- `reply_to` names a preconfigured sink. Arbitrary callback URLs from senders are an SSRF and exfiltration path.
- Dedupe on `(channel, external_id)`: `Idempotency-Key` for HTTP, `X-GitHub-Delivery` for GitHub, `Message-ID` for email, content hash for folders. For PRs also key on `(repo, pr, head_sha)` so a new push is a new revision.
- A step that calls a model (for example "explain this PR") is a transform inside the pipeline, not part of an adapter.
- One Cloudflare Workflow instance per item: ingest, render, deliver to device, `waitForEvent` (up to 365 days), extract, then fan out one retried step per sink.

## 3. Device leg: getting files on and off the Manta

| Transport | Automation | What you do on the tablet | Risk | To build |
|---|---|---|---|---|
| **Custom plugin** | Pull and push on a button | Tap "Sync" or "Send review" | SDK is 0.x; needs a native module for file writes | `.snplg` plus Worker endpoints |
| **Supernote Cloud, unofficial client** | Auto sync fires on "Back to Files" | Close the file | Login may demand an emailed OTP; API changed in 2026 | Worker client, token store |
| **Private Cloud impersonation** | Same trigger plus Socket.IO push | Nothing | Large protocol; not box-free without a port | Port `allenporter/supernote` or run it on a box |
| **Dropbox (today)** | Manual | Tap sync | Low | Built |
| Syncthing sideload | Continuous if it survives sleep | Nothing | Unsupported; needs a peer machine | Peer and watcher |
| Browse & Access | LAN only | Open it each time | Undocumented | LAN script |
| Mail app | Manual save per attachment | Several taps | Low | Email sender |

Key facts:

- Auto Sync exists only for Supernote Cloud and Private Cloud. Dropbox, Google Drive and OneDrive are manual-tap; no 2026 firmware changed that. Auto Sync is not a timer: it fires when you tap "Back to Files". Whether it covers `Document/` and `.mark` files, and whether it pulls new server files without a tap, is **[unverified]**.
- Plugins (React Native 0.79 + `sn-plugin-lib`) can add a toolbar button in the document reader, use HTTPS `fetch`, and read and write `Document/`, `EXPORT/`, `INBOX/`. There is no background or scheduled execution. The pure-JS SDK cannot write binary files, but `golanor/supernote-calibre` bundles `react-native-blob-util` to download books to storage.
- Plugin APIs may remove the need to parse `.mark` server-side: `getElements` (strokes), `getMarkPages`, `generateMarkThumbnails`, and `recognizeElements` (on-device handwriting recognition). Whether these work on PDF annotation ink is **[unverified]**.
- A plugin button is the cleanest explicit "done" signal. Without a plugin, a printed sign-off box on the last page does the same job (section 6).
- Native "export with annotations" burns ink into a PDF; landing folder for PDFs is likely `EXPORT/` **[unverified]**.
- Sideloading APKs is an official toggle (Settings > Security & Privacy > Sideloading). Syncthing worked on a Nomad in Dec 2024; nothing found for 3.31.

Ranking, for both directions: plugin first, Supernote Cloud second if auto sync proves out, Dropbox as the fallback that already works.

Sources: [firmware changelog](https://support.supernote.com/changelog-for-manta-and-nomad), [auto sync](https://support.supernote.com/supernote-cloud-auto-sync), [Private Cloud setup](https://support.supernote.com/setting-up-your-own-supernote-private-cloud-beta), [plugin docs index](https://docs.supernote.com/llms.txt), [allenporter/supernote](https://github.com/allenporter/supernote), [sncloud-go](https://github.com/altessa-s/sncloud-go), [rnbennett/supernote-cloud](https://github.com/rnbennett/supernote-cloud), [superclaude](https://github.com/eternauta1337/superclaude), [supernote-calibre](https://github.com/golanor/supernote-calibre), [export-Epub-to-pdf](https://github.com/Gnaciux/supernote_export-Epub-to-pdf), [send-to-mac](https://github.com/superprat/supernote-send-to-mac), [snbackup](https://github.com/theburningbush/snbackup), [Syncthing guide](https://github.com/dwongdev/sugoi-supernote/blob/main/Guides/how_to_selfhost_sync.md).

## 4. Intake and return: how agents plug in

**Trigger: "PR opened, explain it, send to tablet"**

| Option | Hub must expose | Notes |
|---|---|---|
| GitHub Action with `anthropics/claude-code-action@v1` | Authenticated `POST /documents` | GA. Agent has a full checkout and your skill. One YAML file and two secrets per repo. Bot-authored and fork PRs don't run by default |
| Claude cloud scheduled task with a GitHub trigger | Same endpoint (hub domain must be allowlisted) | No YAML. Research preview; events over hourly caps are dropped |
| Hub receives the GitHub webhook and calls the Messages API | Webhook receiver, GitHub token, Anthropic key | All yours, deterministic, but sees only the diff. About $0.06 per PR on Sonnet 5.5 for a 20k-token diff |
| Cursor Automations, Codex Action, Copilot | Same `POST /documents` | A plain HTTP submit covers all of them |

The first option is the simplest robust one. Either way the hub only needs an authenticated HTTP submit.

**Return: the review exists hours later**

| Option | Verdict |
|---|---|
| Start a **new run** seeded with doc + review (`repository_dispatch`, or a scheduled task's `/fire` endpoint) | Most robust. Sessions expire or live on one machine; a self-contained bundle works with any agent |
| Pull via API or MCP `get_review` | Always on; nothing wakes the agent |
| PR comment with `@claude` | Works if posted with your own PAT. No image upload API; link hub-hosted images or use `gh --attach` (gh 2.99+) |
| Resume a session (`claude -p --resume`, `--cloud <session-id>`, Managed Agents `user.message`) | Possible but brittle across long gaps |
| Claude Code channels | Research preview; events are dropped if the session isn't open |
| Webhook, email | Good for notifying you or a custom listener |
| `SessionStart` hook that checks the hub for pending reviews | Cheap way to surface reviews the next time you open a session |

No MCP mechanism wakes an idle client. Treat MCP as pull-only.

**Interactive send ("send this plan to my tablet")**

- A small CLI plus a skill is the most portable core (any agent with a shell).
- A remote MCP server over the same API covers chat surfaces with no shell (Claude.ai, ChatGPT). ChatGPT reportedly needs OAuth **[unverified]**.
- A Claude Code plugin can bundle skill, MCP config and hooks. `ExitPlanMode` is matchable in `PreToolUse`, `PermissionRequest` and `PostToolUse`, and the hook payload carries the plan text. An `http` hook can POST it straight to the hub.

Sources: [GitHub Actions](https://code.claude.com/docs/en/github-actions.md), [routines](https://code.claude.com/docs/en/routines.md), [channels](https://code.claude.com/docs/en/channels.md), [hooks](https://code.claude.com/docs/en/hooks.md), [headless](https://code.claude.com/docs/en/headless.md), [Managed Agents events](https://platform.claude.com/docs/en/managed-agents/events-and-streaming), [gh media changelog](https://github.blog/changelog/2026-09-01-github-cli-media-in-issues-pull-requests-and-comments), [Cursor automations](https://cursor.com/docs/cloud-agent/automations), [Codex action](https://developers.openai.com/codex/github-action).

## 5. Cloudflare building blocks

Everything fits the $5 plan at personal scale (about 20 docs a day, 100 MB a month).

| Block | Use here | Key limits |
|---|---|---|
| Email Routing + Email Workers | Email inbox | Free inbound; 25 MiB per message; domain must be on Cloudflare DNS |
| Email Sending (public beta) | Notify you; reply into a thread later | 3,000 a month included; free to your own verified address; `In-Reply-To` and `References` allowed |
| Workflows | One instance per item | `waitForEvent` up to 365 days; per-step retries; 500k steps a month included |
| Queues | Ack webhooks fast; R2 events; dead letters | Max delay 24 h, so not enough alone for the long wait |
| D1 | Metadata | 5 GB included |
| R2 | Artifacts; optional bucket-as-inbox | 10 GB free; zero egress; `object-create` events to a Queue; presigned URLs up to 7 days |
| Browser Run (was Browser Rendering) | HTML to PDF, if wanted | 10 browser-hours a month included |
| Containers (GA April 2026) | Run the existing Python render pipeline | `enableInternet: false` blocks egress; 1 to 3 s cold start |
| Typst as WASM in a Worker | Alternative renderer | Bundle limit is now 64 MiB (Sept 2026); memory and startup fit **[unverified]** |
| `createMcpHandler` (Agents SDK) | Remote MCP server | Streamable HTTP, stateless; `McpAgent` is deprecated |
| Access + service tokens | Admin page and machine auth | Free under 50 users **[unverified]** |

Email details that matter:

- Authenticate senders on the `Authentication-Results` header that Cloudflare prepends (`dmarc=pass`), compared against the header `From:`. `message.from` is the envelope sender.
- Plus-addressing works (`ink+plan@...`) and the tag survives in `message.to`. Catch-all works on the apex domain only, not on subdomains.
- `message.reply()` allows one reply per inbound event, so a reply sent hours later must go through Email Sending.

Other points:

- Outbound webhooks should follow [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md): `webhook-id`, `webhook-timestamp`, `webhook-signature`; payload under about 20 KB with links to R2.
- R2 can't replace Dropbox as a laptop sync folder cleanly: no native sync client, `rclone` on a timer only.
- Two of the old "known unknowns" are resolved on paper: Containers can disable outbound internet, and the Worker bundle size no longer blocks Typst WASM.

Sources: [email limits](https://developers.cloudflare.com/email-service/platform/limits/), [email runtime API](https://developers.cloudflare.com/email-routing/email-workers/runtime-api/), [email pricing](https://developers.cloudflare.com/email-service/platform/pricing/), [Workflows limits](https://developers.cloudflare.com/workflows/reference/limits/), [Queues limits](https://developers.cloudflare.com/queues/platform/limits/), [R2 events](https://developers.cloudflare.com/r2/buckets/event-notifications/), [Containers outbound](https://developers.cloudflare.com/containers/platform-details/outbound-traffic/), [Worker size change](https://developers.cloudflare.com/changelog/post/2026-09-04-increased-worker-size-limit/), [remote MCP guide](https://developers.cloudflare.com/agents/guides/remote-mcp-server/).

## 6. Content kinds and reading the ink

Findings from the prototype code:

- Ink reaches the pipeline as a raster layer per page (supernotelib), not vector strokes. Field hit-testing works on raster; stroke order would need the plugin API.
- Anchoring uses PyMuPDF words under the ink. There is no map back to markdown lines.
- Non-3:4 PDFs are aspect-fitted by `placement.py`; that the Manta centres them the same way is an assumption.

Recommendations:

- **Keep Typst** (0.15.x) as the typesetting core. It can export element positions, which HTML-to-PDF engines cannot.
- **Emit a layout map** (`layout.json`: field id or source block to page and rectangle) next to every PDF. This is what makes forms machine-readable and maps ink to source lines.
- **Foreign PDFs**: impose each page onto a 3:4 inkloop page with the note margin, so ink mapping stays one scale factor.
- **Diffs** in black and white: `+`/`-` gutter glyphs, bold additions with a left bar, struck deletions, line numbers.
- **Diagrams**: Mermaid via `mmdr` (incomplete coverage) or pre-render; Graphviz via `diagraph`; fall back to printing the source.
- **Forms**: checkboxes of 28 to 32 pt read by ink-pixel fraction with three states (empty, marked, ambiguous); ruled answer boxes cropped for transcription; approve/revise/reject boxes; a "Done, send to agent" box as the explicit done signal.
- **Handwriting**: transcription by a vision model is now cheap (about $0.01 a page on Sonnet 5.5, $0.0005 on Haiku 5.5) and usable but imperfect; models interpret proofreading marks less reliably than they transcribe. Keep geometry deterministic, send crops plus anchored source text to a model, and label every derived value with its source and confidence. This would amend FR-45 and OOS-1.

| Kind | Template | Extraction |
|---|---|---|
| `plan`, `explainer` | Current `plan.typ` plus source map and verdict page | Free annotations |
| `diff_review` | Mono diff, per-hunk boxes | Annotations with path and line |
| `diagram` | Full-page figure | Annotations anchored to node labels |
| `questionnaire`, `quiz` | Question plus answer box or choices | Fields |
| `checklist`, `approval` | Large boxes plus sign-off | Fields only, no model |
| `passthrough` (PDF) | Imposed pages | Quote and bounding box |
| `digest` | One item per page run | Split per item |

Response schema v2 (field names): `event`, `doc{id, kind, revision, thread_id, parent_doc_id}`, `verdict`, `signed_off`, `fields[]{id, kind, value, state, transcription, crop}`, `annotations[]{kind, intent, target{text_quote, source_lines, diff_line, pdf_region}, body{transcription, crop, pair_crop}, suggested_edit}`, `free_notes[]`, `unclassified[]`, `summary_markdown`, `artifacts`. Anchors follow the W3C Web Annotation selector model.

Sources: [Typst location](https://typst.app/docs/reference/introspection/location/), [Typst query](https://typst.app/docs/reference/introspection/query/), [mmdr](https://typst.app/universe/package/mmdr/), [diagraph](https://typst.app/universe/package/diagraph), [form transcription study](https://arxiv.org/abs/2604.16504), [Claude vision docs](https://platform.claude.com/docs/en/build-with-claude/vision), [Web Annotation model](https://www.w3.org/TR/annotation-model/).

## 7. Prior art worth copying

- **Readwise Reader**: unguessable per-user email addresses (the address encodes routing; no sender allowlist), `saved_using` provenance as a first-class field, dedupe by natural key returning the existing item.
- **Send to Kindle**: approved-sender list; users complain about opaque async failures. Lesson: always return a receipt with a status URL.
- **Plannotator**: hooks `ExitPlanMode`, returns structured feedback (comment, delete, insert/replace, label). It moved to asynchronous delivery because slow reviews can't block a hook.
- **LangChain Agent Inbox / gotoHuman**: request types with allowed responses (accept, edit, respond, ignore); webhook URL resolved per request, then per type, then per agent.
- **Apprise**: a sink is a URL (`service://creds@host/target`), with tags selecting groups of sinks. No mature JS port; a small scheme-to-factory registry does it.
- **Maildir**: write to `tmp/`, rename into `new/`, consumer moves to `cur/`. The right shape for a folder inbox and outbox, with a sidecar JSON for metadata.
- **remarkdown** (reMarkable): the nearest existing product; its return path is pull-only. No Supernote project doing the full annotate-and-return loop was found.

Design traps:

1. Over-generalising connectors. Ship HTTP in and pull out; make email and GitHub thin shims over the same submit function.
2. Each channel has its own trust model (token, secret address, HMAC, filesystem). Authenticate inside the adapter.
3. The agent session is gone by the time the review exists. Persist and expose pull; treat push as best effort.
4. Content-type explosion. A `kind` hint selects a template and an extraction strategy.
5. Automated senders can flood a device you sync by hand. Batch, supersede stale revisions, expire items whose PR merged.

## 8. Experiments only the real device can settle

1. Does Supernote Cloud auto sync include `Document/` and `.mark`, and pull new files without a tap?
2. Does a plugin with `react-native-blob-util` load on 3.31.45 and write a PDF into `Document/` that shows up in Files?
3. Can a plugin read the raw `.pdf.mark`, and do `getElements` and `recognizeElements` work on PDF ink?
4. Checkbox thresholds on real ink: tick, X, fill, scribble-out.
5. Transcription bake-off on your handwriting (crop versus full page, two-model disagreement).
6. Does the Manta centre non-3:4 PDFs the way `placement.py` assumes?
7. Does Typst `location().position()` match the drawn rectangles for inline and page-broken fields?
8. Does a Supernote Cloud login from Cloudflare IPs trigger an OTP every time?

## Decisions so far (2026-11-29)

- **Dropbox is fine.** It is not a problem to solve; it stays as a working device transport. (Answers A1.)
- **A custom plugin is welcome.** Nicholas is on the Manta when he reviews, so one button press at the start (fetch) and one at the end (done) is acceptable. (Answers A2.)
- **Done is explicit.** The prototype used "page turned" as the signal; an "I'm done" button on the Manta is the wanted replacement. (Answers B5.)
- **Non-agent content is in scope.** Load anything, annotate it, export it off easily. (Answers C12.)
- **PDF stays the on-device format** (recommendation, see chat): fixed layout keeps ink coordinates stable; EPUB reflows and `.note` loses selectable text.

- **Non-agent export is an annotated PDF plus highlights and notes** as text.
- **Non-agent intake:** email, file in a folder, URL in the CLI.
- **Handwriting is transcribed by a model**, labelled as a guess. Sending crops to Anthropic or another API is fine. (Reverses OOS-1; amends FR-45.)
- **PR explanations:** the ink is feedback for the AI, returned as one structured PR comment.
- **MVP inboxes:** HTTP with CLI and skill, email-in, GitHub Action for PRs. MCP server is wanted but after the MVP.

## 10. Handwriting transcription model (researched 2026-11-29)

Prices were read from vendor pricing pages. Cost per 1,000 crops assumes about 400 prompt tokens and 150 output tokens, no thinking. Accuracy figures come from two vendor-run, single-run benchmarks, so treat gaps under a point as noise.

| Model | $/M in / out | $ per 1k crops | Handwriting evidence | Notes |
|---|---|---|---|---|
| Gemini 3.1 Flash-Lite | 0.25 / 1.50 | 0.61 | Tablet ink 1.00% CER (best of 8) | Refused 7 of 77 pages of copied published text |
| Claude Haiku 5.5 | 0.10 / 0.50 | 0.17 | Tablet ink 2.38% | No refusals; structured outputs confirmed |
| Gemini 3.8 Flash | 0.75 / 3.75 (doubles Jan 1) | 1.70 | InkSight 9.1% | Mid-tier check |
| Claude Sonnet 5.5 | 2 / 10 | 3.40 | InkSight 8.1% (rank 1 of 39) | Accuracy ceiling, tie-breaker |
| GPT-6 Luna | 0.10 / 0.50 | 0.17 | Tablet ink 2.62% | Weakest evidence |
| Workers AI `qwen3.8-27b` | 0.45 / 3.20 | unknown | InkSight 13.0% | Only on-stack option |
| Mistral OCR 4.1 | $4 per 1k pages | 4–5 | Older version only | Dedicated OCR |

Findings:

- On clean tablet ink every cloud model tested landed between 1.0% and 2.6% character error rate (one writer, 15 reMarkable pages). Cheap tiers are within a few points of flagships.
- General vision models beat dedicated OCR models on handwriting across three benchmarks.
- Most errors are the model substituting a plausible word for what was written. A "transcribe literally, do not correct" prompt cut this by 30 to 50% in one study. Higher reasoning effort made transcription worse and cost about four times more.
- Self-reported confidence is poorly calibrated. Disagreement between two vendors' models is a more promising error flag, but untested on handwriting.
- Send crops, not full pages: Gemini gives a full page the same token budget as a crop, and Claude downscales a full Manta page.
- Whether giving the model the surrounding printed text helps or biases it has no direct evidence. A two-pass design (transcribe blind, then classify intent with context) is an inference to test.
- No benchmark covers proofreading marks or margin notes on printed text.

Working recommendation, to be settled by a bake-off on Nicholas's own handwriting: Gemini 3.1 Flash-Lite and Claude Haiku 5.5 both transcribe every crop; where they disagree, Sonnet 5.5 breaks the tie or the crop is flagged. Refusals and truncations count as errors, never as blank notes. At 500 crops a day this costs well under a dollar a month.

Bake-off: 200 to 300 real crops (plain words, code identifiers, abbreviations, struck text, about 30 deliberately illegible), ground truth typed right after writing, measuring character error rate, exact match, identifier exact match, over-correction rate, abstention on the illegible set, and how well disagreement predicts errors. Needs handwriting samples and API keys; neither is on this machine today.

Sources: [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing), [Claude vision](https://platform.claude.com/docs/en/build-with-claude/vision), [Gemini pricing](https://aistudio.google.com/docs/pricing), [OpenAI pricing](https://developers.openai.com/api/docs/pricing), [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/), [Tagged Sync tablet test](https://taggedsync.com/blog/best-cloud-model-for-handwriting), [InkSight benchmark](https://www.inksight-app.com/handwriting-ocr-benchmark), [WildHandBench](https://arxiv.org/abs/2608.22959), [Do VLMs Read or Rewrite?](https://arxiv.org/html/2607.21617), [handwritten forms study](https://arxiv.org/html/2604.16504v1).

## 9. Product questions for Nicholas

Each has my default in brackets. Answer with a number and a letter, or overrule.

**A. The clunk**

1. What exactly is clunky about Dropbox today? (a) the manual sync tap, (b) the delay before a new doc shows up, (c) having to close the PDF before syncing, (d) no "I'm done" moment, (e) the Dropbox credential risk, (f) setup.
2. Would you install and maintain a custom plugin on the Manta if it gave you a "Send review" button and a "Fetch new" button? [Yes, spike it; it removes Dropbox from the loop entirely.]
3. Would you move the Manta from Dropbox to Supernote Cloud if that made sync automatic on closing a file? Do you use Dropbox on the tablet for anything else?
4. Is a box you own (the existing watcher machine) still ruled out, as SEC-5 says? [Yes, still ruled out.]

**B. Done and drafts**

5. Is a review ready when the ink has settled, or only when you explicitly say so? [Explicit: a printed sign-off box now, a plugin button later. Settled ink produces drafts that are stored but not pushed.]
6. Should a review ever fire sinks automatically without your sign-off? For example PR comments.

**C. Intake**

7. Which inboxes matter in the first build? Rank: HTTP/CLI/skill, auto-send on plan approval (hook), GitHub PR opened, email-in, folder drop, MCP tool for chat apps, phone share sheet, browser "send this page".
8. Email-in: what would you actually send? Forwarded emails to read, attachments (PDF), your own notes, newsletters? And does a reply by email make sense, or is email intake-only?
9. Do you have a domain on Cloudflare DNS you'd use for the email address?
10. For "PR opened", who writes the explanation? (a) an agent in a GitHub Action with the full checkout, posting to the hub, (b) the hub itself calling Claude on the diff. [(a): the hub stays a dumb pipe, and the explanation is better with a checkout.]
11. Which repos and whose PRs? Only PRs you open, PRs from agents, or everything on certain repos? Roughly how many a day?
12. Should non-agent content be in scope (articles, papers, PDFs you just want to read and mark up), or is this strictly agent-to-you review?

**D. Return**

13. When a review exists, what should happen by default? (a) nothing, you tell an agent to fetch it, (b) notify you, (c) start a new agent run with the review, (d) post a PR comment. [(a) plus (b) by default; (c) and (d) per source.]
14. For PR explanations, what is your ink for? Notes to yourself, review comments to post on the PR, or instructions for an agent to change the PR?
15. Who decides where a reply goes: the sender per item, rules per source, or both? [Both: sender names a preconfigured sink, otherwise the source default.]
16. Do you want the hub to notify you when something new is waiting for the tablet? Through what?

**E. Content**

17. Which kinds come first after plans? Rank: PR explainer, diff review, questionnaire, quiz, checklist/approval, diagram, arbitrary PDF, web page.
18. Should handwriting now be transcribed by a model, clearly labelled as a guess? [Yes; reverses OOS-1. Crops stay as ground truth.]
19. Is it acceptable for your handwriting crops to be sent to a model API (Anthropic)? Any other provider?
20. Questionnaires: do you want to answer by hand in boxes, tick choices, or both? Is a keyboard-free tablet the point?
21. One file per item, or a daily digest PDF for small items? [One file per item; digest only for approvals and short questions.]
22. When an agent sends v2 after your review, do you want change bars and a "what I did with each of your notes" table?

**F. Volume and housekeeping**

23. How many items a day do you expect once webhooks are on? Is there a cap you'd want on what reaches the tablet?
24. Should stale items be superseded or removed from the tablet automatically (PR merged, newer revision)? Today the hub never deletes anything under `/Supernote`.
25. How do you want to organise the tablet: one `Plans` folder, a folder per source, per kind, or an Inbox/Done split?

**G. Trust and scope**

26. Single user forever, or should the design leave room for other people or devices (a second tablet, a reMarkable)?
27. Is a separate Dropbox account for the tablet still on the table (Q2 in the spec), or does moving off Dropbox make it moot?
28. Is the Python render pipeline in a Cloudflare Container acceptable long term, or do you want everything in Workers?
29. Rewrite from scratch around the new model, or evolve this repo? [New repo for the hub; port the render and region code, keep the fixtures.]
30. Do you want a small web page to see the queue, item states, and channel config, or is CLI enough?
