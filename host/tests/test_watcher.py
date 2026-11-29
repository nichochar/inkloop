import os
import shutil
from pathlib import Path

import pytest

from conftest import blank_mask, strike_through
from inkloop.dropbox_io import (CredentialsNotConfigured, DropboxApiTransport,
                                LocalFolderTransport, PathAllowlist, PathNotAllowed,
                                RemoteConflict, _wrap_cursor, dropbox_content_hash,
                                normalize_path, secrets_file_provider)
from inkloop.outbox import ReviewOutcome
from inkloop.state import State
from inkloop.watcher import Watcher
from synthmark import write_mark

PLANS = "/Supernote/Document/Plans"


# ------------------------------------------------------------ path handling


@pytest.mark.parametrize("raw,norm", [
    ("/Supernote//Document/", "/Supernote/Document"),
    ("/Supernote\\Document", "/Supernote/Document"),
    ("/Café", "/Café"),  # NFC
])
def test_normalize(raw, norm):
    assert normalize_path(raw) == norm


@pytest.mark.parametrize("bad", ["Supernote", "/Supernote/../Private", "/Supernote/./x", "", "/a/\x00"])
def test_normalize_rejects(bad):
    with pytest.raises(PathNotAllowed):
        normalize_path(bad)


def test_allowlist():
    a = PathAllowlist()
    for ok in ["/Supernote", "/supernote/Document/Plans/x.pdf", "/INKLOOP/outbox/a", "/Inkloop"]:
        assert a.allows(ok), ok
    for bad in ["/", "/Photos", "/SupernoteX", "/Supernote2/x", "/Inkloop-evil",
                "/Supernote/../Photos", "/Inkloop/../../etc"]:
        assert not a.allows(bad), bad
    with pytest.raises(ValueError):
        PathAllowlist(["/"])


# ------------------------------------------------------ local transport


@pytest.fixture
def root(tmp_path):
    r = tmp_path / "dropbox"
    (r / "Supernote" / "Document" / "Plans").mkdir(parents=True)
    (r / "Photos").mkdir()
    (r / "Photos" / "secret.jpg").write_bytes(b"x")
    return r


def test_local_transport_roundtrip(root):
    t = LocalFolderTransport(root)
    e = t.upload(f"{PLANS}/a.pdf", b"%PDF-1.7 hi")
    assert e.path == f"{PLANS}/a.pdf" and e.size == 11
    assert e.content_hash == dropbox_content_hash(b"%PDF-1.7 hi")
    assert t.download(f"{PLANS}/a.pdf") == b"%PDF-1.7 hi"
    assert [x.name for x in t.list_folder(PLANS)] == ["a.pdf"]
    assert any(x.path == f"{PLANS}/a.pdf" for x in t.list_folder("/Supernote", recursive=True))
    with pytest.raises(RemoteConflict):
        t.upload(f"{PLANS}/a.pdf", b"other")  # never overwrite a delivered PDF
    t.upload("/Inkloop/outbox/d/r/manifest.json", b"{}")
    assert (root / "Inkloop" / "outbox" / "d" / "r" / "manifest.json").is_file()


def test_local_transport_enforces_allowlist(root):
    t = LocalFolderTransport(root)
    for call in (lambda: t.download("/Photos/secret.jpg"),
                 lambda: t.list_folder("/", recursive=True),
                 lambda: t.upload("/Photos/x", b""),
                 lambda: t.get_latest_cursor("/")):
        with pytest.raises(PathNotAllowed):
            call()


def test_local_transport_symlink_escape(root, tmp_path):
    os.symlink(root / "Photos", root / "Supernote" / "Document" / "link")
    t = LocalFolderTransport(root)
    with pytest.raises(PathNotAllowed):
        t.download("/Supernote/Document/link/secret.jpg")


def test_local_cursor_changes(root):
    t = LocalFolderTransport(root, poll_interval=0.01)
    cur = t.get_latest_cursor("/Supernote/Document")
    assert t.list_changes(cur)[0] == []
    assert t.wait_for_changes(cur, timeout=0).changes is False
    (root / "Supernote/Document/Plans/x.pdf.mark").write_bytes(b"1")
    assert t.wait_for_changes(cur, timeout=1).changes is True
    changes, cur2 = t.list_changes(cur)
    assert [c.path for c in changes] == [f"{PLANS}/x.pdf.mark"]
    assert t.list_changes(cur2)[0] == []
    (root / "Supernote/Document/Plans/x.pdf.mark").unlink()
    changes, _ = t.list_changes(cur2)
    assert changes[0].deleted


