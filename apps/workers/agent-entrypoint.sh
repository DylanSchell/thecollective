#!/usr/bin/env sh
# In-stack agent entrypoint (Spec 01/02).
#
# Runs one standard pi cycle as <identity> inside an ephemeral container:
#   docker compose run --rm agent-worker /app/apps/workers/agent-entrypoint.sh devon@thecollective.com
#
# Responsibilities:
#   1. Provision git credentials for the AGENT's Forgejo identity (per-identity
#      token from the mounted secrets file; email local-part = Forgejo username),
#      so pushes/commits are attributed to the agent, not the operator.
#   2. Run the pi bridge exactly like the host wrapper (pnpm agent:pi).
#
# Env (from compose): IDENTITY (or argv[1]), DSH_API, WORKSPACE_DIR, PI_*,
# LLAMA_SWAP_URL, GIT_HOST_BASE_URL, FORGEJO_TOKENS_FILE, GIT_COMMITTER_NAME/EMAIL.
set -eu

IDENTITY="${1:-${IDENTITY:?missing identity}}"
FG_USER="$(printf '%s' "$IDENTITY" | cut -d@ -f1)"

# 1. Per-identity git credentials (push as the agent, not as the operator).
if [ -n "${FORGEJO_TOKENS_FILE:-}" ] && [ -s "$FORGEJO_TOKENS_FILE" ] && [ -n "${GIT_HOST_BASE_URL:-}" ]; then
  TOKEN="$(node -e 'const fs=require("fs");const t=JSON.parse(fs.readFileSync(process.env.FORGEJO_TOKENS_FILE,"utf8"));process.stdout.write(t[process.argv[1]]||"")' "$FG_USER" 2>/dev/null || true)"
  if [ -n "$TOKEN" ]; then
    HOST="$(printf '%s' "$GIT_HOST_BASE_URL" | sed -E 's|^https?://||')"
    printf 'http://%s:%s@%s\n' "$FG_USER" "$TOKEN" "$HOST" > /root/.git-credentials
    chmod 600 /root/.git-credentials
    git config --global credential.helper store
  fi
fi
git config --global user.name "${GIT_COMMITTER_NAME:-$FG_USER}"
git config --global user.email "${GIT_COMMITTER_EMAIL:-$IDENTITY}"

# 1b. Project workspace bootstrap (optional WORKSPACE_REPO=owner/name).
# Clones/updates the project repo into WORKSPACE_DIR/<repo-name> with the AGENT's
# credentials — a per-repo subdirectory so different repos never collide in the
# shared workspace volume (and a stale clone of another project can't hijack the
# run). The effective WORKSPACE_DIR is re-exported to the repo directory so the
# workspace-scoping logic matches the right project.
if [ -n "${WORKSPACE_REPO:-}" ] && [ -n "${TOKEN:-}" ] && [ -n "${HOST:-}" ]; then
  REPO_NAME="${WORKSPACE_REPO##*/}"
  REPO_DIR="$WORKSPACE_DIR/$REPO_NAME"
  REPO_URL="http://${FG_USER}:${TOKEN}@${HOST}/${WORKSPACE_REPO}.git"
  mkdir -p "$WORKSPACE_DIR"
  if [ ! -d "$REPO_DIR/.git" ]; then
    git clone -q "$REPO_URL" "$REPO_DIR"
    # scrub the embedded token from the remote URL (auth stays in the credential store)
    git -C "$REPO_DIR" remote set-url origin "http://${HOST}/${WORKSPACE_REPO}.git"
  else
    git -C "$REPO_DIR" fetch -q origin || true
    git -C "$REPO_DIR" checkout -q main 2>/dev/null || true
    git -C "$REPO_DIR" pull -q --ff-only origin main || true
  fi
  export WORKSPACE_DIR="$REPO_DIR"
  export PI_PROJECT_DIR="$REPO_DIR"
  export CONTEXT_MODE_PROJECT_DIR="$REPO_DIR"
fi

# 2. Standard pi cycle (the pi bridge wires the session + Collective tools).
cd /app
exec pnpm agent:pi "$IDENTITY"
