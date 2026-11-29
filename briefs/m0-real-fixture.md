# inkloop: make the real Chauvet 3.31.45 fixture test pass

You are Claude Opus. Edit the host package under `/workspace/inkloop/host`. Do not put sources in `dist`/`build`/`out`/`target`/dot-caches. Do not create Dropbox tokens or print secrets. Do not modify the `.mark` fixture itself (Nicholas's handwriting). It is gitignored under `tests/fixtures/real/`.

## What is already true (do not re-discover from scratch)

A real Manta 3.31.45 sidecar is on disk:

- Mark: `/workspace/inkloop/host/tests/fixtures/real/inkloop-sample-plan.pdf.mark` (526984 bytes)
- PDF (symlink to the original sample): `/workspace/inkloop/host/tests/fixtures/real/inkloop-sample-plan.pdf` → `host/examples/inkloop-sample-plan.pdf` (81524 bytes)

I already loaded it with supernotelib 0.7.3 and ran `inkloop render`. Findings:

- Header: `markSN_FILE_VER_20260016` + `<FILE_TYPE:MARK><APPLY_EQUIPMENT:N5>`. This signature is **already** in `SupernoteXParser.SN_SIGNATURES` in 0.7.3, so `load_notebook(..., policy='strict')` succeeds. Loose fallback is still required as a safety net.
- Footer keys are `PAGE1`, `PAGE2`, `PAGE3` (1-based PDF page numbers). All three pages have ink on `MAINLAYER` (RATTA_RLE), 1920×2560.
- Existing `load_mark` returns `status=ok`, `has_marks=True`, 3 pages of RGBA ink. `inkloop render` already writes a full review dir.
- **Ink alignment is already visually correct** on all three composited pages (circle sits on `.mark` and `default 90 s` and `state.sqlite`; table-row arrows line up with the rows). Do **not** change the 0.24 scale / placement math unless a test you add proves a real offset. If you touch compositing, re-check alignment.
- On-device handwriting text is **not** in this file: every page has `RECOGNSTATUS=0`, `RECOGNTEXT='0'`, `get_recogn_text() is None`. Do not call any paid API. Do not add tesseract/cloud OCR in this pass. If you find any other supernotelib field with recognizer output I missed, include it in the manifest/marks.md; otherwise leave `handwriting` null and document that.

## Why the test does not pass yet

`tests/test_render.py` only does `FIXTURES.glob("*.pdf.mark")`, which does **not** see `fixtures/real/`. `pytest -k real_fixture` is skipped. Fix discovery (also update `tests/fixtures/README.md`). Keep `tests/fixtures/real/` gitignored.

## What to change

1. **Discovery + stronger `test_real_fixture_renders`**
   - Find `*.pdf.mark` under `tests/fixtures/` and `tests/fixtures/real/` (not deeper, so we don't pick up an outbox).
   - Resolve the paired PDF (`foo.pdf.mark` → `foo.pdf`, including a symlink).
   - Assert: load succeeds (strict or loose), `screen_size==(1920,2560)`, `build_review` status written, `annotated.pdf`, `pages/p00N.png` for every marked page, `manifest.json` (schema `inkloop.review.v1`), `marks.md` non-empty, at least one region. This fixture has marks on all 3 pages — assert that.
   - Do not require a specific region count if you retune clustering, but require a sane minimum (this document has clearly distinct annotations on each page).

2. **Improve region split + summary (the actual quality gap)**
   Visual inspection of `/workspace/inkloop/reviews/inkloop-sample-plan/pages/p00{1,2,3}.png` shows these distinct annotations:

   Page 1:
   - Circle around the word `.mark` in the Goal, with an arrow to a right-margin note ("build a /explain-html").
   - A bracket on the first Context paragraph, with a margin note ("maybe also poll?").
   - An underline / arrow under "manual sync" / "afford a quiet period", with a margin note ("other options? automate?").
   - Circle around "default 90 s" in Approach item 2, with a long margin note (30 s / when watch is running).

   Page 2:
   - Circle around `state.sqlite` in the Checklist, with a margin note ("where does this live?").

   Page 3:
   - Three right-margin arrows pointing at the table rows (suggested 30s / 5min / 60s). These may reasonably be one region or three; prefer three if the strokes are separate, one grouped "margin notes on the settings table" if they merge.

   Today's `marks.md` is weak because dilation/merge glues a body-text mark to its margin note via the connecting arrow, so kinds fall through to `[mark]` and `anchor_text` becomes a jumble of fragments from several lines (e.g. `"into exthe .mark old revi"`).

   Please:
   - Stop merging a compact mark over the body text with a far-away margin blob just because a thin arrow connects them (or split such a component into body + margin parts, still linking them in the summary if you can). Do not break the existing synthetic region tests; update them if a documented rule changes.
   - Prefer `circle` / `underline` / `bracket` / `margin_note` over generic `mark` when the geometry is clear (the current circle test is too strict once the bbox includes the arrow and note).
   - Anchor text should be the printed line(s) the mark actually sits on, not mid-word fragments from every overlapping line. Keep section headings.
   - `marks.md` should be paste-ready for an AI, mapping each mark to a section + the line it touches. Handwriting remains unrecognized (say so once, don't invent text).

3. **Re-render** the fixture to `/workspace/inkloop/reviews/inkloop-sample-plan/` (overwrite) after your changes, so the pages/crops/marks.md/manifest.json are the improved output. Also write a short addendum in `host/IMPLEMENTATION-NOTES.md` under a "Real 3.31.45 fixture" heading: signature, page-key confirmation, no recognizer text, what you fixed.

4. **Run the whole suite**: `cd /workspace/inkloop/host && uv run pytest`. All previously passing tests must still pass; `test_real_fixture_renders` must run (not skip) and pass.

Work only under `/workspace/inkloop`. Do not upload to Dropbox. Do not copy the `.mark` out of `tests/fixtures/real/` into a tracked path.
