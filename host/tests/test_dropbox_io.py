"""DropboxApiTransport.upload creates missing parent folders (fake client, no network)."""

import datetime as dt

import dropbox
import dropbox.files as f
import pytest

from inkloop.dropbox_io import (DropboxApiTransport, PathAllowlist, PathNotAllowed,
                                RemoteConflict, TransportError)
from inkloop.outbox import upload_review_dir


def _api_error(err):
    return dropbox.exceptions.ApiError("req-id", err, None, None)


class FakeDbx:
    """Minimal in-memory stand-in for dropbox.Dropbox: folders must exist to upload."""

    def __init__(self, folders=(), files=()):
        self.folders = {p.lower() for p in folders}
        self.files = {p.lower() for p in files}
        self.calls = []

    def _parent(self, path):
        return path.rsplit("/", 1)[0].lower()

    def files_create_folder_v2(self, path, autorename=False):
        self.calls.append(("create_folder", path))
        assert not autorename
        assert path != "/" and path.startswith("/")
        key = path.lower()
        if key in self.folders:
            raise _api_error(f.CreateFolderError.path(
                f.WriteError.conflict(f.WriteConflictError.folder)))
        if key in self.files:
            raise _api_error(f.CreateFolderError.path(
                f.WriteError.conflict(f.WriteConflictError.file)))
        parent = self._parent(path)
        assert parent == "" or parent in self.folders, f"parent of {path} missing"
        self.folders.add(key)
        return f.CreateFolderResult(f.FolderMetadata(name=path.rsplit("/", 1)[-1], id="id:x",
                                                     path_lower=key, path_display=path))

    def files_upload(self, data, path, mode=None, autorename=False, mute=False,
                     strict_conflict=False):
        self.calls.append(("upload", path))
        if self._parent(path) not in self.folders:
            raise _api_error(f.UploadError.path(f.UploadWriteFailed(
                reason=f.WriteError.malformed_path(None), upload_session_id="s")))
        if path.lower() in self.files and mode == f.WriteMode.add:
            raise _api_error(f.UploadError.path(f.UploadWriteFailed(
                reason=f.WriteError.conflict(f.WriteConflictError.file), upload_session_id="s")))
        self.files.add(path.lower())
        now = dt.datetime(2026, 1, 1)
        return f.FileMetadata(name=path.rsplit("/", 1)[-1], id="id:f", client_modified=now,
                              server_modified=now, rev="0123456789abc", size=len(data),
                              path_lower=path.lower(), path_display=path)


def _transport(fake, allowlist=None):
    return DropboxApiTransport(lambda: "creds", allowlist=allowlist,
                               client_factory=lambda c: fake)


MANIFEST = "/Inkloop/outbox/doc/rev/manifest.json"
PARENTS = ["/Inkloop", "/Inkloop/outbox", "/Inkloop/outbox/doc", "/Inkloop/outbox/doc/rev"]


def test_upload_creates_missing_parents_then_uploads():
    fake = FakeDbx()
    e = _transport(fake).upload(MANIFEST, b"{}")
    assert fake.calls == [("create_folder", p) for p in PARENTS] + [("upload", MANIFEST)]
    assert e.path == MANIFEST and e.size == 2


def test_upload_treats_existing_folders_as_success_and_is_idempotent():
    fake = FakeDbx(folders=PARENTS)
    t = _transport(fake)
    t.upload(MANIFEST, b"{}")
    assert fake.calls == [("create_folder", p) for p in PARENTS] + [("upload", MANIFEST)]
    # Same transport, sibling file: folders are cached, only the upload happens.
    fake.calls.clear()
    t.upload("/Inkloop/outbox/doc/rev/pages/p001.png", b"png")
    assert fake.calls == [("create_folder", "/Inkloop/outbox/doc/rev/pages"),
                          ("upload", "/Inkloop/outbox/doc/rev/pages/p001.png")]
    # A fresh transport (new process) re-checks and still succeeds.
    fake.calls.clear()
    _transport(fake).upload("/Inkloop/outbox/doc/rev/b.txt", b"b")
    assert fake.calls[-1] == ("upload", "/Inkloop/outbox/doc/rev/b.txt")


def test_upload_sources_path_creates_parents():
    fake = FakeDbx()
    _transport(fake).upload("/Inkloop/sources/abc123.md", b"# plan")
    assert fake.calls == [("create_folder", "/Inkloop"), ("create_folder", "/Inkloop/sources"),
                          ("upload", "/Inkloop/sources/abc123.md")]


def test_upload_still_refuses_to_overwrite():
    fake = FakeDbx(folders=["/Inkloop"], files=["/Inkloop/x.md"])
    with pytest.raises(RemoteConflict):
        _transport(fake).upload("/Inkloop/x.md", b"new")


def test_file_in_the_way_of_parent_folder_raises():
    fake = FakeDbx(folders=["/Inkloop"], files=["/Inkloop/outbox"])
    with pytest.raises(TransportError, match="file is in the way"):
        _transport(fake).upload(MANIFEST, b"{}")
    assert not any(c[0] == "upload" for c in fake.calls)


@pytest.mark.parametrize("bad", ["/Photos/x.json", "/x.json", "/Inkloop-evil/a/b.json",
                                 "/Inkloop/../Photos/x.json", "/Supernote2/a.json"])
def test_upload_outside_allowlist_raises_without_creating_anything(bad):
    fake = FakeDbx()
    with pytest.raises(PathNotAllowed):
        _transport(fake).upload(bad, b"x")
    assert fake.calls == []


def test_parents_above_allowlist_root_are_never_created():
    fake = FakeDbx(folders=["/Inkloop"])  # outside our narrower allowlist; assume it exists
    t = _transport(fake, allowlist=PathAllowlist(["/Inkloop/outbox"]))
    t.upload(MANIFEST, b"{}")
    created = [c[1] for c in fake.calls if c[0] == "create_folder"]
    assert created == PARENTS[1:]  # never "/" nor "/Inkloop"


def test_upload_review_dir_via_dropbox_creates_tree(tmp_path):
    review = tmp_path / "outbox" / "doc" / "rev"
    (review / "pages").mkdir(parents=True)
    (review / "manifest.json").write_text("{}")
    (review / "pages" / "p001.png").write_bytes(b"png")
    fake = FakeDbx()
    uploaded = upload_review_dir(_transport(fake), review, "/Inkloop/outbox")
    assert uploaded == [MANIFEST, "/Inkloop/outbox/doc/rev/pages/p001.png"]
    creates = [c[1] for c in fake.calls if c[0] == "create_folder"]
    assert creates == PARENTS + ["/Inkloop/outbox/doc/rev/pages"]  # each folder once
    assert {c[1].lower() for c in fake.calls if c[0] == "upload"} <= fake.files
