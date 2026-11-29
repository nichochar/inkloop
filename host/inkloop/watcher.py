"""Watch ``/Supernote/Document`` for ``*.pdf.mark`` changes and emit reviews.

Design (PLAN.md §2, §4):

* **Detection.** Longpoll (``Transport.wait_for_changes``) on a recursive cursor
  for ``watch_path``. On changes, ``list_changes`` and enqueue ``*.pdf.mark``
  entries. The cursor is persisted in sqlite after every page of changes, so a
  restart resumes where it left off.
* **Safety net.** Every ``full_scan_interval_seconds`` (10 min) list the watch
  path recursively and enqueue any mark whose rev differs from ``seen``.
* **Debounce.** Each change resets the path's quiet timer; a path is processed
  only after ``debounce_seconds`` (90 s) without changes.
* **Empty sidecars.** Zero-byte ``.mark`` files (the device writes one when a PDF
  is merely opened) are recorded and skipped. Parsed-but-strokeless marks come
  back from the processor as ``no_marks`` and are recorded too.
* **Idempotency.** On ``(doc_id or mark path, sha256(mark), request path)``.
  Replaying the same bytes is a no-op.
* **Ownership.** The watcher only *reads* under ``/Supernote``. Outputs go to the
  local outbox and (optionally) ``/Inkloop/outbox``.

Plugin request files (``Document/Inkloop/requests/*.json``, M4) are noticed and
logged but not yet paired with marks.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import logging
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from .config import Config
from .dropbox_io import Entry, Transport, TransportError, normalize_path
from .outbox import ReviewOutcome, build_review, upload_review_dir
from .state import State
from .typeset import read_doc_identity
from . import webhook

log = logging.getLogger("inkloop.watcher")

CURSOR_KEY = "cursor:{path}"
LAST_SCAN_KEY = "last_full_scan:{path}"


@dataclass
class Pending:
    path: str
    first_seen: float
    last_change: float
    entry: Entry | None = None


@dataclass
class MarkJob:
    """Everything a processor needs to build one review."""
    mark_path: str  # Dropbox-style
    pdf_path: str
    mark_local: Path
    pdf_local: Path
    mark_sha256: str
    doc_id: str | None
    source_local: Path | None
    work_dir: Path


Processor = Callable[[MarkJob], ReviewOutcome]


class Watcher:
    def __init__(self, transport: Transport, state: State, cfg: Config,
                 processor: Processor | None = None,
                 clock: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] = time.sleep):
        self.t = transport
        self.state = state
        self.cfg = cfg
        self.clock = clock
        self.sleep = sleep
        self.processor = processor or self.default_processor
        self.watch_path = normalize_path(cfg.watch_path)
        self.t.allowlist.check(self.watch_path)  # fail fast on a bad config
        self.pending: dict[str, Pending] = {}
        self.cursor: str | None = state.get(CURSOR_KEY.format(path=self.watch_path.lower()))
        self._last_full_scan: float | None = None

    # ------------------------------------------------------------ filters
    def is_mark(self, path: str) -> bool:
        p = path.lower()
        return p.endswith(".pdf.mark") and p.startswith(self.watch_path.lower() + "/")

    def is_request(self, path: str) -> bool:
        p = path.lower()
        return p.startswith(f"{self.watch_path.lower()}/inkloop/requests/") and p.endswith(".json")

    # ------------------------------------------------------------- intake
    def observe(self, entries: list[Entry]) -> None:
        now = self.clock()
        for e in entries:
            key = e.path_lower
            if e.deleted or e.is_folder:
                self.pending.pop(key, None)
                continue
            if self.is_mark(e.path):
                p = self.pending.get(key)
                if p is None:
                    self.pending[key] = Pending(e.path, now, now, e)
                else:
                    p.last_change, p.entry = now, e
            elif self.is_request(e.path):
                log.info("plugin request seen (pairing lands with M4): %s", e.path)

    def ready(self, now: float | None = None, flush: bool = False) -> list[Pending]:
        """Paths quiet for ``debounce_seconds``; with ``flush`` every pending path."""
        now = self.clock() if now is None else now
        return sorted((p for p in self.pending.values()
                       if flush or now - p.last_change >= self.cfg.debounce_seconds),
                      key=lambda p: p.path.lower())

    def next_deadline(self) -> float | None:
        if not self.pending:
            return None
        return min(p.last_change for p in self.pending.values()) + self.cfg.debounce_seconds

    # ------------------------------------------------------------ cursor
    def _save_cursor(self) -> None:
        self.state.set(CURSOR_KEY.format(path=self.watch_path.lower()), self.cursor)

    def ensure_cursor(self) -> None:
        if self.cursor is None:
            self.cursor = self.t.get_latest_cursor(self.watch_path, recursive=True)
            self._save_cursor()
            self.full_scan()  # first start: pick up marks that predate the cursor

    def pull_changes(self) -> int:
        self.ensure_cursor()
        entries, self.cursor = self.t.list_changes(self.cursor)
        self._save_cursor()
        self.observe(entries)
        return len(entries)

    def full_scan(self) -> int:
        """Safety net: enqueue marks whose rev differs from what we've seen."""
        self._last_full_scan = self.clock()
        try:
            entries = self.t.list_folder(self.watch_path, recursive=True)
        except TransportError as exc:
            log.warning("full scan failed: %s", exc)
            return 0
        fresh = []
        for e in entries:
            if e.is_folder or not self.is_mark(e.path):
                continue
            seen = self.state.get_seen(e.path)
            if seen is None or seen["rev"] != e.rev:
                fresh.append(e)
        self.observe(fresh)
        return len(fresh)

    def full_scan_due(self) -> bool:
        return (self._last_full_scan is None or
                self.clock() - self._last_full_scan >= self.cfg.full_scan_interval_seconds)

    # -------------------------------------------------------- processing
    def process_ready(self, now: float | None = None, flush: bool = False) -> dict[str, str]:
        """Process debounced paths. ``flush=True`` skips the quiet period (``watch --once``)."""
        results = {}
        for p in self.ready(now, flush=flush):
            self.pending.pop(p.path.lower(), None)
            try:
                results[p.path] = self.process_mark(p.path, p.entry)
            except Exception as exc:  # noqa: BLE001 - one bad file must not stop the loop
                log.exception("processing %s failed", p.path)
                self.state.mark_seen(p.path, rev=p.entry.rev if p.entry else None,
                                     content_hash=None, size=None, status="error")
                results[p.path] = f"error: {exc}"
        return results

    def process_mark(self, mark_path: str, entry: Entry | None = None) -> str:
        rev = entry.rev if entry else None
        data = self.t.download(mark_path)
        if not data:
            self.state.mark_seen(mark_path, rev=rev, content_hash=None, size=0, status="empty")
            log.info("ignoring empty sidecar %s", mark_path)
            return "empty"
        digest = hashlib.sha256(data).hexdigest()
        seen = self.state.get_seen(mark_path)
        if seen and seen["content_hash"] == digest and seen["status"] in ("written", "no_marks"):
            self.state.mark_seen(mark_path, rev=rev, content_hash=digest, size=len(data),
                                 status=seen["status"])
            return "duplicate"

        pdf_path = mark_path[: -len(".mark")]
        with tempfile.TemporaryDirectory(prefix="inkloop-job-") as tmp:
            work = Path(tmp)
            mark_local = work / Path(mark_path).name
            pdf_local = work / Path(pdf_path).name
            mark_local.write_bytes(data)
            try:
                pdf_local.write_bytes(self.t.download(pdf_path))
            except TransportError as exc:
                log.warning("mark %s has no PDF next to it (%s); will retry on next change",
                            mark_path, exc)
                return "orphan"
            doc_id = read_doc_identity(pdf_local)["id"]
            doc_key = doc_id or mark_path.lower()
            if self.state.review_exists(doc_key, digest):
                self.state.mark_seen(mark_path, rev=rev, content_hash=digest, size=len(data),
                                     status="written")
                return "duplicate"
            source_local = self._fetch_source(doc_id, work)
            job = MarkJob(mark_path, pdf_path, mark_local, pdf_local, digest, doc_id,
                          source_local, work)
            outcome = self.processor(job)

        if outcome.status == "no_marks":
            self.state.add_review(f"nomarks-{doc_key}-{digest[:12]}", doc_key=doc_key,
                                  mark_path=mark_path, mark_hash=digest, event=None,
                                  status="no_marks", outbox_dir=None)
            self.state.mark_seen(mark_path, rev=rev, content_hash=digest, size=len(data),
                                 status="no_marks")
            return "no_marks"

        self.state.add_review(outcome.review_id, doc_key=doc_key, mark_path=mark_path,
                              mark_hash=digest, event=(outcome.manifest or {}).get("event"),
                              status="written", outbox_dir=str(outcome.review_dir))
        self.state.mark_seen(mark_path, rev=rev, content_hash=digest, size=len(data),
                             status="written")
        self._after_write(outcome)
        return "written"

    def _fetch_source(self, doc_id: str | None, work: Path) -> Path | None:
        if not doc_id:
            return None
        try:
            data = self.t.download(f"{self.cfg.sources_path.rstrip('/')}/{doc_id}.md")
        except Exception:  # noqa: BLE001 - optional artifact
            return None
        p = work / "source.md"
        p.write_bytes(data)
        return p

    def _after_write(self, outcome: ReviewOutcome) -> None:
        if self.cfg.upload_outbox and outcome.review_dir:
            try:
                upload_review_dir(self.t, outcome.review_dir, self.cfg.dropbox_outbox_path)
            except Exception:  # noqa: BLE001 - local outbox is the durable copy
                log.exception("outbox upload failed for %s", outcome.review_id)
        event = (outcome.manifest or {}).get("event")
        if self.cfg.webhook_url and (event == "review.submitted" or self.cfg.post_drafts):
            secret = webhook.read_secret(self.cfg.webhook_secret_file)
            res = webhook.deliver_review(outcome.review_dir, self.cfg.webhook_url, secret)
            if res is not None:
                self.state.update_review(
                    outcome.review_id, attempts=res.attempts,
                    status="posted" if res.ok else "delivery_failed",
                    posted_at=time.time() if res.ok else None)

    def default_processor(self, job: MarkJob) -> ReviewOutcome:
        return build_review(
            job.pdf_local, job.mark_local, outbox_root=self.cfg.outbox_dir,
            mark_sha256=job.mark_sha256, source_md=job.source_local,
            dropbox_pdf_path=job.pdf_path,
            dropbox_outbox_root=self.cfg.dropbox_outbox_path if self.cfg.upload_outbox else None,
            all_pages=self.cfg.all_pages, ocr_command=self.cfg.ocr_command,
            margins_pt=(self.cfg.margin_left_pt, self.cfg.margin_right_pt),
            now=dt.datetime.now(dt.timezone.utc),
        )

    # -------------------------------------------------------------- loop
    def tick(self, flush: bool = False) -> dict[str, str]:
        """One non-blocking iteration: pull changes, maybe full-scan, process ready paths.

        ``flush=True`` (used by ``inkloop watch --once``) processes every pending
        mark now: pending state is in-memory only, so a one-shot process would
        otherwise always exit inside the quiet period. ``run_forever`` never flushes.
        """
        self.pull_changes()
        if self.full_scan_due():
            self.full_scan()
        return self.process_ready(flush=flush)

    def run_forever(self, stop: Callable[[], bool] = lambda: False) -> None:
        """Longpoll loop. Not production-hardened yet (M3): no jittered reconnects."""
        self.ensure_cursor()
        while not stop():
            timeout = self.cfg.longpoll_timeout_seconds
            deadline = self.next_deadline()
            if deadline is not None:
                timeout = max(1, min(timeout, int(deadline - self.clock()) + 1))
            try:
                res = self.t.wait_for_changes(self.cursor, timeout=timeout)
                if res.changes:
                    self.pull_changes()
                if res.backoff:
                    self.sleep(res.backoff)
            except TransportError as exc:
                log.warning("longpoll failed: %s; retrying in 30 s", exc)
                self.sleep(30)
            if self.full_scan_due():
                self.full_scan()
            for path, status in self.process_ready().items():
                log.info("%s: %s", path, status)
