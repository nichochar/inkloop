import numpy as np
import pymupdf
from PIL import Image

from conftest import blank_mask, draw_line, draw_rect, strike_through, word_box_px
from inkloop.placement import placement
from inkloop.regions import detect_regions, find_ink_boxes, headings_from_toc, section_for


def test_blobs_merge_and_speck_filter():
    m = blank_mask()
    draw_rect(m, 200, 500, 900, 508)  # strike-like: wide and thin
    draw_rect(m, 1600, 1200, 1700, 1300)  # margin blob
    draw_rect(m, 1000, 2000, 1003, 2003)  # speck (9 px)
    # two strokes 15 px apart form one handwritten word -> merged
    draw_rect(m, 300, 1800, 340, 1840)
    draw_rect(m, 355, 1800, 395, 1840)
    boxes = find_ink_boxes(m)
    assert len(boxes) == 3
    bboxes = [b for b, _ in boxes]
    assert (200, 500, 900, 508) in bboxes
    assert (1600, 1200, 1700, 1300) in bboxes
    assert (300, 1800, 395, 1840) in bboxes  # merged, tight to ink (not dilated)
    assert all(not (b[0] <= 1000 <= b[2] and b[1] <= 2000 <= b[3]) for b in bboxes)
    # reading order: top to bottom
    assert [b[1] for b in bboxes] == sorted(b[1] for b in bboxes)


def test_far_apart_strokes_stay_separate():
    m = blank_mask()
    draw_rect(m, 100, 100, 400, 108)
    draw_rect(m, 100, 400, 400, 408)
    assert len(find_ink_boxes(m)) == 2


def test_empty_mask():
    assert find_ink_boxes(blank_mask()) == []


def _detect(pdf, mask, page=1, out_dir=None, composited=None):
    ink = Image.new("RGBA", (1920, 2560), (0, 0, 0, 0))
    ink.putalpha(Image.fromarray((mask * 255).astype(np.uint8)))
    with pymupdf.open(pdf) as doc:
        p = doc[page - 1]
        plc = placement(p.rect.width, p.rect.height)
        return detect_regions(page, ink, composited, p, plc, out_dir, headings_from_toc(doc))


def test_classify_and_anchor_on_real_pdf(native_pdf, tmp_path):
    m = blank_mask()
    strike_through(m, native_pdf, "every")
    # underline under "enough"
    x0, y0, x1, y1 = word_box_px(native_pdf, "enough")
    draw_rect(m, x0, y1 + 2, x1, y1 + 8)
    # an X over the code block area near "ready(now):"
    cx0, cy0, cx1, cy1 = word_box_px(native_pdf, "ready(now):")
    draw_line(m, cx0, cy0 - 40, cx1 + 200, cy1 + 80)
    draw_line(m, cx0, cy1 + 80, cx1 + 200, cy0 - 40)
    # handwriting-ish blob in the right margin (x > 460.8-110 pt => > 1458 px)
    for i in range(4):
        draw_line(m, 1550 + i * 60, 900, 1580 + i * 60, 960, width=4)
    comp = Image.new("RGB", (1920, 2560), "white")
    regions = _detect(native_pdf, m, out_dir=tmp_path, composited=comp)
    kinds = {r.kind: r for r in regions}
    assert set(kinds) >= {"strike", "underline", "crossout", "margin_note"}, [
        (r.kind, r.bbox_px) for r in regions]
    assert "every" in kinds["strike"].anchor_text
    assert "enough" in kinds["underline"].anchor_text
    assert kinds["underline"].section is None  # above the first heading
    assert "ready(now):" in kinds["crossout"].anchor_text
    assert kinds["strike"].section == "Context"
    assert all(r.kind_confidence == "likely" for r in regions)
    for r in regions:
        assert (tmp_path / r.crop).is_file()
        x0, y0, x1, y1 = r.bbox_px
        cw, ch = Image.open(tmp_path / r.crop).size
        assert cw <= (x1 - x0) + 80 and ch <= (y1 - y0) + 80  # 40 px padding each side
        assert r.bbox_pt == tuple(round(v * 0.24, 2) for v in r.bbox_px)


def test_circle_and_bracket(native_pdf):
    m = blank_mask()
    yy, xx = np.ogrid[:2560, :1920]
    r = np.hypot(xx - 700, yy - 1500)
    m |= (r > 110) & (r < 118)  # ring
    draw_rect(m, 120, 1900, 132, 2200)  # tall thin bracket
    kinds = sorted(r.kind for r in _detect(native_pdf, m))
    assert kinds == ["bracket", "circle"]


