import "./env.js";
import { openDb, MIGRATION_SQL, DROP_COLUMN_SQL, SCHEMA_SQL, type Db } from "@collective/core";

export function migrate(db: Db): Db {
  for (const sql of SCHEMA_SQL) db.run(sql);
  // Best-effort column migrations for DBs created before the columns existed
  // (SQLite throws on duplicate column, which we intentionally ignore).
  for (const sql of MIGRATION_SQL) {
    try { db.run(sql); } catch { /* column/table already present */ }
  }
  // Retired columns are dropped best-effort (SQLite has no IF EXISTS for
  // columns; an absent column throws and is ignored).
  for (const sql of DROP_COLUMN_SQL) {
    try { db.run(sql); } catch { /* column already absent */ }
  }
  return db;
}
export const db = migrate(openDb());