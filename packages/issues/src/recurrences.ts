// Recurring scheduled issues (architect feature — issue #321).
//
// A template can be marked recurring with a cadence (daily/weekly/monthly) and
// a next-run date. A deterministic scheduler sweep materializes a new issue
// from the template when due and advances the recurrence to its next run.
//
// Design notes:
//  - Deleting / pausing a recurrence NEVER touches already-created issues; it
//    only stops future materialization (the issues stay on the board).
//  - No duplicate runs: the sweep creates at most ONE issue per due recurrence
//    per tick, then advances next_run_at into the future. A missed window
//    (scheduler down for a while) produces exactly one catch-up issue, not one
//    per missed interval — "only one issue per interval, no flood on resume".
//  - Created issues carry a "recurring" label (catalog key, so it renders as a
//    colored chip) and link back to the source template in the description.

import type { Db, ActivityActor } from "@collective/core";
import { SYSTEM_ACTOR, logActivity } from "@collective/core";
import { createIssue } from "./index.js";
import { applyTemplate } from "./templates.js";
import { nextOccurrence, type Cadence } from "./recurrence.js";

/** A persisted recurring-template configuration. */
export interface Recurrence {
  id: number;
  project_id: number | null;
  /** The reusable template id this recurrence materializes (issue_templates.json). */
  template_id: string;
  cadence: Cadence;
  /** Epoch-ms of the next scheduled run. */
  next_run_at: number;
  /** 1 = active, 0 = paused (paused recurrences are skipped by the sweep). */
  enabled: number;
  created_at: number;
  updated_at: number;
}

export interface RecurrenceInput {
  projectId?: number;
  templateId: string;
  cadence: Cadence;
  /** Optional explicit first run; defaults to the next occurrence from now. */
  nextRunAt?: number;
}

interface RecurrenceRow {
  id: number; project_id: number | null; template_id: string;
  cadence: string; next_run_at: number; enabled: number; created_at: number; updated_at: number;
}

