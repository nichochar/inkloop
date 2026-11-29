import pytest

from inkloop.config import DEFAULT_ALLOWLIST, NATIVE_SCALE, load_config


def test_defaults(cfg, tmp_path):
    assert cfg.home == tmp_path / "home"
    assert cfg.state_db == tmp_path / "home" / "state.sqlite"
    assert cfg.outbox_dir == tmp_path / "home" / "outbox"
    assert cfg.debounce_seconds == 90
    assert cfg.full_scan_interval_seconds == 600
    assert cfg.path_allowlist == DEFAULT_ALLOWLIST
    assert cfg.webhook_url is None and cfg.post_drafts is False
    assert cfg.ocr_command is None
    assert cfg.template.is_file()
    assert NATIVE_SCALE == pytest.approx(0.24)
    assert (cfg.margin_left_pt, cfg.margin_right_pt) == (36, 110)


def test_toml_and_overrides(tmp_path):
    p = tmp_path / "c.toml"
    p.write_text('debounce_seconds = 5\nwebhook_url = "https://example.invalid/hook"\n'
                 'path_allowlist = ["/Supernote"]\nlocal_root = "~/dbx"\n')
    cfg = load_config(p, debounce_seconds=7)
    assert cfg.debounce_seconds == 7
    assert cfg.webhook_url == "https://example.invalid/hook"
    assert cfg.path_allowlist == ("/Supernote",)
    assert cfg.local_root.name == "dbx" and cfg.local_root.is_absolute()


def test_unknown_key_rejected(tmp_path):
    p = tmp_path / "c.toml"
    p.write_text("dropbox_token = 'nope'\n")
    with pytest.raises(ValueError, match="unknown config key"):
        load_config(p)


def test_dropbox_app_key_and_webhook_env(tmp_path, monkeypatch):
    monkeypatch.delenv("INKLOOP_WEBHOOK_URL", raising=False)
    p = tmp_path / "c.toml"
    p.write_text('dropbox_app_key = "fakekey123"\nwebhook_url = "https://example.invalid/a"\n')
    cfg = load_config(p)
    assert cfg.dropbox_app_key == "fakekey123"
    assert cfg.webhook_url == "https://example.invalid/a"
    monkeypatch.setenv("INKLOOP_WEBHOOK_URL", "https://example.invalid/env")
    assert load_config(p).webhook_url == "https://example.invalid/env"
    monkeypatch.setenv("INKLOOP_WEBHOOK_URL", "  ")  # blank env = unset
    assert load_config(p).webhook_url == "https://example.invalid/a"
