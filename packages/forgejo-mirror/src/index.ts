import type { Db, IssueStatus } from "@collective/core";
import type { ForgejoIssue } from "@collective/gitproviders";

/**
 * Forgejo canonical work store — local mirror (Spec 07).
 *
 * Forgejo is the source of truth for *work*: issues, labels (priority), due
 * dates, assignees, milestones, reviews, CI. The Collective owns the *runtime*:
 * the deploy lane, in-lane ordering, live sessions, agent config and the board
 * as a DERIVED VIEW.
 *
 * This package is the migration's step 1 (sync layer): a read-only, rebuildable
 * mirror of Forgejo issues stored in a local `issues_mirror` table. It runs
 * beside the current DB. The board columns are derived from mirror state, and
 * because the mirror is local the deterministic peek gate keeps working when
 * Forgejo is briefly unreachable (acceptance #4).
 *
 * The mirror is NEVER edited as ground truth — it is rebuilt on every sync tick.
 * Local-only fields (deploy_lane, position) are set on mirror rows directly.
 */

export interface MirrorRow {
  id: number;
  owner: string;
  repo: string;
  forgejo_number: number;
  project_id: number | null;
  title: string;
  body: string;
  state: "open" | "closed";
  labels: string[];
  assignees: string[];
  due_date: number | null;
  milestone_id: number | null;
  milestone_title: string | null;
  comments: number;
  html_url: string;
  forgejo_created_at: number;
  forgejo_updated_at: number;
  position: number;
  deploy_lane: number;
  synced_at: number;
}

interface MirrorRowRaw {
  id: number;
  owner: string;
  repo: string;
  forgejo_number: number;
  project_id: number | null;
  title: string;
  body: string;
  state: "open" | "closed";
  labels: string;
  assignees: string;
  due_date: number | null;
  milestone_id: number | null;
  milestone_title: string | null;
  comments: number;
  html_url: string;
  forgejo_created_at: number;
  forgejo_updated_at: number;
  position: number;
  deploy_lane: number;
  synced_at: number;
}

function parseArr(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function rowToMirror(r: MirrorRowRaw): MirrorRow {
  return {
    ...r,
    labels: parseArr(r.labels),
    assignees: parseArr(r.assignees),
  };
}

/** The minimal issue surface a sync source must expose (ForgejoProvider has it). */
export interface IssueMirrorSource {
  listIssues(owner: string, repo: string, opts?: { state?: "open" | "closed" | "all"; since?: string | number; limit?: number }): Promise<ForgejoIssue[]>;
}

export interface SyncOptions {
  owner: string;
  repo: string;
  projectId?: number | null;
  /** Incremental: only fetch issues updated since this time (ms). */
  since?: number;
  /** When true, prune mirror rows for issues Forgejo no longer returns. */
  prune?: boolean;
}

export interface SyncResult {
  owner: string;
  repo: string;
  upserted: number;
  pruned: number;
  total: number;
  since: number | null;
  syncedAt: number;
}

export function getMirrorIssue(db: Db, owner: string, repo: string, forgejoNumber: number): MirrorRow | undefined {
  const raw = db.get<MirrorRowRaw>(
    "SELECT * FROM issues_mirror WHERE owner = ? AND repo = ? AND forgejo_number = ?",
    owner, repo, forgejoNumber,
  );
  return raw ? rowToMirror(raw) : undefined;
}

export function listMirrorIssues(db: Db, opts: { owner?: string; repo?: string } = {}): MirrorRow[] {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.owner != null) { where.push("owner = ?"); params.push(opts.owner); }
  if (opts.repo != null) { where.push("repo = ?"); params.push(opts.repo); }
  const sql = "SELECT * FROM issues_mirror" + (where.length ? " WHERE " + where.join(" AND ") : "") + " ORDER BY position ASC, forgejo_number ASC";
  return db.query<MirrorRowRaw>(sql, ...params).map(rowToMirror);
}

/** Time (ms) of the most recent sync for a repo, or 0 if never synced. */
export function lastSyncAt(db: Db, owner: string, repo: string): number {
  return db.get<{ m: number | null }>(
    "SELECT MAX(synced_at) AS m FROM issues_mirror WHERE owner = ? AND repo = ?", owner, repo,
  )?.m ?? 0;
}

