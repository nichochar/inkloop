# inkloop: webhook bundle + Dropbox PKCE auth

You are Claude Opus. Edit only the files listed under "Allowed files". Work in `/workspace/inkloop/host`. Do not put sources in `dist`/`build`/`out`/`target`/dot-caches. Do not create a real Dropbox app, do not perform a live OAuth against Dropbox, and do not print or write real secrets. Never set or read `ANTHROPIC_API_KEY`. No OCR.

A parallel job owns rendering, regions, and `summary.md`. Do not edit those files.

## Allowed files (ONLY these)

- `inkloop/webhook.py`
- `inkloop/config.py`
- `inkloop/cli.py` (auth subcommand and any small wiring; do not rewrite push/render/watch behavior except to call the real auth/webhook helpers)
- `inkloop/auth.py` (create this)
- `inkloop/dropbox_io.py` (only if needed for credential file read/write / allowlist; do not weaken the `/Supernote` + `/Inkloop` allowlist)
- `inkloop/state.py` (only if you must persist delivery/idempotency state)
- `tests/test_webhook.py` (create)
- `tests/test_auth.py` (create)
- `tests/test_config.py` (update only if config API changes)
- `docs/dropbox-credentials.md`
- `README.md` (auth/webhook usage, if needed)

Do **not** edit `inkloop/regions.py`, `inkloop/summarize.py`, `inkloop/outbox.py`, `inkloop/markrender.py`, `inkloop/typeset.py`, `tests/test_render.py`, `tests/test_regions.py`, or anything under `tests/fixtures/`.

Nicholas's decisions (2026-11-28): outbox + optional HMAC webhook (URL coming later, so config-driven); no OCR (images only); yes to a private Full Dropbox app with code-enforced allowlist `/Supernote` and `/Inkloop`; push via CLI.

## 1. Webhook

There is already `inkloop/webhook.py`: HMAC-SHA256 header `X-Inkloop-Signature: sha256=<hex>`, exponential backoff, `deliver_review` POSTs `manifest.json`, writes `delivery.ok` / `delivery.failed`. Extend it; don't throw it away.

Required:

- POST a **review bundle**, not only the bare manifest: include the manifest fields, the summary markdown (`summary.md` if present, else `marks.md`), and links/paths to artifacts (annotated PDF, page PNGs, crop images). Binaries stay out of the JSON (paths in the outbox); optional `inline_images` may already be planned — leave it off by default. If you attach anything, keep it testable and small.
- HMAC-SHA256 signature header over the **raw body** (keep `X-Inkloop-Signature: sha256=...`).
- Retries with backoff (already there; keep 4xx except 408/429 as permanent).
- **Idempotency key = review id.** Send it as `Idempotency-Key` (and/or a JSON field already in the manifest). Tests must prove the same review id is reused on retries (same key, same body).
- URL and secret from config **and** env:
  - `INKLOOP_WEBHOOK_URL` overrides config `webhook_url`
  - `INKLOOP_WEBHOOK_SECRET` overrides file/config secret (do not write this env value to disk, logs, or `__repr__`)
  - Existing `webhook_secret_file` (0600) remains supported
- URL optional: no URL ⇒ outbox-only, no POST, no error.
- **Tests must use a local HTTP server** (e.g. `http.server` / a stdlib `ThreadingHTTPServer` fixture, or `httpx.MockTransport` *plus* at least one test against a real local listener). Cover: signed POST, signature verifies, missing URL is a no-op, 500 is retried, 400 is not, idempotency key header equals review id, secret-from-env.

Do not invent a production webhook URL.

## 2. `inkloop auth` — real Dropbox OAuth PKCE

Replace the stub with a real PKCE flow. **No app secret.** Offline access (`token_access_type=offline`) produces a refresh token stored mode **0600** under `~/.config/inkloop/` (the existing `dropbox.secrets` path is fine). App key comes from config / `INKLOOP_DROPBOX_APP_KEY` / a prompt; never commit it.

Headless-box constraint: this Linux box has no desktop for Nicholas. Design the CLI so he can approve in a browser on his own machine and paste a code (or the full redirect URL) back into the terminal.

Please **verify against current Dropbox OAuth docs** (use WebSearch/WebFetch if available; otherwise use Bash `curl` to public docs). Document the exact app-console settings in `docs/dropbox-credentials.md`:

- App type: Scoped access, **Full Dropbox** (App Folder cannot see `/Supernote` at account root). Private app, not published.
- Permissions to enable, then Submit: `files.metadata.read`, `files.content.read`, `files.content.write`.
- Redirect URI: what to type in the console, and why. Research whether PKCE **without** a reachable redirect (OOB / paste-the-code, or a dummy/localhost URI where the user pastes the redirected URL) still works on Dropbox in 2026, and implement the method that actually works on a headless box. If Dropbox requires a registered loopback URI, use a documented one such as `http://127.0.0.1:<port>/` or a documented redirect receiver, and explain: Nicholas opens the printed URL on his laptop, then pastes the `code` (or the full redirected URL) into the CLI on the box. If a localhost listener is used, it will not receive the browser hit from his laptop — do not rely on that unless the CLI is being run on the same machine as the browser.
- PKCE: S256 `code_challenge` / `code_verifier`; no app secret in the token request if the app is PKCE-public / "no secret" capable. Say clearly whether Nicholas must still create an app secret (hopefully not) and whether he must tick any "PKCE" or "public client" setting.
- Refresh token storage: `~/.config/inkloop/dropbox.secrets` mode 0600, keys `DROPBOX_APP_KEY` and `DROPBOX_REFRESH_TOKEN`. Refuse to read if group/other bits are set (already the style for the webhook secret). Never print the token. `__repr__` redacts.
- Allowlist remains `/Supernote` and `/Inkloop`. Auth does not list `/`.

CLI:

```
inkloop auth            # print URL, prompt for the code, write 0600 secrets, exit 0
inkloop auth --dry-run  # print the exact console checklist + the would-be URL (fake/verifier ok), write nothing
```

`--dry-run` (or equivalent) must be testable without network. Unit-test PKCE challenge generation, secret-file mode 0600, refusal to write if you can't chmod, and the token-exchange request shape (authorization_code + code_verifier, no `client_secret` unless docs require it) with a mocked HTTP token endpoint.

If credentials already exist, say so and leave them unless `--force`.

Do not open a browser. Do not call the real Dropbox token endpoint in tests. Do not create `~/.config/inkloop/dropbox.secrets` with a fake-looking live token on this box (tmp_path in tests only).

## 3. Tests and notes

`cd /workspace/inkloop/host && uv run pytest` must stay green. Add your new tests. Put the precise console checklist in `docs/dropbox-credentials.md` (user-facing deliverable). Do not edit `IMPLEMENTATION-NOTES.md` (a parallel job owns it); a short paragraph in the credentials doc and README is enough.

Do not upload to Dropbox. Do not weaken path allowlisting.
