# Feature request: Now that the seed idea button is present on the top bar, it is no longer needed

> **Board spec archive — source ticket:** The Collective board issue **#209** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#259** · created 2026-08-29.

## Original request

## Feature request
**Submitted via:** public feature-request form

Now that the seed idea button is present on the top bar, it is no longer needed to have it in other locations.

---

## Spec

# Spec: Remove redundant seed-idea button from non-top-bar locations

## Context
Commit #244 moved the "Seed idea" action into the top bar and the theme toggle to the top-right. This feature request notes that once the seed-idea entry point lives in the top bar, having the same action duplicated in other locations (e.g. a secondary toolbar/panel/empty-state) is redundant UI clutter. This work removes the now-redundant duplicate entry points and keeps the top-bar button as the single canonical way to seed an idea.

## Goals
1. Keep exactly one "Seed idea" entry point — the top-bar button.
2. Remove any duplicate seed-idea buttons/links from other locations (secondary toolbars, side panels, empty states, dashboard cards, etc.) introduced before the top-bar move.
3. No functional regression: seeding an idea still works exactly as it does today through the top-bar button.

## Acceptance criteria
- A single "Seed idea" affordance remains, located in the top bar.
- All other locations that previously rendered a seed-idea button/link no longer render it.
- The seeding behavior (dialog/flow that creates the idea) is unchanged and reachable from the top-bar button.
- No dead code left behind: any component/handler that becomes unreachable after removal is deleted or its reference cleaned up (no dangling imports, no unused exports that the linter flags).
- Existing tests updated/kept green; if there were tests asserting the removed locations, update them to assert the top-bar-only behavior.

## Implementation notes
- Locate every render site of the seed-idea action (search for the top-bar button component and any reuse of it or of the seeding handler). Confirm each is either the top bar or a duplicate to remove.
- Prefer removing the duplicate usage; do not duplicate the top-bar button into a shared wrapper unless it already is one.
- Run the app locally to visually confirm only the top bar shows the seed-idea action.

## Out of scope
- Any change to how ideas are created/seeded (backend unchanged).
- Moving the theme toggle or other top-bar elements.
- Adding new UI.

## Definition of done
- Only the top bar shows the seed-idea button.
- Seeding an idea from the top bar works end-to-end (dialog opens, idea created).
- Lint/type-check/tests pass.

