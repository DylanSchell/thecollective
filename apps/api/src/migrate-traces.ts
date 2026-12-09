import { db } from "./db.js";
import { resolveTraceDir } from "./trace-store.js";
import { migrateTracesToDisk } from "./trace-migration.js";

/**
 * CLI migration: legacy `sessions.trace` bodies -> /data/traces files.
 *
 * Run inside the API pod after the disk-first deployment:
 *   kubectl exec -n thecollective <api-pod> -- \
 *     bun run --filter @collective/api trace:migrate
 *
 * Idempotent and batched by session id. Failed rows stay in the DB for retry.
 * Set TRACE_MIGRATE_VACUUM=1 to VACUUM afterwards (only in a quiet window: it
 * can hold an exclusive SQLite lock while it rewrites the file).
 */
const traceDir = resolveTraceDir();
const batchSize = Number(process.env.TRACE_MIGRATE_BATCH ?? 10);
console.log(`[trace-migrate] traceDir=${traceDir} batch=${batchSize}`);

const result = await migrateTracesToDisk(db, traceDir, { batchSize, log: console.log });
console.log(`[trace-migrate] done: migrated=${result.migrated} errors=${result.errors}`);
if (result.failedIds.length > 0) console.log(`[trace-migrate] failed ids: ${result.failedIds.join(",")}`);

if (process.env.TRACE_MIGRATE_VACUUM === "1") {
  console.log("[trace-migrate] VACUUM (this can block writes while it runs)...");
  db.run("VACUUM");
  console.log("[trace-migrate] VACUUM done");
}

if (result.errors > 0) process.exitCode = 1;
