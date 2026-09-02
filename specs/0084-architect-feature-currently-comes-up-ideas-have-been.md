# Feature request: the "architect feature" currently comes up with ideas that have been rejected be

> **Board spec archive — source ticket:** The Collective board issue **#227** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#263** · created 2026-08-29.

## Original request

## Feature request
**Submitted via:** public feature-request form

the "architect feature" currently comes up with ideas that have been rejected before, because the issues that described them were deleted. we need some way to communicate the list of rejected ideas. The architect is also spending a lot of time examining a projects log to discover already implemented features, I think the architect should not be reading the logs piecemeal, it should be provided with a list of the descriptions of the commits merged to the main branch ( for now I don't think the list needs limiting, but it should be confined to just the (feat) marked commits

---

## Spec

## Spec — Architect feature: rejected-ideas registry + curated feat-commit feed

### Context / Problem
The architect persona (who fills in `architect-feature` backlog suggestions) has two blind spots:
1. **Rejected ideas reappear.** Ideas that were rejected and whose describing issues were soft-deleted leave no trace, so the architect re-suggests them. The platform already soft-deletes issues (see #202, `deleted_at`), but nothing surfaces "this was rejected before" to the architect.
2. **Piecemeal log reading.** The architect is told to inspect `list_git_log` to avoid re-suggesting implemented features, but that returns the raw commit list and requires the architect to read it in fragments. The request is to *provide* the architect with a precomputed list of the descriptions of `feat(...)`-scoped commits merged to main (conventional-commit `feat` type only), rather than making it read logs piecemeal.

This spec adds two complementary capabilities. It does NOT replace the existing `list_git_log` tool; it adds a curated feed on top of it and a persistent rejected-ideas registry.

### Part A — Persistent rejected-ideas registry

**A1. Data model.** Add a `rejected_ideas` table (schema + migration):
- `id` (pk), `project_id` (fk, nullable), `title` (text), `description` (text, nullable), `source_issue_id` (nullable int), `reason` (text, nullable), `rejected_by` (nullable), `created_at` (timestamp).
- Soft-deleted issues are NOT automatically rejected ideas — rejection is an explicit, intentional action.

**A2. Rejection capture.** When an issue is deleted (existing soft-delete path from #202), the API must also record a rejected-idea row capturing the issue's `title` + `description` + optional `reason` (the delete request may carry a reason; if absent, reason is null). This ensures that deleting a rejected idea's issue does not erase the knowledge that it was rejected. Deleting an issue that already has a rejected-idea row is idempotent (no duplicate row).

**A3. Architect-facing surface.** Add an MCP tool `list_rejected_ideas` that accepts an optional `projectId` and returns the rejected-idea rows (id, project_id, title, description, reason, created_at), newest first. When no `projectId` is given, return all rejected ideas. This is the mechanism that "communicates the list of rejected ideas" to the architect.

**A4. Architect persona prompt.** Update the architect persona's instruction so that before writing an `architect-feature` suggestion for a project it MUST call `list_rejected_ideas(projectId)` and avoid re-suggesting anything already present in that list (and note the prior rejection if it does mention a related idea). The persona already checks `list_git_log` for implemented features — this check is complementary.

### Part B — Curated feat-commit feed for the architect

**B1. New tool.** Add an MCP tool `list_merged_feats` that accepts `projectId` (and/or owner/repo) and returns, for that project's git repo, the **descriptions of `feat`-scoped commits merged to main**, newest first. Semantics:
- Only commits whose conventional-commit type is `feat` (e.g. `feat(core): ...`, `feat: ...`) are included. `fix`, `docs`, `refactor`, `chore`, `test`, `Merge pull request ...` commits are excluded.
- Return the commit's subject AND body/description (the descriptive text that tells the architect what was actually implemented) — not just the one-line subject, since the feature's substance lives in the body.
- "Merged to main" = commits reachable from the main branch head (i.e. on `origin/main` history). No length cap for now (the issue explicitly says the list need not be limited), but the response should be structured (e.g. one entry per commit: sha, subject, description) so it is readable rather than a raw log dump.
- This is a derived, read-only view over the existing git-log facility; it does not change commit storage.

**B2. Architect persona prompt.** Update the architect persona to call `list_merged_feats(projectId)` as its primary duplicate-check for implemented features (instead of reading `list_git_log` piecemeal). `list_git_log` may remain as a fallback for non-feat detail, but the curated feat list is what the architect consumes by default.

### Acceptance criteria
1. Deleting an issue records a rejected-idea row (title + description + reason when provided); deleting twice does not duplicate.
2. `list_rejected_ideas` returns rejected ideas for a project (and all when no projectId), newest first, and the architect persona is instructed to consult it before suggesting.
3. `list_merged_feats(projectId)` returns only `feat`-scoped commits merged to main, with subject + description, newest first, no cap; `fix`/`docs`/`refactor`/merge commits are excluded.
4. The architect persona is instructed to use `list_merged_feats` as its default implemented-feature duplicate check.
5. Unit tests for: rejected-idea capture on delete (incl. idempotency), the feat-filtering logic (feat included, other types excluded, body retained), and the rejected-ideas query ordering.
6. No change to existing `list_git_log` behavior; existing architect duplicate-check tests keep passing.

### Out of scope
- Changing how ideas are rejected (no new "reject" status flow) — this only records rejections that already happen via delete.
- Limiting the feat-commit list (explicitly deferred per the request).
- Any change to the web UI for rejected ideas (surfaced to agents via MCP only for now).

