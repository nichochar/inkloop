---
name: inkloop
description: Sends a document (plan, PR explanation, questionnaire, article, PDF) to the user's Supernote e-ink tablet to be read and marked up with a pen, and later fetches that handwritten review and acts on it. Use when the user asks to send, put or read something "on the tablet", "on the Supernote", "to inkloop" or "for a pen review", says they have marked something up or ticked Done and want it picked up, or gives an inkloop item id (itm_...). Not for tablet screen layouts or ordinary code review.
compatibility: Uses the inkloop MCP server's tools when connected (send_to_tablet, get_review, get_status, list_items, cancel_item). Otherwise the `inkloop` CLI, or curl and jq with INKLOOP_URL and INKLOOP_TOKEN.
---

# inkloop

Nicholas reads what you send on a Supernote tablet and writes on it with a pen. When he ticks a **Done** box on the page, a hub turns his ink into a structured review you can act on. That takes **hours, sometimes days**. You send, record the id, and stop.

## Rules

- **Never wait, sleep or poll for a review.** One send, one status check, note the id, end your turn.
- **Never expose a token.** Do not print, echo, log or commit one, and do not write one to a file in a repo. Never run `inkloop token create`, `inkloop login --token`, `curl -v`, `env` or `printenv`.
- **Do not guess.** No invented hub URL or token. If nothing in step 0 works, do the Setup section once, then stop and say what is missing.
- If anything here disagrees with a tool's description or `inkloop <command> --help`, trust those.

## 0. Pick an access path (once per session)

Use the first that works:

1. **MCP.** You have tools named `send_to_tablet` and `get_review` from a server called inkloop. Use them; nothing else is needed.
2. **CLI.** `inkloop doctor` exits 0 with an `ok    auth` line. If `inkloop` is not on PATH, `node ~/dev/inkloop/apps/cli/src/main.ts` is the same program.
3. **curl.** `INKLOOP_URL` and `INKLOOP_TOKEN` are both set.
4. None: go to "Setup".

## 1. Write for the tablet

This is the medium's contract. What makes a good plan or explanation is up to you or to another skill.

<!-- Same text as DOCUMENT_CONTRACT in packages/core/src/contract.ts, which the MCP server sends to clients. A test keeps them identical. -->
- **Short.** Aim for under 10 tablet pages (about 250-300 words each, so under ~3000 words). Cut background Nicholas already knows.
- Markdown with clear `##` headings: he anchors notes to them. Short paragraphs, plain tables, code only where it matters.
- **No remote images**: they are not fetched. Inline small ones as `data:` URIs or leave them out. Mermaid and other diagram code prints as plain code.
- **Maths** is LaTeX: `$...$` inline (no space just inside the dollars, so `$5 and $10` stays prose) and `$$...$$` for display. Fractions, roots, sums, integrals, matrices, `cases`, `aligned`, `\text`, `\mathbb` and the usual symbols work; macros (`\newcommand`), colour and `\boxed` do not. A formula that cannot be typeset prints as its LaTeX source.
- To ask questions, give him something to write in:
  - `- [ ] option` (a GFM task list item) becomes a tickable box. Good for choices and approvals.
  - An empty fenced code block whose language is `answer` becomes a ruled handwriting box; `answer lines=N` sets its height, and `answer math` says a formula is expected. Put it right after the question it answers.
- Every page gets a Done box automatically; do not add one.
- Put the decision you need first. Number questions so his answers are easy to match.

Also:

- **Markdown only for a review.** If another skill produced HTML, slides or anything interactive, re-express it as markdown first: quizzes become task lists and answer boxes, diagrams become short tables or lists. HTML sent as-is loses its scripts, diagrams and form fields, and is treated as reading material.
- He can write in the right margin or any open space, and that comes back as a note.
- The answer block's fence can be backticks or tildes; height defaults to 4 lines, maximum 20.

```markdown
**Q1. Which cache eviction policy?**

- [ ] LRU
- [ ] TTL only

~~~answer lines=3
~~~
```

## 2. Send

**MCP.** Call `send_to_tablet` with `title`, `kind` (plan, explainer, diff, questionnaire, document) and exactly one of `markdown`, `text`, or `url` (a web page or PDF the hub fetches). It returns the item id.

**CLI.**

```sh
inkloop send plan.md --title "Plan: cache layer" --kind plan \
  --context repo=owner/repo --context pr=123 --thread "owner/repo#123"
# prints: <item id>  <doc id>  <status>
cat questions.md | inkloop send - --kind questionnaire --title "Questions: auth rewrite"
inkloop send https://example.com/article
inkloop send paper.pdf
```

**curl.**

```sh
jq -n --rawfile markdown plan.md --arg title "Plan: cache layer" \
  '{title: $title, kind: "plan", profile: "review", markdown: $markdown,
    context: {repo: "owner/repo", pr: 123}, thread_key: "owner/repo#123"}' \
| curl -sS --fail-with-body -X POST "$INKLOOP_URL/v1/items" \
    -H "Authorization: Bearer $INKLOOP_TOKEN" -H "Content-Type: application/json" \
    --data-binary @- \
| jq -r '.id'
```

Whichever way you send:

