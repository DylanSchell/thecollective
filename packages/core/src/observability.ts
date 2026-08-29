import type { Db } from "./db.js";
import type { Activity, SessionRow } from "./types.js";

const now = () => Date.now();

export function logActivity(db: Db, a: { actorId: number; actorEmail?: string | null; actorRole?: string | null; action: string; summary?: string }): void {
  db.run(
    "INSERT INTO activity (actor_id, actor_email, actor_role, action, summary, created_at) VALUES (?,?,?,?,?,?)",
    a.actorId, a.actorEmail ?? null, a.actorRole ?? null, a.action, a.summary ?? "", now(),
  );
}

export function listActivity(db: Db, limit = 50): Activity[] {
  return db.query<Activity>("SELECT * FROM activity ORDER BY id DESC LIMIT ?", limit);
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
    "(trace IS NOT NULL AND trace != '') AS has_trace FROM sessions";
  return (db.query<SessionRow & { has_trace: number | boolean }>(
    activeOnly
      ? cols + " WHERE status='active' ORDER BY started_at DESC LIMIT ?"
      : cols + " ORDER BY started_at DESC LIMIT ?",
    limit,
  ) as unknown as SessionRow[]).map((s) => ({ ...s, has_trace: Boolean(s.has_trace) }));
}

/** Store (or clear) the recorded pi trace body for a session. */
export function setSessionTrace(db: Db, token: string, trace: string | null): void {
  db.run("UPDATE sessions SET trace = ? WHERE token = ?", trace, token);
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
