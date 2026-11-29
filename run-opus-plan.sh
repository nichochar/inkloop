#!/usr/bin/env bash
# Launch Opus to write PLAN.md. Requires an existing Claude Code OAuth login.
# Never set ANTHROPIC_API_KEY. Never print tokens.
set -euo pipefail
cd /workspace/inkloop
umask 077
if [ -n "${ANTHROPIC_API_KEY:-}" ]; then
  echo "Unsetting ANTHROPIC_API_KEY for this run (OAuth only)." >&2
fi
STATUS="$(env -u ANTHROPIC_API_KEY claude auth status --json 2>/dev/null || true)"
# Do not print the status JSON in case it ever includes tokens; just check loggedIn.
echo "$STATUS" | python3 -c 'import sys,json
raw=sys.stdin.read()
try:
    d=json.loads(raw)
except Exception:
    print("Could not read claude auth status. Is claude installed?", file=sys.stderr)
    sys.exit(2)
if not d.get("loggedIn"):
    print("Claude Code is not logged in. Run: claude auth login --claudeai", file=sys.stderr)
    sys.exit(2)
print("Claude Code is logged in; starting Opus.", file=sys.stderr)
'
LOG=/workspace/inkloop/research-notes/opus-plan.log
mkdir -p /workspace/inkloop/research-notes
env -u ANTHROPIC_API_KEY \
  BASH_DEFAULT_TIMEOUT_MS=120000 \
  timeout 45m \
  claude -p --model opus \
    --permission-mode acceptEdits \
    --allowedTools "Read,Write,Edit,Glob,Grep,Bash,WebSearch,WebFetch" \
    --add-dir /workspace/supernote-research \
    < /workspace/inkloop/BRIEF.md \
    > "$LOG" 2>&1
echo "exit:$?" | tee -a "$LOG"
