"""sqlite state: docs, seen files, reviews, and key/value (longpoll cursor).

Processing is idempotent on (doc key, mark content hash, request file):
see ``State.review_exists``.
"""

from __future__ import annotations

import sqlite3
import time
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS docs (
    doc_id       TEXT PRIMARY KEY,
    revision     INTEGER NOT NULL DEFAULT 1,
    title        TEXT,
    pdf_name     TEXT,
    dropbox_path TEXT,
    local_pdf    TEXT,
    source_sha   TEXT,
    page_count   INTEGER,
    created_at   REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS seen (
    path         TEXT PRIMARY KEY,   -- lower-cased Dropbox-style path
    rev          TEXT,
    content_hash TEXT,
    size         INTEGER,
    status       TEXT,               -- empty | no_marks | written | error
    updated_at   REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS reviews (
    review_id    TEXT PRIMARY KEY,
    doc_key      TEXT NOT NULL,      -- doc_id, or the mark path for unknown PDFs
    mark_path    TEXT,
    mark_hash    TEXT NOT NULL,
    request_path TEXT NOT NULL DEFAULT '',
    event        TEXT,
    status       TEXT,               -- written | no_marks | posted | delivery_failed
    outbox_dir   TEXT,
    posted_at    REAL,
    attempts     INTEGER NOT NULL DEFAULT 0,
    created_at   REAL NOT NULL,
    UNIQUE (doc_key, mark_hash, request_path)
);
CREATE TABLE IF NOT EXISTS kv (
    key   TEXT PRIMARY KEY,
    value TEXT
);
"""


class State:
    def __init__(self, path: Path | str):
        self.path = Path(path) if str(path) != ":memory:" else path
        if isinstance(self.path, Path):
            self.path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(str(path))
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)
        self.db.commit()

    def close(self) -> None:
        self.db.close()

    # --- kv -----------------------------------------------------------------
    def get(self, key: str, default: str | None = None) -> str | None:
        row = self.db.execute("SELECT value FROM kv WHERE key=?", (key,)).fetchone()
        return row["value"] if row else default

    def set(self, key: str, value: str | None) -> None:
        self.db.execute(
            "INSERT INTO kv(key, value) VALUES(?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )
        self.db.commit()

    # --- docs ---------------------------------------------------------------
    def upsert_doc(self, doc_id: str, **cols) -> None:
        cols = {k: v for k, v in cols.items() if v is not None}
        existing = self.get_doc(doc_id)
        if existing is None:
            cols.setdefault("created_at", time.time())
            names = ["doc_id", *cols]
            self.db.execute(
                f"INSERT INTO docs({', '.join(names)}) VALUES({', '.join('?' * len(names))})",
                (doc_id, *cols.values()),
            )
        elif cols:
            sets = ", ".join(f"{k}=?" for k in cols)
            self.db.execute(f"UPDATE docs SET {sets} WHERE doc_id=?", (*cols.values(), doc_id))
        self.db.commit()

    def get_doc(self, doc_id: str) -> dict | None:
        row = self.db.execute("SELECT * FROM docs WHERE doc_id=?", (doc_id,)).fetchone()
        return dict(row) if row else None

    # --- seen ---------------------------------------------------------------
    def get_seen(self, path: str) -> dict | None:
        row = self.db.execute("SELECT * FROM seen WHERE path=?", (path.lower(),)).fetchone()
        return dict(row) if row else None

    def mark_seen(self, path: str, *, rev: str | None, content_hash: str | None,
                  size: int | None, status: str) -> None:
        self.db.execute(
            "INSERT INTO seen(path, rev, content_hash, size, status, updated_at) "
            "VALUES(?, ?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET rev=excluded.rev, "
            "content_hash=excluded.content_hash, size=excluded.size, status=excluded.status, "
            "updated_at=excluded.updated_at",
            (path.lower(), rev, content_hash, size, status, time.time()),
        )
        self.db.commit()

    # --- reviews ------------------------------------------------------------
    def review_exists(self, doc_key: str, mark_hash: str, request_path: str = "") -> bool:
        row = self.db.execute(
            "SELECT 1 FROM reviews WHERE doc_key=? AND mark_hash=? AND request_path=?",
            (doc_key, mark_hash, request_path),
        ).fetchone()
        return row is not None

    def add_review(self, review_id: str, *, doc_key: str, mark_path: str | None,
                   mark_hash: str, request_path: str = "", event: str | None,
                   status: str, outbox_dir: str | None) -> None:
        self.db.execute(
            "INSERT INTO reviews(review_id, doc_key, mark_path, mark_hash, request_path, event, "
            "status, outbox_dir, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (review_id, doc_key, mark_path, mark_hash, request_path, event, status,
             outbox_dir, time.time()),
        )
        self.db.commit()

    def update_review(self, review_id: str, **cols) -> None:
        if not cols:
            return
        sets = ", ".join(f"{k}=?" for k in cols)
        self.db.execute(f"UPDATE reviews SET {sets} WHERE review_id=?", (*cols.values(), review_id))
        self.db.commit()

    def reviews(self) -> list[dict]:
        return [dict(r) for r in self.db.execute("SELECT * FROM reviews ORDER BY created_at")]
