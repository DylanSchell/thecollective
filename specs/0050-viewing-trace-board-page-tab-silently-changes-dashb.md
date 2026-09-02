# Feature request: When viewing a trace from the "board" page, the tab "silently" changes to "dashb

> **Board spec archive — source ticket:** The Collective board issue **#101** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#218** · created 2026-08-21.

## Original request

## Feature request
**Submitted via:** public feature-request form

When viewing a trace from the "board" page, the tab "silently" changes to "dashboard", this is unexpected, and after viewing a trace, it means I have to navigate back to the "board" page.

---

## Spec

## Context

The Collective web UI has a primary navigation tab bar with entries such as **Board** and **Dashboard**. From the **Board** page a user can open a trace (a run/log view). Bug: opening a trace from the Board silently switches the active tab to **Dashboard**, so after finishing the trace the user lands on the Dashboard and has to navigate back to the Board.

Root cause to confirm during implementation: opening a trace changes the active route/tab state (e.g. a route like `/traces/:id` is treated as belonging to the Dashboard tab, or the trace view lives under the Dashboard route). The active-tab highlight and the resulting redirect after the trace should remain on Board.

## Acceptance criteria

1. From the **Board** page, opening a trace does **not** change the active tab highlight — **Board** remains selected.
2. After viewing/leaving the trace, the user returns to the **Board** page (not the Dashboard), preserving their previous Board location/state where feasible.
3. The Dashboard tab still works as before when explicitly selected by the user — no regression to normal tab navigation.
4. No unrelated behavior changes: existing trace rendering, the Dashboard page, and other tabs function as they did before.

## Implementation notes

- Identify where the trace route/view is registered and how it derives its parent tab. Make the trace view belong to (and return to) the Board tab rather than Dashboard.
- Update any hard-coded tab mapping / route table so `/traces/...` (or equivalent) resolves to the Board tab.
- Keep the change minimal and localized to tab/route selection; add or update a test if the repo has a frontend test harness, asserting that opening a trace keeps the active tab on Board and returns to Board afterwards.

## Definition of done

- Behavior in acceptance criteria 1–3 verified manually and/or by tests.
- No regressions in tab navigation (criterion 4).
- CI green; PR opened against the repo for review.

