import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Minimal SQL data-access surface over Node's built-in node:sqlite.
 * No native compile step, so it installs cleanly under any sandbox.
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
  const sqlite = new DatabaseSync(abs);
  if (abs !== ":memory:") sqlite.exec("PRAGMA journal_mode = WAL;");
  return {
    query(sql, ...p) { return sqlite.prepare(sql).all(...(p as any)) as any; },
    get(sql, ...p) { return sqlite.prepare(sql).get(...(p as any)) as any; },
    run(sql, ...p) {
      const r = sqlite.prepare(sql).run(...(p as any));
      return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
    },
  };
}