def test_forged_cursor_outside_allowlist_rejected(root):
    t = LocalFolderTransport(root)
    with pytest.raises(PathNotAllowed):
        t.list_changes(_wrap_cursor("/Photos", True, "{}"))
    with pytest.raises(PathNotAllowed):
        t.list_changes("raw-dropbox-cursor")


# ------------------------------------------------------- Dropbox transport


def _boom():
    raise AssertionError("credentials must not be touched for a rejected path")


def test_dropbox_transport_requires_credentials():
    with pytest.raises(CredentialsNotConfigured):
        DropboxApiTransport(None)


def test_dropbox_transport_missing_secrets_file(tmp_path):
    t = DropboxApiTransport(tmp_path / "nope.secrets")  # lazily resolved
    with pytest.raises(CredentialsNotConfigured, match="does not exist"):
        t.download("/Supernote/Document/Plans/a.pdf")
    assert not (tmp_path / "nope.secrets").exists()  # never created


def test_dropbox_secrets_file_permissions(tmp_path):
    p = tmp_path / "dropbox.secrets"
    p.write_text("DROPBOX_APP_KEY=k\nDROPBOX_REFRESH_TOKEN=placeholder\n")
    p.chmod(0o644)
    with pytest.raises(CredentialsNotConfigured, match="too open"):
        secrets_file_provider(p)()
    p.chmod(0o600)
    creds = secrets_file_provider(p)()
    assert creds.app_key == "k" and "placeholder" not in repr(creds)


@pytest.mark.parametrize("call", [
    lambda t: t.download("/Photos/secret.jpg"),
    lambda t: t.upload("/Documents/x.pdf", b""),
    lambda t: t.list_folder("/"),
    lambda t: t.list_folder("/", recursive=True),
    lambda t: t.list_folder("/Supernote/../Photos"),
    lambda t: t.get_latest_cursor("/Photos"),
    lambda t: t.wait_for_changes(_wrap_cursor("/Photos", True, "c")),
    lambda t: t.list_changes(_wrap_cursor("/", True, "c")),
    lambda t: t.list_changes("AAAA-raw-dropbox-cursor"),
    lambda t: t.get_temporary_link("/Private/tax.pdf"),
])
def test_dropbox_transport_rejects_outside_allowlist(call):
    t = DropboxApiTransport(_boom, client_factory=lambda c: _boom())
    with pytest.raises(PathNotAllowed):
        call(t)


class FakeDbx:
    """Records calls; stands in for dropbox.Dropbox (no network)."""

    def __init__(self):
        self.calls = []

    def files_list_folder_get_latest_cursor(self, path, recursive=False):
        self.calls.append(("cursor", path, recursive))
        return type("R", (), {"cursor": "inner-cursor"})()

    def files_list_folder_longpoll(self, cursor, timeout=30):
        self.calls.append(("longpoll", cursor, timeout))
        return type("R", (), {"changes": True, "backoff": None})()


def test_dropbox_transport_scopes_longpoll():
    fake = FakeDbx()
    t = DropboxApiTransport(lambda: "creds", client_factory=lambda c: fake)
    cur = t.get_latest_cursor("/supernote/Document")
    res = t.wait_for_changes(cur, timeout=9999)
    assert res.changes
    assert fake.calls == [("cursor", "/supernote/Document", True),
                          ("longpoll", "inner-cursor", 480)]


# ------------------------------------------------------------------ watcher


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


@pytest.fixture
def env(root, cfg, tmp_path):
    cfg.debounce_seconds = 90
    cfg.local_root = root
    state = State(tmp_path / "state.sqlite")
    clock = Clock()
    calls = []

    def processor(job):
        calls.append(job)
        assert job.mark_local.read_bytes() and job.pdf_local.is_file()
        out = job.work_dir / "fake-review"
        return ReviewOutcome(status="written", review_id=f"r{len(calls)}",
                             review_dir=out, manifest={"event": "review.draft"},
                             mark_sha256=job.mark_sha256)

    w = Watcher(LocalFolderTransport(root), state, cfg, processor=processor, clock=clock)
    return w, root, clock, calls, state


