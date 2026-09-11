#!/bin/bash
# collective.sh — start/stop the Collective platform stack (docker compose).
#
# Usage:
#   ./collective.sh start     # api + agents + dispatcher + deploy-runner, wait for the API
#   ./collective.sh stop      # compose down (data volume kept) + clean up leftover workers
#   ./collective.sh restart
#   ./collective.sh status    # containers + API ping
#
# Notes:
#   - The platform runs from THIS directory (docker-compose.yml + .env live here).
#   - Worker containers (agent-worker-*) are spawned per task behind profile "workers";
#     `stop` also cleans up any still running.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

COMPOSE=(docker compose -f "$ROOT/docker-compose.yml" --profile dispatcher --profile deploy-runner)
API_URL="http://localhost:3000/api/ping"

log()  { printf '==> %s\n' "$*"; }
warn() { printf '!!  %s\n' "$*" >&2; }

need_docker() {
  docker info >/dev/null 2>&1 || { warn "Docker is not running — start Docker Desktop first"; exit 1; }
}

wait_api() {
  local f; f="$(mktemp)"
  log "waiting for the API on :3000 ..."
  for _ in $(seq 1 60); do
    if curl -fsS -m 2 -o "$f" "$API_URL" 2>/dev/null; then
      log "API is up: $(cat "$f")"
      rm -f "$f"
      return 0
    fi
    sleep 1
  done
  rm -f "$f"
  warn "API did not answer within 60s — check: docker logs thecollective-api"
  return 1
}

stop_workers() {
  local ids
  ids="$(docker ps -q --filter 'name=thecollective-agent-worker' || true)"
  if [ -n "$ids" ]; then
    log "stopping leftover worker container(s)"
    printf '%s\n' "$ids" | xargs docker stop >/dev/null
  fi
}

cmd_start() {
  need_docker
  log "starting the Collective stack (api, agents, dispatcher, deploy-runner)"
  "${COMPOSE[@]}" up -d
  wait_api
}

cmd_stop() {
  need_docker
  stop_workers
  log "stopping the Collective stack (data volume kept)"
  "${COMPOSE[@]}" down --remove-orphans || warn "compose down reported an error"
}

cmd_status() {
  echo "### containers"
  docker ps --filter 'label=com.docker.compose.project=thecollective' \
    --format '  {{.Names}} | {{.Status}}' || true
  echo
  echo "### API"
  local f; f="$(mktemp)"
  if curl -fsS -m 3 -o "$f" "$API_URL" 2>/dev/null; then
    echo "  up: $(cat "$f")"
  else
    echo "  down (no response on :3000)"
  fi
  rm -f "$f"
}

case "${1:-}" in
  start)   cmd_start ;;
  stop)    cmd_stop ;;
  restart) cmd_stop; cmd_start ;;
  status)  cmd_status ;;
  *) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
