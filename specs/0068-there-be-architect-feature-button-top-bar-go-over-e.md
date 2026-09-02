# Feature request: There should be a architect feature button in the top bar that should: go over e

> **Board spec archive — source ticket:** The Collective board issue **#171** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#246** · created 2026-08-28.

## Original request

## Feature request
**Submitted via:** public feature-request form

There should be a architect feature button in the top bar that should: go over each of the projects, and for each project trigger the architect to suggest a new feature or improvement to that project. it should create a new item in the (new) backlog column on the board, items in the backlog column can only be moved by the human operator to set them in motion ( by moving them to the todo column ). be sure that the architect prompt for the new feature gets a checkout of the main branch of the project, and that it that it has access to the backlog to ensure no duplicate features / bugfixes are suggested.

---

## Spec

# Spec — Architect "Suggest Feature" button

## Objective
Add a button to the top bar of The Collective web UI (repo `dylan/thecollective`) labelled "Architect: Suggest Features". When a human operator clicks it, the platform iterates over each project, and for each project triggers the architect role to propose a new feature or improvement to that project. Each proposal is recorded as a new issue in a **new "backlog" column** on the project board. Backlog items can ONLY be moved by a human operator (moving them to "todo" sets them in motion). The architect prompt for each new feature MUST receive a fresh checkout of the project's `main` branch, and MUST be given visibility of the existing backlog so it does not suggest duplicate features/bugfixes.

## Acceptance criteria
1. A top-bar button exists in the UI (labelled e.g. "Architect: Suggest Features") that is visible to human operators.
2. Clicking the button triggers the flow described below for **each project** in the store.
3. A new board column **"backlog"** exists on the project board, distinct from todo/in_progress/review/done/deploy.
4. Each suggested feature is created as a new issue in the backlog column of the corresponding project's board.
5. Backlog issues cannot be advanced to in_progress/review by agents or by the deterministic work-cycle routing; only a human operator can move a backlog item to "todo" (setting it in motion). This constraint must be enforced in code (the work-cycle / board-move logic must refuse non-operator moves out of backlog).
6. The architect prompt for each feature generation is given a fresh checkout of the project's `main` branch (at trigger time).
7. The architect has access to the current backlog for that project (titles of existing backlog issues) to avoid duplicate suggestions; the generated prompt must include the existing backlog items and the generation logic should skip/suppress a suggestion whose title matches an existing backlog item.
8. A single trigger produces exactly one suggested feature per project (no duplicates within a run), and any failure for one project (e.g. checkout fails) is reported without aborting the whole run.

## Design notes
- **Backlog column**: extend the board status enum with `backlog`. It is a pre-todo state. Board move rules: transitions *into* `todo` from `backlog` are allowed only for the human operator; agent-initiated moves out of `backlog` are rejected. New issues default to `todo`; only this feature's generation path creates issues directly in `backlog`.
- **Generation flow** (server-side): for each project:
  1. Perform a fresh checkout/clone of the project repo at `main` (or verify a clean `main` worktree exists in the repo working copy).
  2. Read the project's backlog (list issues in `backlog` status for that project).
  3. Invoke the architect agent with a prompt: project name, description, fresh `main` checkout path, and the list of existing backlog issue titles. Ask for ONE concrete new feature or improvement.
  4. Create the returned proposal as an issue in the `backlog` column of that project.
- **UI**: add the button to the top bar; on click POST to the new endpoint; render per-project results (created issue vs. skipped-duplicate vs. error).
- **Duplication guard**: compare the generated feature title against existing backlog titles (and optionally todo/in_progress titles); if a near/equal match exists, skip creation and report "duplicate".
- **Error isolation**: wrap per-project generation so one failure does not stop the others; aggregate per-project outcomes in the response.

## Out of scope
- No changes to how existing todo/in_progress/review items work.
- No auto-promotion of backlog items — promotion is human-only by design.
- No scheduling/cron of this feature; it is operator-triggered only.

## Testing / acceptance verification
- Unit tests: board-move guard refuses agent moves out of `backlog`; duplicate-guard returns duplicate when a same-titled backlog item exists; per-project error isolation.
- Manual: operator clicks the button with ≥2 projects; verify one backlog issue per project, no duplicates, and that no agent can move them to todo.
- CI must be green.

