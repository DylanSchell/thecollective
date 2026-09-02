# Git host config is wiped on every platform self-deploy: all git tools return 'git host not configured'

> **Board spec archive — source ticket:** The Collective board issue **#109** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-21.

## Original request

Regression: since the durable self-apply deploy (#201), the api/agents/dispatcher containers get EMPTY GIT_HOST_* env on every runner-driven recreate, so gitOpsFromEnv() returns null and the ENTIRE git tool surface is dead: open_pr, list_prs, get_pr_status, review_pr all return 'ERROR: git host not configured', and the merge sweep + stray-PR sweep silently no-op ('if (!gitWorkspace) return'). Every PR merge since has been manual (operator), not platform-driven.Root cause:- .env (host, has GIT_HOST_KIND=forgejo / BASE_URL=http://forgejo.schell.io:3001 / DEFAULT_OWNER=thecollective / TOKEN) is gitignored (.gitignore:4).- deployPlatform applies via the WORKSPACE compose: sh(['compose','-p','thecollective','-f', workDir + '/docker-compose.yml', ...]) with cwd=workDir — a git checkout with no .env -> ${GIT_HOST_KIND:-} etc. interpolate to EMPTY.- Live api env confirms: GIT_HOST_KIND/BASE_URL/DEFAULT_OWNER/TOKEN all blank.- gitOpsFromEnv (packages/gitops/src/index.ts:292-305) returns null unless GIT_HOST_KIND is forgejo/github; the identity path actorGit (apps/api/src/app.ts:770-778) calls gitOpsFromEnv too -> null.- Trace evidence: rex-1787330032804 entries [43]/[96]/[150] show list_prs + open_pr returning 'ERROR: git host not configured'.Acceptance criteria:1. After a platform self-deploy, a fresh agent session's open_pr (and list_prs/get_pr_status/review_pr) succeed against Forgejo.2. The env must not depend on the workspace dir having .env: either pin GIT_HOST_KIND/BASE_URL/DEFAULT_OWNER in docker-compose.yml directly (they are static), derive the token from FORGEJO_TOKENS_FILE, or mount .env into the runner's apply explicitly.3. The merge sweep + stray-PR sweep resume working (a merged review auto-advances the board without operator help).4. Tests: gitOpsFromEnv with empty-kind env + a unit/route test that /api/agent/tool open_pr on a session returns a git-host error only when genuinely unconfigured.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

