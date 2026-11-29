# inkloop M0/M1 scaffold — implementation brief

You are Claude Opus. Implement the inkloop host Python package. You write all the code. Work only under `/workspace/inkloop`. Do not put source in any folder named `dist`, `build`, `out`, `coverage`, `target`, or a dot-cache such as `.cache` or `.next` (ephemeral on this box).

Read `/workspace/inkloop/PLAN.md` first and follow it. This brief is the scoped v1 slice for this session (M1 push + M0 prep + transport interface). Do not build the React Native plugin (M4). Do not create a Dropbox app, OAuth token, or any credential file.

## Environment (already installed)

- Python 3.13, `uv` 0.13.9, typst 0.15.1 at `/usr/local/bin/typst`, pandoc 3.1.11.1
- Target stack from the plan: Python package managed by `uv`, `supernotelib` 0.7.3, PyMuPDF, Pillow, numpy, scipy, httpx, dropbox SDK (for the API transport impl only — no live auth), pytest

## Repo layout to create

Keep existing files (`PLAN.md`, `BRIEF.md`, `prior-research/`, `research-notes/`, `briefs/`, `run-opus-plan.sh`). Add:

```
inkloop/
  host/                      # Python project root (uv)
    pyproject.toml
    README.md
    inkloop/
      __init__.py
      cli.py
      typeset.py
      dropbox_io.py          # transport interface + impls
      watcher.py             # skeleton OK; no live longpoll without creds
      markrender.py
      regions.py
      summarize.py
      outbox.py
      webhook.py             # HMAC signer + poster; optional URL
      state.py
      config.py
      placement.py           # aspect-fit math (screen px ↔ PDF pt)
    templates/plan.typ
    tests/
      fixtures/              # empty dir + README explaining how to drop a real .pdf.mark
      test_typeset.py
      test_render.py
      test_regions.py
      test_outbox.py
      test_watcher.py
      test_placement.py
      test_config.py
    examples/
      inkloop-sample-plan.md
  schemas/review.v1.json
  deploy/inkloop.service     # can be a stub unit file
  host/docs/dropbox-credentials.md
```

Package name: `inkloop`. Console script: `inkloop = inkloop.cli:main`.

## 1. `inkloop push <plan.md>` (M1 typesetting)

Typeset markdown → PDF with typst at the **Manta 3:4 page size**.

