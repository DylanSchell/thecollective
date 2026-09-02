# Feature request: Empty feature request, make a change that triggers a rebuild and redeploy, to ve

> **Board spec archive — source ticket:** The Collective board issue **#166** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#241** · created 2026-08-28.

## Original request

## Feature request
**Submitted via:** public feature-request form

Empty feature request, make a change that triggers a rebuild and redeploy, to verify self-update brings back the updated stack.

---

## Spec

## Goal

Verify the Collective's self-update loop: make a small, harmless change to the `dylan/thecollective` repo that gets merged, so the guarded deploy pipeline rebuilds the stack and redeploys it, and confirm the updated stack comes back up healthy.

## Context

This is the Collective platform itself (project #3, `dylan/thecollective`, deployable). The stack is rebuilt and redeployed from merged work gated by CI + review. This task exercises the end-to-end rebuild/redeploy path to prove self-update works.

## Requirements

1. Make a minimal, safe change to the Collective codebase that will be visible after redeploy (so the update can be confirmed), e.g. bump a version/build string in a config or metadata file, or add/update a clearly visible marker. The change must NOT alter runtime behavior or break anything — no logic changes, no dependency changes, no risky edits.

2. Keep the change small and self-contained in a single commit on a feature branch, targeting `main`, and open a PR with a clear title/description referencing this issue.

3. Ensure CI passes for the PR.

4. After the PR is merged and the deploy lane runs, confirm the stack is redeployed and the updated marker/version is present on the running stack (the deployed instance reflects the change). Report the result on the issue.

## Acceptance criteria

- [ ] A minimal, behavior-neutral change to the Collective repo is committed and a PR is opened referencing issue #166.
- [ ] CI is green for the PR.
- [ ] PR is merged and the guarded deploy pipeline rebuilds and redeploys the stack.
- [ ] The running stack shows the updated marker/version, confirming self-update brought back the updated stack.
- [ ] No regressions: the deployed stack is healthy and serving normally.

## Notes

- This is deliberately a smoke test of the self-update path; do not over-engineer. If the redeploy already happened as a side effect of earlier work, verify and document the evidence rather than forcing a redundant change.
- If the deployed instance already reflects the repo HEAD, the primary deliverable is documented verification evidence (PR/merge + running marker) rather than a cosmetic change for its own sake.

