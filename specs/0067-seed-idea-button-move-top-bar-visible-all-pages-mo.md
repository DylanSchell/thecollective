# Feature request: The seed idea button should move to the top bar that is visible on all pages. mo

> **Board spec archive — source ticket:** The Collective board issue **#170** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#244** · created 2026-08-28.

## Original request

## Feature request
**Submitted via:** public feature-request form

The seed idea button should move to the top bar that is visible on all pages. move the dark mode/light mode selector to the top right of the top bar.

---

## Spec

# Spec: Persistent top bar with Seed Idea button + theme selector

## Context
The Collective platform currently renders the "Seed Idea" button (used to submit a new idea via the public feature-request flow) in the body of the page, and the dark/light theme selector is placed elsewhere on the page. This makes the primary action context-dependent and inconsistent across routes.

## Goal
Introduce a single persistent **top bar** that is rendered on **all pages**, move the **Seed Idea** button into it, and place the **dark mode / light mode selector** in the top-right corner of that top bar.

## Requirements
1. **Persistent top bar**
   - Add a top bar (header) component rendered on every page of the app (all routes).
   - It must remain visible/consistent across navigation — not re-instantiated per page body, not hidden on any route.
   - Reuse/extend any existing layout/header shell rather than duplicating markup per page.

2. **Seed Idea button in the top bar**
   - Move the existing "Seed Idea" action into the top bar so it is reachable from every page.
   - Remove the old in-body placement of the button (no duplicate buttons).
   - The button keeps its existing behavior: it opens the idea-submission flow/feature-request form. Do not change submission logic.

3. **Theme selector in the top bar, top-right**
   - Move the existing dark/light theme toggle into the top bar, anchored to the **top right**.
   - Preserve the current theme toggle behavior (persisted preference, toggling `dark`/`light`), including the stored preference across page loads.
   - Do not break existing theme persistence/state management.

4. **No regressions**
   - All existing pages still render correctly with the new top bar.
   - Navigation, idea submission, and theme toggling continue to work.
   - Existing tests pass; add/update tests where the change affects rendered structure.

## Acceptance criteria
- [ ] A top bar is visible on all pages/routes of the app.
- [ ] The Seed Idea button appears in the top bar and is removed from the page body.
- [ ] Clicking the Seed Idea button still opens the idea-submission/feature-request flow.
- [ ] The dark/light selector appears at the top-right of the top bar.
- [ ] Toggling the theme still switches dark/light and persists the preference across page loads.
- [ ] No page is left without the top bar; no duplicate Seed Idea buttons or theme toggles remain.
- [ ] Relevant tests updated/passing.

## Out of scope
- Any change to idea-submission backend logic or the theme state/persistence mechanism itself.
- New styling systems, design tokens, or unrelated layout changes.

