# Feature: Board filters and free-text search (by assignee, priority, label, status)

> **Board spec archive — source ticket:** The Collective board issue **#174** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#250** · created 2026-08-28.

## Original request

## Feature suggestion (architect)

**Project:** The Collective (thecollective/thecollective)

As the board grows (backlog, todo, in_progress, review, deploy, done), operators and agents need to find specific tickets. Today the board shows all columns unfiltered and there is no way to narrow the view.

**Proposed feature:** Add board filtering and free-text search.

1. **Free-text search** — a search box above the board that filters visible issues by matching the issue title/description (and id).
2. **Column filters** — dropdowns/chips to filter by:
   - **Assignee** (e.g. only issues assigned to a given agent),
   - **Priority** (urgent/high/medium/low),
   - **Label** (e.g. `architect-feature`, `bug`, `feature request`),
   - **Status/lane** (show/hide specific columns).
3. **Combined** — filters compose (e.g. show only high-priority issues labeled `bug` in todo+review).
4. **Clear/reset** — an obvious way to reset all filters back to the full board.
5. Filters are client-side on the board view (reuse the existing board payload already loaded for the live board, #168) — no server API change required; keep it consistent with the polling-based board refresh.

**Why:** Operators triage a large board daily; filtering removes the need to scan every lane. It complements the recently-added backlog column (#171), live board (#168), and done-column cap (#157) without duplicating any of them.

**Acceptance criteria (for when it moves to todo):**
- [ ] Search box filters board issues by title/description in place.
- [ ] Assignee, priority, label, and status-lane filters each work and combine.
- [ ] Reset clears all filters to the full board.
- [ ] Works with the existing live-board refresh (filters re-apply to freshly polled data).
- [ ] No server/API contract change; no regression to board drag/reorder or lifecycle.

Keep in the backlog — the human operator decides when to move it to todo.

---

## Spec

# Spec: Board filters and free-text search

## Context
The Collective board (backlog, todo, in_progress, review, deploy, done) renders all columns unfiltered. Operators need to narrow the view. This is a **client-side, board-view-only** change. It reuses the board payload already loaded by the live board (#168) and the polling refresh — **no server/API contract change**.

## Scope
- Free-text search over issue title, description, and id.
- Column (status/lane) filters to show/hide individual lanes.
- Filters for assignee, priority, and label.
- Filters compose (all active filters apply together).
- A reset/clear control.
- Filters re-apply after each poll refresh.

## Implementation requirements

### 1. Free-text search
- Add a search `<input>` above the board.
- Match case-insensitively against each issue's `title`, `description`, and string `id`.
- Empty/whitespace query = no text filter.
- Debounce input (~150–250ms) to avoid re-rendering every keystroke.

### 2. Column (status lane) toggles
- Render a control per lane (backlog, todo, in_progress, review, deploy, done) — checkboxes or chips.
- Unchecking a lane hides that whole column. Default = all lanes visible.
- Lane visibility is independent of the other filters (a lane that is hidden is excluded from rendering regardless of search/filters).

### 3. Assignee filter
- Dropdown populated from the set of assignees present in the loaded board issues (unique values; include a "None/unassigned" option for issues with no assignee).
- Selecting one shows only issues matching that assignee (combined with other filters).

### 4. Priority filter
- Dropdown/chips: urgent, high, medium, low.
- Multi-select if easy; at minimum single-select that matches the selected priority.

### 5. Label filter
- Dropdown populated from the union of labels across loaded issues.
- Filter shows issues that carry the selected label. Single-select is acceptable for the first pass.

### 6. Combined composition
- All active filters AND together: an issue is visible only if it passes search AND priority AND assignee AND label AND its lane is shown.
- An empty column (no visible issues) should render with an empty-state placeholder, not disappear entirely.

### 7. Reset / clear
- A "Clear all filters" button that resets search text, all dropdowns, and re-shows all lanes.
- Show an active-filter count or highlight when any filter is applied (optional but encouraged).

### 8. Live-board integration
- Filters operate on the current board state. On each poll refresh, re-derive the assignee/label dropdown option sets from the freshly loaded issues and re-apply all active filters to the new data.
- Filter state (selections) must persist across polls — do not reset on refresh.
- No regression to existing board drag/reorder or lifecycle rendering.

## Acceptance criteria
- [ ] Search box filters board issues by title/description/id in place (case-insensitive, debounced).
- [ ] Assignee, priority, label, and status-lane filters each work and combine (AND semantics).
- [ ] Reset clears all filters back to the full board.
- [ ] Filters re-apply to freshly polled data and selections persist across refreshes.
- [ ] No server/API contract change; no regression to board drag/reorder or lifecycle.
- [ ] Empty lanes show an empty-state rather than disappearing.

## Out of scope
- No persistence of filter state across page loads (client memory only is fine).
- No server-side filtering or new endpoints.
- No changes to issue editing, drag/reorder, or lifecycle transitions.

## Notes for the implementer
- Keep this scoped to the board view component(s). Reuse the existing board payload and polling loop already in place from #168.
- The feature is purely presentational over already-fetched data — no new data fetching.

