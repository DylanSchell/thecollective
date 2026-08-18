import type { Db, Issue, IssuePriority, IssueStatus } from "@collective/core";

interface IssueRow {
  id: number; project_id: number | null; title: string; description: string;
  status: string; priority: string; assignee_id: number | null;
  labels: string; due_date: number | null;
  created_at: number; updated_at: number;
}

function rowToIssue(row: IssueRow): Issue {
  return {
    id: row.id, project_id: row.project_id, title: row.title, description: row.description,
    status: row.status, priority: row.priority, assignee_id: row.assignee_id,
    labels: safeParseLabels(row.labels), due_date: row.due_date ?? null,
    created_at: row.created_at, updated_at: row.updated_at,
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

function getIssueRow(db: Db, id: number): IssueRow | undefined {
  return db.get<IssueRow>("SELECT * FROM issues WHERE id = ?", id);
}

export function listIssues(
  db: Db,
  opts?: { projectId?: number; assigneeId?: number; status?: string; priority?: string; label?: string },
): Issue[] {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts?.projectId != null) { where.push("project_id = ?"); params.push(opts.projectId); }
  if (opts?.assigneeId != null) { where.push("assignee_id = ?"); params.push(opts.assigneeId); }
  if (opts?.status != null) { where.push("status = ?"); params.push(opts.status); }
  if (opts?.priority != null) { where.push("priority = ?"); params.push(opts.priority); }
  if (opts?.label != null) { where.push("EXISTS (SELECT 1 FROM json_each(issues.labels) WHERE json_each.value = ?)"); params.push(opts.label); }
  const sql = "SELECT * FROM issues" + (where.length ? " WHERE " + where.join(" AND ") : "") + " ORDER BY updated_at DESC";
  return db.query<IssueRow>(sql, ...params).map(rowToIssue);
}

export function getIssue(db: Db, id: number): Issue | undefined {
  const row = getIssueRow(db, id);
  return row ? rowToIssue(row) : undefined;
}

export function createIssue(
  db: Db,
  opts: { projectId?: number; title: string; description?: string; priority?: IssuePriority; assigneeId?: number; labels?: string[]; dueDate?: number },
): Issue {
  const now = Date.now();
  const { lastInsertRowid } = db.run(
    "INSERT INTO issues (project_id, title, description, status, priority, assignee_id, labels, due_date, created_at, updated_at) VALUES (?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?)",
    opts.projectId ?? null, opts.title, opts.description ?? "", opts.priority ?? "medium",
    opts.assigneeId ?? null, JSON.stringify(opts.labels ?? []), opts.dueDate ?? null, now, now,
  );
  return getIssue(db, lastInsertRowid)!;
}

export interface IssueUpdate {
  title?: string;
  description?: string;
  status?: IssueStatus;
  priority?: IssuePriority;
  assigneeId?: number;
  labels?: string[];
  dueDate?: number | null;
}

/** Generic issue update: only the provided fields are changed. */
export function updateIssue(db: Db, id: number, patch: IssueUpdate): Issue | undefined {
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.title !== undefined) { sets.push("title = ?"); params.push(patch.title); }
  if (patch.description !== undefined) { sets.push("description = ?"); params.push(patch.description); }
  if (patch.status !== undefined) { sets.push("status = ?"); params.push(patch.status); }
  if (patch.priority !== undefined) { sets.push("priority = ?"); params.push(patch.priority); }
  if (patch.assigneeId !== undefined) { sets.push("assignee_id = ?"); params.push(patch.assigneeId); }
  if (patch.labels !== undefined) { sets.push("labels = ?"); params.push(JSON.stringify(patch.labels)); }
  if (patch.dueDate !== undefined) { sets.push("due_date = ?"); params.push(patch.dueDate); }
  if (sets.length === 0) return getIssue(db, id);
  sets.push("updated_at = ?");
  params.push(Date.now(), id);
  db.run("UPDATE issues SET " + sets.join(", ") + " WHERE id = ?", ...params);
  return getIssue(db, id);
}

export function updateIssueStatus(db: Db, id: number, status: IssueStatus): Issue | undefined {
  return updateIssue(db, id, { status });
}

export function assignIssue(db: Db, id: number, assigneeId: number): Issue | undefined {
  return updateIssue(db, id, { assigneeId });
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
export function listBoard(db: Db, projectId?: number, opts?: { priority?: string; assigneeId?: number; label?: string }): Board {
  const all = listIssues(db, { projectId: projectId ?? undefined, ...opts });
  return {
    projectId: projectId ?? null,
    columns: COLUMNS.map((col) => ({
      status: col.status,
      title: col.title,
      issues: all.filter((i) => i.status === col.status),
    })),
  };
}
