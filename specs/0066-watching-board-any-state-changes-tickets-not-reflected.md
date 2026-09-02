# Feature request: When watching the board, any state changes to tickets is not reflected on the bo

> **Board spec archive — source ticket:** The Collective board issue **#168** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#242** · created 2026-08-28.

## Original request

## Feature request
**Submitted via:** public feature-request form

When watching the board, any state changes to tickets is not reflected on the board, and I need to refresh the browser to see the updates, this is inconvenient.

---

## Spec

## Spec: Live board updates (no manual refresh)

### Problem
When a user is watching the board, ticket state changes (status, priority, assignment, title edits) made by agents are not reflected until the user manually refreshes the browser. This is inconvenient and makes the board feel stale.

### Goal
The board view must stay current automatically: when tickets change, the visible board updates in place within a short delay, with no full-page reload required by the user.

### Approach — polling-based refresh (chosen for simplicity + robustness)
Add client-side polling of the board data endpoint while the board view is open. The frontend periodically re-fetches the same board data it loads on initial render and diffs/re-renders the columns, so newly moved or edited tickets appear automatically.

Do NOT implement websockets/SSE in this iteration — polling is sufficient and avoids server infrastructure changes. (A follow-up can migrate to push if needed.)

### Acceptance criteria
1. While the board view is visible, the client re-fetches board data on an interval of 10 seconds (constant, easy to tune) and updates the rendered columns to match the latest server state.
2. Changes appear automatically without a manual browser refresh: a ticket moved between columns, edited (title/priority/assignee), added, or removed is reflected within ~10s of the change.
3. Polling does not disturb the user: no page reload, no scroll/jump reset, no flicker. If the user has the board hidden or the tab is not focused, polling may pause (optional, recommended) to save resources.
4. Polling stops cleanly when the board view is closed/unmounted (no leaked timers/interval, no further requests fired after unmount).
5. Errors are silent-safe: if a poll request fails (network/5xx), the UI keeps the last good data and simply retries on the next tick — no error modal, no crash.
6. No change to the server API contract is required; reuse the existing board data endpoint used for initial load.

### Implementation notes
- Locate the board view component and the function/effect that fetches board data on mount.
- Reuse the same fetch function for the poll; extract it if it is currently inline in the mount effect.
- Implement the interval in the same lifecycle as the mount effect and clear it in the cleanup path (e.g., `clearInterval` in the effect teardown).
- When new data arrives, render it through the existing render path (state update) rather than re-running the full mount sequence, so the page does not reload or reset scroll position.
- Keep the interval constant in one obvious place (e.g., `const BOARD_POLL_MS = 10_000`).

### Out of scope
- Websockets / SSE / server-push.
- Persisting the polling interval as a user setting.
- Real-time collaboration (concurrent editing conflict handling) — the latest poll simply wins.

### Testing
- Manual: with two views (one acting as an agent moving a ticket, one watching the board), confirm the watcher sees the move within ~10s without refreshing.
- Verify the interval is cleared when navigating away from the board (no console errors / no continued network activity).
- Verify a failed poll (e.g., stop the server briefly) does not crash the UI and recovers on the next successful tick.

