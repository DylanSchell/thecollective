import "./env.js";
import { openDb, SCHEMA_SQL, type Db } from "@collective/core";

export function migrate(db: Db): Db {
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}
export const db = migrate(openDb());