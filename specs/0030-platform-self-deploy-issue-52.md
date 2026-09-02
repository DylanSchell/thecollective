# Review PR #95: platform self-deploy (issue #52)

> **Board spec archive — source ticket:** The Collective board issue **#57** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-19.

## Original request

Review PR #95 on dylan/thecollective (feat/platform-self-deploy): implements issue #52 — the platform can now deploy itself, ending the manual chicken-and-egg. deployPlatform() runs the operator runbook deterministically (git pull main -> compose build api -> up -d platform services -> verify API), wired into the scheduler so platform deploy-lane items trigger self-deploy + close their releases. /deploy mount rw for the pull (guarded to dylan/thecollective only).

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

