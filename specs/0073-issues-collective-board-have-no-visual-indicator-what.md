# Feature request: Issues on the collective board have no visual indicator what project they belong

> **Board spec archive — source ticket:** The Collective board issue **#186** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#251** · created 2026-08-28.

## Original request

## Feature request
**Submitted via:** public feature-request form

Issues on the collective board have no visual indicator what project they belong to. add a label to the cards to make this visible.

---

## Spec

## Spec: Show project label on board cards

### Problem
Issues rendered as cards on the Collective board give no indication of which project they belong to. Users cannot tell at a glance which project a card is from, especially when browsing a board scoped across multiple projects.

### Goal
Every issue card on the board displays a small, readable label showing its project's name, so a viewer can immediately identify the project each card belongs to.

### Requirements
1. **Project name on every card**: Each issue card in the board view renders the name of the project the issue belongs to (the project's `name` field). This must appear on every card, including cards in all open lanes (todo, in_progress, review, deploy).
2. **Label styling**: The project label is a compact badge/tag rendered in a muted style (e.g. small font, subdued color, subtle background) that does not dominate the card or crowd the issue title. It should be visually distinct from the issue title text.
3. **Placement**: The label is placed in a consistent position on the card (e.g. top of the card or beside the title) so all cards are aligned and scannable.
4. **No project association**: If a card has no associated project (edge case, e.g. a bare issue), the label is simply omitted — do not render an empty or placeholder label.
5. **No layout regressions**: Existing card content (title, priority, labels, assignee) remains unchanged and functional. The new label must not overflow or break card layout at the existing board widths.

### Acceptance Criteria
- [ ] Every issue card on the board shows its project's name as a muted badge/label.
- [ ] Cards without a project show no label (no empty badge).
- [ ] Existing card content and layout are unaffected; the board still renders correctly.
- [ ] Change is limited to the board card rendering (front-end). No backend/API changes are required — the project association is already available on the issue data.

### Notes
- Pure presentational change; reuse existing styling utilities/tokens already used in the board UI rather than introducing a new design system.
- Verify against the board render for a project with multiple open issues.

