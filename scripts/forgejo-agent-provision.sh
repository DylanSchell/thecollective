#!/usr/bin/env bash
# forgejo-agent-provision.sh
#
# Deterministic Forgejo config fix for agent identity push access (issue #111).
#
# Root cause this fixes (Forgejo config level, NOT a code workaround):
#   Agent Forgejo users (rex, juniorbot, pebble, ...) are members of the
#   'thecollective' ORG, which grants push on ORG-owned repos. But the canonical
#   project repo lives under a PERSONAL namespace (dylan/thecollective), and
#   personal repos do NOT inherit org membership. An agent that is not an explicit
#   WRITE COLLABORATOR on dylan/thecollective is rejected at pre-receive:
#       "User rex is not allowed to push to branch feat/..."
#   even though its API token is valid and scoped for write (the same token has
#   push on the org repos). rex's collaborator lookup returns "not found" and
#   repo permissions show push=false.
#
# The fix: add each agent as a write COLLABORATOR on the managed personal repos.
# main branch protection is left untouched — this only grants collaborator write,
# which is exactly what enables feature-branch pushes without weakening protection
# on main.
#
# The script is idempotent and safe. Default run AUDITS (no changes). Pass --apply
# to perform the collaborator grant, which requires a repo-admin (owner) token.
#
# Usage:
#   FORGEJO_BASE_URL=... FORGEJO_TOKENS_FILE=... \
#     bash scripts/forgejo-agent-provision.sh --audit
#   FORGEJO_ADMIN_TOKEN=<owner-admin-token> FORGEJO_BASE_URL=... FORGEJO_TOKENS_FILE=... \
#     bash scripts/forgejo-agent-provision.sh --apply
#
# Env:
#   FORGEJO_BASE_URL     git host base (default: $GIT_HOST_BASE_URL)
#   FORGEJO_TOKENS_FILE  json map of identity -> agent token (default: $FORGEJO_TOKENS_FILE)
#   FORGEJO_ADMIN_TOKEN  repo-owner/admin token, required for --apply
#   MANAGE_REPOS         comma-separated repos to audit/fix (default: dylan/thecollective)
#   IDENTITIES           comma-separated identities to audit (default: all keys in the tokens file)
set -euo pipefail

BASE="${FORGEJO_BASE_URL:-${GIT_HOST_BASE_URL:-}}"
TOKENS_FILE="${FORGEJO_TOKENS_FILE:-}"
ADMIN="${FORGEJO_ADMIN_TOKEN:-}"
REPOS="${MANAGE_REPOS:-dylan/thecollective}"
MODE="${1:---audit}"
APPLY=0
if [ "$MODE" = "--apply" ]; then APPLY=1; fi

if [ -z "$BASE" ]; then echo "error: FORGEJO_BASE_URL (or GIT_HOST_BASE_URL) is required" >&2; exit 2; fi
if [ -z "$TOKENS_FILE" ] || [ ! -s "$TOKENS_FILE" ]; then echo "error: FORGEJO_TOKENS_FILE required and must be non-empty" >&2; exit 2; fi
if [ "$APPLY" -eq 1 ] && [ -z "$ADMIN" ]; then echo "error: --apply requires FORGEJO_ADMIN_TOKEN (repo-owner/admin)" >&2; exit 2; fi

# node helpers
get_identities() {
  node -e 'const fs=require("fs");const t=JSON.parse(fs.readFileSync(process.env.FORGEJO_TOKENS_FILE,"utf8"));const s=process.env.IDENTITIES?process.env.IDENTITIES.split(","):Object.keys(t);console.log(s.join("\n"))'
}
token_for() {
  node -e 'const fs=require("fs");const t=JSON.parse(fs.readFileSync(process.env.FORGEJO_TOKENS_FILE,"utf8"));process.stdout.write(t[process.argv[1]]||"")' "$1"
}
whoami() { # $1 token -> login or empty
  curl -s -m 10 -H "Authorization: token $1" "$BASE/api/v1/user" \
    | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{process.stdout.write(JSON.parse(d).login||"")}catch{}})'
}
repo_push() { # $1 token $2 repo -> "Y"/"n"
  curl -s -m 10 -H "Authorization: token $1" "$BASE/api/v1/repos/$2" \
    | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const p=JSON.parse(d).permissions;process.stdout.write(p&&p.push?"Y":"n")}catch{process.stdout.write("?")}})'
}

echo "== forgejo-agent-provision (mode: $MODE) =="
echo "   base=$BASE  repos=$REPOS"
fail=0
for ID in $(get_identities); do
  [ -z "$ID" ] && continue
  TOKEN="$(token_for "$ID")"
  if [ -z "$TOKEN" ]; then echo "  [$ID] NO TOKEN in tokens file"; fail=1; continue; fi
  # impersonation guard: the token must authenticate as THIS identity
  LOGIN="$(whoami "$TOKEN")"
  if [ "$LOGIN" != "$ID" ]; then
    echo "  [$ID] TOKEN IDENTITY MISMATCH: authenticates as '${LOGIN:-<none>}' (impersonation risk)" ; fail=1; continue
  fi
  echo "  [$ID] identity ok (authenticates as $ID)"
  for REPO in ${REPOS//,/ }; do
    PUSH="$(repo_push "$TOKEN" "$REPO")"
    if [ "$PUSH" = "Y" ]; then
      echo "  [$ID] $REPO push=ok"
      continue
    fi
    echo "  [$ID] $REPO push=MISSING (write collaborator not granted)"
    if [ "$APPLY" -eq 1 ]; then
      CODE=$(curl -s -o /dev/null -w "%{http_code}" -m 15 -X PUT \
        -H "Authorization: token $ADMIN" \
        -H "Content-Type: application/json" \
        -d '{"permission":"write"}' \
        "$BASE/api/v1/repos/$REPO/collaborators/$ID")
      # re-check with the AGENT's token (not the admin's) to prove the grant
      PUSH2="$(repo_push "$TOKEN" "$REPO")"
      if [ "$PUSH2" = "Y" ]; then
        echo "  [$ID] $REPO GRANTED write collaborator (http $CODE); verified push with agent token"
      else
        echo "  [$ID] $REPO grant attempt returned http $CODE but push still missing (admin token may lack repo-admin)" ; fail=1
      fi
    else
      echo "  [$ID] $REPO -> run with --apply + FORGEJO_ADMIN_TOKEN to grant write collaborator"
      fail=1
    fi
  done
done

if [ "$APPLY" -eq 1 ] && [ "$fail" -eq 0 ]; then
  echo "== all identities have push on all managed repos =="
fi
exit "$fail"
