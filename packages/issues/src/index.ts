import type { Db, Issue, IssuePriority, IssueStatus, ActivityActor } from "@collective/core";
import { logActivity, SYSTEM_ACTOR } from "@collective/core";
import { emitBoard } from "./board-events.js";
import type { ImportParseResult, ImportIssueResult, ImportIssuesOutput } from "./import.js";

interface IssueRow {
  id: number; project_id: number | null; title: string; description: string;
  status: string; priority: string; assignee_id: number | null;
  claimed_by: string | null;
  ci_error: string | null;
  pr_number: number | null; pr_repo: string | null;
  labels: string; due_date: number | null; position: number;
  release_id: number | null;
  spec: string | null; spec_rank: string | null;
  spec_branch: string | null; spec_file: string | null;
  created_at: number; updated_at: number;
  deleted_at: number | null;
  deleted_by: string | null;
}

function rowToIssue(row: IssueRow): Issue {
  return {
    id: row.id, project_id: row.project_id, title: row.title, description: row.description,
    status: row.status, priority: row.priority, assignee_id: row.assignee_id,
    labels: safeParseLabels(row.labels), due_date: row.due_date ?? null,
    position: row.position ?? 0,
    release_id: row.release_id ?? null,
    spec: row.spec ?? null,
    spec_rank: (row.spec_rank as "junior" | "senior" | null) ?? null,
    spec_branch: row.spec_branch ?? null,
    spec_file: row.spec_file ?? null,
    claimed_by: row.claimed_by ?? null,
    ci_error: row.ci_error ?? null,
    pr_number: row.pr_number ?? null,
    pr_repo: row.pr_repo ?? null,
    created_at: row.created_at, updated_at: row.updated_at,
    deleted_at: row.deleted_at ?? null,
    deleted_by: row.deleted_by ?? null,
  };
}

