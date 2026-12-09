#!/bin/bash
# agent-health.sh — worker Jobs, active sessions, and trace freshness on k8s.
#
# Usage:
#   bash scripts/agent-health.sh
set -euo pipefail

NS=thecollective
KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config-k3s}"
API_URL="${API_URL:-https://thecollective.schell.io}"

echo "=== worker pods ==="
kubectl --kubeconfig "$KUBECONFIG" -n "$NS" get pods 2>/dev/null \
  | grep agent-worker | head -6 || echo "(none)"

echo "=== worker identities/tasks ==="
for p in $(kubectl --kubeconfig "$KUBECONFIG" -n "$NS" get pods -o name 2>/dev/null \
  | grep agent-worker | head -4 | sed 's|^pod/||'); do
  LOG=$(kubectl --kubeconfig "$KUBECONFIG" -n "$NS" logs "$p" 2>&1 || true)
  ID=$(printf '%s\n' "$LOG" | grep -oE 'identity: [a-z]+@' | head -1)
  TASK=$(printf '%s\n' "$LOG" \
    | grep -oE '(issue [0-9]+|review PR #[0-9]+|rework PR #[0-9]+)' | head -1)
  echo "$p | ${ID:-?} ${TASK:-?}"
done

echo "=== sessions (active, last_seen age) ==="
curl -sS "$API_URL/api/sessions?active=1&limit=6" | python3 -c '
import json, sys, time
data = json.load(sys.stdin)
if isinstance(data, dict):
    data = data.get("sessions", [])
for s in data:
    age = round((time.time() * 1000 - (s.get("last_seen_at") or 0)) / 1000)
    print(
        str(s.get("identity", "")).split("@")[0].ljust(12),
        str(s.get("status", "")).ljust(10),
        "last_seen:", age, "s ago",
        "trace:", s.get("has_trace")
    )
'
