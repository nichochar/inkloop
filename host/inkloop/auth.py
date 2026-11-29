"""``inkloop auth``: Dropbox OAuth 2 code flow with PKCE, for a headless box.

Flow (verified against https://docs.dropboxapi.com/dropbox-api/docs/oauth and the
``dropbox`` SDK's own ``DropboxOAuth2FlowNoRedirect``, 2026-11-28):

1. Generate a random ``code_verifier`` (43..128 chars of ``[A-Za-z0-9-._~]``) and its
   S256 ``code_challenge`` = base64url(sha256(verifier)) without padding.
2. Print ``https://www.dropbox.com/oauth2/authorize?client_id=<app key>
   &response_type=code&token_access_type=offline&code_challenge=<c>
   &code_challenge_method=S256&scope=<scopes>``. There is **no** ``redirect_uri``:
   Dropbox documents it as optional for the code flow, and without it "the
   authorization code is displayed on dropbox.com for the user to copy and paste
   to your app". The user opens this URL on any machine with a browser.
3. The user pastes the code (or, if they somehow got redirected, the whole URL
   containing ``?code=``) into the terminal on the box.
4. POST ``https://api.dropboxapi.com/oauth2/token`` with form fields
   ``grant_type=authorization_code``, ``code``, ``client_id``, ``code_verifier``.
   No ``client_secret``: PKCE replaces it. The response includes a long-lived
   ``refresh_token`` because of ``token_access_type=offline``.
5. Write ``DROPBOX_APP_KEY`` / ``DROPBOX_REFRESH_TOKEN`` to the secrets file (mode
   0600). The SDK later refreshes short-lived access tokens with just
   ``client_id`` + ``refresh_token`` (no secret).

Nothing here opens a browser, starts a listener, or lists any Dropbox path.
"""

from __future__ import annotations

import base64
import hashlib
import os
import re
import secrets
import stat
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Mapping, TextIO
from urllib.parse import parse_qs, urlencode, urlparse

import httpx

AUTHORIZE_URL = "https://www.dropbox.com/oauth2/authorize"
TOKEN_URL = "https://api.dropboxapi.com/oauth2/token"
APP_KEY_ENV = "INKLOOP_DROPBOX_APP_KEY"
SCOPES = ("files.metadata.read", "files.content.read", "files.content.write")
_VERIFIER_RE = re.compile(r"^[A-Za-z0-9\-._~]{43,128}$")
_APP_KEY_RE = re.compile(r"^[A-Za-z0-9_-]{6,64}$")
_CODE_RE = re.compile(r"^[A-Za-z0-9_\-.~]{8,512}$")


class AuthError(RuntimeError):
    """Anything that should end `inkloop auth` with a clear message (never a token)."""


# ------------------------------------------------------------------- PKCE


def generate_code_verifier(nbytes: int = 64) -> str:
    """RFC 7636 verifier: base64url of ``nbytes`` random bytes, no padding (86 chars for 64)."""
    if not 32 <= nbytes <= 96:
        raise ValueError("nbytes must be 32..96 (verifier length 43..128)")
    v = base64.urlsafe_b64encode(secrets.token_bytes(nbytes)).rstrip(b"=").decode("ascii")
    assert _VERIFIER_RE.match(v)
    return v


def code_challenge_s256(verifier: str) -> str:
    if not _VERIFIER_RE.match(verifier):
        raise ValueError("code_verifier must be 43..128 chars of [A-Za-z0-9-._~]")
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def validate_app_key(app_key: str) -> str:
    k = (app_key or "").strip()
    if not _APP_KEY_RE.match(k):
        raise AuthError("that does not look like a Dropbox app key "
                        "(App Console -> your app -> Settings -> 'App key')")
    return k


def build_authorize_url(app_key: str, code_challenge: str,
                        scopes: tuple[str, ...] = SCOPES) -> str:
    params = {
        "client_id": app_key,
        "response_type": "code",
        "token_access_type": "offline",
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
        "scope": " ".join(scopes),
    }
    return f"{AUTHORIZE_URL}?{urlencode(params)}"


def parse_code(text: str) -> str:
    """Accept the bare authorization code, or a full redirect URL containing ``code=``."""
    t = (text or "").strip()
    if not t:
        raise AuthError("no authorization code entered")
    if "://" in t or t.startswith("?") or "code=" in t:
        qs = parse_qs(urlparse(t).query if "://" in t else t.lstrip("?"))
        if "error" in qs:
            desc = (qs.get("error_description") or qs["error"])[0]
            raise AuthError(f"Dropbox returned an error instead of a code: {desc}")
        if not qs.get("code"):
            raise AuthError("the pasted URL has no 'code' parameter")
        t = qs["code"][0].strip()
    if not _CODE_RE.match(t):
        raise AuthError("that does not look like a Dropbox authorization code")
    return t


