"""Transport interface for Dropbox-style storage, plus two implementations.

* ``LocalFolderTransport`` treats a local directory as the Dropbox account root.
  Used by tests and for running the watcher without credentials.
* ``DropboxApiTransport`` uses the official ``dropbox`` SDK. It never creates or
  prompts for credentials; a missing token raises ``CredentialsNotConfigured``.

Both enforce a code-level **path allowlist** (default ``/Supernote`` and
``/Inkloop``). A Full-Dropbox token cannot be folder-scoped by Dropbox, so this
check is the main guard rail (see ``docs/dropbox-credentials.md``). Paths are
normalized (NFC, no ``.``/``..``, collapsed slashes) and compared
case-insensitively, as Dropbox does, before any I/O happens.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import stat
import time
import unicodedata
import zlib
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable, Protocol, runtime_checkable

from .config import DEFAULT_ALLOWLIST


class TransportError(RuntimeError):
    pass


class PathNotAllowed(TransportError):
    """Path is outside the configured allowlist (or malformed)."""


class CredentialsNotConfigured(TransportError):
    """No Dropbox credentials are available on this box."""


class RemoteConflict(TransportError):
    """Upload refused because the target already exists (we never overwrite)."""


# ------------------------------------------------------------------- paths


def normalize_path(path: str) -> str:
    """Normalize a Dropbox-style path: '/A/b/c'. Raises PathNotAllowed if malformed."""
    if not isinstance(path, str):
        raise PathNotAllowed(f"path must be a string, got {type(path).__name__}")
    p = unicodedata.normalize("NFC", path).replace("\\", "/")
    if "\x00" in p:
        raise PathNotAllowed("path contains NUL")
    if not p.startswith("/"):
        raise PathNotAllowed(f"path must be absolute (start with '/'): {path!r}")
    parts = [seg for seg in p.split("/") if seg != ""]
    for seg in parts:
        if seg in (".", ".."):
            raise PathNotAllowed(f"path traversal segment {seg!r} in {path!r}")
        if seg != seg.strip():
            raise PathNotAllowed(f"leading/trailing whitespace in segment {seg!r}")
    return "/" + "/".join(parts)


def path_key(path: str) -> str:
    """Case-insensitive comparison key (Dropbox paths are case-insensitive)."""
    return normalize_path(path).casefold()


def join(*parts: str) -> str:
    return normalize_path("/" + "/".join(p.strip("/") for p in parts if p))


def parent(path: str) -> str:
    p = normalize_path(path)
    return p.rsplit("/", 1)[0] or "/"


def basename(path: str) -> str:
    return normalize_path(path).rsplit("/", 1)[-1]


class PathAllowlist:
    """Allow a path iff it equals, or is inside, one of the roots. '/' is never allowed."""

    def __init__(self, roots: Iterable[str] = DEFAULT_ALLOWLIST):
        norm = []
        for r in roots:
            n = normalize_path(r)
            if n == "/":
                raise ValueError("the account root '/' cannot be allowlisted")
            norm.append(n)
        if not norm:
            raise ValueError("allowlist must contain at least one root")
        self.roots = tuple(norm)
        self._keys = tuple(r.casefold() for r in norm)

    def allows(self, path: str) -> bool:
        try:
            k = path_key(path)
        except PathNotAllowed:
            return False
        return any(k == r or k.startswith(r + "/") for r in self._keys)

    def check(self, path: str) -> str:
        """Return the normalized path, or raise PathNotAllowed."""
        n = normalize_path(path)
        if not self.allows(n):
            raise PathNotAllowed(f"path {n!r} is outside the allowlist {list(self.roots)}")
        return n

    def __repr__(self) -> str:
        return f"PathAllowlist({list(self.roots)})"


# ----------------------------------------------------------------- entries


@dataclass(frozen=True)
class Entry:
    path: str  # display path, normalized
    name: str
    is_folder: bool = False
    deleted: bool = False
    size: int = 0
    rev: str | None = None
    content_hash: str | None = None
    server_modified: float | None = None

    @property
    def path_lower(self) -> str:
        return self.path.casefold()


@dataclass(frozen=True)
class LongpollResult:
    changes: bool
    backoff: float | None = None


def dropbox_content_hash(data: bytes) -> str:
    """Dropbox's content_hash: sha256 over the concatenated sha256 of 4 MiB blocks."""
    block = 4 * 1024 * 1024
    digests = b"".join(
        hashlib.sha256(data[i:i + block]).digest() for i in range(0, len(data), block)
    )
    return hashlib.sha256(digests).hexdigest()


