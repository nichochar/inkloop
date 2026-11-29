# Debounce and idempotency for the .mark watcher

**Goal:** make `inkloop watch` turn each tablet sync into exactly one review, even when Dropbox delivers the `.mark` sidecar in several partial writes or replays an old revision. Within 60 s of the sync settling, a review should land in the outbox once, and a restart must not re-emit it.

## Context

The Manta writes `<plan>.pdf.mark` next to the PDF whenever a document is opened, and rewrites it on page turns and on close. A single "tap sync" can therefore surface two or three `list_folder/continue` entries for the same file within a few seconds, including a zero-byte sidecar when a plan is only opened and never marked. Today the watcher renders on every entry, which produced three duplicate reviews for one sync during the M0 spike.

Longpoll on `/Supernote/Document` returns quickly, so latency is dominated by the device's manual sync. We can afford a quiet period.

## Approach

1. Keep a `pending` map keyed by lower-cased Dropbox path. Every change entry resets that path's `last_change` timestamp.
2. A path is *ready* once it has been quiet for `debounce_seconds` (default 90 s). Only then do we download it.
3. Skip zero-byte sidecars before hashing; skip parsed files with no strokes after rendering.
4. Idempotency key is `(doc_id, sha256(mark), request_path)`. A matching row in `reviews` makes the whole step a no-op.
5. Persist the longpoll cursor after each `continue`, and run a full listing every 10 minutes as a safety net.

```python
def ready(pending: dict[str, Pending], now: float,
          quiet: float = 90.0) -> list[str]:
    """Paths quiet for at least `quiet` seconds."""
    return sorted(p for p, item in pending.items()
                  if now - item.last_change >= quiet)

def process(path: str, data: bytes, state: State) -> bool:
    if not data:
        return False  # empty sidecar: PDF was only opened
    digest = hashlib.sha256(data).hexdigest()
    if state.review_exists(doc_key(path), digest):
        return False  # replayed revision
    write_review(path, data, digest)
    return True
```

## Checklist

- [x] Add `pending` map and `ready()` helper with an injectable clock
- [x] Ignore zero-byte `.mark` files before download completes
- [ ] Hash-based idempotency on `(doc_id, mark_sha256, request_path)`
- [ ] Persist the longpoll cursor in `state.sqlite` after every page of changes
- [ ] 10-minute full-scan safety net that re-enqueues unseen revisions
- [ ] Watcher test: two writes in 5 s produce one review; replay is a no-op
- [ ] Document "close the PDF before syncing" in the README

## Decision

```answer lines=3
Which debounce window should we ship, and why?
```

## Risks

> If the device keeps rewriting the sidecar while the document stays open, a 90 s window may still split one review into two.

- **Clock skew.** Debounce uses the box's monotonic clock, not Dropbox `server_modified`, so skew between the tablet and the box doesn't matter.
- **Partial download.** A `.mark` that changes while we download yields a hash that is never seen again. That is harmless, because the next change re-enqueues it.
- **Unknown PDFs.** Marks on PDFs that inkloop didn't create have no `doc_id`. Fall back to the mark path as the idempotency key.

| Setting | Default | Notes |
|---|---|---|
| `debounce_seconds` | 90 | quiet period per path |
| `full_scan_interval_seconds` | 600 | safety net |
| `longpoll_timeout_seconds` | 120 | Dropbox allows 30–480 |
