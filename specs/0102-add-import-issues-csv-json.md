# The Collective: add import issues from CSV/JSON

> **Board spec archive — source ticket:** The Collective board issue **#367** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#282** · created 2026-09-02.

## Original request

**Feature suggestion (architect) for The Collective.**

The board can export issues to CSV and JSON, but there is no way to bring them back in — so a backup or a spreadsheet of tasks cannot be loaded into the board. Add a guarded import that reads a previously-exported (or spreadsheet-shaped) CSV/JSON file and creates issues.

What already exists and is NOT being duplicated: board/issues export to CSV and JSON, board lanes/search/filters/keyboard shortcuts, soft-delete + Deleted view, color-coded labels + board filter, reusable issue templates, recurring scheduled issues, cross-project global search, saved named board views, team analytics, agent-health dashboard, activity feed + per-project changelog, releases, command palette, and the pinned top nav. Export writes issues out; this adds the *reverse import* path. It deliberately does NOT propose the previously-rejected per-column WIP limits, duplicate/clone, dark mode, due-date tracking, dependency-graph tracking, bulk multi-select, or threaded-comments ideas.

Scope:
- A "Import issues" action (board toolbar / issue view) that accepts a CSV or JSON file whose shape matches the existing export (id, title, status/lane, priority, assignee, labels, timestamps, and description where present), with a clear per-column mapping and a preview of what will be created.
- A pure, dependency-free parser/validator (e.g. `parseImport`) that handles the exported CSV header and JSON snapshot, validates/normalizes each row (title required; priority/lane/assignee/labels validated against the known sets), reports per-row errors without aborting the batch, and maps imported issues to a target project and lane. Unit-tested independently of the UI.
- Guarded creation: a confirmation dialog summarizes the count and any skipped/invalid rows before creating; each issue is created via the existing create-issue path so templates/soft-delete/activity-feed semantics are unchanged. Imported issues do NOT carry over the source id, timestamps, or linked PR/release (fresh issues).
- A `POST /api/issues/import` endpoint (or a batched create) that accepts the parsed payload and reports a per-issue result; graceful handling of empty/invalid files.
- Additive: export, board, templates, and issue flows are unchanged; nothing is mutated until the operator confirms.

Tests for the parser: valid CSV/JSON round-trip with the export shape, missing-title/invalid-priority row rejection, per-row error reporting, empty file, and field normalization.

Acceptance: the operator can import a CSV/JSON file (matching the export shape or a spreadsheet with title/priority/lane columns) into a chosen project, see a preview and per-row validation, and create the issues with confirmation — without affecting the existing export or any board behavior.

---

## Spec

# Import issues from CSV/JSON

## Goal
Add a guarded, additive import path so issues exported to CSV/JSON (or a spreadsheet-shaped file) can be loaded back into the board. Nothing is mutated until the operator confirms. Export, board, templates, and issue flows are unchanged.

## Context / existing patterns to reuse
- Export already writes CSV/JSON (board/issues export, #249). The import MUST accept that exact export shape as its primary format.
- Label catalog lives in `@collective/issues/src/labels.ts` (stable key -> name + color, `packages/issues/src/labels.ts`). Import validates labels against this catalog.
- Issue creation goes through the existing create-issue path so template/soft-delete/activity-feed semantics are unchanged.
- Known status/lane values and priority set (low/medium/high/urgent) are already defined in the issues package.

## 1. Pure parser/validator module — `parseImport`
Add a dependency-free, pure module (e.g. `packages/issues/src/import.ts`, exported from `@collective/issues`) with a single entry function:

`parseImport(raw: string, format: 'csv' | 'json'): ImportParseResult`

- **CSV**: parse the header row and map each column. Recognize at minimum: `id`, `title`, `status`/`lane`, `priority`, `assignee`, `labels`, `description`, plus timestamps (`created_at`/`updated_at`). Column names are matched case-insensitively; a `status` or `lane` column maps to the board lane, `priority` to the priority set. Missing optional columns are tolerated; a missing `title` column is a hard error.
- **JSON**: accept a JSON array of objects (the export snapshot shape) OR a single object wrapping an `issues` array. Each item uses the same field names.
- **Validation & normalization** per row (never abort the batch):
  - `title` required (non-empty after trim) — row with no title is an error.
  - `priority` validated against the known set; unknown/blank maps to default `medium`.
  - `status`/`lane` validated against the known lane set; unknown maps to the default lane (`todo`/backlog).
  - `labels` parsed (comma- or semicolon-separated in CSV; array in JSON), each sanitized against the label catalog — unknown label keys are dropped, not rejected.
  - `assignee` kept as a name string; it is resolved to a user at creation time (unknown assignee => left unassigned).
  - `id`, timestamps, and any `pr`/`release` links are IGNORED on import — imported issues are fresh (new ids, now timestamps, no linked PR/release).
- **Per-row error reporting**: return `{ issues: NormalizedIssue[], errors: RowError[] }` where `RowError` has the source row index and a message. Invalid rows are skipped, not fatal; the parser must report them without throwing.
- **Empty/invalid file**: an empty string, empty row set, or malformed file returns an empty `issues` array with a single descriptive error (e.g. "no valid rows found"), not an unhandled exception.

## 2. Import endpoint
`POST /api/issues/import` accepting `{ projectId, format, raw }` (or the parsed payload). Behavior:
- Runs `parseImport` server-side (single source of truth — the client preview calls the same parser).
- Creates each valid issue via the existing create-issue path (same normalization: templates/soft-delete/activity-feed).
- Returns a per-issue result: `{ created: [{ title, status }], errors: [{ index, message }] }` with a summary count. No partial mutation on a hard error that precedes validation; validation errors are reported per-row.
- Graceful handling of empty/invalid files: `400` with a descriptive message.

## 3. UI flow
- Add an "Import issues" action to the board toolbar (and/or issue view) that opens a modal.
- Modal steps: (1) choose file (`.csv`/`.json`) and target project + lane; (2) **preview** — run the shared parser and render a table of recognized rows with per-row validation (valid rows and any skipped/invalid rows with their error), plus a summary count; (3) **confirm** — a confirmation dialog summarizing the total to create and the skipped/invalid rows, then POST to the import endpoint.
- Imported issues are created as fresh issues in the target project/lane (default lane for rows without a mapped status).
- Nothing is written until the operator confirms. Cancel/Esc discards the parsed preview.
- Additive only: no change to export, board, templates, or existing issue flows.

## 4. Tests
Parser unit tests (pure, no UI):
- CSV round-trip with the export shape (header + rows) produces normalized issues.
- JSON round-trip (array and `{ issues: [...] }` wrapper).
- Missing-title row rejection (reported, batch continues).
- Invalid/unknown priority normalized to default (or rejected per spec) — assert per-row error.
- Per-row error reporting with correct row indices.
- Empty file and malformed file return a descriptive error without throwing.
- Label sanitization against the catalog (unknown keys dropped).
- Field normalization (trim title, default lane/priority).
- id/timestamp/PR/release fields are dropped from the normalized output.

API integration test: POST `/api/issues/import` creates issues via the existing path and returns per-issue results; invalid payload returns `400`.

## Acceptance
The operator can import a CSV/JSON file (matching the export shape, or a spreadsheet with title/priority/lane columns) into a chosen project/lane, see a preview with per-row validation and skipped-row errors, and create the issues only after explicit confirmation — without affecting the existing export or any board behavior. Imported issues are fresh (no carried-over id/timestamps/linked PR/release).

