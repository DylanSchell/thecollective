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

1. **Read this file**, then check the live state: `curl -s https://thecollective.schell.io/api/issues | python3 -m json.tool | head` (or open https://thecollective.schell.io).
2. **Platform is healthy** — pods Running in namespace `thecollective`, API + web on `https://thecollective.schell.io`, sites on `*.schell.io`, agents/dispatcher Deployments running. Verify:
```bash
kubectl --kubeconfig ~/.kube/config-k3s -n thecollective get pods
curl -s -o /dev/null -w '%{http_code}\n' https://thecollective.schell.io/api/issues
```
3. **Board state is the source of truth** — check the live board and `/api/dashboard` rather than this old handoff's in-flight list.

## TL;DR — where we are

- **The Collective platform runs on k3s** in namespace `thecollective`, deployed by Flux from `thecollective-gitops`; the docker-compose/launchd/deploy-runner stack was retired.
- **LLM churn fixed**: scheduler agents (managerbot/archi) skip with zero LLM calls when their queues are empty OR unchanged (fingerprint gate). SupportBot's self-reports no longer feed its own queue.
- main = current `main`; `bun run test` (630 tests) green; image built by Forgejo Actions and rolled by Flux.
- Board: query `https://thecollective.schell.io/api/board` for the current lanes.

## Repos / locations

- Platform repo: `/Users/dylan/Developer/thecollective` (operator checkout, branch `main`, remote `https://forgejo.schell.io/thecollective/thecollective.git`).
- **The Collective's own workspace checkout** (what self-improvement builds from): `/Users/dylan/Developer/thecollective/data/workspace/thecollective` (clean main; the deploy-runner ff-merges it to origin/main before building — NEVER the operator tree).
- Forgejo: `forgejo.schell.io` (HTTPS, default port; ssh `mac-mini-desktop.local`). Agent tokens: `~/.collective/forgejo-agent-tokens.json` (keys: devon, archi, managerbot, supportbot, devopsbot, juniorbot). Admin API token: `GIT_HOST_TOKEN` in `.env` (user dylan, scopes all).
- LLM: llama-swap on `host.docker.internal:8080` from containers (deepseek-v4-flash-0731); junior uses `http://192.168.178.197:8080` (mac-mini qwen36-35b).

## Deployment model (read this before touching deploys)

- **Platform runs on k3s** in namespace `thecollective`; manifests live in the separate `thecollective-gitops` repo and Flux owns the rollout. There is no docker-compose stack, launchd agent, or deploy-runner anymore.
- **Image**: one image `forgejo.schell.io/thecollective/thecollective:main`, built by Forgejo Actions (`.forgejo/workflows/docker.yml`) and pinned by Flux ImagePolicy/ImageUpdateAutomation. API, agents, and dispatcher are Deployments; the dispatcher creates ephemeral agent-worker **Jobs** (no docker socket).
- **API**: single replica, `strategy: Recreate` (RWO PVC `collective-data` mounted at `/data`), DB `/data/thecollective.db`, traces `/data/traces`, web UI served same-origin on port 3000.
- **Git host**: `https://forgejo.schell.io` (HTTPS, default port). Per-identity tokens are individual Secrets `forgejo-token-<localpart>`; the API mounts them at `/etc/forgejo/tokens`, each worker receives only its own as `FG_TOKEN`.
- **Deploy lane**: Flux-owned. Merge to `main` → CI builds/pushes the image → ImagePolicy resolves the new digest → ImageUpdateAutomation commits it to `thecollective-gitops` → kustomize applies → Deployment rolls. Releases no longer need the deterministic deploy-runner.
- **Sites** (aircade, aipedia, booker, news-researcher, horse-tinder, public-marketing-site): each app has its own namespace/Deployment/Ingress in `thecollective-gitops`, served at `<app>.schell.io`.
- **Forgejo registry**: HTTPS on `forgejo.schell.io` (default port); the old plain-HTTP `:3001` / insecure-registries entry is stale.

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