function safeParseLabels(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function getIssueRow(db: Db, id: number, opts: { includeDeleted?: boolean } = {}): IssueRow | undefined {
  // Soft-delete (issue #202): hidden from reads by default; includeDeleted lets
  // restore/admin surfaces reach the row regardless of its deleted_at marker.
  return db.get<IssueRow>(
    "SELECT * FROM issues WHERE id = ?" + (opts.includeDeleted ? "" : " AND deleted_at IS NULL"),
    id,
  );
}

export function listIssues(
  db: Db,
  opts?: { projectId?: number; assigneeId?: number; status?: string; priority?: string; label?: string; releaseId?: number; excludeDone?: boolean; includeDeleted?: boolean },
): Issue[] {
  const where: string[] = [];
  const params: unknown[] = [];
  // Soft-delete (issue #202): deleted issues are hidden from listings by default.
  if (!opts?.includeDeleted) where.push("deleted_at IS NULL");
  if (opts?.projectId != null) { where.push("project_id = ?"); params.push(opts.projectId); }
  if (opts?.assigneeId != null) { where.push("assignee_id = ?"); params.push(opts.assigneeId); }
  if (opts?.status != null) { where.push("status = ?"); params.push(opts.status); }
  if (opts?.priority != null) { where.push("priority = ?"); params.push(opts.priority); }
  // Release membership is a first-class filter (not an in-JS filter over every
  // issue): readiness is computed per release, and the dashboard calls it for
  // every release. Without this, each call selected ALL issues — 269 releases ×
  // 516 issues made the dashboard scan ~138k full rows and block the API.
  if (opts?.releaseId != null) { where.push("release_id = ?"); params.push(opts.releaseId); }
  if (opts?.label != null) { where.push("EXISTS (SELECT 1 FROM json_each(issues.labels) WHERE json_each.value = ?)"); params.push(opts.label); }
  // Context hygiene: when the caller did not ask for a specific column, skip
  // the done lane — a list that dumps every shipped issue (often dozens) is
  // pure context pollution for an agent that only needs the open picture.
  if (opts?.excludeDone && opts.status == null) { where.push("status != 'done'"); }
  // Lane priority first (manual drag reorder), then recency as tiebreak.
  const sql = "SELECT * FROM issues" + (where.length ? " WHERE " + where.join(" AND ") : "") + " ORDER BY position ASC, updated_at DESC";
  return db.query<IssueRow>(sql, ...params).map(rowToIssue);
}

export function getIssue(db: Db, id: number): Issue | undefined {
  const row = getIssueRow(db, id);
  return row ? rowToIssue(row) : undefined;
}

/**
 * Result of deleteIssue (issue #202 — delete issues across the board).
 * The default is **guarded**, not lane-scoped: deletion is refused while the
 * issue is actively worked (in_progress + claimed), has an open pull request,
 * or is tied to a not-yet-done release. `force` (authorized operators) bypasses
 * every guard for exceptional cleanup. Deletion is a soft delete so the row can
 * be restored and the activity feed / release history still resolve the id.
 */
export type DeleteIssueResult =
  | { ok: true; id: number; title: string }
  | { ok: false; code: "not_found" }
  | { ok: false; code: "open_pr"; prNumber: number | null }
  | { ok: false; code: "in_progress"; claimedBy: string | null }
  | { ok: false; code: "in_release"; releaseId: number | null; releaseStatus: string | null };

/**
 * Delete a board issue (soft delete). Works from **any** board column, but is
 * refused while the issue is protected:
 *  - AC2 — actively worked: `in_progress` with a claimed worker.
 *  - AC2 — has an open pull request: `pr_number` set and the issue not yet
 *    merged (a merged issue sits in the deploy/done lane, so those are treated
 *    as having no open PR).
 *  - AC3 — tied to a release that is not fully done (draft/ready/deploying).
 *
 * On success the row is soft-deleted (deleted_at set) and its release / PR /
 * claim references are cleared in the same transaction so no dangling refs
 * remain; the unassigned-tracker row is cleaned up too. The git PR itself is
 * never touched — this is a board-issue deletion only. `force` bypasses the
 * guards for authorized operator cleanup.
 */
export function deleteIssue(db: Db, id: number, opts: { force?: boolean; deletedBy?: string } = {}): DeleteIssueResult {
  const issue = getIssue(db, id);
  if (!issue) return { ok: false, code: "not_found" };
  if (!opts.force) {
    // AC2 — active work: in_progress with a live claim is not deletable.
    if (issue.status === "in_progress" && issue.claimed_by != null) {
      return { ok: false, code: "in_progress", claimedBy: issue.claimed_by };
    }
    // AC2 — an associated PR is open until the issue is merged (deploy/done).
    if (issue.pr_number != null && issue.status !== "deploy" && issue.status !== "done") {
      return { ok: false, code: "open_pr", prNumber: issue.pr_number };
    }
    // AC3 — a not-yet-done release still owns this issue.
    if (issue.release_id != null) {
      const rel = db.get<{ status: string }>("SELECT status FROM releases WHERE id = ?", issue.release_id);
      if (rel && rel.status !== "deployed" && rel.status !== "rolled_back") {
        return { ok: false, code: "in_release", releaseId: issue.release_id, releaseStatus: rel.status };
      }
    }
  }
  const now = Date.now();
  db.run("BEGIN");
  try {
    // Soft delete + clear release/PR/claim references atomically (AC6).
    // deleted_by records who removed it (the operator's identity) so the
    // Deleted view can attribute the deletion; null when not provided.
    db.run(
      "UPDATE issues SET deleted_at = ?, deleted_by = ?, release_id = NULL, pr_number = NULL, pr_repo = NULL, claimed_by = NULL, updated_at = ? WHERE id = ?",
      now, opts.deletedBy ?? null, now, id,
    );
    // Clean up any derived rows referencing the issue so no dangling refs remain.
    db.run("DELETE FROM unassigned_tracker WHERE issue_id = ?", id);
    db.run("COMMIT");
  } catch (e) {
    db.run("ROLLBACK");
    throw e;
  }
  emitBoard({ type: "board.changed", reason: "issue.deleted", issueId: issue.id, projectId: issue.project_id ?? undefined, timestamp: now });
  return { ok: true, id: issue.id, title: issue.title };
}

/**
 * A soft-deleted issue as shown in the Deleted view (issue #338): the issue
 * row plus the lane it occupied before deletion (its stored status — soft
 * delete preserves the column) and who deleted it.
 */
export interface DeletedIssue extends Issue {
  /** Lane the issue sat in before it was soft-deleted (== its stored status). */
  priorLane: IssueStatus;
  /** When it was soft-deleted (ms epoch). */
  deletedAt: number;
}

/**
 * List the soft-deleted issues for a project (issue #338 — the Deleted view).
 * Newest deletion first, optionally scoped to a single project. Pure, reads
 * only the soft-deleted records (deleted_at IS NOT NULL) and computes the
 * prior lane from the stored status. Unit-tested independently of the UI.
 */
export function listDeleted(db: Db, opts?: { projectId?: number }): DeletedIssue[] {
  const where: string[] = ["deleted_at IS NOT NULL"];
  const params: unknown[] = [];
  if (opts?.projectId != null) { where.push("project_id = ?"); params.push(opts.projectId); }
  const sql = "SELECT * FROM issues WHERE " + where.join(" AND ") + " ORDER BY deleted_at DESC, id DESC";
  return db.query<IssueRow>(sql, ...params).map((row) => {
    const issue = rowToIssue(row);
    return {
      ...issue,
      priorLane: issue.status as IssueStatus,
      deletedAt: issue.deleted_at as number,
    };
  });
}

/**
 * Restore a soft-deleted issue (issue #202 / #338 — operators can undo a
 * mistaken delete). Clears the deleted_at marker so the issue reappears in
 * board/reads, back to its prior lane (the status it held when deleted) or a
 * chosen lane (`opts.status`), landing at the end of that lane. Release/PR
 * references were cleared on delete and are NOT restored; the rejected-ideas
 * capture (a separate table) is never resurrected either. Restoring an already
 * live issue is a no-op (idempotent). Returns the restored issue, or undefined
 * if the id is unknown.
 */
export function restoreDeleted(db: Db, id: number, opts?: { status?: IssueStatus }): Issue | undefined {
  const row = getIssueRow(db, id, { includeDeleted: true });
  if (!row) return undefined;
  if (row.deleted_at == null) return rowToIssue(row); // idempotent: already live
  const now = Date.now();
  const target = opts?.status ?? (row.status as IssueStatus);
  db.run("BEGIN");
  try {
    // Clear the soft-delete marker (and the deleted_by attribution) and restore
    // to the target lane; land at the end of that lane (manual reorder can
    // fine-tune). The row keeps its project_id so it is re-linked to its project.
    const nextPos = db.get<{ m: number | null }>("SELECT MAX(position) AS m FROM issues WHERE status = ? AND id != ?", target, id)?.m ?? 0;
    db.run(
      "UPDATE issues SET deleted_at = NULL, deleted_by = NULL, status = ?, position = ?, updated_at = ? WHERE id = ?",
      target, nextPos + 1, now, id,
    );
    db.run("COMMIT");
  } catch (e) {
    db.run("ROLLBACK");
    throw e;
  }
  const issue = getIssue(db, id);
  if (issue) {
    emitBoard({ type: "board.changed", reason: "issue.updated", issueId: id, projectId: issue.project_id ?? undefined, timestamp: now });
  }
  return issue;
}

/**
 * Restore a soft-deleted issue to its prior lane (back-compat wrapper for
 * restoreDeleted). Returns the restored issue, or undefined if the id is
 * unknown.
 */
export function restoreIssue(db: Db, id: number): Issue | undefined {
  return restoreDeleted(db, id);
}

export function createIssue(
  db: Db,
  opts: { projectId?: number; title: string; description?: string; priority?: IssuePriority; assigneeId?: number; labels?: string[]; dueDate?: number; status?: IssueStatus },
  actor?: ActivityActor,
): Issue {
  const now = Date.now();
  // New issues land at the bottom of the target lane (default todo — the manual
  // reorder can move them up). The architect-feature button creates items directly
  // in the backlog lane (status: "backlog"), which is the human operator's staging.
  const status = opts.status ?? "todo";
  const nextPos = db.get<{ m: number | null }>("SELECT MAX(position) AS m FROM issues WHERE status = ?", status)?.m ?? 0;
  const { lastInsertRowid } = db.run(
    "INSERT INTO issues (project_id, title, description, status, priority, assignee_id, labels, due_date, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    opts.projectId ?? null, opts.title, opts.description ?? "", status, opts.priority ?? "medium",
    opts.assigneeId ?? null, JSON.stringify(opts.labels ?? []), opts.dueDate ?? null, nextPos + 1, now, now,
  );
  const issue = getIssue(db, lastInsertRowid)!;
  emitBoard({ type: "board.changed", reason: "issue.created", issueId: issue.id, projectId: issue.project_id ?? undefined, timestamp: now });
  logActivity(db, {
    ...(actor ?? SYSTEM_ACTOR), action: "issue.created",
    summary: `created issue #${issue.id} "${issue.title}"`,
    projectId: issue.project_id, issueId: issue.id,
  });
  return issue;
}

/**
 * Create issues from an already-parsed import (architect feature #367). Every
 * valid row is created via the existing createIssue path, so templates, the
 * activity feed and soft-delete semantics are unchanged — imported rows are
 * brand-new issues and never carry the source id, timestamps, PR or release
 * references. Invalid rows are skipped (never abort the batch) and reported
 * per-row. Nothing is mutated when the parse result is empty.
 */
export function importIssues(db: Db, parsed: ImportParseResult, actor?: ActivityActor): ImportIssuesOutput {
  const results: ImportIssueResult[] = [];
  for (const row of parsed.rows) {
    if (!row.issue) {
      results.push({ rowIndex: row.rowIndex, title: row.title, ok: false, error: row.errors.join("; ") || "invalid row" });
      continue;
    }
    try {
      const issue = createIssue(db, {
        projectId: row.issue.projectId,
        title: row.issue.title,
        description: row.issue.description,
        priority: row.issue.priority,
        status: row.issue.status,
        assigneeId: row.issue.assigneeId,
        labels: row.issue.labels,
        dueDate: row.issue.dueDate ?? undefined,
      }, actor);
      results.push({ rowIndex: row.rowIndex, title: row.issue.title, ok: true, issueId: issue.id });
    } catch (e) {
      results.push({ rowIndex: row.rowIndex, title: row.issue.title, ok: false, error: (e as Error).message });
    }
  }
  return {
    total: parsed.rows.length,
    created: results.filter((r) => r.ok).length,
    invalid: results.filter((r) => !r.ok).length,
    results,
  };
}

export interface IssueUpdate {
  title?: string;
  description?: string;
  status?: IssueStatus;
  priority?: IssuePriority;
  assigneeId?: number;
  labels?: string[];
  dueDate?: number | null;
  releaseId?: number | null;
  /** Spec written by the architect — a gate for moving to in_progress. */
  spec?: string | null;
  /** Architect's junior/senior classification for the implementation. */
  specRank?: "junior" | "senior" | null;
  /** Issue #517: feature branch the architect authored the spec FILE on and
   * pushed. When set, the developer checks out this existing branch and does NOT
   * re-write the specs/ file (it already exists there). Null ⇒ legacy behavior. */
  specBranch?: string | null;
  /** Issue #517: repo-relative path of the spec file the architect committed
   * (e.g. specs/0517-architect-spec-branch-handoff.md). */
  specFile?: string | null;
}

/** Generic issue update: only the provided fields are changed. */
export function updateIssue(db: Db, id: number, patch: IssueUpdate, actor?: ActivityActor): Issue | undefined {
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.title !== undefined) { sets.push("title = ?"); params.push(patch.title); }
  if (patch.description !== undefined) { sets.push("description = ?"); params.push(patch.description); }
  if (patch.priority !== undefined) { sets.push("priority = ?"); params.push(patch.priority); }
  if (patch.assigneeId !== undefined) { sets.push("assignee_id = ?"); params.push(patch.assigneeId); }
  if (patch.labels !== undefined) { sets.push("labels = ?"); params.push(JSON.stringify(patch.labels)); }
  if (patch.dueDate !== undefined) { sets.push("due_date = ?"); params.push(patch.dueDate); }
  if (patch.spec !== undefined) { sets.push("spec = ?"); params.push(patch.spec); }
  if (patch.specRank !== undefined) { sets.push("spec_rank = ?"); params.push(patch.specRank); }
  if (patch.specBranch !== undefined) { sets.push("spec_branch = ?"); params.push(patch.specBranch); }
  if (patch.specFile !== undefined) { sets.push("spec_file = ?"); params.push(patch.specFile); }
  if (patch.releaseId !== undefined) { sets.push("release_id = ?"); params.push(patch.releaseId); }
  // Lane change: land at the END of the target lane (manual reorder can fine-tune).
  if (patch.status !== undefined) {
    const nextPos = db.get<{ m: number | null }>("SELECT MAX(position) AS m FROM issues WHERE status = ? AND id != ?", patch.status, id)?.m ?? 0;
    sets.push("status = ?", "position = ?");
    params.push(patch.status, nextPos + 1);
  }
  if (sets.length === 0) return getIssue(db, id);
  sets.push("updated_at = ?");
  emitBoard({ type: "board.changed", reason: "issue.updated", issueId: id, timestamp: Date.now() });
  params.push(Date.now(), id);
  db.run("UPDATE issues SET " + sets.join(", ") + " WHERE id = ?", ...params);
  // Activity (derived read projection): record the key state transitions as a
  // side effect of the real update. A status change is the moved/reviewed/merged
  // signal; a spec write is the architect's classification. Both are issue- and
  // project-scoped so they land in the per-project changelog.
  if (patch.status !== undefined) {
    logActivity(db, {
      ...(actor ?? SYSTEM_ACTOR), action: "issue.moved",
      summary: `moved issue #${id} to ${patch.status}`,
      issueId: id,
    });
  }
  if (patch.spec !== undefined) {
    logActivity(db, {
      ...(actor ?? SYSTEM_ACTOR), action: "issue.spec_written",
      summary: `spec written for issue #${id}`,
      issueId: id,
    });
  }
  // Deterministic assignment (the manager never assigns): writing a spec rank
  // routes the TODO issue to its rank's developer (junior → junior agent,
  // senior → senior developer) in the same write. Covers every caller — the MCP
  // update_issue tool (archi's spec write) and the dashboard's PATCH route.
  if (patch.specRank !== undefined) enforceRankAssignment(db, id);
  return getIssue(db, id);
}

