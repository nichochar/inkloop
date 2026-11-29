"""`inkloop auth`: PKCE, token exchange shape (mocked), 0600 secrets file. No network."""

from __future__ import annotations

import base64
import hashlib
import io
import os
import stat
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from inkloop import auth
from inkloop.cli import main
from inkloop.config import Config
from inkloop.dropbox_io import CredentialsNotConfigured, secrets_file_provider

FAKE_KEY = "fakeappkey123"
FAKE_REFRESH = "FAKE-refresh-token-for-tests-only"
FAKE_CODE = "FAKEauthCode_0123456789abcdef"


@pytest.fixture(autouse=True)
def _no_env(monkeypatch):
    monkeypatch.delenv(auth.APP_KEY_ENV, raising=False)


@pytest.fixture
def cfg(tmp_path):
    return Config(home=tmp_path / "home",
                  dropbox_secrets_file=tmp_path / "cfg" / "inkloop" / "dropbox.secrets")


def token_endpoint(status=200, body=None, seen=None):
    body = body if body is not None else {
        "access_token": "FAKE-short-lived", "token_type": "bearer", "expires_in": 14400,
        "refresh_token": FAKE_REFRESH, "account_id": "dbid:FAKE",
        "scope": "account_info.read files.content.read files.content.write files.metadata.read",
    }

    def handler(req: httpx.Request):
        if seen is not None:
            seen.append(req)
        return httpx.Response(status, json=body)

    return httpx.Client(transport=httpx.MockTransport(handler))


# ------------------------------------------------------------------- PKCE


