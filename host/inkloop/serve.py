"""``inkloop serve``: a tiny HTTP front for the render Container (inkloop-render).

Bytes in, bytes out. No Dropbox, no secrets, no network calls of its own::

    GET  /healthz   -> {"ok": true, "version": ..., "tools": {...}}
    POST /typeset   JSON {markdown, title?, doc_id?, revision?, date?}
                    -> application/pdf   (460.8 x 614.4 pt Manta page)
                       headers X-Inkloop-Doc-Id, X-Inkloop-Pages, X-Inkloop-Pdf-Name
    POST /render    multipart/form-data: pdf (file), mark (file), source.md (file, optional),
                    meta (JSON text, optional: pdf_name, verdict, note, request_path,
                    dropbox_pdf_path, dropbox_outbox_root, mark_sha256)
                    -> application/x-tar of the review dir (manifest.json, summary.md,
                       annotated.pdf, crops/, pages/, ...), header X-Inkloop-Review-Id
                    -> 200 application/json {"status": "no_marks", "reason": ...} for an empty mark

Typesetting and rendering are the same functions ``inkloop push`` / ``inkloop
render`` use (``typeset.typeset`` and ``outbox.build_review``); this module only
adapts HTTP. One job runs at a time (the Container has ~1 GiB).
"""

from __future__ import annotations

import datetime as dt
import io
import json
import logging
import re
import shutil
import tarfile
import tempfile
import threading
from email import policy
from email.parser import BytesParser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import __version__
from .config import Config

log = logging.getLogger("inkloop.serve")

MAX_TYPESET_BYTES = 1 * 1024 * 1024  # JSON envelope around <= 512 KB markdown
MAX_RENDER_BYTES = 64 * 1024 * 1024
_SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.pdf$")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_WORK = threading.Semaphore(1)


class BadRequest(ValueError):
    def __init__(self, message: str, status: HTTPStatus = HTTPStatus.BAD_REQUEST):
        super().__init__(message)
        self.status = status


# ------------------------------------------------------------------ helpers


def _service_config(home: Path) -> Config:
    """Defaults only: never reads ~/.config/inkloop (no secrets in the Container)."""
    return Config(home=home)


def parse_multipart(content_type: str, body: bytes) -> dict[str, tuple[str | None, bytes]]:
    """Return {field name: (filename, bytes)} for a multipart/form-data body."""
    if not content_type.lower().startswith("multipart/form-data"):
        raise BadRequest("expected multipart/form-data")
    head = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("latin-1")
    msg = BytesParser(policy=policy.HTTP).parsebytes(head + body)
    if not msg.is_multipart():
        raise BadRequest("malformed multipart body")
    fields: dict[str, tuple[str | None, bytes]] = {}
    for part in msg.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if not name:
            continue
        payload = part.get_payload(decode=True)
        fields[str(name)] = (part.get_filename(), payload if payload is not None else b"")
    return fields