/**
 * Persist a manual lane order: assigns position = index for each id in order.
 * Only touches issues in the given status; ids in other lanes are ignored.
 * Returns the number of issues reordered.
 */
export function reorderIssues(db: Db, status: IssueStatus, orderedIds: number[]): number {
  let n = 0;
  db.run("BEGIN");
  try {
    orderedIds.forEach((id, idx) => {
      const r = db.run("UPDATE issues SET position = ?, updated_at = ? WHERE id = ? AND status = ?", idx + 1, Date.now(), id, status);
      if (r.changes > 0) n += 1;
    });
    // Compact the rest of the lane: any issue in this status NOT in orderedIds
    // lands after the reordered items (stable by old position, then recency).
    // This keeps a filter-hidden card from jumping above a user's explicit order.
    const rest = db.query<{ id: number }>(
      "SELECT id FROM issues WHERE status = ? AND id NOT IN (" + orderedIds.map(() => "?").join(", ") + ") ORDER BY position ASC, updated_at DESC",
      status, ...orderedIds,
    );
    rest.forEach((row, idx) => {
      db.run("UPDATE issues SET position = ?, updated_at = ? WHERE id = ?", orderedIds.length + idx + 1, Date.now(), row.id);
    });
    db.run("COMMIT");
  } catch (e) {
    db.run("ROLLBACK");
    throw e;
  }
  return n;
}

