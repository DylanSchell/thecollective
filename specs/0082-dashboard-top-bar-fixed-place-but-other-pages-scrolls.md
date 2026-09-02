# Feature request: on the dashboard the top bar is fixed in place, but on other pages it scrolls aw

> **Board spec archive — source ticket:** The Collective board issue **#219** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#260** · created 2026-08-29.

## Original request

## Feature request
**Submitted via:** public feature-request form

on the dashboard the top bar is fixed in place, but on other pages it scrolls away. I think it should have a fixed in place location on all tabs/pages where it's visible.

---

## Spec

## Goal
Make the top navigation bar (the app's header / top bar) visually fixed in place — always pinned to the top of the viewport and visible while scrolling — on **every** page/tab where it is shown, matching the behavior it currently has on the dashboard.

## Context
On the dashboard the top bar uses a fixed/sticky layout so it stays at the top of the screen during scroll. On other pages (e.g. board views, project detail, settings) the top bar is in normal document flow and scrolls away out of view. This is an inconsistency.

## Acceptance criteria
1. On every page/tab where the top bar is rendered, it remains pinned to the top of the viewport when the user scrolls down (position fixed or sticky with the appropriate top/z-index), identical to the dashboard behavior.
2. No content is permanently hidden underneath the bar: add the correct top padding/spacing on pages where the bar becomes fixed, so the first content is not obscured.
3. The change must be scoped to the shared layout/top-bar component so all pages pick it up consistently (no per-page ad-hoc CSS, unless a per-page override is genuinely required — then it must be centralized and documented).
4. The top bar does not overlap or cover interactive elements (e.g. dropdowns, modals) — the z-index must be appropriate so the bar sits above page content but below overlays/modals.
5. No regression to the dashboard, mobile/responsive breakpoints, or the existing fixed behavior.

## Implementation notes
- Locate the shared header/top-bar component used across the app and apply the fixed/sticky positioning there rather than in individual pages.
- Verify each routed page that renders the bar to confirm the fix holds; add a compensating top offset where needed.
- Manually test scrolling on at least: dashboard, a board/project view, settings, and a list/detail page at desktop and mobile widths.

## Definition of done
- Top bar is fixed in place on all visible pages/tabs.
- No content is obscured underneath the bar.
- No regressions on the dashboard or responsive layouts.
- CI green.

