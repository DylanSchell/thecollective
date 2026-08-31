import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL, type Db } from "@collective/core";
import {
  createRecurrence, listRecurrences, getRecurrence, updateRecurrence,
  pauseRecurrence, resumeRecurrence, deleteRecurrence, sweepRecurrences,
} from "./recurrences.js";
import { getIssue } from "./index.js";
import { nextOccurrence } from "./recurrence.js";

function seed(): Db {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}

describe("recurrences", () => {
  it("createRecurrence persists config and defaults next_run_at to the future", () => {
    const db = seed();
    const r = createRecurrence(db, { projectId: 1, templateId: "feature", cadence: "weekly" });
    expect(r.id).toBeGreaterThan(0);
    expect(r.template_id).toBe("feature");
    expect(r.cadence).toBe("weekly");
    expect(r.enabled).toBe(1);
    expect(r.next_run_at).toBeGreaterThan(Date.now());
  });

  it("createRecurrence honors an explicit nextRunAt", () => {
    const db = seed();
    const soon = Date.now() + 5_000;
    const r = createRecurrence(db, { templateId: "bug", cadence: "daily", nextRunAt: soon });
    expect(r.next_run_at).toBe(soon);
  });

  it("listRecurrences returns all in creation order", () => {
    const db = seed();
    createRecurrence(db, { templateId: "feature", cadence: "daily" });
    createRecurrence(db, { templateId: "chore", cadence: "monthly" });
    const list = listRecurrences(db);
    expect(list.length).toBe(2);
    expect(list[0].template_id).toBe("feature");
    expect(list[1].template_id).toBe("chore");
  });

  it("pause and resume toggle enabled without deleting created issues", () => {
    const db = seed();
    const r = createRecurrence(db, { templateId: "feature", cadence: "daily", nextRunAt: Date.now() - 1000 });
    const paused = pauseRecurrence(db, r.id)!;
    expect(paused.enabled).toBe(0);
    // Paused: sweep creates nothing.
    expect(sweepRecurrences(db, Date.now())).toHaveLength(0);
    const resumed = resumeRecurrence(db, r.id)!;
    expect(resumed.enabled).toBe(1);
    // Resuming an overdue recurrence nudges next_run_at to the future.
    expect(resumed.next_run_at).toBeGreaterThan(Date.now());
  });

  it("deleteRecurrence removes only the recurrence, not created issues", () => {
    const db = seed();
    const r = createRecurrence(db, { templateId: "feature", cadence: "daily", nextRunAt: Date.now() - 1000 });
    const made = sweepRecurrences(db, Date.now());
    expect(made).toHaveLength(1);
    const issueId = made[0].issueId;
    const del = deleteRecurrence(db, r.id);
    expect(del).toEqual({ ok: true });
    expect(getRecurrence(db, r.id)).toBeUndefined();
    // The created issue is untouched.
    expect(getIssue(db, issueId)).toBeDefined();
  });

  it("deleteRecurrence returns not_found for a missing id", () => {
    const db = seed();
    expect(deleteRecurrence(db, 999)).toEqual({ ok: false, code: "not_found" });
  });

  it("updateRecurrence changes cadence / next_run_at", () => {
    const db = seed();
    const r = createRecurrence(db, { templateId: "feature", cadence: "daily", nextRunAt: Date.now() + 1000 });
    const future = Date.now() + 86_400_000 * 7;
    const upd = updateRecurrence(db, r.id, { cadence: "monthly", nextRunAt: future })!;
    expect(upd.cadence).toBe("monthly");
    expect(upd.next_run_at).toBe(future);
  });

  it("sweep materializes ONE issue per due recurrence and advances next_run_at", () => {
    const db = seed();
    const past = Date.now() - 1000;
    const r = createRecurrence(db, { templateId: "feature", cadence: "weekly", nextRunAt: past });
    const made = sweepRecurrences(db, Date.now());
    expect(made).toHaveLength(1);
    const issue = getIssue(db, made[0].issueId)!;
    // Created issue carries the recurring label and links back to the template.
    expect(issue.labels).toContain("recurring");
    expect(issue.labels).toContain("feature");
    expect(issue.title).toContain("Feature:");
    expect(issue.description).toContain(`recurring template \`feature\``);
    // next_run_at advanced into the future -> second sweep creates nothing.
    expect(getRecurrence(db, r.id)!.next_run_at).toBeGreaterThan(Date.now());
    expect(sweepRecurrences(db, Date.now())).toHaveLength(0);
  });

  it("sweep catches up a missed window with exactly ONE issue, not one per interval", () => {
    const db = seed();
    // Recurrence that was due a month ago (weekly) — many intervals missed.
    const longAgo = Date.now() - 30 * 86_400_000;
    createRecurrence(db, { templateId: "chore", cadence: "weekly", nextRunAt: longAgo });
    const made = sweepRecurrences(db, Date.now());
    expect(made).toHaveLength(1); // single catch-up, no flood
    // And it does not re-fire immediately after the catch-up.
    expect(sweepRecurrences(db, Date.now())).toHaveLength(0);
  });

  it("sweep skips unknown/removed templates by pausing them", () => {
    const db = seed();
    createRecurrence(db, { templateId: "does-not-exist", cadence: "daily", nextRunAt: Date.now() - 1000 });
    const made = sweepRecurrences(db, Date.now());
    expect(made).toHaveLength(0);
    const list = listRecurrences(db);
    expect(list[0].enabled).toBe(0); // auto-paused to stop spamming
  });
});
