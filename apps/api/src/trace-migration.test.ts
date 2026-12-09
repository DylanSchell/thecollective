import { describe, it, expect } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, SCHEMA_SQL, type Db } from "@collective/core";
import { migrateTracesToDisk, pruneTraceFiles } from "./trace-migration.js";
import { readTraceFile, tracePath, writeTraceFile } from "./trace-store.js";

function seed(): Db {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}

function insertSession(db: Db, opts: { status?: string; startedAt?: number; trace?: string | null; hasTrace?: number } = {}): number {
  return Number(db.run(
    "INSERT INTO sessions (identity, role, status, started_at, trace, has_trace) VALUES ('a@x.com','developer',?,?,?,?)",
    opts.status ?? "ended",
    opts.startedAt ?? Date.now(),
    opts.trace ?? null,
    opts.hasTrace ?? 0,
  ).lastInsertRowid);
}

describe("trace migration", () => {
  it("moves legacy DB trace bodies to disk, clears the DB body, and is idempotent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "collective-migrate-"));
    const db = seed();
    const a = insertSession(db, { trace: "<html>a</html>" });
    const b = insertSession(db, { trace: "<html>b</html>" });
    insertSession(db); // no trace -> untouched

    const result = await migrateTracesToDisk(db, dir, { batchSize: 1 });
    expect(result.migrated).toBe(2);
    expect(result.errors).toBe(0);

    expect(await readTraceFile(dir, a)).toBe("<html>a</html>");
    expect(await readTraceFile(dir, b)).toBe("<html>b</html>");
    for (const id of [a, b]) {
      const row = db.get<{ trace: string | null; has_trace: number }>("SELECT trace, has_trace FROM sessions WHERE id = ?", id)!;
      expect(row.trace).toBeNull();
      expect(row.has_trace).toBe(1);
    }

    const again = await migrateTracesToDisk(db, dir, { batchSize: 1 });
    expect(again.migrated).toBe(0);
    expect(again.errors).toBe(0);
  });

  it("keeps a newer file already on disk instead of overwriting it with the legacy body", async () => {
    const dir = mkdtempSync(join(tmpdir(), "collective-migrate-"));
    const db = seed();
    const id = insertSession(db, { trace: "<html>old-db</html>" });
    await writeTraceFile(dir, id, "<html>newer-file</html>");

    await migrateTracesToDisk(db, dir);
    expect(await readTraceFile(dir, id)).toBe("<html>newer-file</html>");
    expect(db.get<{ trace: string | null }>("SELECT trace FROM sessions WHERE id = ?", id)?.trace).toBeNull();
  });

  it("reports failures without clearing the DB fallback", async () => {
    const db = seed();
    const id = insertSession(db, { trace: "<html>keep</html>" });
    // An impossible root (a file where a directory must be) makes the write fail.
    const rootFile = join(tmpdir(), "collective-migrate-file-" + Date.now());
    writeFileSync(rootFile, "not a directory");
    const result = await migrateTracesToDisk(db, rootFile, { batchSize: 1 });
    expect(result.errors).toBe(1);
    expect(result.migrated).toBe(0);
    expect(db.get<{ trace: string | null }>("SELECT trace FROM sessions WHERE id = ?", id)?.trace).toBe("<html>keep</html>");
  });
});

describe("trace retention", () => {
  it("prunes only ended sessions older than the retention window", async () => {
    const dir = mkdtempSync(join(tmpdir(), "collective-prune-"));
    const db = seed();
    const day = 24 * 3600 * 1000;
    const old = insertSession(db, { status: "ended", startedAt: Date.now() - 40 * day, hasTrace: 1 });
    const recent = insertSession(db, { status: "ended", startedAt: Date.now(), hasTrace: 1 });
    const active = insertSession(db, { status: "active", startedAt: Date.now() - 40 * day, hasTrace: 1 });
    for (const id of [old, recent, active]) await writeTraceFile(dir, id, `<html>${id}</html>`);

    const result = await pruneTraceFiles(db, dir, 30);
    expect(result.pruned).toBe(1);
    expect(result.errors).toBe(0);

    expect(existsSync(tracePath(dir, old))).toBe(false);
    expect(db.get<{ has_trace: number }>("SELECT has_trace FROM sessions WHERE id = ?", old)?.has_trace).toBe(0);
    expect(existsSync(tracePath(dir, recent))).toBe(true);
    expect(existsSync(tracePath(dir, active))).toBe(true);
  });

  it("retentionDays <= 0 disables pruning", async () => {
    const dir = mkdtempSync(join(tmpdir(), "collective-prune-"));
    const db = seed();
    const id = insertSession(db, { status: "ended", startedAt: Date.now() - 40 * 24 * 3600 * 1000, hasTrace: 1 });
    await writeTraceFile(dir, id, "<html>x</html>");
    const result = await pruneTraceFiles(db, dir, 0);
    expect(result.pruned).toBe(0);
    expect(existsSync(tracePath(dir, id))).toBe(true);
  });
});
