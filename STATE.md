# Session State — thecollective

> Handoff notes so the next session can resume exactly where this one stopped.
> Written end of session (2026-08-19, ~12:15 local / 10:15 UTC). Not committed (see .gitignore).
> Previous state file was from the marketing-site era (issue #18) — superseded; this replaces it.

## ▶ Architecture review changes (2026-08-22 — NOT yet deployed)

This session removed roles + ported the two orchestration entrypoints to TS, per the
architecture review. **The running stack still runs the old code until the next
self-deploy ships this branch.**

1. **devops role + DevOpsBot agent removed.** The deploy lane is now FULLY owned by
   the deterministic deploy-runner (it already covered all three paths: platform
   self-deploy via `PLATFORM_REPO` check, releases in `deploying`, and stray
   deploy-lane site deploys). Removed: `devops` from RBAC/personas/prompts/queues,
   `devops-worker` compose service + `devops` profile, dispatcher's devops routing,
   `routeMergedIssue`'s devops assignee (implementer stays the assignee).
2. **team-lead role removed** (contradicted deterministic assignment; its only unique
   capability `tasks.assign` was vestigial — no tasks domain exists).
3. **Manager tool surface fixed**: removed `merge_pr` (a tool that never existed in
   TOOLS) and `assign_issue` (manager lacks `issues.assign`) from the persona, and
   revoked the manager's `git.submit` — the manager never submits or merges code.
4. **dispatcher.mjs + deploy-runner.mjs → TS** (`apps/workers/src/dispatcher.ts`,
   `apps/deploy-runner/src/deploy-runner.ts`) with shared DTO contracts
   (`packages/contracts`: dispatch pending rows, release detail). Compose now runs
   them via `bun run --filter @collective/workers start` / `bun run --filter @collective/deploy-runner start` (bun native).
   Pure decision logic extracted + unit-tested (job selection, rotation, endpoint
   cap, release grouping).

## ▶ Start here next session

1. **Read this file**, then check the live state: `curl -s localhost:3000/api/issues | python3 -m json.tool | head` (or open http://localhost:3000).
2. **Platform is healthy** — all containers Up, API :3000, sites marketing :8081 + aircade :8084 healthy, agent scheduler running. Verify:
```bash
docker ps | grep -E 'thecollective|marketing|aircade'
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/api/issues
```
3. **In flight when this was written**: issue #47 (Enforce deploy-lane transitions deterministically) is in **review** — devon implemented it (likely a PR on Forgejo), manager/archi are running the review pipeline. Check the board + Forgejo PRs for its fate (merged → deploy lane → platform self-deploy ships it — that is the live test of the self-deploy loop).
4. **Support queue**: Ada's support report (message #56, "management channel messages appearing…") still awaits triage — supportbot should have been dispatched to it (create issue + in-thread reply). If not, check the dispatcher log.

## TL;DR — where we are

- **The Collective platform is self-hosted in Docker**, fully operational, and now **deploys itself end-to-end** (issue #52 DONE): a deploy-lane item on the platform project triggers a deterministic self-deploy that builds from the Collective's OWN workspace checkout; the host launchd agent applies it.
- **LLM churn fixed**: scheduler agents (managerbot/archi) skip with zero LLM calls when their queues are empty OR unchanged (fingerprint gate). SupportBot's self-reports no longer feed its own queue.
- main = `227e201`, running image = `6f30b4a01802`, 121 unit tests green.
- Board: 53 done, 1 review (#47), 4 todo (#44 #46 #21 #48 — all assigned to devon).

## Repos / locations

- Platform repo: `/Users/dylan/Developer/thecollective` (operator checkout, branch `main`, remote `http://forgejo.schell.io:3001/dylan/thecollective.git`).
- **The Collective's own workspace checkout** (what self-improvement builds from): `/Users/dylan/Developer/thecollective/data/workspace/thecollective` (clean main; the deploy-runner ff-merges it to origin/main before building — NEVER the operator tree).
- Forgejo: `forgejo.schell.io:3001` (ssh `mac-mini-desktop.local`). Agent tokens: `~/.collective/forgejo-agent-tokens.json` (keys: devon, archi, managerbot, supportbot, devopsbot, juniorbot). Admin API token: `GIT_HOST_TOKEN` in `.env` (user dylan, scopes all).
- LLM: llama-swap on `host.docker.internal:8080` from containers (deepseek-v4-flash-0731); junior uses `http://192.168.178.197:8080` (mac-mini qwen36-35b).

## Deployment model (read this before touching deploys)

- **launchd agent** `com.thecollective.deploy` (plist `~/Library/LaunchAgents/com.thecollective.deploy.plist`): KeepAlive, runs foreground `docker compose --profile deploy-runner up --abort-on-container-exit api agents dispatcher deploy-runner` from the operator checkout. Restarts the platform when the deploy-runner self-stops. Log: `/tmp/collective-deploy-launchd.log`. Kickstart: `launchctl kickstart -k gui/501/com.thecollective.deploy`.
- **Self-deploy loop (proven end-to-end)**: platform deploy-lane issue → deploy-runner `deployPlatform()` → ff-merge origin/main into `/deploy/data/workspace/thecollective` → `compose build api` (host daemon via socket mount) → close issues (draft/ready releases → deployed; rolled_back left alone) → **self-stop** `docker stop thecollective-deploy-runner` → launchd restarts compose up → all containers recreated from the new image. Workspace is at `/deploy/data/workspace/thecollective` inside the container (operator tree is the `/deploy` mount).
- **VERIFY, never rebuild-compare (PRs #238 #239)**: docker image IDs are nondeterministic across builds of identical source, so "api on freshly-built id" NEVER matches after a hand-off — a naive verify loop rebuilt + self-stopped every tick and took the whole platform down (observed 2026-08-28). The runner instead tracks the commit the current `thecollective:latest` tag was built from in `DEPLOY_DIR/data/.platform-built-sha` (written after every build): verify = marker == workspace HEAD AND api runs the current tag id. Rebuild ONLY when HEAD advanced past the marker, then write the marker and hand off. The runner NEVER runs compose up itself — a runner-side apply races the launchd compose for the same container_names (api recreate triggers launchd's `--abort-on-container-exit` mid-verify → orphaned Created containers, dead stack).
- **Site convention** (aircade/marketing): image `thecollective/<repo>:local`, container `<repo>`, port from `projects.deploy_port`; verify via `http://host.docker.internal:<port>` (never 127.0.0.1 — container loopback bug, PR #94).
- **Forgejo as Docker registry (verified working)**: plain-HTTP registry on `forgejo.schell.io:3001`; daemon.json has `insecure-registries: ["forgejo.schell.io:3001"]` (backup: `~/.docker/daemon.json.bak`). Pushed tags: `dylan/thecollective:api-0dbc61a`, `:api-c564ad9`. deploy-runner has an env-gated push (`REGISTRY_PUSH=1` + `REGISTRY_HOST/USER/TOKEN`) — **not enabled**; not needed for same-host (socket mount delivers images), useful for multi-host/durable artifacts.
- **Image**: all platform services share ONE image `thecollective:latest` (api/agents/dispatcher/deploy-runner/agent-worker/devops-worker). Rebuild: `docker compose -p thecollective build api` then kickstart launchd (foreground compose up does NOT pick up image changes mid-run — this is why the self-stop exists).

## LLM-churn fixes (this session, PRs #100 #101 — deployed)

- **Fingerprint gate (PR #100)**: `POST /api/agent/work/peek` now returns `{items, fp}`; fp = sha1 over each queue item's kind+id+source-row updated_at+title. The scheduler (`packages/agentkit/src/scheduler.ts`) skips `no-change` when fp is unchanged and the agent acted within `forceCheckMs` (10 min, env-tunable) — no session, no LLM. External changes (new PR commits) are covered by the slow force re-check.
- **Archi's phantom queue (PR #100)**: projects defaulted to `status='idea'` forever; the architect queue counted ALL idea-stage projects, and archi lacked `update_project` to clear them → LLM session every ~2 min. Fixed: `update_project` gained `status` (`idea|spec|in_progress|shipped`) + new `projects.update` capability (manager+architect); archi's toolset + prompt tell it to advance a project after speccing. All 4 projects advanced idea→shipped (data fix).
- **SupportBot self-feed loop (PR #101)**: supportbot posted its own "Support cycle report"s to #support, then got re-dispatched to triage them (7 roots, 0 replies). Fixed: support queue + `dispatchableWork` exclude (a) messages authored by the support role and (b) threads that already have a reply; prompt forbids self-reports + requires in-thread replies (`post_message threadRootId`).

## Open work

- **#44** Stuck-work detector (todo, devon) — the ghost-PR/overnight-GPU-burn lesson: detect infinite retry loops on unmergeable PRs.
- **#46** Forgejo as canonical work store — issues-first; spec 07 drafted at `docs/specs/07-forgejo-canonical-work-store.md`.
- **#21** Releases + release manager + deployment automation (spec 06) — mostly implemented; tracking item.
- **#48** Deterministic assignment: unassigned open issues must be assigned.
- **#47** (in review now) — Enforce deploy-lane transitions deterministically; devon implemented it this session.
- **Release #6** (platform, rolled_back): zombie — all 9 review-PR tracking issues done; it sits rolled_back and is left alone by the scheduler (only draft/ready get shipped). Human can mark it deployed or delete it if desired.

## Known quirks / gotchas

- **API log marker**: `The Collective API on http://localhost:3000 [build: self-deploy-v2]` — the marker commit (PR #97) proves the running image came from the workspace-built self-deploy.
- **First tick after a restart** logs `fetch failed` (api still booting) — harmless; next tick recovers.
- **`fatal: not a git repository` in api logs** — benign; the API's git ops fall back when no workspace repo is in scope.
- **Scheduler identities**: managerbot + archi only (IDENTITIES env). Dispatcher (every 5 min) round-robins devon/supportbot/devopsbot/juniorbot workers (`agent-worker`/`devops-worker` ephemeral containers).
- **Project status lifecycle**: idea → spec → in_progress → shipped (`ProjectStatus` in packages/core/src/types.ts). New projects start `idea`; archi advances them after speccing (update_project).
- **DB access**: `docker exec thecollective-api node -e '...node:sqlite /data/thecollective.db...'` (issues/projects have updated_at; ideas only created_at; sessions in `sessions` table; releases have no updated_at).
- **Force-recreate**: needed when the image changed but compose config didn't; `launchctl kickstart -k` covers it. Docker Desktop daemon.json changes need an engine restart (launchd recovers the platform — proven).
- **Tests**: `bun test` (312 tests, bun:test). Run after touching packages.