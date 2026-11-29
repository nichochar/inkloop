"""Configuration for the inkloop host.

Config is a TOML file (default ``~/.config/inkloop/config.toml``, override with
``INKLOOP_CONFIG``). Every key is optional. ``INKLOOP_HOME`` overrides the data
directory (default ``~/inkloop``), which holds ``state.sqlite`` and the local
outbox mirror.

Environment overrides: ``INKLOOP_WEBHOOK_URL`` overrides ``webhook_url`` (keyword
overrides passed to :func:`load_config` still win). ``INKLOOP_WEBHOOK_SECRET`` and
``INKLOOP_DROPBOX_APP_KEY`` are read where they are used (``webhook.py``,
``auth.py``) and are never copied into the ``Config`` object.

Secrets are never stored in this file. The Dropbox refresh token and the webhook
HMAC secret live in separate box-local files (mode 0600) whose *paths* are
configured here. See ``docs/dropbox-credentials.md``.
"""

from __future__ import annotations

import os
import tomllib
from dataclasses import dataclass, field, fields, replace
from pathlib import Path

# Manta screen and the matching native plan page (see PLAN.md §3).
SCREEN_W_PX = 1920
SCREEN_H_PX = 2560
PAGE_W_PT = 460.8  # 6.4 in
PAGE_H_PT = 614.4  # 8.533 in
NATIVE_SCALE = PAGE_W_PT / SCREEN_W_PX  # 0.24 pt per screen px

DEFAULT_ALLOWLIST = ("/Supernote", "/Inkloop")

PACKAGE_DIR = Path(__file__).resolve().parent
PROJECT_DIR = PACKAGE_DIR.parent


def _default_home() -> Path:
    env = os.environ.get("INKLOOP_HOME")
    return Path(env).expanduser() if env else Path.home() / "inkloop"


def _default_config_path() -> Path:
    env = os.environ.get("INKLOOP_CONFIG")
    if env:
        return Path(env).expanduser()
    xdg = os.environ.get("XDG_CONFIG_HOME")
    base = Path(xdg).expanduser() if xdg else Path.home() / ".config"
    return base / "inkloop" / "config.toml"


def _default_secrets_dir() -> Path:
    xdg = os.environ.get("XDG_CONFIG_HOME")
    base = Path(xdg).expanduser() if xdg else Path.home() / ".config"
    return base / "inkloop"


@dataclass
class Config:
    # --- local data -------------------------------------------------------
    home: Path = field(default_factory=_default_home)
    template: Path = PROJECT_DIR / "templates" / "plan.typ"

    # --- page geometry (typesetting) -------------------------------------
    page_width_pt: float = PAGE_W_PT
    page_height_pt: float = PAGE_H_PT
    margin_left_pt: float = 36.0
    margin_right_pt: float = 110.0
    margin_top_pt: float = 36.0
    margin_bottom_pt: float = 36.0
    body_size_pt: float = 11.5

    # --- transport --------------------------------------------------------
    transport: str = "local"  # "local" | "dropbox"
    local_root: Path | None = None  # LocalFolderTransport root (acts as Dropbox "/")
    dropbox_secrets_file: Path = field(
        default_factory=lambda: _default_secrets_dir() / "dropbox.secrets"
    )
    dropbox_app_key: str | None = None  # public client id (PKCE); env INKLOOP_DROPBOX_APP_KEY wins
    path_allowlist: tuple[str, ...] = DEFAULT_ALLOWLIST
    watch_path: str = "/Supernote/Document"
    plans_path: str = "/Supernote/Document/Plans"
    sources_path: str = "/Inkloop/sources"
    dropbox_outbox_path: str = "/Inkloop/outbox"
    upload_outbox: bool = False

    # --- watcher ----------------------------------------------------------
    debounce_seconds: float = 90.0
    full_scan_interval_seconds: float = 600.0
    longpoll_timeout_seconds: int = 120  # Dropbox accepts 30..480

    # --- review output ----------------------------------------------------
    all_pages: bool = False
    ocr_command: str | None = None  # host OCR hook; off by default

    # --- webhook ----------------------------------------------------------
    webhook_url: str | None = None  # env INKLOOP_WEBHOOK_URL wins
    webhook_secret_file: Path | None = None
    post_drafts: bool = False

    @property
    def state_db(self) -> Path:
        return self.home / "state.sqlite"

    @property
    def outbox_dir(self) -> Path:
        return self.home / "outbox"

    @property
    def plans_dir(self) -> Path:
        """Local copy of pushed PDFs (default `push` output dir)."""
        return self.home / "plans"


_PATH_FIELDS = {"home", "template", "local_root", "dropbox_secrets_file", "webhook_secret_file"}


def load_config(path: Path | str | None = None, **overrides) -> Config:
    """Load config from TOML (if present) and apply keyword overrides."""
    cfg = Config()
    cfg_path = Path(path).expanduser() if path else _default_config_path()
    data: dict = {}
    if cfg_path.is_file():
        with cfg_path.open("rb") as fh:
            data = tomllib.load(fh)
    known = {f.name for f in fields(Config)}
    env: dict = {}
    env_url = os.environ.get("INKLOOP_WEBHOOK_URL", "").strip()
    if env_url:
        env["webhook_url"] = env_url
    values = {}
    merged = {**data, **env, **{k: v for k, v in overrides.items() if v is not None}}
    for key, value in merged.items():
        if key not in known:
            raise ValueError(f"unknown config key: {key!r} (in {cfg_path})")
        if key in _PATH_FIELDS and value is not None:
            value = Path(value).expanduser()
        if key == "path_allowlist":
            value = tuple(value)
        values[key] = value
    return replace(cfg, **values)
