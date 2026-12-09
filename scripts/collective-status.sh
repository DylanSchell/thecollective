#!/bin/bash
# collective-status.sh — one-shot health snapshot of the Collective on k3s.
#
# Usage:
#   bash scripts/collective-status.sh
set -euo pipefail

NS=thecollective
KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config-k3s}"
API_URL="${API_URL:-https://thecollective.schell.io}"

echo "### platform pods"
kubectl --kubeconfig "$KUBECONFIG" -n "$NS" get pods 2>/dev/null \
  | grep -E 'thecollective-(api|agents|dispatcher)' || true

echo
echo "### api health"
curl -sS -o /dev/null -w 'dashboard %{http_code} in %{time_total}s\n' \
  "$API_URL/api/dashboard" || true
curl -sS -o /dev/null -w 'issues    %{http_code} in %{time_total}s\n' \
  "$API_URL/api/issues" || true

echo
echo "### board"
bash "$(dirname "$0")/board-check.sh" || true

echo
echo "### agents"
bash "$(dirname "$0")/agent-health.sh" || true

echo
echo "### CI"
bash "$(dirname "$0")/ci-status.sh" || true

echo
echo "### forgejo runner"
bash "$(dirname "$0")/runner-status.sh" || true
