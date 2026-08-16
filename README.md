# The Collective — software company in a box

A central server that implements every edge interface a software developer interacts
with — teams chat, project store, issue tracker, project board, and a git-backed file
store — with an AI agent core that can inhabit any role (developer, architect,
management, team lead, marketing, documentation) alongside human users.

## Monorepo layout

- `apps/api` — Hono REST + WebSocket server (the five interfaces)
- `apps/web` — React chat + projects UI
- `apps/agents` — role personas + model-agnostic tool loop (MCP)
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
2. [ ] Issue tracker + project board + developer/architect roles
3. [ ] Git-provider integration (Forgejo/Gitea, GitHub) for the file store
4. [ ] Full MCP server + marketing/documentation roles
