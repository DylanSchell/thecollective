import { db } from "./db.js";
import { resolveTraceDir } from "./trace-store.js";
import { pruneTraceFiles } from "./trace-migration.js";

/**
 * CLI retention: delete trace files for ended sessions older than
 * TRACE_RETENTION_DAYS and clear their DB flags. Manual only — no automatic
 * deletion, and pruning is DISABLED unless an operator explicitly sets
 * TRACE_RETENTION_DAYS > 0. Run inside the API pod:
 *   kubectl exec -n thecollective <api-pod> -- \
 *     TRACE_RETENTION_DAYS=30 bun run --filter @collective/api trace:prune
 *
 * No TRACE_RETENTION_DAYS (or 0) = no-op.
 */
const days = Number(process.env.TRACE_RETENTION_DAYS ?? 0);
const traceDir = resolveTraceDir();
console.log(`[trace-prune] traceDir=${traceDir} retentionDays=${days}`);
if (days <= 0) {
  console.log("[trace-prune] disabled (TRACE_RETENTION_DAYS <= 0)");
} else {
  const result = await pruneTraceFiles(db, traceDir, days, { log: console.log });
  console.log(`[trace-prune] done: pruned=${result.pruned} errors=${result.errors}`);
  if (result.errors > 0) process.exitCode = 1;
}
