import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL, type Db } from "@collective/core";
import { startSession, endSessionByToken, listSessions, expireStaleSessions } from "./observability.js";

function seed(): Db {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}

describe("sessions", () => {
  it("start/end lifecycle", () => {
    const db = seed();
    const s = startSession(db, { identity: "devon@thecollective.com", role: "developer", token: "t1" });
    expect(s.status).toBe("active");
    endSessionByToken(db, "t1");
    const row = db.get<{ status: string; ended_at: number | null }>("SELECT status, ended_at FROM sessions WHERE id = ?", s.id)!;
    expect(row.status).toBe("ended");
    expect(row.ended_at).not.toBeNull();
  });

  it("expireStaleSessions ends sessions older than the TTL only", () => {
    const db = seed();
    const now = 1_000_000;
    startSession(db, { identity: "a@x.com", role: "developer", token: "old" });
    startSession(db, { identity: "b@x.com", role: "developer", token: "new" });
    db.run("UPDATE sessions SET started_at = ? WHERE token = 'old'", now - 60_000);
    db.run("UPDATE sessions SET started_at = ? WHERE token = 'new'", now - 1_000);

    const n = expireStaleSessions(db, 30_000, now);
    expect(n).toBe(1);
    const active = listSessions(db, 10, true);
    expect(active.map((s) => s.identity)).toEqual(["b@x.com"]);
    const all = listSessions(db, 10);
    expect(all.find((s) => s.identity === "a@x.com")?.status).toBe("ended");
  });
});