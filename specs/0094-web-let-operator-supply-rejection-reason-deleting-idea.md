# web: let the operator supply a rejection reason when deleting an idea (persist to rejected_ideas)

> **Board spec archive — source ticket:** The Collective board issue **#313** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#274** · created 2026-08-31.

## Original request

## Problem

Deleting an idea from the board records it in the `rejected_ideas` registry so the architect stops re-suggesting it. But the registry's `reason` column is always `NULL` for UI deletes, because the delete action in the web UI calls `DELETE /api/issues/:id` with no `reason` query parameter.

The API already supports `?reason=<note>` (the architect-feature #227 delete path in `apps/api/src/app.ts`), but the UI never sends it. Result: the architect sees WHAT was rejected but never WHY.

## Root cause

The web UI delete button (`apps/web/src/api.ts` `deleteIssue`) calls the endpoint without a reason. There is no prompt to capture a rationale at delete time.

## Desired fix

1. When the operator deletes an idea/issue from the board, prompt for an optional rejection reason (e.g. a small dialog/text field).
2. Send it as `?reason=` on the `DELETE /api/issues/:id` call so `recordRejectedIdea` persists it.
3. Make it optional (delete still works without one), consistent with the current "reason is null unless passed" behavior.
4. Optionally show the recorded reason in the rejected-ideas registry view so the architect (and any future UI) can read it.

## Acceptance criteria

- UI delete sends the reason when provided; `rejected_ideas.reason` is populated for that delete.
- Deleting without a reason still works (reason stays null) — non-breaking.
- No change needed to the server-side `recordRejectedIdea` write path (already supports reason).
- Typecheck + tests pass on the affected packages (api, web).

## Notes

- This is the operator's own workflow gap discovered while rejecting ideas; the server already accepts the reason, so the change is UI-only (+ optional registry display).

---

## Spec

# Spec: operator-supplied rejection reason on idea delete

## Context
Deleting an idea/issue from the board records it in the `rejected_ideas` registry so the architect stops re-suggesting it. The registry has a `reason` column that is always `NULL` for UI deletes because the web UI's delete action calls `DELETE /api/issues/:id` without the `?reason=` query parameter. The API already supports `?reason=<note>` (server-side `recordRejectedIdea` write path in `apps/api/src/app.ts` already persists it). This change is UI-only: prompt the operator for an optional reason at delete time, send it on the DELETE call, and surface the recorded reason in the rejected-ideas registry view.

## Requirements
1. When the operator deletes an idea/issue from the board, show a small prompt/dialog that asks for an optional rejection reason (free-text field). The delete must remain possible without entering a reason (the prompt is dismissible/optional), preserving the current non-breaking behavior where `reason` stays `NULL` when not provided.
2. The web delete path (`apps/web/src/api.ts` `deleteIssue`) must send the captured reason as `?reason=<note>` on `DELETE /api/issues/:id` so the server-side `recordRejectedIdea` persists it. If no reason was entered, omit the query parameter (no behavior change).
3. The rejected-ideas registry view (where the architect reads what was rejected) should display the recorded reason when present, and show a placeholder/omission when it is null (so a null reason is still readable).
4. No change to the server-side `recordRejectedIdea` write path — it already accepts and persists the reason.

## Acceptance criteria
- UI delete sends the reason when provided; `rejected_ideas.reason` is populated for that delete (verifiable via the registry view / API).
- Deleting without a reason still works and `reason` stays `NULL` — non-breaking.
- The registry view renders the reason for deletes that captured one.
- `bun typecheck` and the test suites pass on the affected packages (`api`, `web`).

## Out of scope
- No schema/migration changes (`reason` column already exists).
- No changes to the server delete endpoint or `recordRejectedIdea`.
- No changes to the architect's internal rejection flow (it already sends a reason).

## Notes
- Follow the existing web UI patterns for dialogs/prompts already used elsewhere in the app (consistent styling and behavior).
- Keep the reason optional; do not block the delete on it.