@runtime_checkable
class Transport(Protocol):
    allowlist: PathAllowlist

    def list_folder(self, path: str, recursive: bool = False) -> list[Entry]: ...
    def download(self, path: str) -> bytes: ...
    def upload(self, path: str, data: bytes, overwrite: bool = False) -> Entry: ...
    def get_latest_cursor(self, path: str, recursive: bool = True) -> str: ...
    def list_changes(self, cursor: str) -> tuple[list[Entry], str]: ...
    def wait_for_changes(self, cursor: str, timeout: int = 120) -> LongpollResult: ...


# Cursors we hand out are "<scope path>\n<recursive>\n<backend cursor>" so we can
# re-check the allowlist on every use even though Dropbox cursors are opaque.
def _wrap_cursor(path: str, recursive: bool, inner: str) -> str:
    raw = json.dumps({"p": path, "r": recursive, "c": inner}).encode()
    return "ilc1." + base64.urlsafe_b64encode(zlib.compress(raw)).decode()


def _unwrap_cursor(cursor: str) -> tuple[str, bool, str]:
    if not isinstance(cursor, str) or not cursor.startswith("ilc1."):
        raise PathNotAllowed("unrecognized cursor (not issued by inkloop)")
    try:
        d = json.loads(zlib.decompress(base64.urlsafe_b64decode(cursor[5:])))
        return d["p"], bool(d["r"]), d["c"]
    except Exception as exc:  # noqa: BLE001
        raise PathNotAllowed(f"malformed cursor: {exc}") from exc


# ------------------------------------------------------- local implementation


class LocalFolderTransport:
    """A local directory that behaves like a Dropbox account root.

    ``/Supernote/Document/x.pdf`` maps to ``<root>/Supernote/Document/x.pdf``.
    Cursors encode a snapshot (path -> mtime_ns, size) so they survive restarts.
    """

    def __init__(self, root: Path | str, allowlist: PathAllowlist | None = None,
                 poll_interval: float = 0.25):
        self.root = Path(root).resolve()
        self.allowlist = allowlist or PathAllowlist()
        self.poll_interval = poll_interval

    def _local(self, path: str) -> Path:
        n = self.allowlist.check(path)
        local = (self.root / n.lstrip("/")).resolve()
        if local != self.root and self.root not in local.parents:
            raise PathNotAllowed(f"{path!r} escapes the local root")
        # Symlinks could point to a non-allowlisted folder inside the root: re-check.
        self.allowlist.check("/" + local.relative_to(self.root).as_posix())
        return local

    def _entry(self, local: Path) -> Entry:
        rel = "/" + local.relative_to(self.root).as_posix()
        st = local.stat()
        if local.is_dir():
            return Entry(path=rel, name=local.name, is_folder=True)
        return Entry(path=rel, name=local.name, size=st.st_size, rev=str(st.st_mtime_ns),
                     server_modified=st.st_mtime)

    def list_folder(self, path: str, recursive: bool = False) -> list[Entry]:
        local = self._local(path)
        if not local.is_dir():
            raise TransportError(f"not a folder: {path}")
        it = local.rglob("*") if recursive else local.iterdir()
        return sorted((self._entry(p) for p in it if not p.name.startswith(".inkloop-tmp")),
                      key=lambda e: e.path_lower)

    def download(self, path: str) -> bytes:
        local = self._local(path)
        if not local.is_file():
            raise TransportError(f"not found: {path}")
        return local.read_bytes()

    def upload(self, path: str, data: bytes, overwrite: bool = False) -> Entry:
        local = self._local(path)
        if local.exists() and not overwrite:
            raise RemoteConflict(f"refusing to overwrite existing {path}")
        local.parent.mkdir(parents=True, exist_ok=True)
        tmp = local.with_name(f".inkloop-tmp-{local.name}")
        tmp.write_bytes(data)
        os.replace(tmp, local)
        e = self._entry(local)
        return Entry(**{**e.__dict__, "content_hash": dropbox_content_hash(data)})

    def get_temporary_link(self, path: str) -> str | None:
        return self._local(path).as_uri()

    # --- change tracking ---------------------------------------------------
    def _snapshot(self, path: str, recursive: bool) -> dict[str, list[int]]:
        local = self._local(path)
        if not local.is_dir():
            return {}
        it = local.rglob("*") if recursive else local.iterdir()
        snap = {}
        for p in it:
            if p.is_file() and not p.name.startswith(".inkloop-tmp"):
                st = p.stat()
                snap["/" + p.relative_to(self.root).as_posix()] = [st.st_mtime_ns, st.st_size]
        return snap

    def get_latest_cursor(self, path: str, recursive: bool = True) -> str:
        n = self.allowlist.check(path)
        inner = json.dumps(self._snapshot(n, recursive), sort_keys=True)
        return _wrap_cursor(n, recursive, inner)

    def list_changes(self, cursor: str) -> tuple[list[Entry], str]:
        path, recursive, inner = _unwrap_cursor(cursor)
        path = self.allowlist.check(path)
        old = json.loads(inner)
        new = self._snapshot(path, recursive)
        changes: list[Entry] = []
        for p, (mt, size) in sorted(new.items()):
            if old.get(p) != [mt, size]:
                changes.append(self._entry(self.root / p.lstrip("/")))
        for p in sorted(set(old) - set(new)):
            changes.append(Entry(path=p, name=p.rsplit("/", 1)[-1], deleted=True))
        return changes, _wrap_cursor(path, recursive, json.dumps(new, sort_keys=True))

    def wait_for_changes(self, cursor: str, timeout: int = 120) -> LongpollResult:
        path, recursive, inner = _unwrap_cursor(cursor)
        path = self.allowlist.check(path)
        old = json.loads(inner)
        deadline = time.monotonic() + timeout
        while True:
            if self._snapshot(path, recursive) != old:
                return LongpollResult(changes=True)
            if time.monotonic() >= deadline:
                return LongpollResult(changes=False)
            time.sleep(min(self.poll_interval, max(0.0, deadline - time.monotonic())))


