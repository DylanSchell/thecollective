# Feature request: There is no way to delete a todo item, this is needed in case of duplicates, or

> **Board spec archive — source ticket:** The Collective board issue **#96** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#200** · created 2026-08-21.

## Original request

## Feature request
**Submitted via:** public feature-request form

There is no way to delete a todo item, this is needed in case of duplicates, or no longer needed features.

---

## Spec

## Spec: Board — delete an issue (remove duplicate / no-longer-needed todo items)

### Problem
Reported via the public feature-request form (issue #96). There is currently **no way to delete a board item**. This is needed in case of **duplicates** (the same feature/task accidentally created twice) or **no-longer-needed features** (a request that should be dropped). Without delete, such items clutter the board (especially the todo lane) permanently.

### Context
The Collective platform (`dylan/thecollective`, apps/api + apps/web). The Board view renders issues grouped by status lane (todo / in_progress / review / deploy / done). Issues are stored in the issues table and created via the issues API / tools (`create_issue`); there is today **no delete path** — no `DELETE /api/issues/:id` endpoint, no web affordance. This is a data-lifecycle gap: the feature-request intake (issue #63) and normal board flow can create duplicates or unwanted items that can never be removed.

This change adds a **delete capability** for issues so an unwanted/duplicate board item can be removed cleanly, without breaking the rest of the platform (releases, PR linkage, status transitions).

### Scope (packages/core + apps/api + apps/web on `dylan/thecollective`)
1. **API — delete an issue.** Add `DELETE /api/issues/:id`:
   - Capability-gated (e.g. a `issues.delete` capability granted to the manager — and to the architect only for review-tracker/spec items it owns; do not grant to public/unauthenticated clients). Only an authorized role can delete.
   - **Scope the delete to the todo lane (default).** The feature request is specifically about deleting **todo** items (duplicates / no-longer-needed). Restrict deletion by default to issues in **todo** (unstarted, unassigned or assigned-but-not-started). Deleting an in_progress / review / deploy / done issue is riskier (it may have a PR, be in a release, or have shipped) — for those, reject with a clear 4xx (e.g. 409 "only todo items can be deleted") unless the capability holder explicitly passes a force flag. Keep the default safe.
   - Return the deleted issue id + confirmation (or 404 for a non-existent issue, 409 for the not-deletable state).
   - Handle related data so a delete does not leave the store in a broken state: detach the issue from any release (`issues.release_id` → null) and, if a PR/repo linkage exists on the deleted issue, clear/reconcile it so no dangling references remain. Do **not** delete the git PR itself — this is a board-issue deletion only.
2. **Web — delete affordance on the board.**
   - Add a **delete action** on board cards for issues in the **todo** lane (the deletable scope): a small trash/delete icon/button on the card.
   - **Confirm before deleting** (a confirm dialog / `window.confirm` or a styled modal): state the issue title and that this permanently removes it, and require explicit confirmation.
   - On confirm, call the delete API; on success remove the card from the board (no full-page reload needed — remove it from the lane's list in place). On failure (e.g. the item moved out of todo meanwhile), show a clear error and keep the card.
   - Only show the delete affordance where the API allows deletion (todo lane, and only for users/roles with the capability — hide/disable it otherwise). Do not surface it in a way that suggests you can delete shipped/review work.
3. **Do not change** the board's drag/reorder, status-transition rules, the deploy lane, reviews, releases, or agent tooling/roles. This is purely an issue-deletion capability + board affordance.

### Acceptance criteria
- An authorized role can delete a **todo** issue via the API (`DELETE /api/issues/:id`), and it is removed from the store and disappears from the board.
- Deleting an issue that is **not** in todo (in_progress / review / deploy / done) is rejected with a clear error by default (409) — it is not silently deletable.
- Deleting an issue that is attached to a release detaches it cleanly (no dangling `release_id`); no broken references remain. The git PR (if any) is untouched.
- The board shows a delete affordance on todo-lane cards (for capable roles) with a **confirmation step** before removal; the card is removed in place on success and stays on failure with a clear message.
- Unauthorized deletion is rejected (capability enforced server-side; the UI hides the affordance for non-capable users).
- `pnpm --filter api build` / typecheck and `pnpm --filter web build` / typecheck pass; existing test suite stays green (add tests: delete todo succeeds, delete non-todo rejected, delete detaches release, unauthorized delete rejected).
- PR opened on `dylan/thecollective` and moved to review.

### Out of scope
- Deleting projects, releases, channels, messages, or git repos/PRs.
- Bulk delete / archive, or a recycle-bin/undo.
- Deleting non-todo issues as a first-class flow (the safe default restricts deletion to todo; a capability-gated force flag for exceptional cleanup is acceptable but not required).
- Changes to agent tooling or roles.

