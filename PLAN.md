# inkloop: v1 architecture plan

*Supernote Manta ⇄ AI plan review round-trip. Written 2026-11-27.*

## TL;DR

inkloop turns an AI-written markdown plan into an e-ink-friendly PDF. The PDF goes to Dropbox `/Supernote/Document/Plans/`, and the Manta's native Dropbox sync brings it to the tablet. Nicholas marks it up with the pen and taps sync. A watcher on this Linux box sees the device's annotation sidecar (`<plan>.pdf.mark`) arrive and builds four things: a flattened annotated PDF, per-page PNGs, cropped mark regions, and a text summary of the marks. It writes them to an outbox and POSTs a JSON payload to a generic webhook. A small **"Send review"** plugin (v1, milestone M4) adds an explicit "I'm done" signal with **Approve / Revise / Comment**, plus optional on-device handwriting recognition. On-device AI chat is v2.

**PDF transport recommendation (the open question):** keep the Dropbox folder pair, with two changes to the starting view.

1. **Detect changes on the host with Dropbox API `list_folder/longpoll`.** Don't run a local Dropbox client or Dropbox webhooks. Longpoll is outbound-only, needs no public endpoint, and reacts within seconds of the tablet finishing a sync.
2. **Replace the device-side `Reviewed/` folder with a host-side outbox** (`/Inkloop/outbox/…` in Dropbox plus a local mirror). Nicholas never has to move files on the tablet. Moving files risks splitting a PDF from its `.mark`, and the "done" signal comes from the plugin instead.

Direct plugin HTTP POST is a v2 fast path, not the source of truth, because it needs a publicly reachable endpoint. Details are in §2.

Status legend used below: **[confirmed]** = read in an official doc or source code. **[community]** = third-party/open-source evidence. **[assumption]** = working assumption to verify in milestone M0.

---

## 1. Plugin system feasibility (Manta)

