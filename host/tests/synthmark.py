"""Write a minimal Supernote X-series ``.mark`` file that supernotelib 0.7.3 parses.

This is a *test fixture generator*, not a format spec: it emits only what
supernotelib's ``SupernoteXParser`` and ``RattaRleDecoder`` need (file type,
signature, header, one MARK layer per page, RATTA_RLE bitmap, footer with
``PAGE<nnnn>`` keys, trailing footer address). Real device files carry many more
keys. Replace with a real Chauvet 3.31.45 fixture as soon as M0 produces one.
"""

from __future__ import annotations

import io
from pathlib import Path

import numpy as np

BLACK = 0x61
BACKGROUND = 0x62  # transparent in a mark layer


def rle_encode(codes: np.ndarray) -> bytes:
    """Encode a flat array of colour codes as RATTA_RLE (simple, non-optimal)."""
    out = bytearray()
    flat = codes.ravel()
    n = len(flat)
    change = np.flatnonzero(np.diff(flat)) + 1
    starts = np.concatenate(([0], change))
    ends = np.concatenate((change, [n]))
    for s, e in zip(starts, ends):
        code, length = int(flat[s]), int(e - s)
        while length >= 0x4000:  # 0xff marker = run of 0x4000
            out += bytes((code, 0xFF))
            length -= 0x4000
        while length > 0:
            chunk = min(length, 128)  # (code, len-1) with len-1 < 0x80
            out += bytes((code, chunk - 1))
            length -= chunk
    return bytes(out)


def _block(buf: io.BytesIO, payload: bytes) -> int:
    addr = buf.tell()
    buf.write(len(payload).to_bytes(4, "little"))
    buf.write(payload)
    return addr


def _meta(d: dict) -> bytes:
    return "".join(f"<{k}:{v}>" for k, v in d.items()).encode()


def write_mark(path: Path, pages: dict[int, np.ndarray], *,
               signature: str = "SN_FILE_VER_20230015", equipment: str = "N5") -> Path:
    """pages: {pdf_page_number (1-based): bool ink mask of shape (2560, 1920)}."""
    buf = io.BytesIO()
    buf.write(b"mark")
    buf.write(signature.encode())
    header = _block(buf, _meta({"MODULE_LABEL": "SNFILE_FEATURE", "FILE_TYPE": "MARK",
                                "APPLY_EQUIPMENT": equipment, "FILE_ID": "F-inkloop-test"}))
    footer = {"FILE_FEATURE": header}
    for page_no, mask in sorted(pages.items()):
        codes = np.where(mask, BLACK, BACKGROUND).astype(np.uint8)
        bitmap = _block(buf, rle_encode(codes))
        layer = _block(buf, _meta({"LAYERTYPE": "MARK", "LAYERPROTOCOL": "RATTA_RLE",
                                   "LAYERNAME": "MAINLAYER", "LAYERBITMAP": bitmap}))
        page = _block(buf, _meta({"PAGESTYLE": "none", "MAINLAYER": layer, "LAYER1": 0,
                                  "LAYER2": 0, "LAYER3": 0, "BGLAYER": 0, "LAYERINFO": "none",
                                  "LAYERSEQ": "MAINLAYER", "ORIENTATION": "1000"}))
        footer[f"PAGE{page_no:04d}"] = page
    faddr = _block(buf, _meta(footer))
    buf.write(faddr.to_bytes(4, "little"))
    path = Path(path)
    path.write_bytes(buf.getvalue())
    return path
