# Enforce deploy-lane transitions deterministically — no more agent judgment calls

> **Board spec archive — source ticket:** The Collective board issue **#47** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-19.

## Original request

Problem (observed 08-19): the deploy lane accumulated 4 items, most wrongly placed. #21 (unimplemented roadmap task) and #9 (unimplemented QA task) were swept into deploy with nothing merged; #45 was moved to deploy by archi even though its PR (#87) had NOT merged. The lane is only as truthful as whatever agent writes it because the transition rules live in prompts, not enforced code.

Fix proposal:
1. The deploy lane must be a DETERMINISTIC state transition: only a successful merge_pr (state=success + reviewState=approved) may move an issue to 'deploy'. Enforce in the API/tool layer (update_issue_status should reject deploy unless the linked PR is merged, or merge_pr itself should set the lane).
2. Unimplemented issues (#21, #9) must never reach deploy — reject the transition.
3. Deploy-lane items need an OWNER: assigning devops to them automatically on entry (so unassigned deploy items can't sit).

Acceptance: a board item can only enter 'deploy' via a verified merge; the lane can never contain an unassigned or unmerged item.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

