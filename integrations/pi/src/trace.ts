/**
 * Per-run pi trace capture (agent-run traces).
 *
 * Every pi agent run should leave a trace: pi's session JSONL (written to a
 * session dir) plus an HTML export rendered from it, stored on the host under
 * ~/.collective/traces by default (overridable via COLLECTIVE_TRACES_DIR —
 * in-stack workers mount a host directory there).
 *
 * The JSONL is written incrementally by pi itself (--session-dir/--session-id);
 * the HTML export is produced after the run with `pi --export <session> <out>`.
 *
 * Pure + side-effect free so it can be unit tested.
 */

import { homedir } from "node:os";
import { basename, join } from "node:path";
import { readdirSync, statSync } from "node:fs";

export interface TracePlan {
  /** Whether a session + HTML export should be produced for this run. */
  enabled: boolean;
  /** Host-visible root for trace artifacts (HTML exports live here). */
  tracesDir: string;
  /** Where pi writes the raw session JSONL (tracesDir/sessions). */
  sessionsDir: string;
  /**
   * pi session id for this run. UNIQUE per run (identity + timestamp): pi
   * resumes an existing session id, which would append every subsequent run
   * of the identity into ONE file and feed the model the whole accumulated
   * history — polluting context and blurring run boundaries in the traces.
   */
  sessionId: string;
}

const DISABLED = new Set(["", "0", "false", "off", "none", "disabled"]);

/**
 * Resolve the trace plan for one agent run.
 *
 * - COLLECTIVE_TRACES_DIR="" | "0" | "false" | "off" | "none" disables tracing
 *   (back-compat: the bridge previously always ran pi with --no-session).
 * - Default location: ~/.collective/traces on the host (the same home dir that
 *   already hosts forgejo-agent-tokens.json). In-stack workers override this
 *   with a mounted /collective-traces.
 */
export function tracePlan(identity: string, env: Record<string, string | undefined>, now: Date = new Date()): TracePlan {
  const raw = env.COLLECTIVE_TRACES_DIR;
  const tracesDir = raw === undefined || raw === "" ? join(homedir(), ".collective", "traces") : raw;
  // Unset -> default on. Explicit disable values -> off. Everything else -> on.
  const enabled = raw === undefined ? true : !DISABLED.has(raw.trim().toLowerCase());
  const local = identity.split("@")[0]?.toLowerCase().replace(/[^a-z0-9-]/g, "-") || "agent";
  return {
    enabled,
    tracesDir,
    sessionsDir: join(tracesDir, "sessions"),
    // Unique per run: pi resumes an existing session-id, appending later runs
    // to the same file (observed: 7 runs / 93 min accumulated in one managerbot
    // trace). A per-run id yields one fresh session (and one trace) per run.
    sessionId: local + "-" + now.getTime(),
  };
}

/**
 * Locate the newest session JSONL for this run's session id, or undefined when
 * pi did not persist one (e.g. it failed before writing anything).
 */
export function latestSessionFile(sessionsDir: string, sessionId: string): string | undefined {
  let files: string[] = [];
  try {
    files = readdirSync(sessionsDir);
  } catch {
    return undefined;
  }
  const matches = files
    .filter((f) => f.endsWith("_" + sessionId + ".jsonl"))
    .map((f) => join(sessionsDir, f))
    // mtime desc, tie-broken by filename desc (session file names embed ISO
    // timestamps, so the lexical order is chronological). Without the tie-
    // break, equal mtimes on coarse-granularity filesystems (Linux
    // containers) pick the wrong file non-deterministically.
    .sort((a, b) => {
      const byMtime = statSync(b).mtimeMs - statSync(a).mtimeMs;
      return byMtime !== 0 ? byMtime : b.localeCompare(a);
    });
  return matches[0];
}

/** HTML export path for a session file: same stem as the JSONL, .html in tracesDir. */
export function htmlPathFor(tracesDir: string, sessionFile: string): string {
  return join(tracesDir, basename(sessionFile).replace(/\.jsonl$/, ".html"));
}
