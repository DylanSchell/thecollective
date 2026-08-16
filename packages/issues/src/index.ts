import type { Db, Issue, IssuePriority, IssueStatus } from "@collective/core";

export function listIssues(db: Db, opts?: { projectId?: number; assigneeId?: number; status?: string }): Issue[] {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts?.projectId != null) { where.push("project_id = ?"); params.push(opts.projectId); }
  if (opts?.assigneeId != null) { where.push("assignee_id = ?"); params.push(opts.assigneeId); }
  if (opts?.status != null) { where.push("status = ?"); params.push(opts.status); }
  const sql = "SELECT * FROM issues" + (where.length ? " WHERE " + where.join(" AND ") : "") + " ORDER BY updated_at DESC";
  return db.query<Issue>(sql, ...params);
}

export function getIssue(db: Db, id: number): Issue | undefined {
  return db.get<Issue>("SELECT * FROM issues WHERE id = ?", id);
}

export function createIssue(
  db: Db,
  opts: { projectId?: number; title: string; description?: string; priority?: IssuePriority; assigneeId?: number },
): Issue {
  const now = Date.now();
  const { lastInsertRowid } = db.run(
    "INSERT INTO issues (project_id, title, description, status, priority, assignee_id, created_at, updated_at) VALUES (?, ?, ?, 'todo', ?, ?, ?, ?)",
    opts.projectId ?? null, opts.title, opts.description ?? "", opts.priority ?? "medium",
    opts.assigneeId ?? null, now, now,
  );
  return db.get<Issue>("SELECT * FROM issues WHERE id = ?", lastInsertRowid)!;
}

export function updateIssueStatus(db: Db, id: number, status: IssueStatus): Issue | undefined {
  db.run("UPDATE issues SET status = ?, updated_at = ? WHERE id = ?", status, Date.now(), id);
  return db.get<Issue>("SELECT * FROM issues WHERE id = ?", id);
}

export function assignIssue(db: Db, id: number, assigneeId: number): Issue | undefined {
  db.run("UPDATE issues SET assignee_id = ?, updated_at = ? WHERE id = ?", assigneeId, Date.now(), id);
  return db.get<Issue>("SELECT * FROM issues WHERE id = ?", id);
}

export interface BoardColumn { status: IssueStatus; title: string; issues: Issue[]; }
export interface Board {
  projectId: number | null;
  columns: BoardColumn[];
}

const COLUMNS: { status: IssueStatus; title: string }[] = [
  { status: "todo", title: "To do" },
  { status: "in_progress", title: "In progress" },
  { status: "review", title: "In review" },
  { status: "done", title: "Done" },
];

/** Kanban board: issues grouped into columns, optionally scoped to a project. */
export function listBoard(db: Db, projectId?: number): Board {
  const all = listIssues(db, projectId != null ? { projectId } : undefined);
  return {
    projectId: projectId ?? null,
    columns: COLUMNS.map((col) => ({
      status: col.status,
      title: col.title,
      issues: all.filter((i) => i.status === col.status),
    })),
  };
}
