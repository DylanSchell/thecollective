#!/bin/bash
# agent-health.sh — worker containers, agent sessions (heartbeats), trace freshness.
# Usage: bash scripts/agent-health.sh
set -euo pipefail
API=thecollective-api
echo "=== worker containers ==="
docker ps --format '{{.Names}} | {{.Status}}' | grep worker | head -6 || echo "(none)"
echo "=== worker identities/tasks ==="
for c in $(docker ps --format '{{.Names}}' | grep worker | head -4); do
  ID=$(docker logs "$c" 2>&1 | grep -oE "identity: [a-z]+@" | head -1)
  TASK=$(docker logs "$c" 2>&1 | grep -oE "(issue [0-9]+|review PR #[0-9]+|rework PR #[0-9]+)" | head -1)
  echo "$c | $ID $TASK"
done 2>/dev/null || true
echo "=== sessions (heartbeats, ms ago) ==="
SCRIPT=$(cat <<'EOF'
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/data/thecollective.db', { readOnly: true });
const ss = db.prepare("SELECT identity, status, last_seen_at FROM sessions WHERE status='active' ORDER BY last_seen_at DESC LIMIT 6").all();
for (const s of ss) console.log(String(s.identity||'').split('@')[0].padEnd(12), s.status, 'ms ago:', Math.round((Date.now()-s.last_seen_at)/1000));
EOF
)
docker exec "$API" node -e "$SCRIPT" 2>/dev/null
echo "=== newest traces (mtime) ==="
W=$(docker ps --format '{{.Names}}' | grep worker | head -1)
if [ -n "$W" ]; then
  docker exec "$W" sh -c 'ls -la --time-style=+%H:%M /collective-traces/sessions/ 2>/dev/null | tail -4'
else
  echo "(no workers)"
fi
