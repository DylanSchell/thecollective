# The Collective: add color-coded issue labels/tags with board filtering

> **Board spec archive — source ticket:** The Collective board issue **#302** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#273** · created 2026-08-31.

## Original request

Feature suggestion: add color-coded issue labels/tags to issues and let users filter the board by label.

Scope:
- Support one or more labels/tags per issue (a small set of predefined labels with stable color assignments), stored on the issue record (schema + migration), editable via the issue edit form and the API (PATCH /issues/:id).
- Render a colored label chip on each board card and in the issue detail view.
- Add label filtering to the board (compose with the existing free-text search, priority/assignee/label filters, and lane toggles; Clear resets all).
- Issue templates (already shipped) should be able to pre-fill default labels for common work types.

This is distinct from the shipped "show project label on board cards" (that's the project-level label, not per-issue tags) and from reusable issue templates. Not one of the previously rejected ideas (due-date tracking, dependency tracking, bulk multi-select ops, threaded comments, DocBot). Keep in backlog; only the human operator promotes it to todo.

---

## Spec

# Spec: Color-coded issue labels/tags with board filtering

## Goal
Give issues a small set of color-coded, predefined labels/tags and let users filter the board by label. This is per-issue tagging — distinct from the shipped project-level label shown on board cards (that's the project's own label) and from reusable issue templates (which pre-fill title/priority only).

## Data model (schema + migration)
- Add a `labels` column to the `issues` table storing a JSON array of label keys (e.g. `["bug","spec"]`). Empty/missing = no labels.
- Define a stable, predefined label catalog — a small fixed set, each with a key, display name, and a fixed color (hex). Suggested catalog:
  - `feature` (e.g. blue)
  - `bug` (red)
  - `spec` (purple)
  - `docs` (teal)
  - `chore` (gray)
  - `architect-feature` (green)
  - `research` (orange)
- The catalog lives in one shared, unit-testable module so API and web render the same names/colors. Unknown label keys are ignored/dropped on write (never crash on stale data).
- Migration must be idempotent and additive; existing rows default to `[]` (no labels).

## API
- Extend `PATCH /issues/:id` to accept an optional `labels` array. Validate each label key against the catalog; reject (400) unknown keys, or silently drop them — pick one and test it.
- `GET /issues/:id` and the board payload already return the issue record; ensure `labels` is included in the issue DTO.
- Contracts: add `labels?: string[]` to the issue DTO and the update input schema.

## Issue edit form
- In the issue edit form, render the label catalog as toggleable chips (multi-select). Toggling a chip adds/removes that label key from the issue's `labels`.
- Save persists via the PATCH above.

## Rendering
- Render a small colored label chip on each board card (next to or below the existing project label) for each of the issue's labels. Chip shows the label name in its fixed color.
- Render the same chips in the issue detail view.
- Empty labels render nothing (no empty chip).

## Board filtering
- Add a label filter to the board that composes with the existing free-text search, priority/assignee filters, and lane toggles.
- Selecting one or more labels shows only issues carrying ALL selected labels (AND semantics) — or document AND vs OR and test whichever is chosen.
- The existing Clear button resets the label filter along with all other filters.
- Filtering is client-side on the already-loaded live board payload, matching the existing board search/lane-toggle approach (no server contract change beyond the `labels` field being present on each issue).
- Drag-and-drop behavior under an active filter should follow the same convention as the existing search (pause reorder while a filter is active).

## Issue templates (pre-fill)
- The already-shipped reusable issue templates should be able to pre-fill default labels for common work types (e.g. the bug template sets `["bug"]`, the feature template sets `["feature"]`). Extend the template metadata to carry a `labels` array and have the applyTemplate helper + picker pre-fill them.

## Acceptance criteria
1. Schema migration adds a `labels` column; existing issues have no labels and nothing breaks.
2. A predefined label catalog with stable name→color is defined once and shared by API + web.
3. `PATCH /issues/:id` accepts and persists `labels`; validation of unknown keys is tested.
4. Issue edit form toggles label chips and saves them.
5. Colored label chips render on board cards and in the issue detail view.
6. Board label filter composes with search/priority/assignee/lane toggles; Clear resets it.
7. Templates pre-fill default labels for common work types.
8. Unit tests cover: catalog, label validation, migration idempotency, filter semantics, and template pre-fill.

## Out of scope
- User-defined/custom label creation and color editing (fixed catalog only).
- Server-side label filtering (client-side on the live board payload, like existing search/lane filters).
- Anything already shipped (project-level label on cards, reusable templates) or previously rejected (due-date tracking, dependency tracking, bulk multi-select ops, threaded comments, DocBot).

