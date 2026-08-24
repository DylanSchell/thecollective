# Agents

> See also: [docs/README.md](README.md) for the full documentation index,
> [docs/TOOLS.md](TOOLS.md) for the tool reference, [docs/LLM.md](LLM.md) for
> configuring the model endpoint.

## Operating principle (operator directive)

There is only one entity responsible for this code, and it's you, the LLM.
Never deflect, never blame anyone else, do not find excuses.

The Collective's "agents" are **external agentic harnesses**. Nothing runs inside the
server except the tools they call. An agent connects with an identity, the server
resolves the identity to a role and returns a role-specific system prompt + tool
manifest, and the harness runs a standard cycle before shutting down.

## The standard cycle

1. **Connect** — `POST /api/agent/session` with `{ identity }` → `{ token, role, systemPrompt, tools }`.
2. **Read** — `GET /api/agent/inbox` (recent channel messages) and `GET /api/agent/work` (role-matched pending work).
3. **Act** — call tools via `POST /api/agent/tool` (`{ name, args }`), role-checked server-side.
4. **Shutdown** — `POST /api/agent/session/end`.

### HTTP agent interface

| Method | Path | Purpose |
| ------ | ---- | ------- |
| POST | `/api/agent/session` | `{identity}` → token, role, system prompt, tool manifest |
| GET  | `/api/agent/inbox` | recent channel messages (Bearer) |
| GET  | `/api/agent/work` | role-matched pending work queue |
| POST | `/api/agent/tool` | `{name,args}` → run a tool as the identity (role-checked) |
| POST | `/api/agent/session/end` | disconnect / shutdown |

## Role-matched pending work

`getPendingWork(db, role)` in `packages/projects`:
- **manager** → open `ideas` (seed projects)
- **architect** → fleshed ideas / spec work
- **developer** → unassigned `issues`
- **documentation / marketing** → docs / marketing work items
- **support** → recent `#support` channel messages (bug report triage queue)

## `apps/harness`

A reference CLI harness (`bun run --filter @collective/harness start <identity>`) that
walks the standard cycle once. Use `STUB_LLM=1` for a no-key stub LLM, or configure a
real model via `LLM_BASE_URL` / `LLM_MODEL` / `OPENAI_API_KEY` (see [docs/LLM.md](LLM.md)).

## `apps/agents` — continuous agent runtime

A scheduler that runs the standard cycle for a set of agent identities on a fixed
tick, so the Collective works its backlog autonomously instead of only on-demand.

Run forever: `bun run --filter @collective/agents start`
Single tick (CI-friendly): `RUN_ONCE=1 bun run --filter @collective/agents start`
Original one-shot loop: `AGENT_MODE=once bun run --filter @collective/agents start`

Env:
- `DSH_API` — API base URL (default `http://localhost:3000`).
- `IDENTITIES` — comma-separated agent emails to run (default the seeded agent accounts).
- `TICK_MS` / `COOLDOWN_MS` — tick interval and per-agent idle cooldown (defaults 60s/120s).
- `LLM` (auto|openai) and `STUB_LLM=1` for the stub provider.
- `LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY` — point agents at any OpenAI-compatible
  endpoint (e.g. a local llama-swap/Ollama/vLLM on the host). See [docs/LLM.md](LLM.md).
- `RUN_ONCE=1` — run a single tick then exit.

Each tick, an agent is skipped when it has no pending work or is still inside its
cooldown. Agents run sequentially (one at a time) to keep the shared working tree
and issue board consistent.

## Agent workspaces

Agents do repo work in **their own workspace** — a local clone of any repository they
need (the collective's own repo, a project repo, etc.) — using their harness's local
tools (pi: `read`/`bash`/`edit`/`write` + git). The API does **not** hold project
checkouts; it only tracks state (issues/board) and makes thin git-host calls
(`open_pr`, `list_prs`, `get_pr_status`).

Typical agent flow for product work:

1. `git clone <project-repo>` into the workspace (or use an existing checkout).
2. `git checkout -b feat/...`, edit files, `git commit`, `git push -u origin feat/...`.
3. Call `open_pr` with the branch to create a reviewable PR.
4. Track CI with `get_pr_status`; update the board (`update_issue_status`) as it lands.

`submit_change` is an alternative for the **self-improvement loop**: when the API runs
inside the collective's own repo, it commits the server's working tree and opens a PR
in one call (see [docs/TOOLS.md](TOOLS.md)).

## `packages/agentkit`

Shared agent runtime:
- `LLMProvider` interface + providers: `StubProvider`, `OpenAICompatibleProvider`
  (configurable base URL / model / key via env), `PiProvider` (delegates to an
  OpenAI-compatible endpoint).
- `runToolLoop` — model ↔ tools loop.
- `prompts.ts` — `STANDARD_CYCLE` + `roleSystemPrompt(role)`.
- `personas.ts` — per-role personas + tool lists.
- `api-client.ts` — `ApiClient`, the HTTP client for the agent interface (used by
  the harness, the scheduler, and tests).
- `scheduler.ts` — `ContinuousAgentScheduler`, the continuous runtime behind
  `apps/agents`.

## pi CLI bridge (`integrations/pi`)

`pi` (`@earendil-works/pi-coding-agent`) has no built-in MCP; it integrates via
**extensions**. The bridge (see [integrations/pi/README.md](../integrations/pi/README.md)):

- **`extension.ts`** — a pi extension that loads an identity session and registers the
  Collective's tools as pi tools, forwarding calls to `/api/agent/tool`.
- **`agent.ts`** — the wrapper: connect → write session → invoke `pi -e extension.ts`
  → shutdown. Run with `bun run agent:pi bob@thecollective.com`.

### Role-dependent tool surface (pi)

Which tools an agent gets depends on role:

| Roles | Local coding tools (pi read/bash/edit/write) | Collective tools |
| ----- | -------------------------------------------- | ---------------- |
| manager | **disabled** — act purely through the Collective | yes |
| developer, architect, marketing, documentation | **enabled** — do hands-on repo work, then report | yes |
| support | **enabled** — reproduce/triage reports, then report | yes |
| junior | **enabled** — implement assigned issues (workspace-scoped) | yes |

Coordination/managerial roles are steered to act only through the Collective's tools
(`--no-builtin-tools`); execution roles keep pi's local coding tools so they can
actually write code/sites/docs, then use Collective tools to update work and report.
Override per-run with `PI_BUILTIN_TOOLS=1` (force on) / `0` (force off).

### CLI subcommand surface (draft)

[integrations/pi/CLI_SURFACE.md](../integrations/pi/CLI_SURFACE.md) sketches a
`collective …` subcommand tree (`collective chat post …`, `collective issues move …`,
etc.). It is a **draft design**, not yet implemented in `extension.ts` — tracked in
[TODO.md](../TODO.md).
