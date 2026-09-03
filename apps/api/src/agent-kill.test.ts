import { describe, expect, it, beforeEach } from "bun:test";
import { openDb, SCHEMA_SQL } from "@collective/core";
import {
  endIdentitySessions,
  recordKill,
  recentlyKilled,
  pruneStaleKills,
  DEFAULT_KILL_COOLDOWN_MS,
} from "./agent-kill.js";

const now = 1_000_000_000_000;

function freshDb() {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}

function seedSession(db: ReturnType<typeof freshDb>, identity: string, status = "active") {
  db.run(
    "INSERT INTO sessions (identity, role, status, started_at, last_seen_at) VALUES (?, 'developer', ?, ?, ?)",
    identity, status, now, now,
  );
}

describe("endIdentitySessions", () => {
  let db: ReturnType<typeof freshDb>;

  beforeEach(() => {
    db = freshDb();
  });

  it("ends only active sessions for the given identity", () => {
    seedSession(db, "devon@thecollective.com", "active");
    seedSession(db, "devon@thecollective.com", "ended");
    seedSession(db, "junior@thecollective.com", "active");

    const r = endIdentitySessions(db, "devon@thecollective.com", now);
    expect(r.ended).toBe(1);

    const active = db.query<{ identity: string }>("SELECT identity FROM sessions WHERE status = 'active'");
    expect(active.length).toBe(1);
    expect(active[0].identity).toBe("junior@thecollective.com");
  });

  it("is a no-op when the identity has no active session", () => {
    expect(endIdentitySessions(db, "nobody@thecollective.com", now).ended).toBe(0);
  });
});

describe("recordKill / recentlyKilled", () => {
  let db: ReturnType<typeof freshDb>;

  beforeEach(() => {
    db = freshDb();
  });

  it("marks an identity as killed within the cooldown window", () => {
    recordKill(db, "devon@thecollective.com", now, "operator kill");
    expect(recentlyKilled(db, "devon@thecollective.com", now + 1000)).toBe(true);
  });

  it("is NOT killed after the cooldown elapses", () => {
    recordKill(db, "devon@thecollective.com", now);
    expect(recentlyKilled(db, "devon@thecollective.com", now + DEFAULT_KILL_COOLDOWN_MS)).toBe(false);
  });

  it("an identity with no tombstone is never considered killed", () => {
    expect(recentlyKilled(db, "devon@thecollective.com", now)).toBe(false);
  });

  it("re-killing within the window refreshes rather than duplicating the row", () => {
    recordKill(db, "devon@thecollective.com", now, "first");
    recordKill(db, "devon@thecollective.com", now + 1000, "second");
    const rows = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM agent_kills");
    expect(rows!.n).toBe(1);
    const row = db.get<{ killed_at: number }>("SELECT killed_at FROM agent_kills WHERE identity = 'devon@thecollective.com'");
    expect(row!.killed_at).toBe(now + 1000);
  });
});

describe("pruneStaleKills", () => {
  it("removes tombstones older than the cooldown", () => {
    const db = freshDb();
    recordKill(db, "old@thecollective.com", now - DEFAULT_KILL_COOLDOWN_MS - 1000);
    recordKill(db, "fresh@thecollective.com", now - 1000);
    pruneStaleKills(db, now);
    const rows = db.query<{ identity: string }>("SELECT identity FROM agent_kills");
    expect(rows.length).toBe(1);
    expect(rows[0].identity).toBe("fresh@thecollective.com");
  });
});
