# Spec 05 — Junior role on a secondary LLM endpoint (parallel runner)

> Status: **Draft** · Area: roles / runtime / concurrency · Owner: platform

## Problem

One LLM endpoint (host llama-swap, deepseek-v4-flash-0731) serves every agent, and
the one-active-agent gate serializes ALL agent runs globally. A second, much cheaper
endpoint exists and is idle: http://mac-mini-desktop.local:8080 hosting **only
qwen36-35b**. There is no role suited to it, no way to run an agent against it, and
the global lock would prevent it from working in parallel with the main runner anyway.

## Goals

- A **junior** role (intern-level) that takes **simple, well-scoped tasks** assigned
  by the manager/team-lead, running on the secondary endpoint (qwen36-35b).
- **Parallel execution**: agents on *different* endpoints run concurrently; agents on
  the *same* endpoint stay serialized (the lock becomes **per-endpoint**, not global).
- **Escalation path**: if archi finds the junior PR unacceptable, archi **reassigns
  the issue to devon** (junior failed → devon), and the review gate stays mandatory.
- Full re-use of the existing runtime: junior is just another role in the current
  config/resolver/worker/identity machinery — no second platform.

## Design

### 1. Role: junior (execution role, pi-based)

- **RBAC** (packages/auth): capabilities = projects.list, chat.read/post,
  issues.create/update, git.read, git.submit (same shape as developer — it must push
  PRs to go through review; no ideas.seed / deploy / assign).
- **Persona + prompt** (packages/agentkit): JuniorBot — takes on simple, well-scoped
  tasks assigned to it; implements exactly the issue, keeps changes small, opens a
  PR, lets the architect review; asks in #management when unsure instead of guessing.
  Local tools enabled (execution role); workspace-scoping applies — junior only ever
  touches issues assigned to it.
- **Identity**: Collective user (ensureAgentUsers + seed) juniorbot@thecollective.com
  and a Forgejo user juniorbot with write collaborator + API token (see Operator
  prerequisites).
- **Pending work**: getPendingWork(junior) = todo/in_progress issues assigned to the
  junior (the workspace-scope already prefers the agent own issues; the dedicated
  case makes the queue explicit and role-tagged).

### 2. Endpoint configuration (reuses the config system built in #60)

The junior endpoint is a **role row in agent_config** (set via the Settings UI /
PATCH /api/config/agents):

| role | provider | model | base_url |
| ---- | -------- | ----- | -------- |
| junior | llama-swap | qwen36-35b | http://mac-mini-desktop.local:8080 |

The existing fallback chain (role → global → env → builtin) resolves it; every other
role keeps the main endpoint. Seed default: a junior row from JUNIOR_LLM_* env vars
at boot (or leave the row to the operator via the UI — documented either way).

### 3. pi-bridge: apply the resolved endpoint (gap in #60)

The bridge currently forwards provider/model from /api/agent/config but **ignores
base_url** — the pi child inherits LLAMA_SWAP_URL from env only. Extend
integrations/pi/src/agent.ts: when the resolved base_url source is role/global, set
the child env LLAMA_SWAP_URL (llama-swap provider) — or the provider base-URL env for
an OpenAI-compatible provider — before spawning pi. This is the single change that
lets a role actually *run* on a different endpoint.

### 4. Concurrency: per-endpoint lock (gate redesign)

Replace the global one-active-agent count with a **per-endpoint cap**:

- On session connect, resolve the identity role config and store the session
  endpoint (base_url) in the in-memory session record.
- Gate: reject with 409 when **another live session shares the same endpoint** and
  that endpoint is at MAX_ACTIVE_PER_ENDPOINT (default 1).
- Optional overall safety cap MAX_ACTIVE_AGENTS (default 0 = unlimited) still
  honored when set above 0.
- Idle-prune/lastSeen semantics unchanged (per session).
- Effect: devon (llama-swap) and junior (mac-mini qwen36-35b) run **in parallel**;
  two juniors serialize; the coordination scheduler (manager) is unaffected.

Env: MAX_ACTIVE_PER_ENDPOINT (new, default 1), MAX_ACTIVE_AGENTS (existing,
reinterpreted as the optional global cap, default unlimited).

### 5. Assignment & escalation flow

- **Assign**: manager or team-lead assigns simple tasks to the junior via
  assign_issue. The team-lead persona already has it; **add assign_issue to the
  manager persona tool list** (capability issues.assign is already granted to
  manager). Prompt rule: simple/well-scoped tasks → junior; complex → devon.
- **Escalate**: grant **issues.assign to the architect** (currently missing) and
  extend the archi review instruction: if the junior PR is not acceptable, request
  changes once; on a second failure, reassign the issue to devon (assign_issue) and
  note the reason in the review comment. The review queue (issue status review)
  already feeds the archi queue.
- The junior scoped work then naturally empties; the devon queue fills with the
  escalated issue.

### 6. Runner

No new infra: junior runs in the existing agent-worker (in-stack ephemeral) or
on-demand, with WORKSPACE_REPO scoping like devon. The per-role endpoint resolves
from config at connect time (section 3).

### 7. UI

The Settings tab (already live) lists junior automatically (/api/roles is dynamic) —
the operator sets provider/model/base URL there, exactly like any role.

## Operator prerequisites (cannot be done by agents with current permissions)

1. Mint the Forgejo identity: create juniorbot user, API token, write collaborator
   on the managed repos; add the token to ~/.collective/forgejo-agent-tokens.json.
2. Add the junior role row via the Settings UI (or env seed) pointing at the
   mac-mini endpoint.

## Testing

- **Unit**: resolution chain with a junior row (role override wins; others inherit);
  pending-work junior case (only its assigned issues).
- **API**: two sessions on *different* resolved endpoints → both 200
  (MAX_ACTIVE_PER_ENDPOINT=1); two sessions on the *same* endpoint → second 409;
  global MAX_ACTIVE_AGENTS=1 still caps across endpoints.
- **Bridge**: resolved base_url reaches the child env (LLAMA_SWAP_URL).
- **E2E**: run the junior in-stack on a simple assigned task against the mac-mini
  endpoint; archi reviews; simulate a rejected PR → reassign to devon.

## Rollout

1. Land role + config row + per-endpoint gate + bridge base_url (one PR cluster).
2. Operator: mint juniorbot identity + set the config row (prereqs above).
3. Team-lead/manager assigns a simple task to junior; watch the parallel run on
   mac-mini while the main runner is busy.
4. Let archi review; exercise the escalation once.

## Open questions

- Naming: junior vs intern (pick one; keep email/username consistent).
- Who owns assignment by default — manager or team-lead (both get the tool; the
  prompt decides simple → junior).
- Should the junior have issues.create (to split its own sub-tasks) or only take
  assigned work? (v1: assigned work only, no create.)
- Endpoint auth: mac-mini open or keyed (if keyed, agent_config stays key-free —
  use env JUNIOR_LLM_API_KEY).
- Global cap default: unlimited (per-endpoint rules) vs a small global ceiling
  (e.g. 2) as a guard while the hardware settles.

## Related

- Spec 03 (settings UI / config system — #60, live) · Spec 01 (in-stack worker) ·
  the review queue (manager dispatches, architect reviews — #61, live)
