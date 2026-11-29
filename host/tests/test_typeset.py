import json
import re

import pymupdf
import pytest

from conftest import SAMPLE_MD, needs_tools
from inkloop import cli
from inkloop.typeset import (default_pdf_name, make_doc_id, markdown_to_typst, parse_pdf_name,
                             parse_plan, read_doc_identity, slugify)


def test_parse_plan_title_from_h1_and_shift():
    src = parse_plan("# My Plan\n\nIntro.\n\n## A\n\ntext\n")
    assert src.title == "My Plan"
    assert src.shift_headings is True
    assert "# My Plan" not in src.body_md


def test_parse_plan_front_matter_and_fence_h1_ignored():
    md = "---\ntitle: From YAML\n---\n\nIntro\n\n```bash\n# not a heading\n```\n"
    src = parse_plan(md)
    assert src.title == "From YAML"
    assert "# not a heading" in src.body_md


def test_parse_plan_override_and_fallback():
    assert parse_plan("# A\n", title_override="B").title == "B"
    assert parse_plan("no heading", fallback_title="Stem").title == "Stem"


def test_ids_and_names():
    did = make_doc_id("x")
    assert re.fullmatch(r"[0-9a-f]{6}", did)
    assert slugify("Debounce & idempotency: the .mark watcher!") == "debounce-idempotency-the-mark-watcher"
    import datetime as dt
    name = default_pdf_name("Zero-config testing", "a1b2c3", dt.date(2026, 11, 27))
    assert name == "2026-11-27--zero-config-testing--a1b2c3.pdf"
    assert parse_pdf_name(name) == {"date": "2026-11-27", "slug": "zero-config-testing",
                                    "doc_id": "a1b2c3", "revision": 1}
    assert parse_pdf_name("2026-11-27--x--a1b2c3--v2.pdf")["revision"] == 2


@needs_tools
def test_task_list_rewrite():
    out = markdown_to_typst("- [ ] todo\n- [x] done\n", shift_headings=False)
    assert "#task-box(false) todo" in out and "#task-box(true) done" in out


@needs_tools
def test_push_cli_writes_native_pdf(tmp_path, cfg, capsys):
    out = tmp_path / "plan.pdf"
    rc = cli.main(["push", str(SAMPLE_MD), "--out", str(out)])
    assert rc == 0
    info = json.loads(capsys.readouterr().out)
    assert info["uploaded"] is False
    with pymupdf.open(out) as doc:
        assert doc.page_count >= 1
        for page in doc:
            assert page.rect.width == pytest.approx(460.8, abs=0.01)
            assert page.rect.height == pytest.approx(614.4, abs=0.01)
        toc = doc.get_toc()
        assert [t[1] for t in toc][:4] == ["Context", "Approach", "Checklist", "Risks"]
        meta = doc.metadata
        assert meta["subject"] == info["doc_id"]
        assert meta["title"] == "Debounce and idempotency for the .mark watcher"
        text = doc[0].get_text()
        assert "Page 1 of" in text
        assert info["doc_id"] in text
    ident = read_doc_identity(out)
    assert ident["id"] == info["doc_id"] and ident["pages"] == info["pages"]


@needs_tools
def test_push_default_filename_and_title_override(cfg, small_md, capsys):
    rc = cli.main(["push", str(small_md), "--title", "Custom Title"])
    assert rc == 0
    info = json.loads(capsys.readouterr().out)
    name = info["pdf"].rsplit("/", 1)[-1]
    assert re.fullmatch(rf"\d{{4}}-\d\d-\d\d--custom-title--{info['doc_id']}\.pdf", name)
    assert str(cfg.plans_dir) in info["pdf"]
    with pymupdf.open(info["pdf"]) as doc:
        assert doc.metadata["title"] == "Custom Title"
    assert (cfg.home / "sources" / f"{info['doc_id']}.md").is_file()


@needs_tools
def test_push_upload_without_credentials_errors_clearly(cfg, small_md, tmp_path, capsys,
                                                        monkeypatch):
    monkeypatch.setenv("INKLOOP_CONFIG", str(tmp_path / "c.toml"))
    (tmp_path / "c.toml").write_text(
        f'transport = "dropbox"\ndropbox_secrets_file = "{tmp_path / "missing.secrets"}"\n')
    rc = cli.main(["push", str(small_md), "--out", str(tmp_path / "x.pdf"), "--upload"])
    assert rc == 3
    assert "credentials not configured" in capsys.readouterr().err.lower()
    assert (tmp_path / "x.pdf").is_file()
