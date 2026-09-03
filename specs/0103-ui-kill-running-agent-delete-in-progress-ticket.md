# Feature request: UI to kill a running agent + delete an in-progress ticket (kills its session)

> **Board spec archive — source ticket:** The Collective board issue **#485** (project: The Collective) · status: `in_progress` · created 2026-09-02. The ticket carries no standalone spec; the original request below is the spec of record.

## Original request

**Submitted via:** public feature-request form

UI to kill a running agent + delete an in-progress ticket (kills its session)

**Trigger (2026-09-02):** Aircade feature request #393 ("list 100 games") ran as a single 4-hour agent session. Deleting the ticket did not stop the run - the worker kept creating near-duplicate "Add <game>" issues (9+ identical titles). Ending the DB session row did not block further tool calls (issue #484 was created after the session showed ended), and stopping the worker container made the scheduler respawn the agent within ~1 minute. No UI action could stop the agent or remove the ticket.

**Requested:**
1. Kill a running agent from the UI - an action (live roster / agent dashboard, cf. #215) that ends the session AND terminates the worker so it can no longer call tools and is not respawned mid-task.
2. Allow deleting an in-progress ticket - delete currently refuses an in_progress + claimed issue ("unassign or close it first", guard from #202) and the UI offers no unassign/force path. Deleting such a ticket should be allowed and must also kill the attached agent/session (same kill path), releasing the claim and removing the ticket from the worker's context.

---

## Spec

## Spec: UI to kill a running agent + delete an in-progress ticket (kills its session)

### Goal
Give the operator a one-step emergency stop for runaway agent work: a **Kill** action on the live agent roster (issue #215) that ends the agent's session AND stops the worker from being respawned mid-task, and a delete of an in-progress ticket that automatically kills the attached agent/session (the same kill path) so deleting a claimed ticket releases the claim and removes it from the worker's context. Existing delete guards for open PRs and not-yet-done releases remain unchanged.

### Context / constraints (already shipped — do NOT duplicate)
- Agent-roster health view (#215) already shows live status per agent; it is read-only today.
- Guarded delete (#202) refuses an in_progress + claimed issue unless `force`; the web UI offers no unassign/force path.
- The dispatcher (apps/workers/src/dispatcher.ts) relaunches an identity when it has dispatchable work and no live session; the 30-min no-tokens watchdog already docker-kills a stalled worker container.
- The API serves the session/tool surface: a worker's tool call requires a live bearer session.

### Data model
Add a `agent_kills` table (idempotent SCHEMA_SQL entry) recording kill tombstones: `id`, `identity`, `killed_at`, `reason`. A tombstone persists across an API restart and marks an identity as "do not respawn" for the kill cooldown window; stale tombstones (older than the cooldown) are ignored and pruned.

### Pure helper (dependency-free, unit-tested independently of the UI)
Create a pure helper module (`apps/api/src/agent-kill.ts`) exporting:
- `endIdentitySessions(db, identity, now)` → ends every active persisted session row for the identity (`status='ended'`, `ended_at` stamped); returns the count ended.
- `recordKill(db, identity, now, reason)` → records a kill tombstone; re-killing within the window refreshes the timestamp rather than duplicating the row.
- `recentlyKilled(db, identity, now, cooldownMs)` → true when the identity was killed within the cooldown window (the dispatcher holds it off from relaunching).
- `pruneStaleKills(db, now, cooldownMs)` → removes tombstones older than the cooldown.
- `DEFAULT_KILL_COOLDOWN_MS` (15 min) — overridable via `KILL_COOLDOWN_MS`.

### API
- `POST /api/agents/:id/kill` (by roster id) with body `{ reason? }` → ends the identity's live session(s): drops the in-memory session (so a worker's next tool call is rejected with 401) AND ends the persisted active rows, then records the kill tombstone. Authorization mirrors the delete route: the human operator (sessionless) or a manager may kill; an execution role may only kill its own session. Returns `{ killed, id, identity, liveSessionsEnded, persistedSessionsEnded }`. Idempotent; 404 for an unknown agent id.
- `GET /api/dispatch/pending` → each per-identity row gains a `killed` boolean (from `recentlyKilled`), so the dispatcher skips freshly-killed identities and terminates their running worker container.
- Delete route (`DELETE /api/issues/:id`) → the NORMAL delete of an in_progress + claimed issue STAYS GUARDED (409 "unassign or close it first", #202). A guarded **force-delete** (`?force=1`, the UI's "Delete (kills agent session)") routes through the kill path on the claimed identity (end its sessions + record a kill tombstone) before soft-deleting and releasing the claim. The open-PR and not-yet-done-release guards stay for both.

### Web UI
- Live agent roster (`apps/web/src/Agents.tsx`): a **Kill** action per agent row for agents with a live (busy/idle) session. Confirms, then POSTs to `/api/agents/:id/kill`; on success the row shows a distinct **terminated** indicator and a status line reports the kill.
- Board delete of a live/claimed item offers the guarded **"Delete (kills agent session)"** force path (explicit confirmation) that POSTs `?force=1`; non-claimed items keep the normal delete.

### Dispatcher
- `selectEligible` skips identities with `killed: true` (so the operator's kill is not immediately undone).
- The main loop, alongside the stalled watchdog, docker-kills the running worker container for any killed identity and logs it.

### Tests
- Pure-helper unit tests for `endIdentitySessions` (only active rows ended, no-op when none), `recordKill`/`recentlyKilled` (within/after cooldown, no tombstone, refresh-not-duplicate), and `pruneStaleKills`.
- Dispatcher unit test: a freshly-killed identity is skipped by `selectEligible`.
- Contracts schema includes the new `killed` field (so the dispatcher's `DispatchPendingRow` stays in sync).
- A regression check that the existing delete guards (open PR, not-yet-done release) and the soft-delete behavior remain unchanged.

### Acceptance
The operator can kill a running agent from the live roster (its session ends, it cannot call tools, and it is not respawned for the kill cooldown), and can delete an in-progress/claimed ticket (the delete succeeds and kills the attached agent's session, releasing the claim). The existing delete guards for open PRs and not-yet-done releases remain unchanged.
