#!/bin/bash
# runner-status.sh — Forgejo Actions runner + its dind companion + CI run trend.
# Usage: bash scripts/runner-status.sh
set -euo pipefail
echo "=== containers ==="
docker ps -a --format '{{.Names}} | {{.Status}}' | grep -E "^runner |^docker_dind" | head -2
echo "=== runner log (recent) ==="
docker logs runner --since 5m 2>&1 | grep -iE "declared|poller|daemon|error|received task" | tail -4 || echo "(no recent log)"
echo "=== CI trend (last 6 runs) ==="
API=thecollective-api
TOKEN=$(docker exec "$API" sh -c 'echo "$GIT_HOST_TOKEN"' 2>/dev/null || true)
SCRIPT=$(cat <<EOF
const api = (u) => fetch('http://forgejo.schell.io:3001/api/v1' + u, { headers: { Authorization: 'token ' + process.env.GIT_HOST_TOKEN } }).then((x) => x.json());
(async () => {
  const d = await api('/repos/dylan/thecollective/actions/runs?limit=6');
  for (const r of d.workflow_runs || []) console.log('run', r.id, r.event, r.status);
})();
EOF
)
docker exec -e GIT_HOST_TOKEN="$TOKEN" "$API" node -e "$SCRIPT"