def _plans(root) -> Path:
    return root / "Supernote" / "Document" / "Plans"


def test_watcher_debounce_and_idempotency(env):
    w, root, clock, calls, state = env
    w.ensure_cursor()
    (_plans(root) / "p.pdf").write_bytes(b"%PDF-1.7 fake")
    (_plans(root) / "p.pdf.mark").write_bytes(b"mark-bytes-v1")
    assert w.tick() == {}  # seen, but still inside the quiet period
    assert len(w.pending) == 1
    clock.t += 30
    (_plans(root) / "p.pdf.mark").write_bytes(b"mark-bytes-v1+more")  # device rewrites
    assert w.tick() == {}
    clock.t += 89
    assert w.tick() == {}  # quiet timer was reset by the rewrite
    clock.t += 2
    assert w.tick() == {f"{PLANS}/p.pdf.mark": "written"}
    assert len(calls) == 1
    assert calls[0].pdf_path == f"{PLANS}/p.pdf" and calls[0].doc_id is None

    # Same bytes again (e.g. a re-sync touching mtime) -> no-op.
    (_plans(root) / "p.pdf.mark").write_bytes(b"mark-bytes-v1+more")
    os.utime(_plans(root) / "p.pdf.mark", ns=(1, 1))
    w.tick()
    clock.t += 91
    assert w.tick() == {f"{PLANS}/p.pdf.mark": "duplicate"}
    assert len(calls) == 1

    # New content -> new review
    (_plans(root) / "p.pdf.mark").write_bytes(b"mark-bytes-v2")
    w.tick()
    clock.t += 91
    assert w.tick() == {f"{PLANS}/p.pdf.mark": "written"}
    assert len(calls) == 2
    assert len(state.reviews()) == 2


def test_watcher_ignores_empty_mark(env):
    w, root, clock, calls, state = env
    w.ensure_cursor()
    (_plans(root) / "e.pdf").write_bytes(b"%PDF")
    (_plans(root) / "e.pdf.mark").write_bytes(b"")
    w.tick()
    clock.t += 91
    assert w.tick() == {f"{PLANS}/e.pdf.mark": "empty"}
    assert calls == []
    assert state.get_seen(f"{PLANS}/e.pdf.mark")["status"] == "empty"


def test_watcher_ignores_non_marks_and_orphans(env):
    w, root, clock, calls, _ = env
    w.ensure_cursor()
    (_plans(root) / "notes.txt").write_bytes(b"x")
    (_plans(root) / "orphan.pdf.mark").write_bytes(b"ink")
    w.tick()
    clock.t += 91
    assert w.tick() == {f"{PLANS}/orphan.pdf.mark": "orphan"}
    assert calls == []


def test_watcher_cursor_persists_and_full_scan_catches_up(env, cfg):
    w, root, clock, calls, state = env
    # A mark that exists before the watcher ever ran is found by the initial full scan.
    (_plans(root) / "old.pdf").write_bytes(b"%PDF")
    (_plans(root) / "old.pdf.mark").write_bytes(b"old-ink")
    w.ensure_cursor()
    assert list(w.pending) == [f"{PLANS}/old.pdf.mark".lower()]
    clock.t += 91
    assert w.tick() == {f"{PLANS}/old.pdf.mark": "written"}

    # Restart: the cursor comes back from sqlite; nothing is re-processed.
    w2 = Watcher(LocalFolderTransport(root), state, cfg, processor=w.processor, clock=clock)
    assert w2.cursor == w.cursor
    clock.t += 1000
    assert w2.tick() == {}
    assert w2.full_scan() == 0
    assert len(calls) == 1


def test_watcher_rejects_watch_path_outside_allowlist(root, cfg, tmp_path):
    cfg.watch_path = "/Photos"
    with pytest.raises(PathNotAllowed):
        Watcher(LocalFolderTransport(root), State(tmp_path / "s.sqlite"), cfg)


