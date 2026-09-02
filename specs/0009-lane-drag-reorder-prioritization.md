# Review PR #79: in-lane drag reorder as prioritization

> **Board spec archive — source ticket:** The Collective board issue **#35** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-18.

## Original request

Review PR #79 on dylan/thecollective (feat/board-in-lane-reorder, head 282d6db): add position-based lane ordering so cards can be reordered WITHIN a column (prioritization), not just moved between columns.

Changes: issues.position column (schema + migration, default 0); listIssues orders by position ASC then updated_at DESC; createIssue/status-changes land at the end of the target lane; reorderIssues(db, status, orderedIds) persists lane order in a transaction and compacts lane-mates after the reordered items; POST /api/issues/reorder (ReorderIssuesInput); Board UI drag-within-lane with drop indicator + reorder-on-drop, cross-lane drag unchanged. Full suite 101 tests green + typecheck + web build.

Note: this is UI + board-persistence only; no agent tooling or role changes.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