export function updateIssueStatus(db: Db, id: number, status: IssueStatus, actor?: ActivityActor): Issue | undefined {
  return updateIssue(db, id, { status }, actor);
}

export function assignIssue(db: Db, id: number, assigneeId: number): Issue | undefined {
  return updateIssue(db, id, { assigneeId });
}

/**
 * Deterministic spec-rank → developer mapping (the manager never assigns): the
 * architect's junior/senior classification decides the implementer — junior
 * work routes to the junior agent, senior work to the senior developer. Pure
 * lookup, no LLM judgment.
 */
export function developerForRank(db: Db, rank: "junior" | "senior"): number | null {
  const role = rank === "junior" ? "junior" : "developer";
  // Least-loaded agent of the rank: fewest open (todo + in_progress) items
  // deterministically wins, ties break to the lowest id. With multiple juniors
  // (juniorbot, pebble) or seniors (devon, rex) this spreads the queue across
  // the personas instead of always picking the first.
  return db.get<{ id: number }>(
    "SELECT u.id FROM users u WHERE u.role = ? AND u.kind = 'agent' " +
      "ORDER BY (SELECT COUNT(*) FROM issues i WHERE i.assignee_id = u.id AND i.status IN ('todo','in_progress')) ASC, u.id ASC LIMIT 1",
    role,
  )?.id ?? null;
}

