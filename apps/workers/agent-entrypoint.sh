#!/usr/bin/env sh
# In-stack agent entrypoint (Spec 01/02).
#
# Runs one standard pi cycle as <identity> inside an ephemeral container:
#   docker compose run --rm agent-worker /app/apps/workers/agent-entrypoint.sh devon@thecollective.com
#
# Responsibilities:
#   1. Provision git credentials for the AGENT's Forgejo identity (per-identity
#      token injected as FG_TOKEN by the dispatcher — email local-part = Forgejo
#      username), so pushes/commits are attributed to the agent, not the operator.
#   2. Run the pi bridge exactly like the host wrapper (bun run agent:pi).
#
# SECURITY (issue #110): the all-identities tokens file is NEVER mounted into a
# worker. Each worker receives exactly ONE secret — its own identity's token — as
# the FG_TOKEN env var, scoped per dispatched identity. A worker therefore cannot
# read another identity's token and cannot impersonate them on git.
#
# Env (from compose): IDENTITY (or argv[1]), DSH_API, WORKSPACE_DIR, PI_*,
# LLAMA_SWAP_URL, GIT_HOST_BASE_URL, FG_TOKEN, GIT_COMMITTER_NAME/EMAIL.
set -eu

IDENTITY="${1:-${IDENTITY:?missing identity}}"
FG_USER="$(printf '%s' "$IDENTITY" | cut -d@ -f1)"

# 1. Per-identity git credentials (push as the agent, not as the operator).
#    FG_TOKEN is the single per-identity secret injected by the dispatcher. There
#    is deliberately NO fallback to a tokens file here — none is mounted, so the
#    only credential a worker can ever hold is its own.
TOKEN="${FG_TOKEN:-}"
if [ -n "$TOKEN" ] && [ -n "${GIT_HOST_BASE_URL:-}" ]; then
  SCHEME="$(printf '%s' "$GIT_HOST_BASE_URL" | sed -E 's|://.*||')"
  HOST="$(printf '%s' "$GIT_HOST_BASE_URL" | sed -E 's|^https?://||')"
  printf '%s://%s:%s@%s\n' "$SCHEME" "$FG_USER" "$TOKEN" "$HOST" > "$HOME/.git-credentials"
  chmod 600 "$HOME/.git-credentials"
  git config --global credential.helper store
fi
git config --global user.name "${GIT_COMMITTER_NAME:-$FG_USER}"
git config --global user.email "${GIT_COMMITTER_EMAIL:-$IDENTITY}"

# 1b. Project workspace bootstrap (optional WORKSPACE_REPO=owner/name).
# Clones/updates the project repo into WORKSPACE_DIR/<repo-name> with the AGENT's
# credentials — a per-repo subdirectory so different repos never collide in the
# shared workspace volume (and a stale clone of another project can't hijack the
# run). The effective WORKSPACE_DIR is re-exported to the repo directory so the
# workspace-scoping logic matches the right project.
#
# Workspaces are per-run container-local (no volume): a fresh clone every run,
# torn down with the container. WORKSPACE_DIR must EXIST for all roles (even
# repo-less ones like support) — the bridge spawns pi with cwd=$WORKSPACE_DIR.
mkdir -p "$WORKSPACE_DIR"
if [ -n "${WORKSPACE_REPO:-}" ] && [ -n "${TOKEN:-}" ] && [ -n "${HOST:-}" ]; then
  REPO_NAME="${WORKSPACE_REPO##*/}"
  REPO_DIR="$WORKSPACE_DIR/$REPO_NAME"
  REPO_URL="${SCHEME}://${FG_USER}:${TOKEN}@${HOST}/${WORKSPACE_REPO}.git"
  mkdir -p "$WORKSPACE_DIR"
  if [ ! -d "$REPO_DIR/.git" ]; then
    git clone -q "$REPO_URL" "$REPO_DIR"
    # scrub the embedded token from the remote URL (auth stays in the credential store)
    git -C "$REPO_DIR" remote set-url origin "${SCHEME}://${HOST}/${WORKSPACE_REPO}.git"
  else
    # PRISTINE bootstrap — every run starts from a clean checkout of origin/main,
    # never from the previous run's residue. The shared workspace volume persists
    # across runs, so without this a worker inherits the last run's uncommitted
    # changes, untracked junk, stale local branches, and stashes (observed: a
    # space-invaders run opening a workspace full of 2048-era branches + a stashed
    # WIP — the model spent its cycle re-encountering a done ticket's state).
    git -C "$REPO_DIR" fetch -q --prune origin || true
    git -C "$REPO_DIR" checkout -q -f main 2>/dev/null || git -C "$REPO_DIR" checkout -q -f -b main origin/main
    git -C "$REPO_DIR" reset -q --hard origin/main
    git -C "$REPO_DIR" clean -q -fdx
    git -C "$REPO_DIR" stash clear 2>/dev/null || true
    # Drop stale local branches from completed runs — but ONLY ones that exist on
    # origin (pushed = recoverable). Un-pushed branches may hold a failed run's
    # only copy of the work, so they are kept.
    git -C "$REPO_DIR" for-each-ref --format='%(refname:short)' refs/heads/ | while read -r b; do
      [ "$b" = "main" ] && continue
      if git -C "$REPO_DIR" show-ref -q --verify "refs/remotes/origin/$b"; then
        git -C "$REPO_DIR" branch -q -D "$b" 2>/dev/null || true
      fi
    done
  fi
  export WORKSPACE_DIR="$REPO_DIR"
  export PI_PROJECT_DIR="$REPO_DIR"
  export CONTEXT_MODE_PROJECT_DIR="$REPO_DIR"
  # AGit guard (deterministic): Forgejo auto-creates a PR for every refs/for/...
  # push — silent duplicates that never register a board back-link (observed: a
  # confused model pushed 8+ AGit topics for one issue). Direct pushes to main
  # are the same bypass class (juniorbot's direct main push shipped the
  # whack-a-mole fix without a PR, orphaning PR #21 and stranding #82 in
  # review). All changes go via a named feature branch + open_pr; in rework,
  # push to the already-checked-out feature branch (the PR's head branch).
  # Written every run (fresh clone or pristine reset) so it can never rot.
  cat > "$REPO_DIR/.git/hooks/pre-push" <<'HOOK'
