#!/bin/bash
# ci-status.sh — Forgejo Actions runs + PR heads + commit statuses.
#
# Runs inside the thecollective-api pod (it carries GIT_HOST_TOKEN and bun).
#
# Usage: bash scripts/ci-status.sh [limit] [pr,...]
#   limit  number of recent runs to show (default 5)
#   pr,... comma-separated PR numbers to show heads for (default: 162 178 179 183)
set -euo pipefail

NS=thecollective
KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config-k3s}"
LIMIT="${1:-5}"
PRS="${2:-162,178,179,183}"

POD=$(kubectl --kubeconfig "$KUBECONFIG" -n "$NS" get pods -o name 2>/dev/null \
  | grep thecollective-api | head -1 | sed 's|^pod/||')
if [ -z "$POD" ]; then
  echo "error: thecollective-api pod not found in namespace $NS" >&2
  exit 2
fi

SCRIPT=$(cat <<EOF
const api = (u) => {
  const r = new Request('https://forgejo.schell.io/api/v1' + u, { headers: { Authorization: 'token ' + process.env.GIT_HOST_TOKEN } });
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

kubectl --kubeconfig "$KUBECONFIG" -n "$NS" exec "$POD" -- bun -e "$SCRIPT"
