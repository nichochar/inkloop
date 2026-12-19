# inkloop CLI

Send documents to the tablet and fetch pen reviews from the hub. No runtime dependencies.

## Install

Needs Node 22.18 or later (native TypeScript); developed on Node 26.

```sh
npm install                      # at the repo root: also puts `inkloop` in node_modules/.bin
npx inkloop --help               # inside the workspace
npm link -w @inkloop/cli         # `inkloop` on your PATH everywhere
```

It runs straight from `src/main.ts` with Node's built-in type stripping: no build step, so the linked command is always the code in the repo. `npm link` keeps the real path outside `node_modules`, which is what Node needs to strip types. It is not meant to be published or installed from a tarball. Imports from `@inkloop/core` are type-only, so nothing outside this folder is loaded at runtime.

## Use

```sh
inkloop login --url https://inkloop.example.com     # approve in the browser (owner password once per browser)
inkloop login --url https://… --no-browser          # over SSH: open the printed address anywhere, paste back where it ended
printf '%s' "$TOKEN" | inkloop login --url https://…   # CI: a minted token on stdin (or --paste-token, --token)
inkloop logout                                      # forget the token; revokes a browser login on the hub
inkloop doctor                                      # config, hub health, sinks and routes, token

inkloop send plan.md --kind plan --context repo=o/r --context pr=12 --thread o/r#12
cat questions.md | inkloop send - --kind questionnaire
inkloop send paper.pdf                              # read profile
inkloop send https://example.com/essay              # the hub fetches it (read profile)

inkloop list --status delivered
inkloop status itm_…                                # where it is, why it is stuck, event trail
inkloop review itm_…                                # summary markdown
inkloop review itm_… --download ./rev               # saves the bundle; prints summary.md's path and counts
inkloop done itm_…    |    inkloop cancel itm_…

inkloop token create --name "github o/r" --scopes submit,read --expires-days 365   # admin
inkloop token revoke tok_…
inkloop dropbox-auth --app-key <key>               # once, for whoever deploys the hub
```

**Dropbox for the hub.** `inkloop dropbox-auth --app-key <key>` mints the refresh token the hub's Dropbox transport needs, with no Python and no app secret: it prints the App Console checklist (scoped app, Full Dropbox, the three `files.*` scopes, "Allow public clients (Implicit Grant & PKCE)") and an authorize URL, reads the code you paste, exchanges it (PKCE S256, `token_access_type=offline`), writes `DROPBOX_APP_KEY` and `DROPBOX_REFRESH_TOKEN` to `~/.config/inkloop/dropbox-hub.secrets` (0600; `--force` to replace) and prints the `wrangler secret put` commands that read from it. The token is never printed. `--dry-run` shows the checklist and an example URL only.

Every read command takes `--json`; every command takes `--help`.

**Profile default.** Markdown and `.txt` (something an agent wrote and wants feedback on) go as `review`; URLs, HTML and PDFs (something to read) go as `read`. `--profile` overrides.

**Idempotency.** Without `--idempotency-key`, the key is a hash of the content and every option, so running the same command twice returns the first item (`already sent`). Pass a new key to send identical content again.

**Browser login.** On a terminal, `inkloop login` registers the CLI with the hub's OAuth server (once per machine), opens the approval page, and waits on a loopback port (`127.0.0.1`, random) for the redirect. It checks the issuer (RFC 8414 and RFC 9207), uses PKCE S256, and asks for a token bound to the hub's HTTP API. The access token lasts an hour and is refreshed before use; the refresh token rotates, under a lock on the config file so parallel commands rotate it once (the hub revokes a login whose used refresh token comes back). A browser login sees every item; a minted token only its own. Without a display or over SSH no browser is opened: the address is printed. Still no runtime dependencies.

**Config.** `~/.config/inkloop/config.json` (`$XDG_CONFIG_HOME` honoured), `{ "url", "token", "oauth"? }` (`oauth` holds the issuer, client id, refresh token and expiry of a browser login), mode 0600. `INKLOOP_URL` and `INKLOOP_TOKEN` override it field by field. Other files in that folder (the prototype's `config.toml`, `dropbox.secrets`) are never read or written. The token is never printed.

**Rate limits.** A 429 is reported once with the hub's wait time; the CLI never retries on its own.

**Exit codes.** 0 ok; 1 failed (hub error, network); 2 usage or config; 3 no review yet (come back later, do not poll); 4 token missing, rejected or lacking a scope.

## Develop

To preview a lesson offline, run `node scripts/local.ts typeset examples/diagrams.md private/preview "When a cache slows you down" explainer` from the repo root. Match the title and kind you plan to send. The script writes the PDF, page images and layout map locally.

```sh
npm test -w @inkloop/cli         # vitest: commands against an in-process fake hub, the real bin under node,
                                 # and an end-to-end run against the hub Worker under `wrangler dev --local` (~3 s)
npm run typecheck -w @inkloop/cli
```

The tests also parse `examples/github/*.yml` and `skill/inkloop/SKILL.md`.
