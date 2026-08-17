# The Collective — a software company in a box

A single deployable system that behaves like a whole software company. A central server
exposes every edge interface a software developer interacts with — teams chat, project
store, issue tracker, project board, and a git-backed file store — with an AI agent core
that can inhabit any role (developer, architect, manager, team-lead, marketing,
documentation) alongside human users.

Agents are **external agentic harnesses** that connect with an identity, resolve their
role, load a role-specific system prompt, and run a standard work cycle through a tools
interface.

## Quick start

```bash
pnpm install
pnpm db:seed          # create data/thecollective.db + seed users/channels/issues/ideas
pnpm dev:api          # Hono REST + WebSocket server -> http://localhost:3000
pnpm dev:web          # React UI -> http://localhost:5173

# run an agent (stub LLM, no key needed) as a role
STUB_LLM=1 pnpm --filter @collective/harness start bob@thecollective.com
STUB_LLM=1 pnpm --filter @collective/harness start ada@thecollective.com

# run an agent through the pi CLI harness (needs pi on PATH + a configured model)
pnpm agent:pi bob@thecollective.com
```

## Monorepo layout

**Apps**
- `apps/api` — Hono REST + WebSocket server (the five interfaces + agent HTTP API)
- `apps/web` — React UI (chat, projects, ideas, board)
- `apps/agents` — server-side persona runner loop
- `apps/harness` — identity-based agent harness CLI (connect -> role -> prompt -> work -> shutdown)

**Packages**
- `packages/core` — domain types + `node:sqlite` schema + `Db` interface
- `packages/auth` — roles & capabilities (RBAC) for humans and agents
- `packages/chat` — realtime chat engine (channels, messages, threads)
- `packages/projects` — project store + ideas + role-matched pending work
- `packages/issues` — issue tracker + kanban board
- `packages/gitproviders` — Forgejo/Gitea + GitHub git-host abstraction
- `packages/contracts` — shared types/zod schemas
- `packages/mcp` — agent-facing tool definitions + `callTool` (role-checked dispatch)
- `packages/agentkit` — shared agent runtime: LLM providers (incl. pi), tool loop, role prompts, personas

**Integrations**
- `integrations/pi` — the `pi` CLI coding agent bridge (extension + identity wrapper)

## Interfaces

| Interface | Where | Notes |
| --------- | ----- | ----- |
| Teams chat | `apps/api` + `apps/web` | channels, messages, threads, WebSocket |
| Project store | `packages/projects` | projects, ideas, status lifecycle |
| Issue tracker | `packages/issues` | issues, priorities, assignees |
| Project board | `packages/issues` + web | kanban: todo / in_progress / review / done |
| File / git store | `packages/gitproviders` | env-configured Forgejo/Gitea + GitHub repo provisioning |

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — design: interfaces, data model, roles, security
- [docs/AGENTS.md](docs/AGENTS.md) — the agent/harness model + pi bridge + CLI surface
- [TODO.md](TODO.md) — project roadmap & backlog
- [docs/WORKFLOW.md](docs/WORKFLOW.md) — git workflow (branches, conventional commits, CI)
- [integrations/pi/README.md](integrations/pi/README.md) — the pi CLI agent bridge