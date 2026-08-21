#!/bin/bash
# ci-status.sh — Forgejo Actions runs + PR heads + commit statuses.
# Usage: bash scripts/ci-status.sh [limit] [pr,...]
#   limit  number of recent runs to show (default 5)
#   pr,... comma-separated PR numbers to show heads for (default: 162 178 179 183)
set -euo pipefail
API=thecollective-api
LIMIT="${1:-5}"
PRS="${2:-162,178,179,183}"
TOKEN=$(docker exec "$API" sh -c 'echo "$GIT_HOST_TOKEN"' 2>/dev/null || true)
SCRIPT=$(cat <<EOF
const api = (u) => {
  const r = new Request('http://forgejo.schell.io:3001/api/v1' + u, { headers: { Authorization: 'token ' + process.env.GIT_HOST_TOKEN } });
  return fetch(r).then((x) => x.json());
};
(async () => {
  console.log('=== recent runs (limit ${LIMIT}) ===');
  const runs = await api('/repos/dylan/thecollective/actions/tasks?limit=${LIMIT}');
  for (const r of runs.workflow_runs || []) console.log('run', r.id, r.event, r.status, String(r.head_sha || '').slice(0, 8));
  console.log('=== PR heads ===');
  for (const n of '${PRS}'.split(',')) {
    try {
      const p = await api('/repos/dylan/thecollective/pulls/' + n);
      console.log('PR #' + n + ' head=' + p.head.sha.slice(0, 10));
    } catch { console.log('PR #' + n + ' (not found)'); }
  }
})();
EOF
)
docker exec -e GIT_HOST_TOKEN="$TOKEN" "$API" node -e "$SCRIPT"
