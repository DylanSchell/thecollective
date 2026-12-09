#!/bin/bash
# board-check.sh — current board state straight from the Collective SQLite DB.
#
# Runs inside the live thecollective-api pod (k8s namespace `thecollective`).
#
# Usage:
#   bash scripts/board-check.sh          # open work (status != done)
#   bash scripts/board-check.sh --all    # include done issues
set -euo pipefail

NS=thecollective
KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config-k3s}"
WHERE="status != 'done'"
if [ "${1:-}" = "--all" ]; then WHERE="1=1"; fi

POD=$(kubectl --kubeconfig "$KUBECONFIG" -n "$NS" get pods -o name 2>/dev/null \
  | grep thecollective-api | head -1 | sed 's|^pod/||')
if [ -z "$POD" ]; then
  echo "error: thecollective-api pod not found in namespace $NS" >&2
  exit 2
fi

SCRIPT='
const { Database } = require("bun:sqlite");
const db = new Database("/data/thecollective.db", { readonly: true });
const rows = db.query(`SELECT id, status, assignee_id, pr_number, ci_error FROM issues WHERE ${process.env.BOARD_WHERE} ORDER BY id`).all();
for (const r of rows) {
  console.log(
    "#" + String(r.id).padEnd(4),
    String(r.status).padEnd(12),
    "assignee:" + String(r.assignee_id || "-").padEnd(5),
    "pr:" + String(r.pr_number || "-").padEnd(5),
    "ci:" + (r.ci_error ? "SET" : "-")
  );
}
'

kubectl --kubeconfig "$KUBECONFIG" -n "$NS" exec "$POD" -- \
  env BOARD_WHERE="$WHERE" bun -e "$SCRIPT"
