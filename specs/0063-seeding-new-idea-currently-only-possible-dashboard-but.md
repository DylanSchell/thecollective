# Feature request: seeding a new idea is currently only possible from the dashboard, but the most u

> **Board spec archive — source ticket:** The Collective board issue **#165** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#237** · created 2026-08-28.

## Original request

## Feature request
**Submitted via:** public feature-request form

seeding a new idea is currently only possible from the dashboard, but the most used screen is the board, ensure a new idea button is present on that screen.

---

## Spec

# Spec: Add "New Idea" button to the board screen

## Context
Seeding a new idea (the create-idea action) is currently only reachable from the dashboard screen. The board is the most-used screen, so users must navigate away to seed an idea. This change surfaces the same seeding capability on the board screen.

## Goal
Provide a prominent "New Idea" button on the board screen that triggers the same idea-seeding flow already used on the dashboard, without duplicating business logic.

## Requirements
1. **Button placement** — Add a clearly visible "New Idea" button in the board screen's header/toolbar area (top of the screen, consistent with the dashboard placement). It must be reachable without scrolling.
2. **Reuse existing seeding flow** — The button must invoke the exact same idea-seeding action/flow the dashboard uses. Do NOT reimplement validation, persistence, or the "idea consumed/seeded" semantics. Extract a shared helper/component if needed so both screens call the same code path.
3. **Behavior parity** — After a successful seed, the board behaves the same as the dashboard does today (e.g., the new idea appears, any success feedback is shown, form/modal closes). No regression to existing board functionality.
4. **No new dependencies** — Reuse the app's existing UI primitives; do not introduce a new component library or framework for this change.

## Acceptance criteria
- [ ] A "New Idea" button is visible on the board screen's toolbar/header.
- [ ] Clicking the button opens the same seeding UI/flow as the dashboard.
- [ ] Seeding an idea from the board succeeds and produces the same result as seeding from the dashboard (idea is created/seeded).
- [ ] The shared seeding code path is used by both dashboard and board (no duplicated logic).
- [ ] Existing board functionality (viewing issues/columns, navigation) is unaffected.

## Out of scope
- Changing how ideas are created or stored (persistence/state model unchanged).
- Any changes to the dashboard itself beyond whatever is needed to share the seeding flow.

## Notes for the implementer
- If the seeding action is currently embedded only in the dashboard component, extract it into a shared module/component and import it from both screens.
- Keep the change small and focused; this is a single-screen UI addition.

