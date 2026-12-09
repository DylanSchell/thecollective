import type { Db } from "./db.js";
import type { Activity, ActivityActor, SessionRow } from "./types.js";

const now = () => Date.now();

/** Default actor for system-internal transitions that have no human/agent caller. */
export const SYSTEM_ACTOR: ActivityActor = { actorId: 1, actorEmail: "system@thecollective.com", actorRole: "system" };

export interface ActivityInput extends ActivityActor {
  action: string;
  summary?: string;
  projectId?: number | null;
  issueId?: number | null;
}

/**
 * Append an activity entry. The feed is append-only / read-only from the API:
 * there is no endpoint to edit or delete entries — this is the only writer, and
 * it is called as a side effect of the real state transitions. The target
 * project is resolved from the issue when not given (issue -> project is the
 * canonical link), so every issue-scoped entry is also project-scoped for the
 * per-project changelog view.
 */
export function logActivity(db: Db, a: ActivityInput): void {
  let projectId = a.projectId ?? null;
  if (projectId == null && a.issueId != null) {
    projectId = db.get<{ project_id: number | null }>("SELECT project_id FROM issues WHERE id = ?", a.issueId)?.project_id ?? null;
  }
  db.run(
    "INSERT INTO activity (actor_id, actor_email, actor_role, action, summary, project_id, issue_id, created_at) VALUES (?,?,?,?,?,?,?,?)",
    a.actorId, a.actorEmail ?? null, a.actorRole ?? null, a.action, a.summary ?? "", projectId, a.issueId ?? null, now(),
  );
}

export interface ActivityEntry extends Activity {
  /** Project name (joined for the changelog view). */
  project_name?: string | null;
  /** Issue title (joined for the changelog view). */
  issue_title?: string | null;
}

export interface ListActivityOpts {
  limit?: number;
  /** Filter to one project's changelog (null/undefined = global feed). */
  projectId?: number | null;
}

/**
 * Read the activity feed. Pass a projectId to get that project's changelog
 * (the same events filtered to one project). Entries are joined to the current
 * project/issue names so the changelog can render "what shipped / who did it".
 */
export function listActivity(db: Db, opts: number | ListActivityOpts = {}): ActivityEntry[] {
  const { limit, projectId } = typeof opts === "number"
    ? { limit: opts, projectId: undefined }
    : { limit: opts.limit ?? 50, projectId: opts.projectId };
  const where = projectId != null ? "WHERE a.project_id = ?" : "";
  const params: unknown[] = projectId != null ? [projectId, limit] : [limit];
  return db.query<ActivityEntry>(
    "SELECT a.*, p.name AS project_name, i.title AS issue_title FROM activity a " +
      "LEFT JOIN projects p ON p.id = a.project_id " +
      "LEFT JOIN issues i ON i.id = a.issue_id " +
      where + " ORDER BY a.id DESC LIMIT ?",
    ...params,
  );
}

export function startSession(db: Db, s: { identity: string; role: string; token: string }): SessionRow {
  const r = db.run(
    "INSERT INTO sessions (identity, role, token, status, started_at, last_seen_at) VALUES (?,?,?,'active',?,?)",
    s.identity, s.role, s.token, now(), now(),
  );
  const row = db.get<SessionRow & { last_seen_at: number | null }>("SELECT * FROM sessions WHERE id = ?", r.lastInsertRowid)!;
  return { ...row, has_trace: false };
}

/** Refresh a session's persisted last-seen (heartbeats + any authenticated call). */
export function touchSession(db: Db, token: string, at: number = Date.now()): void {
  db.run("UPDATE sessions SET last_seen_at = ? WHERE token = ? AND status = 'active'", at, token);
}

/**
 * Stamp the session's last LLM-token activity (the worker heartbeats its
 * session-file mtime — the file is written on every LLM turn/tool call). The
 * 30-min no-tokens watchdog uses this to kill a worker whose model stream
 * stalled, WITHOUT confusing it with session liveness (heartbeats keep
 * last_seen fresh even while the LLM is stuck).
 */
export function setSessionActivity(db: Db, token: string, at: number): void {
  db.run("UPDATE sessions SET last_activity_at = ? WHERE token = ? AND status = 'active'", at, token);
}