def test_verifier_and_s256_challenge():
    v = auth.generate_code_verifier()
    assert 43 <= len(v) <= 128 and set(v) <= set(
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
    assert auth.generate_code_verifier() != v
    c = auth.code_challenge_s256(v)
    expected = base64.urlsafe_b64encode(hashlib.sha256(v.encode()).digest()).rstrip(b"=").decode()
    assert c == expected and "=" not in c and len(c) == 43


def test_rfc7636_appendix_b_vector():
    v = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    assert auth.code_challenge_s256(v) == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"


def test_bad_verifier_rejected():
    with pytest.raises(ValueError):
        auth.code_challenge_s256("short")


def test_authorize_url_shape():
    url = auth.build_authorize_url(FAKE_KEY, "CHALLENGE")
    u = urlparse(url)
    assert (u.scheme, u.netloc, u.path) == ("https", "www.dropbox.com", "/oauth2/authorize")
    q = {k: v[0] for k, v in parse_qs(u.query).items()}
    assert q == {
        "client_id": FAKE_KEY, "response_type": "code", "token_access_type": "offline",
        "code_challenge": "CHALLENGE", "code_challenge_method": "S256",
        "scope": "files.metadata.read files.content.read files.content.write",
    }
    assert "redirect_uri" not in q and "client_secret" not in url  # no-redirect flow


@pytest.mark.parametrize("pasted", [
    FAKE_CODE, f"  {FAKE_CODE}\n",
    f"http://127.0.0.1:53682/?code={FAKE_CODE}&state=x",
    f"?code={FAKE_CODE}",
])
def test_parse_code_accepts_code_or_redirect_url(pasted):
    assert auth.parse_code(pasted) == FAKE_CODE


@pytest.mark.parametrize("pasted", ["", "   ", "has spaces in it", "http://x/?state=1",
                                    "http://x/?error=access_denied&error_description=no"])
def test_parse_code_rejects(pasted):
    with pytest.raises(auth.AuthError):
        auth.parse_code(pasted)


# --------------------------------------------------------- token exchange


def test_token_exchange_request_shape():
    seen = []
    with token_endpoint(seen=seen) as c:
        tok = auth.exchange_code(FAKE_KEY, FAKE_CODE, "V" * 64, client=c,
                                 token_url="https://token.example.invalid/oauth2/token")
    assert tok.refresh_token == FAKE_REFRESH and tok.account_id == "dbid:FAKE"
    assert FAKE_REFRESH not in repr(tok)
    req = seen[0]
    assert req.method == "POST"
    assert req.headers["content-type"] == "application/x-www-form-urlencoded"
    form = {k: v[0] for k, v in parse_qs(req.content.decode()).items()}
    assert form == {"grant_type": "authorization_code", "code": FAKE_CODE,
                    "client_id": FAKE_KEY, "code_verifier": "V" * 64}
    assert "client_secret" not in form and "redirect_uri" not in form
    assert "authorization" not in req.headers  # no basic auth with an app secret either


def test_default_token_url_is_dropbox():
    assert auth.TOKEN_URL == "https://api.dropboxapi.com/oauth2/token"


def test_token_error_is_reported_without_echoing_code():
    with token_endpoint(400, {"error": "invalid_grant",
                              "error_description": "code doesn't exist or has expired"}) as c:
        with pytest.raises(auth.AuthError, match="expired") as ei:
            auth.exchange_code(FAKE_KEY, FAKE_CODE, "V" * 64, client=c)
    assert FAKE_CODE not in str(ei.value)


def test_missing_refresh_token_is_an_error():
    with token_endpoint(200, {"access_token": "x", "account_id": "a"}) as c:
        with pytest.raises(auth.AuthError, match="refresh token"):
            auth.exchange_code(FAKE_KEY, FAKE_CODE, "V" * 64, client=c)


# ------------------------------------------------------------ secrets file


def test_write_secrets_0600_and_readable_by_transport(tmp_path):
    p = tmp_path / "conf" / "inkloop" / "dropbox.secrets"
    auth.write_secrets(p, FAKE_KEY, FAKE_REFRESH)
    assert stat.S_IMODE(p.stat().st_mode) == 0o600
    assert stat.S_IMODE(p.parent.stat().st_mode) == 0o700
    creds = secrets_file_provider(p)()
    assert creds.app_key == FAKE_KEY and creds.refresh_token == FAKE_REFRESH
    assert creds.app_secret is None and FAKE_REFRESH not in repr(creds)
    assert not [x for x in p.parent.iterdir() if x.name != p.name]  # no temp leftovers


def test_write_secrets_with_loose_umask_is_still_0600(tmp_path):
    old = os.umask(0)
    try:
        p = auth.write_secrets(tmp_path / "d" / "dropbox.secrets", FAKE_KEY, FAKE_REFRESH)
    finally:
        os.umask(old)
    assert stat.S_IMODE(p.stat().st_mode) == 0o600


def test_refuses_when_chmod_fails(tmp_path, monkeypatch):
    def boom(fd, mode):
        raise PermissionError("chmod not permitted")

    monkeypatch.setattr(auth.os, "fchmod", boom)
    p = tmp_path / "d" / "dropbox.secrets"
    with pytest.raises(auth.AuthError, match="cannot chmod"):
        auth.write_secrets(p, FAKE_KEY, FAKE_REFRESH)
    assert not p.exists() and not list(p.parent.iterdir())


def test_refuses_when_mode_does_not_stick(tmp_path, monkeypatch):
    real_fstat = os.fstat

    class Loose:
        def __init__(self, st):
            self._st = st

        def __getattr__(self, k):
            return getattr(self._st, k)

        @property
        def st_mode(self):
            return stat.S_IFREG | 0o644

    monkeypatch.setattr(auth.os, "fstat", lambda fd: Loose(real_fstat(fd)))
    p = tmp_path / "d" / "dropbox.secrets"
    with pytest.raises(auth.AuthError, match="0o644"):
        auth.write_secrets(p, FAKE_KEY, FAKE_REFRESH)
    assert not p.exists()


def test_refuses_group_writable_dir(tmp_path):
    d = tmp_path / "shared"
    d.mkdir()
    d.chmod(0o775)
    with pytest.raises(auth.AuthError, match="group/other-writable"):
        auth.write_secrets(d / "dropbox.secrets", FAKE_KEY, FAKE_REFRESH)
    assert not list(d.iterdir())


def test_reader_refuses_group_readable(tmp_path):
    p = auth.write_secrets(tmp_path / "d" / "dropbox.secrets", FAKE_KEY, FAKE_REFRESH)
    p.chmod(0o640)
    with pytest.raises(CredentialsNotConfigured, match="too open"):
        secrets_file_provider(p)()


# --------------------------------------------------------------- run_auth


def test_full_flow_with_mocked_endpoint(cfg):
    seen, prompts = [], []
    out = io.StringIO()

    def fake_input(prompt):
        prompts.append(prompt)
        return FAKE_KEY if "app key" in prompt else FAKE_CODE

    with token_endpoint(seen=seen) as c:
        rc = auth.run_auth(cfg, input_fn=fake_input, out=out, env={}, client=c)
    assert rc == 0
    text = out.getvalue()
    assert FAKE_REFRESH not in text and "https://www.dropbox.com/oauth2/authorize?" in text
    # the verifier sent to the token endpoint matches the challenge in the printed URL
    url = next(w for w in text.split() if w.startswith("https://www.dropbox.com/oauth2/"))
    challenge = parse_qs(urlparse(url).query)["code_challenge"][0]
    verifier = parse_qs(seen[0].content.decode())["code_verifier"][0]
    assert auth.code_challenge_s256(verifier) == challenge
    p = cfg.dropbox_secrets_file
    assert stat.S_IMODE(p.stat().st_mode) == 0o600
    assert secrets_file_provider(p)().refresh_token == FAKE_REFRESH


def test_app_key_from_env_skips_prompt(cfg):
    prompts = []
    with token_endpoint() as c:
        rc = auth.run_auth(cfg, input_fn=lambda p: prompts.append(p) or FAKE_CODE,
                           out=io.StringIO(), env={auth.APP_KEY_ENV: FAKE_KEY}, client=c)
    assert rc == 0 and prompts == ["Authorization code: "]


def test_existing_credentials_kept_unless_force(cfg):
    auth.write_secrets(cfg.dropbox_secrets_file, FAKE_KEY, "OLD-FAKE")
    out = io.StringIO()

    def no_input(prompt):
        raise AssertionError("must not prompt")

    assert auth.run_auth(cfg, input_fn=no_input, out=out, env={}) == 0
    assert "already exist" in out.getvalue() and "OLD-FAKE" not in out.getvalue()
    assert secrets_file_provider(cfg.dropbox_secrets_file)().refresh_token == "OLD-FAKE"
    with token_endpoint() as c:
        rc = auth.run_auth(cfg, force=True, input_fn=lambda p: FAKE_CODE, out=io.StringIO(),
                           env={auth.APP_KEY_ENV: FAKE_KEY}, client=c)
    assert rc == 0
    assert secrets_file_provider(cfg.dropbox_secrets_file)().refresh_token == FAKE_REFRESH


def test_missing_scope_writes_nothing(cfg, capsys):
    body = {"refresh_token": FAKE_REFRESH, "account_id": "a", "scope": "files.metadata.read"}
    with token_endpoint(200, body) as c:
        rc = auth.run_auth(cfg, input_fn=lambda p: FAKE_CODE, out=io.StringIO(),
                           env={auth.APP_KEY_ENV: FAKE_KEY}, client=c)
    assert rc == 1 and "files.content.read" in capsys.readouterr().err
    assert not cfg.dropbox_secrets_file.exists()


def test_rejected_code_writes_nothing(cfg):
    with token_endpoint(400, {"error": "invalid_grant"}) as c:
        rc = auth.run_auth(cfg, input_fn=lambda p: FAKE_CODE, out=io.StringIO(),
                           env={auth.APP_KEY_ENV: FAKE_KEY}, client=c)
    assert rc == 1 and not cfg.dropbox_secrets_file.exists()


def test_eof_aborts_cleanly(cfg):
    def eof(prompt):
        raise EOFError

    assert auth.run_auth(cfg, input_fn=eof, out=io.StringIO(),
                         env={auth.APP_KEY_ENV: FAKE_KEY}) == 2
    assert not cfg.dropbox_secrets_file.exists()


def test_dry_run_writes_nothing_and_makes_no_request(cfg, monkeypatch):
    def no_network(*a, **k):
        raise AssertionError("dry run must not touch the network")

    monkeypatch.setattr(httpx.Client, "send", no_network)
    out = io.StringIO()
    rc = auth.run_auth(cfg, dry_run=True, input_fn=lambda p: pytest.fail("prompted"),
                       out=out, env={})
    assert rc == 0
    text = out.getvalue()
    for needle in ("Full Dropbox", "files.metadata.read", "files.content.read",
                   "files.content.write", "Submit", "Allow public clients", "Redirect URIs",
                   "/Supernote, /Inkloop", "code_challenge_method=S256",
                   "token_access_type=offline", "no client_secret"):
        assert needle in text, needle
    assert not cfg.dropbox_secrets_file.parent.exists()


def test_secrets_file_override_leaves_default_untouched(cfg, tmp_path):
    other = tmp_path / "cfg" / "inkloop" / "dropbox-cloud.secrets"
    with token_endpoint() as c:
        rc = auth.run_auth(cfg, input_fn=lambda p: FAKE_CODE, out=io.StringIO(),
                           env={auth.APP_KEY_ENV: FAKE_KEY}, client=c, secrets_file=other)
    assert rc == 0 and not cfg.dropbox_secrets_file.exists()
    assert stat.S_IMODE(other.stat().st_mode) == 0o600
    assert secrets_file_provider(other)().refresh_token == FAKE_REFRESH


def test_secrets_file_override_with_force_does_not_modify_existing_default(cfg, tmp_path):
    auth.write_secrets(cfg.dropbox_secrets_file, "boxappkey1", "BOX-FAKE")
    before = cfg.dropbox_secrets_file.read_bytes()
    mtime = cfg.dropbox_secrets_file.stat().st_mtime_ns
    other = tmp_path / "elsewhere" / "dropbox-cloud.secrets"
    with token_endpoint() as c:
        rc = auth.run_auth(cfg, force=True, input_fn=lambda p: FAKE_CODE, out=io.StringIO(),
                           env={}, client=c, secrets_file=other, app_key="cloudappkey2")
    assert rc == 0
    assert cfg.dropbox_secrets_file.read_bytes() == before
    assert cfg.dropbox_secrets_file.stat().st_mtime_ns == mtime
    creds = secrets_file_provider(other)()
    assert creds.app_key == "cloudappkey2" and creds.refresh_token == FAKE_REFRESH


def test_app_key_flag_wins_over_env_and_config(tmp_path):
    cfg = Config(home=tmp_path / "home", dropbox_app_key="configkey1",
                 dropbox_secrets_file=tmp_path / "c" / "dropbox.secrets")
    seen, out = [], io.StringIO()
    with token_endpoint(seen=seen) as c:
        rc = auth.run_auth(cfg, input_fn=lambda p: FAKE_CODE, out=out,
                           env={auth.APP_KEY_ENV: "envkey123"}, client=c,
                           secrets_file=tmp_path / "c" / "cloud.secrets", app_key="flagkey99")
    assert rc == 0
    url = next(w for w in out.getvalue().split() if w.startswith("https://www.dropbox.com/oauth2/"))
    assert parse_qs(urlparse(url).query)["client_id"] == ["flagkey99"]
    assert parse_qs(seen[0].content.decode())["client_id"] == ["flagkey99"]
    assert "from --app-key" in out.getvalue()


def test_dry_run_reports_secrets_path_and_key_source(cfg, tmp_path):
    other = tmp_path / "x" / "cloud.secrets"
    out = io.StringIO()
    assert auth.run_auth(cfg, dry_run=True, out=out, env={auth.APP_KEY_ENV: FAKE_KEY},
                         secrets_file=other, app_key="flagkey99") == 0
    text = out.getvalue()
    assert f"Secrets path: {other} (from --secrets-file)" in text
    assert "flagkey99 (from --app-key)" in text and "client_id=flagkey99" in text
    assert not other.parent.exists() and not cfg.dropbox_secrets_file.parent.exists()
    out = io.StringIO()
    auth.run_auth(cfg, dry_run=True, out=out, env={auth.APP_KEY_ENV: FAKE_KEY})
    assert f"Secrets path: {cfg.dropbox_secrets_file} (from config dropbox_secrets_file" \
        in out.getvalue()
    assert "(from env INKLOOP_DROPBOX_APP_KEY)" in out.getvalue()


def test_cli_auth_secrets_file_and_app_key_flags(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("INKLOOP_CONFIG", str(tmp_path / "none.toml"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    other = tmp_path / "o" / "cloud.secrets"
    assert main(["auth", "--dry-run", "--app-key", "flagkey99",
                 "--secrets-file", str(other)]) == 0
    out = capsys.readouterr().out
    assert "client_id=flagkey99" in out and f"Secrets path: {other}" in out
    assert not (tmp_path / "xdg").exists() and not other.parent.exists()


def test_cli_auth_dry_run(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("INKLOOP_CONFIG", str(tmp_path / "none.toml"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    monkeypatch.setenv(auth.APP_KEY_ENV, FAKE_KEY)
    assert main(["auth", "--dry-run"]) == 0
    out = capsys.readouterr().out
    assert f"client_id={FAKE_KEY}" in out and "from env INKLOOP_DROPBOX_APP_KEY" in out
    assert not (tmp_path / "xdg").exists()
