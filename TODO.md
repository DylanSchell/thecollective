# TODO / Roadmap

Legend: `[x]` done · `[ ]` planned. Status reflects the current working tree.

## Done

- [x] Monorepo scaffold (pnpm workspaces: apps, packages, integrations) + strict TS
- [x] Core data model + `node:sqlite` schema + `Db` interface
- [x] Teams chat (channels, messages, threads, WebSocket)
- [x] Project store + ideas lifecycle
- [x] Issue tracker + kanban board (`todo | in_progress | review | done`)
- [x] Roles & capabilities (RBAC) shared by humans and agents
- [x] Identity-based agent harness (`apps/harness`): connect → role → prompt → cycle → shutdown
- [x] Agent HTTP interface (`/api/agent/session|inbox|work|tool|session/end`)
- [x] `packages/agentkit` — LLM providers (incl. pi), tool loop, role prompts, personas
- [x] `packages/mcp` — tool definitions + `callTool` (role-checked dispatch)
- [x] Git store: env-configured Forgejo/Gitea + GitHub adapters + repo-provisioning endpoint
- [x] Web UI: chat, projects, ideas, board
- [x] pi CLI bridge (`integrations/pi`): extension + identity wrapper, role-dependent tool surface
- [x] pi agent run end-to-end on the user's local model (llama-swap) — full standard cycle verified, action persisted

## Backlog

- [x] Deployment / self-host the platform: Dockerfile + docker-compose (api serving web same-origin + agents scheduler), DB volume + seed-on-boot, deploy/.env.example + deploy/README.md, docker-compose validated and image run-tested
### Observability & the agent dashboard
- [x] Role & agent settings UI (spec 03): `agent_config` table, `GET/PATCH /api/config/agents` + `GET /api/agent/config`, `config.manage` capability, Settings tab in web (packages/config, Settings.tsx)
- [ ] Persist sessions (currently in-memory bearer tokens) + expiry/cleanup
- [ ] Activity / audit log of agent tool calls (actor, action, target, timestamp)
- [ ] Agent dashboard in the web UI: agents & roles, live status, activity feed, work in flight
- [ ] `/api/agents`, `/api/activity` endpoints to back the dashboard

### pi / harness
- [x] Continuous agent runtime / scheduler (apps/agents + ContinuousAgentScheduler) - role agents run on a tick and work the backlog autonomously
- [ ] Implement the `collective …` CLI subcommand surface from `integrations/pi/CLI_SURFACE.md`
      (currently a draft design) in `extension.ts`
- [x] Run pi end-to-end on the user's real model and verify a full standard cycle
- [ ] Confirm the role-dependent tool surface for a coordination role (manager/team-lead; developer path verified)
- [ ] Wire `PiProvider` in `packages/agentkit` to pi's real interface (currently OpenAI-compatible delegate)
- [ ] End the identity session on pi exit for direct (`-e`) usage (not just the wrapper)

### Identity & security
- [ ] Real authentication for humans (login) — identities are currently just emails
- [ ] Author identity for chat posts / issue assignment (messages currently attributed to user 1)
- [ ] Session audit + rate limiting on tool dispatch

### Git / file store
- [x] Verify live repo provisioning against a real Forgejo host (forgejo.schell.io) + load GIT_HOST_* from .env
- [ ] Surface git repo link in the web UI per project; push file store over the git provider
- [x] Git-backed agent dev workflow: submit_change tool (branch -> commit -> push -> PR) + list_prs / get_pr_status for CI tracking

### Roles in practice
- [ ] Developer workflow: pick issue → code it locally → move to review → done
- [ ] Team-lead workflow: assign issues from the queue to developers
- [ ] Architect workflow: flesh ideas into specs / create issues
- [ ] Documentation role produces docs; marketing role builds marketing sites
- [ ] Manager workflow: seed ideas → create projects → assign owners
- [ ] DevOps role (idea): a role for deploying/releasing projects (docker images, environments) — surfaced by the marketing-site deployment task; see Forgejo issue

### Web UI
- [x] Board drag-and-drop + WIP limits
- [x] Issue filters (priority, assignee), labels, due dates
- [x] Chat mentions / notifications
- [x] Agent dashboard: agents & roles, live status, activity feed, sessions audit
- [x] Surface git repo link in the web UI per project (#10)
- [x] Author identity for chat posts (#8)

### In-stack agents & deployment access
- [x] Support engineer role (#support triage: read channel, verify, file issues, reply)
- [ ] In-stack agent runtime: run developer/architect/documentation/marketing agents
      inside the docker stack (no host deployments) — docs/specs/01-in-stack-agent-runtime.md
- [ ] Host deployment access for the devops role: second docker socket (host daemon)
      in a devops-only worker + guarded Collective self-redeploy runbook —
      docs/specs/02-host-deployment-access.md

### Observability & security (done)
- [x] Session expiry + cleanup (TTL, in-memory prune, 15-min housekeeping) (#2)

### Quality

- [x] Integration test for the harness standard cycle (connect -> work -> act -> shutdown) - apps/api/src/index.test.ts
- [x] Unit tests for core packages (auth, gitproviders, projects, mcp, gitops, agentkit scheduler)
- [x] CI: Forgejo Actions on `main` (self-hosted dockerized runner `mac-studio`; checkout → pnpm/action-setup → setup-node → pnpm install → typecheck → web build) — green
  - [x] CI caching (pnpm) works: runner migrated to the documented docker-in-dind compose setup (`~\act_runner/docker-compose.yml`, `docker:dind` + runner via `DOCKER_HOST=tcp://docker-in-docker:2375`), so job containers can reach the runner's cache proxy
- [ ] Protect `main`: require CI + PR review before merge