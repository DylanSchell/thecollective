import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL, type Db } from "@collective/core";
import { startSession, endSessionByToken, listSessions, expireStaleSessions, logActivity, listActivity, setSessionTrace, setSessionTraceOnDisk, setSessionTraceOnDiskById, getSessionTrace } from "./observability.js";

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

  it("has_trace reflects a DB fallback body and the disk flag", () => {
    const db = seed();
    const s = startSession(db, { identity: "devon@thecollective.com", role: "developer", token: "t1" });
    const listed = () => listSessions(db, 10).find((x) => x.id === s.id)!;
    expect(listed().has_trace).toBe(false);

    setSessionTrace(db, "t1", "<html>legacy</html>");
    expect(listed().has_trace).toBe(true);
    expect(getSessionTrace(db, s.id)).toBe("<html>legacy</html>");

    // Moving the body to disk clears the legacy blob but keeps the link flag.
    setSessionTraceOnDisk(db, "t1");
    expect(listed().has_trace).toBe(true);
    expect(getSessionTrace(db, s.id)).toBeNull();
  });

  it("setSessionTraceOnDiskById is the migration path for completed sessions", () => {
    const db = seed();
    const s = startSession(db, { identity: "a@x.com", role: "developer", token: "t1" });
    setSessionTrace(db, "t1", "<html>legacy</html>");
    setSessionTraceOnDiskById(db, s.id);
    expect(listSessions(db, 10).find((x) => x.id === s.id)?.has_trace).toBe(true);
    expect(getSessionTrace(db, s.id)).toBeNull();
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

describe("activity feed (issue #197)", () => {
  it("logActivity resolves project_id from the issue and listActivity filters per project", () => {
    const db = seed();
    // seed two projects + one issue in each
    db.run("INSERT INTO projects (name, description, status, created_at, updated_at) VALUES ('Alpha', '', 'in_progress', 1, 1)");
    db.run("INSERT INTO projects (name, description, status, created_at, updated_at) VALUES ('Beta', '', 'in_progress', 1, 1)");
    const alpha = db.get<{ id: number }>("SELECT id FROM projects WHERE name = 'Alpha'")!;
    const beta = db.get<{ id: number }>("SELECT id FROM projects WHERE name = 'Beta'")!;
    db.run("INSERT INTO issues (project_id, title, status, created_at, updated_at) VALUES (?, 'A1', 'todo', 1, 1)", alpha.id);
    db.run("INSERT INTO issues (project_id, title, status, created_at, updated_at) VALUES (?, 'B1', 'todo', 1, 1)", beta.id);
    const a1 = db.get<{ id: number }>("SELECT id FROM issues WHERE title = 'A1'")!;
    const b1 = db.get<{ id: number }>("SELECT id FROM issues WHERE title = 'B1'")!;

    // Issue-scoped entry (project resolved from the issue) + explicit project entry
    logActivity(db, { actorId: 1, actorRole: "developer", action: "issue.moved", summary: "A1 to review", issueId: a1.id });
    logActivity(db, { actorId: 1, actorRole: "developer", action: "issue.moved", summary: "B1 to review", issueId: b1.id });
    logActivity(db, { actorId: 1, actorRole: "release", action: "release.stage_changed", summary: "deployed", projectId: alpha.id });

    const global = listActivity(db);
    expect(global.length).toBe(3);
    // every entry carries a project scope and the joined names are present
    const moved = global.find((e) => e.issue_id === a1.id)!;
    expect(moved.project_id).toBe(alpha.id);
    expect(moved.issue_title).toBe("A1");
    expect(moved.project_name).toBe("Alpha");

    const alphaFeed = listActivity(db, { projectId: alpha.id });
    expect(alphaFeed.map((e) => e.issue_id ?? e.project_id).sort()).toEqual([a1.id, alpha.id]);
    const betaFeed = listActivity(db, { projectId: beta.id });
    expect(betaFeed.map((e) => e.issue_id)).toEqual([b1.id]);
  });

  it("global feed is newest-first and limit applies", () => {
    const db = seed();
    for (let i = 1; i <= 5; i++) logActivity(db, { actorId: 1, action: "a" + i, summary: "s" + i });
    const limited = listActivity(db, 2);
    expect(limited.length).toBe(2);
    // highest id (most recent) first
    expect(limited[0].summary).toBe("s5");
    expect(limited[1].summary).toBe("s4");
  });
});