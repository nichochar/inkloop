---
name: inkloop
description: Send a markdown plan to Nicholas's e-ink tablet for a handwritten review, then check for and retrieve the review later. curl only. Use when asked to get a plan "pen-reviewed" / "sent to the tablet" / "reviewed in inkloop".
---

# inkloop (curl-only skill, v1)

**What inkloop is.** Nicholas reviews plans by hand, with a pen, on an e-ink
tablet. A review takes **hours**, sometimes a day. You submit a plan, get a
ticket, and **come back later**. **Never wait or loop for a review.**

This file contains no secrets and is safe to commit to any repo.

## Config

Two environment variables:

- `INKLOOP_API_URL`, e.g. `https://inkloop.example` (no trailing slash)
- `INKLOOP_API_TOKEN`, your per-agent bearer token (`ilk_…`)

If either one is missing, **stop and ask the human to set it**. Don't guess a URL.

Token hygiene, always:

- Never print, echo, log, or commit the token. Don't `set -x`. Don't paste it into a PR, issue, or chat.
- Pass it only as `-H "Authorization: Bearer $INKLOOP_API_TOKEN"`, read from the environment.
- If you think it leaked, tell the human so they can revoke it.

The token can only submit plans and read **your own** tickets. It gives no
access to Dropbox or anything else.

## 1. Submit

```sh
jq -n --arg title "Plan: cache layer" --rawfile markdown plan.md \
      --argjson source '{"repo":"owner/repo","pr":123,"branch":"feat/cache"}' \
      '{title: $title, markdown: $markdown, source: $source}' \
| curl -sS -X POST "$INKLOOP_API_URL/v1/tickets" \
       -H "Authorization: Bearer $INKLOOP_API_TOKEN" \
       -H "Content-Type: application/json" \
       --data-binary @-
# -> 201 {"ticket_id":"tkt_…","status":"queued","poll_url":"…","sanitized":{…}}
```

- Markdown is GitHub-flavored and at most **512 KB**. Images and raw HTML are
  removed: the tablet shows text, tables, checklists and code. `sanitized` says
  what was stripped.
- The limits are 20 submits per token per 24 h and 10 open tickets per token. On `429`,
  respect `Retry-After` and tell the human. Don't hammer the API.
- **Save the `ticket_id` somewhere durable**: the conversation, a PR comment, or
  a file in the repo. Then tell the human:
  *"Sent to your tablet as ticket `tkt_…`. Ask me to check it later."* Then stop.

## 2. Check (one GET, then stop)

```sh
curl -sS "$INKLOOP_API_URL/v1/tickets/$TICKET_ID" \
     -H "Authorization: Bearer $INKLOOP_API_TOKEN"
```

`status` is one of:

| status | meaning |
|---|---|
| `queued` | received, not typeset yet |
| `typeset` | PDF built but not on the tablet (system in shadow mode) |
| `on_device` | on the tablet, waiting for the pen |
| `reviewed` | at least one review exists (see `reviews[]`) |
| `failed` | typesetting failed; `error` says why. Fix the markdown and resubmit |

If it isn't `reviewed`, report the status and **stop**. Poll only when the
session is long-lived **and** the human asked you to: at most once every 10
minutes, for at most an hour.

## 3. Retrieve and use the review

```sh
curl -sS "$INKLOOP_API_URL/v1/tickets/$TICKET_ID/review" \
     -H "Authorization: Bearer $INKLOOP_API_TOKEN"
# -> {review_id, event, verdict, summary_markdown, files:[{path,url,expires_at}]}
```

- Read `summary_markdown` first. It lists every mark and the printed text it is anchored to.
- **Download and look at the pair crops** (`files[]` whose `path` starts with
  `crops/` and contains `-pair-`). **The handwriting is only in the images**,
  because no OCR runs. The links are signed and expire in 24 h; fetch them with
  plain `curl -sS -o crop.png "$url"` (no token needed, and don't add one).
- `verdict` (`approve` / `revise` / `comment`) is the instruction once it is set.
  Until then the latest review is a **draft** and may be superseded. Say so.
- Older reviews: `?review_id=<id>` on the same URL. Their ids are in `reviews[]`.

## 4. Revise

Submit the revised plan as a **new ticket**, and link it with
`"source": {"parent_ticket": "tkt_…", …}`. (v1.1 will reuse the plan's doc id
with revision + 1.)

## Privacy

Crops are Nicholas's handwriting. Link to them, but don't re-host them, embed
them in public places, or paste their URLs into public issues.
