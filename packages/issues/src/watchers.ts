// Issue watchers / subscription (issue #389).
//
// A watcher is a (issue_id, user_id) pair — a user (or agent) following a
// specific issue so it shows up in their personal "Following" view. This module
// is dependency-free (only @collective/core types + the activity/board helpers)
// so it can be unit-tested in isolation, mirroring the commandPalette /
// agent-health helper+test convention.
//
// Additive by design: watch/unwatch NEVER mutates the issue row, the board, or
// the existing append-only activity feed. It only writes its own issue_watchers
// row and records an issue.watched / issue.unwatched activity entry (a state
// change like any other, rendered in the changelog) so the Following view and
// the feed stay consistent.
import type { Db, Issue, ActivityActor } from "@collective/core";
import { logActivity, SYSTEM_ACTOR } from "@collective/core";
import { emitBoard } from "./board-events.js";

const now = () => Date.now();

/**
 * Add a user as a watcher of an issue. A duplicate watch (same user already
 * watching) is a no-op (the composite primary key enforces it; we detect it
 * first so we don't log a spurious activity entry). Returns true when the watch
 * was newly created, false when it already existed.
 */
export function addWatcher(db: Db, issueId: number, userId: number, actor?: ActivityActor): boolean {
  if (isWatching(db, issueId, userId)) return false;
  db.run(
    "INSERT INTO issue_watchers (issue_id, user_id, created_at) VALUES (?,?,?)",
    issueId, userId, now(),
  );
  logActivity(db, {
    ...(actor ?? SYSTEM_ACTOR),
    action: "issue.watched",
    summary: `user ${userId} started watching issue #${issueId}`,
    issueId,
  });
  emitBoard({ type: "board.changed", reason: "issue.updated", issueId, timestamp: Date.now() });
  return true;
}

/**
 * Remove a user as a watcher of an issue. A missing watch is a no-op. Returns
 * true when the watch was removed, false when it did not exist.
 */
export function removeWatcher(db: Db, issueId: number, userId: number, actor?: ActivityActor): boolean {
  const r = db.run("DELETE FROM issue_watchers WHERE issue_id = ? AND user_id = ?", issueId, userId);
  if (r.changes === 0) return false;
  logActivity(db, {
    ...(actor ?? SYSTEM_ACTOR),
    action: "issue.unwatched",
    summary: `user ${userId} stopped watching issue #${issueId}`,
    issueId,
  });
  emitBoard({ type: "board.changed", reason: "issue.updated", issueId, timestamp: Date.now() });
  return true;
}

/** The user ids currently watching an issue (empty when nobody watches). */
export function listWatcherUserIds(db: Db, issueId: number): number[] {
  return db.query<{ user_id: number }>("SELECT user_id FROM issue_watchers WHERE issue_id = ? ORDER BY created_at", issueId)
    .map((r) => r.user_id);
}

/** Is this user currently watching this issue? */
export function isWatching(db: Db, issueId: number, userId: number): boolean {
  return db.get<{ user_id: number }>("SELECT user_id FROM issue_watchers WHERE issue_id = ? AND user_id = ?", issueId, userId) != null;
}

/** The issue ids a user watches, newest watch first. */
export function listWatchedIssueIds(db: Db, userId: number): number[] {
  return db.query<{ issue_id: number }>("SELECT issue_id FROM issue_watchers WHERE user_id = ? ORDER BY created_at DESC, issue_id DESC", userId)
    .map((r) => r.issue_id);
}

/** A single "Following" entry: a watched issue plus its recent activity. */
export interface FollowingEntry {
  issue: Issue;
  project_id: number | null;
  project_name: string | null;
  /** Compact recent-activity summary for this issue, newest first. */
  activity: {
    id: number;
    action: string;
    summary: string;
    actor_role: string | null;
    actor_email: string | null;
    created_at: number;
  }[];
}

/** Max recent-activity rows per watched issue in the Following view. */
export const FOLLOWING_ACTIVITY_LIMIT = 5;

/**
 * Pure aggregation for the Following view: for each issue a user watches,
 * resolve its current state (status/priority/assignee/project) and its compact
 * recent activity (newest first). Newest-watch first; deterministic.
 *
 * The activity is already issue-scoped by the time it reaches us (the caller
 * filters the global feed to the watched issue ids), so we never re-query the
 * issue table per entry beyond the one lookup.
 */
export function aggregateFollowing(
  db: Db,
  userId: number,
  watched: number[],
  activity: {
    id: number;
    issue_id: number | null;
    action: string;
    summary: string;
    actor_role: string | null;
    actor_email: string | null;
    created_at: number;
  }[],
): FollowingEntry[] {
  const byIssue = new Map<number, FollowingEntry["activity"]>();
  for (const a of activity) {
    if (a.issue_id == null) continue;
    if (!watched.includes(a.issue_id)) continue;
    let list = byIssue.get(a.issue_id);
    if (!list) { list = []; byIssue.set(a.issue_id, list); }
    if (list.length < FOLLOWING_ACTIVITY_LIMIT) {
      list.push({
        id: a.id, action: a.action, summary: a.summary,
        actor_role: a.actor_role, actor_email: a.actor_email, created_at: a.created_at,
      });
    }
  }
  const out: FollowingEntry[] = [];
  for (const issueId of watched) {
    const row = db.get<{ id: number; project_id: number | null; title: string; status: string; priority: string; assignee_id: number | null; project_name: string | null }>(
      "SELECT i.id, i.project_id, i.title, i.status, i.priority, i.assignee_id, p.name AS project_name " +
        "FROM issues i LEFT JOIN projects p ON p.id = i.project_id WHERE i.id = ?",
      issueId,
    );
    if (!row) continue;
    const issue: Issue = {
      id: row.id, project_id: row.project_id, title: row.title, description: "",
      status: row.status, priority: row.priority, assignee_id: row.assignee_id,
      labels: [], due_date: null, position: 0, release_id: null,
      spec: null, spec_rank: null, spec_branch: null, spec_file: null, claimed_by: null, ci_error: null,
      pr_number: null, pr_repo: null, created_at: 0, updated_at: 0,
      deleted_at: null, deleted_by: null,
    };
    out.push({ issue, project_id: row.project_id, project_name: row.project_name, activity: byIssue.get(issueId) ?? [] });
  }
  return out;
}
