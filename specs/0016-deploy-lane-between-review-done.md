# Review PR #85: DEPLOY lane between review and done

> **Board spec archive — source ticket:** The Collective board issue **#42** (project: The Collective) · status: `done` (accepted) · no separate PR recorded on the ticket · created 2026-08-18.

## Original request

Review PR #85 on dylan/thecollective (feat/deploy-lane): add a deploy lane so merged work is not lost when a ticket would go straight to done.

Per operator direction: every merge should deploy, ASSUMING the project is deployable. So: projects.deployable flag (schema+migration, DTO, createProject/updateProject, PATCH /api/projects/:id, update_project MCP tool); manager merges -> deploy lane ONLY for deployable projects, else done; devops deploys+verifies -> done. Live DB seeded: aircade/marketing/thecollective deployable=1, CLI=0. Tests 108+ green.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

