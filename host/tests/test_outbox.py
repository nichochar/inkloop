import json
from pathlib import Path

import httpx
import jsonschema
import pytest

from conftest import blank_mask, draw_rect, strike_through
from inkloop import cli, webhook
from inkloop.outbox import build_review
from synthmark import write_mark

SCHEMA = json.loads((Path(__file__).resolve().parents[2] / "schemas" / "review.v1.json").read_text())


@pytest.fixture
def marked(native_pdf, tmp_path):
    m = blank_mask()
    strike_through(m, native_pdf, "every")
    draw_rect(m, 1550, 400, 1800, 520)  # margin note
    return write_mark(tmp_path / f"{native_pdf.name}.mark", {1: m})


def test_build_review_writes_outbox(native_pdf, marked, tmp_path, small_md):
    out = build_review(native_pdf, marked, outbox_root=tmp_path / "outbox", source_md=small_md,
                       dropbox_pdf_path="/Supernote/Document/Plans/" + native_pdf.name,
                       dropbox_outbox_root="/Inkloop/outbox")
    assert out.status == "written"
    d = out.review_dir
    assert d.parent.name == "abc123" and d.parent.parent == tmp_path / "outbox"
    for name in ("manifest.json", "review.json", "summary.md", "marks.md", "annotated.pdf",
                 "original.pdf", "source.md", "pages/p001.png", "ink/p001.png"):
        assert (d / name).is_file(), name
    assert (d / "summary.md").read_text() == (d / "marks.md").read_text()
    # one crop per region, plus a pair crop for the free-standing margin note
    # (note + the printed lines beside it)
    assert sorted(p.name for p in (d / "crops").iterdir()) == [
        "p001-pair-r01.png", "p001-r01.png", "p001-r02.png"]
    assert not list(d.parent.glob(".tmp-*"))

    manifest = json.loads((d / "manifest.json").read_text())
    jsonschema.validate(manifest, SCHEMA)
    assert manifest == json.loads((d / "review.json").read_text())
    assert manifest["schema"] == "inkloop.review.v1"
    assert manifest["event"] == "review.draft" and manifest["verdict"] is None
    assert manifest["doc"]["id"] == "abc123" and manifest["doc"]["title"] == "Fixture plan"
    assert manifest["doc"]["source_sha256"] and manifest["mark"]["sha256"]
    assert manifest["mark"]["policy"] == "strict"
    kinds = sorted(m["kind"] for m in manifest["marks"])
    assert kinds == ["margin_note", "strike"]
    assert manifest["summary_markdown"] == (d / "summary.md").read_text()
    note = next(m for m in manifest["marks"] if m["kind"] == "margin_note")
    assert note["role"] == "note" and note["pair_crop"] == "crops/p001-pair-r01.png"
    assert [(c["page"], c["regions"], c["path"]) for c in manifest["artifacts"]["pair_crops"]] == [
        (1, [note["region"]], "crops/p001-pair-r01.png")]
    assert manifest["artifacts"]["summary_md"]["path"] == "summary.md"
    art = manifest["artifacts"]
    assert art["annotated_pdf"]["dropbox_path"] == f"/Inkloop/outbox/abc123/{out.review_id}/annotated.pdf"
    assert art["pages"][0] == {"page": 1, "path": "pages/p001.png",
                               "dropbox_path": f"/Inkloop/outbox/abc123/{out.review_id}/pages/p001.png",
                               "url": None}

    md = (d / "marks.md").read_text()
    assert md.startswith("# Review: Fixture plan (doc abc123, rev 1) — verdict: DRAFT")
    assert "## p.1 — Context" in md
    assert '- [strike] "every"' in md


def test_submitted_review_with_verdict(native_pdf, marked, tmp_path):
    out = build_review(native_pdf, marked, review_dir=tmp_path / "r", verdict="revise",
                       note="tighten the scope")
    m = json.loads((out.review_dir / "manifest.json").read_text())
    jsonschema.validate(m, SCHEMA)
    assert m["event"] == "review.submitted" and m["verdict"] == "revise"
    assert "verdict: REVISE" in m["summary_markdown"]
    assert "> tighten the scope" in m["summary_markdown"]


def test_empty_mark_writes_nothing(native_pdf, tmp_path):
    empty = tmp_path / "e.pdf.mark"
    empty.write_bytes(b"")
    out = build_review(native_pdf, empty, outbox_root=tmp_path / "outbox")
    assert out.status == "no_marks"
    assert not (tmp_path / "outbox").exists()


def test_render_cli(native_pdf, marked, tmp_path, cfg, capsys):
    rc = cli.main(["render", str(native_pdf), str(marked), "--out", str(tmp_path / "rev")])
    assert rc == 0
    info = json.loads(capsys.readouterr().out)
    assert info["marks"] == 2
    assert (tmp_path / "rev" / "manifest.json").is_file()
    empty = tmp_path / "x.pdf.mark"
    empty.write_bytes(b"")
    assert cli.main(["render", str(native_pdf), str(empty)]) == 0
    assert "no marks" in capsys.readouterr().out


def test_ocr_hook(native_pdf, marked, tmp_path):
    script = tmp_path / "fake-ocr.sh"
    script.write_text("#!/bin/sh\necho recognized\n")
    script.chmod(0o755)
    out = build_review(native_pdf, marked, review_dir=tmp_path / "r", ocr_command=str(script))
    assert {m["handwriting"] for m in out.manifest["marks"]} == {"recognized"}


# ------------------------------------------------------------------- webhook


def test_webhook_sign_and_post(native_pdf, marked, tmp_path):
    out = build_review(native_pdf, marked, review_dir=tmp_path / "r")
    seen = {}

    def handler(request: httpx.Request):
        seen["sig"] = request.headers[webhook.SIGNATURE_HEADER]
        seen["body"] = request.content
        return httpx.Response(204)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    res = webhook.deliver_review(out.review_dir, "https://hook.invalid/x", b"s3cret", client=client)
    assert res.ok and res.attempts == 1
    assert webhook.verify(seen["body"], b"s3cret", seen["sig"])
    assert json.loads(seen["body"])["review_id"] == out.review_id
    assert (out.review_dir / "delivery.ok").is_file()


def test_webhook_retries_then_marks_failed(native_pdf, marked, tmp_path):
    out = build_review(native_pdf, marked, review_dir=tmp_path / "r")
    calls = []
    client = httpx.Client(transport=httpx.MockTransport(
        lambda r: calls.append(1) or httpx.Response(503)))
    res = webhook.deliver_review(out.review_dir, "https://hook.invalid/x", None, client=client,
                                 max_attempts=3, sleep=lambda s: None)
    assert not res.ok and len(calls) == 3
    assert (out.review_dir / "delivery.failed").is_file()


def test_no_webhook_url_is_outbox_only(tmp_path):
    assert webhook.deliver_review(tmp_path, None, None) is None
