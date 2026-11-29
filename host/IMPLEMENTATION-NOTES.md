# Implementation notes: M1 push + M0 prep + transport (2026-11-27)

## Built
- `inkloop push`: pandoc (gfm) → typst using `templates/plan.typ`. The page is 460.8×614.4 pt with margins of 36 pt (left/top/bottom) and 110 pt (right). Body is 11.5 pt Literata. Code blocks are JetBrains Mono, without ligatures or syntax colours, on a luma(246) tint. Task lists render as checkboxes, and GFM tables are supported. The running header shows the title and doc id from page 2 on; the footer shows "Page n of N". The PDF outline comes from the headings. `/Subject` = doc_id, `/Title` = plan title, and `/Keywords` holds the rev and source sha. The default filename is `YYYY-MM-DD--slug--docid.pdf` in `~/inkloop/plans/`. `--upload` exits 3 with a clear message when no credentials are configured.
- `markrender.py`: `supernotelib.load_notebook(policy='strict')` with a fallback to `policy='loose'`. MARK layers are rendered on a transparent background via `ImageConverter` with `BGLAYER` invisible. Zero-byte, no-page, and no-ink marks all return `status="empty"`. Pages are composited at 1920×2560, and `annotated.pdf` is built with `insert_image` (0.24 pt/px for native pages; letterboxed pages are cropped to the content rect).
- `placement.py`: general aspect-fit and centering math.
- `regions.py`: separable 25 px dilation → connected components → tight ink bboxes → merge (gap ≤ 20 px) → speck filter. Crops get 40 px padding. Anchor text comes from `get_text("words")` (soft hyphens re-joined), and the section from the outline. Kinds are labelled `likely`: strike, underline, crossout, circle, bracket, margin_note, mark.
- `summarize.py` (`marks.md`), `outbox.py` (atomic review dir, `manifest.json` plus an identical `review.json`, `original.pdf`, `pages/`, `ink/`, `crops/`, `source.md`), and an optional `ocr_command` hook (off by default).
- `webhook.py`: HMAC-SHA256 `X-Inkloop-Signature`, retry with backoff, and `delivery.ok`/`delivery.failed` markers. The URL is optional.
- `dropbox_io.py`: a `Transport` protocol, `LocalFolderTransport`, and `DropboxApiTransport` (SDK, lazy credentials, `CredentialsNotConfigured`). Both enforce the path allowlist (`/Supernote`, `/Inkloop`) with NFC, case-insensitive, no-`..` normalization, scope-wrapped cursors, and symlink re-checks.
- `watcher.py`: 90 s debounce per path, empty-sidecar skip, idempotency on (doc_id or path, sha256, request), the cursor persisted in sqlite (`state.py`), and a 10-minute full scan (also run on first start). It never writes under `/Supernote`.
- `schemas/review.v1.json`, `deploy/inkloop.service` (stub), `docs/dropbox-credentials.md`.

## Test
```bash
cd /workspace/inkloop/host && uv run pytest
```
Current result: 73 passed, 1 skipped (the real-fixture test, which skips until a real `.mark` is added).
`tests/synthmark.py` writes minimal X-series `.mark` files that supernotelib really parses, so the loader is tested without stubs. Both the strict path and the `loose` path (unknown future signature) are exercised.

## Known gaps
- **No real Chauvet 3.31.45 `.mark` yet.** The page mapping (footer `PAGE<nnnn>` = 1-based PDF page) and the RLE colour codes are unverified on device. Drop a pair into `tests/fixtures/` (see the README there).
- **No Dropbox credentials.** `DropboxApiTransport` is only tested against fakes. `inkloop auth` is a stub. `push --upload` and `watch` with `transport="dropbox"` will error until it exists.
- The watcher loop isn't production-hardened: no jittered reconnects, the 24 h webhook retry horizon isn't scheduled, and plugin request files (M4) are logged but not paired.
- Mark-kind heuristics are tuned on synthetic strokes only. Ink in the letterbox area of foreign PDFs is dropped from `annotated.pdf`. Zoomed or landscape annotation is out of scope.

## Sample output
- Markdown: `/workspace/inkloop/host/examples/inkloop-sample-plan.md`
- PDF: `/workspace/inkloop/host/examples/inkloop-sample-plan.pdf` (3 pages, doc id `ae0a8a`)
- Page 1 PNG (1920×2560): `/workspace/inkloop/host/examples/inkloop-sample-plan-page1.png`

## Addendum: real 3.31.45 fixture and summary quality (2026-11-28)

