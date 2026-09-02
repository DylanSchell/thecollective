# Review PR #78: architect is review-only — never dispatched as execution worker

> **Board spec archive — source ticket:** The Collective board issue **#34** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-18.

## Original request

Review PR #78 on dylan/thecollective (feat/architect-review-only, head 5587549, CI pending): stop the architect from doing implementation work.

Background: archi was dispatched as an execution worker into repo workspaces (e.g. aircade) and committed product code (the Snake game) instead of reviewing. Root causes: dispatchableWork counted issues assigned to archi; pi builtin tools + workspace + token let archi edit/commit/push; prompts did not forbid it.

Changes: architect added to COORDINATION_ROLES (excluded from /api/dispatch/pending; scheduler-driven review/spec only); dispatchableWork architect returns 0; architect prompt "YOU NEVER IMPLEMENT"; manager prompt never assigns implementation to architect; developer prompt never reviews own PRs; regression test.

Note: implementation issues #28/#29 were already reassigned from archi to devon on the board.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

