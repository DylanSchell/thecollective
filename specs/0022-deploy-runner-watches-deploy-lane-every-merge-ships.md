# Review PR #88: deploy-runner watches the deploy lane — every merge ships automatically

> **Board spec archive — source ticket:** The Collective board issue **#49** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-19.

## Original request

Review PR #88 on dylan/thecollective (feat/deploy-lane-auto-runner): the deploy lane had no executor — devopsbot (LLM agent) could be starved, and the deploy-runner only watched releases. Now the deploy-runner deterministically watches the DEPLOY lane too: resolves project -> repo -> build image -> run container on deploy_port -> verify HTTP -> move issue to done. No LLM in the path.

New: projects.deploy_port (schema+migration+DTO+create/update). Non-deployable issues in deploy -> done. Tests 119 green. This closes the gap where merged work sat in 'deploy' until an operator deployed by hand (aircade PR #6, Settings PR #87).

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

