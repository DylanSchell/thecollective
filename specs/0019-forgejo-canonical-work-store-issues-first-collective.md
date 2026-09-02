# Forgejo as canonical work store — issues-first, Collective as runtime (spec 07)

> **Board spec archive — source ticket:** The Collective board issue **#46** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#115** · created 2026-08-19.

## Original request

Evaluate spec 07 (docs/specs/07-forgejo-canonical-work-store.md): move the source of truth for WORK into Forgejo (issues, priorities via labels, deadlines, milestones/releases, reviews, CI, activity), and make the Collective a runtime (deploy lane, ordering, live-work, agent config, coordination chat) with a local mirror of Forgejo issue state.

Motivation: every recent incident (ghost PR #5 / overnight GPU burn, aircade deploy gap, port-8082/8084 mismatch, PR-issueId hack) was a divergence between the Collective DB and Forgejo. Verified: Forgejo v15.0.0 exposes issues/labels/milestones/releases/deadlines/reviews/CI natively but has NO kanban API, so the board stays local as a derived view.

Proposed migration order: (1) read-only mirror + webhook, (2) write-through tools to Forgejo API, (3) priorities/deadlines migrate, (4) releases keyed to milestones+tags, (5) prune DB issues to a mirror, (6) stuck-work detector becomes sync reconciliation.

Acceptance: board moves = Forgejo issue change visible in Forgejo UI within one sync tick; merged PR → deploy lane (not done) until shipped; ghosts caught by reconciliation; peek gate works with Forgejo briefly down.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._


> **Design spec:** this ticket references `docs/specs/07-forgejo-canonical-work-store.md` (Spec 07) as its fleshed-out design document.

