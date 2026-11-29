#!/usr/bin/env bash
# Start (or no-op if already running) the inkloop Dropbox watcher with a restart loop.
# Usage: /workspace/inkloop/start-watcher.sh
# Logs:  /workspace/inkloop/logs/watcher.log
# After a box replacement: restore ~/.config/inkloop/{config.toml,dropbox.secrets}
# (0600) then run this script again. Do not put secrets in this repo.
set -euo pipefail

ROOT=/workspace/inkloop
HOST="$ROOT/host"
LOGDIR="$ROOT/logs"
LOG="$LOGDIR/watcher.log"
PIDFILE="$LOGDIR/watcher.pid"

mkdir -p "$LOGDIR"
cd "$HOST"

if [[ -f "$PIDFILE" ]]; then
  old=$(cat "$PIDFILE" 2>/dev/null || true)
  if [[ -n "${old:-}" ]] && kill -0 "$old" 2>/dev/null; then
    echo "inkloop watch already running (pid $old); log $LOG"
    exit 0
  fi
  rm -f "$PIDFILE"
fi

# New session so the loop survives this shell exiting. Restart on exit.
# Prefer setsid; fall back to nohup.
start_loop() {
  if command -v setsid >/dev/null 2>&1; then
    setsid -f bash -c "
      echo \$\$ > '$PIDFILE'
      cd '$HOST'
      while true; do
        echo \"\$(date -Iseconds) starting inkloop watch\" >> '$LOG'
        uv run inkloop watch >> '$LOG' 2>&1 || true
        echo \"\$(date -Iseconds) watch exited; restarting in 5s\" >> '$LOG'
        sleep 5
      done
    " </dev/null
  else
    nohup bash -c "
      echo \$\$ > '$PIDFILE'
      cd '$HOST'
      while true; do
        echo \"\$(date -Iseconds) starting inkloop watch\" >> '$LOG'
        uv run inkloop watch >> '$LOG' 2>&1 || true
        echo \"\$(date -Iseconds) watch exited; restarting in 5s\" >> '$LOG'
        sleep 5
      done
    " </dev/null >>"$LOG" 2>&1 &
    disown || true
  fi
}

start_loop

for _ in 1 2 3 4 5 6 7 8 9 10; do
  if [[ -f "$PIDFILE" ]] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
    echo "started inkloop watch (pid $(cat "$PIDFILE")); log $LOG"
    exit 0
  fi
  sleep 0.2
done
echo "error: watcher did not start; see $LOG" >&2
exit 1
