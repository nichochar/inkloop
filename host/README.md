# inkloop host

Host side of the Supernote Manta ⇄ AI plan-review loop (see `../PLAN.md`).

```bash
uv sync
uv run inkloop push plan.md [--out PATH] [--title T]   # markdown -> Manta 3:4 PDF (local only)
uv run inkloop render plan.pdf plan.pdf.mark [--out DIR] # .mark -> review dir (manifest.json, marks.md, ...)
uv run inkloop watch --local-root DIR [--once]          # watcher over a local "Dropbox root"
uv run inkloop auth --dry-run                           # Dropbox App Console checklist; writes nothing
uv run inkloop auth                                     # PKCE: open URL on any browser, paste code back
uv run inkloop deliver REVIEW_DIR                       # (re)POST a review bundle to the webhook
uv run inkloop serve [--host 127.0.0.1] [--port 8080]   # HTTP /typeset + /render (Cloudflare Container entrypoint)
uv run pytest
```

- Requires `pandoc` and `typst` on PATH.
- Data dir: `~/inkloop` (`INKLOOP_HOME`), holding `state.sqlite`, `outbox/`, `plans/`, and `sources/`.
- Config: `~/.config/inkloop/config.toml` (`INKLOOP_CONFIG`). See `inkloop/config.py` for keys.
- Dropbox: `docs/dropbox-credentials.md`. `inkloop auth` uses the no-redirect PKCE code flow (no app
  secret, no listener), so it works on a headless box. It stores a refresh token in
  `~/.config/inkloop/dropbox.secrets` (0600). Existing credentials are kept unless you pass `--force`.
  For a second app (the Cloudflare one), write to a separate file so the box token is untouched:
  `uv run inkloop auth --app-key <new-app-key> --secrets-file ~/.config/inkloop/dropbox-cloud.secrets`.
  Never `--force` the default file with the cloud app's key, and never commit either secrets file.
- Webhook (optional): `webhook_url` / `INKLOOP_WEBHOOK_URL`, plus secret `INKLOOP_WEBHOOK_SECRET` or
  `webhook_secret_file` (0600). POSTs a review bundle (manifest + summary + artifact paths) signed
  `X-Inkloop-Signature: sha256=…`, with `Idempotency-Key: <review_id>`. No URL means outbox-only.
  Manifest schema: `../schemas/review.v1.json` (the bundle adds a `bundle` object).
- `inkloop serve` is the render Container's entrypoint (`../workers/apps/render/Dockerfile`): bytes in,
  bytes out, no Dropbox, no secrets, and it never reads `~/.config/inkloop`. See `inkloop/serve.py` and
  `../workers/README.md`.
- Daily-use rule: **close the PDF on the Manta before tapping sync**.
