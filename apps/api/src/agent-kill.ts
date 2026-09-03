/**
 * Agent kill (issue #485): end a running agent's session(s) and record a kill
 * tombstone so the dispatcher does NOT immediately respawn the identity
 * mid-task. Pure DB + time helpers so the decision logic is unit-testable in
 * isolation (see agent-kill.test.ts).
 *
 * A "kill" is an operator/manager action surfaced on the live agent roster
 * (#215) and reached implicitly when an in-progress ticket is deleted. It:
 *   1. ends every active persisted session for the identity (so the worker's
 *      next tool call is rejected with 401 and it cannot keep working), and
 *   2. records a tombstone (identity + killed_at) that the dispatcher consults
 *      before relaunching — a freshly-killed identity is held off for the kill
 *      cooldown so the operator's action sticks instead of being undone by an
 *      immediate respawn.
 */
import type { Db } from "@collective/core";

/** Default window (ms) during which a killed identity is not relaunched. */
export const DEFAULT_KILL_COOLDOWN_MS = 15 * 60 * 1000;

/** Result of ending an identity's live sessions. */
export interface KillSessionsResult {
  /** Number of active persisted session rows that were ended. */
  ended: number;
}

/**
 * End every ACTIVE persisted session for the identity (soft end: status ->
 * 'ended', ended_at stamped). This is the durable half of a kill — the API
 * process also drops the in-memory session so a worker's next tool call is
 * rejected immediately. Returns how many sessions were ended.
 */
export function endIdentitySessions(db: Db, identity: string, now = Date.now()): KillSessionsResult {
  const ended = db.run(
    "UPDATE sessions SET status = 'ended', ended_at = ? WHERE identity = ? AND status = 'active'",
    now, identity,
  );
  return { ended: ended.changes };
}

/**
 * Record a kill tombstone for the identity. Idempotent within the cooldown:
 * re-killing an identity that was just killed refreshes the timestamp (an
 * operator re-clicking "Kill" keeps the agent down) rather than accumulating
 * duplicate rows.
 */
export function recordKill(db: Db, identity: string, now = Date.now(), reason = ""): void {
  const recent = db.get<{ id: number; killed_at: number }>(
    "SELECT id, killed_at FROM agent_kills WHERE identity = ? ORDER BY killed_at DESC LIMIT 1",
    identity,
  );
  if (recent) {
    db.run("UPDATE agent_kills SET killed_at = ?, reason = ? WHERE id = ?", now, reason, recent.id);
    return;
  }
  db.run("INSERT INTO agent_kills (identity, killed_at, reason) VALUES (?, ?, ?)", identity, now, reason);
}

/**
 * Whether the identity was killed within the cooldown window (i.e. should be
 * held off from relaunching). Stale tombstones older than the cooldown are
 * ignored — the agent is free to be redispatched again.
 */
export function recentlyKilled(db: Db, identity: string, now = Date.now(), cooldownMs = DEFAULT_KILL_COOLDOWN_MS): boolean {
  const row = db.get<{ killed_at: number }>(
    "SELECT killed_at FROM agent_kills WHERE identity = ? ORDER BY killed_at DESC LIMIT 1",
    identity,
  );
  return row != null && now - row.killed_at < cooldownMs;
}

/** Prune tombstones older than the cooldown (called opportunistically on kill). */
export function pruneStaleKills(db: Db, now = Date.now(), cooldownMs = DEFAULT_KILL_COOLDOWN_MS): void {
  db.run("DELETE FROM agent_kills WHERE killed_at < ?", now - cooldownMs);
}
