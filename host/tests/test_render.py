from pathlib import Path

import numpy as np
import pymupdf
import pytest
from PIL import Image

from conftest import blank_mask, draw_rect, strike_through
from inkloop import markrender
from inkloop.markrender import (MarkLoadResult, MarkPage, MarkParseError, composite_pages,
                                load_mark, write_annotated_pdf)
from synthmark import write_mark

FIXTURES = Path(__file__).parent / "fixtures"


def ink_image(mask: np.ndarray) -> Image.Image:
    ink = Image.new("RGBA", (mask.shape[1], mask.shape[0]), (0, 0, 0, 0))
    ink.putalpha(Image.fromarray((mask * 255).astype(np.uint8)))
    return ink


# --------------------------------------------------------------- empty marks


def test_zero_byte_mark_is_no_marks(tmp_path):
    p = tmp_path / "plan.pdf.mark"
    p.write_bytes(b"")
    r = load_mark(p)
    assert r.status == "empty" and not r.has_marks and "zero-byte" in r.reason


def test_mark_with_no_pages_or_no_ink_is_no_marks(tmp_path):
    assert load_mark(write_mark(tmp_path / "a.pdf.mark", {})).status == "empty"
    r = load_mark(write_mark(tmp_path / "b.pdf.mark", {1: blank_mask()}))
    assert r.status == "empty" and r.reason == "mark file has pages but no ink"


def test_garbage_mark_raises_clear_error(tmp_path):
    p = tmp_path / "junk.pdf.mark"
    p.write_bytes(b"definitely not a supernote file" * 4)
    with pytest.raises(MarkParseError, match="supernotelib"):
        load_mark(p)


# --------------------------------------------------- supernotelib round trip


def test_supernotelib_parses_synthetic_mark(tmp_path):
    m = blank_mask()
    draw_rect(m, 100, 200, 600, 210)
    r = load_mark(write_mark(tmp_path / "x.pdf.mark", {3: m}))
    assert r.status == "ok" and r.policy == "strict"
    assert r.equipment == "N5" and r.screen_size == (1920, 2560)
    assert [p.page for p in r.pages] == [3]
    alpha = np.asarray(r.pages[0].ink.getchannel("A")) > 0
    assert (alpha == m).all()


def test_unknown_signature_falls_back_to_loose(tmp_path):
    m = blank_mask()
    draw_rect(m, 100, 200, 600, 210)
    r = load_mark(write_mark(tmp_path / "x.pdf.mark", {1: m}, signature="SN_FILE_VER_20990001"))
    assert r.status == "ok" and r.policy == "loose"
    assert r.pages[0].ink_pixels == m.sum()


# ------------------------------------------------------------- compositing


def test_composite_and_annotated_pdf_native(native_pdf, tmp_path):
    m = blank_mask()
    strike_through(m, native_pdf, "every")
    draw_rect(m, 1550, 400, 1800, 600)  # margin blob on white paper
    pages = [MarkPage(page=1, ink=ink_image(m))]
    rendered = composite_pages(native_pdf, pages, tmp_path)
    assert len(rendered) == 1
    rp = rendered[0]
    assert rp.png == tmp_path / "pages" / "p001.png"
    img = Image.open(rp.png)
    assert img.size == (1920, 2560)
    arr = np.asarray(img.convert("L"))
    assert arr[450:550, 1600:1750].max() < 40  # ink is present in the margin
    assert arr[100:200, 1600:1750].min() > 240  # untouched margin stays white
    assert rp.placement.scale == pytest.approx(0.24)

    out = write_annotated_pdf(native_pdf, pages, tmp_path / "annotated.pdf")
    with pymupdf.open(out) as doc, pymupdf.open(native_pdf) as orig:
        assert doc.page_count == orig.page_count
        assert doc[0].rect == orig[0].rect
        assert "every" in doc[0].get_text()  # text layer survives
        before = np.frombuffer(orig[0].get_pixmap(dpi=100, colorspace="gray").samples, np.uint8)
        after = np.frombuffer(doc[0].get_pixmap(dpi=100, colorspace="gray").samples, np.uint8)
        changed = (np.abs(before.astype(int) - after.astype(int)) > 60).sum()
        assert changed > 500
        # margin blob at 0.24 pt/px -> (372..432, 96..144) pt; check its centre at 100 dpi
        pix = doc[0].get_pixmap(dpi=72, colorspace="gray")
        assert pix.pixel(int(1675 * 0.24), int(500 * 0.24))[0] < 40


def test_letterboxed_foreign_pdf(letter_pdf, tmp_path):
    m = blank_mask()
    # a square at the centre of the screen should land at the centre of the page
    draw_rect(m, 940, 1260, 980, 1300)
    pages = [MarkPage(page=1, ink=ink_image(m))]
    rp = composite_pages(letter_pdf, pages, tmp_path)[0]
    assert rp.placement.letterboxed and rp.placement.offset_y_px == pytest.approx(37.647, abs=1e-3)
    out = write_annotated_pdf(letter_pdf, pages, tmp_path / "a.pdf")
    with pymupdf.open(out) as doc:
        pix = doc[0].get_pixmap(dpi=72, colorspace="gray")
        assert pix.pixel(306, 396)[0] < 40  # page centre (612/2, 792/2)
        assert pix.pixel(306, 300)[0] > 200


