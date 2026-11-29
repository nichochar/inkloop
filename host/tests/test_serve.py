"""``inkloop serve``: HTTP /typeset and /render (the render Container entrypoint).

Runs the real server on an ephemeral localhost port; no Docker, no network
beyond 127.0.0.1. The real-ink golden test reads the gitignored fixture in place
and skips cleanly when it is absent.
"""

from __future__ import annotations

import io
import json
import tarfile
import threading
import urllib.error
import urllib.request
import uuid
from pathlib import Path

import pymupdf
import pytest

from conftest import SAMPLE_MD, blank_mask, draw_rect, needs_tools, strike_through
from inkloop.serve import make_server, parse_multipart
from synthmark import write_mark
from test_render import EXPECTED_PAIRS

REAL_DIR = Path(__file__).parent / "fixtures" / "real"
REAL_MARK = REAL_DIR / "inkloop-sample-plan.pdf.mark"


@pytest.fixture(scope="module")
def server():
    srv = make_server("127.0.0.1", 0)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()
    srv.server_close()


def _post(url: str, body: bytes, ctype: str):
    req = urllib.request.Request(url, data=body, method="POST", headers={"Content-Type": ctype})
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            return r.status, dict(r.headers), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


def _post_json(url: str, obj: dict):
    return _post(url, json.dumps(obj).encode(), "application/json")


def _multipart(fields: dict[str, tuple[str | None, bytes]]) -> tuple[bytes, str]:
    boundary = "----inkloop" + uuid.uuid4().hex
    out = io.BytesIO()
    for name, (filename, data) in fields.items():
        out.write(f"--{boundary}\r\n".encode())
        disp = f'form-data; name="{name}"' + (f'; filename="{filename}"' if filename else "")
        out.write(f"Content-Disposition: {disp}\r\n".encode())
        out.write(b"Content-Type: application/octet-stream\r\n\r\n")
        out.write(data)
        out.write(b"\r\n")
    out.write(f"--{boundary}--\r\n".encode())
    return out.getvalue(), f"multipart/form-data; boundary={boundary}"


def _untar(data: bytes) -> dict[str, bytes]:
    with tarfile.open(fileobj=io.BytesIO(data)) as tar:
        return {m.name: tar.extractfile(m).read() for m in tar.getmembers() if m.isfile()}


# ------------------------------------------------------------------ basics


def test_healthz(server):
    with urllib.request.urlopen(f"{server}/healthz", timeout=10) as r:
        body = json.loads(r.read())
    assert body["ok"] is True and set(body["tools"]) == {"pandoc", "typst"}


def test_unknown_route_is_404(server):
    status, _, _ = _post_json(f"{server}/nope", {})
    assert status == 404


def test_multipart_parser_preserves_binary_bytes():
    blob = bytes(range(256)) * 64 + b"\r\n--not-a-boundary\r\n\r\n" + b"\x00\xff" * 100
    body, ctype = _multipart({"pdf": ("a.pdf", blob), "meta": (None, b'{"x": 1}')})
    fields = parse_multipart(ctype, body)
    assert fields["pdf"] == ("a.pdf", blob)
    assert json.loads(fields["meta"][1]) == {"x": 1}


# ----------------------------------------------------------------- typeset


@needs_tools
def test_typeset_sample_plan_is_manta_page(server):
    md = SAMPLE_MD.read_text(encoding="utf-8")
    status, headers, pdf = _post_json(f"{server}/typeset", {
        "markdown": md, "title": "Inkloop sample plan", "doc_id": "a1b2c3", "revision": 1,
        "date": "2026-11-29"})
    assert status == 200, pdf[:300]
    assert headers["Content-Type"] == "application/pdf"
    assert headers["X-Inkloop-Doc-Id"] == "a1b2c3"
    assert headers["X-Inkloop-Pdf-Name"] == "2026-11-29--inkloop-sample-plan--a1b2c3.pdf"
    with pymupdf.open(stream=pdf, filetype="pdf") as doc:
        assert doc.page_count == int(headers["X-Inkloop-Pages"]) >= 1
        for page in doc:
            assert page.rect.width == pytest.approx(460.8, abs=0.01)
            assert page.rect.height == pytest.approx(614.4, abs=0.01)
        assert doc.metadata["subject"] == "a1b2c3"
        assert "rev=1" in doc.metadata["keywords"]
        assert doc.metadata["title"] == "Inkloop sample plan"


@pytest.mark.parametrize("body,needle", [
    ({}, "markdown"),
    ({"markdown": "  "}, "markdown"),
    ({"markdown": "# x", "doc_id": "XYZ"}, "doc_id"),
    ({"markdown": "# x", "revision": 0}, "revision"),
    ({"markdown": "# x", "date": "tomorrow"}, "date"),
])
def test_typeset_rejects_bad_input(server, body, needle):
    status, _, raw = _post_json(f"{server}/typeset", body)
    assert status == 400 and needle in json.loads(raw)["message"]


