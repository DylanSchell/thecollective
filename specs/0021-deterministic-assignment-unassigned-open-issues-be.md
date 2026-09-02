# Deterministic assignment: unassigned open issues must be assigned within N cycles

> **Board spec archive — source ticket:** The Collective board issue **#48** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#116** · created 2026-08-19.

## Original request

Problem (observed 08-19): the manager is the assigner (issues.assign capability, assign_issue tool, and its queue includes unassigned todo items as the assignment job — PR #84), but assignment is prompt-driven judgment: unassigned items can sit until the manager happens to prioritize them. Issue #46 sat unassigned in todo despite being the manager's top queue item for many cycles (the manager was busy with reviews).

Fix proposal:
1. The manager's deterministic peek must treat unassigned open issues as MANDATORY work (already does), and the scheduler should prioritize assignment over reviews when unassigned items exist.
2. Add a staleness rule: an open issue with no assignee for N cycles (e.g. 2) is flagged in #management and to the operator — an unassigned item is a first-class escalation, not a passive queue entry.
3. Consider: review-tracking issues (#45 style) legitimately need no assignee (archi reviews by role) — the rule should only apply to implementation tasks (kind issue on projects with git repos), not review/spec items.

Acceptance: no implementation issue stays unassigned across 2+ manager cycles; unassigned items are escalated, not silently parked.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

