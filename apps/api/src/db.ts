import "./env.js";
import { openDb, MIGRATION_SQL, SCHEMA_SQL, type Db } from "@collective/core";

export function migrate(db: Db): Db {
  for (const sql of SCHEMA_SQL) db.run(sql);
  // Best-effort column migrations for DBs created before the columns existed
  // (SQLite throws on duplicate column, which we intentionally ignore).
  for (const sql of MIGRATION_SQL) {
    try { db.run(sql); } catch { /* column already present */ }
  }
  return db;
}
export const db = migrate(openDb());