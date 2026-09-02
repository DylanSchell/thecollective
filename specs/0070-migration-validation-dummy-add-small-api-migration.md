# Feature request: MIGRATION VALIDATION DUMMY: add a small /api/migration-check endpoint that retur

> **Board spec archive — source ticket:** The Collective board issue **#173** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#248** · created 2026-08-28.

## Original request

## Feature request
**Requested by:** Migration Validation <migration@thecollective.com>
**Submitted via:** public feature-request form

MIGRATION VALIDATION DUMMY: add a small /api/migration-check endpoint that returns {ok:true} so we can confirm the platform is building and deploying from thecollective/thecollective repo correctly after the org transfer. This exercise validates the full todo->spec->devon PR->review->merge->deploy pipeline.

---

## Spec

## Spec: `/api/migration-check` endpoint

### Goal
Add a small HTTP endpoint `/api/migration-check` that returns a JSON body `{"ok": true}`. This is a migration-validation dummy: it exists purely to confirm that the platform builds and deploys from `thecollective/thecollective` correctly after the org transfer, exercising the full todo → spec → devon PR → review → merge → deploy pipeline. No real logic is required.

### Requirements
1. Add a route/endpoint `GET /api/migration-check` in the same framework and location as the existing API endpoints in this repo.
2. The endpoint responds with HTTP 200 and body `{"ok": true}` (Content-Type `application/json`). The `ok` value must be the boolean `true`, not a string.
3. No authentication or extra parameters required; no external dependencies.
4. The change must be covered by an automated test asserting the endpoint returns 200 and `{"ok": true}` (match the repo's existing test framework and conventions).
5. Existing behaviour must not be broken — all existing tests must still pass.

### Acceptance criteria
- `GET /api/migration-check` returns HTTP 200 with body `{"ok": true}`.
- A test exercising the endpoint is present and passes.
- CI is green.

### Notes
- This is a small, well-scoped change with no ambiguity — junior-ranked.
- Do not modify anything unrelated to this endpoint.

