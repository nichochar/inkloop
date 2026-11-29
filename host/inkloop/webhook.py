"""HMAC-signed webhook delivery of a review bundle. The URL is optional (outbox-only mode).

Request::

    POST <webhook_url>
    Content-Type: application/json
    Idempotency-Key: <review_id>
    X-Inkloop-Review-Id: <review_id>
    X-Inkloop-Event: review.submitted | review.draft
    X-Inkloop-Signature: sha256=<hex HMAC-SHA256 of the raw body>

    {...manifest.json fields...,
     "summary_markdown": <summary.md if present, else marks.md>,
     "bundle": {"version": 1, "idempotency_key": <review_id>, "summary_file": ...,
                "review_dir": <absolute local path>, "files": [{path, local_path, bytes,
                sha256, content_type}, ...]}}

Binaries (annotated PDF, page PNGs, crops) are *not* inlined; the bundle lists
their paths in the outbox (``manifest.artifacts`` also carries their Dropbox
paths/URLs when the outbox is uploaded). The body is a deterministic function of
the review dir, so every retry, and every later re-delivery of the same review,
sends the same bytes, the same signature and the same ``Idempotency-Key``.

Configuration (env wins over config file):

* URL: ``INKLOOP_WEBHOOK_URL`` env, else config ``webhook_url`` (applied in
  :func:`inkloop.config.load_config`). No URL means no POST and no error.
* Secret: ``INKLOOP_WEBHOOK_SECRET`` env, else the 0600 file at config
  ``webhook_secret_file``. The env value is never written to disk, logged, or
  shown in any ``repr``.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import mimetypes
import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Mapping

import httpx

from . import __version__

SIGNATURE_HEADER = "X-Inkloop-Signature"
IDEMPOTENCY_HEADER = "Idempotency-Key"
REVIEW_ID_HEADER = "X-Inkloop-Review-Id"
EVENT_HEADER = "X-Inkloop-Event"
URL_ENV = "INKLOOP_WEBHOOK_URL"
SECRET_ENV = "INKLOOP_WEBHOOK_SECRET"
BUNDLE_VERSION = 1

# Files never listed in the bundle: delivery markers are written *after* a POST
# and would make the body differ between deliveries; temp files are noise.
_SKIP_PREFIXES = ("delivery.", ".tmp-")


def canonical_body(payload: dict) -> bytes:
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def sign(body: bytes, secret: bytes | str) -> str:
    key = secret.encode() if isinstance(secret, str) else secret
    return "sha256=" + hmac.new(key, body, hashlib.sha256).hexdigest()


def verify(body: bytes, secret: bytes | str, header: str) -> bool:
    return hmac.compare_digest(sign(body, secret), header or "")


def read_secret(path: Path | None, env: Mapping[str, str] | None = None) -> bytes | None:
    """Return the HMAC secret: ``INKLOOP_WEBHOOK_SECRET`` if set, else the 0600 file.

    A secret file readable/writable by group or other is refused, even when the env
    var would win, so a misconfigured file is always noticed.
    """
    env = os.environ if env is None else env
    file_secret = None
    if path is not None:
        p = Path(path).expanduser()
        if p.is_file():
            if p.stat().st_mode & 0o077:
                raise PermissionError(f"refusing to read webhook secret {p}: chmod 600 it")
            file_secret = p.read_bytes().strip() or None
    env_secret = (env.get(SECRET_ENV) or "").strip()
    if env_secret:
        return env_secret.encode()
    return file_secret


@dataclass(frozen=True)
class WebhookSettings:
    url: str | None
    secret: bytes | None = field(default=None, repr=False)
    secret_source: str | None = None  # "env" | "file" | None

    def __repr__(self) -> str:  # never leak the secret
        return (f"WebhookSettings(url={self.url!r}, secret="
                f"{'<redacted>' if self.secret else None}, secret_source={self.secret_source!r})")


def resolve_settings(cfg, env: Mapping[str, str] | None = None) -> WebhookSettings:
    """URL and secret from env (preferred) and config. ``cfg.webhook_url`` already has
    the env override applied by ``load_config``; it is re-applied here for callers
    that build a ``Config`` by hand."""
    env = os.environ if env is None else env
    url = (env.get(URL_ENV) or "").strip() or getattr(cfg, "webhook_url", None) or None
    secret = read_secret(getattr(cfg, "webhook_secret_file", None), env)
    source = None
    if secret is not None:
        source = "env" if (env.get(SECRET_ENV) or "").strip() else "file"
    return WebhookSettings(url, secret, source)


# ----------------------------------------------------------------- bundle


def _sha256(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def summary_file(review_dir: Path) -> Path | None:
    for name in ("summary.md", "marks.md"):
        p = Path(review_dir) / name
        if p.is_file():
            return p
    return None


def build_bundle(review_dir: Path) -> dict:
    """The webhook payload for a review dir: manifest + summary + artifact paths."""
    review_dir = Path(review_dir).resolve()
    payload = json.loads((review_dir / "manifest.json").read_text(encoding="utf-8"))
    review_id = payload.get("review_id")
    if not review_id:
        raise ValueError(f"{review_dir}/manifest.json has no review_id")
    summ = summary_file(review_dir)
    if summ is not None:
        payload["summary_markdown"] = summ.read_text(encoding="utf-8")
    files = []
    for p in sorted(review_dir.rglob("*")):
        rel = p.relative_to(review_dir)
        if not p.is_file() or any(part.startswith(_SKIP_PREFIXES) for part in rel.parts):
            continue
        files.append({
            "path": rel.as_posix(),
            "local_path": str(p),
            "bytes": p.stat().st_size,
            "sha256": _sha256(p),
            "content_type": mimetypes.guess_type(p.name)[0] or "application/octet-stream",
        })
    payload["bundle"] = {
        "version": BUNDLE_VERSION,
        "idempotency_key": review_id,
        "review_dir": str(review_dir),
        "summary_file": summ.name if summ else None,
        "files": files,
    }
    return payload


# --------------------------------------------------------------- delivery


@dataclass
class DeliveryResult:
    ok: bool
    attempts: int
    status_code: int | None = None
    error: str | None = None
    idempotency_key: str | None = None


def build_request(payload: dict, secret: bytes | None = None,
                  idempotency_key: str | None = None) -> tuple[bytes, dict[str, str]]:
    """Raw body and headers. Pure function: identical inputs give identical bytes."""
    body = canonical_body(payload)
    headers = {"Content-Type": "application/json",
               "User-Agent": f"inkloop-host/{__version__}"}
    key = idempotency_key or payload.get("review_id")
    if key:
        headers[IDEMPOTENCY_HEADER] = str(key)
        headers[REVIEW_ID_HEADER] = str(key)
    if payload.get("event"):
        headers[EVENT_HEADER] = str(payload["event"])
    if secret:
        headers[SIGNATURE_HEADER] = sign(body, secret)
    return body, headers


def post(url: str, payload: dict, secret: bytes | None = None, *, max_attempts: int = 5,
         base_delay: float = 2.0, max_delay: float = 300.0, timeout: float = 20.0,
         client: httpx.Client | None = None, idempotency_key: str | None = None,
         sleep: Callable[[float], None] = time.sleep) -> DeliveryResult:
    """POST with exponential backoff. The body and headers are built once, so each
    retry re-sends the same bytes with the same ``Idempotency-Key``. 4xx other than
    408/429 is permanent. The long (24 h) retry horizon belongs to the watcher, which
    re-calls this for reviews whose status is still pending."""
    body, headers = build_request(payload, secret, idempotency_key)
    key = headers.get(IDEMPOTENCY_HEADER)
    own = client is None
    client = client or httpx.Client(timeout=timeout)
    last_err, last_code, attempt = None, None, 0
    try:
        for attempt in range(1, max_attempts + 1):
            try:
                r = client.post(url, content=body, headers=headers)
                last_code = r.status_code
                if 200 <= r.status_code < 300:
                    return DeliveryResult(True, attempt, r.status_code, None, key)
                last_err = f"HTTP {r.status_code}"
                if 400 <= r.status_code < 500 and r.status_code not in (408, 429):
                    break  # permanent client error; don't hammer
            except httpx.HTTPError as exc:
                last_err = f"{type(exc).__name__}: {exc}"
            if attempt < max_attempts:
                sleep(min(max_delay, base_delay * 2 ** (attempt - 1)))
        return DeliveryResult(False, attempt, last_code, last_err, key)
    finally:
        if own:
            client.close()


def deliver_review(review_dir: Path, url: str | None, secret: bytes | None,
                   **kw) -> DeliveryResult | None:
    """POST the review bundle for a review dir. Writes ``delivery.ok`` or ``delivery.failed``.

    ``url`` empty/None means outbox-only: nothing is sent and ``None`` is returned.
    """
    if not url:
        return None
    review_dir = Path(review_dir)
    payload = build_bundle(review_dir)
    res = post(url, payload, secret, **kw)
    marker = review_dir / ("delivery.ok" if res.ok else "delivery.failed")
    marker.write_text(json.dumps({"ok": res.ok, "attempts": res.attempts,
                                  "status_code": res.status_code, "error": res.error,
                                  "idempotency_key": res.idempotency_key,
                                  "at": time.time()}) + "\n")
    if res.ok:
        (review_dir / "delivery.failed").unlink(missing_ok=True)
    return res


def deliver_configured(review_dir: Path, cfg, env: Mapping[str, str] | None = None,
                       **kw) -> DeliveryResult | None:
    """``deliver_review`` with URL/secret resolved from config + env."""
    s = resolve_settings(cfg, env)
    return deliver_review(review_dir, s.url, s.secret, **kw)
