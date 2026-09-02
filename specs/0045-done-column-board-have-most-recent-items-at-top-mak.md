# Feature request: The done column on the board should have the most recent items at the top to mak

> **Board spec archive — source ticket:** The Collective board issue **#92** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#190** · created 2026-08-20.

## Original request

## Feature request
**Submitted via:** public feature-request form

The done column on the board should have the most recent items at the top to make them clearly visible without scrolling

---

## Spec

## Spec: Board — "done" column should show the most recent items at the top

### Problem
Reported via the public feature-request form (issue #92). On the board, the **done** column is ordered such that the most recently completed items are NOT at the top — so a user has to scroll to find the latest finished work. The requester asks that the done column have the **most recent items at the top** to make them clearly visible without scrolling.

### Context
The Collective platform (`dylan/thecollective`, apps/api + apps/web). The Board view (`apps/web/src/.../Board`) renders issues grouped by status lane (todo / in_progress / review / deploy / done). Lane ordering is position-based: the in-lane reorder feature (PR #79) added an `issues.position` column and `listIssues` orders by `position ASC then updated_at DESC`. When an issue moves into a lane it lands at the **end** of that lane (`createIssue`/status-changes append at the tail). So in the done lane, the newest item is at the bottom and older completed items sit at the top — the opposite of what the requester wants for "most recent at the top".

This is a **presentation/ordering** change to the done lane. No change to how work is tracked, reordered, or how other lanes behave.

### Scope (apps/api on `dylan/thecollective`; may be done in apps/web)
1. **Locate how the done lane is ordered.** Confirm the current mechanism: the board payload comes from the issues API (`listIssues` / the board endpoint), which orders by `position ASC then updated_at DESC`. In the done lane, issues arrive at the tail, so newest land at the bottom.
2. **Order the done lane newest-first.** Make the most recently completed (done) items appear at the **top** of the done column:
   - Prefer the cleanest server-side fix: the done lane should sort by recency descending (e.g. `updated_at DESC` — or a dedicated "completed at" recency — so the most recent done item is first). Keep the existing position ordering for the other lanes (todo / in_progress / review / deploy) unchanged — only the done lane changes to newest-at-top.
   - If the board payload is a single ordered list per lane from the API, apply the newest-first ordering for the done lane at the source (the list/board query), not as a fragile client-side sort. If the API already returns per-lane lists, sort the done lane descending by recency server-side.
   - "Most recent" should be interpreted as when the item was completed / moved into done (its `updated_at`/completion time), not its creation time.
3. **Do not change** the in-lane reorder feature for the other lanes, the drag/reorder behavior, status-transition rules, the deploy lane, or agent tooling/roles. This is purely the ordering of the done column.

### Acceptance criteria
- In the **done** column, the most recently completed items appear at the **top**, so a user can see the latest finished work without scrolling.
- Older done items fall below the newer ones (newest-first ordering) in the done lane.
- All other lanes (todo / in_progress / review / deploy) keep their existing ordering (position-based) — unchanged.
- The board still loads and renders correctly; the done lane scrolls normally and nothing breaks drag/reorder in the other lanes.
- `pnpm --filter api build` / typecheck and `pnpm --filter web build` / typecheck pass; existing test suite stays green (add a test: the done lane is ordered newest-first while other lanes keep position ordering).
- PR opened on `dylan/thecollective` and moved to review.

### Out of scope
- Changing in-lane reorder behavior, the position-based ordering of other lanes, or the drag/reorder UI.
- Changing status-transition rules, the deploy lane, or how work is tracked.
- Adding pagination, filtering, or a "recently completed" widget to the board.
- Changes to agent tooling or roles.

