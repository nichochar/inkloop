"""Parse a Supernote ``.pdf.mark`` sidecar and render it over the PDF.

Loading uses ``supernotelib`` 0.7.3 (Apache-2.0):

* ``supernotelib.load_notebook(path, policy='strict')`` first; on
  ``UnsupportedFileFormat`` (e.g. a newer ``SN_FILE_VER_*`` signature written by
  Chauvet 3.31.45) we retry with ``policy='loose'``, which the library defines as
  "try to parse for unknown signature" (it treats the file as the latest known
  version if the signature *looks* compatible).
* Mark files have per-page layers whose ``LAYERTYPE`` is ``MARK``. supernotelib's
  ``ImageConverter`` already shows only those layers for mark files
  (``_get_mark_layer_visibility``). We hide the background layer
  (``VisibilityOverlay.INVISIBLE``), which makes the converter return an RGBA image
  with transparent background: ink on transparent, 1920x2560 on the Manta
  (``APPLY_EQUIPMENT == 'N5'``).
* Page mapping [assumption, verify in M0]: the footer has one ``PAGE<nnnn>`` key
  per annotated page, in file order, where ``nnnn`` is the 1-based PDF page
  number (community evidence: obsidian-supernote-annotations). supernotelib's
  notebook page *i* is the *i*-th ``PAGE*`` key. If a key isn't numeric we fall
  back to ``i + 1``.

An empty sidecar (the device writes one just from opening a PDF) is detected and
returned as ``status="empty"``; it never raises.
"""

from __future__ import annotations

import io
import re
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import pymupdf
from PIL import Image

from .placement import Placement, placement

INK_ALPHA_THRESHOLD = 16  # alpha above this counts as ink


class MarkParseError(RuntimeError):
    """The .mark file is non-empty but supernotelib could not parse it."""


@dataclass
class MarkPage:
    page: int  # 1-based PDF page number
    ink: Image.Image  # RGBA, ink on transparent, screen-sized

    @property
    def ink_pixels(self) -> int:
        return int((np.asarray(self.ink.getchannel("A")) > INK_ALPHA_THRESHOLD).sum())


@dataclass
class MarkLoadResult:
    status: str  # "ok" | "empty"
    pages: list[MarkPage] = field(default_factory=list)
    reason: str = ""
    policy: str | None = None
    signature: str | None = None
    equipment: str | None = None
    screen_size: tuple[int, int] | None = None

    @property
    def has_marks(self) -> bool:
        return self.status == "ok" and bool(self.pages)


# ------------------------------------------------------------------- loading


def _load_notebook(path: Path):
    """Return (notebook, policy_used). Raises MarkParseError."""
    import supernotelib as sn
    from supernotelib.exceptions import UnsupportedFileFormat

    try:
        return sn.load_notebook(str(path), policy="strict"), "strict"
    except UnsupportedFileFormat:
        pass
    except Exception as exc:  # noqa: BLE001 - library raises plain errors on junk input
        raise MarkParseError(f"supernotelib failed to parse {path.name}: {exc!r}") from exc
    try:
        return sn.load_notebook(str(path), policy="loose"), "loose"
    except Exception as exc:  # noqa: BLE001
        raise MarkParseError(
            f"supernotelib could not parse {path.name} (strict and loose): {exc!r}"
        ) from exc


def _page_numbers(notebook) -> list[int]:
    footer = notebook.get_metadata().footer or {}
    nums: list[int] = []
    for key in footer:
        m = re.fullmatch(r"PAGE(\d+)", key)
        if m:
            nums.append(int(m.group(1)))
    total = notebook.get_total_pages()
    if len(nums) != total:
        return list(range(1, total + 1))
    return nums


def _render_ink(notebook, index: int) -> Image.Image:
    from supernotelib.converter import ImageConverter, VisibilityOverlay, build_visibility_overlay

    overlay = build_visibility_overlay(background=VisibilityOverlay.INVISIBLE)
    img = ImageConverter(notebook).convert(index, visibility_overlay=overlay)
    return img.convert("RGBA")


def ink_from_notebook(notebook) -> list[MarkPage]:
    pages = []
    for i, page_no in enumerate(_page_numbers(notebook)):
        ink = _render_ink(notebook, i)
        mp = MarkPage(page=page_no, ink=ink)
        if mp.ink_pixels > 0:
            pages.append(mp)
    return pages