/**
 * Deterministic spec-rank → documentation agent mapping (mirrors developerForRank):
 * doc work is classified junior/senior, but DocBot is classified SENIOR and is the
 * sole doc agent, so it picks up BOTH junior and senior doc work. Returns the
 * least-loaded documentation-role agent, or null when none exists.
 */
export function documentationForRank(db: Db, _rank: "junior" | "senior"): number | null {
  // DocBot is senior and the only documentation persona — it takes every rank.
  // Least-loaded pick keeps the resolver future-proof if more doc agents appear.
  return db.get<{ id: number }>(
    "SELECT u.id FROM users u WHERE u.role = 'documentation' AND u.kind = 'agent' " +
      "ORDER BY (SELECT COUNT(*) FROM issues i WHERE i.assignee_id = u.id AND i.status IN ('todo','in_progress')) ASC, u.id ASC LIMIT 1",
  )?.id ?? null;
}

/** True when the issue carries the documentation label (doc work, not feature work). */
export function isDocumentationWork(db: Db, id: number): boolean {
  const issue = db.get<{ labels: string }>("SELECT labels FROM issues WHERE id = ?", id);
  return issue != null && safeParseLabels(issue.labels).includes("documentation");
}

/**
 * Enforce the deterministic assignment invariant: a TODO issue with a spec rank
 * must be assigned to the agent its rank maps to (junior → junior agent,
 * senior → senior developer). Documentation work (labeled 'documentation')
 * routes to the doc agent instead — DocBot is senior and takes both ranks.
 * Returns the assignee id after enforcement (possibly newly assigned), or null
 * when the issue has no rank / no matching agent exists. Only TODO is touched:
 * in_progress/review keep their assignee by design (rework items, junior→senior
 * escalations, and continuation runs must not be bounced back to the rank's
 * default developer mid-flight).
 */
