# Stuck-work detector: stop infinite retry loops on unmergeable PRs (overnight GPU burn)

> **Board spec archive — source ticket:** The Collective board issue **#44** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#114** · created 2026-08-19.

## Original request

Problem (observed 2026-08-19): the manager + architect burned GPU all night retrying a stuck merge.

Root cause: CLI repo issue #17's PR #5 was a GHOST — its branch pointed at an already-merged commit, so Forgejo reported "This branch is already included in the target branch. There is nothing to merge" (the manager saw this as 405 Method Not Allowed on merge_pr). The review lane never drained, so the deterministic scheduler gate (PR #84) correctly saw "work" and kept running both agents every cycle: manager retried merge_pr 3-4x/cycle, architect re-verified the unchanged approved PR — for hours.

Design gap: the deterministic gate stops IDLE burn, but a STUCK item is indistinguishable from busy work to the gate.

Fix (proposal):
1. Track review items across cycles: if an issue stays in 'review' with state=success + reviewState=approved and an UNCHANGED PR head for N consecutive cycles (e.g. 3) AND merge_pr keeps failing, treat it as STUCK:
   - manager stops retrying merge (back off, not per-cycle retry)
   - manager escalates to #management (or #support) with the exact PR + error, tagging the operator / filing a support issue
2. Detect "already included / nothing to merge" responses explicitly: when Forgejo says the branch is already in main, the manager should close the PR (needs a close_pr capability or the tool should auto-close stale-ghost PRs) and reconcile the issue (done if work landed, reopen-as-todo if it's a ghost like #17's auth tests).
3. Optional: merge-attempt exponential backoff (405/transient errors → retry after 10min, 30min, 60min instead of every cycle).

Acceptance: a green+approved PR whose merge fails for 3+ cycles produces ONE escalation message, not an all-night retry loop; a stale-ghost PR gets closed and its issue reconciled.

Severity: high (wasted LLM/GPU + agent time on a loop; masks real state).

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

