#!/bin/bash
# board-check.sh — the issues board state from the collective DB.
# Usage: bash scripts/board-check.sh [--all]
#   --all  include done issues
set -euo pipefail
API=thecollective-api
WHERE="status != 'done'"
[ "${1:-}" = "--all" ] && WHERE="1=1"
SCRIPT=$(cat <<'EOF'
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/data/thecollective.db', { readOnly: true });
const where = process.argv[1] || "status != 'done'";
const rows = db.prepare(`SELECT id, status, assignee_id, pr_number, ci_error FROM issues WHERE ${where} ORDER BY id`).all();
for (const r of rows) console.log('#'+String(r.id).padEnd(3), String(r.status).padEnd(12), String(r.assignee_id||'-').padEnd(12), 'pr:'+String(r.pr_number||'-').padEnd(4), 'ci:'+(r.ci_error ? 'SET' : '-'));
EOF
)
docker exec "$API" node -e "$SCRIPT" "$WHERE" 2>/dev/null \
  || { docker cp <(echo "$SCRIPT") "$API":/tmp/board-check.js && docker exec "$API" node /tmp/board-check.js "$WHERE"; }
