# Review PR #89: Releases wired to projects + issues (no more detached releases)

> **Board spec archive — source ticket:** The Collective board issue **#50** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-19.

## Original request

Review PR #89 on dylan/thecollective (feat/releases-project-wiring): the Releases tab only had a name field — create release with no project picker, no way to add issues, no project shown on cards, despite the API fully supporting projectId + assign_issue_to_release. Now: create form has a project selector; release cards show the owning project; detail pane has an add-issue dropdown (unassigned open issues) -> assign_issue_to_release. Readiness + deploy unchanged. Web build + 119 tests green.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

