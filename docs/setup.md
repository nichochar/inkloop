# Setup and deployment

Both Workers were deployed on 2026-11-29 and the Dropbox round trip works. This is the checklist that got there, in order. Each step is independent enough to stop after.

## What is verified, and what is not

| Area | State |
|---|---|
| Typesetting (Typst in WebAssembly) | Runs on Cloudflare. Press starts in 185 to 434 ms (limit 1 s); a 2-page document went from received to rendered in about 4 s cold |
| `.mark` parsing | Pixel-identical to supernotelib on 66 pages from 30 public device files. Two sidecars from the real Manta parsed with ink placed exactly over the print |
| Ink thresholds (ticks, Done box, clustering) | Correct on two real calibration sheets (tick, X, filled, scribbled, Done). The thresholds that join free-standing writing into notes are first guesses |
| Model calls (Anthropic, Gemini) | Live with both providers. The two-model reading of one real sheet was right on every note it attempted |
| Dropbox | Live: delivery to the tablet folder, and ink pickup by the 5-minute poll |
| GitHub, Notion, email, webhook sink | Tested against fakes of each API; not yet configured |
| Manta plugin | Logic unit-tested. Never run on a device; the full build needs a JDK and Android SDK |
| MCP endpoint and OAuth | Tested in workerd against fakes and the official MCP SDK client (both the 2026-07-28 and 2025 protocols, its OAuth flow with registration and with a client metadata document). `inkloop login` in a browser tested against the hub under `wrangler dev`. Live: Claude Code signed in through the approval page on 2026-11-29 and listed items sent by another token. The first real browser exposed a bug the tests missed (the form's own POST arrived with `Origin: null`), now fixed. claude.ai, Codex, Cursor and `inkloop login` against the live hub are untried |

The Manta's reader covers the bottom strip of the page with its own bar, which is why the footer and Done box sit 68 pt up from the bottom edge.

## 1. Cloudflare resources

```sh
npx wrangler login
npx wrangler d1 create inkloop                 # put the id in apps/hub/wrangler.jsonc
npx wrangler r2 bucket create inkloop-artifacts
npx wrangler queues create inkloop-jobs
npx wrangler queues create inkloop-jobs-dlq
npx wrangler d1 migrations apply inkloop --remote -c apps/hub/wrangler.jsonc   # also after pulling new migrations
```

Deploy press first (the hub binds to it), then the hub:

```sh
npx wrangler deploy -c apps/press/wrangler.jsonc
npx wrangler deploy -c apps/hub/wrangler.jsonc
```

Check `https://<hub>/healthz`. It lists what is configured, what is missing, and the effective route for each profile.

## 2. Secrets (hub only; press has none)

Set with `npx wrangler secret put <NAME> -c apps/hub/wrangler.jsonc`.

| Secret | Needed for | How to get it |
|---|---|---|
| `INKLOOP_ADMIN_TOKEN` | Bootstrap admin access | Any long random string (`openssl rand -hex 32`) |
| `OWNER_PASSWORD` | Approving MCP clients and `inkloop login` in a browser. Without it (or under 12 characters) every approval is refused | A password you keep in your password manager. Changing it signs every browser out; tokens already issued stay valid until revoked |
| `FILE_SIGNING_KEY` | Expiring image links | Any long random string |
| `DROPBOX_APP_KEY`, `DROPBOX_REFRESH_TOKEN` | Tablet delivery, inbox folder, Dropbox outbox | `inkloop dropbox-auth --app-key <key>` |
| `DROPBOX_APP_SECRET` | Verifying Dropbox webhooks (optional; a 5-minute poll runs anyway) | Dropbox App Console |
| `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` | Handwriting transcription. One is enough; two gives cross-checking | Provider consoles |
| `GITHUB_TOKEN` | PR comment and dispatch sinks | Fine-grained token: Pull requests write, Contents write, on the repos you use |
| `NOTION_TOKEN` | Notion sink | Internal integration, shared with the parent page |
| `WEBHOOK_SECRET` | Webhook sink | Any string |

Then log in from each machine in a browser, and mint tokens only for automation:

```sh
inkloop login --url https://<hub>            # opens the approval page; --no-browser over SSH
printf '%s' "$INKLOOP_ADMIN_TOKEN" | inkloop login --url https://<hub>   # admin, for minting
inkloop token create --name ci --scopes submit,read --expires-days 90
```

A browser login sees every item; a minted token sees only what it sent.

## 3. Settings

Non-secret settings are one JSON value, `INKLOOP_CONFIG`, in `apps/hub/wrangler.jsonc`. Start from `apps/hub/config.example.json`. The values that are yours:

- `public_base_url`: `https://inkloop.nicholascharriere.com`
- `email.allow_from`: the addresses you will send from
- `sinks.notion.parent_page_id`: `427838105dff8146adfcc88f51b8b433`. This is the "Inkloop inbox" page created under "AI Inbox" on 2026-11-29. Share that page with the Notion integration.
- `sinks.<github sink>.allowed_repos`: the repos the hub may comment on or dispatch to (`owner/name` or `owner/*`). A GitHub sink with an empty list is unusable.
- `device.folder`: `/Supernote/Document/Inkloop`. On the Manta, add this folder under Settings > Drive > Dropbox > Select Folders to Sync.

## 4. Domain and email

- Custom domain: uncomment the `routes` line in `apps/hub/wrangler.jsonc` and redeploy.
- Email: in the Cloudflare dashboard, enable Email Routing for `inkloop.nicholascharriere.com`, create the address `in@inkloop.nicholascharriere.com`, route it to the Worker `inkloop-hub`, and enable sub-addressing so `in+review@` works. This adds MX and SPF records for the subdomain.

## 5. Dropbox webhook (optional)

In the Dropbox App Console, add the webhook URL `https://<hub>/v1/hooks/dropbox` and set `DROPBOX_APP_SECRET`. Without it, the cron poll picks up changes within 5 minutes.

## 6. First run, in this order

1. `inkloop send` a short markdown file with a task list and an `answer` block. Confirm it appears on the tablet after a sync and reads well.
2. Annotate: circle a word and write a margin note with an arrow, underline something, tick a checkbox, write in the answer box, tick Done. Close the document, then sync.
3. `inkloop status <id>` should reach `reviewed` within a few minutes. `inkloop review <id> --download ./r` and compare the summary and crops with what you wrote.
4. Copy that `.pdf.mark` and its PDF somewhere private. It is the first real fixture: use it to tune the thresholds in `packages/ink/src/analyze.ts`.
5. Run the transcription bake-off on your own handwriting: `node packages/interpret/scripts/bakeoff.ts <dir>` (see the script header for the folder layout).
6. Send a URL and an email, and check the Notion page.
7. Add `examples/github/explain-pr.yml` to one repo.

## 7. AI clients (MCP)

The MCP endpoint is `https://<hub>/mcp` (today `https://inkloop-hub.nicholascharriere.workers.dev/mcp`). Each client discovers the OAuth server from it, opens the approval page, and you enter `OWNER_PASSWORD` once per browser; later approvals are one click. A new app always asks for the password, even in a remembered browser. Only Claude Code has been tried against the live hub.

| Client | How |
|---|---|
| Claude Code | `claude mcp add --transport http --scope user inkloop https://<hub>/mcp`, then `/mcp` in a session, pick inkloop, Authenticate |
| claude.ai (and Claude Desktop) | Settings > Connectors > Add custom connector, URL `https://<hub>/mcp`, then Connect |
| Codex | `codex mcp add inkloop --url https://<hub>/mcp`, then `codex mcp login inkloop` |
| Cursor | `~/.cursor/mcp.json`: `{"mcpServers": {"inkloop": {"url": "https://<hub>/mcp"}}}`, then Connect in the MCP settings |
| ChatGPT | Settings > Apps & Connectors, developer mode, create a connector with the URL and OAuth |

What to check first on the live hub: `curl -si https://<hub>/mcp` answers 401 with a `WWW-Authenticate` header naming `/.well-known/oauth-protected-resource/mcp`; that document and `/.well-known/oauth-authorization-server` load; then connect Claude Code and watch `npx wrangler tail -c apps/hub/wrangler.jsonc` for `oauth: approved`.

To see or cut off clients: `GET /v1/oauth/grants` and `DELETE /v1/oauth/grants/<id>` with an admin token. `inkloop logout` revokes the CLI's own login.

## 8. The plugin

See `apps/plugin/README.md`. It has its own build, an install guide, and a device test checklist that starts with the riskiest assumption: whether the ink file on disk is current while a PDF is still open. Until that checklist passes, stay on `device.delivery: "dropbox"`.

## Costs

Everything fits the $5 Workers plan at personal volume. Model calls are extra: well under a dollar a month at a few hundred handwriting crops a day.
