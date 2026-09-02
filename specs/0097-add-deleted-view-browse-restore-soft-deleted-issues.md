# Add a Deleted view to browse and restore soft-deleted issues

> **Board spec archive — source ticket:** The Collective board issue **#338** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#277** · created 2026-08-31.

## Original request

**Feature suggestion (architect) for The Collective.**

The board supports guarded delete with soft-delete, but once an issue is deleted there is no way to see it or bring it back — a mis-delete or accidental guard bypass is unrecoverable from the UI. Add a Deleted view that lists soft-deleted issues and lets the operator restore them.

What already exists and is NOT being duplicated: guarded delete across all lanes with soft-delete, the rejected-ideas capture on idea delete, color-coded label catalog + board filter, reusable issue templates, recurring scheduled issues, cross-project global search, CSV/JSON export, activity feed + per-project changelog, team analytics, and the agent-health dashboard. Soft-delete removes the issue from the board but offers no restore path; this adds a *deleted-issue recovery* surface, which none of those cover. It deliberately does NOT propose the previously-rejected duplicate/clone, dark mode, due-date tracking, dependency-graph tracking, bulk multi-select, or threaded-comments ideas.

Scope:
- A Deleted view (per project) listing soft-deleted issues with their title, prior lane, priority, deleted-at, and deleted-by, newest first; accessible from a board control or the top nav.
- A "Restore" action that soft-delete-reverses the issue back to its prior lane (or a chosen lane), re-linking it to its project; restoring never resurrects the rejected-ideas capture or any release/PR association (fresh restore semantics documented).
- A pure, dependency-free helper (e.g. `listDeleted` / `restoreDeleted`) reading the soft-deleted records and computing the restore target lane, unit-tested independently of the UI.
- Optionally a "Deleted" count badge and a purge/empty-state; restore is additive and leaves the existing delete guards + soft-delete intact.
- Tests for the deleted listing (ordering, per-project scoping) and restore (prior-lane recovery, idempotency, no resurrection of rejected-idea capture).

Acceptance: the operator can open a Deleted view, see all soft-deleted issues for a project, and restore a chosen one back to its lane, with the existing delete guards and soft-delete behavior unchanged.

---

## Spec

## Spec: Deleted view to browse and restore soft-deleted issues

### Goal
Add a per-project **Deleted** view that lists soft-deleted issues and lets the operator restore a chosen one back to its prior lane. The existing guarded delete + soft-delete behavior is preserved exactly; this feature is purely additive (a recovery surface). It must NOT touch the rejected-ideas capture, release associations, or PR associations on restore (fresh-restore semantics).

### Context / constraints (already shipped — do NOT duplicate)
- Guarded delete across all lanes with soft-delete already exists. Soft-delete removes the issue from the board but today there is no UI to see or restore it.
- Rejected-ideas registry captures deleted architect-feature suggestions. Restore must NOT resurrect that capture.
- Cross-project global search already excludes soft-deleted issues — do not change that; the Deleted view is separate.

### Data model
Soft-deleted issues already exist in the store with a `deleted_at` timestamp. To support the Deleted view this feature must additionally capture, **at delete time**, on the soft-deleted record:
- `deleted_at` (exists) — the sort key, newest first.
- `deleted_by` — the acting user id/name.
- `prior_lane` — the board lane the issue was in when deleted (backlog/todo/in_progress/review/deploy/done).
- `prior_priority` — the issue's priority when deleted.

Add a SCHEMA_SQL + MIGRATION_SQL entry (idempotent, like the existing labels-column migration) that adds `deleted_by`, `prior_lane`, `prior_priority` columns to the issue table (nullable; backfill null for existing soft-deleted rows). The delete path must populate these on soft-delete. Existing hard-delete and soft-delete guards must remain unchanged.

### Pure helper (dependency-free, unit-tested independently of UI)
Create a pure helper module (e.g. `packages/issues/src/deleted.ts`) exporting:
- `listDeleted(issues, { projectId })` → returns soft-deleted issues for the given project, sorted newest-first by `deleted_at` (deterministic tie-break by id desc). Scoped to exactly one project. Returns only issues with `deleted_at` set.
- `restoreDeleted(issue, { targetLane })` → pure function computing the restored issue record: clears `deleted_at`/`deleted_by`/`prior_lane`/`prior_priority`, sets `status` to `targetLane` (defaulting to `prior_lane` when targetLane omitted), re-links the issue to its project (projectId preserved), and returns the record ready to persist. It must be idempotent: calling restore on an already-restored (non-deleted) issue is a no-op that returns the issue unchanged.
- Fresh-restore semantics: the helper must NOT touch or resurrect any rejected-ideas record, release association, or PR association. Restoring an issue simply undoes the soft-delete fields and re-appears on the board; it does not recreate any rejected-ideas capture or re-attach any release/PR.

### API
Add REST routes (mirroring the existing issues module conventions):
- `GET /api/projects/:projectId/deleted` → returns the soft-deleted issues for that project (newest-first) via `listDeleted`.
- `POST /api/projects/:projectId/deleted/:issueId/restore` → restores the issue. Body optionally carries `targetLane` (defaults to the issue's `prior_lane`). 404 if the issue does not exist or is not soft-deleted for that project. Returns the restored issue. Idempotent — restoring an already-restored issue returns it unchanged (200, not an error).

### Web UI
- A **Deleted** view per project, reachable from a board control (e.g. a "Deleted" button near the lane/filter controls) and/or the top nav. Lists soft-deleted issues for the project with columns: title, prior lane, priority, deleted-at, deleted-by; newest first.
- A **Restore** action per row that POSTs to the restore endpoint (confirm dialog optional but recommended, since restore re-surfaces the issue on the board). After restore the row leaves the list and the issue reappears in its prior lane.
- Optional: a "Deleted (N)" count badge on the entry point and a purge/empty-state ("Nothing deleted") when the list is empty. Restore is additive; the existing delete guards + soft-delete remain intact.

### Tests
- Pure-helper unit tests for `listDeleted`: ordering (newest-first, deterministic id tie-break), per-project scoping (issues from other projects excluded), and that non-deleted issues are excluded.
- Pure-helper unit tests for `restoreDeleted`: prior-lane recovery (default target = prior_lane), explicit targetLane override, idempotency (restoring an already-restored issue is a no-op), and no resurrection of rejected-ideas capture / release / PR association (assert those fields are untouched).
- API integration test: GET deleted list is per-project and newest-first; POST restore moves the issue back to its prior lane; restore of a non-deleted/missing issue returns 404.
- Migration idempotency test for the new columns (matching the existing schema.test.ts pattern).
- A regression test that the existing delete guards + soft-delete behavior is unchanged.

### Acceptance
The operator can open the Deleted view for a project, see all of that project's soft-deleted issues (title, prior lane, priority, deleted-at, deleted-by, newest first), and restore a chosen one back to its prior lane (or a chosen lane). The existing delete guards and soft-delete behavior remain unchanged, and restoring never resurrects a rejected-ideas capture or re-attaches a release/PR association.