#!/bin/sh
while read _local_ref _local_sha _remote_ref _remote_sha; do
  case "$_remote_ref" in
    refs/for/*) echo "refusing refs/for/... push — open_pr is the only PR-creation path" >&2; exit 1 ;;
    refs/heads/main) echo "refusing direct push to main — all changes go via a feature branch + PR (rework: push to the checked-out feature branch)" >&2; exit 1 ;;
  esac
done
exit 0
HOOK
  chmod +x "$REPO_DIR/.git/hooks/pre-push"
fi

# 1c. Review runs (REVIEW_PR=<number>): the reviewer inspects the PR's actual
# code, so fetch the PR head and check it out (the default branch stays
# pristine; the review compares HEAD against origin/main via git). Forgejo
# exposes refs/pull/<n>/head. If the fetch fails (no such PR), stay on main and
# let the review instruction fall back to inspecting the repo + the PR data.
if [ -n "${REVIEW_PR:-}" ] && [ -n "${WORKSPACE_DIR:-}" ] && [ -d "$WORKSPACE_DIR/.git" ]; then
  if git -C "$WORKSPACE_DIR" fetch -q origin "pull/${REVIEW_PR}/head:review-pr-${REVIEW_PR}" 2>/dev/null; then
    git -C "$WORKSPACE_DIR" checkout -q -f "review-pr-${REVIEW_PR}" 2>/dev/null && echo "[workspace] PR #${REVIEW_PR} head checked out for review" || true
    # Deterministic review evidence: materialize the exact change under review
    # (origin/main...HEAD) so the review instruction can embed it — the reviewer
    # sees the diff before any verdict. Non-fatal; the git guidance in the
    # instruction is the fallback.
    git -C "$WORKSPACE_DIR" fetch -q origin main 2>/dev/null || true
    git -C "$WORKSPACE_DIR" diff origin/main...HEAD --stat > "$WORKSPACE_DIR/pr.diff.stat" 2>/dev/null || true
    git -C "$WORKSPACE_DIR" diff origin/main...HEAD > "$WORKSPACE_DIR/pr.diff" 2>/dev/null || true
  else
    echo "[workspace] could not fetch PR #${REVIEW_PR} head — reviewing on main"
  fi
fi

# 1d. Rework runs (REWORK_PR=<number>): a rework must push fixes to the PR's
# EXISTING feature branch — check it out (like the review path) so the model's
# only sane move is fix -> push to that branch; the git-truth sweep re-enters
# review when the head changes. Resolve the real branch name via the Forgejo
# API (falls back to a local rework-pr-<n> branch named from the PR ref).
if [ -n "${REWORK_PR:-}" ] && [ -n "${WORKSPACE_DIR:-}" ] && [ -d "$WORKSPACE_DIR/.git" ] && [ -n "${TOKEN:-}" ] && [ -n "${GIT_HOST_BASE_URL:-}" ]; then
  REWORK_BRANCH=""
  REWORK_HEAD_REF=$(curl -s -m 15 -H "Authorization: token $TOKEN" "${GIT_HOST_BASE_URL%/}/api/v1/repos/${WORKSPACE_REPO}/pulls/${REWORK_PR}" 2>/dev/null | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const p=JSON.parse(d);process.stdout.write(p.head?.ref||"")}catch{}})' 2>/dev/null || true)
  if [ -n "$REWORK_HEAD_REF" ] && [ "$REWORK_HEAD_REF" != "main" ]; then
    if git -C "$WORKSPACE_DIR" fetch -q origin "pull/${REWORK_PR}/head:refs/remotes/origin/${REWORK_HEAD_REF}" 2>/dev/null; then
      git -C "$WORKSPACE_DIR" checkout -q -f "$REWORK_HEAD_REF" 2>/dev/null && REWORK_BRANCH="$REWORK_HEAD_REF" && echo "[workspace] rework PR #${REWORK_PR} head branch '${REWORK_HEAD_REF}' checked out — push fixes to THIS branch, do NOT create a new PR" || true
    fi
  fi
  if [ -z "$REWORK_BRANCH" ]; then
    if git -C "$WORKSPACE_DIR" fetch -q origin "pull/${REWORK_PR}/head:rework-pr-${REWORK_PR}" 2>/dev/null; then
      git -C "$WORKSPACE_DIR" checkout -q -f "rework-pr-${REWORK_PR}" 2>/dev/null && echo "[workspace] rework PR #${REWORK_PR} checked out as local 'rework-pr-${REWORK_PR}' (could not resolve head branch)" || true
    fi
  fi
fi
# Mark this as an in-stack worker so the bridge writes pi's provider config
# (models.json/settings.json) — the image no longer ships the llama-swap
# provider extension. The host wrapper must NOT do this (it has its own ~/.pi).
export PI_STACK_CONFIG=1
cd /app
exec bun run agent:pi "$IDENTITY"
