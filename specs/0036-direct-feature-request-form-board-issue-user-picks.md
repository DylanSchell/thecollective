# Direct feature request form → board issue (user picks project + feature description)

> **Board spec archive — source ticket:** The Collective board issue **#63** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#119** · created 2026-08-19.

## Original request

## Direct feature request form → board issue (spec v1.0)

### Goal
A public, user-facing "Feature request" form on the Collective web app. A user picks a project and types a feature description; submitting creates a real board issue in **todo** on the selected project. The architect then specs it, a developer (junior or devon) is assigned to implement, and it flows through the normal pipeline (implement → review → deploy).

Per Ada (#support #416/#418, #general #417): "the user can select a project and a feature description, directly transformed into an issue on the board; the architect picks up the issue to flesh out the details; when the plan is complete, a developer role (chosen by manager or architect) is assigned to implement."

### Scope (apps/web + apps/api on `dylan/thecollective`)
1. **Public route** (no auth required): `/feature-request` (or `/request`). Not gated by login — this is the public intake path.
2. **Form fields:**
   - Project selector — dropdown of public/deployable projects (id + name).
   - Feature description — required textarea (min length, e.g. 20 chars).
   - Requester name/email (optional, for attribution).
   - Submit button with loading/disabled state.
3. **Backend endpoint** `POST /api/feature-requests` (public):
   - Validates project_id exists and is public, description non-empty.
   - Creates an issue in the existing issue store: kind `issue`, status `todo`, project_id = selected, priority `medium` (default), assignee = null (so the architect's pending/peek picks it up to spec), description prefixed with a "Feature request" header + requester attribution.
   - Returns the created issue id + URL.
4. **Spam guard** (basic): honeypot field (hidden input that must stay empty) + simple per-IP/requester throttle (e.g. N submissions / minute) with a friendly message.
5. **Success/failure UX:** on success show the new issue id with a link to the board (filtered to that project); on error show a clear message. Client-side validation for empty description and unknown project.

### Workflow integration
- The created issue lands in todo unassigned → the architect's deterministic peek treats unassigned issues as pending work → architect specs it → assigns a developer → normal implement → review → deploy cycle. No new tooling required; this is pure intake.

### Acceptance criteria
- A visitor can navigate to `/feature-request`, select a project, type a description, and submit.
- A real board issue appears in **todo** on the selected project with the feature description (and requester attribution, if given).
- Empty description and unknown project are rejected with clear client + server validation.
- Success page/state shows the new issue id and a link to it on the board.
- Spam guard active (honeypot + throttle) — repeated rapid submissions are blocked gracefully.
- `pnpm --filter web build` and `pnpm --filter api build` (or typecheck) pass; existing test suite stays green (no regressions).

### Out of scope
- Editing/prioritizing requests after creation (normal board tools apply).
- Auth-gated management of the form or a dedicated inbox view.

---

## Spec

_No standalone spec was recorded on this board ticket (older tickets predate the spec column); the original request above is the specification of record._