- Page: **460.8 × 614.4 pt** (6.4 × 8.533 in, 1920×2560 @ 300 dpi)
- Margins: **36 pt left/top/bottom, 110 pt right** (wide right margin for handwriting)
- Body: 11–12 pt high-contrast serif (e.g. typst's built-in Libertinus or similar; dark text on white; no mid-grey body text)
- Code blocks: monospaced, very light tint background (e-ink dithers mid-greys — keep fills extremely light, strong contrast for text)
- Headings clearly heavier than body, not huge
- Running header: title + short doc id
- Footer: "Page n of N"
- PDF outline from headings
- `doc_id` in the filename AND PDF metadata `/Subject` (and `/Title` from the plan title)
- Default output filename if the user doesn't pass `--out`: `YYYY-MM-DD--<slug>--<doc_id>.pdf` (slug from title or stem). Also support writing a caller-specified path.
- CLI: `inkloop push <plan.md> [--out PATH] [--title TITLE]`. In this session, **do not upload to Dropbox**. `push` writes the PDF locally. If a Dropbox upload hook exists, it must no-op (or error clearly) when no credentials are configured.
- Pipeline: pandoc markdown → typst, then `typst compile` with `templates/plan.typ`. Keep the typst template readable and parameterized (title, doc_id, page size, margins).
- Handle common markdown: headings, paragraphs, lists, task lists/checklists, fenced code blocks, block quotes, horizontal rules, inline code, emphasis. Tables if easy.
- After implementing, generate:
  - `/workspace/inkloop/host/examples/inkloop-sample-plan.md` — a realistic short coding-agent plan (not a toy lorem ipsum). Include: a title, a 2–3 sentence goal, 3–4 sections (e.g. Context, Approach, Checklist, Risks), a markdown checklist with 5–7 items, and at least one fenced code block (a small Python or TypeScript snippet). Theme it around something an engineer would actually annotate, e.g. adding debounce + idempotency to a file watcher.
  - Compile it to `/workspace/inkloop/host/examples/inkloop-sample-plan.pdf`
  - Also emit `/workspace/inkloop/host/examples/inkloop-sample-plan-page1.png` — render page 1 of the PDF at a readable resolution (at least ~1200 px on the long edge, ideally the native 1920×2560) using PyMuPDF, for visual review.

## 2. `.mark` parsing + render + outbox (M0 prep)

We do **not** yet have a real Chauvet 3.31.45 `.mark` file. Build the pipeline so it is ready the moment one appears. Do not invent a proprietary `.mark` parser if supernotelib can do it.

### markrender.py

- Load with `supernotelib` 0.7.3. Inspect the installed package (and its tests/source) before coding. Try the documented `load_notebook` path first.
- If a strict parse fails, retry with `policy='loose'` if the library supports it (the plan calls this out). If the kwarg name differs, use whatever the library actually exposes and comment it.
- Extract per-page mark-layer bitmaps (Manta is 1920×2560, `APPLY_EQUIPMENT == 'N5'`). Ink on transparent.
- **Ignore empty `.mark` files** (the device writes an empty sidecar just from opening a PDF). Detect empty/no-stroke files and return a clear "no marks" result without throwing.
- Composite: render each PDF page at 1920×2560, alpha-composite the ink, save `pages/pNNN.png`.
- Annotated PDF: overlay each ink PNG onto the original page with PyMuPDF `insert_image`. For native 3:4 plans the scale is **0.24** (screen px → PDF pt). Still implement general `placement()` aspect-fit math in `placement.py` for foreign PDFs (page aspect-fit and centered on the 1920×2560 screen; then map mark px → PDF pt). Zoomed/landscape annotation is out of scope.
- CLI: `inkloop render <pdf> <mark> [--out DIR]`.

### regions.py + summarize.py

- From the ink alpha mask: dilate (~25 px) → connected components → bounding boxes. Merge nearby boxes, drop specks.
- Each region: `bbox_px`, `bbox_pt`, crop `crops/pNNN-rNN.png` from the composited page with ~40 px padding.
- Anchor text: PDF words overlapping `bbox_pt` (PyMuPDF `get_text("words")`), plus nearest preceding heading if available.
- Heuristic kind (labelled `"likely"`): strike, underline, crossout, bracket/margin_note, circle — cheap geometry, may be wrong.
- `marks.md`: deterministic paste-ready markdown summary as in PLAN.md §3.
- Host OCR is **off by default** (optional `ocr_command` hook only).

### outbox.py

Write `outbox/<doc_id>/<review_id>/` containing at least:

```
manifest.json        # required name; can also write review.json with the same/equivalent payload
marks.md
annotated.pdf
original.pdf         # copy of the source PDF
pages/pNNN.png
crops/pNNN-rNN.png   # if any regions
source.md            # if available
```

`manifest.json` should be a JSON object compatible with the webhook payload in PLAN.md (`schema: inkloop.review.v1`, event, review_id, doc, verdict, marks[], summary_markdown, artifacts). Use `review.draft` when there is no plugin verdict. `schemas/review.v1.json` should describe this payload.

## 3. Transport interface (no live Dropbox credentials)

The host daemon will eventually use Dropbox `list_folder/longpoll` on `/Supernote/Document`. The MCP connector cannot give a daemon a token. Build the I/O behind an interface.

- Define a `Transport` protocol in `dropbox_io.py` (list folder, download, upload, longpoll/wait-for-changes, get a cursor). Paths are Dropbox-style (`/Supernote/...`, `/Inkloop/...`).
- **`LocalFolderTransport`**: maps a local root directory as if it were a Dropbox account root. Implement enough for tests (list, download, upload, a simple "changes since cursor"/mtime poll). This is how we test the watcher without credentials.
- **`DropboxApiTransport`**: implement against the official `dropbox` Python SDK. It must:
  - Accept a token *provider* (callable or path to a 0600 file). **Do not create, prompt for, or write any token.** If no token is configured, constructing/using it raises a clear `CredentialsNotConfigured` error.
  - Enforce a **code-level path allowlist**. Default allowlist:
    - `/Supernote` (and children) — device sync tree
    - `/Inkloop` (and children) — host outbox + archived sources
  - Reject any path outside the allowlist (reads, writes, list, longpoll cursors). Normalize paths (no `..`, case-insensitive like Dropbox, NFC) before checking.
  - Never list `/` recursively. Longpoll should be scoped to an allowlisted path (e.g. `/Supernote/Document`).
- `watcher.py`: a skeleton that uses the transport, debounces (~90 s quiet period from the plan), ignores empty `.mark` files, and calls render + outbox. A 10-minute full-scan safety net should be represented in the design even if the loop isn't fully production-hardened. Persist cursor in sqlite via `state.py` when possible. Must be testable with `LocalFolderTransport`.

### Credentials doc (required)

Write `host/docs/dropbox-credentials.md` explaining, without creating anything:

- The Manta syncs into `/Supernote` at the **account root**, so a Dropbox **App Folder** app cannot see it. A "Full Dropbox" app is required for the daemon.
- Dropbox **cannot folder-scope** a full-access token. Scoped permissions (`files.content.read`, `files.content.write`, `files.metadata.read`) are account-wide.
- Safest mitigations we will use (and have already encoded):
  1. Code-enforced path allowlist (`/Supernote`, `/Inkloop` only).
  2. Refresh token stored only on the box in a 0600 file, never in the repo, chat, or env that gets logged.
  3. A later `inkloop auth` command (do not implement the OAuth dance in this pass beyond a stub that explains what's missing).
  4. No recursive listing at account root.
- What Nicholas would eventually do: create a private Dropbox app ("Full Dropbox", the file scopes above), run `inkloop auth`, approve in a browser, paste the code. App secret/token never pasted into chat.
- Do not recommend sharing his personal Dropbox password or copying tokens out of the MCP connector.

## 4. Tests (must pass)

Write unit tests that do **not** require a real `.mark` file or Dropbox credentials:

- Typeset: `inkloop push` on the sample (or a smaller fixture md) produces a PDF of the right page size (460.8 × 614.4 pt), has a PDF outline, and metadata Subject/Title. Optionally assert page count >= 1.
- Placement: native 3:4 page → scale 0.24, no letterboxing; a foreign letter/A4 page gets aspect-fit + centering math that you assert numerically.
- Regions: synthesize an ink-alpha image with a few blobs (strike-like wide thin rect, a margin blob, a speck) and assert merge/drop/speck-filter and bbox counts are sane.
- Render compositing: given a small PDF page and a synthetic transparent ink PNG, the annotated PDF/PNG is produced and ink is actually present (e.g. some pixels changed).
- Empty mark: a zero-byte or clearly empty mark file is ignored / "no marks" without a crash.
- If you can construct a minimal/fake object that supernotelib accepts, great; if not, stub the supernotelib load at the boundary and test everything downstream. Document in `tests/fixtures/README.md` how to drop a real `<name>.pdf.mark` later and which test to run.
- Outbox: writing a review dir produces `manifest.json`, `annotated.pdf`, and `pages/`.
- Transport: `LocalFolderTransport` list/download/upload/cursor works. `DropboxApiTransport` **rejects** paths outside the allowlist (you can test this without a token if the allowlist check runs before API calls; also test that missing creds raises `CredentialsNotConfigured`).
- Watcher: using a local folder, a new non-empty `.mark` (even a dummy non-empty file with the render step stubbed) triggers one outbox write; a second identical hash is a no-op; empty `.mark` is ignored.

Use pytest. Add a `uv` test extra or dev dependency on pytest.

## 5. How to work

- Create the uv project under `/workspace/inkloop/host`, add dependencies, implement, and run tests until they pass.
- `uv sync` / `uv run pytest` etc. are expected.
- Do not print, invent, or write secrets. No `.env` with fake tokens that look real.
- Do not use `ANTHROPIC_API_KEY`. Do not call out to Dropbox.
- If supernotelib's mark-file API is awkward, inspect its source and adapt; comment assumptions.
- When finished, leave a short `host/IMPLEMENTATION-NOTES.md` listing what was built, test command, known gaps (real `.mark` fixture, Dropbox creds), and the exact paths of the sample PDF and page-1 PNG.

Run the tests yourself before exiting. If typst/pandoc/python tools fail, fix or report the exact error.
