"""Deterministic, paste-ready ``summary.md`` (PLAN.md §3 step 8).

One bullet per body mark (circle / underline / bracket / strike / crossout) with
the marked words and their sentence. A handwritten note linked to a mark is
listed under it, pointing at the *pair crop* (mark + note in one image) so a
reader or an AI can read the handwriting from the image. Handwriting is never
transcribed here unless an OCR hook filled ``Region.handwriting``.
"""

from __future__ import annotations

from itertools import groupby

from .regions import Region

KIND_LABEL = {
    "strike": "strike",
    "underline": "underline",
    "crossout": "crossout",
    "circle": "circle",
    "bracket": "bracket",
    "margin_note": "margin note",
    "mark": "mark",
}

NOTE_LABEL = "note (handwritten, not transcribed)"


def _quote(text: str) -> str:
    return '"' + text.replace('"', "'") + '"'


def _note_line(note: Region, indent: str = "  ") -> str:
    path = note.pair_crop or note.crop
    if note.handwriting:
        return f"{indent}- note {_quote(note.handwriting.strip())} — `{path}`"
    return f"{indent}- {NOTE_LABEL}: `{path}`" if path else f"{indent}- {NOTE_LABEL}"


def format_mark(r: Region, notes: list[Region] | None = None) -> str:
    label = KIND_LABEL.get(r.kind, r.kind)
    notes = notes or []
    if r.kind == "margin_note":
        # free-standing note: anchored to the printed line(s)/row beside it
        target = f"beside {_quote(r.anchor_text)}" if r.anchor_text else "(no printed text beside it)"
        line = f"- [{label}] {target}"
        return "\n".join([line, _note_line(r)])
    if r.kind == "bracket" and r.anchor_text:
        target = "lines " + _quote(r.anchor_text)  # the bracketed span itself
    else:
        target = _quote(r.anchor_text) if r.anchor_text else "(no printed text under the mark)"
        if r.kind == "crossout" and r.anchor_text:
            target = "block " + target
        if r.context:
            target += f" in {_quote(r.context)}"
    line = f"- [{label}] {target}"
    if not notes:
        if r.handwriting:
            line += f" + note {_quote(r.handwriting.strip())}"
        return f"{line} — `{r.crop}`" if r.crop else line
    return "\n".join([line, *[_note_line(n) for n in notes]])


def summarize(*, title: str, doc_id: str | None, revision: int, verdict: str | None,
              regions: list[Region], note: str | None = None,
              empty_reason: str | None = None) -> str:
    v = (verdict or "draft").upper()
    ident = f"doc {doc_id}, rev {revision}" if doc_id else "unknown doc"
    lines = [f"# Review: {title} ({ident}) — verdict: {v}", ""]
    if note:
        lines += [f"> {note.strip()}", ""]
    if not regions:
        lines.append(f"_No marks found{': ' + empty_reason if empty_reason else ''}._")
        return "\n".join(lines).rstrip() + "\n"

    by_key = {(r.page, r.index): r for r in regions}
    # a note linked to marks is shown under its first mark, not on its own
    attached = {(r.page, r.index) for r in regions if r.role == "note" and r.links}
    items = [r for r in sorted(regions, key=lambda r: (r.page, r.index))
             if (r.page, r.index) not in attached]
    pages = len({r.page for r in regions})
    n = len(items)
    lines.append(
        f"_{n} annotation{'s' if n != 1 else ''} on {pages} page{'s' if pages != 1 else ''}. "
        "Mark kinds are geometric guesses. Handwriting is not transcribed; "
        "read it from the crop images._"
    )
    shown: set[tuple[int, int]] = set()
    for (page, section), group in groupby(items, key=lambda r: (r.page, r.section)):
        lines += ["", f"## p.{page}" + (f" — {section}" if section else "")]
        for r in group:
            notes = []
            for i in r.links:
                nr = by_key.get((page, i))
                if nr is not None and nr.role == "note" and (page, i) not in shown:
                    notes.append(nr)
                    shown.add((page, i))
            lines.append(format_mark(r, notes))
    return "\n".join(lines).rstrip() + "\n"
