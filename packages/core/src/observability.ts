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
  return db.get<SessionRow>("SELECT * FROM sessions WHERE id = ?", r.lastInsertRowid)!;
}

/** Refresh a session's persisted last-seen (heartbeats + any authenticated call). */
export function touchSession(db: Db, token: string, at: number = Date.now()): void {
  db.run("UPDATE sessions SET last_seen_at = ? WHERE token = ? AND status = 'active'", at, token);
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
  return db.query<SessionRow>(
    activeOnly
      ? "SELECT * FROM sessions WHERE status='active' ORDER BY started_at DESC LIMIT ?"
      : "SELECT * FROM sessions ORDER BY started_at DESC LIMIT ?",
    limit,
  );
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
    issues: one("SELECT COUNT(*) n FROM issues"),
    openIssues: one("SELECT COUNT(*) n FROM issues WHERE status != 'done'"),
    messages: one("SELECT COUNT(*) n FROM messages"),
    messagesToday: one("SELECT COUNT(*) n FROM messages WHERE created_at >= ?", Date.now() - 24 * 3600 * 1000),
    activeAgents: one("SELECT COUNT(*) n FROM sessions WHERE status='active'"),
  };
}