export function enforceRankAssignment(db: Db, id: number): number | null {
  const issue = db.get<{ id: number; assignee_id: number | null; spec_rank: string | null; status: string; labels: string }>(
    "SELECT id, assignee_id, spec_rank, status, labels FROM issues WHERE id = ?", id,
  );
  if (!issue || (issue.spec_rank !== "junior" && issue.spec_rank !== "senior")) return null;
  if (issue.status !== "todo") return issue.assignee_id;
  const isDoc = issue.labels != null && safeParseLabels(issue.labels).includes("documentation");
  const target = isDoc ? documentationForRank(db, issue.spec_rank) : developerForRank(db, issue.spec_rank);
  if (target == null) return issue.assignee_id;
  if (issue.assignee_id !== target) assignIssue(db, id, target);
  return target;
}

/**
 * True when the issue is a junior-ranked TODO held by a senior-role agent with
 * no non-junior open work — i.e. a legitimate senior fallback hold (see
 * enforceSeniorFallback). The rank SWEEP uses this to skip such items so the
 * fallback is not stolen back on the next poll; the pure enforceRankAssignment
 * itself always routes by rank (a spec write re-classifies immediately). The
 * hold expires as soon as the senior gains its own (non-junior) work.
 * Documentation work routes to the doc agent (senior DocBot), never to a
 * developer, so it is never a senior-fallback hold either.
 */
export function isSeniorFallbackHold(db: Db, id: number): boolean {
  const issue = db.get<{ assignee_id: number | null; spec_rank: string | null; labels: string }>(
    "SELECT assignee_id, spec_rank, labels FROM issues WHERE id = ?", id,
  );
  if (!issue || issue.spec_rank !== "junior" || issue.assignee_id == null) return false;
  if (issue.labels != null && safeParseLabels(issue.labels).includes("documentation")) return false;
  const holder = db.get<{ role: string }>("SELECT role FROM users WHERE id = ?", issue.assignee_id);
  if (holder?.role !== "developer") return false;
  const nonJuniorOpen =
    db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM issues WHERE assignee_id = ? AND status IN ('todo','in_progress') AND COALESCE(spec_rank,'') != 'junior'",
      issue.assignee_id,
    )?.n ?? 0;
  return nonJuniorOpen === 0;
}

/**
 * Senior fallback (idle seniors may take junior work): every senior-role agent
 * with ZERO open items is offered the oldest eligible junior-ranked TODO (spec'd,
 * in a git-backed project, unclaimed, not already held by another senior). Once a
 * senior holds a fallback item it is no longer zero-loaded, so the offer is
 * serial — one junior item at a time, released back when the senior gains its
 * own work (enforceRankAssignment's carve-out). busyEmails (live sessions) are
 * "otherwise occupied" and never offered. Returns the number of items assigned.
 */
