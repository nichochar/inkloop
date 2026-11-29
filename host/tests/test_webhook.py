"""Webhook bundle delivery against a real local HTTP listener (127.0.0.1, ephemeral port)."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx
import pytest

from inkloop import webhook
from inkloop.cli import main
from inkloop.config import Config, load_config

SECRET = b"test-only-secret-not-real"
REVIEW_ID = "2026-11-28T101500Z--abc123--r1"


class Receiver:
    """Records every request; replies with the next scripted status (last one repeats)."""

    def __init__(self, statuses=(200,)):
        self.statuses = list(statuses)
        self.requests: list[dict] = []
        recv = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                n = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(n)
                recv.requests.append({"path": self.path, "headers": dict(self.headers),
                                      "body": body})
                idx = min(len(recv.requests) - 1, len(recv.statuses) - 1)
                code = recv.statuses[idx]
                self.send_response(code)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"{}")

            def log_message(self, *a):  # keep pytest output quiet
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/hook"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def header(self, i, name):
        h = {k.lower(): v for k, v in self.requests[i]["headers"].items()}
        return h.get(name.lower())


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for k in ("INKLOOP_WEBHOOK_URL", "INKLOOP_WEBHOOK_SECRET", "HTTP_PROXY", "HTTPS_PROXY",
              "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        monkeypatch.delenv(k, raising=False)


@pytest.fixture
def receiver_factory():
    started = []

    def make(statuses=(200,)):
        r = Receiver(statuses)
        r.thread.start()
        started.append(r)
        return r

    yield make
    for r in started:
        r.server.shutdown()
        r.server.server_close()


@pytest.fixture
def review_dir(tmp_path):
    d = tmp_path / "outbox" / "abc123" / REVIEW_ID
    (d / "pages").mkdir(parents=True)
    (d / "crops").mkdir()
    manifest = {
        "schema": "inkloop.review.v1", "event": "review.submitted", "review_id": REVIEW_ID,
        "doc": {"id": "abc123", "title": "Fixture", "revision": 1}, "verdict": "revise",
        "marks": [{"page": 1, "index": 1, "kind": "strike"}],
        "summary_markdown": "# from manifest\n",
        "artifacts": {"annotated_pdf": {"path": "annotated.pdf", "dropbox_path": None,
                                        "url": None}},
    }
    (d / "manifest.json").write_text(json.dumps(manifest))
    (d / "marks.md").write_text("# marks summary\n")
    (d / "annotated.pdf").write_bytes(b"%PDF-1.7 fake\n")
    (d / "pages" / "p001.png").write_bytes(b"\x89PNG fake")
    (d / "crops" / "p001-r01.png").write_bytes(b"\x89PNG crop")
    return d


def fast(**kw):
    return {"sleep": lambda s: None, "base_delay": 0.01, **kw}


# --------------------------------------------------------------------- bundle


def test_bundle_has_manifest_summary_and_artifact_paths(review_dir):
    b = webhook.build_bundle(review_dir)
    assert b["review_id"] == REVIEW_ID and b["verdict"] == "revise" and b["marks"]
    assert b["summary_markdown"] == "# marks summary\n"  # marks.md beats the manifest copy
    assert b["bundle"]["summary_file"] == "marks.md"
    assert b["bundle"]["idempotency_key"] == REVIEW_ID
    paths = {f["path"]: f for f in b["bundle"]["files"]}
    assert {"annotated.pdf", "pages/p001.png", "crops/p001-r01.png", "manifest.json",
            "marks.md"} <= set(paths)
    pdf = paths["annotated.pdf"]
    assert pdf["content_type"] == "application/pdf" and pdf["bytes"] == 14
    assert pdf["local_path"] == str((review_dir / "annotated.pdf").resolve())
    # binaries are referenced, never inlined
    assert "PNG fake" not in json.dumps(b) and "%PDF" not in json.dumps(b)


def test_bundle_prefers_summary_md_and_ignores_delivery_markers(review_dir):
    (review_dir / "summary.md").write_text("# rich summary\n")
    before = webhook.canonical_body(webhook.build_bundle(review_dir))
    (review_dir / "delivery.failed").write_text("{}")
    b = webhook.build_bundle(review_dir)
    assert b["summary_markdown"] == "# rich summary\n"
    assert b["bundle"]["summary_file"] == "summary.md"
    assert not any(f["path"].startswith("delivery.") for f in b["bundle"]["files"])
    assert webhook.canonical_body(b) == before  # deterministic across re-deliveries


# ------------------------------------------------------------- real listener


def test_signed_post_verifies_and_carries_idempotency_key(review_dir, receiver_factory):
    rx = receiver_factory([200])
    res = webhook.deliver_review(review_dir, rx.url, SECRET, **fast())
    assert res.ok and res.attempts == 1 and res.status_code == 200
    assert len(rx.requests) == 1
    req = rx.requests[0]
    assert req["path"] == "/hook"
    sig = rx.header(0, "X-Inkloop-Signature")
    assert sig.startswith("sha256=")
    assert webhook.verify(req["body"], SECRET, sig)  # HMAC over the raw received bytes
    assert not webhook.verify(req["body"], b"wrong", sig)
    assert rx.header(0, "Idempotency-Key") == REVIEW_ID
    assert rx.header(0, "X-Inkloop-Event") == "review.submitted"
    payload = json.loads(req["body"])
    assert payload["review_id"] == REVIEW_ID and payload["bundle"]["idempotency_key"] == REVIEW_ID
    assert payload["summary_markdown"] == "# marks summary\n"
    ok = json.loads((review_dir / "delivery.ok").read_text())
    assert ok["ok"] and ok["idempotency_key"] == REVIEW_ID
    assert SECRET.decode() not in (review_dir / "delivery.ok").read_text()


def test_500_is_retried_with_same_key_and_body(review_dir, receiver_factory):
    rx = receiver_factory([500, 503, 200])
    delays = []
    res = webhook.deliver_review(review_dir, rx.url, SECRET, sleep=delays.append,
                                 base_delay=1.0, max_attempts=5)
    assert res.ok and res.attempts == 3
    assert delays == [1.0, 2.0]  # exponential backoff
    assert len(rx.requests) == 3
    assert {rx.header(i, "Idempotency-Key") for i in range(3)} == {REVIEW_ID}
    assert len({r["body"] for r in rx.requests}) == 1
    assert len({rx.header(i, "X-Inkloop-Signature") for i in range(3)}) == 1


def test_redelivery_after_failure_reuses_key_and_body(review_dir, receiver_factory):
    rx = receiver_factory([500])
    res = webhook.deliver_review(review_dir, rx.url, SECRET, **fast(max_attempts=2))
    assert not res.ok and res.attempts == 2 and res.status_code == 500
    assert (review_dir / "delivery.failed").exists()
    rx.statuses = [200]
    res2 = webhook.deliver_review(review_dir, rx.url, SECRET, **fast())
    assert res2.ok
    assert not (review_dir / "delivery.failed").exists()
    assert len({r["body"] for r in rx.requests}) == 1  # markers don't leak into the body
    assert {rx.header(i, "Idempotency-Key") for i in range(3)} == {REVIEW_ID}


def test_400_is_not_retried(review_dir, receiver_factory):
    rx = receiver_factory([400])
    res = webhook.deliver_review(review_dir, rx.url, SECRET, **fast())
    assert not res.ok and res.attempts == 1 and res.status_code == 400
    assert len(rx.requests) == 1
    assert json.loads((review_dir / "delivery.failed").read_text())["status_code"] == 400


@pytest.mark.parametrize("code", [408, 429])
def test_408_429_are_retried(review_dir, receiver_factory, code):
    rx = receiver_factory([code, 200])
    res = webhook.deliver_review(review_dir, rx.url, SECRET, **fast())
    assert res.ok and res.attempts == 2


def test_connection_refused_is_retried_then_fails(review_dir, receiver_factory):
    rx = receiver_factory()
    url = rx.url
    rx.server.shutdown()
    rx.server.server_close()
    res = webhook.deliver_review(review_dir, url, SECRET, **fast(max_attempts=3, timeout=2))
    assert not res.ok and res.attempts == 3 and res.status_code is None
    assert "ConnectError" in res.error


def test_unsigned_when_no_secret(review_dir, receiver_factory):
    rx = receiver_factory([200])
    assert webhook.deliver_review(review_dir, rx.url, None, **fast()).ok
    assert rx.header(0, "X-Inkloop-Signature") is None
    assert rx.header(0, "Idempotency-Key") == REVIEW_ID


def test_missing_url_is_noop(review_dir):
    assert webhook.deliver_review(review_dir, None, SECRET) is None
    assert webhook.deliver_review(review_dir, "", SECRET) is None
    assert not list(review_dir.glob("delivery.*"))
    assert webhook.deliver_configured(review_dir, Config(webhook_url=None), env={}) is None


# ------------------------------------------------------------ config + env


def test_secret_and_url_from_env(review_dir, receiver_factory, tmp_path, monkeypatch):
    rx = receiver_factory([200])
    env_secret = "env-only-secret-xyz"
    secret_file = tmp_path / "webhook.secret"
    secret_file.write_text("file-secret")
    secret_file.chmod(0o600)
    monkeypatch.setenv("INKLOOP_WEBHOOK_URL", rx.url)
    monkeypatch.setenv("INKLOOP_WEBHOOK_SECRET", env_secret)
    monkeypatch.setenv("INKLOOP_CONFIG", str(tmp_path / "none.toml"))
    cfg = load_config(webhook_secret_file=secret_file)
    assert cfg.webhook_url == rx.url  # env applied by load_config (the watcher's path)
    s = webhook.resolve_settings(cfg)
    assert s.secret == env_secret.encode() and s.secret_source == "env"
    assert env_secret not in repr(s) and env_secret not in repr(cfg)
    res = webhook.deliver_configured(review_dir, cfg, **fast())
    assert res.ok
    assert webhook.verify(rx.requests[0]["body"], env_secret, rx.header(0, "X-Inkloop-Signature"))
    for p in review_dir.rglob("*"):
        if p.is_file():
            assert env_secret.encode() not in p.read_bytes()


def test_env_url_overrides_toml(tmp_path, monkeypatch):
    p = tmp_path / "c.toml"
    p.write_text('webhook_url = "https://example.invalid/from-toml"\n')
    assert load_config(p).webhook_url == "https://example.invalid/from-toml"
    monkeypatch.setenv("INKLOOP_WEBHOOK_URL", "https://example.invalid/from-env")
    assert load_config(p).webhook_url == "https://example.invalid/from-env"
    # explicit keyword overrides (e.g. CLI flags) still win
    assert load_config(p, webhook_url="https://example.invalid/kw").webhook_url.endswith("/kw")


def test_secret_file_used_without_env_and_must_be_0600(tmp_path):
    f = tmp_path / "s"
    f.write_text("file-secret\n")
    f.chmod(0o600)
    s = webhook.resolve_settings(Config(webhook_url=None, webhook_secret_file=f), env={})
    assert s.secret == b"file-secret" and s.secret_source == "file"
    f.chmod(0o640)
    with pytest.raises(PermissionError):
        webhook.read_secret(f, env={})
    with pytest.raises(PermissionError):  # loose file is reported even if env would win
        webhook.read_secret(f, env={"INKLOOP_WEBHOOK_SECRET": "x"})


def test_mock_transport_request_shape(review_dir):
    seen = []

    def handler(req: httpx.Request):
        seen.append(req)
        return httpx.Response(200)

    with httpx.Client(transport=httpx.MockTransport(handler)) as c:
        res = webhook.deliver_review(review_dir, "https://hooks.example.invalid/x", SECRET,
                                     client=c, **fast())
    assert res.ok
    req = seen[0]
    assert req.method == "POST" and req.headers["content-type"] == "application/json"
    assert req.headers["idempotency-key"] == REVIEW_ID
    assert webhook.verify(req.content, SECRET, req.headers["x-inkloop-signature"])


def test_cli_deliver(review_dir, receiver_factory, tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("INKLOOP_CONFIG", str(tmp_path / "none.toml"))
    monkeypatch.setenv("INKLOOP_HOME", str(tmp_path / "home"))
    assert main(["deliver", str(review_dir)]) == 0
    assert "nothing sent" in capsys.readouterr().out
    rx = receiver_factory([200])
    monkeypatch.setenv("INKLOOP_WEBHOOK_URL", rx.url)
    monkeypatch.setenv("INKLOOP_WEBHOOK_SECRET", "cli-secret")
    assert main(["deliver", str(review_dir)]) == 0
    out = capsys.readouterr().out
    assert json.loads(out)["idempotency_key"] == REVIEW_ID and "cli-secret" not in out
    assert webhook.verify(rx.requests[0]["body"], "cli-secret", rx.header(0, "X-Inkloop-Signature"))
