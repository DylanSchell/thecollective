# Feature request: The done column seems to have infinite growth. since these items are done, it on

> **Board spec archive — source ticket:** The Collective board issue **#157** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#233** · created 2026-08-24.

## Original request

## Feature request
**Submitted via:** public feature-request form

The done column seems to have infinite growth. since these items are done, it only makes sense to return a limited number of them. limit the number displayed to be at most the 10 most recently completed items.

---

## Spec

# Spec: Board — limit the "done" column to the 10 most recently completed items

## Problem
Reported via the public feature-request form (issue #157). The **done** column on the board grows without bound — every completed item is retained and rendered forever. Since these items are done, it only makes sense to return/render a **limited** number of them. The requester asks to limit the done column to **at most the 10 most recently completed items**.

## Context
The Collective platform (`dylan/thecollective`, apps/api + apps/web). The Board view (`apps/web/src/.../Board`) renders issues grouped by status lane (todo / in_progress / review / deploy / done). The board payload comes from the issues/board API (`/api/board` in `apps/api/src/app.ts:367-371`, which calls `issues.listBoard(...)` from `packages/issues/src/index.ts`), and the web UI consumes it via `apps/web/src/api.ts board()` -> `apps/web/src/Board.tsx` (which has a hardcoded "done" lane and renders `board.columns`).

Two related changes already landed:
- **Issue #92** — the done lane is now ordered **newest-first** (most recently completed at the top).
- **Issue #99** — the agent `list_board` MCP tool excludes done by default (`include_done` param). This issue is about the **web board** done column, which must still show done items but only the 10 most recent.

This is a **presentation/limiting** change to the done column. No change to how work is tracked, stored, or how other lanes behave. Done items must NOT be deleted from the store — only the number **returned/rendered** is capped.

## Scope (apps/api on `dylan/thecollective`; may be done in apps/web)

1. **Locate where the done lane is built.** Confirm the current mechanism: the board payload comes from the shared `listBoard`/issues query (`packages/issues/src/index.ts`), which the `/api/board` handler calls with `includeDone: true` (so the web board keeps its done lane). The done lane is already sorted newest-first (per #92).

2. **Cap the done lane at 10 most-recent items.** Make the done column return/display **at most the 10 most recently completed** items:
   - **Prefer the server-side fix**: in the issues/board query, when building the done lane, keep only the 10 most recent done items (the top 10 of the newest-first ordering — i.e. by completion/`updated_at` recency, consistent with #92's ordering). Other lanes (todo / in_progress / review / deploy) are **unbounded and unchanged**.
   - Apply the cap at the **source** (the shared list/board query) so it is enforced consistently, not as a fragile client-side slice. If the board payload is a single ordered list per lane from the API, limit the done lane to 10 newest-first at the query.
   - "Most recent" is when the item was completed / moved into done (its completion `updated_at`), matching #92's recency interpretation — NOT its creation time.
   - If a server-side cap in the shared query would affect the agent `list_board` tool (which already excludes done by default), ensure the cap only applies to the done lane as returned to the web board; the agent tool's `include_done: true` path should also respect the 10-item cap (consistent behavior) — but do not regress the #99 default-exclusion behavior.

3. **Do not change** the in-lane reorder feature, drag/reorder, status-transition rules, the other lanes' ordering/limits, the deploy lane, releases, or agent tooling/roles. This is purely capping the done column's returned/rendered size.

## Acceptance criteria
- The board's **done** column shows **at most the 10 most recently completed** items (newest-first, per #92). With more than 10 done items, exactly the 10 most recent are shown; with 10 or fewer, all are shown.
- Done items older than the 10 most recent are **not rendered on the board** but are **not deleted** from the store (they still exist; they are just not returned in the done lane).
- All other lanes (todo / in_progress / review / deploy) are unchanged and still show their full set.
- The board still loads and renders correctly; done-lane ordering remains newest-first and the lane scrolls normally.
- The agent `list_board` tool still excludes done by default (no regression of #99); its explicit `include_done: true` path returns at most the 10 most recent done items.
- `pnpm --filter api build` / typecheck and `pnpm --filter web build` / typecheck pass; existing test suite stays green (add a test: with >10 done items the board returns exactly 10 newest-first; with ≤10 it returns all; older done items are excluded from the response but not deleted).
- PR opened on `dylan/thecollective` and moved to review.

## Out of scope
- Deleting/archiving old done items, or changing how done items are stored/retained.
- Pagination or "load more" for the done column (explicitly out of scope — the request is a hard cap of 10).
- Changing the newest-first ordering of the done lane (#92 already does this).
- Changing any other lane's behavior, status transitions, the deploy lane, or agent tooling/roles.

