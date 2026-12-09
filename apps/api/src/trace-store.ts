import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/**
 * On-disk trace store.
 *
 * Session traces used to live in `sessions.trace` inside SQLite. The table grew
 * to ~800MB of HTML, so every list/trace update scanned or rewrote large blobs
 * inside Bun's single event loop and blocked the API. Traces now live as HTML
 * files on the /data volume; the DB keeps only a `has_trace` flag.
 *
 * Files are bucketed by the low byte of the session id (256 directories,
 * `traces/<hex>/<id>.html`). Writes are atomic: a temp file in the same
 * directory is renamed over the final path, so a reader never sees a partial
 * trace. The deterministic path also makes the disk-first read fallback simple.
 */

/** Resolve the trace root: explicit option > TRACE_DIR > next to DSH_DB > tmp. */
export function resolveTraceDir(explicit?: string): string {
  if (explicit) return explicit;
  if (process.env.TRACE_DIR) return process.env.TRACE_DIR;
  if (process.env.DSH_DB) return join(dirname(process.env.DSH_DB), "traces");
  return join(tmpdir(), "collective-traces");
}

/** Deterministic path for one session trace. Bucket = low byte of the id. */
export function tracePath(traceDir: string, sessionId: number): string {
  const bucket = (sessionId & 0xff).toString(16).padStart(2, "0");
  return join(traceDir, bucket, `${sessionId}.html`);
}

/** Write a trace atomically and return the final path. */
export async function writeTraceFile(traceDir: string, sessionId: number, html: string): Promise<string> {
  const final = tracePath(traceDir, sessionId);
  await mkdir(dirname(final), { recursive: true });
  const tmp = `${final}.tmp-${randomUUID()}`;
  try {
    await writeFile(tmp, html, "utf8");
    await rename(tmp, final);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return final;
}

/** Read a trace from disk, or null when it is absent/empty. */
export async function readTraceFile(traceDir: string, sessionId: number): Promise<string | null> {
  try {
    const html = await readFile(tracePath(traceDir, sessionId), "utf8");
    return html.length > 0 ? html : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Remove a trace file (idempotent). */
export async function deleteTraceFile(traceDir: string, sessionId: number): Promise<void> {
  await rm(tracePath(traceDir, sessionId), { force: true });
}