export function enforceSeniorFallback(db: Db, busyEmails: Set<string> = new Set()): number {
  let assigned = 0;
  for (const senior of db.query<{ id: number }>(
    "SELECT u.id FROM users u WHERE u.role = 'developer' AND u.kind = 'agent' " +
      "AND (SELECT COUNT(*) FROM issues i WHERE i.assignee_id = u.id AND i.status IN ('todo','in_progress')) = 0",
  )) {
    const email = db.get<{ email: string }>("SELECT email FROM users WHERE id = ?", senior.id)?.email;
    if (email != null && busyEmails.has(email)) continue;
    const pick = db.get<{ id: number }>(
      "SELECT i.id FROM issues i JOIN projects p ON p.id = i.project_id " +
        "WHERE i.status = 'todo' AND i.spec_rank = 'junior' AND (i.spec IS NOT NULL AND i.spec != '') " +
        "AND i.claimed_by IS NULL AND p.git_repo IS NOT NULL " +
        "AND i.assignee_id NOT IN (SELECT u.id FROM users u WHERE u.role = 'developer' AND u.kind = 'agent') " +
        "ORDER BY CASE i.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, i.created_at ASC LIMIT 1",
    );
    if (!pick) break;
    assignIssue(db, pick.id, senior.id);
    console.log("[rank] senior fallback: " + email + " picked up junior issue " + pick.id);
    assigned++;
  }
  return assigned;
}

/**
 * Deterministically route a merged issue's lane (issue #47). The deploy lane is
 * a state transition that ONLY a successful, verified merge may cause: a
 * deployable project's merged issue lands in 'deploy' (owned by the
 * deterministic deploy-runner — the implementer stays the assignee for
 * attribution, the runner closes it when shipped), otherwise it goes straight
 * to 'done'. Agents never judge the lane by hand.
 */
export function routeMergedIssue(
  db: Db,
  id: number,
  _opts: { deployable: boolean },
): Issue | undefined {
  const issue = getIssue(db, id);
  if (!issue) return undefined;
  // Deploy lane retired (2026-12): deploys are automatic via k8s/Flux image
  // automation, so a merged issue is done at merge regardless of project
  // deployability. `_opts.deployable` is kept for call-site compatibility.
  return updateIssue(db, id, { status: "done" });
}

/**
 * A merged issue may not be manually swept OUT of its deterministic lane by a
 * later status edit, and no hand-written transition may enter 'deploy' (only a
 * verified merge may). If the issue currently sits in 'deploy' (only reachable
 * via merge), reject any agent-driven transition to another column.
 *
 * Backlog lane (architect-feature suggestions): a backlog item is the human
 * operator's staging area. It can ONLY be moved to 'todo' ("set in motion"), and
 * ONLY by the human operator — i.e. a sessionless web request (actorRole null).
 * Agent sessions (the MCP tools pass an actorRole) must never move backlog items:
 * the human decides what leaves the backlog and enters the pipeline.
 */
export function canEditStatus(db: Db, id: number, next: IssueStatus, opts: { actorRole?: string } = {}): boolean {
  if (next === "deploy") return false; // only a verified merge enters deploy
  const cur = getIssue(db, id);
  if (!cur) return true;
  // A merged, deployable issue sits in 'deploy' until shipped+verified. The
  // ONLY exit from the deploy lane is the deterministic shipping-completion
  // (deploy -> done) performed by the deploy-runner after a successful deploy;
  // agents must not drag it back into the pipeline.
  if (cur.status === "deploy") return next === "done";
  // Backlog: only the human operator may move it to todo (see above).
  if (cur.status === "backlog") {
    return next === "todo" && opts.actorRole == null;
  }
  return true;
}

export {
  UNASSIGNED_THRESHOLD,
  getUnassignedTrack,
  clearUnassignedTrack,
  tickUnassigned,
  type UnassignedTrackRow,
} from "./unassigned-tracking.js";
export {
  subscribeBoard,
  emitBoard,
  type BoardEvent,
  type BoardChangeReason,
} from "./board-events.js";

// Issue watchers / subscription (issue #389): a user (or agent) can follow a
// specific issue and see its activity in a personal "Following" view. Pure
// additive metadata — never mutates the issue, board, or the activity feed.
export {
  addWatcher,
  removeWatcher,
  listWatcherUserIds,
  isWatching,
  listWatchedIssueIds,
  aggregateFollowing,
  FOLLOWING_ACTIVITY_LIMIT,
  type FollowingEntry,
} from "./watchers.js";

// Reusable issue templates (architect feature): a pure, unit-tested helper that
// resolves a template id into pre-filled issue fields. Additive metadata only —
// no change to issue storage or board behavior.
export {
  applyTemplate,
  templateIds,
  listTemplates,
  type IssueTemplate,
  type IssueTemplates,
  type PreFilledIssue,
  type IssuePriority,
} from "./templates.js";