def load_mark(path: Path | str) -> MarkLoadResult:
    """Load a .mark file. Empty/no-stroke files return status 'empty' (never raise).

    Non-empty files that cannot be parsed raise ``MarkParseError``.
    """
    path = Path(path)
    size = path.stat().st_size if path.exists() else 0
    if size == 0:
        return MarkLoadResult(status="empty", reason="zero-byte .mark (PDF opened, never marked)")
    notebook, policy = _load_notebook(path)
    header = notebook.get_metadata().header or {}
    result = MarkLoadResult(
        status="ok", policy=policy, signature=notebook.get_signature(),
        equipment=header.get("APPLY_EQUIPMENT"),
        screen_size=(notebook.get_width(), notebook.get_height()),
    )
    if notebook.get_total_pages() == 0:
        result.status, result.reason = "empty", "mark file has no pages"
        return result
    result.pages = ink_from_notebook(notebook)
    if not result.pages:
        result.status, result.reason = "empty", "mark file has pages but no ink"
    return result


# ----------------------------------------------------------------- rendering


@dataclass
class RenderedPage:
    page: int  # 1-based
    png: Path  # composited page (screen-sized), relative names used in manifests
    ink_png: Path
    placement: Placement
    image: Image.Image  # composited RGB (kept in memory for cropping)
    ink: Image.Image  # RGBA ink layer


def render_pdf_page_on_screen(pdf_page: pymupdf.Page, plc: Placement) -> Image.Image:
    """Render a PDF page as the Manta shows it: aspect-fit, centered, white letterbox."""
    canvas = Image.new("RGB", (plc.screen_w_px, plc.screen_h_px), "white")
    zoom = plc.px_per_pt
    # Render with an exact target size to avoid off-by-one from float zoom.
    tw, th = round(plc.content_w_px), round(plc.content_h_px)
    pix = pdf_page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
    img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    if img.size != (tw, th):
        img = img.resize((tw, th), Image.LANCZOS)
    canvas.paste(img, (round(plc.offset_x_px), round(plc.offset_y_px)))
    return canvas


def composite_pages(pdf_path: Path, mark_pages: list[MarkPage], out_dir: Path,
                    all_pages: bool = False) -> list[RenderedPage]:
    """Write pages/pNNN.png (composited) and ink/pNNN.png (ink only)."""
    out_dir = Path(out_dir)
    (out_dir / "pages").mkdir(parents=True, exist_ok=True)
    (out_dir / "ink").mkdir(parents=True, exist_ok=True)
    by_page = {mp.page: mp for mp in mark_pages}
    rendered: list[RenderedPage] = []
    with pymupdf.open(pdf_path) as doc:
        page_numbers = range(1, doc.page_count + 1) if all_pages else sorted(by_page)
        for n in page_numbers:
            if n < 1 or n > doc.page_count:
                continue  # mark refers to a page the PDF doesn't have
            pdf_page = doc[n - 1]
            mp = by_page.get(n)
            sw, sh = mp.ink.size if mp else (1920, 2560)
            plc = placement(pdf_page.rect.width, pdf_page.rect.height, sw, sh)
            base = render_pdf_page_on_screen(pdf_page, plc).convert("RGBA")
            ink = mp.ink if mp else Image.new("RGBA", (sw, sh), (0, 0, 0, 0))
            comp = Image.alpha_composite(base, ink).convert("RGB")
            png = out_dir / "pages" / f"p{n:03d}.png"
            ink_png = out_dir / "ink" / f"p{n:03d}.png"
            comp.save(png, optimize=True)
            ink.save(ink_png, optimize=True)
            rendered.append(RenderedPage(n, png, ink_png, plc, comp, ink))
    return rendered


def write_annotated_pdf(pdf_path: Path, mark_pages: list[MarkPage], out_pdf: Path) -> Path:
    """Overlay ink onto the original PDF pages (text stays selectable; ink is raster).

    For native 3:4 plans the ink image maps 1:1 onto the page rect (0.24 pt/px).
    For letterboxed foreign pages we crop the ink to the page's on-screen content
    rect first; ink drawn in the letterbox area is dropped.
    """
    with pymupdf.open(pdf_path) as doc:
        for mp in mark_pages:
            if mp.page < 1 or mp.page > doc.page_count:
                continue
            page = doc[mp.page - 1]
            plc = placement(page.rect.width, page.rect.height, *mp.ink.size)
            ink = mp.ink
            if plc.letterboxed:
                x0, y0, x1, y1 = (round(v) for v in plc.content_rect_px)
                ink = ink.crop((x0, y0, x1, y1))
            buf = io.BytesIO()
            ink.save(buf, format="PNG", optimize=True)
            page.insert_image(page.rect, stream=buf.getvalue(), keep_proportion=False, overlay=True)
        out_pdf.parent.mkdir(parents=True, exist_ok=True)
        doc.save(out_pdf, garbage=3, deflate=True)
    return out_pdf
