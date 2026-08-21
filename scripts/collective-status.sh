#!/bin/bash
# collective-status.sh — one-shot morning survey: stack, board, CI, agents, LLM.
# Usage: bash scripts/collective-status.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
echo "### time: $(date '+%a %H:%M:%S')"
echo
echo "### platform containers"
docker ps --format '{{.Names}} | {{.Status}}' | grep thecollective- | head -6
echo
echo "### board"
bash "$HERE/board-check.sh" 2>/dev/null || true
echo
echo "### CI"
bash "$HERE/ci-status.sh" 2>/dev/null || true
echo
echo "### agents"
bash "$HERE/agent-health.sh" 2>/dev/null || true
echo
echo "### runner"
bash "$HERE/runner-status.sh" 2>/dev/null || true
echo
echo "### LLM endpoints"
bash "$HERE/llama-swap-health.sh" 2>/dev/null || true
