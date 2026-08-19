import type { Db } from "@collective/core";

/**
 * Stuck-work detector (issue #44): stop infinite retry loops on unmergeable /
 * ghost pull requests. The deterministic scheduler gate stops IDLE burn, but a
 * STUCK review item (green + approved, yet merge keeps failing) is
 * indistinguishable from busy work to the gate. These helpers track merge
 * attempts per issue so a repeated failure is surfaced as an ESCALATION signal
 * instead of a per-cycle retry — one message, not an all-night loop.
 *
 * Consecutive failures on the SAME PR head count toward "stuck". A successful
 * merge (or a head change, which re-runs CI/review) resets the streak.
 */

/** A green+approved PR whose merge has failed this many times is STUCK. */
export const STUCK_THRESHOLD = 3;

export interface MergeAttemptRow {
  issue_id: number;
  pr_number: number;
  head_sha: string | null;
  attempts: number;
  last_error: string | null;
  last_attempt_at: number;
}

export function getMergeAttempt(db: Db, issueId: number): MergeAttemptRow | undefined {
  return db.get<MergeAttemptRow>("SELECT * FROM merge_attempts WHERE issue_id = ?", issueId);
}

/**
 * Record a failed merge for an issue. Returns the updated attempt row.
 * The streak increments when the same PR (with the same head sha, when known)
 * keeps failing; a different PR or a changed head sha resets it to 1 because a
 * fresh commit re-runs CI and review.
 */
export function recordMergeAttempt(
  db: Db,
  opts: { issueId: number; prNumber: number; headSha?: string | null; error: string },
): MergeAttemptRow {
  const prev = getMergeAttempt(db, opts.issueId);
  const now = Date.now();
  const diffPr = prev != null && prev.pr_number !== opts.prNumber;
  const headChanged =
    !diffPr &&
    prev != null &&
    opts.headSha != null &&
    prev.head_sha != null &&
    prev.head_sha !== opts.headSha;
  const attempts = diffPr || headChanged ? 1 : (prev?.attempts ?? 0) + 1;
  db.run(
    `INSERT INTO merge_attempts (issue_id, pr_number, head_sha, attempts, last_error, last_attempt_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(issue_id) DO UPDATE SET
       pr_number = excluded.pr_number,
       head_sha = excluded.head_sha,
       attempts = excluded.attempts,
       last_error = excluded.last_error,
       last_attempt_at = excluded.last_attempt_at`,
    opts.issueId,
    opts.prNumber,
    opts.headSha ?? null,
    attempts,
    opts.error,
    now,
  );
  return getMergeAttempt(db, opts.issueId)!;
}

/** A successful merge clears the streak — no stuck signal for landed work. */
export function clearMergeAttempt(db: Db, issueId: number): void {
  db.run("DELETE FROM merge_attempts WHERE issue_id = ?", issueId);
}

/** True when the same PR has failed merge at least `threshold` times. */
export function isMergeStuck(db: Db, issueId: number, threshold = STUCK_THRESHOLD): boolean {
  const a = getMergeAttempt(db, issueId);
  return a != null && a.attempts >= threshold;
}

/**
 * Classify a merge failure so the manager knows whether retrying can ever help:
 *  - "ghost": the branch is already in the target — retrying is pointless and
 *    the PR should be closed and its issue reconciled (the CLI #17 / PR #5
 *    overnight-burn root cause).
 *  - "transient": a network/host blip that MAY succeed on a later attempt.
 *  - "other": an unexpected error (e.g. not-mergeable conflicts) — surface it.
 */
export function classifyMergeError(error: string): "ghost" | "transient" | "other" {
  const e = error.toLowerCase();
  const ghost =
    e.includes("already included") ||
    e.includes("nothing to merge") ||
    e.includes("no merge possible") ||
    e.includes("empty merge") ||
    e.includes("already merged") ||
    e.includes("already in the target") ||
    e.includes("no valid commits") ||
    e.includes("nothing to be merged");
  if (ghost) return "ghost";
  const transient =
    e.includes("timeout") ||
    e.includes("timed out") ||
    e.includes("etimedout") ||
    e.includes("econnrefused") ||
    e.includes("econnreset") ||
    e.includes("eai_again") ||
    e.includes("network") ||
    e.includes("socket hang up");
  if (transient) return "transient";
  return "other";
}