# ------------------------------------------------------------ Dropbox API impl


@dataclass(frozen=True)
class DropboxCredentials:
    app_key: str
    refresh_token: str
    app_secret: str | None = None  # not needed for PKCE-issued refresh tokens

    def __repr__(self) -> str:  # never leak secrets into logs
        return f"DropboxCredentials(app_key={self.app_key[:4]}…, refresh_token=<redacted>)"


TokenProvider = Callable[[], DropboxCredentials]


def secrets_file_provider(path: Path | str) -> TokenProvider:
    """Read ``KEY=VALUE`` lines from a 0600 file at call time.

    Keys: DROPBOX_APP_KEY, DROPBOX_REFRESH_TOKEN, optional DROPBOX_APP_SECRET.
    The file is written (mode 0600) by ``inkloop auth`` (see ``inkloop/auth.py``);
    this reader never creates it.
    """
    p = Path(path).expanduser()

    def provide() -> DropboxCredentials:
        if not p.is_file():
            raise CredentialsNotConfigured(
                f"Dropbox credentials not configured: {p} does not exist. "
                "Run `inkloop auth` (see host/docs/dropbox-credentials.md)."
            )
        mode = stat.S_IMODE(p.stat().st_mode)
        if mode & 0o077:
            raise CredentialsNotConfigured(
                f"refusing to read {p}: permissions {oct(mode)} are too open; chmod 600 it"
            )
        values: dict[str, str] = {}
        for line in p.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            values[k.strip()] = v.strip().strip("'\"")
        key, token = values.get("DROPBOX_APP_KEY"), values.get("DROPBOX_REFRESH_TOKEN")
        if not key or not token:
            raise CredentialsNotConfigured(
                f"{p} must define DROPBOX_APP_KEY and DROPBOX_REFRESH_TOKEN"
            )
        return DropboxCredentials(key, token, values.get("DROPBOX_APP_SECRET") or None)

    return provide


