# inkloop

Put anything worth reading with a pen onto a Supernote Manta, and get the ink back as something useful.

- **Review**: an agent sends a plan, a PR explanation or a questionnaire. You annotate it by hand. The agent gets a structured review: what you marked, where (source lines), and what your notes say.
- **Read**: you send an article, an email or a PDF. You get back an annotated PDF plus your highlights and notes as text, filed in Notion or Dropbox.

**Why the Manta?** I like the [Supernote Manta](https://supernote.com/products/supernote-manta) because of Supernote's ethos: it is built to last, repairs and part replacements are encouraged rather than fought, and the ecosystem is open.

Spec: [`docs/spec.md`](docs/spec.md). Setup and deployment: [`docs/setup.md`](docs/setup.md). Research behind the design: [`research-notes/inbox-outbox-research.md`](research-notes/inbox-outbox-research.md).

[![inkloop explainer video (7 minutes)](docs/media/inkloop-explainer-poster.jpg)](docs/media/inkloop-explainer.mp4)

A 7-minute explainer: [`docs/media/inkloop-explainer.mp4`](docs/media/inkloop-explainer.mp4). Its source is in [`video/`](video/).

**Status:** deployed on Cloudflare and run end to end on 2026-11-29 with a real Manta, Dropbox, and both model providers. Not yet exercised: email, the Notion and GitHub sinks, and the tablet plugin. See "What is verified" in the setup guide.

## How it works

```
source -> typeset -> tablet -> ink -> Done -> interpret -> sinks
```

1. A **source** accepts a document: the MCP endpoint (Claude Code, claude.ai, Codex...), the HTTP API (CLI, agent skill, GitHub Action), email, a Dropbox inbox folder, or a URL.
2. It is **typeset** for the Manta's 3:4 screen with a wide note margin. Task lists become tickable boxes, `answer` blocks become handwriting boxes, and every page gets a Done box.
3. A **device transport** puts the PDF on the tablet: the Dropbox folder the Manta already syncs, or the inkloop plugin on the tablet.
4. You annotate. Nothing happens until you tick **Done** on any page (or press Done in the plugin, or run `inkloop done <id>`).
5. The ink is segmented deterministically, then vision models transcribe and classify it. Every model reading carries a confidence, and crops of your handwriting are kept as ground truth.
6. **Sinks** deliver the result: a PR comment, a Notion page, a Dropbox folder, a webhook, a GitHub dispatch. Pulling by id always works.

## Architecture

![inkloop architecture: your AI agent sends a document to two Cloudflare Workers (inkloop-hub and inkloop-press), which put a PDF in a Dropbox folder the Supernote syncs. Your ink comes back the same way, a model reads the handwriting, and the agent gets a review.](docs/media/architecture.svg)

- **Your AI agent** (Claude Code, claude.ai, Codex, or anything with a shell) follows the [inkloop skill](skill/inkloop/SKILL.md): it sends a document over the hub's MCP endpoint (see [Connect an AI client](#connect-an-ai-client)) or with the `inkloop` CLI, then fetches the review later.
- **Cloudflare** runs two Workers. `inkloop-hub` serves the MCP endpoint and HTTP API, and holds all state and secrets. `inkloop-press` is Typst compiled to WebAssembly: it typesets documents and parses ink. It is heavy enough to get its own Worker, and it is the only place untrusted files are opened, so it holds no secrets.
- **Dropbox** carries files to and from the tablet. The hub adds the PDF to a folder the Supernote syncs, and picks up your ink from the same folder.
- **The Supernote** is where you read and write. Ticking Done sends your ink back. A vision model (Anthropic or Gemini) does OCR on your handwriting, and the agent gets a structured review.

To run your own copy you need:

- A Cloudflare account on Workers Paid ($5/month)
- A Dropbox app (Scoped access, Full Dropbox), connected with `inkloop dropbox-auth`
- An Anthropic or Gemini API key
- A Supernote syncing `Document/Inkloop` with that Dropbox

Email, GitHub and Notion are optional. Step-by-step setup is in [`docs/setup.md`](docs/setup.md).

## Repo layout

| Path | What |
|---|---|
| `packages/core` | Shared types and schemas: the contract between everything else |
| `packages/render` | Typesetting with Typst compiled to WebAssembly (markdown, HTML, text, PDF in) |
| `packages/ink` | Supernote `.mark` parser, ink segmentation, crops, annotated PDF |
| `packages/interpret` | Vision-model transcription and review assembly |
| `apps/hub` | Worker `inkloop-hub`: API, MCP endpoint and OAuth, email, queue pipeline, sources, device transports, sinks |
| `apps/press` | Worker `inkloop-press`: stateless typesetting and ink analysis, no credentials |
| `apps/cli` | The `inkloop` command |
| `apps/plugin` | Supernote Manta plugin with Fetch and Done (separate install; unverified on device) |
| `skill/inkloop` | Agent skill |
| `examples/github` | Workflows: explain a PR to the tablet, apply the review |

## Connect an AI client

The hub is an MCP server, so a client needs one URL and no token:

```
https://inkloop-hub.nicholascharriere.workers.dev/mcp
```

| Client | How |
|---|---|
| Claude Code | `claude mcp add --transport http --scope user inkloop <url>`, then `/mcp` in a session, pick inkloop, Authenticate |
| claude.ai, Claude Desktop | Settings > Connectors > Add custom connector, paste the URL, Connect |
| Codex | `codex mcp add inkloop --url <url>`, then `codex mcp login inkloop` |
| Cursor | `~/.cursor/mcp.json`: `{"mcpServers": {"inkloop": {"url": "<url>"}}}`, then Connect in the MCP settings |

Signing in opens a page on the hub that names the app and what it will be able to do. Enter the owner password and approve. A new app always asks for the password; an app you have approved before is one click for 30 days in the same browser. Read the app name and return address before approving: the name is the app's own claim.

The client then has `send_to_tablet`, `get_status`, `list_items`, `get_review` and `cancel_item`. Tools usually appear in the next session, not the one you signed in from. The agent skill in [`skill/inkloop`](skill/inkloop/SKILL.md) tells an agent how to use them well.

Only Claude Code has been connected to the live hub so far. The CLI signs in the same way: `inkloop login --url <hub>` opens the browser.

## Quick start (local)

Needs Node 22.18 or later.

```sh
npm install
npm test            # every package
npm run typecheck
```

Run the hub and press locally:

```sh
npm run db:migrate:local -w @inkloop/hub
npm run dev -w @inkloop/press     # terminal 1
npm run dev -w @inkloop/hub       # terminal 2
```

Use the CLI:

```sh
npm link -w @inkloop/cli
inkloop login --url http://localhost:8787     # browser approval (needs OWNER_PASSWORD in .dev.vars)
inkloop send plan.md --kind plan
inkloop send https://example.com/article
inkloop list
inkloop review <id> --download ./review
```

## Writing documents that review well

- Markdown, GitHub-flavoured. Keep it under about 10 tablet pages (250 to 300 words each).
- `- [ ] option` becomes a box you can tick.
- Start a worked example with a `###` heading. Inkloop moves the whole step to a new page if it fits there. Split longer explanations into self-contained steps.
- Use a `diagram flow`, `diagram sequence`, `diagram bars` or `diagram sketch` fence for a black-and-white vector figure. Put the takeaway right below it. See [a three-page cache lesson](examples/diagrams.md) and the [drawing syntax](docs/spec.md#52-diagrams-and-page-breaks).
- An empty `answer` fence gives six ruled lines. Use `answer lines=12` for calculations or sketches, adding `math` when a formula is expected.
- Maths is LaTeX in `$...$` and `$$...$$`. A formula that cannot be typeset prints as its source; handwritten maths comes back as LaTeX beside the plain reading.
- Remote images are not fetched. Inline them as `data:` URIs or leave them out.

## Safety rails

- Dropbox access is limited in code to `/Supernote` and `/Inkloop`. PDFs are added, never overwritten. `.mark` files are never written, moved or deleted.
- Untrusted input (markdown, PDFs, `.mark` bytes) is processed in `inkloop-press`, which holds no credentials.
- Tokens are stored hashed, scoped (`submit`, `read`, `device`, `admin`) and revocable one by one. AI clients connect over OAuth, approved by the owner with a password; nobody copies tokens around.
- Never commit `.dev.vars`, `*.secrets`, tokens, or real handwriting.
