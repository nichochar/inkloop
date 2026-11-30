---
name: inkloop
description: Send a plan, explanation or questionnaire to Nicholas's e-ink tablet for a handwritten review with a pen, and later fetch and act on that review. Use when asked to send something "to the tablet", "to inkloop", "for a pen review", or when a later message gives an inkloop item id (itm_...) to pick up. Reviews take hours; never wait for one.
compatibility: Uses the inkloop MCP server's tools when connected (send_to_tablet, get_review, get_status, list_items, cancel_item). Otherwise needs network access to the hub and the `inkloop` CLI, or curl and jq with INKLOOP_URL and INKLOOP_TOKEN.
---

# inkloop

Nicholas reads what you send on a Supernote tablet and writes on it with a pen. When he ticks a **Done** box, the hub turns his ink into a structured review you can act on. That takes **hours, sometimes days**. You send, record the id, and stop.

## Rules

- **Never wait, sleep or poll for the review.** One send, one note of the id, then end your turn.
- **Never print, echo, log or commit a token.** No `set -x`. Pass it only as a header read from the environment.
- Use the inkloop MCP tools when you have them. Otherwise, if neither `inkloop doctor` passes nor `INKLOOP_URL` and `INKLOOP_TOKEN` are set, stop and ask the human. Do not guess a URL.

## 1. Write a document that reviews well on e-ink

<!-- Same text as DOCUMENT_CONTRACT in packages/core/src/contract.ts, which the MCP server sends to clients. A test keeps them identical. -->
- **Short.** Aim for under 10 tablet pages (about 250-300 words each, so under ~3000 words). Cut background Nicholas already knows.
- Markdown with clear `##` headings: he anchors notes to them. Short paragraphs, plain tables, code only where it matters.
- **No remote images**: they are not fetched. Inline small ones as `data:` URIs or leave them out. Mermaid and other diagram code prints as plain code.
- To ask questions, give him something to write in:
  - `- [ ] option` (a GFM task list item) becomes a tickable box. Good for choices and approvals.
  - An empty fenced code block whose language is `answer` becomes a ruled handwriting box; `answer lines=N` sets its height. Put it right after the question it answers.
- Every page gets a Done box automatically; do not add one.
- Put the decision you need first. Number questions so his answers are easy to match.

For example:

````markdown
**Q1. Which cache eviction policy?**

- [ ] LRU
- [ ] TTL only

```answer lines=3
```
````

## 2. Send

**MCP (preferred).** Call `send_to_tablet` with `title`, `kind` (plan, explainer, diff, questionnaire, document) and `markdown`; or `text`; or `url` for a web page or PDF the hub fetches. It returns the item id.

**CLI.**

```sh
inkloop send plan.md --title "Plan: cache layer" --kind plan \
  --context repo=owner/repo --context pr=123 --thread "owner/repo#123"
# -> itm_3f9c2a1b7e0d4c5a6b7c  a1b2c3  received
cat questions.md | inkloop send - --kind questionnaire --title "Questions: auth rewrite"
```

**curl** (sandboxes, CI):

```sh
jq -n --rawfile markdown plan.md --arg title "Plan: cache layer" \
  '{title: $title, kind: "plan", profile: "review", markdown: $markdown,
    context: {repo: "owner/repo", pr: 123}, thread_key: "owner/repo#123"}' \
| curl -sS --fail-with-body -X POST "$INKLOOP_URL/v1/items" \
    -H "Authorization: Bearer $INKLOOP_TOKEN" -H "Content-Type: application/json" \
    -H "Idempotency-Key: plan-cache-v1" --data-binary @- \
| jq -r '.id'
```

Whichever way you send:

- `context` (`--context key=value`) comes back untouched with the review: put whatever you will need to resume (repo, PR, branch, session).
- `thread_key` (`--thread`) links revisions of the same document.
- `reply_to` (`--reply-to <sink>`) also pushes the review to a sink configured on the hub (a GitHub PR comment sink needs `repo` and `pr` in context). Without it, pulling by id always works.
- Sending the same content with the same options twice returns the first item, so a retry is safe.
- Limits: 512 KiB of markdown, 20 MiB for a PDF. On a rate limit tell the human the wait it gives; do not loop.

## 3. Save the id, then stop

Put the item id where the next session will find it: a PR comment, the notes file the project uses, or your reply to the human. Then say, for example: *"Sent to your tablet as `itm_3f9c…`. Tick Done when you have reviewed it, and ask me to pick it up."* End your turn.

## 4. Pick up the review (later, when asked)

- **MCP:** `get_review` with the id. Read the summary first. Pass `crops: "uncertain"` to get the handwriting images behind every reading that is not high confidence. "No review yet" means stop and say so.
- **CLI:** `inkloop review itm_3f9c... --download .inkloop/itm_3f9c`. Exit code **3** means no review yet: report the status line and stop. The folder holds `summary.md` (read first), `review.json`, `annotated.pdf` and `crops/*.png`.
- **curl:** `GET $INKLOOP_URL/v1/items/<id>/review?format=md` for the summary, `GET .../review` for the JSON, whose `links.crops` map crop names to URLs (signed links need no token; send the token only to `$INKLOOP_URL` links without `sig=`). `404` with `"code": "no_review"` means not yet.
- `get_status` / `inkloop status <id>` explains where an item is and why it is stuck.

## 5. Act on it

- Each annotation has `kind` (circle, strike, margin_note...), `intent` (delete, replace, insert, comment, question, approve, emphasize), `target.quote` (the printed words he marked) and `target.source_lines` (lines in the markdown you sent). Use the lines to find the passage in your source.
- `note.text` is a **model's reading of his handwriting** with a `confidence`. It is `null` when illegible. **The crop is ground truth**: when confidence is not `high`, or the note reads oddly, look at the crop yourself.
- `fields` hold checkbox states (`marked`, `empty`, `ambiguous`) and handwritten `answer`s with their own confidence and crop.
- `unclassified` is ink no model could place. Look at those crops too; never drop them silently.
- `quote_verified: false` means the quote was not found verbatim: check the crop before editing based on it.
- When a reading is uncertain and the change matters, ask the human instead of guessing. Strikes with `intent: delete` and clear `replace` notes can be applied directly.
- To revise, send the new version with the same `thread_key` so it is linked to the first.

Crops are Nicholas's handwriting: link to them in private places only; do not paste them into public issues.