# ----------------------------------------------------------- token exchange


@dataclass(frozen=True)
class TokenResult:
    refresh_token: str = field(repr=False)
    account_id: str | None = None
    scopes: tuple[str, ...] = ()

    def __repr__(self) -> str:
        return (f"TokenResult(refresh_token=<redacted>, account_id={self.account_id!r}, "
                f"scopes={self.scopes!r})")


def exchange_code(app_key: str, code: str, code_verifier: str, *,
                  client: httpx.Client | None = None, token_url: str = TOKEN_URL,
                  timeout: float = 30.0) -> TokenResult:
    """Trade the authorization code for a refresh token (PKCE: no client_secret)."""
    data = {
        "grant_type": "authorization_code",
        "code": code,
        "client_id": app_key,
        "code_verifier": code_verifier,
    }
    own = client is None
    client = client or httpx.Client(timeout=timeout)
    try:
        try:
            r = client.post(token_url, data=data, headers={"Accept": "application/json"})
        except httpx.HTTPError as exc:
            raise AuthError(f"could not reach the Dropbox token endpoint: {type(exc).__name__}") from None
        try:
            body = r.json()
        except ValueError:
            body = {}
        if r.status_code != 200:
            err = body.get("error_description") or body.get("error") or f"HTTP {r.status_code}"
            raise AuthError(f"Dropbox rejected the code: {err}. Codes are single-use and expire "
                            "quickly; run `inkloop auth` again for a fresh URL.")
        refresh = body.get("refresh_token")
        if not refresh:
            raise AuthError("Dropbox did not return a refresh token "
                            "(token_access_type=offline was not honoured)")
        scopes = tuple(sorted((body.get("scope") or "").split()))
        return TokenResult(refresh, body.get("account_id"), scopes)
    finally:
        if own:
            client.close()


def missing_scopes(granted: tuple[str, ...], wanted: tuple[str, ...] = SCOPES) -> list[str]:
    if not granted:  # Dropbox normally echoes scopes; if not, we can't tell
        return []
    return [s for s in wanted if s not in granted]


# ------------------------------------------------------------ secrets file


def write_secrets(path: Path | str, app_key: str, refresh_token: str) -> Path:
    """Atomically write the 0600 secrets file. Refuses if 0600 can't be guaranteed."""
    p = Path(path).expanduser()
    parent = p.parent
    parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    pmode = stat.S_IMODE(parent.stat().st_mode)
    if pmode & 0o022:
        raise AuthError(f"refusing to write secrets into {parent}: it is group/other-writable "
                        f"({oct(pmode)}); chmod 700 it")
    tmp = parent / f".{p.name}.tmp-{os.getpid()}"
    content = (
        "# inkloop Dropbox credentials (written by `inkloop auth`). chmod 600. Never commit.\n"
        f"DROPBOX_APP_KEY={app_key}\n"
        f"DROPBOX_REFRESH_TOKEN={refresh_token}\n"
    )
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        try:
            os.fchmod(fd, 0o600)  # umask can only remove bits, but be explicit
            mode = stat.S_IMODE(os.fstat(fd).st_mode)
        except OSError as exc:
            raise AuthError(f"refusing to write secrets: cannot chmod 600 {tmp}: {exc}") from None
        if mode != 0o600:
            raise AuthError(f"refusing to write secrets: {tmp} has mode {oct(mode)}, not 0o600 "
                            "(filesystem ignores permissions?)")
        os.write(fd, content.encode("utf-8"))
        os.fsync(fd)
    except BaseException:
        os.close(fd)
        tmp.unlink(missing_ok=True)
        raise
    os.close(fd)
    try:
        os.replace(tmp, p)
    except OSError:
        tmp.unlink(missing_ok=True)
        raise
    return p


# ------------------------------------------------------------------- CLI


CHECKLIST = """\
Dropbox App Console checklist (https://www.dropbox.com/developers/apps):

  1. Create app -> "Scoped access" -> "Full Dropbox" (NOT "App folder": an app
     folder cannot see /Supernote at the account root). Name it e.g. inkloop-<you>.
     Do not apply for production / do not publish: it stays a private
     development app used only by your own account.
  2. Permissions tab: tick files.metadata.read, files.content.read,
     files.content.write -> click "Submit". (Scope changes need a new `inkloop auth`.)
  3. Settings tab -> OAuth 2:
       - "Allow public clients": Allow. Dropbox documents this one toggle as
         covering Implicit Grant *and* PKCE; PKCE fails if it is off.
       - Redirect URIs: leave EMPTY. inkloop uses the no-redirect code flow:
         Dropbox shows the code on its own page and you paste it here.
       - Access token expiration / "Generate access token": don't use; inkloop
         stores only a refresh token.
     You never need the App secret. Copy only the "App key".
  4. On the box: `inkloop auth` (or set INKLOOP_DROPBOX_APP_KEY / config
     dropbox_app_key first). Open the printed URL in a browser on any machine,
     click Allow, copy the code, paste it into the terminal.
  5. Set transport = "dropbox" in ~/.config/inkloop/config.toml.

Code-enforced allowlist (cannot be widened to "/"): {allowlist}
Credentials file (mode 0600): {secrets}
"""


