"""Markdown plan -> e-ink PDF (pandoc -> typst), Manta 3:4 page.

Pipeline: strip front matter / title heading -> ``pandoc -f gfm -t typst`` ->
wrap with ``templates/plan.typ`` -> ``typst compile`` -> stamp PDF metadata
(/Title, /Subject = doc_id, /Keywords) with PyMuPDF.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

import pymupdf

from .config import Config

DOC_ID_RE = re.compile(r"^[0-9a-f]{6}$")
FILENAME_RE = re.compile(
    r"^(?P<date>\d{4}-\d{2}-\d{2})--(?P<slug>.+?)--(?P<doc_id>[0-9a-f]{6})(?:--v(?P<rev>\d+))?\.pdf$"
)


class TypesetError(RuntimeError):
    pass


@dataclass
class PlanSource:
    title: str
    body_md: str
    shift_headings: bool  # True when the title was the only H1


@dataclass
class PushResult:
    pdf_path: Path
    doc_id: str
    title: str
    page_count: int
    source_sha256: str
    revision: int = 1


# --------------------------------------------------------------------------- ids


def make_doc_id(source: str, when: dt.datetime | None = None) -> str:
    """6-char hex id from the source text and a timestamp (PLAN.md §4)."""
    when = when or dt.datetime.now(dt.timezone.utc)
    h = hashlib.sha256(source.encode("utf-8") + when.isoformat().encode()).hexdigest()
    return h[:6]


def slugify(text: str, max_len: int = 40) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    if len(slug) > max_len:
        slug = slug[:max_len].rsplit("-", 1)[0] or slug[:max_len]
    return slug or "plan"


def default_pdf_name(title: str, doc_id: str, date: dt.date | None = None,
                     revision: int = 1) -> str:
    date = date or dt.date.today()
    rev = f"--v{revision}" if revision > 1 else ""
    return f"{date.isoformat()}--{slugify(title)}--{doc_id}{rev}.pdf"


def parse_pdf_name(name: str) -> dict | None:
    m = FILENAME_RE.match(name)
    if not m:
        return None
    d = m.groupdict()
    d["revision"] = int(d.pop("rev") or 1)
    return d


# ------------------------------------------------------------------- markdown


_FENCE_RE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")


def _iter_outside_fences(lines: list[str]):
    """Yield (index, line) for lines not inside fenced code blocks."""
    fence: str | None = None
    for i, line in enumerate(lines):
        m = _FENCE_RE.match(line)
        if m:
            marker = m.group(1)
            if fence is None:
                fence = marker[0] * len(marker)
                continue
            if marker.startswith(fence):
                fence = None
                continue
        if fence is None:
            yield i, line


def parse_plan(md: str, title_override: str | None = None, fallback_title: str = "Plan") -> PlanSource:
    lines = md.splitlines()
    title = None
    # YAML front matter (only `title:` is used)
    if lines and lines[0].strip() == "---":
        for j in range(1, len(lines)):
            if lines[j].strip() in ("---", "..."):
                for fm in lines[1:j]:
                    m = re.match(r"^title:\s*(.+?)\s*$", fm)
                    if m:
                        title = m.group(1).strip("'\"")
                lines = lines[j + 1:]
                break
    # Leading H1 becomes the title.
    h1_indices = [i for i, ln in _iter_outside_fences(lines) if re.match(r"^#\s+\S", ln)]
    first_content = next((i for i, ln in enumerate(lines) if ln.strip()), None)
    shift = False
    if h1_indices and first_content is not None and h1_indices[0] == first_content:
        h1_title = re.sub(r"^#\s+", "", lines[first_content]).strip().rstrip("#").strip()
        title = title or h1_title
        del lines[first_content]
        shift = len(h1_indices) == 1  # title was the only H1 -> promote ## to level 1
    title = title_override or title or fallback_title
    return PlanSource(title=title, body_md="\n".join(lines).strip() + "\n", shift_headings=shift)


def _typst_str(s: str) -> str:
    # JSON string escaping is valid typst for ", \\ and \n; avoid \uXXXX forms.
    return json.dumps(s, ensure_ascii=False)


_TASK_RE = re.compile(r"^(\s*(?:[-+*]|\d+\.)\s+)([☐☒])\s", re.M)


def markdown_to_typst(body_md: str, shift_headings: bool) -> str:
    if shutil.which("pandoc") is None:
        raise TypesetError("pandoc not found on PATH")
    cmd = ["pandoc", "-f", "gfm", "-t", "typst", "--wrap=preserve"]
    if shift_headings:
        cmd.append("--shift-heading-level-by=-1")
    proc = subprocess.run(cmd, input=body_md, capture_output=True, text=True)
    if proc.returncode != 0:
        raise TypesetError(f"pandoc failed ({proc.returncode}): {proc.stderr.strip()}")
    out = proc.stdout
    out = _TASK_RE.sub(lambda m: f"{m.group(1)}#task-box({'true' if m.group(2) == '☒' else 'false'}) ", out)
    out = _TABLE_COLS_RE.sub(_table_cols, out)
    out = _TABLE_ALIGN_RE.sub(lambda m: m.group(0).replace("auto", "left"), out)
    return out


# Pandoc emits `columns: N` (all auto) for GFM tables; give the last column the
# remaining width so long unbreakable cells (inline code) don't overflow.
_TABLE_COLS_RE = re.compile(r"^(\s*)columns: (\d+),$", re.M)
_TABLE_ALIGN_RE = re.compile(r"^\s*align: \(col, row\) => \(.*\)\.at\(col\),$", re.M)


def _table_cols(m: re.Match) -> str:
    n = int(m.group(2))
    cols = "(" + "auto, " * (n - 1) + "1fr)"
    return f"{m.group(1)}columns: {cols},"


def build_typst_document(src: PlanSource, doc_id: str, cfg: Config, date: str,
                         revision: int = 1) -> str:
    body = markdown_to_typst(src.body_md, src.shift_headings)
    params = ",\n  ".join([
        f"title: {_typst_str(src.title)}",
        f"doc-id: {_typst_str(doc_id)}",
        f"date: {_typst_str(date)}",
        f"revision: {revision}",
        f"page-width: {cfg.page_width_pt}pt",
        f"page-height: {cfg.page_height_pt}pt",
        f"margin-left: {cfg.margin_left_pt}pt",
        f"margin-right: {cfg.margin_right_pt}pt",
        f"margin-top: {cfg.margin_top_pt}pt",
        f"margin-bottom: {cfg.margin_bottom_pt}pt",
        f"body-size: {cfg.body_size_pt}pt",
    ])
    return f'#import "plan.typ": *\n#show: plan.with(\n  {params},\n)\n\n{body}'


# ---------------------------------------------------------------------- typst


def compile_typst(main_typ: str, template: Path, out_pdf: Path) -> None:
    typst = shutil.which("typst")
    if typst is None:
        raise TypesetError("typst not found on PATH")
    if not template.is_file():
        raise TypesetError(f"template not found: {template}")
    with tempfile.TemporaryDirectory(prefix="inkloop-typst-") as tmp:
        tmpd = Path(tmp)
        shutil.copy(template, tmpd / "plan.typ")
        (tmpd / "main.typ").write_text(main_typ, encoding="utf-8")
        tmp_pdf = tmpd / "out.pdf"
        proc = subprocess.run(
            [typst, "compile", "--root", str(tmpd), str(tmpd / "main.typ"), str(tmp_pdf)],
            capture_output=True, text=True,
        )
        if proc.returncode != 0:
            raise TypesetError(f"typst compile failed: {proc.stderr.strip()}")
        out_pdf.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(tmp_pdf), out_pdf)


def stamp_metadata(pdf: Path, title: str, doc_id: str, revision: int, source_sha: str) -> int:
    """Set /Title, /Subject (= doc_id) and /Keywords. Returns page count."""
    doc = pymupdf.open(pdf)
    try:
        meta = dict(doc.metadata or {})
        meta.update({
            "title": title,
            "subject": doc_id,
            "keywords": f"inkloop; doc_id={doc_id}; rev={revision}; source_sha256={source_sha}",
            "creator": "inkloop push (pandoc + typst)",
        })
        doc.set_metadata(meta)
        pages = doc.page_count
        tmp = pdf.with_suffix(".tmp.pdf")
        doc.save(tmp, garbage=1, deflate=True)
    finally:
        doc.close()
    tmp.replace(pdf)
    return pages


# ----------------------------------------------------------------------- push


def typeset(md_path: Path, cfg: Config, out: Path | None = None, title: str | None = None,
            doc_id: str | None = None, revision: int = 1,
            now: dt.datetime | None = None) -> PushResult:
    md_path = Path(md_path)
    source = md_path.read_text(encoding="utf-8")
    now = now or dt.datetime.now(dt.timezone.utc)
    fallback = md_path.stem.replace("-", " ").replace("_", " ").strip().title() or "Plan"
    src = parse_plan(source, title_override=title, fallback_title=fallback)
    doc_id = doc_id or make_doc_id(source, now)
    if not DOC_ID_RE.match(doc_id):
        raise TypesetError(f"doc_id must be 6 lowercase hex chars, got {doc_id!r}")
    source_sha = hashlib.sha256(source.encode("utf-8")).hexdigest()
    if out is None:
        out = cfg.plans_dir / default_pdf_name(src.title, doc_id, now.date(), revision)
    out = Path(out)
    main = build_typst_document(src, doc_id, cfg, now.date().isoformat(), revision)
    compile_typst(main, cfg.template, out)
    pages = stamp_metadata(out, src.title, doc_id, revision, source_sha)
    return PushResult(pdf_path=out, doc_id=doc_id, title=src.title, page_count=pages,
                      source_sha256=source_sha, revision=revision)


def read_doc_identity(pdf_path: Path) -> dict:
    """Recover doc_id / title / revision from a delivered PDF (metadata, then filename)."""
    info: dict = {"id": None, "title": None, "revision": 1, "pages": None}
    parsed = parse_pdf_name(Path(pdf_path).name)
    try:
        doc = pymupdf.open(pdf_path)
        meta = doc.metadata or {}
        info["pages"] = doc.page_count
        doc.close()
        subj = (meta.get("subject") or "").strip()
        if DOC_ID_RE.match(subj):
            info["id"] = subj
        info["title"] = (meta.get("title") or "").strip() or None
        m = re.search(r"rev=(\d+)", meta.get("keywords") or "")
        if m:
            info["revision"] = int(m.group(1))
    except Exception:  # unreadable PDF: fall back to the filename
        pass
    if parsed:
        info["id"] = info["id"] or parsed["doc_id"]
        info["revision"] = max(info["revision"], parsed["revision"])
    if not info["title"]:
        info["title"] = Path(pdf_path).name.removesuffix(".pdf")
    return info
