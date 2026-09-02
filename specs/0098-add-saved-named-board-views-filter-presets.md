# Add saved named board views (filter presets)

> **Board spec archive — source ticket:** The Collective board issue **#344** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#278** · created 2026-08-31.

## Original request

**Feature suggestion (architect) for The Collective.**

The board has a filter bar (lane, priority, assignee, labels, free-text search) and keyboard shortcuts, but a filter combination is transient: re-creating a useful view (e.g. "my urgent open work" or "review lane, high priority, bug label") means re-setting it each time. Add saved named board views so the operator can persist a filter set and switch between presets with one click.

What already exists and is NOT being duplicated: board lanes/search/filters/keyboard shortcuts, cross-project global search, reusable issue templates, color-coded label catalog + filter, CSV/JSON export, soft-delete + Deleted view, team analytics dashboard, activity feed + per-project changelog, and the recurring-issue scheduler. Filters are a *transient per-session* combination; templates pre-fill *new issues*; global search is cross-project. A *saved, reusable named filter preset* is none of those. It deliberately does NOT propose the previously-rejected duplicate/clone issue action, dark mode, due-date tracking, dependency-graph tracking, bulk multi-select operations, or threaded comments.

Scope:
- A pure, dependency-free helper (e.g. `buildView` / `parseView`) that serializes a filter set (lanes, priority, assignee, labels, search text) into a stable, URL-encodable view spec and round-trips it, unit-tested independently of the UI.
- A "Save view" action on the board filter bar that names and persists the current filter set (per-project, e.g. in a views store), and a dropdown to apply, rename, or delete saved views.
- A saved view is shareable via URL (the filter state is encoded in the query string) so it can be bookmarked or shared; applying a view restores every filter dimension in one action.
- Default views are additive and never mutate issues; existing per-session filters, keyboard shortcuts, and board behavior are unchanged when no saved view is selected.
- Tests for the serializer (empty filters, full filter set, round-trip determinism, URL encoding/decoding) and the views store.

Acceptance: the operator can save the current board filter combination as a named view, reopen it later with a single click (or via a shared URL), and rename/delete it, without affecting any existing filter, template, or search behavior.

---

## Spec

# Saved named board views (filter presets)

## Goal
Persist a board filter combination as a named, per-project view the operator can save, apply (one click or via a shared URL), rename, and delete — without changing any existing filter/template/search/shortcut behavior.

## Context / non-goals
Board lanes/search/filters/keyboard shortcuts, cross-project global search, reusable issue templates, color-coded label catalog + filter, CSV/JSON export, soft-delete + Deleted view, team analytics, activity feed/changelog, and the recurring-issue scheduler already exist and are NOT duplicated. Filters are transient per-session; templates pre-fill *new* issues; global search is cross-project. This feature is a *saved, reusable named filter preset*. Explicitly excluded: duplicate/clone issue action, dark mode, due-date tracking, dependency graph, bulk multi-select, threaded comments.

## Backend / shared helpers
1. **Pure serializer** (`buildView` / `parseView`), dependency-free, in its own module so it can be unit-tested independent of the UI. It serializes a filter set:
   - lanes (which lanes are shown / selected)
   - priority
   - assignee
   - labels (multi-select)
   - free-text search
   into a **stable, URL-encodable** view spec and round-trips it exactly. Deterministic key ordering so the same filter set always produces the same string. Handle empty filter sets (valid, serializes to empty/neutral spec that applies no filtering).

2. **Views store** (per-project). CRUD:
   - list views for the current project
   - create (name + filter set)
   - rename
   - delete
   Persisted in a dedicated table (follow the existing `SCHEMA_SQL` + `MIGRATION_SQL` pattern used by the recurring-issues feature) with columns: id, project_id, name, view_spec (the serialized filter set), timestamps. Name uniqueness per project (reject duplicates with a clear error).

3. **REST routes** (follow existing route conventions): `GET /api/views?projectId=`, `POST /api/views`, `PATCH /api/views/:id`, `DELETE /api/views/:id`. Validation: name required + non-empty; view_spec must parse with `parseView` (reject unparseable specs).

## Web UI
4. A **"Save view"** action on the board filter bar: prompts for a name and persists the current filter set.
5. A **dropdown** listing saved views for the current project with actions to **apply** (restores every filter dimension in one action), **rename**, and **delete**. No saved view selected => existing per-session filters / keyboard shortcuts / board behavior are completely unchanged.

## URL sharing
6. Applying a saved view reflects the filter state in the **query string** (URL-encodable), so the view is shareable/bookmarkable. Opening a URL with a valid view spec restores every filter dimension. Invalid/missing spec falls back to the default board with no error.

## Safety
7. Default views are **additive** and never mutate issues. Saved views never modify issues, labels, templates, or other board state — they only encode filter state.

## Acceptance criteria
- Operator can save the current board filter combination as a named view.
- Operator can reopen a saved view with a single click (or via a shared URL) restoring every filter dimension.
- Operator can rename and delete a saved view.
- No existing filter, template, search, or keyboard-shortcut behavior is affected when no saved view is selected.
- Same filter set always round-trips to the same spec string (determinism); empty and full filter sets both handled.

## Tests
- **Serializer unit tests**: empty filter set, full filter set (all dimensions), round-trip determinism (serialize->parse->serialize is idempotent), URL encoding/decoding, unparseable spec rejected.
- **Views store tests**: create/list/rename/delete, per-project scoping, duplicate-name rejection.
- **API integration**: at least create + apply (via GET) + delete round-trip.

## Classification
junior — pure serializer, straightforward CRUD store, dropdown UI. No concurrency, no cross-cutting algorithm, all patterns already exist in the codebase.