class DropboxApiTransport:
    """Dropbox API transport. Allowlist checks always run before any network/credential use."""

    def __init__(self, token_provider: TokenProvider | Path | str | None,
                 allowlist: PathAllowlist | None = None,
                 client_factory: Callable[[DropboxCredentials], object] | None = None):
        if token_provider is None:
            raise CredentialsNotConfigured(
                "Dropbox credentials not configured (no token provider). "
                "See host/docs/dropbox-credentials.md."
            )
        if isinstance(token_provider, (str, Path)):
            token_provider = secrets_file_provider(token_provider)
        self._provider = token_provider
        self.allowlist = allowlist or PathAllowlist()
        self._client_factory = client_factory or self._default_client
        self._dbx = None
        self._known_folders: set[str] = set()  # casefolded paths known to exist

    @staticmethod
    def _default_client(creds: DropboxCredentials):
        import dropbox  # imported lazily; only needed with real credentials

        return dropbox.Dropbox(
            oauth2_refresh_token=creds.refresh_token,
            app_key=creds.app_key,
            app_secret=creds.app_secret,
            user_agent="inkloop-host/0.1",
            timeout=600,  # longpoll may hold the connection up to 480 s + jitter
        )

    def _client(self):
        if self._dbx is None:
            self._dbx = self._client_factory(self._provider())
        return self._dbx

    def _to_entry(self, md) -> Entry | None:
        import dropbox.files as f

        path = getattr(md, "path_display", None) or getattr(md, "path_lower", None)
        if not path or not self.allowlist.allows(path):
            return None  # defense in depth: never surface entries outside the allowlist
        path = normalize_path(path)
        if isinstance(md, f.FileMetadata):
            return Entry(path=path, name=md.name, size=md.size, rev=md.rev,
                         content_hash=md.content_hash,
                         server_modified=md.server_modified.timestamp() if md.server_modified else None)
        if isinstance(md, f.FolderMetadata):
            return Entry(path=path, name=md.name, is_folder=True)
        if isinstance(md, f.DeletedMetadata):
            return Entry(path=path, name=md.name, deleted=True)
        return None

    def _collect(self, result) -> tuple[list[Entry], str]:
        entries = [e for e in (self._to_entry(m) for m in result.entries) if e]
        dbx = self._client()
        while result.has_more:
            result = dbx.files_list_folder_continue(result.cursor)
            entries.extend(e for e in (self._to_entry(m) for m in result.entries) if e)
        return entries, result.cursor

    def list_folder(self, path: str, recursive: bool = False) -> list[Entry]:
        n = self.allowlist.check(path)  # '/' can never pass, so no root-recursive listing
        entries, _ = self._collect(self._client().files_list_folder(n, recursive=recursive))
        return entries

    def download(self, path: str) -> bytes:
        n = self.allowlist.check(path)
        _md, resp = self._client().files_download(n)
        try:
            return resp.content
        finally:
            resp.close()

    def _ensure_folder(self, path: str) -> None:
        """Create ``path`` as a folder; "already exists as a folder" counts as success."""
        import dropbox

        n = self.allowlist.check(path)  # never '/', never outside the allowlist
        key = n.casefold()
        if key in self._known_folders:
            return
        try:
            self._client().files_create_folder_v2(n, autorename=False)
        except dropbox.exceptions.ApiError as exc:
            err = exc.error
            conflict = (getattr(err, "is_path", lambda: False)()
                        and err.get_path().is_conflict())
            if not conflict:
                raise
            if not err.get_path().get_conflict().is_folder():
                raise TransportError(f"cannot create folder {n}: a file is in the way") from exc
        self._known_folders.add(key)

    def _ensure_parents(self, path: str) -> None:
        """Create every missing ancestor folder of ``path`` that lies inside the allowlist.

        Ancestors above an allowlist root (and '/') are never touched. Folders known
        to exist are cached per transport instance, so a review-dir upload costs at
        most one create call per folder.
        """
        n = self.allowlist.check(path)
        ancestors = []
        p = parent(n)
        while p != "/":
            ancestors.append(p)
            p = parent(p)
        for folder in reversed(ancestors):  # shallowest first
            if self.allowlist.allows(folder):
                self._ensure_folder(folder)

    def upload(self, path: str, data: bytes, overwrite: bool = False) -> Entry:
        import dropbox
        import dropbox.files as f

        n = self.allowlist.check(path)
        self._ensure_parents(n)
        mode = f.WriteMode.overwrite if overwrite else f.WriteMode.add
        try:
            md = self._client().files_upload(data, n, mode=mode, autorename=False, mute=True,
                                             strict_conflict=not overwrite)
        except dropbox.exceptions.ApiError as exc:
            err = exc.error
            if getattr(err, "is_path", lambda: False)() and err.get_path().reason.is_conflict():
                raise RemoteConflict(f"refusing to overwrite existing {n}") from exc
            raise
        return self._to_entry(md)

    def get_temporary_link(self, path: str) -> str:
        n = self.allowlist.check(path)
        return self._client().files_get_temporary_link(n).link

    def get_latest_cursor(self, path: str, recursive: bool = True) -> str:
        n = self.allowlist.check(path)
        res = self._client().files_list_folder_get_latest_cursor(n, recursive=recursive)
        return _wrap_cursor(n, recursive, res.cursor)

    def list_changes(self, cursor: str) -> tuple[list[Entry], str]:
        path, recursive, inner = _unwrap_cursor(cursor)
        n = self.allowlist.check(path)
        entries, new_inner = self._collect(self._client().files_list_folder_continue(inner))
        return entries, _wrap_cursor(n, recursive, new_inner)

    def wait_for_changes(self, cursor: str, timeout: int = 120) -> LongpollResult:
        path, _recursive, inner = _unwrap_cursor(cursor)
        self.allowlist.check(path)
        timeout = max(30, min(480, int(timeout)))  # Dropbox accepts 30..480 s
        res = self._client().files_list_folder_longpoll(inner, timeout=timeout)
        return LongpollResult(changes=bool(res.changes), backoff=res.backoff)


def make_transport(cfg) -> Transport:
    """Build the configured transport (``cfg`` is an ``inkloop.config.Config``)."""
    allow = PathAllowlist(cfg.path_allowlist)
    if cfg.transport == "local":
        if cfg.local_root is None:
            raise TransportError("transport=local requires local_root (or --local-root)")
        return LocalFolderTransport(cfg.local_root, allowlist=allow)
    if cfg.transport == "dropbox":
        return DropboxApiTransport(cfg.dropbox_secrets_file, allowlist=allow)
    raise TransportError(f"unknown transport {cfg.transport!r}")
