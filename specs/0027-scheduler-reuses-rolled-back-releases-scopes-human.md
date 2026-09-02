# Review PR #92: scheduler reuses rolled-back releases + scopes human override

> **Board spec archive — source ticket:** The Collective board issue **#54** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-19.

## Original request

Review PR #92 on dylan/thecollective (fix/release-scheduler-reuse): the auto-release scheduler created duplicate draft releases every tick (only reused draft/ready, ignored rolled_back) and mis-detected its own assignments as "human override", leaving issues stuck in dead releases.

Fixes: reuse any non-deployed release for the project (draft/ready/rolled_back); human override only when the issue is in a DIFFERENT project's release; promote rolled_back -> ready when readiness met.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

