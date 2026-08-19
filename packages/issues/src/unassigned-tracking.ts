import type { Db, Issue } from "@collective/core";

/**
 * Deterministic assignment staleness (issue #48): the manager is the assigner
 * (issues.assign capability + assign_issue tool), but assignment is prompt-driven
 * judgment — an unassigned item could sit in todo until the manager happened to
 * prioritize it. These helpers turn "still unassigned" into a first-class,
 * deterministic escalation: an implementation issue that stays unassigned across
 * N manager peek cycles is flagged to #management / the operator instead of being
 * a passive queue entry.
 *
 * The tracker is advanced from the deterministic peek (the manager's run/no-run
 * gate), so the count is board-state-driven — no LLM judgment in the escalation
 * path. An issue that gets assigned (or leaves the open implementation queue) has
 * its tracker cleared on the next tick, so the streak only counts uninterrupted
 * unassigned open cycles.
 */

/** An implementation issue unassigned for this many manager cycles is escalated. */
export const UNASSIGNED_THRESHOLD = 2;

export interface UnassignedTrackRow {
  issue_id: number;
  cycles: number;
  first_seen_at: number;
  last_seen_at: number;
  escalated: number;
}

export function getUnassignedTrack(db: Db, issueId: number): UnassignedTrackRow | undefined {
  return db.get<UnassignedTrackRow>("SELECT * FROM unassigned_tracker WHERE issue_id = ?", issueId);
}

/** Clear the staleness counter for an issue (now assigned, or no longer open). */
export function clearUnassignedTrack(db: Db, issueId: number): void {
  db.run("DELETE FROM unassigned_tracker WHERE issue_id = ?", issueId);
}

/**
 * Advance the unassigned-staleness counter once per manager peek.
 *
 * @param issues the OPEN implementation issues (todo/in_progress) currently on
 *        git-backed projects. Any issue in this set with no assignee has its
 *        consecutive-unassigned counter bumped; every other tracked issue (now
 *        assigned, done, or no longer an open implementation task) is cleared.
 * @returns the tracker rows that JUST crossed the escalation threshold this tick
 *          (so each escalation is surfaced once, not re-emitted every cycle).
 */
export function tickUnassigned(
  db: Db,
  issues: Issue[],
  threshold: number = UNASSIGNED_THRESHOLD,
): UnassignedTrackRow[] {
  const now = Date.now();
  const unassignedIds = new Set<number>(issues.filter((i) => i.assignee_id == null).map((i) => i.id));

  // Clear trackers for issues that are no longer unassigned open implementation
  // work (assigned, closed, or fell out of the implementation queue).
  for (const t of db.query<UnassignedTrackRow>("SELECT issue_id FROM unassigned_tracker")) {
    if (!unassignedIds.has(t.issue_id)) clearUnassignedTrack(db, t.issue_id);
  }

  const newlyEscalated: UnassignedTrackRow[] = [];
  for (const id of unassignedIds) {
    const prev = getUnassignedTrack(db, id);
    const cycles = (prev?.cycles ?? 0) + 1;
    const wasEscalated = (prev?.escalated ?? 0) === 1;
    const isEscalated = cycles >= threshold;
    db.run(
      `INSERT INTO unassigned_tracker (issue_id, cycles, first_seen_at, last_seen_at, escalated)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(issue_id) DO UPDATE SET
         cycles = excluded.cycles,
         last_seen_at = excluded.last_seen_at,
         escalated = excluded.escalated`,
      id, cycles, prev?.first_seen_at ?? now, now, isEscalated ? 1 : 0,
    );
    if (isEscalated && !wasEscalated) newlyEscalated.push(getUnassignedTrack(db, id)!);
  }
  return newlyEscalated;
}
