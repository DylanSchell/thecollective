# The Collective: add reusable issue templates for common work types

> **Board spec archive — source ticket:** The Collective board issue **#294** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#271** · created 2026-08-30.

## Original request

**Feature suggestion (architect) for The Collective.**

The Collective board supports lanes, search, filters, keyboard shortcuts, CSV/JSON export, soft-delete, global search, analytics, activity feed/changelog, and deploy config. But new issues are always created from a blank title/description — there is no way to standardize recurring work types (feature request, bug, spec/architect task, chore) with a consistent shape and checklist.

What already exists and is NOT being duplicated: board/issue CRUD, architect-feature seed tasks, activity feed, changelog, global search, export. This adds *reusable issue templates* that pre-fill title/description (and optionally priority/labels) when creating an issue. It deliberately does NOT propose the previously-rejected due-date tracking, dependency tracking, bulk multi-select operations, or threaded comments (all on record as rejected).

Scope:
- A template definition source (e.g. issue_templates.json) with a handful of default templates: Feature, Bug, Chore, and Spec/Architect task, each with a title pattern, a body skeleton with placeholders, a default priority, and optional default labels.
- A template picker in the create-issue UI: choosing a template pre-fills the title/description/priority/labels, which the user can still edit before saving.
- A pure, unit-tested helper (e.g. applyTemplate) that resolves a template into the pre-filled issue fields and interpolates simple placeholders; tests for unknown template ids and placeholder handling.
- Templates are additive metadata only — no change to issue storage or board behavior.

Acceptance: when creating an issue, the operator can pick a template that pre-fills title/body/priority/labels (still editable), and unknown/empty templates fall back to a blank issue.

---

## Spec

## Spec: Reusable issue templates for common work types

### Goal
Allow operators to create a new board issue from a reusable template that pre-fills title, description/body, priority, and optional labels — still editable before saving. Templates are additive metadata only; they do not change issue storage or board behavior.

### Scope (in)
- A template definition source with default templates (Feature, Bug, Chore, Spec/Architect task).
- A template picker in the create-issue UI that pre-fills editable fields.
- A pure, unit-tested `applyTemplate` helper (title pattern, body skeleton with placeholders, default priority, optional labels).
- Tests for unknown template ids and placeholder handling.

### Out of scope (explicitly NOT included)
- No change to issue storage schema or board behavior.
- No due-date tracking, dependency tracking, bulk multi-select, or threaded comments (all previously rejected).

### 1. Template definition source
- Add `issue_templates.json` (server-side data file) with at least these default templates:
  - `feature` — title pattern e.g. `"Feature: {summary}"`, body skeleton with placeholders, default priority `medium`, labels `["feature"]`.
  - `bug` — title `"Bug: {summary}"`, body with reproduction/expected/actual sections, default priority `high`, labels `["bug"]`.
  - `chore` — title `"Chore: {summary}"`, default priority `low`, labels `["chore"]`.
  - `spec` — title `"Spec: {summary}"`, body skeleton for an architect/spec task, default priority `low`, labels `["architect-feature"]`.
- Each template has: `id`, `name`, `titlePattern` (may contain `{summary}` placeholder), `body` (markdown skeleton with placeholders), `defaultPriority` (low/medium/high/urgent), `labels` (array of strings, optional).

### 2. Pure helper `applyTemplate`
- Pure function `applyTemplate(template, input)` where `input` is `{ summary, ... }`.
- Returns `{ title, description, priority, labels }` pre-filled fields.
- Interpolates placeholders in the title pattern and body (at minimum `{summary}`; a generic `{name}`-style interpolation for any `{key}` found in the input is acceptable).
- Behavior for edge cases (must be unit tested):
  - Unknown template id → returns null (or throws) so the caller falls back to a blank issue.
  - Empty/missing `summary` → returns the title pattern with placeholder removed/blank, not a crash.
  - Unmatched placeholder (a `{foo}` with no input key) → left as-is or replaced with empty string, never throws.
- No I/O, no framework imports — purely unit-testable.

### 3. Template picker in create-issue UI
- When creating a new issue, the create form offers a template dropdown/selector.
- Choosing a template pre-fills the title, description, priority, and labels fields via `applyTemplate`.
- All pre-filled fields remain editable before save; saving stores them as normal issue fields (no new storage).
- If no template is chosen, or the chosen template is unknown/empty, the form starts blank (existing behavior preserved).

### Acceptance criteria
1. An operator creating an issue can pick a template (Feature/Bug/Chore/Spec) and the title/body/priority/labels are pre-filled and editable.
2. Picking an unknown or empty template falls back to a blank issue (no crash, no partial pre-fill).
3. `applyTemplate` is pure and covered by unit tests for: known template interpolation, unknown template id, and empty/missing placeholder handling.
4. Existing issue creation, storage, and board behavior are unchanged (additive only).

### Notes for implementer
- Keep the default templates data-driven so new ones can be added without code changes.
- Wire the picker into the existing create-issue flow; do not alter existing board lanes/search/filters/export/delete behavior.
- Ensure tests live with the helper (colocated or in the test suite) and run in CI.

