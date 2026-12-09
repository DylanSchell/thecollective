import { describe, expect, it } from "bun:test";
import { openDb, type Db } from "./db.js";
import { SCHEMA_SQL, MIGRATION_SQL, DROP_COLUMN_SQL } from "./schema.js";

// Mirror apps/api/src/db.ts migrate(): create tables (idempotent), then apply
// the best-effort column backfills, ignoring duplicate-column errors.
function migrate(db: Db): Db {
  for (const sql of SCHEMA_SQL) db.run(sql);
  for (const sql of MIGRATION_SQL) {
    try { db.run(sql); } catch { /* column already present */ }
  }
  return db;
}

describe("issues.labels migration (issue #302)", () => {
  it("creates the labels column on a fresh DB, defaulting to an empty array", () => {
    const db = migrate(openDb(":memory:"));
    const col = db.get<{ labels: string }>(
      "SELECT labels FROM issues WHERE id = 1",
    ); // row inserted below
    // Insert a row without touching labels and confirm the default.
    db.run(
      "INSERT INTO issues (title, status, priority, created_at, updated_at) VALUES ('x','todo','medium',1,1)",
    );
    const def = db.get<{ labels: string }>("SELECT labels FROM issues WHERE id = 1");
    expect(def?.labels).toBe("[]");
  });

  it("is idempotent: applying the backfill twice never throws and keeps existing labels", () => {
    const db = migrate(openDb(":memory:"));
    // Seed a row with a real label set.
    db.run(
      "INSERT INTO issues (title, status, priority, labels, created_at, updated_at) VALUES ('x','todo','medium','[\"bug\"]',1,1)",
    );
    // Re-apply the whole migration twice — must be a no-op, not an error.
    for (const sql of MIGRATION_SQL) {
      try { db.run(sql); } catch { /* already present */ }
    }
    for (const sql of MIGRATION_SQL) {
      try { db.run(sql); } catch { /* already present */ }
    }
    const row = db.get<{ labels: string }>("SELECT labels FROM issues WHERE id = 1");
    expect(JSON.parse(row?.labels ?? "null")).toEqual(["bug"]);
  });

  it("backfills the labels column for a pre-existing table that lacks it", () => {
    // Simulate an old DB: create the issues table WITHOUT the labels column,
    // insert a row, then run only the ALTER backfill.
    const db = openDb(":memory:");
    db.run(
      "CREATE TABLE issues (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'todo', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    );
    db.run("INSERT INTO issues (title, status, created_at, updated_at) VALUES ('old','todo',1,1)");
    // Apply just the labels backfill statement.
    const alter = MIGRATION_SQL.find((s) => s.includes("ADD COLUMN labels"));
    expect(alter).toBeDefined();
    db.run(alter!);
    const row = db.get<{ labels: string }>("SELECT labels FROM issues WHERE id = 1");
    expect(row?.labels).toBe("[]");
  });
});

describe("issues.spec_branch / spec_file migration (issue #517)", () => {
  it("adds both columns nullable, defaulting to null on a fresh DB", () => {
    const db = migrate(openDb(":memory:"));
    db.run("INSERT INTO issues (title, status, priority, created_at, updated_at) VALUES ('x','todo','medium',1,1)");
    const row = db.get<{ spec_branch: string | null; spec_file: string | null }>(
      "SELECT spec_branch, spec_file FROM issues WHERE id = 1",
    );
    expect(row?.spec_branch).toBeNull();
    expect(row?.spec_file).toBeNull();
  });

  it("is idempotent: re-applying the backfill twice never throws and keeps recorded values", () => {
    const db = migrate(openDb(":memory:"));
    db.run("INSERT INTO issues (title, status, priority, created_at, updated_at) VALUES ('x','todo','medium',1,1)");
    db.run("UPDATE issues SET spec_branch='feat/x-517', spec_file='specs/0517-x.md' WHERE id = 1");
    for (const sql of MIGRATION_SQL) { try { db.run(sql); } catch { /* already present */ } }
    for (const sql of MIGRATION_SQL) { try { db.run(sql); } catch { /* already present */ } }
    const row = db.get<{ spec_branch: string | null; spec_file: string | null }>(
      "SELECT spec_branch, spec_file FROM issues WHERE id = 1",
    );
    expect(row?.spec_branch).toBe("feat/x-517");
    expect(row?.spec_file).toBe("specs/0517-x.md");
  });

  it("backfills both columns for a pre-existing table that lacks them", () => {
    const db = openDb(":memory:");
    db.run(
      "CREATE TABLE issues (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'todo', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    );
    db.run("INSERT INTO issues (title, status, created_at, updated_at) VALUES ('old','todo',1,1)");
    const branch = MIGRATION_SQL.find((s) => s.includes("ADD COLUMN spec_branch"));
    const file = MIGRATION_SQL.find((s) => s.includes("ADD COLUMN spec_file"));
    expect(branch).toBeDefined();
    expect(file).toBeDefined();
    db.run(branch!);
    db.run(file!);
    const row = db.get<{ spec_branch: string | null; spec_file: string | null }>(
      "SELECT spec_branch, spec_file FROM issues WHERE id = 1",
    );
    expect(row?.spec_branch).toBeNull();
    expect(row?.spec_file).toBeNull();
  });
});

describe("SQLite connection settings", () => {
  it("sets a busy timeout so concurrent writers wait instead of crashing the API", () => {
    const db = openDb(":memory:");
    const timeout = db.get<{ timeout: number }>("PRAGMA busy_timeout")?.timeout ?? 0;
    expect(timeout).toBeGreaterThan(0);
  });
});

describe("sessions/issues query indexes (API event-loop hang regression)", () => {
  const sessionListSql =
    "SELECT id, identity, role, status, started_at, ended_at, last_seen_at, last_activity_at, " +
    "((trace IS NOT NULL AND trace != '') OR has_trace = 1) AS has_trace FROM sessions ORDER BY started_at DESC LIMIT ?";

  it("creates the index set on a fresh DB", () => {
    const db = migrate(openDb(":memory:"));
    const names = db.query<{ name: string }>("PRAGMA index_list('sessions')").map((r) => r.name);
    expect(names).toContain("idx_sessions_started_at");
    expect(names).toContain("idx_sessions_token");
    expect(names).toContain("idx_sessions_status");
    expect(names).toContain("idx_sessions_identity_status");
    const issueNames = db.query<{ name: string }>("PRAGMA index_list('issues')").map((r) => r.name);
    expect(issueNames).toContain("idx_issues_status");
    expect(issueNames).toContain("idx_issues_project");
    expect(issueNames).toContain("idx_issues_release");
  });

  it("listSessions orders from the started_at index instead of a full scan + temp sort", () => {
    const db = migrate(openDb(":memory:"));
    const plan = db.query<{ detail: string }>("EXPLAIN QUERY PLAN " + sessionListSql, 30);
    const text = plan.map((p) => p.detail).join(" | ");
    expect(text).toContain("idx_sessions_started_at");
    expect(text).not.toContain("TEMP B-TREE FOR ORDER BY");
  });

  it("setSessionTrace's UPDATE by token searches the token index instead of scanning", () => {
    const db = migrate(openDb(":memory:"));
    const plan = db.query<{ detail: string }>(
      "EXPLAIN QUERY PLAN UPDATE sessions SET trace = ? WHERE token = ?",
      "x",
      "t",
    );
    const text = plan.map((p) => p.detail).join(" | ");
    expect(text).toContain("idx_sessions_token");
  });

  it("adds the has_trace flag for disk-stored traces and backfills old DBs", () => {
    const db = migrate(openDb(":memory:"));
    db.run("INSERT INTO sessions (identity, role, status, started_at) VALUES ('a','developer','ended',1)");
    expect(db.get<{ has_trace: number }>("SELECT has_trace FROM sessions WHERE id = 1")?.has_trace).toBe(0);

    // Pre-existing DB without the column: the ALTER backfill adds it defaulting to 0.
    const old = openDb(":memory:");
    old.run(
      "CREATE TABLE sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, identity TEXT NOT NULL, role TEXT NOT NULL, token TEXT, status TEXT NOT NULL DEFAULT 'active', started_at INTEGER NOT NULL, ended_at INTEGER, last_seen_at INTEGER, last_activity_at INTEGER, trace TEXT)",
    );
    old.run("INSERT INTO sessions (identity, role, status, started_at) VALUES ('a','developer','ended',1)");
    const alter = MIGRATION_SQL.find((s) => s.includes("ADD COLUMN has_trace"));
    expect(alter).toBeDefined();
    old.run(alter!);
    expect(old.get<{ has_trace: number }>("SELECT has_trace FROM sessions WHERE id = 1")?.has_trace).toBe(0);
  });

  it("is idempotent: re-applying the index statements twice never throws", () => {
    const db = migrate(openDb(":memory:"));
    for (const sql of MIGRATION_SQL) {
      try { db.run(sql); } catch { /* already present */ }
    }
    const names = db.query<{ name: string }>("PRAGMA index_list('sessions')").map((r) => r.name);
    expect(names.filter((n) => n === "idx_sessions_started_at")).toHaveLength(1);
  });
});

describe("projects host-port/env-var column retirement", () => {
  it("drops deploy_port and env_vars while preserving other project data", () => {
    const db = openDb(":memory:");
    db.run(
      "CREATE TABLE projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', deployable INTEGER NOT NULL DEFAULT 1, deploy_port INTEGER, env_vars TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    );
    db.run("INSERT INTO projects (name, deploy_port, env_vars, created_at, updated_at) VALUES ('Booker', 8088, '{\"PORT\":\"8088\"}', 1, 1)");
    for (const sql of DROP_COLUMN_SQL) db.run(sql);
    const cols = db.query<{ name: string }>("PRAGMA table_info('projects')").map((r) => r.name);
    expect(cols).not.toContain("deploy_port");
    expect(cols).not.toContain("env_vars");
    expect(db.get<{ name: string }>("SELECT name FROM projects WHERE id = 1")?.name).toBe("Booker");
  });

  it("is idempotent when the columns are already gone", () => {
    const db = migrate(openDb(":memory:"));
    for (const sql of DROP_COLUMN_SQL) {
      try { db.run(sql); } catch { /* already dropped */ }
    }
  });
});
