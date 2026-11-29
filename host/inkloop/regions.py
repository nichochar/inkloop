"""Find mark regions in an ink layer and attach the printed text they refer to.

ink alpha -> threshold -> dilate (~25 px) -> connected components -> tight ink
bboxes -> merge nearby boxes -> drop specks. That gives *groups*; a group often
holds a body mark, the thin arrow from it and the handwritten note it points at.
``split_group`` separates them at pen-stroke level (circle / underline / strike /
bracket targets, arrow connectors, note) and links the note to its target. Groups
with no recognisable target fall back to whole-group geometry (``classify``);
margin-only groups are split per row when each row has its own leader arrow.
Kinds are ``kind_confidence = "likely"``; they may be wrong.

Anchors: the marked words themselves (``anchor_text``) plus the enclosing
sentence (``context``); free-standing margin notes anchor to the printed
line(s)/table row beside them. Each note gets a *pair crop* showing the note and
its target (or row) in one image, for a human or an AI to read the handwriting.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import pymupdf
from PIL import Image
from scipy import ndimage

from .markrender import INK_ALPHA_THRESHOLD
from .placement import Placement

BBoxI = tuple[int, int, int, int]

KINDS = ("strike", "underline", "crossout", "circle", "bracket", "margin_note", "mark")


@dataclass
class Region:
    page: int
    index: int  # 1-based within the page
    bbox_px: BBoxI
    bbox_pt: tuple[float, float, float, float]
    ink_px: int
    kind: str = "mark"
    kind_confidence: str = "likely"
    anchor_text: str = ""
    section: str | None = None
    crop: str | None = None  # relative path, e.g. crops/p004-r02.png
    handwriting: str | None = None
    # "mark" = ink on/at printed text; "note" = handwriting (margin note) about it
    role: str = "mark"
    links: list[int] = field(default_factory=list)  # indices of linked regions, same page
    context: str = ""  # enclosing sentence/line of anchor_text
    pair_crop: str | None = None  # crop showing the mark *and* its note (or row + note)
    extra: dict = field(default_factory=dict)

    def to_json(self) -> dict:
        return {
            "page": self.page,
            "region": self.index,
            "kind": self.kind,
            "kind_confidence": self.kind_confidence,
            "bbox_pt": list(self.bbox_pt),
            "bbox_px": list(self.bbox_px),
            "ink_px": self.ink_px,
            "anchor_text": self.anchor_text,
            "section": self.section,
            "handwriting": self.handwriting,
            "crop": self.crop,
            "role": self.role,
            "links": list(self.links),
            "context": self.context,
            "pair_crop": self.pair_crop,
        }


# --------------------------------------------------------------- detection


def ink_mask(ink: Image.Image | np.ndarray) -> np.ndarray:
    """Boolean ink mask from an RGBA image or a 2-D alpha array."""
    if isinstance(ink, Image.Image):
        alpha = np.asarray(ink.getchannel("A") if "A" in ink.getbands() else ink.convert("L"))
    else:
        alpha = np.asarray(ink)
    return alpha > INK_ALPHA_THRESHOLD


def _dilate(mask: np.ndarray, radius: int) -> np.ndarray:
    if radius <= 0:
        return mask
    size = 2 * radius + 1
    # A square structuring element is separable: two 1-D passes are much faster.
    out = ndimage.binary_dilation(mask, structure=np.ones((1, size), bool))
    return ndimage.binary_dilation(out, structure=np.ones((size, 1), bool))


def _gap(a: BBoxI, b: BBoxI) -> float:
    dx = max(0, max(a[0], b[0]) - min(a[2], b[2]))
    dy = max(0, max(a[1], b[1]) - min(a[3], b[3]))
    return max(dx, dy)


def _merge_boxes(boxes: list[list[int]], gap: int) -> list[list[int]]:
    """Merge boxes (x0, y0, x1, y1, ink) whose separation is <= gap, until stable."""
    boxes = [b[:] for b in boxes]
    merged = True
    while merged:
        merged = False
        out: list[list[int]] = []
        while boxes:
            cur = boxes.pop()
            i = 0
            while i < len(boxes):
                if _gap(tuple(cur[:4]), tuple(boxes[i][:4])) <= gap:
                    o = boxes.pop(i)
                    cur = [min(cur[0], o[0]), min(cur[1], o[1]), max(cur[2], o[2]),
                           max(cur[3], o[3]), cur[4] + o[4]]
                    merged = True
                else:
                    i += 1
            out.append(cur)
        boxes = out
    return boxes


def find_ink_boxes(mask: np.ndarray, dilate_px: int = 25, merge_gap_px: int = 20,
                   min_ink_px: int = 40, min_extent_px: int = 12) -> list[tuple[BBoxI, int]]:
    """Return [(bbox_px, ink_px)] in reading order. bbox is (x0, y0, x1, y1), x1/y1 exclusive."""
    if not mask.any():
        return []
    labels, n = ndimage.label(_dilate(mask, dilate_px))
    ink_labels = np.where(mask, labels, 0)
    slices = ndimage.find_objects(ink_labels, max_label=n)
    counts = ndimage.sum_labels(mask, labels, index=np.arange(1, n + 1))
    boxes = []
    for i, sl in enumerate(slices):
        if sl is None:
            continue
        ys, xs = sl
        boxes.append([xs.start, ys.start, xs.stop, ys.stop, int(counts[i])])
    boxes = _merge_boxes(boxes, merge_gap_px)
    kept = []
    for x0, y0, x1, y1, ink in boxes:
        if ink < min_ink_px and max(x1 - x0, y1 - y0) < min_extent_px * 3:
            continue  # speck: tiny and sparse
        if max(x1 - x0, y1 - y0) < min_extent_px:
            continue
        kept.append(((x0, y0, x1, y1), ink))
    # reading order: top-to-bottom by row band, then left-to-right
    kept.sort(key=lambda b: (b[0][1] // 40, b[0][0]))
    return kept


# ----------------------------------------------------------------- anchoring


# (x0, y0, x1, y1, text, block_no, line_no, word_no); the last three may be absent
Word = tuple


def page_words(pdf_page: pymupdf.Page) -> list[Word]:
    return [tuple(w[:8]) for w in pdf_page.get_text("words")]


def _reading_key(w: Word):
    if len(w) >= 8:
        return (w[5], w[6], w[7])
    return (round(w[1] / 3), w[0])


def _overlaps(a, b, pad: float = 0.0) -> bool:
    return a[0] - pad < b[2] and b[0] - pad < a[2] and a[1] - pad < b[3] and b[1] - pad < a[3]


def _join_words(words: list[Word], limit: int = 220) -> str:
    words = sorted(words, key=_reading_key)
    text = ""
    for w in words:
        t = w[4]
        if text.endswith("\u00ad"):  # typst soft-hyphen split: "dupli\xad" + "cates"
            text = text[:-1] + t
        else:
            text = f"{text} {t}" if text else t
    text = text.replace("\u00ad", "")
    if len(text) > limit:
        head = text[: limit // 2].rsplit(" ", 1)[0]
        tail = text[-limit // 3:].split(" ", 1)[-1]
        text = f"{head} … {tail}"
    return text


def anchor_words(bbox_pt, words: list[Word], kind: str, text_x1: float) -> list[Word]:
    x0, y0, x1, y1 = bbox_pt
    if kind == "underline":
        # the underlined words sit just above the stroke
        probe = (x0, y0 - 12, x1, y1)
        return [w for w in words if _overlaps(probe, w) and (w[1] + w[3]) / 2 < y1]
    if kind in ("margin_note", "bracket"):
        # words on the same lines, anywhere in the text column
        probe = (0, y0, text_x1, y1)
        return [w for w in words if _overlaps(probe, w)]
    return [w for w in words if _overlaps(bbox_pt, w, pad=1.0)]


@dataclass
class Heading:
    level: int
    title: str
    page: int
    y: float


def headings_from_toc(doc: pymupdf.Document) -> list[Heading]:
    out = []
    for item in doc.get_toc(simple=False):
        lvl, title, page = item[0], item[1], item[2]
        dest = item[3] if len(item) > 3 else {}
        to = dest.get("to") if isinstance(dest, dict) else None
        y = float(to.y) if to is not None else 0.0
        out.append(Heading(lvl, title, page, y))
    return out


def section_for(headings: list[Heading], page: int, y_pt: float) -> str | None:
    """Nearest heading at or before (page, y_pt).

    PyMuPDF reports outline targets ("to" points) in top-left page coordinates,
    the same space as ``bbox_pt`` (checked against typst-generated outlines).
    """
    best = None
    for h in headings:
        if h.page < page:
            best = h
        elif h.page == page and h.y <= y_pt + 2:
            best = h
    return best.title if best else None


# ------------------------------------------------------------ classification


def _band_fraction(sub: np.ndarray, anti: bool, band: float = 0.18) -> float:
    h, w = sub.shape
    if h < 4 or w < 4:
        return 0.0
    hits = 0
    samples = 40
    for t in np.linspace(0.1, 0.9, samples):
        cy = int(t * (h - 1))
        cx = int((1 - t if anti else t) * (w - 1))
        r = max(2, int(band * min(h, w)))
        win = sub[max(0, cy - r): cy + r + 1, max(0, cx - r): cx + r + 1]
        hits += bool(win.any())
    return hits / samples


def classify(mask: np.ndarray, bbox_px: BBoxI, bbox_pt, words: list[Word],
             plc: Placement, text_x0_pt: float, text_x1_pt: float) -> str:
    x0, y0, x1, y1 = bbox_px
    w, h = x1 - x0, y1 - y0
    sub = mask[y0:y1, x0:x1]
    px0, py0, px1, py1 = bbox_pt
    in_right_margin = px0 >= text_x1_pt - 4
    in_left_margin = px1 <= text_x0_pt + 6

    # tall, narrow stroke next to the text -> bracket
    if h >= 3 * w and w <= 80 and h >= 60:
        return "bracket"
    if in_right_margin or in_left_margin:
        return "margin_note"

    overlapping = [wd for wd in words if _overlaps(bbox_pt, wd, pad=1.0)]
    # thin, wide horizontal stroke -> strike (through words) or underline (below them)
    if h <= 45 and w >= 3 * h:
        cy = (py0 + py1) / 2
        for wd in overlapping:
            wh = wd[3] - wd[1]
            if wd[1] + 0.25 * wh <= cy <= wd[1] + 0.8 * wh:
                return "strike"
        return "underline" if not overlapping or cy > max(wd[3] for wd in overlapping) - 3 else "strike"

    if w >= 60 and h >= 60:
        diag = _band_fraction(sub, anti=False)
        anti = _band_fraction(sub, anti=True)
        if diag >= 0.8 and anti >= 0.8:
            return "crossout"
        # ring: ink near the border, empty center
        ch0, ch1, cw0, cw1 = int(h * 0.3), int(h * 0.7), int(w * 0.3), int(w * 0.7)
        center = sub[ch0:ch1, cw0:cw1]
        border_ink = sub.sum() - center.sum()
        if center.size and center.mean() < 0.01 and border_ink > 0.85 * sub.sum():
            return "circle"
    return "mark"




# ------------------------------------------------- sentence / row context

_SENT_END = re.compile(r"[.!?][\"'”)\]]*$")


def clean_anchor(text: str) -> str:
    """Trim sentence punctuation and wrapping parens from marked words."""
    t = text.strip().rstrip(",;:")
    if t.endswith(".") and not t.startswith("."):
        t = t[:-1]
    if t.startswith("(") and t.endswith(")"):
        t = t[1:-1]
    return t.strip()


def sentence_context(words: list[Word], marked: list[Word], window: int = 10,
                     ragged: float = 0.35) -> str:
    """The sentence(s) containing ``marked``, clipped to +-``window`` words.

    Words are taken in page reading order (block, line, word). A unit ends at
    sentence punctuation or at the end of a *short* line (one that stops more than
    ``ragged`` of the column width before the right edge: a paragraph end, a
    heading, a list item). Empty when the words carry no line info.
    """
    if not marked or any(len(w) < 8 for w in words):
        return ""
    seq = sorted(words, key=_reading_key)
    keys = {_reading_key(w) for w in marked}
    ids = [i for i, w in enumerate(seq) if _reading_key(w) in keys]
    if not ids:
        return ""
    left, right = min(w[0] for w in seq), max(w[2] for w in seq)
    line_end: dict[tuple, float] = {}
    for w in seq:
        line_end[(w[5], w[6])] = max(line_end.get((w[5], w[6]), 0.0), w[2])
    short = right - ragged * (right - left)

    def ends(i: int) -> bool:
        w = seq[i]
        if _SENT_END.search(w[4]):
            return True
        last_on_line = i == len(seq) - 1 or (seq[i + 1][5], seq[i + 1][6]) != (w[5], w[6])
        return last_on_line and line_end[(w[5], w[6])] < short

    lo, hi = min(ids), max(ids)
    s = lo
    while s > 0 and not ends(s - 1):
        s -= 1
    e = hi
    while e < len(seq) - 1 and not ends(e):
        e += 1
    a, b = max(s, lo - window), min(e, hi + window)
    # never cut a soft-hyphenated word in half
    while a > s and seq[a - 1][4].endswith("\u00ad"):
        a -= 1
    while b < e and seq[b][4].endswith("\u00ad"):
        b += 1
    text = _join_words(seq[a: b + 1], limit=10_000)
    return ("…" if a > s else "") + text + ("…" if b < e else "")


def _row_words(words: list[Word], y0: float, y1: float, max_block_words: int = 15) -> list[Word]:
    """Printed words beside a margin note: line centres inside [y0, y1], widened to
    their whole text block when the block is small (a table row, a list item)."""
    hits = [w for w in words if y0 <= (w[1] + w[3]) / 2 <= y1]
    blocks = {w[5] for w in hits if len(w) >= 8}
    for b in blocks:
        members = [w for w in words if len(w) >= 8 and w[5] == b]
        if len(members) <= max_block_words:
            hits += [w for w in members if w not in hits]
    return hits


def _line_words(words: list[Word], marked: list[Word]) -> list[Word]:
    """All words on the printed lines that hold ``marked`` (for pair crops)."""
    lines = {(w[5], w[6]) for w in marked if len(w) >= 8}
    return [w for w in words if len(w) >= 8 and (w[5], w[6]) in lines] or list(marked)


# --------------------------------------------- splitting a group of strokes


def _disk(r: int) -> np.ndarray:
    yy, xx = np.ogrid[-r: r + 1, -r: r + 1]
    return (xx * xx + yy * yy) <= r * r


def _bbox_of(m: np.ndarray, ox: int = 0, oy: int = 0) -> BBoxI | None:
    ys, xs = np.nonzero(m)
    if not len(xs):
        return None
    return (int(xs.min()) + ox, int(ys.min()) + oy, int(xs.max()) + 1 + ox, int(ys.max()) + 1 + oy)


def _union(*boxes) -> BBoxI | None:
    boxes = [b for b in boxes if b]
    if not boxes:
        return None
    return (min(b[0] for b in boxes), min(b[1] for b in boxes),
            max(b[2] for b in boxes), max(b[3] for b in boxes))


def _max_vertical_run(sub: np.ndarray, band: int = 16) -> int:
    """Longest vertical run of ink inside any ``band``-px wide column strip."""
    if not sub.any():
        return 0
    cols = ndimage.maximum_filter1d(sub.astype(np.uint8), size=band, axis=1).astype(bool)
    best = 0
    for x in range(cols.shape[1]):
        col = cols[:, x]
        if not col.any():
            continue
        d = np.diff(np.concatenate(([0], col.astype(np.int8), [0])))
        starts, ends = np.flatnonzero(d == 1), np.flatnonzero(d == -1)
        best = max(best, int((ends - starts).max()))
    return best


@dataclass
class _Part:
    kind: str
    role: str  # "mark" | "note"
    bbox_px: BBoxI
    ink_px: int
    words: list = field(default_factory=list)  # anchored words (px boxes, same order as pt list)
    group: int = 0
    connector_px: BBoxI | None = None


@dataclass
class _Ctx:
    words_px: list  # words with px boxes (same tuple layout as Word)
    text_x0: float  # px
    text_x1: float  # px


def _h_overlap(a, b) -> float:
    return max(0.0, min(a[2], b[2]) - max(a[0], b[0]))


def _line_target(sb: BBoxI, ctx: _Ctx):
    """Thin horizontal stroke through (strike) or just under (underline) words."""
    x0, y0, x1, y1 = sb
    w, h = x1 - x0, y1 - y0
    if not (h <= 45 and w >= 3 * h and w >= 40 and (x0 + x1) / 2 < ctx.text_x1):
        return None
    cy = (y0 + y1) / 2
    cand = [wd for wd in ctx.words_px if _h_overlap(wd, sb) >= 0.5 * (wd[2] - wd[0])]
    struck = [wd for wd in cand
              if wd[1] + 0.25 * (wd[3] - wd[1]) <= cy <= wd[1] + 0.8 * (wd[3] - wd[1])]
    if struck:
        return "strike", struck
    above = [wd for wd in cand if y0 - 30 <= wd[3] <= y0 + 12 and (wd[1] + wd[3]) / 2 < cy]
    if above:
        line_bottom = max(wd[3] for wd in above)
        return "underline", [wd for wd in above if wd[3] >= line_bottom - 8]
    return None


def _bracket_target(sub: np.ndarray, sb: BBoxI, ctx: _Ctx):
    x0, y0, x1, y1 = sb
    h = y1 - y0
    beside_right = ctx.text_x1 - 60 <= x0 <= ctx.text_x1 + 40
    beside_left = x1 <= ctx.text_x0 + 30
    if h < 90 or not (beside_right or beside_left):
        return None
    run = _max_vertical_run(sub)
    if run < 90 or run < 0.6 * h:
        return None
    lines = [wd for wd in ctx.words_px if y0 <= (wd[1] + wd[3]) / 2 <= y1]
    return "bracket", lines


def _leader_bands(g: np.ndarray, ox: int, oy: int, ctx: _Ctx, min_gap: int = 15):
    """Split a margin-only group into horizontal bands that each have their own
    leader (ink reaching the text column edge, e.g. an arrow into a table row)."""
    rows = g.any(axis=1)
    idx = np.flatnonzero(rows)
    if not len(idx):
        return []
    bands, start, prev = [], idx[0], idx[0]
    for y in idx[1:]:
        if y - prev > min_gap:
            bands.append((int(start), int(prev) + 1))
            start = y
        prev = y
    bands.append((start, prev + 1))
    lead_x = int(max(0, ctx.text_x1 + 25 - ox))
    has_leader = [bool(g[a:b, :lead_x].any()) for a, b in bands]
    if sum(has_leader) < 2:
        return [(0, g.shape[0])]
    merged: list[list[int]] = []
    for (a, b), lead in zip(bands, has_leader):
        if lead or not merged:
            merged.append([a, b])
        else:
            merged[-1][1] = b  # leaderless band continues the note above it
    return [(int(a), int(b)) for a, b in merged]


def split_group(mask: np.ndarray, gbox: BBoxI, ctx: _Ctx, group_no: int = 0,
                stroke_px: int = 3, close_radii=(6, 12, 20)) -> list[_Part] | None:
    """Split one merged ink group into body-text targets + a linked handwritten note.

    Returns None when no target is recognised (caller falls back to whole-group
    classification). Rules, in order:

    1. a (nearly) closed loop whose interior contains the centre of a printed
       word (gaps up to ~2x the largest of ``close_radii`` are bridged) -> ``circle``; ring pixels are the target, the rest of
       that stroke (an attached arrow) is a connector;
    2. a thin horizontal stroke through/just under words -> ``strike``/``underline``
       (unless it leaves an earlier target sideways: then it's an arrow);
    3. a long vertical stroke at the text column edge -> ``bracket``;
    4. line-like strokes touching a target (arrows) -> connectors;
    5. everything else -> one ``margin_note`` linked to the targets.
    """
    gx0, gy0, gx1, gy1 = gbox
    g = mask[gy0:gy1, gx0:gx1].copy()
    if not g.any():
        return None
    H, W = g.shape
    used = np.zeros_like(g)
    targets: list[_Part] = []

    # 1. loops around printed words. Hand-drawn circles are often open (a 20-40 px
    # gap where the pen started), so look for holes in the *dilated* ink, trying
    # small radii first, and grow the hole back by the same radius.
    centers = [((wd[0] + wd[2]) / 2 - gx0, (wd[1] + wd[3]) / 2 - gy0, wd) for wd in ctx.words_px]
    centers = [(cx, cy, wd) for cx, cy, wd in centers if 0 <= cx < W and 0 <= cy < H]
    claimed: set[int] = set()
    ring_stroke = np.zeros_like(g)  # whole pen strokes of found rings (incl. arrow tails)
    for r in close_radii:
        if not centers:
            break
        padded = np.pad(g & ~used, 2 * r)
        dil = ndimage.binary_dilation(padded, structure=_disk(r))
        holes = (ndimage.binary_fill_holes(dil) & ~dil)[2 * r:-2 * r, 2 * r:-2 * r]
        hl, hn = ndimage.label(holes)
        for k in range(1, hn + 1):
            interior = ndimage.binary_dilation(hl == k, structure=_disk(r))
            if interior.sum() < 800:
                continue
            inside = [wd for cx, cy, wd in centers
                      if id(wd) not in claimed and interior[int(cy), int(cx)]]
            if not inside:
                continue
            zone = ndimage.binary_dilation(interior, structure=_disk(2 * r + 14))
            ring = g & zone & ~used
            if ring.sum() < 40:
                continue
            # Pen strokes that are mostly ring belong to the ring (the open end of a
            # hand-drawn circle often curls outside the zone). A tail is kept with the
            # ring when it stays inside the zone's band on one axis (it runs along the
            # ring) or isn't a straight line; a straight tail leaving the band is an
            # arrow drawn in the same stroke -> left for the connector pass.
            zb = _bbox_of(zone)
            sl, _ = ndimage.label(_dilate(g & ~used, stroke_px))
            for k in np.unique(sl[ring]):
                if k == 0:
                    continue
                stroke = (sl == k) & g & ~used
                tail = stroke & ~zone
                tb = _bbox_of(tail)
                if tb is None or (stroke & zone).sum() < 0.5 * stroke.sum():
                    continue
                ring_stroke |= stroke
                span = max(tb[2] - tb[0], tb[3] - tb[1])
                straight = span >= 60 and tail.sum() / span <= 12
                along = ((tb[1] >= zb[1] and tb[3] <= zb[3])
                         or (tb[0] >= zb[0] and tb[2] <= zb[2]))
                if along or not straight:
                    ring |= tail
            used |= ring
            claimed |= {id(wd) for wd in inside}
            targets.append(_Part("circle", "mark", _bbox_of(ring, gx0, gy0), int(ring.sum()),
                                 inside, group_no))

    # strokes of what is left
    rest = g & ~used
    sl, sn = ndimage.label(_dilate(rest, stroke_px))
    sl = np.where(rest, sl, 0)
    strokes = []
    for k, sls in enumerate(ndimage.find_objects(sl), start=1):
        if sls is None:
            continue
        sub = sl[sls] == k
        ys, xs = sls
        sb = (xs.start + gx0, ys.start + gy0, xs.stop + gx0, ys.stop + gy0)
        strokes.append({"k": k, "sub": sub, "bbox": sb, "ink": int(sub.sum()), "role": None})
    loop_ink = used | ring_stroke
    loop_zone = (ndimage.binary_dilation(loop_ink, structure=np.ones((51, 51), bool))
                 if loop_ink.any() else loop_ink)

    # 2./3. lines and brackets (not the arrow tail of a circle)
    for s in strokes:
        x0, y0, x1, y1 = s["bbox"]
        if loop_zone[y0 - gy0:y1 - gy0, x0 - gx0:x1 - gx0][s["sub"]].any():
            continue
        hit = _line_target(s["bbox"], ctx) or _bracket_target(s["sub"], s["bbox"], ctx)
        if hit and any(_gap(s["bbox"], t.bbox_px) <= 25 and _h_overlap(s["bbox"], t.bbox_px) <= 0
                       for t in targets):
            hit = None  # leaves a mark sideways: an arrow, not a second mark
        if hit:
            s["role"] = "target"
            targets.append(_Part(hit[0], "mark", s["bbox"], s["ink"], hit[1], group_no))
    if not targets:
        return None
    # merge same-kind line targets stacked within 30 px (double underline)
    merged: list[_Part] = []
    for t in sorted(targets, key=lambda t: (t.kind, t.bbox_px[1])):
        m = merged[-1] if merged else None
        if (m and m.kind == t.kind and t.kind in ("underline", "strike")
                and t.bbox_px[1] - m.bbox_px[3] <= 30 and _h_overlap(m.bbox_px, t.bbox_px) > 0):
            m.bbox_px = _union(m.bbox_px, t.bbox_px)
            m.ink_px += t.ink_px
            m.words += [w for w in t.words if w not in m.words]
        else:
            merged.append(t)
    targets = sorted(merged, key=lambda t: (t.bbox_px[1] // 40, t.bbox_px[0]))

    # 4. connectors: line-like strokes touching a target (or the arrow tail of a ring)
    tmask = np.zeros_like(g)
    for t in targets:
        x0, y0, x1, y1 = t.bbox_px
        tmask[y0 - gy0:y1 - gy0, x0 - gx0:x1 - gx0] = True
    near = ndimage.binary_dilation(tmask, structure=np.ones((51, 51), bool))
    connector_box = None
    note_mask = np.zeros_like(g)
    for s in strokes:
        if s["role"] == "target":
            continue
        x0, y0, x1, y1 = s["bbox"]
        local = np.zeros_like(g)
        local[y0 - gy0:y1 - gy0, x0 - gx0:x1 - gx0] = s["sub"]
        span = max(x1 - x0, y1 - y0)
        line_like = span >= 60 and s["ink"] / span <= 12
        if line_like and (local & near).any():
            connector_box = _union(connector_box, s["bbox"])
        else:
            note_mask |= local

    parts = list(targets)
    if note_mask.sum() >= 40:
        nb = _bbox_of(note_mask, gx0, gy0)
        parts.append(_Part("margin_note", "note", nb, int(note_mask.sum()), [], group_no,
                           connector_box))
    elif connector_box:
        targets[0].connector_px = connector_box
    return parts


# ------------------------------------------------------------------- driver


def _save_crop(composited: Image.Image, box: BBoxI, pad: int, out_dir: Path, rel: str) -> str:
    W, H = composited.size
    x0, y0, x1, y1 = box
    crop = (max(0, x0 - pad), max(0, y0 - pad), min(W, x1 + pad), min(H, y1 + pad))
    (Path(out_dir) / "crops").mkdir(parents=True, exist_ok=True)
    composited.crop(crop).save(Path(out_dir) / rel, optimize=True)
    return rel


def detect_regions(page_no: int, ink: Image.Image, composited: Image.Image | None,
                   pdf_page: pymupdf.Page, plc: Placement, out_dir: Path | None,
                   headings: list[Heading] | None = None, text_margins_pt=(36.0, 110.0),
                   crop_pad_px: int = 40, dilate_px: int = 25) -> list[Region]:
    mask = ink_mask(ink)
    words = page_words(pdf_page)
    text_x0 = text_margins_pt[0]
    text_x1 = plc.page_w_pt - text_margins_pt[1]
    if words:  # use actual text extents when available (foreign PDFs)
        text_x0 = min(text_x0, min(w[0] for w in words))
        text_x1 = max(text_x1, max(w[2] for w in words))
    words_px = [tuple(plc.bbox_pt_to_px(w[:4])) + tuple(w[4:]) for w in words]
    px_to_pt = {id(wp): w for wp, w in zip(words_px, words)}
    ctx = _Ctx(words_px, plc.pt_to_px(text_x0, 0)[0], plc.pt_to_px(text_x1, 0)[0])

    def pt_words(ws):
        return [px_to_pt[id(w)] for w in ws]

    parts: list[_Part] = []
    for gi, (bbox_px, ink_px) in enumerate(find_ink_boxes(mask, dilate_px=dilate_px)):
        split = split_group(mask, bbox_px, ctx, gi)
        if split:
            parts += split
            continue
        bbox_pt = plc.bbox_px_to_pt(bbox_px)
        kind = classify(mask, bbox_px, bbox_pt, words, plc, text_x0, text_x1)
        if kind != "margin_note":
            parts.append(_Part(kind, "mark", tuple(int(v) for v in bbox_px), int(ink_px),
                               None, gi))
            continue
        x0, y0, x1, y1 = bbox_px
        g = mask[y0:y1, x0:x1]
        for a, b in _leader_bands(g, x0, y0, ctx):
            nb = _bbox_of(g[a:b], x0, y0 + a)
            if nb:
                parts.append(_Part("margin_note", "note", nb, int(g[a:b].sum()), None, gi))

    regions: list[Region] = []
    for i, part in enumerate(parts, start=1):
        bbox_pt = plc.bbox_px_to_pt(part.bbox_px)
        context = ""
        if part.words is not None:  # split path: anchored words already chosen
            marked = pt_words(part.words)
            anchor = _join_words(marked)
            if part.kind in ("circle", "underline", "strike"):
                anchor = clean_anchor(anchor)
                context = sentence_context(words, marked)
            elif part.kind == "bracket":
                context = sentence_context(words, marked, window=60)
            part.words = marked
        elif part.kind == "margin_note":
            marked = _row_words(words, bbox_pt[1], bbox_pt[3])
            marked = [w for w in marked if w[0] < text_x1 + 1]
            anchor, part.words = _join_words(marked), marked
        else:
            marked = anchor_words(bbox_pt, words, part.kind, text_x1)
            anchor, part.words = _join_words(marked), marked
            if part.kind in ("circle", "underline", "strike"):
                context = sentence_context(words, marked)
        if context.strip("…") == anchor:
            context = ""
        part.bbox_px = tuple(int(v) for v in part.bbox_px)
        regions.append(Region(page=page_no, index=i, bbox_px=part.bbox_px, bbox_pt=bbox_pt,
                              ink_px=part.ink_px, kind=part.kind, anchor_text=anchor,
                              section=section_for(headings or [], page_no, bbox_pt[1]),
                              role=part.role, context=context))

    # link notes to the targets of the same ink group
    by_group: dict[int, list[int]] = {}
    for i, part in enumerate(parts):
        by_group.setdefault(part.group, []).append(i)
    for idxs in by_group.values():
        notes = [i for i in idxs if parts[i].role == "note"]
        marks = [i for i in idxs if parts[i].role == "mark"]
        if not notes or not marks:
            continue
        for n in notes:
            regions[n].links = [regions[m].index for m in marks]
            regions[n].section = regions[marks[0]].section
            regions[n].anchor_text = ""
            parts[n].words = []
            for m in marks:
                regions[m].links.append(regions[n].index)

    if composited is not None and out_dir is not None:
        def words_box(ws):
            return _union(*[tuple(int(round(v)) for v in plc.bbox_pt_to_px(w[:4])) for w in ws])

        for reg, part in zip(regions, parts):
            reg.crop = _save_crop(composited, part.bbox_px, crop_pad_px, out_dir,
                                  f"crops/p{page_no:03d}-r{reg.index:02d}.png")
        for i, (reg, part) in enumerate(zip(regions, parts)):
            if part.role != "note":
                continue
            members = [i] + [j for j, r in enumerate(regions) if r.index in reg.links]
            if len(members) == 1 and not part.words:
                continue  # free-standing note with no printed text beside it
            box = _union(*[parts[j].bbox_px for j in members],
                         *[parts[j].connector_px for j in members],
                         *[words_box(_line_words(words, parts[j].words))
                           for j in members if parts[j].words])
            name = "-".join(f"r{regions[j].index:02d}" for j in sorted(members))
            rel = _save_crop(composited, box, crop_pad_px, out_dir,
                             f"crops/p{page_no:03d}-pair-{name}.png")
            for j in members:
                regions[j].pair_crop = rel
    return regions