/**
 * Poll Forgejo and upsert every issue into the local mirror. Incremental via
 * `since` (pass lastSyncAt for the next tick). Rebuilt, never edited as truth.
 * `source.listIssues` may be async (real Forgejo is a network call); the mirror
 * write itself is a fast local SQLite upsert.
 */
export async function syncIssues(db: Db, source: IssueMirrorSource, opts: SyncOptions): Promise<SyncResult> {
  const { owner, repo } = opts;
  const since = opts.since ?? null;
  const syncedAt = Date.now();
  // `all` + since covers open AND recently-closed issues on an incremental tick;
  // a full sync (no since) also pulls the whole history so closed work lands too.
  const issueList = await source.listIssues(owner, repo, {
    state: "all",
    since: since ?? undefined,
  });
  let upserted = 0;
  for (const issue of issueList) {
    const existing = getMirrorIssue(db, owner, repo, issue.number);
    db.run(
      `INSERT INTO issues_mirror
        (owner, repo, forgejo_number, project_id, title, body, state, labels, assignees,
         due_date, milestone_id, milestone_title, comments, html_url,
         forgejo_created_at, forgejo_updated_at, position, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(owner, repo, forgejo_number) DO UPDATE SET
         title = excluded.title,
         body = excluded.body,
         state = excluded.state,
         labels = excluded.labels,
         assignees = excluded.assignees,
         due_date = excluded.due_date,
         milestone_id = excluded.milestone_id,
         milestone_title = excluded.milestone_title,
         comments = excluded.comments,
         html_url = excluded.html_url,
         forgejo_created_at = excluded.forgejo_created_at,
         forgejo_updated_at = excluded.forgejo_updated_at,
         synced_at = excluded.synced_at`,
      owner, repo, issue.number, opts.projectId ?? null, issue.title, issue.body, issue.state,
      JSON.stringify(issue.labels), JSON.stringify(issue.assignees), issue.dueDate,
      issue.milestoneId, issue.milestoneTitle, issue.comments, issue.htmlUrl,
      issue.createdAt, issue.updatedAt,
      existing?.position ?? issue.number, syncedAt,
    );
    upserted += 1;
  }

  let pruned = 0;
  if (opts.prune && issueList.length > 0) {
    const present = new Set(issueList.map((i) => i.number));
    for (const row of listMirrorIssues(db, { owner, repo })) {
      if (!present.has(row.forgejo_number)) {
        db.run("DELETE FROM issues_mirror WHERE id = ?", row.id);
        pruned += 1;
      }
    }
  }

  return {
    owner, repo, upserted, pruned,
    total: listMirrorIssues(db, { owner, repo }).length,
    since, syncedAt,
  };
}

/**
 * Derive the board column for a mirror row purely from Forgejo state + the
 * local deploy-lane flag (Forgejo cannot express "merged but not deployed").
 *
 *   deploy_lane        -> deploy   (local runtime state)
 *   closed             -> done
 *   label "in-review"  -> review   (PR open on the linked issue)
 *   assigned / "wip"   -> in_progress
 *   otherwise          -> todo
 */
export function deriveColumn(row: Pick<MirrorRow, "deploy_lane" | "state" | "labels" | "assignees">): IssueStatus {
  if (row.deploy_lane) return "deploy";
  if (row.state === "closed") return "done";
  if (row.labels.includes("in-review") || row.labels.includes("review")) return "review";
  if (row.assignees.length > 0 || row.labels.includes("in-progress") || row.labels.includes("wip")) return "in_progress";
  return "todo";
}

export interface MirrorBoardColumn { status: IssueStatus; title: string; issues: MirrorRow[]; }
export interface MirrorBoard { owner: string; repo: string; columns: MirrorBoardColumn[]; }

const MIRROR_COLUMNS: { status: IssueStatus; title: string }[] = [
  { status: "todo", title: "To do" },
  { status: "in_progress", title: "In progress" },
  { status: "review", title: "In review" },
  { status: "deploy", title: "Deploy" },
  { status: "done", title: "Done" },
];

