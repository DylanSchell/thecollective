# Architecture

## Overview

The Collective is a central server that is a software company in a box. It implements
the edge interfaces a developer uses and exposes them both to humans (REST + web UI)
and to AI agents (a tools interface). Agents connect with an identity, resolve a role,
and act through role-checked tools.

## Tech stack

- **TypeScript** throughout, strict mode
- **bun** monorepo (workspaces: `apps/*`, `packages/*`, `integrations/*`)
- **Hono** HTTP framework + **@hono/node-ws** (WebSocket), **@hono/zod-validator**
- **node:sqlite** (Node built-in) — no ORM; `Db` interface over `node:sqlite`
- **React + Vite** for the web UI
- **zod** for shared contracts
- **pi** (`@earendil-works/pi-coding-agent`) as the CLI agent harness

## Data model

Single SQLite database at `data/thecollective.db` (`Db` interface in `packages/core`).
Tables (see `packages/core/src/schema.ts`):

- `users` — `id, name, email, role, kind (human|agent), created_at`
- `channels` — `id, name, kind, created_at`
- `messages` — `id, channel_id, author_id, body, thread_root_id, created_at`
- `ideas` — `id, title, description, submitted_by, status, created_at`
- `issues` — `id, project_id, title, description, status, priority, assignee_id, created_at, updated_at`
- `projects` — `id, name, description, status, owner_id, idea_id, git_host, git_repo, created_at, updated_at`

Issue status (board columns): `todo | in_progress | review | done`.

## Roles & capabilities

RBAC lives in `packages/auth`. Roles: `manager`, `architect`, `developer`,
`junior`, `marketing`, `documentation`, `support`, `release` (`team-lead` and
`devops` were removed — assignment is deterministic by spec rank, and the
deploy lane is owned by the deterministic deploy-runner). Capabilities are
coarse product-level permissions (e.g. `ideas.seed`, `projects.assign`,
`issues.update`, `chat.post`, `docs.write`, `marketing.build`).
`assertCan(role, cap)` guards every tool dispatch — agents and humans share the
same permission model.

Example: `developer` can `issues.update` (move own work) but not `issues.assign`
— implementation assignment is deterministic: the architect writes each issue's
spec with a `spec_rank` (junior|senior) and code routes the issue to the right
developer. See `packages/auth`.

## The five interfaces

1. **Teams chat** — `packages/chat` + `/api/channels`, `/api/messages`, WebSocket.
2. **Project store** — `packages/projects`: projects + ideas + lifecycle.
3. **Issue tracker** — `packages/issues`: issues, priorities, assignees.
4. **Project board** — `packages/issues` `listBoard`: kanban columns.
5. **File / git store** — `packages/gitproviders`: `GitHostProvider` abstraction with
   Forgejo/Gitea + GitHub adapters (createRepo, openPr, listPrs, getPrStatus), configured
   from `GIT_HOST_*` env (`gitHostFromEnv()`).
6. **Git ops for agents** — `packages/gitops`: `GitWorkspace` turns working-tree changes
   into PRs (`submit_change`: branch → commit → push → open PR) so agents can contribute
   code to the project itself, gated by CI + review.

## Tool dispatch & permission flow

Agents and humans reach the same `callTool(name, args, ctx)` in `packages/mcp`.
The `/api/agent/tool` endpoint resolves the bearer token to a user + role, then calls
`callTool` which runs `assertCan` before mutating. So a session is identity-scoped and
every action is role-checked server-side.

## Agent model

Agents are external harnesses (see [AGENTS.md](../AGENTS.md)). The server provides an
identity-session interface (`/api/agent/session`, `/inbox`, `/work`, `/tool`,
`/session/end`). `packages/agentkit` is the shared runtime (LLM providers, tool loop,
role prompts, personas).

`packages/agentkit` also ships:
- `ApiClient` — HTTP client for the agent interface (used by harness, scheduler, tests).
- `ContinuousAgentScheduler` — the runtime behind `apps/agents`: runs the standard
  cycle for each identity on a tick (skipping agents with no pending work or inside
  their cooldown), so the Collective works its backlog autonomously.

## Deployment

The platform runs on k3s: a single image (see `Dockerfile`) runs the API — which
also serves the built web UI same-origin — plus the agents and dispatcher
Deployments, with ephemeral agent-worker Jobs. Flux deploys it from
`thecollective-gitops`; see [docs/K8S_MIGRATION.md](K8S_MIGRATION.md). Agents may
also run outside the cluster (e.g. on the host, to reach a locally-hosted LLM);
see [docs/LLM.md](LLM.md).

## Security notes

- **Sessions are in-memory** bearer tokens (`apps/api` `SESSIONS` Map) — not persisted,
  no expiry yet. A roadmap item is to persist sessions + add an audit log.
- Identities are just emails on `users`; there is no password/login yet.
- Capability enforcement is server-side (not trusted to the harness).