def test_section_for():
    from inkloop.regions import Heading
    hs = [Heading(1, "A", 1, 100), Heading(1, "B", 1, 400), Heading(1, "C", 2, 50)]
    assert section_for(hs, 1, 50) is None
    assert section_for(hs, 1, 200) == "A"
    assert section_for(hs, 2, 10) == "B"
    assert section_for(hs, 3, 0) == "C"


# ------------------------------------------- body mark + margin note split


def _ring(m, box, pad=14, width=6, gap_deg=0):
    """Hand-drawn-ish ellipse around ``box``; ``gap_deg`` leaves the top-right open."""
    x0, y0, x1, y1 = box
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    ax, ay = (x1 - x0) / 2 + pad + 20, (y1 - y0) / 2 + pad
    for t in np.linspace(0, 2 * np.pi, 1400):
        if gap_deg and -np.radians(60) < -t + 2 * np.pi < -np.radians(60) + np.radians(gap_deg):
            continue
        x, y = int(cx + ax * np.cos(t)), int(cy + ay * np.sin(t))
        m[y - width // 2: y + width // 2 + 1, x - width // 2: x + width // 2 + 1] = True
    return int(cx + ax), int(cy)


def _scribble(m, x0, y0, n=5):
    """A handwritten-looking word: short zig-zag strokes."""
    for i in range(n):
        draw_line(m, x0 + i * 40, y0 + 50, x0 + i * 40 + 20, y0, width=4)
        draw_line(m, x0 + i * 40 + 20, y0, x0 + i * 40 + 34, y0 + 50, width=4)


def test_circle_with_arrow_to_margin_note_is_split_and_linked(native_pdf, tmp_path):
    m = blank_mask()
    box = word_box_px(native_pdf, "renders")
    rx, ry = _ring(m, box, gap_deg=25)  # open circle, like a real pen stroke
    draw_line(m, rx + 4, ry, 1530, ry - 60, width=4)  # thin arrow into the margin
    _scribble(m, 1540, ry - 120)
    _scribble(m, 1540, ry - 50, n=3)
    comp = Image.new("RGB", (1920, 2560), "white")
    regions = _detect(native_pdf, m, out_dir=tmp_path, composited=comp)
    assert [(r.kind, r.role) for r in regions] == [("circle", "mark"), ("margin_note", "note")]
    circle, note = regions
    assert circle.anchor_text == "renders"
    assert "The watcher renders every change entry" in circle.context
    assert circle.links == [note.index] and note.links == [circle.index]
    assert circle.section == note.section == "Context"
    assert circle.pair_crop == note.pair_crop == "crops/p001-pair-r01-r02.png"
    cw, _ = Image.open(tmp_path / circle.pair_crop).size
    assert cw >= note.bbox_px[2] - circle.bbox_px[0]  # one image shows both
    # the ring stays a compact body mark: the arrow is not part of it
    assert circle.bbox_px[2] < 1460 and note.bbox_px[0] >= 1500


def test_underline_with_note_is_split(native_pdf, tmp_path):
    m = blank_mask()
    x0, y0, x1, y1 = word_box_px(native_pdf, "enough")
    draw_rect(m, x0, y1 + 2, x1, y1 + 8)
    draw_line(m, x1 + 10, y1 + 20, x1 + 120, y1 + 40, width=4)  # arrow
    _scribble(m, int(x1) + 140, int(y1) + 10)
    regions = _detect(native_pdf, m)
    assert [(r.kind, r.role) for r in regions] == [("underline", "mark"), ("margin_note", "note")]
    assert regions[0].anchor_text == "enough"
    assert regions[0].links == [2] and regions[1].links == [1]


def test_margin_rows_with_own_leaders_split_into_separate_notes(native_pdf):
    m = blank_mask()
    for y in (1000, 1110, 1220):  # 30 px apart: one dilated blob before splitting
        draw_line(m, 1466, y + 40, 1520, y + 40, width=4)  # leader "<-" at the text edge
        _scribble(m, 1530, y + 15, n=3)
        draw_rect(m, 1660, y, 1664, y + 80)  # tall stroke: band spans y..y+80
    regions = _detect(native_pdf, m)
    assert [r.kind for r in regions] == ["margin_note"] * 3
    assert all(r.role == "note" and not r.links for r in regions)
    # a two-line note with a single leader stays one note
    m = blank_mask()
    draw_line(m, 1466, 1040, 1520, 1040, width=4)
    _scribble(m, 1530, 1015, n=3)
    _scribble(m, 1530, 1110, n=3)
    assert [r.kind for r in _detect(native_pdf, m)] == ["margin_note"]