def test_watcher_end_to_end_with_real_pipeline(root, cfg, tmp_path, native_pdf):
    """Real render + outbox (synthetic .mark parsed by supernotelib)."""
    cfg.local_root = root
    cfg.debounce_seconds = 0
    cfg.upload_outbox = True
    shutil.copy(native_pdf, _plans(root) / native_pdf.name)
    m = blank_mask()
    strike_through(m, native_pdf, "every")
    state = State(tmp_path / "s.sqlite")
    w = Watcher(LocalFolderTransport(root), state, cfg)
    w.ensure_cursor()
    write_mark(_plans(root) / f"{native_pdf.name}.mark", {1: m})
    res = w.tick()
    assert list(res.values()) == ["written"]
    reviews = list((cfg.outbox_dir / "abc123").iterdir())
    assert len(reviews) == 1 and (reviews[0] / "manifest.json").is_file()
    assert (reviews[0] / "annotated.pdf").is_file() and (reviews[0] / "pages" / "p001.png").is_file()
    mirrored = root / "Inkloop" / "outbox" / "abc123" / reviews[0].name / "manifest.json"
    assert mirrored.is_file()
    # nothing was written under /Supernote except what we put there
    assert sorted(p.name for p in _plans(root).iterdir()) == sorted(
        [native_pdf.name, f"{native_pdf.name}.mark"])
    # an empty sidecar for another plan is ignored
    (_plans(root) / "other.pdf").write_bytes(b"%PDF")
    (_plans(root) / "other.pdf.mark").write_bytes(b"")
    assert w.tick() == {f"{PLANS}/other.pdf.mark": "empty"}


# ------------------------------------------------------- one-shot (--once)


def test_tick_flush_processes_preexisting_mark_immediately(env):
    """`watch --once` = tick(flush=True): no quiet period, process in the same call."""
    w, root, clock, calls, state = env
    (_plans(root) / "p.pdf").write_bytes(b"%PDF-1.7 fake")
    (_plans(root) / "p.pdf.mark").write_bytes(b"ink")
    assert w.tick(flush=True) == {f"{PLANS}/p.pdf.mark": "written"}
    assert w.pending == {} and len(calls) == 1
    assert state.get_seen(f"{PLANS}/p.pdf.mark")["status"] == "written"

    # A fresh one-shot watcher (new process) on the same bytes: nothing new to do.
    w2 = Watcher(LocalFolderTransport(root), state, w.cfg, processor=w.processor, clock=clock)
    assert w2.tick(flush=True) == {}
    # Even if the mark is re-observed (e.g. a forced rescan), it's a duplicate, not re-rendered.
    w2.observe([e for e in LocalFolderTransport(root).list_folder(PLANS)
                if e.name == "p.pdf.mark"])
    assert w2.process_ready(flush=True) == {f"{PLANS}/p.pdf.mark": "duplicate"}
    assert len(calls) == 1


def test_tick_without_flush_keeps_debounce(env):
    w, root, clock, calls, _ = env
    (_plans(root) / "p.pdf").write_bytes(b"%PDF-1.7 fake")
    (_plans(root) / "p.pdf.mark").write_bytes(b"ink")
    assert w.tick() == {}  # long-running loop: still inside the 90 s quiet period
    assert len(w.pending) == 1 and calls == []
    clock.t += 89
    assert w.process_ready() == {}
    assert w.process_ready(flush=True) == {f"{PLANS}/p.pdf.mark": "written"}


def test_cli_watch_once_processes_mark(root, cfg, tmp_path, native_pdf, monkeypatch, capsys):
    """Two separate `inkloop watch --once` runs with the default 90 s debounce."""
    import json

    from inkloop import cli

    assert cfg.debounce_seconds == 90
    shutil.copy(native_pdf, _plans(root) / native_pdf.name)
    m = blank_mask()
    strike_through(m, native_pdf, "every")
    write_mark(_plans(root) / f"{native_pdf.name}.mark", {1: m})
    mark = f"{PLANS}/{native_pdf.name}.mark"

    assert cli.main(["watch", "--local-root", str(root), "--once"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out == {"pending": [], "processed": {mark: "written"}}

    assert cli.main(["watch", "--local-root", str(root), "--once"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["pending"] == [] and out["processed"] in ({}, {mark: "duplicate"})
    st = State(cfg.state_db)
    assert len(st.reviews()) == 1
