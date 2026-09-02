# Add cross-project global search across issues, projects, releases, and PRs

> **Board spec archive — source ticket:** The Collective board issue **#278** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#270** · created 2026-08-30.

## Original request

Feature suggestion for The Collective.

Goal: a single search box that finds anything across every project, not just within one project's board. The board already has per-project free-text search and lane filters, and issues/releases/PRs are exported, but there is no way to search across all projects at once from the top nav.

Proposed behavior:
- Global search box in the shared top nav (openable with the "/" keyboard shortcut). Typing searches across all projects for matching issues (id/title/description), projects, releases, and PRs, returning grouped results.
- Each result links to its canonical location (board card, release detail, PR page) and shows its project label.
- New read-only API endpoint, e.g. GET /api/search?q=... that returns a deterministic, grouped result payload. Pure, unit-tested query-builder/result-normalizer so ranking is deterministic (exact title match > id match > partial/description match).
- Keyboard "/" focuses the box; Esc clears and returns focus; results degrade gracefully on an empty query or no matches.
- Scope-limited to the open lanes/known entities (no deleted issues), consistent with existing board search semantics.

Non-goals / explicit avoids:
- Not bulk multi-select operations, not issue dependencies, not due-date tracking, not threaded comments — all previously rejected; do not reintroduce.
- Does not replace the per-project board search; this is a complementary cross-project layer.

Acceptance criteria:
- GET /api/search?q= returns grouped results across issues/projects/releases/PRs with deterministic ordering.
- Top-nav search box + "/" shortcut wired to the endpoint; Esc clears.
- Unit tests for the ranking/normalization helper and empty-query handling.

---

## Spec

# Spec: Cross-project global search (issues, projects, releases, PRs)

## Overview
Add a single search box in the shared top nav that searches across **every** project's issues, projects, releases, and PRs, returning grouped, deterministically-ranked results. This is a complementary cross-project layer — it does **not** replace the existing per-project board search.

## Context / existing
- The board already has per-project free-text search + lane filters (unchanged).
- Issues/releases/PRs are already exported to CSV/JSON.
- There is currently no way to search across all projects at once.
- Do **not** implement (previously rejected): bulk multi-select operations, issue dependencies, due-date tracking, threaded comments.
- Scope is limited to open lanes / known entities; deleted issues are excluded (consistent with existing board search semantics).

## Server

### New endpoint
`GET /api/search?q=<query>`

Response shape (grouped, deterministic):
```
{
  "query": "…",
  "groups": [
    { "type": "issue",   "results": [ … ] },
    { "type": "project", "results": [ … ] },
    { "type": "release", "results": [ … ] },
    { "type": "pr",      "results": [ … ] }
  ]
}
```

Result shapes (each includes `url` pointing to the canonical location and, where applicable, a `projectName` label):
- issue: `{ id, title, status, priority, projectId, projectName, url }`
- project: `{ id, name, description, url }`
- release: `{ id, name, status, projectName, url }`
- pr: `{ id, title, state, repo, url }`

Behavior:
- Empty / whitespace / absent `q` → HTTP 200 with empty `groups` (graceful degradation, no error).
- No matches → 200 with empty `groups` (client shows an empty state).
- Exclude deleted issues; only consider open lanes (backlog/todo/in_progress/review) for issues and non-deleted projects/releases/PRs.

### Pure query-builder / ranker (unit-tested, e.g. `server/search.js`)
- `normalizeQuery(q)` → trimmed, lowercased token list; whitespace collapsed.
- `rankResults(query, entities)` → deterministic scoring per entity:
  1. exact title/name match > 2. id match > 3. partial/substring match on title/description/name.
  - Matching is case-insensitive on id/title/description/name.
  - Ties broken by ascending entity `id` for fully deterministic output.
- Entities that don't match are dropped from their group.

### Data sources
- Issues: iterate projects' open-lane issues, exclude deleted.
- Projects: project store (non-deleted).
- Releases: release store (non-deleted).
- PRs: PR store keyed by repo (non-deleted).

## Client

### Top-nav search box
- Input in the shared top nav, openable with the `/` keyboard shortcut (focuses the box).
- Typing (debounced ~200 ms) calls `GET /api/search?q=`.
- Results render as a grouped dropdown below the box; each result shows its project label and links to its canonical location (board card, release detail, PR page).
- Empty query or no matches → empty-state message ("No matches").
- Click-outside closes the dropdown.

### Keyboard
- `/` focuses the search box (and is suppressed so it is not typed into the box).
- `Esc` clears the query, blurs the box, and restores prior focus.

## Tests (unit)
- `normalizeQuery`: empty, whitespace-only, mixed case.
- `rankResults`: exact-title > id > partial/description ordering; deterministic tie-break; no-match returns nothing.
- Endpoint: empty `q` → empty groups; a query returns grouped results across all four entity types; deleted issues excluded.
- No regressions to existing per-project board search and existing board/issue keyboard-shortcut tests.

## Acceptance criteria
1. `GET /api/search?q=` returns grouped results across issues/projects/releases/PRs with deterministic ordering.
2. Top-nav search box + `/` shortcut wired to the endpoint; `Esc` clears and returns focus.
3. Unit tests cover the ranking/normalization helper and empty-query handling.
4. Existing per-project board search still works (complementary, no regression).

