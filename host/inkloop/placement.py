"""Screen px <-> PDF pt mapping for the Manta DOC viewer.

The Supernote stores `.mark` strokes in *screen* coordinates: a 1920x2560 canvas
on the Manta with the PDF page aspect-fit and centered (PLAN.md §3). For plans
typeset at the native 3:4 page (460.8 x 614.4 pt) aspect-fit equals full-screen,
so the mapping is a single scale factor of 0.24 pt/px with no offset.

Foreign PDFs (Letter, A4, ...) are letterboxed: we compute the fitted content
rectangle on screen and map through it. Zoomed or landscape annotation is out of
scope for v1 [assumption: the .mark stores un-zoomed page coordinates].
"""

from __future__ import annotations

from dataclasses import dataclass

from .config import SCREEN_H_PX, SCREEN_W_PX

BBox = tuple[float, float, float, float]


@dataclass(frozen=True)
class Placement:
    page_w_pt: float
    page_h_pt: float
    screen_w_px: int
    screen_h_px: int
    px_per_pt: float  # zoom used to fit the page on screen
    offset_x_px: float  # left letterbox width
    offset_y_px: float  # top letterbox height

    @property
    def scale(self) -> float:
        """PDF points per screen pixel (0.24 for native plans)."""
        return 1.0 / self.px_per_pt

    @property
    def content_w_px(self) -> float:
        return self.page_w_pt * self.px_per_pt

    @property
    def content_h_px(self) -> float:
        return self.page_h_pt * self.px_per_pt

    @property
    def content_rect_px(self) -> BBox:
        return (
            self.offset_x_px,
            self.offset_y_px,
            self.offset_x_px + self.content_w_px,
            self.offset_y_px + self.content_h_px,
        )

    @property
    def letterboxed(self) -> bool:
        return self.offset_x_px > 0.5 or self.offset_y_px > 0.5

    def px_to_pt(self, x: float, y: float) -> tuple[float, float]:
        return ((x - self.offset_x_px) * self.scale, (y - self.offset_y_px) * self.scale)

    def pt_to_px(self, x: float, y: float) -> tuple[float, float]:
        return (x * self.px_per_pt + self.offset_x_px, y * self.px_per_pt + self.offset_y_px)

    def bbox_px_to_pt(self, bbox: BBox, clamp: bool = True) -> BBox:
        x0, y0 = self.px_to_pt(bbox[0], bbox[1])
        x1, y1 = self.px_to_pt(bbox[2], bbox[3])
        if clamp:
            x0, x1 = max(0.0, x0), min(self.page_w_pt, x1)
            y0, y1 = max(0.0, y0), min(self.page_h_pt, y1)
        return (round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2))

    def bbox_pt_to_px(self, bbox: BBox) -> BBox:
        x0, y0 = self.pt_to_px(bbox[0], bbox[1])
        x1, y1 = self.pt_to_px(bbox[2], bbox[3])
        return (x0, y0, x1, y1)


def placement(
    page_w_pt: float,
    page_h_pt: float,
    screen_w_px: int = SCREEN_W_PX,
    screen_h_px: int = SCREEN_H_PX,
) -> Placement:
    """Aspect-fit a page of the given size onto the screen, centered."""
    if page_w_pt <= 0 or page_h_pt <= 0:
        raise ValueError("page size must be positive")
    px_per_pt = min(screen_w_px / page_w_pt, screen_h_px / page_h_pt)
    off_x = (screen_w_px - page_w_pt * px_per_pt) / 2.0
    off_y = (screen_h_px - page_h_pt * px_per_pt) / 2.0
    # Snap float noise for the native case so it reports exactly no letterbox.
    off_x = 0.0 if abs(off_x) < 1e-6 else off_x
    off_y = 0.0 if abs(off_y) < 1e-6 else off_y
    return Placement(page_w_pt, page_h_pt, screen_w_px, screen_h_px, px_per_pt, off_x, off_y)