### Fixture findings
- `tests/fixtures/real/inkloop-sample-plan.pdf.mark` (gitignored; real handwriting on 3 pages) parses with supernotelib 0.7.3 under `policy='strict'`. The signature `SN_FILE_VER_20260016` is already supported, so no loose fallback is needed.
- The footer keys `PAGE1`–`PAGE3` are confirmed to be **1-based** PDF page numbers. Ink placement (0.24 pt/px, no offset) lines up visually, so placement and compositing are unchanged.
- There's no recognizer text (`RECOGNSTATUS=0`, `get_recogn_text()` is None). `handwriting` stays null, and host OCR stays off.

### What changed (`regions.py`, `summarize.py`, `outbox.py`)
- **Region split.** The 25 px dilation used to merge a body mark, the arrow from it, and its margin note into one `[mark]` region. Its anchor was then a fragment of every overlapping line. `split_group` now works per pen stroke inside each group:
  1. **Circle.** A loop whose interior holds a printed word's centre. Loops are found as holes in the *dilated* ink, trying radii 6, then 12, then 20 px, because real circles are drawn open (the `default 90 s` circle has a ~30 px gap). Strokes that are mostly ring are absorbed. A straight tail that leaves the ring's band is an arrow drawn in the same stroke, and is kept out.
  2. **Strike / underline.** A thin horizontal stroke through, or just under, words. A thin stroke that leaves an existing target sideways is treated as an arrow, not a new underline. Stacked strokes merge, so double underlines work.
  3. **Bracket.** A ≥90 px vertical run at the text-column edge.
  4. **Connector.** Line-like strokes touching a target (arrows).
  5. **Note.** Everything else becomes one `margin_note` (`role="note"`), linked both ways via `links`.

  Groups with no target fall back to the old whole-group `classify`. A margin-only group is split into **rows** when each band (separated by ≥15 px of empty rows) has its own leader reaching the text edge. Page 3's three `←30s?` style notes become three notes.
- **Anchors.** `anchor_text` is now the marked words themselves (`.mark`, `default 90 s`, `manual sync`, `state.sqlite`). The new `context` holds the enclosing sentence (±10 words) in page reading order (block, line, word). It stops at sentence punctuation or at a short (ragged) line, so it doesn't run across checklist items. Soft hyphens are never cut. A free-standing margin note anchors to the lines beside it, widened to their whole block when it's small (a table row). Words are joined in block/line/word order, which fixes the old `"into exthe .mark old revi"` interleaving.
- **Pair crops.** `crops/pNNN-pair-rAA-rBB.png` shows each note together with its target and the target's full printed line(s). Free-standing notes get `crops/pNNN-pair-rNN.png` with the row beside them. Per-region crops `pNNN-rNN.png` are still written. In the manifest, each mark gains `role`, `links`, `context` and `pair_crop`, and `artifacts` gains `pair_crops` and `summary_md`. The schema allows the extra fields.
- **`summary.md`.** This is the paste-ready summary. Each body mark is listed with its words and sentence, and its note is a sub-bullet pointing at the pair crop. The summary says plainly that handwriting is not transcribed. `marks.md` is an identical copy, kept for compatibility, and `summary_markdown` in the manifest has the same text.

### Real fixture result (`/workspace/inkloop/reviews/inkloop-sample-plan/`)
- **p.1:** a circle on `.mark`, the bracket on "The Manta writes…" (Context), an underline on `manual sync`, and a circle on `default 90 s` (Approach). Each is linked to its margin note.
- **p.2:** a circle on `state.sqlite` (Checklist), linked to its note.
- **p.3:** three margin notes on the `debounce_seconds` / `full_scan_interval_seconds` / `longpoll_timeout_seconds` rows.

These are asserted in `test_real_fixture_renders` (`EXPECTED_PAIRS`).

### Tests
`uv run pytest`: 125 passed, 0 skipped. `test_real_fixture_renders` now discovers `tests/fixtures/` and `tests/fixtures/real/`, and it runs. `test_outbox` now expects `summary.md` and the pair crop for its free-standing margin blob; this follows the documented pair-crop rule. New synthetic tests in `test_regions.py` cover an open circle with an arrow to a note, an underline with a note, and splitting rows with leaders.

### Still heuristic
The thresholds (90 px bracket run, ≤12 ink/px for "line-like", 25 px arrow proximity) are tuned on one real file at Manta scale. A note drawn without an arrow, more than 25 px from its mark, stays a separate, unlinked region. The page-1 "Goal:" text is bold body text, not a heading, so the first circle has no section.
