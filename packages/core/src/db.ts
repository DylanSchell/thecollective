import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Minimal SQL data-access surface over bun's native bun:sqlite (SQLite3).
 * No native compile step, so it installs cleanly under any sandbox. Same
 * prepared-statement + WAL semantics as the previous node:sqlite layer.
 */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[];
  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined;
  run(sql: string, ...params: unknown[]): { changes: number; lastInsertRowid: number };
}

const DEFAULT_DB = fileURLToPath(new URL("../../../data/thecollective.db", import.meta.url));

export function openDb(file = process.env.DSH_DB || DEFAULT_DB): Db {
  const abs = file === ":memory:" ? ":memory:" : resolve(file);
  if (abs !== ":memory:") mkdirSync(dirname(abs), { recursive: true });
  const sqlite = new Database(abs);
  if (abs !== ":memory:") sqlite.exec("PRAGMA journal_mode = WAL;");
  // Concurrent writers (the API plus a one-off migration/prune process) must
  // wait for a short write lock instead of throwing SQLITE_BUSY. Without this,
  // an interval callback (e.g. the stale-session sweep) crashed the whole API
  // with `database is locked` during a trace migration. 5s is enough for the
  // small API writes; migrations can raise it via SQLITE_BUSY_TIMEOUT_MS.
  const busyTimeoutMs = Number(process.env.SQLITE_BUSY_TIMEOUT_MS || 5000) || 5000;
  sqlite.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(busyTimeoutMs))};`);
  return {
    query(sql, ...p) { return sqlite.query(sql).all(...(p as any)) as any; },
    get(sql, ...p) {
      // bun:sqlite returns null for a missing row; the interface contract is
      // undefined (node:sqlite semantics) — normalize so callers are unaffected.
      const row = sqlite.query(sql).get(...(p as any));
      return (row ?? undefined) as any;
    },
    run(sql, ...p) {
      const r = sqlite.query(sql).run(...(p as any));
      return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
    },
  };
}
