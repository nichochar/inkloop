# Real `.mark` fixtures (M0)

Most tests use a **synthetic** `.mark` written by `tests/synthmark.py`, which supernotelib 0.7.3 parses through its normal `load_notebook` path.

A real Chauvet 3.31.45 pair lives in `tests/fixtures/real/`, which is **gitignored**. Don't copy device `.mark` files into a tracked path, and don't edit them.
- `real/inkloop-sample-plan.pdf.mark`: real handwriting on all 3 pages, signature `SN_FILE_VER_20260016`.
- `real/inkloop-sample-plan.pdf`: a symlink to `examples/inkloop-sample-plan.pdf`.

`test_real_fixture_renders` discovers `*.pdf.mark` in this folder **and** in `real/` (not deeper). It pairs each one with `<name>.pdf` (a symlink is fine) and builds a full review. For `inkloop-sample-plan.pdf.mark` it also checks the expected mark/note pairings (`EXPECTED_PAIRS` in `tests/test_render.py`): kinds, anchor substrings, sections, and one pair crop per note. It never asserts handwriting text, because the sidecar has no recognizer text and inkloop doesn't OCR.

## Adding a real fixture

1. On the Manta, open a plan PDF from `Document/Plans/` and annotate it: a strike-through, an X over a block, a bracket with a margin note, an underline.
2. **Close the document**, then tap sync.
3. Copy **both** files from Dropbox into this folder, keeping the names paired:
   ```
   tests/fixtures/real/<name>.pdf        (or tests/fixtures/<name>.pdf)
   tests/fixtures/real/<name>.pdf.mark
   ```
   The `.mark` is matched to its PDF by filename only.
4. Optionally add an untouched sidecar (one written by just opening a PDF) as `<other>.pdf.mark` next to its PDF. The test then checks that it's reported as "no marks".
5. Run:
   ```bash
   cd host
   uv run pytest tests/test_render.py -k real_fixture -v
   # and inspect the output by hand:
   uv run inkloop render tests/fixtures/<name>.pdf tests/fixtures/<name>.pdf.mark --out /tmp/review
   ```
   Open `/tmp/review/pages/p001.png` and `annotated.pdf`. The ink should line up with the device view within ~3 px (M2 exit criterion). Then read `/tmp/review/summary.md`: each handwritten note should be listed under the body mark it points at, with a `crops/pNNN-pair-….png` that shows both.
6. If the annotations should be regression-tested, add an entry to `EXPECTED_PAIRS` in `tests/test_render.py`.

## If parsing fails

- `MarkParseError ... (strict and loose)`: supernotelib doesn't recognize the file. Check the first 24 bytes (`xxd -l 24 file.pdf.mark`) for the `SN_FILE_VER_…` signature, and compare with `supernotelib/parser.py::SupernoteXParser.SN_SIGNATURES`.
- Ink lands on the wrong page: check the footer `PAGE…` keys (see the comment in `inkloop/markrender.py`).
- Fallbacks (PLAN.md §3): read the obsidian-supernote-annotations decoder for format knowledge (GPL; don't vendor it), or use the device-native Export into `EXPORT/`.
