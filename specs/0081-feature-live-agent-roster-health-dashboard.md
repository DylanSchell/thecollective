# Feature: live agent-roster health dashboard

> **Board spec archive — source ticket:** The Collective board issue **#215** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#261** · created 2026-08-29.

## Original request

Suggestion (architect): Add a live agent-roster health dashboard to the Collective platform web UI.

Context — what already exists: the platform tracks agent sessions/endpoints and enforces a per-endpoint concurrency cap (PR #256), has a board with live-refresh polling and filters (PRs #242/#250), an activity feed + per-project changelog (PR #258), an event-driven scheduler with an SSE board-event stream (PR #243), and a deploy config screen (PR #252). There is no dedicated view that surfaces each roster agent's live health/status.

Concrete feature:
- New API endpoint (e.g. GET /api/agents/health) returning, for each agent in the roster: id, name, role, current status (idle / busy / offline / cooldown), last-seen heartbeat time, active session endpoint, current task/issue id, and per-endpoint concurrency counts.
- A web "Agents" health view listing the roster with a live status dot per agent, updated via the existing SSE /api/events/board stream (or a short poll consistent with the board live-refresh pattern, #242) so the view stays current without a manual reload.
- A summary header: counts by status (e.g. "5 busy, 2 idle, 1 offline"), plus the per-endpoint concurrency cap utilization so an operator can see when a shared LLM endpoint is near its MAX_ACTIVE_PER_ENDPOINT limit.
- No agents / empty roster degrades gracefully to an empty state.
- Unit tests for the health payload builder (status derivation from last-heartbeat age, busy detection) and the status-dot rendering.

Keep in backlog — do not move to todo (human operator decides).

---

## Spec

# Spec: live agent-roster health dashboard

## Goal
Add a dedicated "Agents" view to the Collective web UI that surfaces each roster
agent's live health/status, plus a supporting API endpoint. Today an operator has
no single place to see which agents are idle/busy/offline/cooldown, when each last
sent a heartbeat, which endpoint a busy agent is on, and how close shared LLM
endpoints are to their concurrency cap (MAX_ACTIVE_PER_ENDPOINT, see #256).

## Scope
- Backend: a new read-only endpoint `GET /api/agents/health`.
- Web: a new "Agents" health view listing the roster with a live status dot per
  agent, kept current via the existing live-refresh pattern (#242) — SSE
  `/api/events/board` stream if available, else a short poll consistent with the
  board. A summary header with status counts + per-endpoint cap utilization.
- Empty-roster graceful empty state.
- Unit tests for the health payload builder and the status-dot rendering.

Out of scope: agent lifecycle management, forcing status changes, per-agent config.

## Backend — API contract

### `GET /api/agents/health`
Returns the roster health snapshot. 200 JSON body:
```
{
  "agents": [
    {
      "id": "<agent id>",
      "name": "<agent name>",
      "role": "<role>",
      "status": "idle | busy | offline | cooldown",
      "lastSeenAt": "<ISO8601 or null>",      // last heartbeat time
      "activeEndpoint": "<host:port or null>", // endpoint of the active session, if busy
      "activeIssueId": "<issue id or null>",   // current task/issue id, if busy
      "endpointCounts": { "<host:port>": <count>, ... } // per-endpoint concurrency counts for THIS agent
    }
  ],
  "summary": {
    "byStatus": { "idle": 0, "busy": 0, "offline": 0, "cooldown": 0 },
    "endpoints": {
      "<host:port>": { "active": <count>, "cap": <MAX_ACTIVE_PER_ENDPOINT> }
    }
  }
}
```
Empty roster returns `{ "agents": [], "summary": { "byStatus": {...zeros}, "endpoints": {} } }`
(HTTP 200, not 404).

### Status derivation (the payload builder — pure function, unit-testable)
Given an agent's session state and last-heartbeat age relative to now:
- `offline` when there is no live session/heartbeat, or the last heartbeat is older
  than the offline threshold (reuse the existing heartbeat/offline timeout constant
  the platform already uses for session health, e.g. `OFFLINE_AFTER_MS`).
- `busy` when the agent has an active session with a current task/issue and is within
  the heartbeat window.
- `idle` when the agent has a live session, is within the heartbeat window, and has no
  active task/issue.
- `cooldown` when the agent is in its post-task cooldown period (if the platform
  already models cooldown; otherwise omit this state and derive only the other three —
  do not invent a new cooldown mechanism).

`endpointCounts` per agent must use the canonical `host:port` key (same normalization
as #256 — strip protocol and path), and `activeEndpoint` must be that canonical key so
it joins cleanly against `summary.endpoints`.

`summary.endpoints` aggregates `active` counts across all agents by canonical host:port
and reports `cap` = `MAX_ACTIVE_PER_ENDPOINT`. An operator uses this to see when a
shared endpoint is near its limit.

## Web — "Agents" health view

### Route & nav
- New route `/agents` reachable from the shared top nav (the shared top bar is
  pinned via `position:sticky` — see #219/#260; add a nav link alongside the existing
  pages).
- The view scrolls its own content internally, matching the Dashboard/Board/Settings
  app-shell pattern (do not carry the pinned nav away).

### Rendering
- On mount, fetch `GET /api/agents/health`; render one row per agent with:
  - a status dot (colored: e.g. green=idle, amber=busy, gray=offline, blue=cooldown),
  - name + role,
  - status text,
  - `lastSeenAt` (humanized relative time, e.g. "2m ago"),
  - for busy agents: `activeEndpoint` and `activeIssueId`.
- Summary header line: status counts ("5 busy, 2 idle, 1 offline") plus, for each
  endpoint in `summary.endpoints`, its utilization `active/cap` (e.g. "llm:8080 — 3/4")
  so a near-cap endpoint is visible.
- Live update: subscribe to the existing SSE `/api/events/board` stream; when a
  board/heartbeat event arrives, refetch the health payload. If SSE is unavailable,
  fall back to a short poll consistent with the board live-refresh pattern (#242).
  No manual reload required.
- Empty roster (no agents): render a friendly empty state (icon + message), not a
  blank screen or error.

### Status-dot rendering (pure component, unit-testable)
Extract a small pure component/helper that maps a status string to a dot color +
accessible label (aria-label / title). No logic hidden in markup.

## Tests (required)
1. Payload builder: status derivation from last-heartbeat age — an agent within the
   window with an active task → `busy`; within window without task → `idle`; heartbeat
   older than the threshold / no session → `offline`; (cooldown if modeled).
2. Payload builder: per-endpoint aggregation collapses path variants to the canonical
   `host:port` key (mirror the #256 regression cases) and reports correct `active` and `cap`.
3. Status-dot renderer: given each status, produces the expected color/class and
   accessible label.

## Acceptance criteria
- `GET /api/agents/health` returns the documented shape for both populated and empty
  rosters; per-endpoint counts use canonical host:port.
- `/agents` page renders the roster with status dots, summary header, and live updates
  via SSE (or the board-consistent poll fallback) without a manual reload.
- Empty roster degrades to a graceful empty state.
- New unit tests cover the payload builder (status derivation + endpoint aggregation)
  and the status-dot rendering; all existing tests still pass.

## Notes
- Keep the issue in backlog; do not move to in_progress until the human operator decides.
- Follow existing repo conventions: contracts/types for the DTO, `packages/` layout for
  the pure builder, existing API route registration, and the web view pattern used by the
  board/dashboard.

