# Dropbox credentials for the inkloop host

**Status (2026-11-28):** `inkloop auth` is implemented (OAuth 2 code flow + PKCE, paste-the-code, no app secret). Nothing has been created yet: there is no Dropbox app, no token, and no `~/.config/inkloop/dropbox.secrets` on the box. Until Nicholas runs the steps below, the host runs offline with `LocalFolderTransport`.

## TL;DR for Nicholas

1. Create the app in the App Console (checklist below). You only need the **App key**. Never create, copy, or paste the App secret.
2. On the box, run `uv run inkloop auth --dry-run` to see the checklist and the URL format, then `uv run inkloop auth`.
3. Open the printed URL in a browser **on your laptop**, click **Allow**, copy the code Dropbox shows, and paste it into the terminal on the box.
4. Set `transport = "dropbox"` in `~/.config/inkloop/config.toml`.

## App Console checklist (exact settings)

At <https://www.dropbox.com/developers/apps>:

| Step | Where | Setting |
|---|---|---|
| 1 | Create app | **Scoped access** → **Full Dropbox** (not "App folder"; see below). Name: e.g. `inkloop-nicholas`. |
| 2 | Status | Leave it as a **development** app. Don't click "Apply for production". The app stays private and only your own account uses it. |
| 3 | **Permissions** tab | Tick `files.metadata.read`, `files.content.read`, `files.content.write`. Then click **Submit** at the bottom. If you change scopes later, run `inkloop auth --force` again. |
| 4 | **Settings** tab → OAuth 2 → **Allow public clients** | **Allow**. Dropbox documents this one toggle as covering both Implicit Grant and PKCE. If it is off, PKCE fails. You don't need any other "PKCE" checkbox. |
| 5 | Settings → OAuth 2 → **Redirect URIs** | **Leave empty.** inkloop sends no `redirect_uri`, so Dropbox shows the code on its own page (details below). |
| 6 | Settings → **App key** | Copy this. It's a public client id, so it can go in `config.toml` as `dropbox_app_key = "..."` or in env `INKLOOP_DROPBOX_APP_KEY`, or you can type it when prompted. Still, don't commit it. |
| 7 | Settings → **App secret** / "Generated access token" | **Don't use either.** PKCE needs no secret. inkloop stores only a refresh token. |

### Why "Full Dropbox"

The Manta's native sync writes to **`/Supernote` at the account root**. An App Folder app can only see `/Apps/<app-name>/`, so it cannot see `/Supernote`.

## How the auth flow works on a headless box