// Color-coded issue labels/tags (architect feature #302): a single predefined
// catalog of label keys with stable name -> color, shared by the API and web so
// chips render identically everywhere. Unknown keys fall back to a neutral chip.
export {
  LABEL_CATALOG,
  UNKNOWN_LABEL_COLOR,
  labelMeta,
  labelColor,
  isValidLabel,
  sanitizeLabels,
  matchesAllLabels,
  type LabelDef,
} from "./labels.js";

// Recurring scheduled issues (architect feature #321): a template configured
// with a cadence that a deterministic scheduler sweep materializes into a new
// issue on each due date (pausable, no duplicate runs).
export {
  listRecurrences,
  getRecurrence,
  createRecurrence,
  updateRecurrence,
  pauseRecurrence,
  resumeRecurrence,
  deleteRecurrence,
  sweepRecurrences,
  type Recurrence,
  type RecurrenceInput,
  type RecurrenceUpdate,
  type RecurrenceMaterialization,
} from "./recurrences.js";

// Pure next-occurrence scheduler helper (DST-safe, timezone-aware). Exported
// for tests and the web UI's next-run preview.
export {
  nextOccurrence,
  cadenceLabel,
  isCadence,
  defaultTimezone,
  CADENCES,
  type Cadence,
} from "./recurrence.js";

// Guarded import of issues from CSV/JSON (architect feature #367): a pure
// parser/validator (parseImport) plus importIssues, which creates each valid
// parsed row via the existing createIssue path so templates/soft-delete/
// activity-feed semantics are unchanged. Additive — export, board, templates
// and issue flows are untouched.
export {
  parseImport,
  IMPORT_STATUSES,
  IMPORT_PRIORITIES,
  IMPORT_RANKS,
  type ImportFormat,
  type ImportContext,
  type ImportIssueSpec,
  type ImportRowResult,
  type ImportParseResult,
  type ImportIssueResult,
  type ImportIssuesOutput,
} from "./import.js";

// Saved named board views (architect feature #344): a pure view-spec
// serializer + a per-project CRUD store. Additive metadata only — saving or
// applying a view never mutates issues, labels, templates, or board state.
export {
  buildView,
  parseView,
  type ViewSpec,
} from "./view.js";
export {
  listViews,
  getView,
  createView,
  renameView,
  deleteView,
  type SavedView,
  type CreateViewInput,
  type ViewResult,
} from "./views.js";

export interface BoardColumn { status: IssueStatus; title: string; issues: Issue[]; }
export interface Board {
  projectId: number | null;
  columns: BoardColumn[];
}

const COLUMNS: { status: IssueStatus; title: string }[] = [
  { status: "backlog", title: "Backlog" },
  { status: "todo", title: "To do" },
  { status: "in_progress", title: "In progress" },
  { status: "review", title: "In review" },
  { status: "deploy", title: "Deploy" },
  { status: "done", title: "Done" },
];

// The done lane can grow without bound as the project ships (issue #157).
// Since these items are already completed, there is no value in rendering an
// unbounded history on the board — the done column shows at most this many of
// the MOST RECENTLY completed items. The full history still lives in the DB
// and is queryable; only the board's display is capped.
const DONE_LIMIT = 10;

/** Kanban board: issues grouped into columns, optionally scoped to a project. */
export function listBoard(db: Db, projectId?: number, opts?: { priority?: string; assigneeId?: number; label?: string; includeDone?: boolean }): Board {
  const all = listIssues(db, { projectId: projectId ?? undefined, ...opts });
  // Done column is excluded by default for agents (low-signal noise); callers
  // that need it (e.g. the web board UI) pass includeDone: true explicitly.
  const includeDone = opts?.includeDone === true;
  const cols = includeDone ? COLUMNS : COLUMNS.filter((col) => col.status !== "done");
  return {
    projectId: projectId ?? null,
    columns: cols.map((col) => {
      const issues = all.filter((i) => i.status === col.status);
      // Done column: newest-first so the most recently completed items are at
      // the top and visible without scrolling (issue #92), and capped to the
      // DONE_LIMIT most recent so the lane doesn't grow without bound (issue
      // #157).
      if (col.status === "done") {
        return { status: col.status, title: col.title, issues: [...issues].reverse().slice(0, DONE_LIMIT) };
      }
      return { status: col.status, title: col.title, issues };
    }),
  };
}