/** End every active session row for an identity (supersede on reconnect). */
export function endSessionsForIdentity(db: Db, identity: string, at: number = Date.now()): void {
  db.run("UPDATE sessions SET status='ended', ended_at=? WHERE identity = ? AND status='active'", at, identity);
}

export function endSessionByToken(db: Db, token: string): void {
  db.run("UPDATE sessions SET status='ended', ended_at=? WHERE token=? AND status='active'", now(), token);
}

/** Mark sessions older than ttlMs as ended (returns the number expired). */
export function expireStaleSessions(db: Db, ttlMs: number, now: number = Date.now()): number {
  const r = db.run(
    "UPDATE sessions SET status='ended', ended_at=? WHERE status='active' AND started_at <= ?",
    now, now - ttlMs,
  );
  return Number(r.changes);
}

export function listSessions(db: Db, limit = 30, activeOnly = false): SessionRow[] {
  // Deliberately select explicit columns (not SELECT *) so the full trace body
  // and the auth token are never shipped in the list payload — only a boolean
  // flag telling the UI which completed sessions have a renderable trace.
  const cols =
    "SELECT id, identity, role, status, started_at, ended_at, last_seen_at, last_activity_at, " +
    "((trace IS NOT NULL AND trace != '') OR has_trace = 1) AS has_trace FROM sessions";
  return (db.query<SessionRow & { has_trace: number | boolean }>(
    activeOnly
      ? cols + " WHERE status='active' ORDER BY started_at DESC LIMIT ?"
      : cols + " ORDER BY started_at DESC LIMIT ?",
    limit,
  ) as unknown as SessionRow[]).map((s) => ({ ...s, has_trace: Boolean(s.has_trace) }));
}

/** Store (or clear) the recorded pi trace body for a session (DB fallback). */
export function setSessionTrace(db: Db, token: string, trace: string | null): void {
  db.run("UPDATE sessions SET trace = ? WHERE token = ?", trace, token);
}

/**
 * Record that the session's trace now lives on disk. Clears the legacy DB body
 * so the ~800MB `trace` column stops growing (the file is the source of truth;
 * reads fall back to the DB only when the file is absent).
 */
export function setSessionTraceOnDisk(db: Db, token: string): void {
  db.run("UPDATE sessions SET trace = NULL, has_trace = 1 WHERE token = ?", token);
}

/** Same as setSessionTraceOnDisk, addressed by session id (migration script). */
export function setSessionTraceOnDiskById(db: Db, id: number): void {
  db.run("UPDATE sessions SET trace = NULL, has_trace = 1 WHERE id = ?", id);
}

/** Read the recorded trace body for a session id (or null when none exists). */
export function getSessionTrace(db: Db, id: number): string | null {
  const row = db.get<{ trace: string | null }>("SELECT trace FROM sessions WHERE id = ?", id);
  const t = row?.trace;
  return t && t.length > 0 ? t : null;
}

export interface UserRow { id: number; name: string; email: string | null; role: string; kind: string; }

export function listUsers(db: Db): UserRow[] {
  return db.query<UserRow>("SELECT id, name, email, role, kind FROM users ORDER BY id");
}

export interface DashboardCounts {
  users: number; agents: number; projects: number; ideas: number;
  issues: number; openIssues: number; messages: number; messagesToday: number; activeAgents: number;
}

export function getCounts(db: Db): DashboardCounts {
  const one = (sql: string, ...p: unknown[]) => db.get<{ n: number }>(sql, ...p)?.n ?? 0;
  return {
    users: one("SELECT COUNT(*) n FROM users"),
    agents: one("SELECT COUNT(*) n FROM users WHERE kind='agent'"),
    projects: one("SELECT COUNT(*) n FROM projects"),
    ideas: one("SELECT COUNT(*) n FROM ideas WHERE status='open'"),
    // Soft-deleted issues (issue #202) are hidden from the counts too.
    issues: one("SELECT COUNT(*) n FROM issues WHERE deleted_at IS NULL"),
    openIssues: one("SELECT COUNT(*) n FROM issues WHERE status != 'done' AND deleted_at IS NULL"),
    messages: one("SELECT COUNT(*) n FROM messages"),
    messagesToday: one("SELECT COUNT(*) n FROM messages WHERE created_at >= ?", Date.now() - 24 * 3600 * 1000),
    activeAgents: one("SELECT COUNT(*) n FROM sessions WHERE status='active'"),
  };
}