/** Derived board from the LOCAL mirror — no Forgejo round-trip, so it works offline. */
export function listMirrorBoard(db: Db, opts: { owner: string; repo: string }): MirrorBoard {
  const issues = listMirrorIssues(db, opts);
  const byColumn = new Map<IssueStatus, MirrorRow[]>();
  for (const row of issues) {
    const col = deriveColumn(row);
    byColumn.set(col, [...(byColumn.get(col) ?? []), row]);
  }
  return {
    owner: opts.owner,
    repo: opts.repo,
    columns: MIRROR_COLUMNS.map((col) => ({ status: col.status, title: col.title, issues: byColumn.get(col.status) ?? [] })),
  };
}

export interface MirrorLocalPatch {
  projectId?: number | null;
  deployLane?: boolean;
  position?: number;
}

/** Set local-only fields on a mirror row (runtime state, never written to Forgejo). */
export function setMirrorLocal(db: Db, owner: string, repo: string, forgejoNumber: number, patch: MirrorLocalPatch): MirrorRow | undefined {
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.projectId !== undefined) { sets.push("project_id = ?"); params.push(patch.projectId); }
  if (patch.deployLane !== undefined) { sets.push("deploy_lane = ?"); params.push(patch.deployLane ? 1 : 0); }
  if (patch.position !== undefined) { sets.push("position = ?"); params.push(patch.position); }
  if (sets.length === 0) return getMirrorIssue(db, owner, repo, forgejoNumber);
  params.push(owner, repo, forgejoNumber);
  db.run(`UPDATE issues_mirror SET ${sets.join(", ")} WHERE owner = ? AND repo = ? AND forgejo_number = ?`, ...params);
  return getMirrorIssue(db, owner, repo, forgejoNumber);
}

export interface Ghost {
  owner: string;
  repo: string;
  forgejo_number: number;
  title: string;
  reason: "missing_in_forgejo" | "closed_in_forgejo" | "open_in_forgejo";
}

/**
 * Stuck-work reconciliation (migration step 6): compare the mirror to a fresh
 * Forgejo listing and flag ghosts. Catches the divergence class that used to
 * burn GPUs overnight (ghost PRs / issues the DB thought were open but Forgejo
 * had already closed/merged). Agents reconcile from this instead of retrying.
 */
export async function reconcileGhosts(db: Db, source: IssueMirrorSource, opts: { owner: string; repo: string }): Promise<Ghost[]> {
  const { owner, repo } = opts;
  const current = await source.listIssues(owner, repo, { state: "all" });
  const byNumber = new Map(current.map((i) => [i.number, i]));
  const ghosts: Ghost[] = [];

  for (const row of listMirrorIssues(db, { owner, repo })) {
    const live = byNumber.get(row.forgejo_number);
    if (!live) {
      ghosts.push({ owner, repo, forgejo_number: row.forgejo_number, title: row.title, reason: "missing_in_forgejo" });
      continue;
    }
    if (row.state === "open" && live.state === "closed") {
      ghosts.push({ owner, repo, forgejo_number: row.forgejo_number, title: row.title, reason: "closed_in_forgejo" });
    } else if (row.state === "closed" && live.state === "open") {
      ghosts.push({ owner, repo, forgejo_number: row.forgejo_number, title: row.title, reason: "open_in_forgejo" });
    }
  }
  return ghosts;
}

/** Reconcile mirror rows against Forgejo and apply the fix (mark closed / prune missing). */
export function applyReconciliation(db: Db, ghosts: Ghost[]): number {
  let n = 0;
  for (const g of ghosts) {
    if (g.reason === "closed_in_forgejo") {
      const r = db.run(
        "UPDATE issues_mirror SET state = 'closed', synced_at = ? WHERE owner = ? AND repo = ? AND forgejo_number = ?",
        Date.now(), g.owner, g.repo, g.forgejo_number,
      );
      n += r.changes;
    } else if (g.reason === "missing_in_forgejo") {
      const r = db.run("DELETE FROM issues_mirror WHERE owner = ? AND repo = ? AND forgejo_number = ?", g.owner, g.repo, g.forgejo_number);
      n += r.changes;
    }
  }
  return n;
}
