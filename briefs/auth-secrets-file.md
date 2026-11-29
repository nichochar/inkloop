# Add `inkloop auth --secrets-file` so the Cloudflare Dropbox app cannot clobber the box token

You are Claude Opus. A small, careful change to the existing Python host only. Do not deploy, do not print secrets, do not use ANTHROPIC_API_KEY, do not git init/commit.

**Why:** `inkloop auth` writes to `~/.config/inkloop/dropbox.secrets` (the live box app `inkloop-nicholas`). Nicholas will soon mint a *second* refresh token for a new Dropbox app (`inkloop-cloud`) that goes only onto Cloudflare. If he runs `inkloop auth --force` with the new app key, it would overwrite the box token and break the one-week shadow run.

**Change:**
1. Add `--secrets-file PATH` to `inkloop auth`. When set, write (0600, same atomic/safety rules as today) to that path instead of `cfg.dropbox_secrets_file`. The default path is untouched.
2. Add `--app-key KEY` (optional). When set, it wins over config/env for that run only, so he doesn't have to change `config.toml` `dropbox_app_key` (that's the box app key).
3. In `--dry-run` output, print which secrets path and which app key source would be used (not the key itself if that's already policy; if today it prints the key as a public client id, stay consistent).
4. Tests in `host/tests/test_auth.py`: running with `--secrets-file <other>` does not create or modify the default secrets path; `--app-key` is used in the authorize URL; existing tests still pass.
5. One or two lines in `host/docs/dropbox-credentials.md` and `host/README.md` if it already documents auth: how to mint a *second* app's token without touching the box file, e.g.
   `uv run inkloop auth --app-key <new-app-key> --secrets-file ~/.config/inkloop/dropbox-cloud.secrets`
   Stress: never `--force` the default file for the cloud app; never commit that file.

Do not change Dropbox allowlist, watcher, or workers/. Run `cd /workspace/inkloop/host && uv run pytest tests/test_auth.py` (and the full suite if quick enough).
