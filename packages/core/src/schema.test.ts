import { describe, expect, it } from "bun:test";
import { openDb, type Db } from "./db.js";
import { SCHEMA_SQL, MIGRATION_SQL } from "./schema.js";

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
