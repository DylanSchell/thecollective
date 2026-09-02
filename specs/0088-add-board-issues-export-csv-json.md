# Add board/issues export to CSV and JSON

> **Board spec archive — source ticket:** The Collective board issue **#249** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#268** · created 2026-08-30.

## Original request

Let the operator export the board (or a filtered issue set) to CSV and JSON, so issues can be shared, archived, or analyzed outside the Collective.

What already exists and is NOT being duplicated: board live-refresh + free-text search / status-lane / priority / assignee / label filters, per-project changelog generation (from merged PRs), activity feed, delete-issue with guards/soft-delete, and keyboard shortcuts. There is currently no bulk export of the board/issues as data files.

Scope:
- Export buttons on the board (and per-project board) that serialize the currently-filtered issue set to CSV and to JSON, preserving the live board payload's fields (id, title, status, priority, assignee, labels, project, timestamps, spec).
- CSV built from the same source as the JSON export; both honor active filters so "export what I'm seeing" is the behavior (a clear/full board export is the default when no filters are applied).
- A pure, dependency-free serializer (issuesToCsv / issuesToJson) that is unit-tested (escaping, header row, empty set).
- Downloads happen client-side (Blob) from the already-loaded board payload, so no new server contract is required.

Acceptance: from the board, a user can download the currently-filtered issues as a CSV and as a JSON file with all the expected fields.

---

## Spec

## Goal

Let the operator export the currently-filtered board/issues to CSV and JSON, as client-side file downloads, so issues can be shared, archived, or analyzed outside the Collective.

## Context / non-goals

Existing board features (NOT to be duplicated): live-refresh, free-text search + status-lane/priority/assignee/label filters, per-project changelog, activity feed, delete-issue with guards/soft-delete, keyboard shortcuts. There is currently no bulk export of the board as data files.

The board already loads the full live board payload client-side (the same payload used for search/filters). This export must serialize that already-loaded payload — NO new server/API contract is added.

## Requirements

### 1. Pure, dependency-free serializers

Create a pure module (e.g. `packages/board/export.ts`, mirroring existing pure-builder conventions in the repo) exposing two functions:

- `issuesToCsv(issues: BoardIssue[]): string` — serialize the filtered issue set to CSV.
- `issuesToJson(issues: BoardIssue[]): string` — serialize the same set to pretty-printed JSON (JSON.stringify with 2-space indent).

Both MUST operate on the same BoardIssue shape used by the live board payload. Preserve these fields per row/object: `id`, `title`, `status`, `priority`, `assignee`, `labels`, `project`, `created_at`, `updated_at`, `spec` (omit/blank when not present). No server calls, no framework imports — pure functions.

CSV specifics:
- Header row: `id,title,status,priority,assignee,labels,project,created_at,updated_at,spec`.
- Field order matches the header exactly.
- Correct CSV escaping: fields containing `,`, `"`, or newline are wrapped in double quotes, and embedded `"` is doubled (`""`). `null`/`undefined` serialize as empty. `labels` joins with `;`.
- Trailing newline after the last row (or at least a well-formed final row).
- Empty input produces the header row only (a valid CSV with just the header).

### 2. Export buttons on the board

On the board view (and per-project board), add two export actions (e.g. "Export CSV" / "Export JSON", or a single Export menu) that serialize the CURRENTLY-FILTERED issue set — i.e. exactly the rows the user is seeing after applying search/lane/priority/assignee/label filters. "Export what I'm seeing" is the behavior; with no filters active this is the full board.

Downloads happen client-side via Blob:
- CSV: `new Blob([csv], { type: 'text/csv' })`.
- JSON: `new Blob([json], { type: 'application/json' })`.
- Trigger download via an anchor with `URL.createObjectURL` and a descriptive filename (e.g. `board-<timestamp>.csv` / `board-<timestamp>.json`); revoke the object URL after download.

The export must re-use the same filtered issue array the board renders (single source of truth), so the export always matches what is on screen.

### 3. Unit tests

Add unit tests for `issuesToCsv` / `issuesToJson` covering at least:
- Header row present and field order correct.
- CSV escaping: a field with a comma, a field with a double-quote, a field with a newline, a field that is `null`/undefined → empty.
- `labels` join behavior.
- Empty input → header-only CSV / `[]` JSON.
- JSON output round-trips to the same objects (parse it back and compare a sample row).

## Acceptance criteria

- From the board, a user can download the currently-filtered issues as a CSV and as a JSON file.
- Both files contain all expected fields for the rows shown on screen (filters honored).
- Serializers are pure and unit-tested; tests pass.
- No new server/API contract is introduced (client-side Blob only).

## Definition of done

- Pure serializer module + UI export buttons + download glue.
- Tests green (CI passes).
- PR references this issue.

