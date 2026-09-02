# Review PR #84: deterministic scheduler gate — run/no-run from board state

> **Board spec archive — source ticket:** The Collective board issue **#41** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-18.

## Original request

Review PR #84 on dylan/thecollective (feat/deterministic-scheduler-gate): the scheduler should decide whether a role runs from board state alone, without opening a session or touching the LLM when there's nothing to do.

Changes: POST /api/agent/work/peek (identity -> role -> pending queue, no session); scheduler peeks before connecting — empty queue skips with NO session/LLM (frees shared endpoints for dispatcher workers); manager queue now only MANAGER work (unseeded ideas, unassigned todo issues, issues assigned to the manager, reviews) — backs off when everything is assigned. Tests: peek-only no-work path, manager back-off + assigned tasks, API peek opens no session. Full suite 107 green.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