function rowToRecurrence(row: RecurrenceRow): Recurrence {
  return {
    id: row.id,
    project_id: row.project_id,
    template_id: row.template_id,
    cadence: row.cadence as Cadence,
    next_run_at: row.next_run_at,
    enabled: row.enabled,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listRecurrences(db: Db): Recurrence[] {
  return db
    .query<RecurrenceRow>("SELECT * FROM recurrences ORDER BY created_at ASC")
    .map(rowToRecurrence);
}

export function getRecurrence(db: Db, id: number): Recurrence | undefined {
  const row = db.get<RecurrenceRow>("SELECT * FROM recurrences WHERE id = ?", id);
  return row ? rowToRecurrence(row) : undefined;
}

/**
 * Create a recurring-template configuration. `nextRunAt` defaults to the next
 * occurrence computed from now (so a fresh recurrence never fires immediately
 * on the very first sweep).
 */
export function createRecurrence(
  db: Db,
  input: RecurrenceInput,
  actor?: ActivityActor,
): Recurrence {
  const now = Date.now();
  const nextRunAt = input.nextRunAt ?? nextOccurrence(input.cadence, now);
  const { lastInsertRowid } = db.run(
    "INSERT INTO recurrences (project_id, template_id, cadence, next_run_at, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)",
    input.projectId ?? null, input.templateId, input.cadence, nextRunAt, now, now,
  );
  if (actor) {
    // Recurrences are board-adjacent; log the creation for the operator's audit.
    logActivity(db, {
      ...actor, action: "recurrence.created",
      summary: `created recurring "${input.templateId}" (${input.cadence})`,
      projectId: input.projectId, issueId: undefined,
    });
  }
  return getRecurrence(db, lastInsertRowid)!;
}

export interface RecurrenceUpdate {
  cadence?: Cadence;
  nextRunAt?: number;
  /** 1 = resume, 0 = pause. Pausing does not delete created issues. */
  enabled?: number;
}

/** Update a recurrence: change cadence, reschedule, or pause/resume. */
export function updateRecurrence(db: Db, id: number, patch: RecurrenceUpdate): Recurrence | undefined {
  const existing = getRecurrence(db, id);
  if (!existing) return undefined;
  const now = Date.now();
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.cadence !== undefined) { sets.push("cadence = ?"); params.push(patch.cadence); }
  if (patch.nextRunAt !== undefined) { sets.push("next_run_at = ?"); params.push(patch.nextRunAt); }
  if (patch.enabled !== undefined) { sets.push("enabled = ?"); params.push(patch.enabled); }
  if (sets.length === 0) return existing;
  sets.push("updated_at = ?");
  params.push(now, id);
  db.run("UPDATE recurrences SET " + sets.join(", ") + " WHERE id = ?", ...params);
  return getRecurrence(db, id);
}

/**
 * Pause a recurrence without deleting already-created issues (issue #321).
 */
export function pauseRecurrence(db: Db, id: number): Recurrence | undefined {
  return updateRecurrence(db, id, { enabled: 0 });
}

/** Resume a paused recurrence; schedules the next run from now if it's stale. */
export function resumeRecurrence(db: Db, id: number): Recurrence | undefined {
  const existing = getRecurrence(db, id);
  if (!existing) return undefined;
  const now = Date.now();
  // If the paused run is already overdue, nudge it to the next future run so
  // resuming doesn't fire an immediate catch-up.
  const nextRunAt = existing.next_run_at <= now ? nextOccurrence(existing.cadence, now) : existing.next_run_at;
  return updateRecurrence(db, id, { enabled: 1, nextRunAt });
}

/**
 * Delete a recurrence. Only stops future materialization — already-created
 * issues are untouched.
 */
export function deleteRecurrence(db: Db, id: number): { ok: true } | { ok: false; code: "not_found" } {
  const existing = getRecurrence(db, id);
  if (!existing) return { ok: false, code: "not_found" };
  db.run("DELETE FROM recurrences WHERE id = ?", id);
  return { ok: true };
}

/** A single materialized issue produced by a sweep. */
export interface RecurrenceMaterialization {
  recurrenceId: number;
  issueId: number;
  title: string;
}

/**
 * The deterministic scheduler step. Finds every ENABLED recurrence that is due
 * (next_run_at <= now), creates ONE issue from its template, and advances
 * next_run_at to the next occurrence. Returns the created issues.
 *
 * Paused recurrences are skipped. Because we advance next_run_at into the
 * future on every materialization, a recurrence can never fire twice for the
 * same interval, and a long downtime yields a single catch-up issue.
 */
export function sweepRecurrences(db: Db, now: number = Date.now()): RecurrenceMaterialization[] {
  const due = db.query<RecurrenceRow>(
    "SELECT * FROM recurrences WHERE enabled = 1 AND next_run_at <= ?",
    now,
  );
  const out: RecurrenceMaterialization[] = [];
  for (const row of due) {
    const rec = rowToRecurrence(row);
    // Resolve the template; if it no longer exists, skip (template was removed).
    const filled = applyTemplate(rec.template_id);
    if (!filled.title && !filled.description) {
      // Template id is unknown/removed — pause the recurrence rather than spam.
      db.run("UPDATE recurrences SET enabled = 0, updated_at = ? WHERE id = ?", now, rec.id);
      continue;
    }
    const title = filled.title || `Recurring: ${rec.template_id}`;
    // Link back to the template and mark it recurring. "recurring" is a catalog
    // label so it renders as a colored chip; we keep the template's own labels
    // too (deduped by the labels sanitizer at write time).
    const description = [
      filled.description,
      `\n\n---\n_Automated from recurring template \`${rec.template_id}\` (recurrence #${rec.id})._`,
    ].join("");
    const labels = ["recurring", ...(filled.labels ?? [])];
    const issue = createIssue(db, {
      projectId: rec.project_id ?? undefined,
      title,
      description,
      priority: filled.priority,
      labels,
      status: "todo",
    }, SYSTEM_ACTOR);
    // Advance to the next run. Computing from `now` (not the old next_run_at)
    // guarantees the next occurrence is always in the future and never catches
    // up multiple missed intervals in one go.
    const nextRunAt = nextOccurrence(rec.cadence, now);
    db.run("UPDATE recurrences SET next_run_at = ?, updated_at = ? WHERE id = ?", nextRunAt, now, rec.id);
    out.push({ recurrenceId: rec.id, issueId: issue.id, title: issue.title });
  }
  return out;
}
