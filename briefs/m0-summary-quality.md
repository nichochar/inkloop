# inkloop: real-fixture test + summary quality

You are Claude Opus. Edit only the files listed under "Allowed files". Work in `/workspace/inkloop/host`. Do not touch `dist`/`build`/`out`/`target`/dot-caches. Do not create Dropbox tokens or print secrets. Do not modify the `.mark` fixture (Nicholas's handwriting). `tests/fixtures/real/` is gitignored. No OCR, no paid APIs, no tesseract — images only. Host OCR stays off.

## Allowed files (ONLY these)

- `inkloop/regions.py`
- `inkloop/summarize.py`
- `inkloop/outbox.py`
- `tests/test_render.py`
- `tests/test_regions.py`
- `tests/test_outbox.py` (only if needed for new `summary.md` / crop-pair artifacts)
- `tests/fixtures/README.md`
- `IMPLEMENTATION-NOTES.md` (add a "Real 3.31.45 fixture" / summary-quality addendum; do not rewrite the whole file)

Do **not** edit `inkloop/webhook.py`, `inkloop/config.py`, `inkloop/cli.py`, `inkloop/dropbox_io.py`, `docs/dropbox-credentials.md`, or add auth/webhook tests. A parallel job owns those.

## Fixture on disk

- Mark: `tests/fixtures/real/inkloop-sample-plan.pdf.mark` (526984 bytes)
- PDF symlink: `tests/fixtures/real/inkloop-sample-plan.pdf` → `examples/inkloop-sample-plan.pdf` (81524 bytes)

supernotelib 0.7.3 already parses `SN_FILE_VER_20260016` with `policy='strict'`. Footer `PAGE1`–`PAGE3` are 1-based. Ink alignment is already visually correct — **do not change placement / 0.24 scale** unless you prove an offset. Compositing stays as-is.

No recognizer text in the sidecar (`RECOGNSTATUS=0`, `get_recogn_text()` is None). Leave `handwriting` null. Do not invent transcriptions in `summary.md`.

## 1. Point `test_real_fixture_renders` at `tests/fixtures/real/` and make it pass

Today `tests/test_render.py` only does `FIXTURES.glob("*.pdf.mark")`, so the test skips. Discover `*.pdf.mark` under `tests/fixtures/` **and** `tests/fixtures/real/` (not deeper). Resolve the paired PDF (`foo.pdf.mark` → `foo.pdf`, including a symlink). Assert load succeeds, `screen_size==(1920,2560)`, `build_review` writes `annotated.pdf`, `pages/p00N.png` for every marked page (this fixture has marks on all 3 pages), `manifest.json`, and the new `summary.md` (keep `marks.md` as a compatibility alias or identical copy if other tests expect it).

## 2. Summary quality — ground truth from this fixture

The current pipeline merges a body mark with its margin note via the connecting arrow, so kinds fall through to `[mark]` and anchor text becomes fragments like `"into exthe .mark old revi"`.

**Required behavior:**

- Separate a compact body-text mark (circle / underline / bracket / strike) from a margin note even when a thin arrow connects them. Link each note to its target mark in the data model and in `summary.md`.
- Anchor text = the actual circled or underlined words, plus the enclosing line or sentence (not mid-word fragments from every overlapping line). Keep section headings.
- Emit **one crop image per note+target pair** (the crop must show both the marked printed text and the handwritten note, with padding). Also fine to keep individual crops; the pair crop is required and is what `summary.md` should point an AI at, so it can read the handwriting from the image. No OCR.
- Write `summary.md` in the review dir (paste-ready). Reference the pair-crop paths explicitly.

**Expected pairings on this fixture** (use as ground truth in tests; assert kinds + distinctive anchor substrings + presence of a linked note crop; do **not** assert invented handwriting strings):

Page 1:
- circle on `.mark` (in the Goal, "delivers the `.mark` sidecar") linked to the right-margin note (visually "build a /explain-html")
- Context bracket on the first paragraph ("The Manta writes `<plan>.pdf.mark`…") linked to the margin note ("maybe also poll?")
- underline on `manual sync` (the quiet-period / "device's manual sync" line) linked to the margin note ("other options? automate?")
- circle on `default 90 s` (Approach item 2) linked to the long margin note about 30s when watch is running

Page 2:
- circle on `state.sqlite` (Checklist) linked to the margin note ("where does this live?")

Page 3:
- arrows in the right margin pointing at the three settings table rows (suggested 30s / 5min / 60s). Prefer **three** separate notes, each anchored to its row (`debounce_seconds` / `full_scan_interval_seconds` / `longpoll_timeout_seconds`), each with a crop.

Do not break existing synthetic region tests; update them if a documented rule changes.

`summary.md` shape (adapt as needed, but keep it this readable):

```
# Review: <title> (doc <id>, rev N) — verdict: DRAFT

_N annotations on P pages. Handwriting is not transcribed; read it from the crop images._

## p.1 — Goal
- [circle] `.mark` in "…delivers the `.mark` sidecar…"
  - note (handwritten, not transcribed): `crops/p001-r01.png`

## p.1 — Context
- [bracket] "The Manta writes…"
  - note: `crops/p001-r02.png`
…
```

## 3. Re-render

Overwrite `/workspace/inkloop/reviews/inkloop-sample-plan/` with a full outbox layout (`annotated.pdf`, `pages/`, pair `crops/`, `manifest.json`, `summary.md`, plus existing artifacts you already emit). Use the real fixture + `examples/inkloop-sample-plan.md` as source if easy.

Add a short IMPLEMENTATION-NOTES addendum: signature already supported, page keys confirmed, no recognizer text, what you changed about region split / pair crops / summary.md.

## 4. Tests

`cd /workspace/inkloop/host && uv run pytest` — previously passing tests must still pass; `test_real_fixture_renders` must **run and pass**, including assertions for the expected pairings (kinds + anchor substrings + pair crops). If a synthetic test conflicts with the new split rule, fix the test or the rule and say why.

Do not upload to Dropbox. Do not copy the `.mark` into a tracked path.