def test_mark_page_beyond_pdf_is_skipped(native_pdf, tmp_path):
    m = blank_mask()
    draw_rect(m, 10, 10, 100, 100)
    assert composite_pages(native_pdf, [MarkPage(page=99, ink=ink_image(m))], tmp_path) == []


# ------------------------------------------------- real fixtures (optional)


# *.pdf.mark directly under tests/fixtures/ or tests/fixtures/real/ (gitignored), not deeper
REAL = sorted({*FIXTURES.glob("*.pdf.mark"), *(FIXTURES / "real").glob("*.pdf.mark")})

# Ground truth for the real 3.31.45 sample (inkloop-sample-plan.pdf.mark), read off
# the rendered pages by eye. Per page: (kind, distinctive anchor substring, section
# or None). Every entry must have a linked handwritten note with a pair crop.
# Handwriting itself is not asserted (no recognizer text, no OCR).
EXPECTED_PAIRS = {
    "inkloop-sample-plan.pdf.mark": {
        1: [("circle", ".mark", None),
            ("bracket", "The Manta writes", "Context"),
            ("underline", "manual sync", "Context"),
            ("circle", "default 90 s", "Approach")],
        2: [("circle", "state.sqlite", "Checklist")],
        3: [("margin_note", "debounce_seconds", "Risks"),
            ("margin_note", "full_scan_interval_seconds", "Risks"),
            ("margin_note", "longpoll_timeout_seconds", "Risks")],
    },
}


def _check_expected_pairs(expected, regions, review_dir: Path, summary: str):
    from PIL import Image as _Image

    for page, want in expected.items():
        on_page = [r for r in regions if r.page == page]
        by_index = {r.index: r for r in on_page}
        anchored = [r for r in on_page if r.role == "mark" or not r.links]
        got = [(r.kind, r.anchor_text) for r in anchored]
        assert len(anchored) == len(want), (page, got)
        for (kind, needle, section), r in zip(want, anchored):
            assert r.kind == kind, (page, needle, got)
            assert needle in r.anchor_text, (page, needle, r.anchor_text)
            assert r.section == section, (page, needle, r.section)
            assert r.handwriting is None
            if kind == "margin_note":  # free-standing note anchored to its table row
                assert r.role == "note" and r.pair_crop, (page, needle)
            else:
                notes = [by_index[i] for i in r.links]
                assert len(notes) == 1 and notes[0].role == "note", (page, needle, r.links)
                assert notes[0].links == [r.index] and notes[0].pair_crop == r.pair_crop
                # the note is real handwriting, separate from the body mark
                assert notes[0].bbox_px != r.bbox_px and notes[0].ink_px > 500
            crop = review_dir / r.pair_crop
            assert crop.is_file(), r.pair_crop
            # the pair crop covers the mark/row *and* the note
            note_box = (r if r.role == "note" else by_index[r.links[0]]).bbox_px
            cw, ch = _Image.open(crop).size
            span_w = max(r.bbox_px[2], note_box[2]) - min(r.bbox_px[0], note_box[0])
            assert cw >= span_w, (r.pair_crop, cw, span_w)
            assert f"`{r.pair_crop}`" in summary
    # anchors are words, not fragments glued across lines
    assert '"into exthe' not in summary and "revi\"" not in summary
    assert "not transcribed" in summary


@pytest.mark.skipif(not REAL, reason="no real .pdf.mark fixture yet (see tests/fixtures/README.md)")
@pytest.mark.parametrize("mark", REAL, ids=lambda p: p.name)
def test_real_fixture_renders(mark, tmp_path):
    import json

    from inkloop.outbox import build_review

    pdf = mark.with_suffix("")  # foo.pdf.mark -> foo.pdf (may be a symlink)
    assert pdf.resolve().is_file(), f"put the matching PDF next to {mark.name}"
    result = load_mark(mark)
    if not result.has_marks:
        pytest.skip(f"{mark.name}: {result.reason}")
    assert result.screen_size == (1920, 2560), result.screen_size
    outcome = build_review(pdf, mark, review_dir=tmp_path / "review")
    assert outcome.status == "written"
    d = outcome.review_dir
    for name in ("annotated.pdf", "manifest.json", "summary.md", "marks.md"):
        assert (d / name).is_file(), name
    summary = (d / "summary.md").read_text()
    assert summary == (d / "marks.md").read_text()
    for p in result.pages:
        assert (d / "pages" / f"p{p.page:03d}.png").is_file(), p.page
    assert outcome.regions, "expected at least one mark region"
    manifest = json.loads((d / "manifest.json").read_text())
    assert manifest["summary_markdown"] == summary
    for c in manifest["artifacts"]["pair_crops"]:
        assert (d / c["path"]).is_file()

    expected = EXPECTED_PAIRS.get(mark.name)
    if expected:
        assert result.signature == "SN_FILE_VER_20260016" and result.policy == "strict"
        assert [p.page for p in result.pages] == sorted(expected)
        _check_expected_pairs(expected, outcome.regions, d, summary)


def test_markloadresult_has_marks():
    assert not MarkLoadResult(status="ok").has_marks
    assert markrender.INK_ALPHA_THRESHOLD > 0
