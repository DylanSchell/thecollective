#!/bin/bash
# runner-status.sh — Forgejo Actions runner pod + CI run trend.
#
# Usage: bash scripts/runner-status.sh
set -euo pipefail

NS=thecollective
RUNNER_NS=forgejo-runner
KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config-k3s}"

echo "=== runner pods ==="
kubectl --kubeconfig "$KUBECONFIG" -n "$RUNNER_NS" get pods 2>/dev/null \
  | grep runner | head -4 || echo "(none)"

echo "=== runner log (recent) ==="
kubectl --kubeconfig "$KUBECONFIG" -n "$RUNNER_NS" logs runner-0 --since=5m 2>&1 \
  | grep -iE "declared|poller|daemon|error|received task" | tail -4 \
  || echo "(no recent log)"

echo "=== CI trend (last 6 runs) ==="
POD=$(kubectl --kubeconfig "$KUBECONFIG" -n "$NS" get pods -o name 2>/dev/null \
  | grep thecollective-api | head -1 | sed 's|^pod/||')
if [ -z "$POD" ]; then
  echo "error: thecollective-api pod not found in namespace $NS" >&2
  exit 2
fi

SCRIPT=$(cat <<'EOF'
const api = (u) => fetch('https://forgejo.schell.io/api/v1' + u, { headers: { Authorization: 'token ' + process.env.GIT_HOST_TOKEN } }).then((x) => x.json());
(async () => {
  const d = await api('/repos/dylan/thecollective/actions/runs?limit=6');
  for (const r of d.workflow_runs || []) console.log('run', r.id, r.event, r.status);
})();
EOF
)

kubectl --kubeconfig "$KUBECONFIG" -n "$NS" exec "$POD" -- bun -e "$SCRIPT"
