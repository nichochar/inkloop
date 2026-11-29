import pytest

from inkloop.placement import placement


def test_native_page_is_full_screen_at_024():
    p = placement(460.8, 614.4)
    assert p.scale == pytest.approx(0.24)
    assert p.offset_x_px == 0 and p.offset_y_px == 0
    assert not p.letterboxed
    assert p.px_to_pt(1920, 2560) == pytest.approx((460.8, 614.4))
    assert p.bbox_px_to_pt((100, 200, 300, 400)) == pytest.approx((24.0, 48.0, 72.0, 96.0))


def test_letter_is_width_limited_and_vertically_centered():
    p = placement(612, 792)
    # 1920/612 = 3.137 px/pt < 2560/792 = 3.232 -> width limited
    assert p.px_per_pt == pytest.approx(1920 / 612)
    assert p.scale == pytest.approx(0.31875)
    assert p.offset_x_px == 0
    content_h = 792 * 1920 / 612
    assert p.content_h_px == pytest.approx(content_h)
    assert p.offset_y_px == pytest.approx((2560 - content_h) / 2)  # ~37.6 px
    assert p.offset_y_px == pytest.approx(37.647, abs=1e-3)
    assert p.letterboxed
    # top-left of the page content maps to (0, 0) pt
    assert p.px_to_pt(0, p.offset_y_px) == pytest.approx((0, 0))
    assert p.px_to_pt(1920, 2560 - p.offset_y_px) == pytest.approx((612, 792))


def test_a4_is_height_limited_and_horizontally_centered():
    p = placement(595.28, 841.89)
    # 1920/595.28 = 3.2254 > 2560/841.89 = 3.0408 -> height limited
    assert p.px_per_pt == pytest.approx(2560 / 841.89)
    assert p.offset_y_px == 0
    assert p.offset_x_px == pytest.approx((1920 - 595.28 * 2560 / 841.89) / 2)
    assert p.offset_x_px == pytest.approx(54.943, abs=1e-3)
    assert p.scale == pytest.approx(841.89 / 2560)


def test_roundtrip_and_clamp():
    p = placement(612, 792)
    x, y = p.pt_to_px(100, 200)
    assert p.px_to_pt(x, y) == pytest.approx((100, 200))
    # letterbox area clamps to the page edge
    assert p.bbox_px_to_pt((0, 0, 50, 10))[1] == 0.0


def test_rejects_bad_size():
    with pytest.raises(ValueError):
        placement(0, 100)
