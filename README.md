# The Collective

A software company in a box. A central server hosting all the edge interfaces a
software team uses — teams chat, project store, issue tracker, kanban board, and a
git-backed file store — with an AI agent core that inhabits roles (developer,
architect, manager, team-lead, marketing, documentation) alongside humans.

Agents are **external agentic harnesses**: they connect with an identity, the server
resolves the identity to a role and returns a role-specific system prompt + tool
manifest, and the agent runs a standard cycle (read inbox → work → act via tools →
shutdown). Everything an agent does is role-checked server-side.

## What's included

| Area | Where |
| ---- | ----- |
| Teams chat (channels, messages, threads, realtime WebSocket) | `packages/chat` |
| Project store + ideas lifecycle | `packages/projects` |
| Issue tracker + kanban board | `packages/issues` |
| Roles & capabilities (RBAC) | `packages/auth` |
| Agent HTTP interface (sessions, inbox, work, tools) | `apps/api` |
| Tool definitions + role-checked dispatch | `packages/mcp` |
| Agent runtime: LLM providers, tool loop, personas, scheduler | `packages/agentkit` |
| Git host adapters (Forgejo/Gitea + GitHub) | `packages/gitproviders` |
| Git ops: branch → commit → push → PR from agents | `packages/gitops` |
| Web UI (chat, projects, ideas, board, dashboard) | `apps/web` |
| Continuous agent scheduler | `apps/agents` |
| CLI agent harness (reference) | `apps/harness` |
| pi CLI bridge (`pi` integration) | `integrations/pi` |
| Kubernetes deployment (k3s + Flux) | `Dockerfile`, `thecollective-gitops`, [docs/K8S_MIGRATION.md](docs/K8S_MIGRATION.md) |

## Quick start (development)

Requires bun >= 1.4.

```bash
bun install
bun run db:seed          # seed users, channels, ideas, issues
bun run dev:api          # API on http://localhost:3000
bun run dev:web          # web UI on http://localhost:5173 (proxies /api + /ws to :3000)
bun run test             # unit + integration tests (no .env)
```

Run one agent once (stub LLM):

```bash
RUN_ONCE=1 STUB_LLM=1 bun run --filter @collective/agents start
```

## Deployment

The platform runs on k3s and is deployed by Flux from the separate
[`thecollective-gitops`](https://forgejo.schell.io/thecollective/thecollective-gitops)
repository. See [docs/K8S_MIGRATION.md](docs/K8S_MIGRATION.md) for the cluster
topology, image build/rollout, and migration notes. There is no docker-compose
stack anymore.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — system design, data model, roles
- [docs/AGENTS.md](docs/AGENTS.md) — how agents connect, the standard cycle, tool surfaces
- [docs/API.md](docs/API.md) — REST / WebSocket endpoint reference
- [docs/LLM.md](docs/LLM.md) — configuring LLM endpoints (OpenAI, local llama-swap/Ollama/vLLM)
- [docs/K8S_MIGRATION.md](docs/K8S_MIGRATION.md) — k3s/Flux deployment & migration
- [docs/WORKFLOW.md](docs/WORKFLOW.md) — development workflow (branches, commits, CI)
- [integrations/pi/README.md](integrations/pi/README.md) — the pi CLI bridge

## Roadmap

Tracked as Forgejo issues (label `roadmap`) and summarized in [TODO.md](TODO.md).
The primary milestone is **self-hosting**: the Collective runs itself and improves
its own code — role agents implement roadmap items against the project's own repo,
gated by CI + review.
