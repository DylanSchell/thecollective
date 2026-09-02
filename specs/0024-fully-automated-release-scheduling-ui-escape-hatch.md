# Review PR #90: fully automated release scheduling — UI is the escape hatch

> **Board spec archive — source ticket:** The Collective board issue **#51** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-19.

## Original request

Review PR #90 on dylan/thecollective (feat/releases-auto-scheduler): releases are now driven deterministically (no LLM). The deploy-runner's scheduler groups deploy-lane issues into releases per project automatically — find-or-create draft release, assign deploy-lane issues (respecting human release_id overrides), promote to ready when all merged + CI green, auto trigger_deploy. deployRelease closes the release's issues after shipping. Readiness counts 'deploy' as ready-to-ship. The Releases UI stays as the escape hatch to move issues between releases. Tests 119 green.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

