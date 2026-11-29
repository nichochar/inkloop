# inkloop: fix --once debounce and Dropbox parent-folder creation

You are Claude Opus. Work in `/workspace/inkloop/host`. Do not print, log, or write secrets (no refresh tokens, no `dropbox.secrets` contents, no `CLAUDE_CODE_OAUTH_TOKEN`). Do not call the real Dropbox API or create a token. Do not weaken the `/Supernote` + `/Inkloop` path allowlist. No OCR.

We are going live. I already wrote `~/.config/inkloop/config.toml` with `transport = "dropbox"`, the app key, and `upload_outbox = true`. Two bugs will block a one-shot live run; fix them and add tests.

## Bug 1: `inkloop watch --once` never processes a mark

`cmd_watch --once` calls `Watcher.tick()` → `full_scan()` / `pull_changes()` → `process_ready()`. `process_ready` only emits paths that have been quiet for `debounce_seconds` (default 90). Pending state is in-memory only, so a one-shot process always observes the file at `now` and then exits without processing it. A second `--once` starts a new Watcher and the same thing happens. So `--once` can never produce a review.

**Fix:** when running `--once`, process all currently pending marks immediately (skip the quiet period for that one shot). The long-running `run_forever()` loop must keep the 90 s debounce. A clean shape is `tick(flush=True)` / `process_ready(flush=True)` used only by `--once`. Update unit tests: a local-transport `--once` (or `tick(flush=True)`) on a pre-existing non-empty `.mark` must process it in that same call (status written or duplicate), not leave it pending.

## Bug 2: Dropbox `upload` does not create parent folders

`DropboxApiTransport.upload` calls `files_upload` only. If `/Inkloop` or `/Inkloop/outbox/<doc>/<review>/` does not exist, the upload fails. `upload_review_dir` uploads many files under that tree. `push --upload` also writes `/Inkloop/sources/<doc_id>.md`.

**Fix:** before uploading, create any missing parent folders, each checked against the allowlist (`/Supernote` and `/Inkloop` only; never `/`). Use the official SDK (`files_create_folder_v2` or equivalent), treat "already exists" as success, and be idempotent. A test with a fake/mock client (no live network) must show that uploading `/Inkloop/outbox/doc/rev/manifest.json` creates `/Inkloop`, `/Inkloop/outbox`, `/Inkloop/outbox/doc`, `/Inkloop/outbox/doc/rev` (or whatever the SDK requires) and then uploads the file. Uploading outside the allowlist still raises without creating anything.

Do not change region/summary logic, typesetting, or auth PKCE. Don't write `~/.config/inkloop/dropbox.secrets`. Don't run a live Dropbox command.

Run `cd /workspace/inkloop/host && uv run pytest` and leave the suite green.

Allowed files: `inkloop/cli.py` (only the `--once` wiring), `inkloop/watcher.py`, `inkloop/dropbox_io.py`, `inkloop/outbox.py` (only if upload_review_dir needs a hook), `tests/test_watcher.py`, `tests/test_outbox.py` (only if needed), and a new or existing test file for the parent-folder behavior (e.g. `tests/test_watcher.py` / `tests/test_dropbox_io.py`).
