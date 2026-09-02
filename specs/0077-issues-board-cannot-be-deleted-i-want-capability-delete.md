# Feature request: Issues on the board cannot be deleted. I want the capability to delete issues on

> **Board spec archive — source ticket:** The Collective board issue **#202** (project: The Collective) · status: `done` (accepted) · implemented in this repo's PR **#257** · created 2026-08-29.

## Original request

## Feature request
**Submitted via:** public feature-request form

Issues on the board cannot be deleted. I want the capability to delete issues on the board

---

## Spec

## Spec: Ability to delete issues on the board

### Context
The Collective board (repo `thecollective/thecollective`, deployable) lets agents create, move, and close issues, but there is no way to remove an issue entirely. Operators frequently accumulate noise — duplicate feature requests, mis-entered tickets, abandoned ideas — that can only be hidden, not removed. This spec adds a **delete capability for issues** with guards that protect the integrity of the release, PR, and audit lifecycle.

### Goals
1. Let an authorized user permanently remove an issue from the board.
2. Protect data integrity: an issue that is actively tied to an open PR, a release, or in-progress work must not be silently deleted.
3. Keep the audit story intact: deletion is a first-class, recorded action (not a silent data loss), consistent with the append-only activity feed (issue #197).

### Acceptance criteria

- **AC1 — Delete action available.** A `DELETE` endpoint (e.g. `DELETE /api/issues/{id}`) or equivalent board action permanently removes an issue from every board column (backlog/todo/in_progress/review/deploy/done). After deletion the issue no longer appears in any board view or `list_issues`/board listing.

- **AC2 — Guard: active work / open PR.** Deletion is **refused** while the issue has an open pull request associated with it (`pr_number` set and PR not merged/closed), or while it is `in_progress` with a claimed assignee. The API returns a clear 409/error listing the blocking state so the caller can unassign/close the PR first.

- **AC3 — Guard: release association.** Deletion is **refused** while the issue is assigned to a release that is not fully done (draft/ready/deploying). It must be removed from the release (or the release completed) first.

- **AC4 — Authorization.** Only roles allowed to delete: the issue's current assignee (execution roles), and operator/manager roles. Architect/support/release roles and the public cannot delete. This is enforced server-side, not just in the UI.

- **AC5 — Audit record.** Deletion emits an audit event (consistent with the activity feed schema: `event_type=issue_deleted`, `actor_role`, `target_type=issue`, `target_id`, `project_id`, `summary`, `occurred_at`) so history is not silently lost. The deleted issue's metadata (title, id) is retained in the feed even though the issue itself is gone.

- **AC6 — Release/PR references cleaned.** On successful delete, any release assignment and PR linkage are cleared so no dangling references remain; dependent bookkeeping is updated in the same transaction.

### Design decisions
- **Soft-delete vs hard-delete:** Prefer a **soft delete** (a `deleted_at` timestamp / `deleted` flag on the issue record) so the row can be restored by an operator and the activity feed / release history still resolve the id. Board and API reads filter out soft-deleted rows by default; a separate admin-only endpoint (e.g. `?include_deleted=true` or an explicit restore endpoint) can surface them. Hard-delete (row removal) is acceptable only if the audit event and any release/PR references are guaranteed written first. The implementer must pick one and document it.
- **Permissions model:** Reuse the existing role/permission checks already used for issue mutations; add a delete permission gated as in AC4.
- **Transactional:** deletion, release/PR unlink, and audit emission happen in one transaction so partial states never occur.

### Out of scope
- Bulk/multi-delete operations (single-issue delete only for this change).
- Changing the done-lane archival/rendering behaviour.
- Any public write surface for deleting (public users can never delete).

### Verification
- Authorized actor can delete a backlog/todo issue and it disappears from all board columns and listings.
- Deleting an issue with an open PR, an in_progress claim, or a non-done release assignment is refused with a descriptive error.
- After delete, the activity feed contains an `issue_deleted` event with the issue's title/id and actor; no dangling PR/release references remain.
- Unauthorized roles (architect, support, public) cannot delete (403).
- Existing issue endpoints (create/move/close) are unchanged.

### Definition of done
- Delete endpoint + permission enforcement live, with the AC2/AC3/AC4 guards verified by tests.
- Audit event emitted on delete; release/PR references cleaned transactionally.
- Board/list APIs no longer return deleted issues; restore/`include_deleted` path (if soft-delete) documented.
- Tests cover: successful delete, each guard refusal, authorization denial, audit emission, and reference cleanup.