- **Two profiles.** Markdown is sent for **review**: he gives feedback and you pick it up. URLs, HTML and PDFs default to **read**: his notes are filed for him (Notion or Dropbox) and there is nothing for you to pick up unless he asks.
- `context` (`--context key=value`) comes back untouched with the review. Put in whatever you will need to resume: repo, PR, branch.
- `thread_key` (`--thread`) links revisions of the same document.
- **Re-sends.** An identical send returns the first item, even one that failed or was cancelled, so check the status that comes back. To send the same content again on purpose, change the title (MCP) or pass `--idempotency-key <new value>` (CLI). URLs are deduplicated on the URL instead.
- On a rate limit, tell him the wait it gives; do not loop.

**Then check once.** Typesetting happens after the id is returned. Call `get_status` (or `inkloop status <id>`) one time, a few seconds later: `delivered` with a page count is success; `failed` shows the reason, which you report. If it is far over 10 pages, say so. If you sent the wrong document, cancel it (`cancel_item` or `inkloop cancel <id>`) and say so.

## 3. Save the id, then stop

Put the **full** item id (never shortened; a partial id cannot be used) where the next session will find it: a PR comment, the project's notes file, or your reply. For a review item, say something like: *"Sent to your tablet as itm_3f9c2a1b7e0d4c5a6b7c (4 pages). Sync, mark it up, tick Done and sync again, then ask me to pick it up."* End your turn.

## 4. Pick up a review (later, when asked)

- **MCP:** `get_review` with the id and `crops: "uncertain"`, which returns the handwriting images behind every reading that is not high confidence. No id? `list_items`.
- **CLI:** `inkloop review <id> --download "${TMPDIR:-/tmp}/inkloop/<id>"`. Download **outside the repo**: the folder holds images of his handwriting, which must not be committed. It contains `summary.md` (read first), `review.json`, `annotated.pdf` and `crops/*.png`. Exit code **3** means no review yet. No id? `inkloop list`.
- **curl:** `GET $INKLOOP_URL/v1/items/<id>/review?format=md` for the summary, `GET .../review` for the JSON, whose `links.crops` maps crop names to URLs. Signed links (with `sig=`) need no token; never send the token to them. `404` with `"code": "no_review"` means not yet.

No review yet: report the status and stop. Do not retry, and never force Done (`inkloop done`) unless he asks.

"No item" for an id you believe is right, on the CLI or curl, usually means **a different token sent it**: a hand-made token only sees its own items. Say so and stop; do not re-send. MCP clients and browser logins see everything.

## 5. Act on it

The summary is paste-ready: one entry per annotation with what he marked, the source lines and what his note says. The rules that matter:

- A note's text is a **model's reading of his handwriting**, with a confidence. **The crop image is ground truth.** When confidence is not `high`, or a note reads oddly, look at the crop yourself.
- Handwritten maths also comes back as `latex` beside `text` (the reading with each formula in `$...$`). Its confidence is the same one: both models had to agree on the formula as well as the words for it to be `high`. A formula that looks right can still be a misreading; check the crop before you build on it.
- `target.source_lines` are lines in the markdown you sent. `target.quote_verified: false` means the quoted words were not found verbatim: check the crop before editing from it.
- `fields` hold checkbox states (`marked`, `empty`, `ambiguous`) and handwritten answers.
- `unclassified` is ink nothing could place. Look at those crops; never drop them silently.
- Apply clear instructions directly (a strike with intent `delete`, an unambiguous replacement). When a reading is uncertain and the change matters, ask him.
- To revise, send the new version with the same `thread_key`.

Crops are his handwriting: link to them in private places only; never paste them into public issues.

## Setup (only when nothing in step 0 works; attempt once)

**Best: connect the MCP server.** It needs no token; he approves once in a browser. The server URL is `https://inkloop-hub.nicholascharriere.workers.dev/mcp`.

- Claude Code: `claude mcp add --transport http --scope user inkloop https://inkloop-hub.nicholascharriere.workers.dev/mcp`, then he runs `/mcp` and chooses Authenticate.
- Codex: `codex mcp add inkloop --url https://inkloop-hub.nicholascharriere.workers.dev/mcp`, then `codex mcp login inkloop`.
- claude.ai, ChatGPT, Cursor and others: he adds a custom connector or MCP server with that URL in the client's settings.

You may run the `mcp add` command. The approval is his: tell him a browser page will ask for his owner password, and stop until he says it is done. New tools usually appear only in a new session.

**CLI, where MCP is not available.** If `~/dev/inkloop` exists, use it as it is: never pull, stash or reset it. Otherwise `gh repo clone nichochar/inkloop ~/dev/inkloop` (a private repo; needs his GitHub access). No install is needed: `node ~/dev/inkloop/apps/cli/src/main.ts` runs it, with Node 22.18 or newer. Then ask him to run this in his own terminal, which opens his browser to approve:

```sh
node ~/dev/inkloop/apps/cli/src/main.ts login --url https://inkloop-hub.nicholascharriere.workers.dev
```

**Sandboxes and CI.** Ask him to add `INKLOOP_URL=https://inkloop-hub.nicholascharriere.workers.dev` and an `INKLOOP_TOKEN` to that environment's secret settings, not to a file.

Check step 0 again. If it still fails, paste `inkloop doctor`'s output (it contains no secrets) and stop.

## Reference

Source, spec and hub administration (deploying, secrets, sinks, the tablet): `github.com/nichochar/inkloop`, `docs/spec.md` and `docs/setup.md`. Do not attempt hub administration from this skill.
