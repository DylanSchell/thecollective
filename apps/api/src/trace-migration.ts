import type { Db } from "@collective/core";
import { setSessionTraceOnDiskById } from "@collective/core";
import { deleteTraceFile, readTraceFile, writeTraceFile } from "./trace-store.js";

/**
 * One-time (and safely re-runnable) migration of legacy `sessions.trace` bodies
 * to the on-disk trace store. Batched by session id so it never loads the whole
 * ~800MB trace column at once; failed rows stay in the DB for a later retry.
 */
export interface MigrateTraceOpts {
  batchSize?: number;
  log?: (line: string) => void;
}

export interface MigrateTraceResult {
  migrated: number;
  errors: number;
  failedIds: number[];
}

export async function migrateTracesToDisk(
  db: Db,
  traceDir: string,
  opts: MigrateTraceOpts = {},
): Promise<MigrateTraceResult> {
  const batchSize = Math.max(1, opts.batchSize ?? 10);
  const log = opts.log ?? (() => {});
  let lastId = 0;
  let migrated = 0;
  let errors = 0;
  const failedIds: number[] = [];

  for (;;) {
    const rows = db.query<{ id: number; trace: string }>(
      "SELECT id, trace FROM sessions WHERE id > ? AND trace IS NOT NULL AND trace != '' ORDER BY id LIMIT ?",
      lastId,
      batchSize,
    );
    if (rows.length === 0) break;

    for (const row of rows) {
      lastId = row.id;
      try {
        // A file already on disk is newer than the legacy DB body (a live push
        // may have landed after the migration started); keep it and just clear
        // the DB fallback.
        const existing = await readTraceFile(traceDir, row.id);
        if (existing === null) await writeTraceFile(traceDir, row.id, row.trace);
        setSessionTraceOnDiskById(db, row.id);
        migrated++;
      } catch (err) {
        errors++;
        failedIds.push(row.id);
        log(`[trace-migrate] session ${row.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    log(`[trace-migrate] scanned through id ${lastId}: migrated=${migrated} errors=${errors}`);
  }

  return { migrated, errors, failedIds };
}

/**
 * Delete trace files older than the retention window and clear their DB flags.
 * Only ENDED sessions are pruned; active runs keep their trace regardless of
 * age. retentionDays <= 0 disables pruning (safe default for accidental runs).
 */
export interface PruneTraceResult {
  pruned: number;
  errors: number;
}

export async function pruneTraceFiles(
  db: Db,
  traceDir: string,
  retentionDays: number,
  opts: { log?: (line: string) => void } = {},
): Promise<PruneTraceResult> {
  if (retentionDays <= 0) return { pruned: 0, errors: 0 };
  const log = opts.log ?? (() => {});
  const cutoff = Date.now() - retentionDays * 24 * 3600 * 1000;
  const rows = db.query<{ id: number }>(
    "SELECT id FROM sessions WHERE status = 'ended' AND (has_trace = 1 OR (trace IS NOT NULL AND trace != '')) AND started_at < ? ORDER BY id",
    cutoff,
  );

  let pruned = 0;
  let errors = 0;
  for (const row of rows) {
    try {
      await deleteTraceFile(traceDir, row.id);
      db.run("UPDATE sessions SET trace = NULL, has_trace = 0 WHERE id = ?", row.id);
      pruned++;
    } catch (err) {
      errors++;
      log(`[trace-prune] session ${row.id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { pruned, errors };
}
