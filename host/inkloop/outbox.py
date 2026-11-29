"""Build a review directory: ``outbox/<doc_id>/<review_id>/``.

Contents::

    manifest.json     inkloop.review.v1 payload (also written as review.json)
    summary.md        paste-ready summary (points at the pair crops)
    marks.md          identical copy of summary.md (compatibility name)
    annotated.pdf     original + flattened ink
    original.pdf      copy of the PDF as delivered
    source.md         plan markdown, if known
    pages/pNNN.png    composited pages (screen size, 1920x2560 on the Manta)
    ink/pNNN.png      ink-only layers (transparent)
    crops/pNNN-rNN.png one per region (body mark or handwritten note)
    crops/pNNN-pair-rAA-rBB.png one per note + its target mark (or note + the
                      printed row beside it), what summary.md links to

The directory is assembled under a temporary name and renamed into place, so a
reader never sees a half-written review.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import shlex
import shutil
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

import pymupdf

from . import __version__
from .markrender import (MarkLoadResult, composite_pages, load_mark, write_annotated_pdf)
from .regions import Region, detect_regions, headings_from_toc
from .summarize import summarize
from .typeset import read_doc_identity

SCHEMA_ID = "inkloop.review.v1"
VERDICTS = ("approve", "revise", "comment")


@dataclass
class ReviewOutcome:
    status: str  # "written" | "no_marks"
    review_id: str | None = None
    review_dir: Path | None = None
    manifest: dict | None = None
    mark_sha256: str | None = None
    reason: str = ""
    regions: list[Region] = field(default_factory=list)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def make_review_id(doc_id: str | None, revision: int, now: dt.datetime) -> str:
    return f"{doc_id or 'nodoc'}-r{revision}-{now.strftime('%Y%m%dT%H%M%SZ')}"


def run_ocr(command: str, crop_path: Path, timeout: float = 60.0) -> str | None:
    """Optional host OCR hook: ``<command> <crop.png>`` -> stdout text. Off by default."""
    try:
        proc = subprocess.run([*shlex.split(command), str(crop_path)], capture_output=True,
                              text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        return None
    text = proc.stdout.strip()
    return text if proc.returncode == 0 and text else None


def _pairs(regions: list[Region]) -> dict[tuple[int, str], set[int]]:
    out: dict[tuple[int, str], set[int]] = {}
    for r in regions:
        if r.pair_crop:
            out.setdefault((r.page, r.pair_crop), set()).add(r.index)
    return dict(sorted(out.items()))


def _dbx(root: str | None, *parts: str) -> str | None:
    return "/".join([root.rstrip("/"), *parts]) if root else None


def build_review(pdf_path: Path, mark_path: Path | None = None, *,
                 outbox_root: Path | None = None, review_dir: Path | None = None,
                 mark_result: MarkLoadResult | None = None, mark_sha256: str | None = None,
                 source_md: Path | None = None, verdict: str | None = None,
                 note: str | None = None, request_path: str | None = None,
                 dropbox_pdf_path: str | None = None, dropbox_outbox_root: str | None = None,
                 all_pages: bool = False, ocr_command: str | None = None,
                 margins_pt: tuple[float, float] = (36.0, 110.0),
                 now: dt.datetime | None = None) -> ReviewOutcome:
    """Render a mark over its PDF and write a review directory.

    Pass ``mark_path`` (parsed with supernotelib) or a pre-loaded ``mark_result``
    (tests, or a future plugin path). Returns ``status="no_marks"`` without
    writing anything when the mark is empty.
    """
    if outbox_root is None and review_dir is None:
        raise ValueError("pass outbox_root or review_dir")
    pdf_path = Path(pdf_path)
    now = now or dt.datetime.now(dt.timezone.utc)
    if mark_result is None:
        if mark_path is None:
            raise ValueError("pass mark_path or mark_result")
        mark_result = load_mark(mark_path)
    if mark_sha256 is None and mark_path is not None and Path(mark_path).exists():
        mark_sha256 = sha256_file(Path(mark_path))
    if not mark_result.has_marks:
        return ReviewOutcome(status="no_marks", mark_sha256=mark_sha256,
                             reason=mark_result.reason or "no ink")

    ident = read_doc_identity(pdf_path)
    doc_id, revision, title = ident["id"], ident["revision"], ident["title"]
    review_id = make_review_id(doc_id, revision, now)
    final_dir = Path(review_dir) if review_dir else Path(outbox_root) / (doc_id or "unknown") / review_id
    if final_dir.exists():
        raise FileExistsError(f"review dir already exists: {final_dir}")
    work = final_dir.with_name(f".tmp-{final_dir.name}")
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)

    try:
        shutil.copyfile(pdf_path, work / "original.pdf")
        if source_md and Path(source_md).is_file():
            shutil.copyfile(source_md, work / "source.md")
        rendered = composite_pages(pdf_path, mark_result.pages, work, all_pages=all_pages)
        write_annotated_pdf(pdf_path, mark_result.pages, work / "annotated.pdf")

        regions: list[Region] = []
        with pymupdf.open(pdf_path) as doc:
            headings = headings_from_toc(doc)
            for rp in rendered:
                if not rp.ink.getbbox():
                    continue  # page included only because all_pages=True
                regions += detect_regions(rp.page, rp.ink, rp.image, doc[rp.page - 1],
                                          rp.placement, work, headings, text_margins_pt=margins_pt)
        if ocr_command:
            for r in regions:
                if r.crop:
                    r.handwriting = run_ocr(ocr_command, work / r.crop)

        has_request = bool(verdict or request_path)
        event = "review.submitted" if has_request else "review.draft"
        marks_md = summarize(title=title, doc_id=doc_id, revision=revision,
                             verdict=verdict, regions=regions, note=note)
        (work / "summary.md").write_text(marks_md, encoding="utf-8")
        (work / "marks.md").write_text(marks_md, encoding="utf-8")

        out_root = _dbx(dropbox_outbox_root, doc_id or "unknown", review_id)

        def art(rel: str) -> dict:
            return {"path": rel, "dropbox_path": _dbx(out_root, rel), "url": None}

        manifest = {
            "schema": SCHEMA_ID,
            "event": event,
            "review_id": review_id,
            "created_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "doc": {
                "id": doc_id,
                "title": title,
                "revision": revision,
                "pdf_path": dropbox_pdf_path,
                "pdf_name": pdf_path.name,
                "source_sha256": (sha256_file(Path(source_md))
                                  if source_md and Path(source_md).is_file() else None),
                "pages": ident["pages"],
            },
            "verdict": verdict,
            "note": note,
            "request_path": request_path,
            "mark": {
                "sha256": mark_sha256,
                "parser": "supernotelib",
                "policy": mark_result.policy,
                "signature": mark_result.signature,
                "equipment": mark_result.equipment,
                "annotated_pages": [p.page for p in mark_result.pages],
            },
            "marks": [r.to_json() for r in regions],
            "summary_markdown": marks_md,
            "artifacts": {
                "annotated_pdf": art("annotated.pdf"),
                "original_pdf": art("original.pdf"),
                "summary_md": art("summary.md"),
                "marks_md": art("marks.md"),
                "source_md": art("source.md") if (work / "source.md").exists() else None,
                "pages": [{"page": rp.page, **art(f"pages/{rp.png.name}")} for rp in rendered],
                "crops": [{"page": r.page, "region": r.index, **art(r.crop)}
                          for r in regions if r.crop],
                "pair_crops": [
                    {"page": page, "regions": sorted(idx), **art(rel)}
                    for (page, rel), idx in _pairs(regions).items()],
            },
            "generator": {"name": "inkloop", "version": __version__},
        }
        text = json.dumps(manifest, indent=2, ensure_ascii=False) + "\n"
        (work / "manifest.json").write_text(text, encoding="utf-8")
        (work / "review.json").write_text(text, encoding="utf-8")
        work.rename(final_dir)
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise

    return ReviewOutcome(status="written", review_id=review_id, review_dir=final_dir,
                         manifest=manifest, mark_sha256=mark_sha256, regions=regions)


def upload_review_dir(transport, review_dir: Path, dropbox_root: str) -> list[str]:
    """Mirror a local review dir to ``<dropbox_root>/<doc>/<review_id>/`` (never overwrites)."""
    review_dir = Path(review_dir)
    base = f"{dropbox_root.rstrip('/')}/{review_dir.parent.name}/{review_dir.name}"
    uploaded = []
    for p in sorted(review_dir.rglob("*")):
        if p.is_file() and not p.name.startswith("delivery."):
            dest = f"{base}/{p.relative_to(review_dir).as_posix()}"
            transport.upload(dest, p.read_bytes())
            uploaded.append(dest)
    return uploaded