This was checked against the official guide (<https://docs.dropboxapi.com/dropbox-api/docs/oauth>) and the installed `dropbox` SDK's `DropboxOAuth2FlowNoRedirect` on 2026-11-28.

- **No redirect URI.** The guide says: *"The `redirect_uri` is optional with the code flow — if unspecified, the authorization code is displayed on dropbox.com for the user to copy and paste to your app … appropriate for apps that cannot support a redirect."* So inkloop needs no loopback listener and no registered URI. The browser can run on any machine. A `localhost` listener on the box would never get the redirect from the laptop's browser anyway.
- **Authorize URL** (printed by `inkloop auth`):
  `https://www.dropbox.com/oauth2/authorize?client_id=<APP_KEY>&response_type=code&token_access_type=offline&code_challenge=<S256>&code_challenge_method=S256&scope=files.metadata.read+files.content.read+files.content.write`
  - `token_access_type=offline` is what makes Dropbox return a **refresh token**.
  - `scope` asks only for the three scopes above. If a scope isn't enabled and submitted on the Permissions tab, Dropbox shows an error. If the token response lacks a scope, inkloop writes nothing.
- **PKCE:** inkloop generates a random 86-character `code_verifier` for each run. `code_challenge` = base64url(SHA-256(verifier)) without padding (S256). This is tested against the RFC 7636 test vector.
- **Token exchange:** `POST https://api.dropboxapi.com/oauth2/token`, form-encoded, with `grant_type=authorization_code`, `code`, `client_id`, and `code_verifier`. There is **no `client_secret`** and no Basic auth. The SDK sends the same fields. (The guide's wording says to pass the verifier "instead of" a credential. The verifier replaces the static secret, and `client_id` is still sent.)
- **Refresh later:** the `dropbox` SDK refreshes short-lived access tokens with `grant_type=refresh_token`, `refresh_token`, and `client_id`. It adds `client_secret` only if one is configured, and inkloop never configures one. Dropbox staff have confirmed on the developer forum that PKCE refresh doesn't need the secret.
- **Pasting:** the CLI takes the bare code. It also takes a whole URL that contains `?code=...`, in case a browser extension or a future redirect setup produces one. Codes are single-use and short-lived. If a code fails, run `inkloop auth` again.
- No browser is opened. There's no listener, and auth never lists any Dropbox path (`/` or otherwise).

## CLI

```
inkloop auth             # print URL, prompt for code, write 0600 secrets, exit 0
inkloop auth --dry-run   # print this checklist + an example URL (fresh verifier), write nothing, no network
inkloop auth --force     # replace existing credentials (otherwise they are kept and auth exits 0)
inkloop auth --secrets-file PATH   # write to PATH instead of config dropbox_secrets_file
inkloop auth --app-key KEY         # use KEY for this run only (wins over env/config)
```

App key lookup order: `--app-key`, then env `INKLOOP_DROPBOX_APP_KEY`, then config `dropbox_app_key`, then an interactive prompt. `--dry-run` prints which secrets path and which app-key source would be used.

**Minting a second app's token (e.g. `inkloop-cloud` for Cloudflare) without touching the box token:**

```
uv run inkloop auth --app-key <new-app-key> --secrets-file ~/.config/inkloop/dropbox-cloud.secrets
```

Never run `inkloop auth --force` against the default `dropbox.secrets` with the cloud app's key: that overwrites the box's live token. Never commit `dropbox-cloud.secrets` (or any secrets file).

Exit codes: `0` for success (or credentials already present), `1` for a Dropbox rejection, missing scopes, or an unsafe file/dir, and `2` for an aborted run (EOF or Ctrl-C). When it fails, nothing is written.

## Secrets file

```
# ~/.config/inkloop/dropbox.secrets   (mode 0600, dir 0700; written by `inkloop auth`)
DROPBOX_APP_KEY=<app key>
DROPBOX_REFRESH_TOKEN=<refresh token>
```

- The file is written atomically: a temp file is created with `O_EXCL` and mode 0600, `fchmod`, verified, then renamed. `inkloop auth` refuses to write if it can't chmod, if the mode doesn't stick (e.g. a filesystem that ignores permissions), or if the directory is group/other-writable.
- The reader (`dropbox_io.secrets_file_provider`) refuses the file if any group/other bit is set.
- The token is never printed or logged. `DropboxCredentials` and `TokenResult` redact it in `repr`.
- `DROPBOX_APP_SECRET` is still accepted for a non-PKCE setup, but it isn't needed or recommended.

## What Dropbox cannot do, and the mitigations

Dropbox **cannot folder-scope** a Full Dropbox token, and scopes apply account-wide. So the token could technically read or write anything. These mitigations live in `inkloop/dropbox_io.py`:

1. **Code-enforced path allowlist:** `/Supernote` and `/Inkloop` (and their children). The account root `/` can never be allowlisted. Paths are normalized (NFC, case-insensitive, `.`/`..` rejected). Cursors embed their scope and are re-checked on every use. Entries returned outside the allowlist are dropped.
2. **Refresh token only on the box**, in the 0600 file above. It never goes in the repo, chat, `.env`, systemd `Environment=`, or logs.
3. **No root listing.** Longpoll and cursors are scoped to `/Supernote/Document`, and the outbox lives in `/Inkloop/outbox`.
4. **Ownership rules:** the host only *creates* PDFs under `/Supernote/Document/Plans/` (`WriteMode.add`, `strict_conflict`, no autorename). It never writes, moves, or deletes `.mark` files.

## What not to do

- Don't share the Dropbox password, the app secret, or any token with anyone or any tool, including chat. Only the short-lived authorization code is typed, and only into the terminal on the box.
- Don't reuse tokens from an MCP or assistant Dropbox connector.
- Optional extra isolation: sync the Manta to a dedicated Dropbox account.

## Webhook (related box-local secret)

Review bundles are POSTed only if a URL is configured: `webhook_url` in config, or env `INKLOOP_WEBHOOK_URL` (env wins). Requests are signed with `X-Inkloop-Signature: sha256=<HMAC-SHA256 of the raw body>` using env `INKLOOP_WEBHOOK_SECRET` if set, otherwise the 0600 file at `webhook_secret_file`. The env secret is never written to disk, logged, or shown in `repr`. Each request carries `Idempotency-Key: <review_id>`, and retries resend identical bytes. The receiver should dedupe on that key and verify the HMAC over the raw body before parsing. With no URL, inkloop runs outbox-only and posts nothing. `inkloop deliver <review_dir>` (re)sends one review by hand.
