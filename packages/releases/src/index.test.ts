import { describe, it, expect } from "bun:test";
import { openDb, SCHEMA_SQL } from "@collective/core";
import { createIssue, updateIssueStatus } from "@collective/issues";
import {
  createRelease, getRelease, listReleases, updateRelease,
  setIssueRelease, releaseIssues, releaseReadiness, triggerDeploy, markReady,
} from "./index.js";

function seedDb() {
  const db = openDb(":memory:");
  for (const sql of SCHEMA_SQL) db.run(sql);
  return db;
}

describe("releases", () => {
  it("creates and lists draft releases", () => {
    const db = seedDb();
    const r = createRelease(db, { name: "v1.1", description: "Q3 ship" });
    expect(r.status).toBe("draft");
    expect(listReleases(db)).toHaveLength(1);
    expect(getRelease(db, r.id)?.name).toBe("v1.1");
  });

  it("assigns issues to a release and lists them", () => {
    const db = seedDb();
    const r = createRelease(db, { name: "v1.1" });
    const a = createIssue(db, { title: "A" });
    const b = createIssue(db, { title: "B" });
    setIssueRelease(db, a.id, r.id);
    setIssueRelease(db, b.id, r.id);
    const issues = releaseIssues(db, r.id);
    expect(issues).toHaveLength(2);
    expect(issues.every((i) => i.release_id === r.id)).toBe(true);
  });

  it("releaseIssues returns only that release's issues (no cross-release leakage)", () => {
    const db = seedDb();
    const r1 = createRelease(db, { name: "v1" });
    const r2 = createRelease(db, { name: "v2" });
    const a = createIssue(db, { title: "A" });
    const b = createIssue(db, { title: "B" });
    const c = createIssue(db, { title: "C" });
    setIssueRelease(db, a.id, r1.id);
    setIssueRelease(db, b.id, r1.id);
    setIssueRelease(db, c.id, r2.id);
    expect(releaseIssues(db, r1.id).map((i) => i.id).sort((x, y) => x - y)).toEqual([a.id, b.id].sort((x, y) => x - y));
    expect(releaseIssues(db, r2.id).map((i) => i.id)).toEqual([c.id]);
  });

  it("computes readiness: not ready until every issue is done", () => {
    const db = seedDb();
    const r = createRelease(db, { name: "v1.1" });
    const a = createIssue(db, { title: "A" });
    const b = createIssue(db, { title: "B" });
    setIssueRelease(db, a.id, r.id);
    setIssueRelease(db, b.id, r.id);

    expect(releaseReadiness(db, r.id).ready).toBe(false);
    expect(releaseReadiness(db, r.id).allDone).toBe(false);

    updateIssueStatus(db, a.id, "done");
    expect(releaseReadiness(db, r.id).ready).toBe(false);

    updateIssueStatus(db, b.id, "done");
    const ready = releaseReadiness(db, r.id);
    expect(ready.allDone).toBe(true);
    expect(ready.ready).toBe(true);
    expect(ready.done).toBe(2);
    expect(ready.total).toBe(2);
  });

  it("readiness respects the CI gate", () => {
    const db = seedDb();
    const r = createRelease(db, { name: "v1.1" });
    const a = createIssue(db, { title: "A" });
    setIssueRelease(db, a.id, r.id);
    updateIssueStatus(db, a.id, "done");
    expect(releaseReadiness(db, r.id, { ciGreen: true }).ready).toBe(true);
    expect(releaseReadiness(db, r.id, { ciGreen: false }).ready).toBe(false);
  });

  it("markReady only succeeds when all issues are done", () => {
    const db = seedDb();
    const r = createRelease(db, { name: "v1.1" });
    const a = createIssue(db, { title: "A" });
    setIssueRelease(db, a.id, r.id);
    expect(markReady(db, r.id)).toBeUndefined();
    updateIssueStatus(db, a.id, "done");
    const ready = markReady(db, r.id);
    expect(ready?.status).toBe("ready");
  });

  it("triggerDeploy moves a ready release to deploying; rejects unready", () => {
    const db = seedDb();
    const r = createRelease(db, { name: "v1.1" });
    const a = createIssue(db, { title: "A" });
    setIssueRelease(db, a.id, r.id);
    expect(() => triggerDeploy(db, r.id)).toThrow(/not ready/);
    updateIssueStatus(db, a.id, "done");
    const deploying = triggerDeploy(db, r.id, { ciGreen: true });
    expect(deploying.status).toBe("deploying");
  });

  it("validates lifecycle transitions", () => {
    const db = seedDb();
    const r = createRelease(db, { name: "v1.1" });
    // draft can go straight to ready/deploying (readiness-gated via triggerDeploy).
    expect(updateRelease(db, r.id, { status: "ready" })!.status).toBe("ready");
    expect(updateRelease(db, r.id, { status: "deploying" })!.status).toBe("deploying");
    expect(updateRelease(db, r.id, { status: "deployed" })!.deployed_at).not.toBeNull();
    // A deployed release cannot jump back to deploying — only roll back.
    expect(() => updateRelease(db, r.id, { status: "deploying" })).toThrow(/invalid release transition/);
    expect(updateRelease(db, r.id, { status: "rolled_back" })!.status).toBe("rolled_back");
  });
});
