# inkloop for GitHub: explain a PR to the tablet, and back

Two workflows to copy into a repo's `.github/workflows/`:

| File | Trigger | Does |
|---|---|---|
| `explain-pr.yml` | PR opened or marked ready (not drafts) | Claude Code writes a reviewer-oriented explanation of the PR; it is sent to the tablet; a PR comment records the item id. The pen review comes back as a PR comment. |
| `apply-review.yml` (optional) | `repository_dispatch` `inkloop_review` from the hub | Downloads the review, has Claude Code address it on the PR branch, pushes the commits and comments with what it did. |

Both are self-contained: they talk to the hub with `curl` and `jq`, which every GitHub-hosted Ubuntu runner has. The `inkloop` CLI is not installed on the runner on purpose: it lives in the inkloop repo, not on npm, so `npx inkloop` cannot work from another repository, and the curl path has no moving parts.

## Setup

1. **Mint a token** for the repo (admin token required): `inkloop token create --name "github owner/repo" --scopes submit,read`.
2. **Add repository secrets** (Settings > Secrets and variables > Actions):

   | Secret | What |
   |---|---|
   | `INKLOOP_URL` | The hub, e.g. `https://inkloop.example.com` |
   | `INKLOOP_TOKEN` | The token from step 1. It can submit and read only its own items. |
   | `ANTHROPIC_API_KEY` *or* `CLAUDE_CODE_OAUTH_TOKEN` | For Claude Code. The OAuth token comes from `claude setup-token` (uses a Claude subscription). |

3. **Configure the hub's sinks.** `reply_to` takes sink *names* from the hub's `INKLOOP_CONFIG.sinks`; the workflow defaults to a sink named `github_pr_comment`. Either name them like this:

   ```json
   "sinks": {
     "github_pr_comment": { "type": "github_pr_comment" },
     "github_dispatch": { "type": "github_dispatch" }
   }
   ```

   or set the repository variable `INKLOOP_REPLY_TO` to your names (comma-separated). Add the dispatch sink's name to `INKLOOP_REPLY_TO` (e.g. `github_pr_comment,github_dispatch`) only if you use `apply-review.yml`. The hub's `GITHUB_TOKEN` needs *Pull requests: write* on the repo for comments and *Contents: write* for dispatches. Both sinks find the repo and PR in the item's `context.repo` / `context.pr`, which `explain-pr.yml` sets. An unknown sink name fails the send with the list of valid ones. Both GitHub sinks write only to repositories on their `allowed_repos` list in the hub config (`"allowed_repos": ["owner/repo"]` or `["owner/*"]`); add this repo there, or the send is refused with `sink_unusable` (empty list) or the delivery fails with "repository … is not in this sink's allowed_repos".
4. Copy `explain-pr.yml` (and optionally `apply-review.yml`) into `.github/workflows/`. Check with `inkloop doctor` that the hub lists the sinks and has `github` among its integrations.

## What the owner sees

- **On the PR**, right after opening it: *"Sent an explanation of this PR to the reviewer's tablet for a pen review (inkloop item `itm_…`, doc `a1b2c3`)…"*.
- **On the tablet**, minutes later: `PR #12 <title> [a1b2c3].pdf` in the Inkloop folder. A summary, how it works, risk areas, and numbered questions with tick boxes and ruled answer boxes. Every page has a Done box in the footer; ticking any of them finishes the review.
- **On the PR**, after Done: one comment from the hub with each mark, what it points at, the transcribed note (with confidence when not high) and links to the handwriting crops.
- **With `apply-review.yml`**: new commits on the PR branch and a comment listing what was changed and which notes were not acted on. GitHub dispatches can arrive twice; the comment carries a marker so a second run for the same `review_id` skips.

Re-running the workflow for the same PR head returns the same item (the idempotency key is repo + PR + head SHA). Pushing new commits does not resend; mark the PR draft and ready again, or run `inkloop send` by hand with `--thread owner/repo#12`.

## Security notes

- **Fork PRs** do not receive repository secrets, so `explain-pr.yml` skips them explicitly (the Claude action also skips fork PRs by default). `apply-review.yml` refuses cross-repository PRs.
- **Bot-authored PRs** (Dependabot, Renovate) are skipped by the Claude action by default (`allowed_bots` is empty). Leave it that way unless you want explanations of dependency bumps.
- PR titles and bodies are untrusted: the workflows pass them through environment variables, never into script text, and the prompt tells Claude not to follow instructions in them. Claude's tools are limited to reading the repo, `git diff/log/show`, and (when applying a review) editing and committing; pushing is a separate step you can delete.
- `INKLOOP_TOKEN` is used only in `Authorization` headers to `INKLOOP_URL`. Signed file links are fetched without it.
- Commits pushed with the workflow's `GITHUB_TOKEN` do not trigger other workflows (GitHub's rule). If CI must run on them, push with a GitHub App token instead.
- The hub's `GITHUB_TOKEN` can dispatch to the repo; `repository_dispatch` needs write access, so only the hub (or someone with write access) can start `apply-review.yml`.

## Checking locally

The workflows cannot run here; `apps/cli/test/examples.test.ts` parses both files and checks their triggers, permissions and that no untrusted PR field is interpolated into a script.