| Topic | Finding | Status / source |
|---|---|---|
| Firmware | Manta & Nomad **Chauvet 3.30.45** (Oct 12 2026) and **3.31.45** (Oct 20 2026) both list "Added plugin functionality" for Note & Document. Both also add sync-conflict detection and fix offsets of handwritten annotations in exported PDFs. Rollout is staged. | [confirmed] [Manta & Nomad changelog](https://support.supernote.com/en_US/change-log/changelog-for-manta-and-nomad) |
| Runtime | Plugins are React Native bundles that **PluginHost** loads. Plugin-enabled apps are **NOTE** and **DOC**. Buttons appear in the NOTE/DOC toolbar, lasso toolbar, or text-selection toolbar. Events arrive over AIDL, and the plugin calls `sn-plugin-lib` (TurboModules → Java → C++). | [confirmed] [Plugin Principles](https://docs.supernote.com/en/principle.md), [Plugin UI](https://docs.supernote.com/en/plugin-base/plugin-ui.md) |
| Toolchain | RN **0.79(.2)** must match the host. Node ≥18 and JDK 19+ are needed only if you build native code. Packaging runs `./buildPlugin.sh` (Linux/macOS) or `buildPlugin.ps1`, which outputs `build/outputs/<name>.snplg`. `PluginConfig.json` holds `name`, `pluginKey`, `pluginID` (don't change), `iconPath`, `versionCode`, `jsMainPath`, and `uses-permissions`. | [confirmed] [Environment](https://docs.supernote.com/en/environment.md), [First plugin](https://docs.supernote.com/en/first-plugin) |
| JS-only build | superclaude builds with `npm run build:plugin`. Its README says "no Android SDK is needed" because the plugin has no native code. **So this Linux box can build the plugin; no Mac is needed to build.** | [community] [superclaude](https://github.com/eternauta1337/superclaude) |
| Permissions | `plugin.permission.FILE:READ` / `FILE:WRITE` / `FILE:DELETE` are scoped to the shared folders **Document, EXPORT, INBOX, MyStyle, Note, SCREENSHOT**. `plugin.permission.INTERNET` is required for any network call. Each permission must be declared in `uses-permissions` and requested at runtime (`hasPermission` / `requestPermission`; the dialog offers "allow once" / "always" / "deny"). The private dir `…/files/plugins/<pluginID>` is always accessible. There is **no per-plugin sandbox** between plugins for shared folders. | [confirmed] [Permissions](https://docs.supernote.com/en/plugin-base/permission.md). Sandbox note from [sn-copilot](prior-research/sncopilot.md) [community] |
| Network | Allowed with `INTERNET`. Both sn-copilot and superclaude call LLM APIs directly from the tablet, including image uploads. | [confirmed] + [community] |
| Read the current doc | `PluginCommAPI.getCurrentFilePath`, `getCurrentPageNum`. `PluginDocAPI.getCurrentDocText(page)` returns the PDF text layer, `getCurrentTotalPages`, and `getLastSelectedText`. | [confirmed] [api.txt](prior-research/api.txt), [Translation guide](https://docs.supernote.com/en/plugin-base/plugin-doc/translations.md) |
| Read annotations | `PluginFileAPI.getMarkPages(filePath)` returns the indices of annotated pages. `getElements(page, path)` returns strokes and other elements for "NOTE/DOC". `generateMarkThumbnails(markPath, page, png, size)` renders a mark page. Element data is cached natively and accessed through `ElementDataAccessor`, so call `recycleElement` when done. | [confirmed] signatures. Whether `getElements` returns DOC ink with full geometry is **[assumption]** → test in M0/M4 |
| Render pages | `PluginDocAPI.generateCurrentDocImage(page, pngPath, size ≤5120, type)`. `type=1` includes text-selection highlights. **Not documented whether pen ink is included.** | [confirmed] signature. Ink inclusion is [assumption] |
| Handwriting OCR | `PluginCommAPI.recognizeElements(elements, size)` returns `string`. It works on strokes and text boxes that are still in the native cache. Language and offline behavior are undocumented. | [confirmed] signature |
| Save/flush | `PluginNoteAPI.saveCurrentNote` is **NOTE-only**. **No documented DOC save**, so a plugin cannot force the `.mark` to flush. | [confirmed] absence in [api.txt](prior-research/api.txt) |
| Trigger sync | No API to start a Dropbox/Cloud sync. | [confirmed] absence |
| Writable documents | Documents have a single layer and reject inserted TextBox/title/link elements. Strokes and geometry are OK. | [confirmed] [Element ops](prior-research/element-op.md) |

### Install: reconciling "needs Win/Mac + USB/adb" with "copy `.snplg` into MyStyle"

- **The official procedure has no adb step [confirmed].** You put `*.snplg` into the device's **`MyStyle`** folder (sn-copilot's README says "MyStyles", which is a typo). Then go to **Settings → Apps → Plugins → Add Plugin**, select the file, and install ([First plugin](https://docs.supernote.com/en/first-plugin), [Principles](https://docs.supernote.com/en/principle.md)).
- **USB is just one way to get the file into `MyStyle`.** Equivalent options: **Browse & Access** (the tablet shows a URL, you open it in any browser on the same Wi-Fi, then Upload), Supernote Cloud, the Partner app, or **Dropbox sync if `MyStyle` is a synced folder** ([Transfer files](https://support.supernote.com/transfer-files); superclaude README).
- **Where "Win/Mac + USB" comes from:** In the developer-beta era (May 2026), USB transfer was the norm. On macOS it needs an MTP tool (Android File Transfer, or [OpenMTP](https://openmtp.ganeshrvel.com/)) ([eReadersForum](https://www.ereadersforum.com/threads/supernotes-community-plugin-system-is-live-heres-what-the-installation-process-actually-involves.13564/); [Supernote transfer-files](https://support.supernote.com/transfer-files)). **adb** is the community route for sideloading **APKs** (Settings → Security & Privacy → Sideloading), not for plugins ([adonline guide](https://code.adonline.id.au/sideload-apps-onto-a-supernote-device/)). It is also useful for plugin debugging (logcat) **[assumption]**: the SDK docs don't describe a device-debug workflow.
- **What Nicholas actually needs:** none of Mac, USB, or adb for a JS-only plugin. Use Browse & Access from any browser, or Dropbox→MyStyle. **Keep the Mac as a fallback**: if Browse & Access or Dropbox doesn't surface the file in Add Plugin, connect USB and copy with OpenMTP. Use adb only if we hit a bug we can't diagnose from the plugin UI (enable USB debugging; exact menu unverified).

---

## 2. Transport: how PDFs move back and forth

### Options compared

| Option | Reliability | Latency | Setup cost | Annotations flushed before transfer? | Conflict / overwrite risk | Offline | Verdict |
|---|---|---|---|---|---|---|---|
| **A. Native Dropbox sync + host API `list_folder/longpoll`** | High. Device sync is first-party; the API is stable. | Device sync is **manual** (tap the sync icon) [confirmed]. Host sees changes ~seconds after the sync completes. | Device: Authorize + pick folders. Host: one Dropbox app + OAuth refresh token. | Depends on DOC saving the `.mark` on page turn / close. Mitigation: close the doc before syncing; plugin request file (below). | Low if the host never edits files the device owns (rules below). 3.30+ detects conflicts. | Annotate offline; uploads on the next sync. Host retries. | **Recommended for v1** |
| B. Same, but **Dropbox webhooks** instead of longpoll | Same | Same as A (the device's manual sync dominates) | Needs a **public HTTPS endpoint**, challenge echo, `X-Dropbox-Signature` HMAC, and a 10 s response limit. Payload is only account ids, so you still call `list_folder/continue` ([docs](https://docs.dropboxapi.com/dropbox-api/docs/webhooks)) | Same | Same | Same | More infra, no gain while sync is manual. Revisit if the host moves to a public server. |
| C. Same, but a **local Dropbox client** on the box | Medium. Headless Linux daemon, selective sync, partial-write races, "conflicted copy" files. | Same | Install the daemon, link the account, set selective sync | Same | Higher: a local client can write back accidentally | Same | Fallback only |
| D. Dropbox API **interval polling** (no longpoll) | High | +poll interval | Same as A | Same | Same | Same | Use as A's safety net (every 10 min) |
| E. **Plugin HTTP POST** from the device | Medium. Wi-Fi dependent, no retry queue unless we build one. | Instant on tap; no sync needed | Needs a **public HTTPS endpoint** (e.g., Cloudflare Tunnel) and an **ingest token stored on the device**, readable by other plugins | The plugin reads in-app state (`getElements`, `recognizeElements`), so unsaved ink is probably visible **[assumption]** | None (no files are moved) | Fails offline unless queued in the private dir | v2 fast path. Not the source of truth: no raw `.mark`, and "ink in `generateCurrentDocImage`" is unverified. |
| F. **USB/adb pull** | High | Whenever plugged in | Cable plus host machine, adb setup | Yes, if the doc is closed | Low | N/A | Dev/debug only |
| G. **Supernote Cloud** (auto-sync [confirmed](https://support.supernote.com/supernote-cloud-auto-sync)) / **Private Cloud** / **NetVirtualDisk (WebDAV)** / **Partner app** | Cloud: high. Private/WebDAV: unclear device-side sync semantics ([blog](https://supernote.com/blogs/supernote-blog/private-cloud-for-data-sovereignty-serverlink-for-remote-files-control-via-webdav)) | Cloud auto-sync is **the only automatic sync** documented | No public Supernote Cloud API (only unofficial clients). Private Cloud means self-hosting. Partner app needs a phone in the loop. | Same | Same | Same | Out (Dropbox already decided). Note: auto-sync is the one thing Dropbox gives up. |

### Recommendation (v1)

**A + D:** native Dropbox sync on the Manta, and a host daemon using `files/list_folder/longpoll` (on `notify.dropboxapi.com`, timeout 30–480 s ([Dropbox forum, files.stone](https://www.dropboxforum.com/discussions/101000014/dbfilesuserauthroutes-listfolderlongpolltimeout-is-timing-out/222429))) on a cursor for `/Supernote/Document`. A 10-minute full `list_folder/continue` acts as a safety net. Reference: [Dropbox HTTP API docs](https://www.dropbox.com/developers/documentation/http/documentation).

**Ownership rules (avoid conflicts):**
1. The host only **creates** new PDFs in `Plans/`. **It never overwrites a PDF that has been delivered.** A `.mark` is bound to its PDF by filename only, so replacing the PDF would mis-align or orphan the ink [community, [obsidian-supernote-annotations](https://github.com/JUNSKIx1/obsidian-supernote-annotations)]. A revised plan ships as a new file (`…--v2.pdf`).
2. The host **never writes, moves, or deletes** `*.mark` files or anything else under `/Supernote/`. There are two exceptions: new plan PDFs, and the single host-owned file `Document/Inkloop/status.json`, which the device only reads.
3. Outputs go **outside** `/Supernote/` (`/Inkloop/outbox/`), so they never sync back to the tablet.
4. Archiving (moving reviewed plans off the device) is a manual device action in v1 and plugin-assisted in v2.

**Done-signal and flush strategy:**
- **v1.0 (no plugin):** every new `.mark` content hash for a plan, after a 90 s quiet period, produces a **`review.draft`** event written to the outbox. Drafts are posted to the webhook only if `post_drafts=true`.
- **v1 (M4 plugin):** tapping **Send review** writes `Document/Inkloop/requests/<doc_id>--<ts>.json` with the verdict, note, and optional OCR. Nicholas then taps sync, because the plugin can't trigger sync. The host pairs the request with the latest `.mark` and emits **`review.submitted`**.
- **Flush:** a plugin cannot force-save a DOC (no API). Checklist rule: **close the PDF (back to the file list) before tapping sync**. M0 measures whether the `.mark` is already current without closing. If not, the plugin's sheet says "Close the document, then sync".

### Folder layout

**On the Manta (device paths; shared storage `/storage/emulated/0/`):**
```
Document/
  Plans/                         # synced; host drops plans here
    2026-11-27--inkloop-v1--a1b2c3.pdf
    2026-11-27--inkloop-v1--a1b2c3.pdf.mark     # created by DOC app [community]
    Archive/                     # optional: move finished pairs here (PDF + .mark together)
  Inkloop/
    requests/                    # synced; written by the Send-review plugin (FILE:WRITE)
EXPORT/                          # synced; fallback: device-native "Export" of annotated PDF
MyStyle/
  inkloop.snplg                  # install-time only
```

**In Dropbox** (the device creates `/Supernote` at the Dropbox root, per the [Supernote X manual](https://ib.supernote.com/X_V2.18.29_EN.pdf). Subfolders mirroring device folder names is **[assumption]**, verified in M0):
```
/Supernote/Document/Plans/          # in  (host writes new PDFs; device owns afterwards)
/Supernote/Document/Inkloop/requests/
/Supernote/EXPORT/                  # fallback exports
/Supernote/MyStyle/                 # optional: plugin delivery
/Inkloop/sources/<doc_id>.md        # archived source markdown (never synced to device)
/Inkloop/outbox/<doc_id>/<review_id>/   # out (see §3)
```
The box keeps `~/inkloop/state.sqlite` and a local mirror of the outbox at `~/inkloop/outbox/`.

---

## 3. How annotations are stored, and turning them into AI-usable output

### Storage on the Supernote
- **The PDF is not modified.** Ink goes into a sidecar **`<name>.pdf.mark`** next to the PDF, matched **by filename only**. Strokes are stored in **screen coordinates**: on the Manta, the 1920×2560 canvas with the PDF page aspect-fit and centered. Pages are keyed by PDF page number in the footer (`PAGE…`), so only annotated pages appear. The device writes an (empty) `.mark` just from opening a PDF. [community, [obsidian-supernote-annotations](https://github.com/JUNSKIx1/obsidian-supernote-annotations), GPL-3.0]
- The official help center only says "to see annotations applied to the PDF, you need to export them": More (⋯) → Export → handwriting *original/vector* → color → pages ([help](https://support.supernote.com/contents-bookmarks-and-annotations)). The exported file's destination (`EXPORT/`) is **[assumption]**.
- **supernotelib 0.7.3** (Apache-2.0, the library behind `supernote-tool`) parses `.mark` files. I inspected the source this session: the parser reads a 4-byte file type, and the converter has a mark-file path (`_get_mark_layer_visibility`, layers of type `MARK`). It knows the Manta (`APPLY_EQUIPMENT == 'N5'`, 1920×2560). **Not yet run on a 3.31.45 `.mark` [assumption].** The README documents only `.note` conversion ([supernote-tool](https://github.com/jya-dev/supernote-tool), [PyPI](https://pypi.org/project/supernotelib/)).
- Conflicting/uncertain evidence: no official `.mark` spec exists. **Working assumption for v1:** supernotelib renders the mark layer as a transparent 1920×2560 bitmap per annotated page, and we composite it ourselves. **Fallback 1:** the obsidian-supernote-annotations decoder (JS, GPL; read it for format knowledge, don't vendor it). **Fallback 2:** device-native Export into `EXPORT/`, which the host then rasterizes. That fallback loses region detection but keeps the round-trip working.

### Design choice that removes most coordinate pain
Typeset plans at the **Manta's 3:4 aspect ratio**: page **460.8 × 614.4 pt** (6.4 × 8.533 in, 1920×2560 @ 300 dpi). Then aspect-fit equals full-screen, there's no letterboxing, and screen px → PDF pt is a single scale factor of 0.24. The general `placement()` aspect-fit math is still implemented for foreign PDFs. Zoomed or landscape annotation is out of scope for v1 **[assumption: the .mark stores un-zoomed page coordinates]**.

### Host render pipeline (Python, per review)
1. **Parse:** `supernotelib.load_notebook(mark)` → for each annotated page, mark-layer bitmap (1920×2560, ink on transparent).
2. **Pages:** render the PDF page at 1920×2560 (PyMuPDF / pypdfium2), alpha-composite the ink, and save `pages/p004.png`. Pages without marks are included only if `all_pages=true`.
3. **Annotated PDF:** overlay each ink PNG onto the original page with PyMuPDF `insert_image` (scale 0.24). Text stays selectable, and the ink is a raster layer. Vector ink is v2 (supernotelib vector/potrace path, slow).
4. **Regions:** use the ink alpha mask → dilate (~25 px) → connected components → bounding boxes. Merge nearby boxes and drop specks. Each region gets `bbox_px`, `bbox_pt`, and a crop `crops/p004-r02.png` taken from the composited page with 40 px padding, so the crop shows ink *and* underlying text.
5. **Anchor text:** extract PDF words inside or overlapping each `bbox_pt` (PyMuPDF `get_text("words")`). That's the printed text the mark refers to. Also record the nearest preceding heading, using the PDF outline we generate.
6. **Heuristic kind** (labelled `"likely"`): `strike` (thin, wide, through the word mid-line), `underline` (below the baseline), `crossout` (X across a block), `bracket`/`margin_note` (in a margin, low text overlap), `circle`. This is cheap geometry, and it's useful for the summary even when wrong.
7. **Handwriting text (optional):**
   - **On-device (preferred, free, private):** the M4 plugin calls `getElements(page, path)` → clusters strokes by bbox → `recognizeElements` per cluster → writes `{page, bbox_px, text}` into the request JSON. The host joins by bbox IoU.
   - **Host-side (optional, off by default):** a configurable `ocr_command` hook that receives a crop path and returns text. Nicholas can plug in any vision model or local OCR. No vendor is hard-wired.
8. **Summary (`marks.md`):** one deterministic, paste-ready markdown file, e.g.:
   ```
   # Review: Zero-config testing (doc a1b2c3, rev 1) — verdict: REVISE
   ## p.4 — Principles
   - [crossout] block "jest.mock('react-native/Libraries/Utilities/PixelRatio') … already routes through DeviceEventEmitter."
   - [bracket + note "rewrite"] "1. Inert when incidental, honest when the subject. …"
   - [strike] "The preset already does this once: a DeviceInfo mock …"
   ```
   (The example mirrors the [inspiration tweet](https://x.com/huntie/status/2126278478295109862) photos in `prior-research/a.jpg`/`b.jpg`.)

### Outbox artifacts (`/Inkloop/outbox/<doc_id>/<review_id>/`)
```
review.json        # payload below
marks.md           # text summary (paste into any chat)
annotated.pdf      # clean exported PDF: original + flattened ink
original.pdf       # as delivered
source.md          # plan markdown it came from
pages/p004.png     # annotated pages (1920x2560)
crops/p004-r01.png # one per mark region
```

### Webhook payload (`POST`, `Content-Type: application/json`, header `X-Inkloop-Signature: sha256=<HMAC(body)>`)
```json
{
  "schema": "inkloop.review.v1",
  "event": "review.submitted",
  "review_id": "a1b2c3-r1-20261127T1130Z",
  "doc": {"id": "a1b2c3", "title": "Zero-config testing", "revision": 1,
          "pdf_path": "/Supernote/Document/Plans/2026-11-27--zero-config--a1b2c3.pdf",
          "source_sha256": "…", "pages": 14},
  "verdict": "revise",
  "note": "optional typed/recognized overall comment",
  "marks": [
    {"page": 4, "region": 2, "kind": "crossout", "kind_confidence": "likely",
     "bbox_pt": [31.2, 18.0, 420.5, 110.3], "bbox_px": [130, 75, 1752, 460],
     "anchor_text": "jest.mock('react-native/Libraries/Utilities/PixelRatio') …",
     "section": "Principles", "handwriting": null,
     "crop": "crops/p004-r02.png"}
  ],
  "summary_markdown": "…contents of marks.md…",
  "artifacts": {
    "annotated_pdf": {"dropbox_path": "/Inkloop/outbox/…/annotated.pdf", "url": "https://… (4h temporary link, optional)"},
    "pages": [{"page": 4, "dropbox_path": "…/pages/p004.png"}]
  }
}
```
Large binaries are referenced, not inlined. Temporary links come from Dropbox `files/get_temporary_link`. An `inline_images=true` option base64-embeds crops for receivers that can't fetch.

---

## 4. End-to-end pipeline

```
plan.md ──inkloop push──▶ typeset (pandoc → Typst, 3:4 page, wide right margin)
        ──▶ Dropbox /Supernote/Document/Plans/<date>--<slug>--<id>.pdf   (+ /Inkloop/sources/<id>.md)
        ──(Nicholas taps sync)──▶ Manta: annotate in DOC ─▶ [Send review] ─▶ close doc ─▶ tap sync
        ──▶ Dropbox: <pdf>.mark (+ Inkloop/requests/<id>--<ts>.json)
        ──longpoll──▶ inkloop watcher (box, systemd)
        ──▶ render (supernotelib + PyMuPDF) ─▶ regions/summary ─▶ outbox (Dropbox + local)
        ──▶ POST generic webhook (HMAC-signed, retried)
```

- **Typesetting:** pandoc markdown → **Typst** template (`templates/plan.typ`). Page 460.8×614.4 pt. Body 11–12 pt high-contrast serif. Margins: 36 pt on the left and 110 pt on the right for pen notes. Code blocks in mono with a very light tint (avoid mid-greys, which dither on e-ink). Running header (title + doc id), "Page n of N", and a PDF outline from headings. The `doc_id` goes in both the filename and the PDF metadata (`/Subject`). The filename carries the id so renames are detectable.
- **Identity & state:** `doc_id` = 6-char hash of the source and a timestamp. sqlite tables: `docs(doc_id, revision, dropbox_path, source_sha, page_count)`, `seen(path, rev, content_hash)`, `reviews(review_id, doc_id, mark_hash, request_path, status, posted_at, attempts)`. Processing is **idempotent on (doc_id, mark content_hash, request file)**.
- **Detection:** longpoll on the `/Supernote/Document` cursor (recursive). When `changes=true` comes back, call `list_folder/continue`, filter for `Plans/*.pdf.mark` and `Inkloop/requests/*.json`, wait out the debounce window, then download. Honor `backoff`. Unknown `.mark` files (PDFs not created by inkloop) are processed too, with `doc_id = null`.
- **Delivery:** outbox write first (durable), then webhook POST with exponential retry up to 24 h. Failures leave a `delivery.failed` marker in the outbox. **Webhook URL is optional**: with no URL set, the outbox-only mode still works.
- **Dropbox auth (no secrets in repo):** create a Dropbox **scoped app with "Full Dropbox" access**. *App folder* access can't see `/Supernote` at the root. Scopes: `files.metadata.read`, `files.content.read`, `files.content.write`. Do the OAuth code flow with `token_access_type=offline` to get a **refresh token**. Store the refresh token and app key in a box-local secrets file (`~/.config/inkloop/secrets.env`, mode 0600, git-ignored) or in the host's Dropbox connector, if that's how it gets connected. Store the webhook HMAC secret the same way.

---

## 5. Plugin value vs pure pipeline, and v1/v2 scope

**Where the plugin adds real value:**
- An explicit **done signal** plus **verdict** (Approve / Revise / Comment) instead of guessing from sync timing.
- **On-device handwriting recognition** (`recognizeElements`) for margin notes. It's free, private, and avoids a host OCR vendor.
- Reminding Nicholas to **close the doc and sync**. It can also show the last delivery status by reading a status file the host writes to `Document/Inkloop/status.json` (still a host write under `/Supernote`, but a file only the host owns).

**What the plugin should *not* do in v1:** rendering, PDF export, or webhook delivery. The host does those deterministically from the synced files.

**v1 (ship fast)**
- Host: `push`, `render`, `watch` (longpoll), outbox, generic webhook, `marks.md`.
- Plugin **"Send review"** (DOC toolbar button): sheet with **Approve / Revise / Comment** and an optional typed or handwritten (recognized) note. It writes the request JSON. Permissions: `FILE:READ`, `FILE:WRITE`. No `INTERNET` in v1, so the device holds no secrets.
- Start the fork from superclaude's structure (MIT, JS-only build, Manta-tested). The sn-copilot code is MIT but heavier. Use it as a reference for permissions and file-config patterns.

**v2**
- Optional **on-device AI chat** (sn-copilot/superclaude-style, bring your own key) about the current plan page.
- Direct plugin **POST** fast path (option E) to a tunnel endpoint, with queue-on-offline in the private dir.
- Close the loop: AI revision → `…--v2.pdf` auto-pushed to Plans, with a "changes since v1" page.
- Plugin-assisted archive (move the PDF and `.mark` together into `Plans/Archive/`), vector ink, Dropbox webhooks if the host gets a public endpoint.

---

## 6. Milestones, repo layout, stack

| # | Milestone | Exit criteria |
|---|---|---|
| **M0** | Spike & fixtures (½–1 day, needs Nicholas ~20 min) | Firmware 3.31.45 installed. Dropbox sync shows `/Supernote/Document/Plans`. A test PDF annotated (strike, X, bracket + note, underline) yields a `.pdf.mark` in Dropbox. **Answered:** exact Dropbox paths; does the `.mark` update without closing the doc; does supernotelib parse it; where device Export writes. Hello-world `.snplg` installed via Browse & Access or Dropbox `MyStyle`. Fixtures committed to `host/tests/fixtures/`. |
| **M1** | `inkloop push` | Markdown → 3:4 PDF → Dropbox Plans. Legible on the Manta, no letterboxing, outline works. |
| **M2** | `inkloop render <pdf> <mark>` | Produces `annotated.pdf`, `pages/`, `crops/`, `marks.md`, `review.json`. Ink aligns with the device view within ~3 px on fixtures. Region count is sane on all fixtures. |
| **M3** | `inkloop watch` + outbox + webhook | systemd service. End to end: tap sync → outbox + webhook within 60 s of the sync finishing. Replaying the same `.mark` is a no-op. Survives restart (cursor persisted). Works with no webhook configured. |
| **M4** | Send-review plugin | Installed from `MyStyle`. Button in the DOC toolbar. The request JSON lands in Dropbox after sync and produces `review.submitted` with verdict and recognized note text. |
| v2 | Chat, POST fast path, revision loop | — |

**Repo layout**
```
inkloop/
  PLAN.md
  host/                      # Python 3.12, uv
    pyproject.toml
    inkloop/{cli.py, typeset.py, dropbox_io.py, watcher.py, markrender.py,
             regions.py, summarize.py, outbox.py, webhook.py, state.py, config.py}
    templates/plan.typ
    tests/{fixtures/, test_render.py, test_regions.py, test_watcher.py}
  plugin/                    # RN 0.79, TypeScript, sn-plugin-lib
    index.js  App.tsx  src/{sendReview.ts, recognize.ts, files.ts}
    PluginConfig.json  buildPlugin.sh  assets/icon.png
  schemas/review.v1.json
  deploy/inkloop.service
  research-notes/
```

**Stack:** Python 3.12, `uv`, [`dropbox`](https://github.com/dropbox/dropbox-sdk-python) SDK, `supernotelib` (Apache-2.0), PyMuPDF (AGPL; fine for personal use, swap to `pypdfium2` + `pikepdf` if that matters), Pillow, numpy + `scipy.ndimage` (connected components), `httpx` (webhook), sqlite, pandoc + Typst, systemd. Plugin: RN 0.79.2, `sn-plugin-lib`, TypeScript, built on this box.

---

## 7. Open decisions for Nicholas (ranked, max 4)

1. **Dropbox access scope.** Is a **Full-Dropbox** scoped app on his main account acceptable, or should the Manta sync to a **dedicated Dropbox account** that the box gets full access to? This is required because `/Supernote` lives at the Dropbox root and App-folder apps can't see it.
2. **Webhook target, and whether drafts post.** Which URL receives `review.submitted` (or is it outbox-only for now)? Should `review.draft` events (every sync, no plugin tap) also POST? Default: no.
3. **Host-side OCR of handwriting crops.** Off (default; on-device `recognizeElements` only), local OCR, or a third-party vision model of his choice (privacy/cost tradeoff)?
4. **Plan page style.** Default is the 3:4 Manta page with a wide right margin. Does he prefer A4/Letter, e.g. to print or share the same PDFs elsewhere? That brings letterboxing on the device and slightly fiddlier coordinates.

---

## 8. Nicholas's checklist (copy-paste)

**A. Firmware (on the Manta)**
1. Connect to Wi-Fi and charge to >50%.
2. Swipe down → Settings → find the firmware/system update entry (under *My Device* or *About*; exact label unverified) → check for update.
3. Install **Chauvet 3.31.45** (3.30.45 is the minimum for plugins). The rollout is staged; if it isn't offered yet, retry over the next few days.
4. Confirm: Settings → Apps → **Plugins** now exists.

**B. Dropbox sync (on the Manta)**
5. In the file manager, create the folders **`Document/Plans`** and **`Document/Inkloop`** (with a subfolder **`requests`**).
6. Swipe down → Settings → **Drive** → **Dropbox** → **Authorize**, and sign into the Dropbox account chosen in decision #1.
7. Tap the Dropbox line → **Select Folders to Sync**. Open *Document* (tap outside the checkbox) and check **Plans** and **Inkloop**. Back at the top level, check **EXPORT**. Optionally check **MyStyle** for plugin delivery. → **Save**.
8. Swipe down → tap the **sync icon**. On a computer, confirm `Dropbox/Supernote/Document/Plans/` exists and send me the actual path if it differs.
9. Don't rename or move the `/Supernote` folder in Dropbox (per the Supernote manual).

**C. Dropbox connector for the box (later, when we reach M1)**
10. When asked, either connect the host's Dropbox connector **or** create a Dropbox app at <https://www.dropbox.com/developers/apps>: *Scoped access* → *Full Dropbox* → name `inkloop-<you>`. In *Permissions*, enable `files.metadata.read`, `files.content.read`, and `files.content.write` → Submit.
11. Run the one-time `inkloop auth` on the box. It prints a Dropbox authorization URL; approve it in a browser and paste back the code. The refresh token is stored only on the box (0600 file). **Don't paste the app secret or tokens into chat or the repo.**
12. Give me the webhook URL (or say "outbox only") and choose whether to set an HMAC secret. The secret goes into the same box-local file.

**D. One-time plugin install (M4; Mac only as fallback)**
13. I build `inkloop.snplg` on the box and upload it to `Dropbox/Supernote/MyStyle/`. If you didn't sync MyStyle, I hand you the file instead.
14. Get it into the Manta's **`MyStyle`** folder by **one** of these:
    - Dropbox: tap sync (if MyStyle is synced); **or**
    - **Browse & Access:** swipe down → Browse & Access → open the shown URL in a browser on the same Wi-Fi (the Mac is fine) → open *MyStyle* → Upload the file; **or**
    - USB fallback on the Mac: install **OpenMTP** (or Android File Transfer) → connect the Manta by USB-C → copy the file into `MyStyle`.
15. On the Manta: **Settings → Apps → Plugins → Add Plugin** → select `inkloop.snplg` → Install.
16. Open any Plan PDF → tap the **puzzle-piece / plugin** toolbar entry → **Send review**. When prompted, grant **file read/write** → choose **Always allow**.
17. adb is **not** needed. Only if we hit an undiagnosable plugin crash will I ask you to enable USB debugging and run one `adb logcat` command on the Mac.

**Daily use:** open a plan in `Document/Plans` → annotate → **Send review** (Approve/Revise/Comment) → **close the document** → **tap sync**. The result appears in the outbox and webhook shortly after the sync finishes.

---

## Sources

- Supernote developer docs: [index](https://docs.supernote.com/llms.txt), [Principles](https://docs.supernote.com/en/principle.md), [Environment](https://docs.supernote.com/en/environment.md), [First plugin](https://docs.supernote.com/en/first-plugin), [Permissions](https://docs.supernote.com/en/plugin-base/permission.md), [API reference index](https://docs.supernote.com/_llms/en/api-reference.txt), [generateCurrentDocImage](https://docs.supernote.com/en/api-reference/supernote-plugin/plugin-doc-api/generate-current-doc-image.md), [getMarkPages](https://docs.supernote.com/en/api-reference/supernote-plugin/plugin-file-api/get-mark-pages.md), [generateMarkThumbnails](https://docs.supernote.com/en/api-reference/supernote-plugin/plugin-file-api/generate-mark-thumbnails.md), [getElements](https://docs.supernote.com/en/api-reference/supernote-plugin/plugin-file-api/get-page-trails.md), [recognizeElements](https://docs.supernote.com/en/api-reference/supernote-plugin/plugin-comm-api/recognize-elements.md). Local copies: `prior-research/`.
- Supernote support: [Manta & Nomad changelog](https://support.supernote.com/en_US/change-log/changelog-for-manta-and-nomad), [Transfer files](https://support.supernote.com/transfer-files), [Cloud auto sync](https://support.supernote.com/supernote-cloud-auto-sync), [Annotations/export](https://support.supernote.com/contents-bookmarks-and-annotations), [X manual (Dropbox "Supernote" folder)](https://ib.supernote.com/X_V2.18.29_EN.pdf), [Private Cloud / NetVirtualDisk](https://supernote.com/blogs/supernote-blog/private-cloud-for-data-sovereignty-serverlink-for-remote-files-control-via-webdav).
- Plugins: [sn-copilot](https://github.com/j-raghavan/sn-copilot) (README copy at `prior-research/sncopilot.md`), [superclaude](https://github.com/eternauta1337/superclaude).
- Formats: [supernote-tool](https://github.com/jya-dev/supernote-tool), [supernotelib on PyPI](https://pypi.org/project/supernotelib/) (v0.7.3 source inspected), [obsidian-supernote-annotations](https://github.com/JUNSKIx1/obsidian-supernote-annotations).
- Dropbox: [HTTP API](https://www.dropbox.com/developers/documentation/http/documentation), [Webhooks](https://docs.dropboxapi.com/dropbox-api/docs/webhooks), [longpoll timeout range](https://www.dropboxforum.com/discussions/101000014/dbfilesuserauthroutes-listfolderlongpolltimeout-is-timing-out/222429).
- Community: [eReadersForum install write-up (May 2026)](https://www.ereadersforum.com/threads/supernotes-community-plugin-system-is-live-heres-what-the-installation-process-actually-involves.13564/), [APK sideload guide](https://code.adonline.id.au/sideload-apps-onto-a-supernote-device/).
- Inspiration: [@huntie, 2026-11-27, "My favourite way to review agent plans ☕️"](https://x.com/huntie/status/2126278478295109862) (fetched via a mirror; photos = `prior-research/a.jpg`, `b.jpg`).
