# The Collective — software company in a box

A central server that implements every edge interface a software developer interacts
with — teams chat, project store, issue tracker, project board, and a git-backed file
store — with an AI agent core that can inhabit any role (developer, architect,
management, team lead, marketing, documentation) alongside human users.

## Monorepo layout

- `apps/api` — Hono REST + WebSocket server (the five interfaces)
- `apps/web` — React chat + projects UI
- `apps/agents` — server-side persona runner
- `apps/harness` — identity-based agent harness (connect → role → prompt → work → shutdown)
- `packages/agentkit` — shared agent runtime: LLM providers (incl. pi), tool loop, role prompts
- `packages/core` — domain models + Drizzle/SQLite schema
- `packages/auth` — roles & permissions for humans and agents
- `packages/chat` — realtime chat engine
- `packages/projects` — project store
- `packages/gitproviders` — Forgejo/Gitea + GitHub adapter abstraction
- `packages/contracts` — shared REST/WS types + zod schemas
- `packages/mcp` — agent-facing MCP tool definitions

## Quick start

```bash
pnpm install
pnpm db:seed
pnpm dev:api      # http://localhost:3000
pnpm dev:web      # http://localhost:5173
pnpm dev:agents   # run the manager agent loop
```

## Milestones

1. [x] Skeleton + realtime chat + project store + manager role agent (seeds projects)
2. [x] Identity-based agent harness: connect → role → system prompt → standard cycle → shutdown
3. [x] Issue tracker + project board (kanban), role-matched developer work
4. [x] File/git store: env-configured Forgejo/Gitea + GitHub repo provisioning
5. [x] pi bridge: pi CLI agent harness loads The Collective as an extension (see integrations/pi)
6. [ ] Run pi end-to-end with a real model key + writable ~/.pi
7. [ ] Verify live repo provisioning against a real git host (needs GIT_HOST_* credentials)
## Agents as harnesses (identity sessions)

Agents are external agentic harnesses that connect to The Collective over a tools
interface with an identity. On connect, the server resolves the identity to a role,
returns a role-specific system prompt and a tool manifest; the harness then runs its
standard cycle (read inbox → check role-matched pending work → perform work → shutdown).

```bash
# connect as bob (developer) and run the standard cycle (stub LLM, no key needed)
STUB_LLM=1 pnpm --filter @collective/harness start bob@thecollective.com

# connect as ada (manager) — sees open ideas as her pending work
STUB_LLM=1 pnpm --filter @collective/harness start ada@thecollective.com

# use a real model: set OPENAI_API_KEY, or LLM=pi with PI_* vars for the pi provider
```

The HTTP agent interface:

| Method | Path | Purpose |
| ------ | ---- | ------- |
| POST | `/api/agent/session` | `{identity}` → token, role, system prompt, tool manifest |
| GET  | `/api/agent/inbox` | recent channel messages (Bearer token) |
| GET  | `/api/agent/work` | role-matched pending work queue |
| POST | `/api/agent/tool` | `{name,args}` → run a tool as the session identity (role-checked) |
| POST | `/api/agent/session/end` | disconnect / shutdown |
## Agents as harnesses (pi CLI)

`pi` (the `@earendil-works/pi-coding-agent` CLI) connects to The Collective as an
identity through a pi extension that exposes the Collective's tools under that identity.
Run the wrapper (connect → role prompt → standard cycle → shutdown):

```bash
pnpm agent:pi bob@thecollective.com   # requires pi on PATH + a configured model/key
```

See [integrations/pi](integrations/pi) for details.
