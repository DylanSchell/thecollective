import { describe, it, expect, beforeEach } from "bun:test";
import { openDb, SCHEMA_SQL, type Db, type Issue } from "@collective/core";
import { tickUnassigned, getUnassignedTrack, clearUnassignedTrack, UNASSIGNED_THRESHOLD } from "./index.js";

function makeDb(): Db {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}
function issue(id: number, assignee: number | null): Issue {
  return {
    id, project_id: 1, title: "issue-" + id, description: "", status: "todo",
    priority: "medium", assignee_id: assignee, claimed_by: null, ci_error: null, labels: [], due_date: null,
    position: 0, release_id: null, created_at: 1, updated_at: 1, spec: null, spec_rank: null, spec_branch: null, spec_file: null,
    pr_number: null, pr_repo: null, prUrl: null, deleted_at: null, deleted_by: null,
  };
}

describe("unassigned-tracking (issue #48)", () => {
  let db: Db;
  beforeEach(() => { db = makeDb(); });

  it("bumps consecutive-unassigned cycles once per tick", () => {
    db.run("INSERT INTO issues (id, project_id, title, status, created_at, updated_at) VALUES (10,1,'a','todo',1,1)");
    expect(tickUnassigned(db, [issue(10, null)])).toHaveLength(0); // cycle 1: below threshold
    expect(getUnassignedTrack(db, 10)?.cycles).toBe(1);
    expect(tickUnassigned(db, [issue(10, null)])).toHaveLength(1); // cycle 2: crosses threshold -> escalates
    expect(getUnassignedTrack(db, 10)?.cycles).toBe(2);
    expect(getUnassignedTrack(db, 10)?.escalated).toBe(1);
  });

  it("escalates exactly once when crossing the threshold", () => {
    db.run("INSERT INTO issues (id, project_id, title, status, created_at, updated_at) VALUES (10,1,'a','todo',1,1)");
    expect(tickUnassigned(db, [issue(10, null)])).toHaveLength(0);
    const newly = tickUnassigned(db, [issue(10, null)]);
    expect(newly).toHaveLength(1);
    expect(newly[0].issue_id).toBe(10);
    // Already escalated: subsequent ticks do NOT re-emit the escalation.
    expect(tickUnassigned(db, [issue(10, null)])).toHaveLength(0);
    expect(tickUnassigned(db, [issue(10, null)])).toHaveLength(0);
  });

  it("clears the streak once the issue is assigned", () => {
    db.run("INSERT INTO issues (id, project_id, title, status, created_at, updated_at) VALUES (10,1,'a','todo',1,1)");
    tickUnassigned(db, [issue(10, null)]);
    tickUnassigned(db, [issue(10, null)]);
    expect(getUnassignedTrack(db, 10)?.cycles).toBe(2);
    // assigned -> issue no longer in the unassigned set -> cleared
    tickUnassigned(db, [issue(10, 1)]);
    expect(getUnassignedTrack(db, 10)).toBeUndefined();
    clearUnassignedTrack(db, 10); // no-op safety
  });

  it("clears the streak when the issue leaves the open implementation queue", () => {
    db.run("INSERT INTO issues (id, project_id, title, status, created_at, updated_at) VALUES (10,1,'a','todo',1,1)");
    tickUnassigned(db, [issue(10, null)]);
    expect(getUnassignedTrack(db, 10)).toBeDefined();
    // issue no longer in the passed open set -> tracker cleared
    tickUnassigned(db, []);
    expect(getUnassignedTrack(db, 10)).toBeUndefined();
  });

  it("respects a custom threshold", () => {
    db.run("INSERT INTO issues (id, project_id, title, status, created_at, updated_at) VALUES (10,1,'a','todo',1,1)");
    expect(tickUnassigned(db, [issue(10, null)], 1)).toHaveLength(1); // threshold 1 -> escalated on cycle 1
    expect(getUnassignedTrack(db, 10)?.escalated).toBe(1);
  });

  it("defaults to the module threshold of 2", () => {
    expect(UNASSIGNED_THRESHOLD).toBe(2);
  });
});