def test_typeset_rejects_non_json(server):
    status, _, _ = _post(f"{server}/typeset", b"not json", "application/json")
    assert status == 400


# ------------------------------------------------------------------ render


@needs_tools
def test_render_synthetic_mark_returns_review_tar(server, native_pdf, small_md, tmp_path):
    m = blank_mask()
    strike_through(m, native_pdf, "every")
    draw_rect(m, 1550, 400, 1800, 600)
    mark = write_mark(tmp_path / "x.pdf.mark", {1: m})
    body, ctype = _multipart({
        "pdf": (native_pdf.name, native_pdf.read_bytes()),
        "mark": (native_pdf.name + ".mark", mark.read_bytes()),
        "source.md": ("source.md", small_md.read_bytes()),
        "meta": (None, json.dumps({"dropbox_outbox_root": "/Inkloop/outbox",
                                   "dropbox_pdf_path": "/Supernote/Document/Plans/" + native_pdf.name,
                                   "mark_sha256": "0" * 64}).encode()),
    })
    status, headers, data = _post(f"{server}/render", body, ctype)
    assert status == 200, data[:300]
    assert headers["Content-Type"] == "application/x-tar"
    files = _untar(data)
    for name in ("manifest.json", "review.json", "summary.md", "marks.md", "annotated.pdf",
                 "original.pdf", "source.md", "pages/p001.png"):
        assert name in files, name
    manifest = json.loads(files["manifest.json"])
    assert manifest["schema"] == "inkloop.review.v1"
    assert manifest["review_id"] == headers["X-Inkloop-Review-Id"]
    assert manifest["doc"]["id"] == "abc123"  # from the PDF metadata / filename
    assert manifest["mark"]["sha256"] == "0" * 64
    assert manifest["artifacts"]["summary_md"]["dropbox_path"].startswith("/Inkloop/outbox/abc123/")
    assert files["original.pdf"] == native_pdf.read_bytes()
    assert all(not n.startswith(("/", "..")) for n in files)


@needs_tools
def test_render_empty_mark_is_no_marks(server, native_pdf):
    body, ctype = _multipart({"pdf": (native_pdf.name, native_pdf.read_bytes()),
                              "mark": ("x.pdf.mark", b"")})
    status, headers, data = _post(f"{server}/render", body, ctype)
    assert status == 200 and headers["Content-Type"] == "application/json"
    assert json.loads(data)["status"] == "no_marks"


@needs_tools
def test_render_garbage_mark_is_422(server, native_pdf):
    body, ctype = _multipart({"pdf": (native_pdf.name, native_pdf.read_bytes()),
                              "mark": ("x.pdf.mark", b"definitely not a supernote file" * 4)})
    status, _, data = _post(f"{server}/render", body, ctype)
    assert status == 422 and "mark" in json.loads(data)["message"]


def test_render_requires_files(server):
    body, ctype = _multipart({"meta": (None, b"{}")})
    status, _, _ = _post(f"{server}/render", body, ctype)
    assert status == 400


def test_render_rejects_non_multipart(server):
    status, _, _ = _post(f"{server}/render", b"{}", "application/json")
    assert status == 400


# ------------------------------------------------- golden: real ink (optional)


@pytest.mark.skipif(not REAL_MARK.is_file(), reason="gitignored real fixture absent")
def test_render_real_fixture_pairs_over_http(server):
    pdf = REAL_MARK.with_suffix("")
    assert pdf.resolve().is_file()
    body, ctype = _multipart({"pdf": (pdf.name, pdf.read_bytes()),
                              "mark": (REAL_MARK.name, REAL_MARK.read_bytes())})
    status, _, data = _post(f"{server}/render", body, ctype)
    assert status == 200, data[:300]
    files = _untar(data)
    manifest = json.loads(files["manifest.json"])
    summary = files["summary.md"].decode()
    assert manifest["summary_markdown"] == summary
    marks = manifest["marks"]
    for page, want in EXPECTED_PAIRS[REAL_MARK.name].items():
        on_page = [r for r in marks if r["page"] == page]
        by_index = {r["region"]: r for r in on_page}
        anchored = [r for r in on_page if r["role"] == "mark" or not r["links"]]
        assert len(anchored) == len(want), (page, [(r["kind"], r["anchor_text"]) for r in anchored])
        for (kind, needle, section), r in zip(want, anchored):
            assert r["kind"] == kind and needle in r["anchor_text"] and r["section"] == section
            assert r["pair_crop"], (page, needle)
            if kind != "margin_note":
                notes = [by_index[i] for i in r["links"]]
                assert len(notes) == 1 and notes[0]["role"] == "note"
            assert r["pair_crop"] in files, r["pair_crop"]  # crop shipped in the tar
            assert f"`{r['pair_crop']}`" in summary  # summary references the pair crop