def tar_dir(root: Path) -> bytes:
    """USTAR tar of ``root``'s files with relative names (deterministic order)."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=tarfile.USTAR_FORMAT) as tar:
        for p in sorted(root.rglob("*")):
            if p.is_file():
                info = tar.gettarinfo(str(p), arcname=p.relative_to(root).as_posix())
                info.uid = info.gid = 0
                info.uname = info.gname = ""
                info.mode = 0o644
                with open(p, "rb") as fh:
                    tar.addfile(info, fh)
    return buf.getvalue()


def _pdf_name(meta: dict, filename: str | None) -> str:
    for cand in (meta.get("pdf_name"), filename):
        if isinstance(cand, str):
            base = cand.replace("\\", "/").rsplit("/", 1)[-1]
            if _SAFE_NAME.match(base):
                return base
    return "plan.pdf"


# --------------------------------------------------------------- operations


def do_typeset(req: dict) -> tuple[bytes, dict[str, str]]:
    from .typeset import DOC_ID_RE, TypesetError, default_pdf_name, typeset

    markdown = req.get("markdown")
    if not isinstance(markdown, str) or not markdown.strip():
        raise BadRequest("markdown must be a non-empty string")
    title = req.get("title")
    if title is not None and (not isinstance(title, str) or len(title) > 200):
        raise BadRequest("title must be a string (<= 200 chars)")
    doc_id = req.get("doc_id")
    if doc_id is not None and (not isinstance(doc_id, str) or not DOC_ID_RE.match(doc_id)):
        raise BadRequest("doc_id must be 6 lowercase hex chars")
    revision = req.get("revision", 1)
    if not isinstance(revision, int) or isinstance(revision, bool) or not 1 <= revision <= 999:
        raise BadRequest("revision must be an integer 1..999")
    now = dt.datetime.now(dt.timezone.utc)
    date = req.get("date")
    if date is not None:
        if not isinstance(date, str) or not _DATE.match(date):
            raise BadRequest("date must be YYYY-MM-DD")
        now = dt.datetime.fromisoformat(date).replace(hour=12, tzinfo=dt.timezone.utc)

    with tempfile.TemporaryDirectory(prefix="inkloop-serve-") as tmp:
        tmpd = Path(tmp)
        md = tmpd / "plan.md"
        md.write_text(markdown, encoding="utf-8")
        out = tmpd / "out.pdf"
        try:
            res = typeset(md, _service_config(tmpd / "home"), out=out, title=title or None,
                          doc_id=doc_id, revision=revision, now=now)
        except TypesetError as exc:
            raise BadRequest(f"typeset failed: {exc}", HTTPStatus.UNPROCESSABLE_ENTITY) from exc
        data = out.read_bytes()
    headers = {
        "X-Inkloop-Doc-Id": res.doc_id,
        "X-Inkloop-Pages": str(res.page_count),
        "X-Inkloop-Pdf-Name": default_pdf_name(res.title, res.doc_id, now.date(), res.revision),
    }
    return data, headers


def do_render(fields: dict[str, tuple[str | None, bytes]]) -> tuple[str, bytes, dict[str, str]]:
    """Returns (content_type, body, headers)."""
    from .markrender import MarkParseError
    from .outbox import VERDICTS, build_review

    if "pdf" not in fields or not fields["pdf"][1]:
        raise BadRequest("missing file field 'pdf'")
    if "mark" not in fields:
        raise BadRequest("missing file field 'mark'")
    meta: dict = {}
    if "meta" in fields and fields["meta"][1].strip():
        try:
            meta = json.loads(fields["meta"][1].decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise BadRequest("meta must be JSON") from exc
        if not isinstance(meta, dict):
            raise BadRequest("meta must be a JSON object")
    verdict = meta.get("verdict")
    if verdict is not None and verdict not in VERDICTS:
        raise BadRequest(f"verdict must be one of {VERDICTS}")

    def opt_str(key: str, limit: int = 1024) -> str | None:
        v = meta.get(key)
        if v is None:
            return None
        if not isinstance(v, str) or len(v) > limit:
            raise BadRequest(f"meta.{key} must be a string (<= {limit} chars)")
        return v

    pdf_name = _pdf_name(meta, fields["pdf"][0])
    with tempfile.TemporaryDirectory(prefix="inkloop-serve-") as tmp:
        tmpd = Path(tmp)
        pdf = tmpd / pdf_name
        pdf.write_bytes(fields["pdf"][1])
        mark = tmpd / (pdf_name + ".mark")
        mark.write_bytes(fields["mark"][1])
        source = None
        if "source.md" in fields and fields["source.md"][1]:
            source = tmpd / "source.md"
            source.write_bytes(fields["source.md"][1])
        try:
            outcome = build_review(
                pdf, mark, review_dir=tmpd / "review", source_md=source, verdict=verdict,
                note=opt_str("note", 4000), request_path=opt_str("request_path"),
                dropbox_pdf_path=opt_str("dropbox_pdf_path"),
                dropbox_outbox_root=opt_str("dropbox_outbox_root"),
                mark_sha256=opt_str("mark_sha256", 64),
            )
        except MarkParseError as exc:
            raise BadRequest(f"cannot parse mark: {exc}", HTTPStatus.UNPROCESSABLE_ENTITY) from exc
        if outcome.status == "no_marks":
            body = json.dumps({"status": "no_marks", "reason": outcome.reason}).encode()
            return "application/json", body, {}
        data = tar_dir(outcome.review_dir)
    return "application/x-tar", data, {"X-Inkloop-Review-Id": outcome.review_id or ""}


# ------------------------------------------------------------------- server


class Handler(BaseHTTPRequestHandler):
    server_version = f"inkloop-serve/{__version__}"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # route through logging; never log bodies
        log.info("%s %s", self.address_string(), fmt % args)

    def _send(self, status: int, ctype: str, body: bytes, headers: dict[str, str] | None = None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status: int, obj: dict):
        self._send(status, "application/json", json.dumps(obj).encode())

    def _body(self, limit: int) -> bytes:
        if self.headers.get("Transfer-Encoding", "").lower() == "chunked":
            raise BadRequest("chunked bodies are not supported; send Content-Length",
                             HTTPStatus.LENGTH_REQUIRED)
        try:
            n = int(self.headers.get("Content-Length") or "0")
        except ValueError as exc:
            raise BadRequest("bad Content-Length") from exc
        if n > limit:
            raise BadRequest(f"body exceeds {limit} bytes", HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
        return self.rfile.read(n) if n > 0 else b""

    def do_GET(self):
        if self.path.split("?", 1)[0] == "/healthz":
            self._json(200, {"ok": True, "version": __version__,
                             "tools": {t: bool(shutil.which(t)) for t in ("pandoc", "typst")}})
        else:
            self._json(404, {"error": "not_found"})

    def do_POST(self):
        route = self.path.split("?", 1)[0]
        try:
            if route == "/typeset":
                raw = self._body(MAX_TYPESET_BYTES)
                try:
                    req = json.loads(raw.decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                    raise BadRequest("body must be JSON") from exc
                if not isinstance(req, dict):
                    raise BadRequest("body must be a JSON object")
                with _WORK:
                    pdf, headers = do_typeset(req)
                self._send(200, "application/pdf", pdf, headers)
            elif route == "/render":
                raw = self._body(MAX_RENDER_BYTES)
                fields = parse_multipart(self.headers.get("Content-Type", ""), raw)
                with _WORK:
                    ctype, body, headers = do_render(fields)
                self._send(200, ctype, body, headers)
            else:
                self._json(404, {"error": "not_found"})
        except BadRequest as exc:
            self._json(int(exc.status), {"error": "bad_request", "message": str(exc)})
        except Exception:  # noqa: BLE001 - never leak tracebacks over HTTP
            log.exception("request failed: %s", route)
            self._json(500, {"error": "internal"})


def make_server(host: str = "127.0.0.1", port: int = 8080) -> ThreadingHTTPServer:
    return ThreadingHTTPServer((host, port), Handler)


def serve(host: str = "127.0.0.1", port: int = 8080) -> None:
    srv = make_server(host, port)
    log.warning("inkloop serve listening on http://%s:%d", host, srv.server_address[1])
    try:
        srv.serve_forever()
    finally:
        srv.server_close()
