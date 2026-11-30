# inkloop

Send documents to a Supernote Manta, annotate them by hand, and get the ink back as structured reviews and notes. Read `README.md` for the pipeline and repo layout, `docs/spec.md` for the design, and `docs/setup.md` for deployment and what has been verified live.

## Commands

Node 22.18 or later. Run from the repo root.

```sh
npm install
npm test                                  # all workspaces
npm run typecheck                         # all workspaces
npm test -w @inkloop/hub                  # one package
npm run test:unit -w @inkloop/hub         # hub with a fake press (fast)
npm run test:e2e -w @inkloop/hub          # hub bound to the real press Worker (bundles press, slow)
node scripts/local.ts typeset <file> <outdir>      # offline typesetting for the real tablet
node scripts/local.ts analyze <outdir> <file.mark> # offline ink analysis
```

`apps/plugin` and `video/` are not npm workspaces. Run `npm install` inside each one before working there.

## Rules that are easy to break

- **Untrusted input goes through press.** Markdown, HTML, PDFs and `.mark` bytes are parsed only in `apps/press`, which has no secrets and no network credentials. Do not move parsing into the hub, and do not give press secrets.
- **Dropbox scope.** Code may only touch `/Supernote` and `/Inkloop` (enforced in `apps/hub/src/lib/allowlist.ts`). PDFs are added, never overwritten. Never write, move or delete a `.mark` file.
- **`packages/core` is the contract.** Shared types and zod schemas live there. Change them there first, then update the hub, press, CLI and plugin.
- **Migrations are append-only.** Add a new `apps/hub/migrations/000N_*.sql`. Never edit one that has been applied.
- **Queue retries live in two places.** `max_retries` in `apps/hub/wrangler.jsonc` must equal `QUEUE_MAX_RETRIES` in `apps/hub/src/pipeline/jobs.ts`. A test checks this.
- **The Typst WASM is committed** (`packages/render/wasm/inkloop_typst.wasm`). Rebuild it with `npm run build:wasm -w @inkloop/render` (needs rustup) only when `wasm/src` changes, and commit the new binary.
- **Page geometry is tuned on the real device.** The Manta's reader bar covers the bottom of the page, which is why the footer and Done box sit 68 pt up. Ink thresholds were calibrated on real sheets. Do not change either without a real-device check.
- **Model readings are guesses.** Every transcription carries a confidence and keeps its crop. Do not present model output as exact.

## Stack

TypeScript on Cloudflare Workers (D1, R2, Queues, service bindings), with WASM where native code is needed. Do not add Python, Docker or containers unless no Workers option works, and say why. Keep moving parts few.

## Deploying

You may run deploys and `inkloop` CLI commands yourself; wrangler and the CLI are logged in on this machine.

- Deploy press first, because the hub binds to it: `npx wrangler deploy -c apps/press/wrangler.jsonc`, then `-c apps/hub/wrangler.jsonc`.
- Remote migrations: `npx wrangler d1 migrations apply inkloop --remote -c apps/hub/wrangler.jsonc`.
- Non-secret settings are the `INKLOOP_CONFIG` JSON in `apps/hub/wrangler.jsonc`, validated by `apps/hub/src/config.ts`.
- Ask before deleting Cloudflare resources or changing DNS, custom domains or email routing. API keys and OAuth approvals come from the user.

## Private data

Real handwriting, `.mark` files and calibration sheets go in `private/` (gitignored). Never commit them, `.dev.vars`, `*.secrets` or tokens. Test fixtures use synthetic ink.

## Docs to keep current

- `docs/setup.md`, "What is verified": update it when something is first run live (email, Notion, GitHub, the plugin on a device).
- `skill/inkloop/SKILL.md` and `apps/cli/README.md`: update them when CLI commands or flags change.

## Git

- Do not co-sign commits. Never add `Co-Authored-By:` trailers (or any other AI attribution lines) to commit messages or PR descriptions.
- Commit messages: a short imperative subject, then a body grouped by area that says what changed and why.