def resolve_app_key(cfg, env: Mapping[str, str],
                    override: str | None = None) -> tuple[str | None, str | None]:
    v = (override or "").strip()
    if v:
        return v, "--app-key"
    v = (env.get(APP_KEY_ENV) or "").strip()
    if v:
        return v, f"env {APP_KEY_ENV}"
    v = (getattr(cfg, "dropbox_app_key", None) or "").strip()
    if v:
        return v, "config dropbox_app_key"
    return None, None


def run_auth(cfg, *, dry_run: bool = False, force: bool = False,
             input_fn: Callable[[str], str] = input, out: TextIO | None = None,
             env: Mapping[str, str] | None = None, client: httpx.Client | None = None,
             token_url: str = TOKEN_URL, secrets_file: Path | str | None = None,
             app_key: str | None = None) -> int:
    """``secrets_file`` / ``app_key`` override ``cfg.dropbox_secrets_file`` and the
    config/env app key for this run only (e.g. minting a second app's token without
    touching the box's default secrets file)."""
    out = out or sys.stdout
    env = os.environ if env is None else env
    default_path = Path(cfg.dropbox_secrets_file).expanduser()
    secrets_path = Path(secrets_file).expanduser() if secrets_file else default_path
    path_src = "--secrets-file" if secrets_file else "config dropbox_secrets_file (default)"

    def say(msg: str = "") -> None:
        print(msg, file=out, flush=True)

    if dry_run:
        say(CHECKLIST.format(allowlist=", ".join(cfg.path_allowlist), secrets=secrets_path))
        key, src = resolve_app_key(cfg, env, app_key)
        verifier = generate_code_verifier()
        say(f"App key: {key + ' (from ' + src + ')' if key else '<APP_KEY> (not configured yet)'}")
        say(f"Secrets path: {secrets_path} (from {path_src})")
        say("Would open (example; a fresh code_verifier is generated on every real run):")
        say("  " + build_authorize_url(key or "<APP_KEY>", code_challenge_s256(verifier)))
        say(f"Would POST {TOKEN_URL} with grant_type=authorization_code, code, client_id, "
            "code_verifier (no client_secret)")
        say(f"Would write DROPBOX_APP_KEY, DROPBOX_REFRESH_TOKEN to {secrets_path} (0600)")
        status = "exists (would be kept unless --force)" if secrets_path.exists() else "absent"
        say(f"Current credentials file: {status}")
        say("Dry run: nothing was written and no network request was made.")
        return 0

    if secrets_path.exists() and not force:
        say(f"Dropbox credentials already exist at {secrets_path} (contents not shown). "
            "Leaving them alone; use `inkloop auth --force` to re-authorize.")
        return 0

    try:
        key, src = resolve_app_key(cfg, env, app_key)
        if not key:
            say("No app key configured (config dropbox_app_key or env "
                f"{APP_KEY_ENV}). Run `inkloop auth --dry-run` for the console checklist.")
            key = input_fn("Dropbox app key: ")
            src = "prompt"
        key = validate_app_key(key)
        verifier = generate_code_verifier()
        url = build_authorize_url(key, code_challenge_s256(verifier))
        say(f"Using app key from {src}.")
        say(f"Will write credentials to {secrets_path} (from {path_src}).")
        say("")
        say("1. Open this URL in a browser on any computer (it does not need to be this box):")
        say("")
        say("   " + url)
        say("")
        say("2. Sign in to the Dropbox account the Manta syncs to and click Allow.")
        say("3. Dropbox shows an authorization code. Copy it and paste it below")
        say("   (pasting a full URL that contains ?code=... also works).")
        say("")
        code = parse_code(input_fn("Authorization code: "))
        tok = exchange_code(key, code, verifier, client=client, token_url=token_url)
        gaps = missing_scopes(tok.scopes)
        if gaps:
            raise AuthError(f"the app did not grant {', '.join(gaps)}. Enable them in the "
                            "App Console Permissions tab, click Submit, then rerun "
                            "`inkloop auth --force`. Nothing was written.")
        write_secrets(secrets_path, key, tok.refresh_token)
    except (EOFError, KeyboardInterrupt):
        say("\naborted; nothing was written.")
        return 2
    except AuthError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    say(f"Saved Dropbox refresh token to {secrets_path} (mode 0600; not shown).")
    say(f"Access is limited in code to: {', '.join(cfg.path_allowlist)}.")
    say('Next: set transport = "dropbox" in your config, then `inkloop watch --once`.')
    return 0
