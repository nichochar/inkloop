from __future__ import annotations

import shutil
import sys
from pathlib import Path

import numpy as np
import pymupdf
import pytest

sys.path.insert(0, str(Path(__file__).parent))

from inkloop.config import load_config  # noqa: E402
from inkloop.placement import placement  # noqa: E402

HOST = Path(__file__).resolve().parents[1]
SAMPLE_MD = HOST / "examples" / "inkloop-sample-plan.md"

SMALL_MD = """\
# Fixture plan

A short plan used by the test-suite. It has enough text to anchor marks.

## Context

The watcher renders every change entry, which duplicates reviews.

## Checklist

- [x] Debounce change entries
- [ ] Hash-based idempotency

```python
def ready(now):
    return now > 90
```
"""

needs_tools = pytest.mark.skipif(
    shutil.which("typst") is None or shutil.which("pandoc") is None,
    reason="typst and pandoc are required",
)


@pytest.fixture
def cfg(tmp_path, monkeypatch):
    monkeypatch.setenv("INKLOOP_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("INKLOOP_CONFIG", str(tmp_path / "no-config.toml"))
    return load_config()


@pytest.fixture(scope="session")
def small_md(tmp_path_factory) -> Path:
    p = tmp_path_factory.mktemp("md") / "fixture-plan.md"
    p.write_text(SMALL_MD)
    return p


@pytest.fixture(scope="session")
def native_pdf(tmp_path_factory, small_md) -> Path:
    """A typeset 3:4 plan PDF (session-scoped: typst is slow-ish)."""
    if shutil.which("typst") is None or shutil.which("pandoc") is None:
        pytest.skip("typst and pandoc are required")
    from inkloop.typeset import typeset

    out = tmp_path_factory.mktemp("pdf") / "2026-11-27--fixture-plan--abc123.pdf"
    typeset(small_md, load_config(home=tmp_path_factory.mktemp("home")), out=out,
            doc_id="abc123")
    return out


@pytest.fixture
def letter_pdf(tmp_path) -> Path:
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    page.insert_text((72, 100), "Letter sized foreign PDF", fontsize=14)
    out = tmp_path / "letter.pdf"
    doc.save(out)
    doc.close()
    return out


def blank_mask() -> np.ndarray:
    return np.zeros((2560, 1920), dtype=bool)


def word_box_px(pdf: Path, word: str, page: int = 1):
    """Screen-px bbox of the first occurrence of ``word`` on a page."""
    with pymupdf.open(pdf) as doc:
        p = doc[page - 1]
        plc = placement(p.rect.width, p.rect.height)
        for w in p.get_text("words"):
            if w[4] == word:
                return plc.bbox_pt_to_px(w[:4])
    raise LookupError(word)


def draw_rect(mask: np.ndarray, x0, y0, x1, y1) -> None:
    mask[int(y0):int(y1), int(x0):int(x1)] = True


def draw_line(mask: np.ndarray, x0, y0, x1, y1, width: int = 5) -> None:
    n = int(max(abs(x1 - x0), abs(y1 - y0))) + 1
    for t in np.linspace(0, 1, n):
        x, y = int(x0 + t * (x1 - x0)), int(y0 + t * (y1 - y0))
        mask[max(0, y - width // 2): y + width // 2 + 1, max(0, x - width // 2): x + width // 2 + 1] = True


def strike_through(mask, pdf, word, page=1):
    x0, y0, x1, y1 = word_box_px(pdf, word, page)
    cy = (y0 + y1) / 2
    draw_rect(mask, x0 - 5, cy - 3, x1 + 5, cy + 4)
