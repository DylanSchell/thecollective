# Feature request: When a rank has been assigned to an item on the board, it should be made visible

> **Board spec archive — source ticket:** The Collective board issue **#103** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#221** · created 2026-08-21.

## Original request

## Feature request
**Submitted via:** public feature-request form

When a rank has been assigned to an item on the board, it should be made visible ( like the user assignment, or the fact that a spec is available ) so either a "junior" or "senior" label should be visible

---

## Spec

## Goal
When an issue has a spec rank assigned (i.e., `spec_rank` is set to either "junior" or "senior"), that rank should be visibly displayed on the board, in the same way user assignment and spec availability are already surfaced.

## Background
Every issue on the board is classified with a spec rank ("junior" or "senior") as part of the spec-writing workflow. This rank is used to deterministically route the issue to the appropriate agent. However, this information is currently NOT displayed anywhere on the board, making it invisible to users. This issue makes the assigned rank visible.

## Requirements

1. **Display the rank label on the board**
   - When an issue has a `spec_rank` of "junior", display a visible label/text indicating "junior" on the issue card.
   - When an issue has a `spec_rank` of "senior", display a visible label/text indicating "senior" on the issue card.
   - The label should be displayed alongside existing indicators (e.g., user assignment, spec availability) so it is consistent with the current board UI conventions.
   - If no rank is assigned, no rank label should be shown.

2. **Visual distinction (optional but encouraged)**
   - Use a distinct visual style for the junior vs. senior label (e.g., color/badge) so the two ranks are easily distinguishable at a glance.

## Acceptance Criteria
- [ ] An issue with `spec_rank = "junior"` shows a visible "junior" label on the board.
- [ ] An issue with `spec_rank = "senior"` shows a visible "senior" label on the board.
- [ ] An issue with no rank shows no rank label.
- [ ] The rank label renders correctly alongside other existing board indicators.
- [ ] No regression to existing board behavior (spec availability, user assignment, etc.).

